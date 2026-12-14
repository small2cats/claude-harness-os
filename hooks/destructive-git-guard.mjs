import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  readHookInput,
  emitDeny,
  emitAdditionalContext,
  runHook,
  isMainModule,
} from './lib/io.mjs';
import { resolveProjectDir, loadConfig, resolveHookMode } from './lib/config.mjs';
import { resolveStateDir, appendJsonl } from './lib/jsonl.mjs';

/**
 * Split a shell command into pipeline/sequence segments while respecting quotes.
 * Prevents arguments inside grep/sed/rg/URLs from mimicking top-level commands.
 * @param {string} cmd
 * @returns {string[]}
 */
export function splitShellSegments(cmd) {
  const segments = [];
  let cur = '';
  let quote = null;

  for (let i = 0; i < cmd.length; i += 1) {
    const ch = cmd[i];
    const next = cmd[i + 1];

    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < cmd.length) {
        cur += ch + next;
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      cur += ch;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }

    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      i += 1;
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '\n') {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }

  if (cur.trim()) segments.push(cur.trim());
  return segments;
}

function getCurrentBranch(cwd) {
  try {
    return execFileSync('git', ['-C', cwd, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function stripUrls(str) {
  return str.replace(/(?:https?|file):\/\/[^\s'"]+/gi, ' ');
}

function inspectSegment(segment, protectedBranches, cwd) {
  // Strip harmless leading env assignments (FOO=bar) and sudo/env prefixes
  const cleaned = segment
    .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)*(?:sudo\s+|command\s+|env\s+)?/, '')
    .trim();
  if (!cleaned) return null;

  // Safe non-destructive readers/editors never trip regardless of flags inside patterns
  if (/^(?:rg|grep|egrep|fgrep|sed|awk|echo|printf|cat|head|tail|curl|wget)\b/i.test(cleaned)) {
    return null;
  }

  // Recurse safely into `bash -c "..."` / `sh -c "..."`
  const subShellMatch = cleaned.match(/^(?:ba)?sh\s+-[a-z]*c\s+(['"])([\s\S]+)\1$/i);
  if (subShellMatch) {
    for (const inner of splitShellSegments(subShellMatch[2])) {
      const hit = inspectSegment(inner, protectedBranches, cwd);
      if (hit) return hit;
    }
    return null;
  }

  const noUrls = stripUrls(cleaned);

  if (/^git\b/i.test(noUrls)) {
    if (/\breset\b[\s\S]*\B--hard\b/i.test(noUrls)) {
      return 'git reset --hard';
    }
    if (/\bpush\b/i.test(noUrls) && !/\B--force-with-lease\b/i.test(noUrls)) {
      if (/(?:^|\s)(?:--force|-f)(?:\s|$)/i.test(noUrls)) {
        const tokens = noUrls.split(/\s+/).filter((t) => !t.startsWith('-') && t !== 'git' && t !== 'push');
        const branchTokens = tokens.slice(1).map((b) => b.split(':').pop());
        if (branchTokens.length === 0) {
          const curBranch = getCurrentBranch(cwd);
          if (!curBranch || protectedBranches.includes(curBranch)) {
            return `git push --force (protected branch ${curBranch || 'HEAD'})`;
          }
        } else if (branchTokens.some((b) => protectedBranches.includes(b))) {
          return `git push --force (protected branch)`;
        }
      }
    }
    if (/\bclean\b/i.test(noUrls) && !/(?:^|\s)(?:-n|--dry-run)(?:\s|$)/i.test(noUrls)) {
      if (/(?:^|\s)(?:-[A-Za-z]*f[A-Za-z]*|--force)(?:\s|$)/.test(noUrls)) {
        return 'git clean -f';
      }
    }
    if (/\bcheckout\b\s+--\s+\.(?:\s|$)/i.test(noUrls)) {
      return 'git checkout -- .';
    }
    if (/\bbranch\b[\s\S]*\s-D(?:\s|$)/.test(noUrls)) {
      return 'git branch -D';
    }
    return null;
  }

  if (/^rm\b/i.test(noUrls)) {
    const tokens = noUrls.split(/\s+/).slice(1);
    let hasRecursive = false;
    let hasForce = false;
    const targets = [];
    for (const tok of tokens) {
      if (tok.startsWith('--')) {
        if (tok === '--recursive') hasRecursive = true;
        if (tok === '--force') hasForce = true;
      } else if (tok.startsWith('-') && tok.length > 1) {
        if (/[rR]/.test(tok)) hasRecursive = true;
        if (/f/.test(tok)) hasForce = true;
      } else {
        targets.push(tok.replace(/^['"]|['"]$/g, ''));
      }
    }
    if (hasRecursive && hasForce) {
      for (const t of targets) {
        if (
          t === '/' ||
          t === '/*' ||
          t === '~' ||
          t === '~/' ||
          t === '$HOME' ||
          t === '${HOME}'
        ) {
          return `rm -rf ${t}`;
        }
      }
    }
    return null;
  }

  if (/^mkfs(?:\.[A-Za-z0-9_-]+)?\b/i.test(noUrls)) {
    return 'mkfs';
  }

  return null;
}

export async function main() {
  const { ok, payload } = readHookInput();
  if (!ok || !payload) return;
  if (payload.tool_name && payload.tool_name !== 'Bash' && payload.tool_name !== 'PowerShell') return;

  const cmd = String(payload.tool_input?.command || '').trim();
  if (!cmd) return;

  const projectDir = resolveProjectDir(payload);
  const config = loadConfig(projectDir);
  const mode = resolveHookMode(config, 'destructiveGit', 'HARNESS_DESTRUCTIVE_GUARD');
  if (mode === 'off') return;

  const protectedBranches = config.hooks?.destructiveGit?.protectedBranches || [
    'main',
    'master',
    'release',
    'production',
  ];
  const cwd = payload.cwd ? path.resolve(payload.cwd) : projectDir;

  let matchedRule = null;
  for (const seg of splitShellSegments(cmd)) {
    matchedRule = inspectSegment(seg, protectedBranches, cwd);
    if (matchedRule) break;
  }
  if (!matchedRule) return;

  const stateDir = resolveStateDir();
  const auditPath = path.join(stateDir, 'destructive-git-audit.jsonl');

  if (process.env.HARNESS_ALLOW_DESTRUCTIVE === '1') {
    appendJsonl(auditPath, {
      ts: new Date().toISOString(),
      session_id: payload.session_id || 'unknown',
      matched_rule: matchedRule,
      action: 'bypassed',
      command: cmd.slice(0, 500),
    });
    emitAdditionalContext(
      'PreToolUse',
      `[DESTRUCTIVE-GIT] Explicit HARNESS_ALLOW_DESTRUCTIVE=1 bypass audited for '${matchedRule}'.`
    );
    return;
  }

  appendJsonl(auditPath, {
    ts: new Date().toISOString(),
    session_id: payload.session_id || 'unknown',
    matched_rule: matchedRule,
    action: mode === 'observe' ? 'observed' : 'denied',
    command: cmd.slice(0, 500),
  });

  const reason = `[DESTRUCTIVE-GIT GUARD] Refused high-blast command matching '${matchedRule}'. Re-run only with explicit user approval and HARNESS_ALLOW_DESTRUCTIVE=1 if truly intended.`;
  if (mode === 'observe') {
    emitAdditionalContext('PreToolUse', reason);
  } else {
    // Fail-closed deny on positive destructive match
    emitDeny(reason, 'PreToolUse');
  }
}

if (isMainModule(import.meta.url)) {
  await runHook('HARNESS_DESTRUCTIVE_GUARD', main);
}
