import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  readHookInput,
  emitBlockStop,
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
  appendJsonl,
} from './lib/jsonl.mjs';

function getGitHead(projectDir) {
  try {
    const out = execFileSync('git', ['-C', projectDir, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out || 'no-git';
  } catch {
    return 'no-git';
  }
}

export async function main() {
  const { ok, payload } = readHookInput();
  if (!ok || !payload) return;

  const projectDir = resolveProjectDir(payload);
  const config = loadConfig(projectDir);
  const mode = resolveHookMode(config, 'runawayWatchdog', 'HARNESS_RUNAWAY_WATCHDOG');
  if (mode === 'off') return;

  const rwCfg = config.hooks?.runawayWatchdog || {};
  const maxTurns = Number(process.env.HARNESS_RUNAWAY_MAX_TURNS || rwCfg.maxTurns || 120);
  const maxHours = Number(process.env.HARNESS_RUNAWAY_MAX_HOURS || rwCfg.maxHours || 6);

  const sid = String(payload.session_id || 'unknown');
  const safeSid = sanitizeId(sid, 'unknown');
  const stateDir = resolveStateDir();
  const statePath = path.join(stateDir, `runaway-${safeSid}.json`);
  const haltPath = path.join(stateDir, 'runaway-halted', `${safeSid}.json`);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const head = getGitHead(projectDir);

  let state = readJsonSafe(statePath, null);
  if (!state) {
    state = {
      started_utc: nowIso,
      turn_count: 1,
      last_head: head,
      last_advance_utc: nowIso,
    };
  } else if (state.last_head !== head) {
    // Verified git HEAD advance automatically resets clock and clears halt marker
    state = {
      started_utc: state.started_utc || nowIso,
      turn_count: 1,
      last_head: head,
      last_advance_utc: nowIso,
    };
    if (fs.existsSync(haltPath)) {
      try {
        fs.unlinkSync(haltPath);
      } catch {
        // ignore cleanup errors
      }
    }
  } else {
    state.turn_count = Number(state.turn_count || 0) + 1;
  }

  atomicWriteJson(statePath, state);

  const lastAdvMs = Date.parse(state.last_advance_utc || nowIso);
  const hoursSinceAdvance = Number.isFinite(lastAdvMs)
    ? Math.max(0, (nowMs - lastAdvMs) / 3600000)
    : 0;

  if (state.turn_count < maxTurns && hoursSinceAdvance < maxHours) {
    return;
  }

  appendJsonl(path.join(stateDir, 'runaway-observe.jsonl'), {
    ts: nowIso,
    session_id: sid,
    turns_since_commit: state.turn_count,
    hours_since_commit: Number(hoursSinceAdvance.toFixed(2)),
    max_turns: maxTurns,
    max_hours: maxHours,
    would: 'flag-runaway',
    verdict: 'flag-runaway',
    in_scope: true,
    false_positive: false,
  });

  const reason = `[RUNAWAY WATCHDOG] ${state.turn_count} turns / ${hoursSinceAdvance.toFixed(2)}h elapsed without a git HEAD commit advance (thresholds: ${maxTurns} turns / ${maxHours}h). Commit verified work or stop and report status.`;

  if (mode === 'enforce' && !payload.stop_hook_active) {
    atomicWriteJson(
      haltPath,
      {
        session_id: sid,
        halted_at: nowIso,
        turns_since_commit: state.turn_count,
        hours_since_commit: Number(hoursSinceAdvance.toFixed(2)),
        max_turns: maxTurns,
        max_hours: maxHours,
        last_head: head,
      },
      true
    );
    emitBlockStop(reason);
  } else if (process.env.HARNESS_RUNAWAY_OBSERVE_SILENT !== '1' && mode !== 'observe') {
    emitAdditionalContext('Stop', reason);
  }
}

if (isMainModule(import.meta.url)) {
  await runHook('HARNESS_RUNAWAY_WATCHDOG', main);
}
