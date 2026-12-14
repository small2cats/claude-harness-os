import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readHookInput, runHook, isMainModule } from './lib/io.mjs';
import { resolveProjectDir, loadConfig, resolveHookMode } from './lib/config.mjs';
import { sanitizeId, appendJsonl } from './lib/jsonl.mjs';
import { relativeToProject, matchesAnyGlob } from './lib/paths.mjs';

function gitSafe(projectDir, args) {
  try {
    return execFileSync('git', ['-C', projectDir, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

function sha256File(absPath) {
  if (!fs.existsSync(absPath)) return 'absent';
  const buf = fs.readFileSync(absPath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export async function main() {
  const { ok, payload } = readHookInput();
  if (!ok || !payload) return;

  const projectDir = resolveProjectDir(payload);
  const config = loadConfig(projectDir);
  const mode = resolveHookMode(config, 'contentJournal', 'HARNESS_CONTENT_JOURNAL');
  if (mode === 'off') return;

  const ti = payload.tool_input || {};
  const filePath = String(ti.file_path || ti.notebook_path || '').trim();
  if (!filePath) return;

  const rel = relativeToProject(projectDir, filePath);
  if (!rel) return;

  const cjCfg = config.hooks?.contentJournal || {};
  const hotGlobs = cjCfg.hotGlobs || [
    'memory/**/*.md',
    'memory/**/*.json',
    'harness.config.json',
    '.claude/settings.json',
  ];
  if (!matchesAnyGlob(hotGlobs, rel)) return;

  const absPath = path.resolve(projectDir, rel);
  const shaWorktree = sha256File(absPath);
  const headCommit = gitSafe(projectDir, ['rev-parse', 'HEAD']);
  const oidWorktree = fs.existsSync(absPath)
    ? gitSafe(projectDir, ['hash-object', '--', absPath])
    : 'absent-from-worktree';
  const oidHead = headCommit
    ? gitSafe(projectDir, ['rev-parse', `${headCommit}:${rel}`]) || 'absent-from-head'
    : 'no-head';

  const matchesHead = Boolean(
    oidWorktree &&
      oidHead &&
      oidWorktree !== 'absent-from-worktree' &&
      oidHead !== 'absent-from-head' &&
      oidHead !== 'no-head' &&
      oidWorktree === oidHead
  );

  const sid = String(payload.session_id || process.env.CLAUDE_CODE_SESSION_ID || 'default');
  const journalDir = process.env.HARNESS_JOURNAL_DIR
    ? path.resolve(process.env.HARNESS_JOURNAL_DIR)
    : path.resolve(projectDir, cjCfg.journalDir || 'memory/.content-journal');

  appendJsonl(path.join(journalDir, `journal-${sanitizeId(sid, 'default')}.jsonl`), {
    utc: new Date().toISOString(),
    path: rel,
    sha256_worktree: shaWorktree,
    oid_worktree: oidWorktree,
    oid_head: oidHead,
    matches_head: matchesHead,
    head_commit: headCommit,
    session_id: sid,
    pid: process.pid,
    trigger: 'hook',
  });
}

if (isMainModule(import.meta.url)) {
  await runHook('HARNESS_CONTENT_JOURNAL', main);
}
