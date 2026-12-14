import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  readHookInput,
  parseCliArgs,
  emitAdditionalContext,
  emitBlockStop,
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

function getGitHeadEpochSec(projectDir) {
  try {
    const out = execFileSync('git', ['-C', projectDir, 'log', '-1', '--format=%ct'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const num = Number(out);
    return Number.isFinite(num) && num > 0 ? num : 0;
  } catch {
    return 0;
  }
}

function isRepoDirty(projectDir) {
  try {
    const out = execFileSync('git', ['-C', projectDir, 'status', '--porcelain'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out.length > 0;
  } catch {
    return false;
  }
}

function newestMemoryMtimeMs(projectDir, cpCfg) {
  const candidates = [];
  const handoffPath = path.join(projectDir, cpCfg.memoryFile || 'memory/session-handoff.md');
  if (fs.existsSync(handoffPath)) candidates.push(handoffPath);

  const memDir = path.join(projectDir, cpCfg.memoryDir || 'memory');
  if (fs.existsSync(memDir)) {
    try {
      for (const f of fs.readdirSync(memDir)) {
        if (f.endsWith('.md')) candidates.push(path.join(memDir, f));
      }
      const sessDir = path.join(memDir, 'sessions');
      if (fs.existsSync(sessDir)) {
        for (const f of fs.readdirSync(sessDir)) {
          if (f.endsWith('.md')) candidates.push(path.join(sessDir, f));
        }
      }
    } catch {
      // ignore directory errors
    }
  }

  let maxMs = 0;
  for (const p of candidates) {
    try {
      const mtime = fs.statSync(p).mtimeMs;
      if (mtime > maxMs) maxMs = mtime;
    } catch {
      // ignore
    }
  }
  return maxMs;
}

export async function main() {
  const { flags } = parseCliArgs();
  const { ok, payload } = readHookInput();
  const safePayload = ok && payload ? payload : {};

  const projectDir = resolveProjectDir(safePayload);
  const config = loadConfig(projectDir);
  const mode = resolveHookMode(config, 'checkpoint', 'HARNESS_CHECKPOINT_GUARD');
  if (mode === 'off') return;

  const cpCfg = config.hooks?.checkpoint || {};
  const eventHint = String(
    flags.mode || safePayload.hook_event_name || process.env.CLAUDE_HOOK_EVENT_NAME || 'stop'
  ).toLowerCase();

  const stateDir = resolveStateDir();
  const sid = sanitizeId(safePayload.session_id || 'default');
  const statePath = path.join(stateDir, `checkpoint-${sid}.json`);
  const nowMs = Date.now();

  if (eventHint === 'sessionstart') {
    atomicWriteJson(statePath, { startAtMs: nowMs, lastNudgeAtMs: nowMs });

    const headSec = getGitHeadEpochSec(projectDir);
    const handoffFile = path.join(projectDir, cpCfg.memoryFile || 'memory/session-handoff.md');
    const handoffMtimeMs = fs.existsSync(handoffFile)
      ? fs.statSync(handoffFile).mtimeMs
      : newestMemoryMtimeMs(projectDir, cpCfg);

    const staleHours = Number(cpCfg.staleHandoffHours ?? 4);
    if (headSec > 0 && handoffMtimeMs > 0) {
      const diffHours = (headSec * 1000 - handoffMtimeMs) / 3600000;
      if (diffHours > staleHours) {
        emitAdditionalContext(
          'SessionStart',
          `[STALE-HANDOFF GUARD] ${cpCfg.memoryFile || 'memory/session-handoff.md'} is ~${diffHours.toFixed(1)}h older than git HEAD (threshold ${staleHours}h). Review recent commits before relying on handoff notes.`
        );
      }
    }
    return;
  }

  // Stop handler
  if (safePayload.stop_hook_active) return;

  const state = readJsonSafe(statePath, null);
  const effectiveState = state || { startAtMs: nowMs, lastNudgeAtMs: 0 };
  if (!state) {
    atomicWriteJson(statePath, { startAtMs: nowMs, lastNudgeAtMs: nowMs });
    // If repo is not yet dirty and no prior session start was tracked, don't false-fire on instant tests unless memory is stale + repo dirty
    if (!isRepoDirty(projectDir)) return;
  }

  const cooldownMs = Number(cpCfg.cooldownSeconds ?? 3600) * 1000;
  if (effectiveState.lastNudgeAtMs && nowMs - effectiveState.lastNudgeAtMs < cooldownMs) {
    return;
  }

  const maxAgeMin = Number(cpCfg.maxMinutesSinceMemoryUpdate ?? 60);
  const maxAgeMs = maxAgeMin * 60000;
  const newestMemMs = newestMemoryMtimeMs(projectDir, cpCfg);
  const memAgeMs = newestMemMs > 0 ? nowMs - newestMemMs : Infinity;
  const sessionElapsedMs = nowMs - Number(effectiveState.startAtMs || nowMs);
  const repoModified = isRepoDirty(projectDir);

  if ((repoModified || sessionElapsedMs >= maxAgeMs) && memAgeMs >= maxAgeMs) {
    atomicWriteJson(statePath, {
      startAtMs: effectiveState.startAtMs || nowMs,
      lastNudgeAtMs: nowMs,
    });
    const minsLabel = Number.isFinite(memAgeMs) ? `${Math.round(memAgeMs / 60000)}m` : 'no updates';
    const reason = `[CHECKPOINT GUARD] Memory handoff has not been updated (${minsLabel}, threshold ${maxAgeMin}m) while the repository/session progressed. Update ${cpCfg.memoryFile || 'memory/session-handoff.md'} before stopping.`;
    if (mode === 'enforce') {
      emitBlockStop(reason);
    } else {
      emitAdditionalContext('Stop', reason);
    }
  }
}

if (isMainModule(import.meta.url)) {
  await runHook('HARNESS_CHECKPOINT_GUARD', main);
}
