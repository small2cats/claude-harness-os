import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  readStdinRaw,
  parseJsonSafe,
  isMainModule,
} from '../hooks/lib/io.mjs';
import {
  resolveStateDir,
  sanitizeId,
  readJsonSafe,
  atomicWriteJson,
} from '../hooks/lib/jsonl.mjs';

export const STALE_DISPLAY_MS = 600000; // 10 minutes
export const DEFAULT_WRITE_GAP_MS = 20000;

function makePalette(noColor) {
  if (noColor) {
    return {
      reset: '',
      dim: '',
      bold: '',
      green: '',
      yellow: '',
      red: '',
      cyan: '',
      magenta: '',
    };
  }
  return {
    reset: '\x1b[0m',
    dim: '\x1b[2m',
    bold: '\x1b[1m',
    green: '\x1b[32m',
    yellow: '\x1b[33m',
    red: '\x1b[31m',
    cyan: '\x1b[36m',
    magenta: '\x1b[35m',
  };
}

function pctColor(pct, c) {
  if (pct >= 80) return c.red;
  if (pct >= 50) return c.yellow;
  return c.green;
}

export function formatResetTime(unixSec, nowMs = Date.now()) {
  const sec = Number(unixSec);
  if (!Number.isFinite(sec) || sec <= 0) return '';
  const dt = new Date(sec * 1000);
  const now = new Date(nowMs);
  let hours = dt.getHours();
  const mins = String(dt.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'p' : 'a';
  hours = hours % 12 || 12;
  const clock = `${hours}:${mins}${ampm}`;
  if (dt.toDateString() === now.toDateString()) {
    return `@${clock}`;
  }
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return `@${days[dt.getDay()]} ${clock}`;
}

function formatAge(ageMs) {
  if (!Number.isFinite(ageMs) || ageMs < 0) return 'stale';
  const sec = Math.floor(ageMs / 1000);
  if (sec < 90) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  if (mins < 90) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h`;
}

export function resolveAccountName(env = process.env) {
  const explicit = String(env.HARNESS_CLAUDE_ACCOUNT || '').trim().toLowerCase();
  return explicit || 'default';
}

export function resolveCachePath(account, env = process.env) {
  const usageDir = env.HARNESS_STATUSLINE_CACHE_DIR
    ? path.resolve(env.HARNESS_STATUSLINE_CACHE_DIR)
    : path.join(resolveStateDir(), 'usage');
  return path.join(usageDir, `${sanitizeId(account, 'default')}.json`);
}

/**
 * Atomic no-clobber rate_limits cache writeback with never-invent-clearance protection.
 */
export function writeRateLimitsCache(cachePath, payload, account, options = {}) {
  const rl = payload?.rate_limits;
  if (!rl || typeof rl !== 'object') return null;

  const fiveVal = Number(rl.five_hour?.used_percentage);
  const sevenVal = Number(rl.seven_day?.used_percentage);
  if (!Number.isFinite(fiveVal) && !Number.isFinite(sevenVal)) return null;

  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const existing = readJsonSafe(cachePath, null);
  const minWriteGapMs =
    options.minWriteGapMs !== undefined
      ? Number(options.minWriteGapMs)
      : Number(process.env.HARNESS_STATUSLINE_WRITE_GAP_MS ?? DEFAULT_WRITE_GAP_MS);

  if (existing && existing.src === 'stdin' && typeof existing.ts === 'number') {
    const gap = nowMs - existing.ts;
    if (gap >= 0 && gap < minWriteGapMs) {
      return existing;
    }
  }

  // No-clobber merge preserving poller-only fields (status, fallback, rep, etc.)
  const out = existing && typeof existing === 'object' ? { ...existing } : {};
  out.account = account;
  out.ts = nowMs;
  out.src = 'stdin';

  if (Number.isFinite(fiveVal)) {
    out.fiveH = Math.round(fiveVal * 10) / 10;
    if (Number.isFinite(Number(rl.five_hour?.resets_at))) {
      out.fiveH_reset = Number(rl.five_hour.resets_at);
    }
  }
  if (Number.isFinite(sevenVal)) {
    out.sevenD = Math.round(sevenVal * 10) / 10;
    if (Number.isFinite(Number(rl.seven_day?.resets_at))) {
      out.sevenD_reset = Number(rl.seven_day.resets_at);
    }
  }

  // Never-invent-clearance invariant:
  // Only promote status upward to 'rejected'; never guess 'allowed' from <100% rate_limits.
  const worst = Math.max(Number.isFinite(fiveVal) ? fiveVal : 0, Number.isFinite(sevenVal) ? sevenVal : 0);
  if (worst >= 100) {
    out.status = 'rejected';
  } else if (existing?.status === 'rejected') {
    out.status = 'rejected';
    delete out.pollTs;
  }

  atomicWriteJson(cachePath, out);
  return out;
}

export function readPendingDecisions(projectDir) {
  if (!projectDir) return { decisionCount: 0, buildCount: 0 };
  const candidates = [
    path.join(projectDir, 'memory', '.pending-decisions.json'),
    path.join(projectDir, 'memory', '.pending-po-decisions.json'),
  ];
  for (const p of candidates) {
    const data = readJsonSafe(p, null);
    if (!data || typeof data !== 'object') continue;
    const items = Array.isArray(data.items) ? data.items : [];
    const n =
      typeof data.decisionCount === 'number'
        ? data.decisionCount
        : items.filter((it) => it && it.needsDecision).length;
    const b =
      typeof data.buildCount === 'number'
        ? data.buildCount
        : items.filter((it) => it && it.owner === 'build').length;
    return { decisionCount: n, buildCount: b };
  }
  return { decisionCount: 0, buildCount: 0 };
}

function formatMetric(label, val, fromCache, cacheStale, resetSec, nowMs, c) {
  if (!Number.isFinite(val)) {
    return `${c.dim}${label} --%${c.reset}`;
  }
  const rounded = Math.round(val);
  const reset = resetSec ? ` ${c.dim}${formatResetTime(resetSec, nowMs)}${c.reset}` : '';
  if (fromCache && cacheStale) {
    return `${c.dim}${label} ~${rounded}%${reset}${c.reset}`;
  }
  const color = pctColor(rounded, c);
  return `${c.dim}${label}${c.reset} ${color}${rounded}%${c.reset}${reset}`;
}

/**
 * Render multi-line statusline string from payload + optional cached usage snapshot.
 */
export function renderStatusline(payload, options = {}) {
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const noColor = Boolean(
    options.noColor !== undefined ? options.noColor : process.env.NO_COLOR
  );
  const c = makePalette(noColor);

  const account = options.account || resolveAccountName();
  const cachePath = options.cachePath || resolveCachePath(account);
  const preWriteCache = options.cache !== undefined ? options.cache : readJsonSafe(cachePath, null);

  if (options.writeCache !== false) {
    writeRateLimitsCache(cachePath, payload, account, {
      nowMs,
      minWriteGapMs: options.minWriteGapMs,
    });
  }

  const modelName = String(payload?.model?.display_name || payload?.model?.id || 'Claude');
  const ctxPct = Number(payload?.context_window?.used_percentage);

  const rl = payload?.rate_limits || {};
  const hasCache = Boolean(preWriteCache && typeof preWriteCache === 'object');
  const cacheAgeMs =
    hasCache && typeof preWriteCache.ts === 'number' ? nowMs - preWriteCache.ts : null;
  const cacheStale =
    cacheAgeMs === null ? false : !(cacheAgeMs >= 0 && cacheAgeMs < STALE_DISPLAY_MS);

  const cacheFive = hasCache && Number.isFinite(Number(preWriteCache.fiveH)) ? Number(preWriteCache.fiveH) : NaN;
  const stdinFive = Number.isFinite(Number(rl.five_hour?.used_percentage)) ? Number(rl.five_hour.used_percentage) : NaN;
  const fiveFromCache = Number.isFinite(cacheFive);
  const fiveVal = fiveFromCache ? cacheFive : stdinFive;
  const fiveReset = fiveFromCache ? preWriteCache.fiveH_reset : rl.five_hour?.resets_at;

  const cacheSeven = hasCache && Number.isFinite(Number(preWriteCache.sevenD)) ? Number(preWriteCache.sevenD) : NaN;
  const stdinSeven = Number.isFinite(Number(rl.seven_day?.used_percentage)) ? Number(rl.seven_day.used_percentage) : NaN;
  const sevenFromCache = Number.isFinite(cacheSeven);
  const sevenVal = sevenFromCache ? cacheSeven : stdinSeven;
  const sevenReset = sevenFromCache ? preWriteCache.sevenD_reset : rl.seven_day?.resets_at;

  const sep = `${c.dim} · ${c.reset}`;
  const segments = [];
  if (account !== 'default') {
    segments.push(`${c.magenta}[${account}]${c.reset}`);
  }
  segments.push(`${c.cyan}[${modelName}]${c.reset}`);
  segments.push(formatMetric('ctx', ctxPct, false, false, null, nowMs, c));
  segments.push(formatMetric('5h', fiveVal, fiveFromCache, cacheStale, fiveReset, nowMs, c));

  if (Number.isFinite(sevenVal)) {
    segments.push(formatMetric('7d', sevenVal, sevenFromCache, cacheStale, sevenReset, nowMs, c));
  }

  if (cacheAgeMs !== null) {
    segments.push(`${c.dim}${formatAge(cacheAgeMs)}${c.reset}`);
  }

  const lines = [segments.join(sep)];

  const sessionName = typeof payload?.session_name === 'string' ? payload.session_name.trim() : '';
  if (sessionName) {
    lines.push(`${c.bold}${c.cyan}${sessionName}${c.reset}`);
  }

  const projectDir = payload?.workspace?.project_dir || payload?.cwd || '';
  const pending = readPendingDecisions(projectDir);
  if (pending.decisionCount > 0 || pending.buildCount > 0) {
    const parts = [];
    if (pending.decisionCount > 0) {
      parts.push(
        `${c.bold}${c.yellow}[!] ${pending.decisionCount} need${pending.decisionCount === 1 ? 's' : ''} you${c.reset}`
      );
    }
    if (pending.buildCount > 0) {
      parts.push(`${c.dim}${pending.buildCount} build${c.reset}`);
    }
    lines.push(parts.join(`${c.dim} · ${c.reset}`));
  }

  return lines.join('\n');
}

export function main() {
  const timer = setTimeout(() => process.exit(0), 2000);
  timer.unref();
  try {
    const raw = readStdinRaw();
    const { ok, value } = parseJsonSafe(raw);
    if (!ok || !value) return;
    const output = renderStatusline(value);
    if (output) process.stdout.write(`${output}\n`);
  } catch {
    // Statusline strictly never throws
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
