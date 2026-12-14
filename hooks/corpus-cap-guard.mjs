import fs from 'node:fs';
import path from 'node:path';
import {
  readHookInput,
  emitDeny,
  emitAdditionalContext,
  runHook,
  isMainModule,
} from './lib/io.mjs';
import { resolveProjectDir, loadConfig, resolveHookMode } from './lib/config.mjs';
import { relativeToProject, parseFrontmatter } from './lib/paths.mjs';

function walkFiles(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function classifyPath(rel) {
  if (!rel) return null;
  if (/^(?:memory|docs)\//i.test(rel)) return null;
  if (rel.toLowerCase() === 'claude.md') return 'instruction';
  if (/^\.claude\/rules\/.+\.md$/i.test(rel)) return 'rule';
  if (/^\.claude\/skills\/[^/]+\/SKILL\.md$/i.test(rel)) return 'description';
  if (/^\.claude\/agents\/[^/]+\.md$/i.test(rel)) return 'description';
  return null;
}

function applyStringEdit(text, oldStr, newStr, replaceAll = false) {
  if (!oldStr) return null;
  const idx = text.indexOf(oldStr);
  if (idx === -1) return null;
  if (replaceAll) {
    return text.split(oldStr).join(newStr);
  }
  return text.slice(0, idx) + newStr + text.slice(idx + oldStr.length);
}

function simulateProjectedBytes(filePath, toolName, toolInput) {
  const exists = fs.existsSync(filePath);
  const rawBuf = exists ? fs.readFileSync(filePath) : Buffer.alloc(0);
  const hasBom = rawBuf.length >= 3 && rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf;
  const bomBytes = hasBom ? 3 : 0;
  const curText = rawBuf.subarray(bomBytes).toString('utf8');
  const usesCrlf = curText.includes('\r\n');
  const curNorm = curText.replace(/\r\n/g, '\n');

  let newNorm = null;
  if (toolName === 'Write') {
    newNorm = String(toolInput.content ?? '').replace(/\r\n/g, '\n');
  } else if (toolName === 'Edit') {
    if (!exists) return null;
    const oldNorm = String(toolInput.old_string ?? '').replace(/\r\n/g, '\n');
    const repNorm = String(toolInput.new_string ?? '').replace(/\r\n/g, '\n');
    newNorm = applyStringEdit(curNorm, oldNorm, repNorm, Boolean(toolInput.replace_all));
  } else if (toolName === 'MultiEdit') {
    if (!exists || !Array.isArray(toolInput.edits)) return null;
    let working = curNorm;
    for (const ed of toolInput.edits) {
      const oldNorm = String(ed?.old_string ?? '').replace(/\r\n/g, '\n');
      const repNorm = String(ed?.new_string ?? '').replace(/\r\n/g, '\n');
      working = applyStringEdit(working, oldNorm, repNorm, Boolean(ed?.replace_all));
      if (working === null) return null;
    }
    newNorm = working;
  }

  if (newNorm === null) return null;
  const finalText = usesCrlf ? newNorm.replace(/\n/g, '\r\n') : newNorm;
  return {
    curBytes: rawBuf.length,
    curText: curNorm,
    newBytes: bomBytes + Buffer.byteLength(finalText, 'utf8'),
    newText: newNorm,
  };
}

function measureCorpus(projectDir) {
  let alwaysBytes = 0;
  let onDemandBytes = 0;
  let descriptionBytes = 0;

  const claudeMd = path.join(projectDir, 'CLAUDE.md');
  if (fs.existsSync(claudeMd)) {
    alwaysBytes += fs.statSync(claudeMd).size;
  }

  const rulesDir = path.join(projectDir, '.claude', 'rules');
  for (const file of walkFiles(rulesDir)) {
    if (!file.endsWith('.md')) continue;
    const buf = fs.readFileSync(file);
    const fm = parseFrontmatter(buf.toString('utf8'));
    if (fm.paths.length > 0) {
      onDemandBytes += buf.length;
    } else {
      alwaysBytes += buf.length;
    }
  }

  const skillsDir = path.join(projectDir, '.claude', 'skills');
  for (const file of walkFiles(skillsDir)) {
    if (path.basename(file) !== 'SKILL.md') continue;
    const fm = parseFrontmatter(fs.readFileSync(file, 'utf8'));
    descriptionBytes += Buffer.byteLength(fm.description || '', 'utf8');
  }

  const agentsDir = path.join(projectDir, '.claude', 'agents');
  for (const file of walkFiles(agentsDir)) {
    if (!file.endsWith('.md')) continue;
    const fm = parseFrontmatter(fs.readFileSync(file, 'utf8'));
    descriptionBytes += Buffer.byteLength(fm.description || '', 'utf8');
  }

  return { alwaysBytes, onDemandBytes, descriptionBytes };
}

export async function main() {
  const { ok, payload } = readHookInput();
  if (!ok || !payload) return;

  const toolName = String(payload.tool_name || '');
  if (!['Edit', 'Write', 'MultiEdit'].includes(toolName)) return;

  const ti = payload.tool_input || {};
  const filePath = typeof ti.file_path === 'string' ? ti.file_path.trim() : '';
  if (!filePath) return;

  const projectDir = resolveProjectDir(payload);
  const config = loadConfig(projectDir);
  const mode = resolveHookMode(config, 'corpusCap', 'HARNESS_CORPUS_CAP');
  if (mode === 'off') return;

  const rel = relativeToProject(projectDir, filePath);
  const kind = classifyPath(rel);
  if (!kind) return;

  const sim = simulateProjectedBytes(path.resolve(projectDir, rel), toolName, ti);
  if (!sim) return;

  const ccCfg = config.hooks?.corpusCap || {};
  const bpt = Number(ccCfg.bytesPerToken || 2.4);
  const alwaysCapTok = Number(ccCfg.alwaysLoadedMaxTokens ?? 12000);
  const onDemandCapTok = Number(ccCfg.onDemandMaxTokens ?? 25000);
  const descCapTok = Number(ccCfg.descriptionsMaxTokens ?? 6000);

  const baseline = measureCorpus(projectDir);
  let projAlwaysBytes = baseline.alwaysBytes;
  let projOnDemandBytes = baseline.onDemandBytes;
  let projDescBytes = baseline.descriptionBytes;

  if (kind === 'instruction') {
    projAlwaysBytes = baseline.alwaysBytes - sim.curBytes + sim.newBytes;
  } else if (kind === 'rule') {
    const oldScoped = parseFrontmatter(sim.curText).paths.length > 0;
    const newScoped = parseFrontmatter(sim.newText).paths.length > 0;
    if (oldScoped) projOnDemandBytes -= sim.curBytes;
    else projAlwaysBytes -= sim.curBytes;
    if (newScoped) projOnDemandBytes += sim.newBytes;
    else projAlwaysBytes += sim.newBytes;
  } else if (kind === 'description') {
    const oldDesc = Buffer.byteLength(parseFrontmatter(sim.curText).description || '', 'utf8');
    const newDesc = Buffer.byteLength(parseFrontmatter(sim.newText).description || '', 'utf8');
    projDescBytes = baseline.descriptionBytes - oldDesc + newDesc;
  }

  const toTok = (bytes) => Math.ceil(Math.max(0, bytes) / bpt);
  const checks = [
    {
      name: 'always_loaded',
      curTok: toTok(baseline.alwaysBytes),
      newTok: toTok(projAlwaysBytes),
      capTok: alwaysCapTok,
    },
    {
      name: 'on_demand_rules',
      curTok: toTok(baseline.onDemandBytes),
      newTok: toTok(projOnDemandBytes),
      capTok: onDemandCapTok,
    },
    {
      name: 'injected_descriptions',
      curTok: toTok(baseline.descriptionBytes),
      newTok: toTok(projDescBytes),
      capTok: descCapTok,
    },
  ];

  // Allow any edit that shrinks or stays within ceiling
  const breached = checks.filter((c) => c.newTok > c.capTok && c.newTok > c.curTok);
  if (breached.length === 0) return;

  const summary = breached
    .map((b) => `${b.name}: ${b.newTok} > ${b.capTok} est tokens (${bpt} B/tok)`)
    .join('; ');
  const reason = `[CORPUS-CAP GUARD] Blocked expansion on '${rel}': ${summary}. Shrink content, trim existing rules, or move instructions under path-scoped frontmatter.`;

  if (mode === 'enforce') {
    emitDeny(reason, 'PreToolUse');
  } else {
    emitAdditionalContext('PreToolUse', reason);
  }
}

if (isMainModule(import.meta.url)) {
  await runHook('HARNESS_CORPUS_CAP', main);
}
