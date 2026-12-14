import fs from 'node:fs';
import path from 'node:path';
import {
  readHookInput,
  parseCliArgs,
  emitDeny,
  emitAdditionalContext,
  runHook,
  isMainModule,
} from './lib/io.mjs';
import { resolveProjectDir, loadConfig, resolveHookMode } from './lib/config.mjs';
import {
  resolveStateDir,
  sanitizeId,
  readJsonSafe,
  atomicWriteJson,
} from './lib/jsonl.mjs';
import {
  relativeToProject,
  toPosixPath,
  matchesAnyGlob,
  parseFrontmatter,
} from './lib/paths.mjs';

function walkMdFiles(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const files = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) files.push(...walkMdFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.md')) files.push(full);
  }
  return files;
}

function collectPathScopedRules(projectDir, config) {
  const byRule = new Map();

  for (const r of config.hooks?.ruleLoad?.rules || []) {
    if (!r || !r.rule) continue;
    const ruleRel = toPosixPath(r.rule);
    byRule.set(ruleRel, {
      rule: ruleRel,
      paths: Array.isArray(r.paths) ? [...r.paths] : [],
      external_globs: Array.isArray(r.external_globs) ? [...r.external_globs] : [],
      command_pattern: r.command_pattern || '',
      tool_pattern: r.tool_pattern || '',
    });
  }

  const rulesDir = path.join(projectDir, '.claude', 'rules');
  for (const full of walkMdFiles(rulesDir)) {
    const rel = relativeToProject(projectDir, full);
    if (!rel) continue;
    const fm = parseFrontmatter(fs.readFileSync(full, 'utf8'));
    if (fm.paths.length === 0) continue;
    const existing = byRule.get(rel);
    if (existing) {
      if (existing.paths.length === 0) existing.paths = fm.paths;
    } else {
      byRule.set(rel, {
        rule: rel,
        paths: fm.paths,
        external_globs: [],
        command_pattern: '',
        tool_pattern: '',
      });
    }
  }

  return [...byRule.values()].filter((r) => fs.existsSync(path.join(projectDir, r.rule)));
}

function getStateFile(stateDir, payload) {
  const sid = sanitizeId(payload.session_id || 'default');
  const ctx = sanitizeId(payload.agent_id || 'main');
  return path.join(stateDir, `rule-load-${sid}-${ctx}.json`);
}

export async function main() {
  const { flags } = parseCliArgs();
  const { ok, payload } = readHookInput();
  if (!ok || !payload) return;

  const projectDir = resolveProjectDir(payload);
  const config = loadConfig(projectDir);
  const hookMode = resolveHookMode(config, 'ruleLoad', 'HARNESS_RULE_LOAD');
  if (hookMode === 'off') return;

  const eventName = String(payload.hook_event_name || '');
  const action = String(
    flags.mode ||
      (eventName === 'SessionStart'
        ? 'reset'
        : eventName === 'PostToolUse'
          ? 'record'
          : 'enforce')
  ).toLowerCase();

  const stateDir = resolveStateDir();
  const stateFile = getStateFile(stateDir, payload);

  if (action === 'reset') {
    const source = String(payload.source || '').toLowerCase();
    if (!source || source === 'compact' || source === 'clear') {
      if (fs.existsSync(stateFile)) {
        fs.unlinkSync(stateFile);
      }
    }
    return;
  }

  const rules = collectPathScopedRules(projectDir, config);
  if (rules.length === 0) return;

  const state = readJsonSafe(stateFile, { loaded: [], loadedRuleFiles: [] }) || {
    loaded: [],
    loadedRuleFiles: [],
  };
  const loadedSet = new Set(state.loaded || []);
  const loadedRuleFiles = new Set(state.loadedRuleFiles || []);

  const toolName = String(payload.tool_name || '');
  const ti = payload.tool_input || {};

  if (action === 'record') {
    if (toolName && toolName !== 'Read') return;
    const filePath = String(ti.file_path || '').trim();
    if (!filePath) return;

    const rel = relativeToProject(projectDir, filePath);
    if (!rel) return;

    let changed = false;
    for (const r of rules) {
      if (rel === r.rule) {
        if (!loadedSet.has(r.rule) || !loadedRuleFiles.has(r.rule)) {
          loadedSet.add(r.rule);
          loadedRuleFiles.add(r.rule);
          changed = true;
        }
      } else if (r.paths.length > 0 && matchesAnyGlob(r.paths, rel)) {
        if (!loadedSet.has(r.rule)) {
          loadedSet.add(r.rule);
          changed = true;
        }
      }
    }

    if (changed) {
      atomicWriteJson(stateFile, {
        loaded: [...loadedSet].sort(),
        loadedRuleFiles: [...loadedRuleFiles].sort(),
      });
    }
    return;
  }

  // action === 'enforce'
  const isFileTool = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(toolName);
  const isShellTool = ['Bash', 'PowerShell'].includes(toolName);
  const required = [];

  if (isFileTool) {
    const filePath = String(ti.file_path || ti.notebook_path || '').trim();
    if (!filePath) return;
    const rel = relativeToProject(projectDir, filePath);

    // Exempt edits to .claude/rules/* itself
    if (rel && /^\.claude\/rules\//i.test(rel)) return;

    if (rel !== null) {
      for (const r of rules) {
        if (r.paths.length > 0 && matchesAnyGlob(r.paths, rel) && !loadedSet.has(r.rule)) {
          required.push(r.rule);
        }
      }
    } else {
      const posixAbs = toPosixPath(filePath);
      for (const r of rules) {
        if (
          r.external_globs.length > 0 &&
          matchesAnyGlob(r.external_globs, posixAbs) &&
          !loadedRuleFiles.has(r.rule)
        ) {
          required.push(r.rule);
        }
      }
    }
  } else if (isShellTool) {
    const cmd = String(ti.command || '');
    for (const r of rules) {
      if (!r.command_pattern) continue;
      try {
        if (new RegExp(r.command_pattern, 'i').test(cmd) && !loadedSet.has(r.rule)) {
          required.push(r.rule);
        }
      } catch {
        continue;
      }
    }
  } else if (toolName) {
    for (const r of rules) {
      if (!r.tool_pattern) continue;
      try {
        if (new RegExp(r.tool_pattern, 'i').test(toolName) && !loadedSet.has(r.rule)) {
          required.push(r.rule);
        }
      } catch {
        continue;
      }
    }
  }

  const missing = [...new Set(required)];
  if (missing.length === 0) return;

  const reason = `[RULE-LOAD GUARD] Path-scoped rule(s) must be Read before this action: ${missing.join(', ')}. Read the rule file(s) first, then retry.`;
  if (hookMode === 'enforce') {
    emitDeny(reason, 'PreToolUse');
  } else {
    emitAdditionalContext('PreToolUse', reason);
  }
}

if (isMainModule(import.meta.url)) {
  await runHook('HARNESS_RULE_LOAD', main);
}
