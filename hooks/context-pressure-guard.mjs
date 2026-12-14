import fs from 'node:fs';
import path from 'node:path';
import {
  readHookInput,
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
import { extractMaxTailUsage } from './lib/transcript.mjs';

export const C11_BANNED_TERMS = [
  'context', 'token', 'capacity', 'limit', 'budget', 'running out',
  'filling up', 'full', 'compact', 'room', 'space', 'reserve',
  'margin', 'deplet', 'headroom', 'remaining', 'left', 'shorten',
  'brief', 'hurry', 'degrad', 'quality', 'invent', 'drift',
  'window', 'size', 'exhaust', 'low on', 'short on',
];

function inferContextWindow(modelName, fallbackWindow) {
  const m = String(modelName || '').toLowerCase();
  if (!m) return fallbackWindow;
  if (m.includes('haiku')) return 200000;
  if (m.includes('[1m]')) return 1000000;
  return fallbackWindow;
}

function scrubSliceLabel(slice) {
  const raw = String(slice || 'current-slice').trim() || 'current-slice';
  const lower = raw.toLowerCase();
  for (const term of C11_BANNED_TERMS) {
    if (lower.includes(term)) {
      return 'current-slice';
    }
  }
  return raw;
}

export function buildCheckpointMessage(slice) {
  const safeSlice = scrubSliceLabel(slice);
  return [
    `[CHAIN CHECKPOINT] Slice '${safeSlice}' reached a planned campaign milestone.`,
    `Finish the unit of work currently underway and do not begin a new unit.`,
    `Complete the closeout steps: verify deliverables against acceptance criteria, record durable handoff notes, write the successor prompt naming the next slice, commit scoped changes, and stop.`,
    `Complete every check thoroughly; later items belong to the next scheduled slice.`,
  ].join(' ');
}

export async function main() {
  const planDirRaw = (process.env.HARNESS_CHAIN_PLANDIR || '').trim();
  const sliceRaw = (process.env.HARNESS_CHAIN_SLICE || '').trim();

  // Active ONLY when BOTH chain variables are set (zero impact on normal interactive sessions)
  if (!planDirRaw || !sliceRaw) return;

  const { ok, payload } = readHookInput();
  if (!ok || !payload) return;

  const projectDir = resolveProjectDir(payload);
  const config = loadConfig(projectDir);
  const mode = resolveHookMode(config, 'contextPressure', 'HARNESS_CONTEXT_PRESSURE');
  if (mode === 'off') return;

  const transcriptPath = typeof payload.transcript_path === 'string' ? payload.transcript_path.trim() : '';
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return;

  const planDir = path.resolve(planDirRaw);
  const closeoutsDir = path.join(planDir, '_closeouts');
  const safeSlice = sanitizeId(sliceRaw, 'slice');
  const markerPath = path.join(closeoutsDir, `${safeSlice}-handoff-due.json`);

  // Idempotent: once tripped for a slice, stay silent on subsequent tool calls
  if (fs.existsSync(markerPath)) return;

  const stateDir = resolveStateDir();
  const stampPath = path.join(stateDir, 'context-pressure-stamp.json');
  const throttleSec = Number(
    process.env.HARNESS_CONTEXT_PRESSURE_THROTTLE_SECONDS ??
      config.hooks?.contextPressure?.throttleSeconds ??
      45
  );
  const stampKey = `${planDir}::${safeSlice}::${path.resolve(transcriptPath)}`;
  const nowMs = Date.now();
  const stamps = readJsonSafe(stampPath, {}) || {};

  if (throttleSec > 0 && typeof stamps[stampKey] === 'number') {
    if (nowMs - stamps[stampKey] < throttleSec * 1000) {
      return;
    }
  }
  stamps[stampKey] = nowMs;
  atomicWriteJson(stampPath, stamps);

  const usage = extractMaxTailUsage(transcriptPath, 400);
  if (usage.maxTokens <= 0) return;

  const absoluteCeiling = Number(
    process.env.HARNESS_CHAIN_CTX_CEILING ||
      config.hooks?.contextPressure?.absoluteCeiling ||
      150000
  );
  const pctThreshold = Number(
    process.env.HARNESS_CHAIN_CTX_PCT ||
      config.hooks?.contextPressure?.pctThreshold ||
      0.65
  );
  const configuredWindow = Number(
    process.env.HARNESS_CHAIN_CTX_WINDOW ||
      config.hooks?.contextPressure?.contextWindow ||
      200000
  );
  const contextWindow = inferContextWindow(usage.model, configuredWindow);

  const hitAbsolute = absoluteCeiling > 0 && usage.maxTokens >= absoluteCeiling;
  const hitPercent = contextWindow > 0 && usage.maxTokens >= pctThreshold * contextWindow;

  if (!hitAbsolute && !hitPercent) {
    // C6 negative control: zero stdout and zero marker files created
    return;
  }

  const trippedOn =
    hitAbsolute && hitPercent
      ? 'absolute+percent'
      : hitAbsolute
        ? 'absolute'
        : 'percent';

  const marker = {
    slice: sliceRaw,
    tripped_on: trippedOn,
    tokens: usage.maxTokens,
    latest_tokens: usage.latestTokens,
    context_window: contextWindow,
    pct: contextWindow > 0 ? Number((usage.maxTokens / contextWindow).toFixed(4)) : 0,
    absolute_ceiling: absoluteCeiling,
    pct_threshold: pctThreshold,
    model: usage.model || 'unknown',
    session_id: payload.session_id || 'unknown',
    transcript_path: transcriptPath,
    at: new Date(nowMs).toISOString(),
  };

  fs.mkdirSync(closeoutsDir, { recursive: true });
  atomicWriteJson(markerPath, marker, true);
  appendJsonl(path.join(closeoutsDir, '_truncation-log.jsonl'), marker);

  emitAdditionalContext('PostToolUse', buildCheckpointMessage(sliceRaw));
}

if (isMainModule(import.meta.url)) {
  await runHook('HARNESS_CONTEXT_PRESSURE', main);
}
