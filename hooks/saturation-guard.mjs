import fs from 'node:fs';
import path from 'node:path';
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
import { extractCurrentTurn, discoverSubagentTranscripts } from './lib/transcript.mjs';

const DIRECT_TOOLS = new Set([
  'Read',
  'Grep',
  'Glob',
  'Bash',
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
]);

const INHIBITOR_RE =
  /(?:admission[- ](?:denied|failed|declined)|clears?\s+(?:no|none)\s+(?:of\s+the\s+)?admission|inhibitor\s*#?\s*[1-7]\b|named inhibitor|shared write target|sequential dependency|inter-unit consistency|single[- ]file edit|cost[- ]sensitive|overnight posture|tool-call set)/i;

function isOvernightManifestActive(projectDir) {
  if (process.env.HARNESS_OVERNIGHT_ACTIVE === '1') return true;
  const qaRoot = path.join(projectDir, '_qa_status');
  if (!fs.existsSync(qaRoot)) return false;

  const cutoffMs = Date.now() - 18 * 3600 * 1000;
  try {
    for (const dayDir of fs.readdirSync(qaRoot)) {
      const manifest = path.join(qaRoot, dayDir, 'overnight', 'run-manifest.md');
      if (!fs.existsSync(manifest)) continue;
      const stat = fs.statSync(manifest);
      if (stat.mtimeMs < cutoffMs) continue;
      const head = fs.readFileSync(manifest, 'utf8').split(/\r?\n/).slice(0, 40).join('\n');
      if (/status:\s*active/i.test(head)) return true;
    }
  } catch {
    return false;
  }
  return false;
}

export async function main() {
  const { ok, payload } = readHookInput();
  if (!ok || !payload) return;
  if (payload.stop_hook_active) return;

  const projectDir = resolveProjectDir(payload);
  const config = loadConfig(projectDir);
  const mode = resolveHookMode(config, 'saturation', 'HARNESS_SATURATION_GUARD');
  if (mode === 'off') return;

  const stateDir = resolveStateDir();
  const logPath = path.join(stateDir, 'saturation-observe.jsonl');
  const sessionId = String(payload.session_id || 'unknown');
  const isSub = Boolean(
    payload.agent_id ||
      payload.agent_transcript_path ||
      payload.hook_event_name === 'SubagentStop'
  );
  const eventName = isSub ? 'SubagentStop' : 'Stop';

  if (isOvernightManifestActive(projectDir)) {
    appendJsonl(logPath, {
      ts: new Date().toISOString(),
      event: eventName,
      session_id: sessionId,
      verdict: 'overnight-suppressed',
      in_scope: false,
      false_positive: false,
    });
    return;
  }

  const satCfg = config.hooks?.saturation || {};
  if (isSub) {
    const orchestratorSeats = new Set(
      (satCfg.orchestratorSeats || ['orchestrator', 'lead', 'coordinator']).map((s) =>
        String(s).toLowerCase()
      )
    );
    const agentType = String(payload.agent_type || '').trim().toLowerCase();
    if (!agentType || !orchestratorSeats.has(agentType)) {
      appendJsonl(logPath, {
        ts: new Date().toISOString(),
        event: eventName,
        session_id: sessionId,
        agent_type: agentType || 'leaf',
        verdict: 'leaf-skip',
        in_scope: false,
        false_positive: false,
      });
      return;
    }
  }

  const transcriptPath = isSub
    ? String(payload.agent_transcript_path || payload.transcript_path || '')
    : String(payload.transcript_path || '');
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return;

  const turn = extractCurrentTurn(transcriptPath);
  if (!turn.found) {
    appendJsonl(logPath, {
      ts: new Date().toISOString(),
      event: eventName,
      session_id: sessionId,
      verdict: 'window-unscoped',
      in_scope: false,
      false_positive: false,
    });
    return;
  }

  const directCalls = turn.toolCalls.filter((t) => DIRECT_TOOLS.has(t.name)).length;
  const agentDispatches = turn.toolCalls.filter((t) => t.name === 'Agent').length;
  const bgCount = Array.isArray(payload.background_tasks) ? payload.background_tasks.length : 0;

  if (INHIBITOR_RE.test(turn.inhibitorText)) {
    appendJsonl(logPath, {
      ts: new Date().toISOString(),
      event: eventName,
      session_id: sessionId,
      direct_calls: directCalls,
      agent_dispatches: agentDispatches,
      verdict: 'inhibitor-named',
      in_scope: false,
      false_positive: false,
    });
    return;
  }

  const minDirectCalls = Number(satCfg.minDirectCalls ?? 12);
  const maxTrivialCalls = Number(satCfg.maxTrivialCalls ?? 2);
  const minSpawned = Number(satCfg.minSpawnedForOverDelegation ?? 3);
  const trivialRatio = Number(satCfg.trivialRatio ?? 0.5);

  const underParallelized =
    directCalls >= minDirectCalls && agentDispatches === 0 && bgCount === 0;

  let children = [];
  let trivialChildren = 0;
  let overDelegated = false;

  if (!isSub && agentDispatches >= minSpawned) {
    children = discoverSubagentTranscripts(transcriptPath);
    trivialChildren = children.filter((c) => c.toolCalls <= maxTrivialCalls).length;
    overDelegated =
      children.length >= minSpawned &&
      trivialChildren >= minSpawned &&
      trivialChildren / children.length >= trivialRatio;
  }

  const direction = underParallelized
    ? 'under-parallelized'
    : overDelegated
      ? 'over-delegated'
      : 'balanced';
  const verdict = underParallelized || overDelegated ? 'would-nudge' : 'ok';

  appendJsonl(logPath, {
    ts: new Date().toISOString(),
    event: eventName,
    session_id: sessionId,
    direct_calls: directCalls,
    agent_dispatches: agentDispatches,
    bg_count: bgCount,
    children_seen: children.length,
    trivial_children: trivialChildren,
    direction,
    verdict,
    in_scope: true,
    false_positive: false,
  });

  if (verdict !== 'would-nudge') return;

  if (mode === 'enforce') {
    const cooldownSec = Number(satCfg.cooldownSeconds ?? 1200);
    const cooldownFile = path.join(stateDir, 'saturation-cooldown.json');
    const cooldownMap = readJsonSafe(cooldownFile, {}) || {};
    const key = `${sanitizeId(sessionId)}:${eventName}`;
    const now = Date.now();
    if (cooldownSec > 0 && typeof cooldownMap[key] === 'number' && now - cooldownMap[key] < cooldownSec * 1000) {
      return;
    }
    cooldownMap[key] = now;
    atomicWriteJson(cooldownFile, cooldownMap);

    const reason = underParallelized
      ? `[SATURATION GUARD] Turn executed ${directCalls} direct tool calls with 0 Agent dispatches and 0 background tasks. Split independent exploration/edits across focused subagents or state the governing dispatch inhibitor.`
      : `[SATURATION GUARD] Over-delegation detected: ${trivialChildren}/${children.length} subagents made <=${maxTrivialCalls} tool calls. Keep trivial lookups inline or batch related checks into a single worker.`;
    emitBlockStop(reason);
  } else if (process.env.HARNESS_SATURATION_OBSERVE_SILENT !== '1') {
    // Observe mode stays quiet by default unless surfaced; log row above is primary output.
    void emitAdditionalContext;
  }
}

if (isMainModule(import.meta.url)) {
  await runHook('HARNESS_SATURATION_GUARD', main);
}
