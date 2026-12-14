import fs from 'node:fs';
import path from 'node:path';
import {
  readStdinRaw,
  parseJsonSafe,
  emitAdditionalContext,
  runHook,
  isMainModule,
} from './lib/io.mjs';
import { resolveProjectDir, loadConfig, resolveHookMode } from './lib/config.mjs';
import { resolveStateDir, appendJsonl, readJsonSafe } from './lib/jsonl.mjs';
import { toPosixPath } from './lib/paths.mjs';

const BINARY_EXT_RE = /\.(png|jpe?g|gif|bmp|webp|svg|pdf|ipynb|dll|exe|zip|gz|tgz|tar|woff2?|ttf|bin|dat)$/i;

function extractCoordinate(ti) {
  if (!ti || typeof ti !== 'object') return '';
  for (const key of ['file_path', 'path', 'pattern', 'command', 'url', 'query']) {
    if (typeof ti[key] === 'string' && ti[key].trim()) {
      return ti[key].trim();
    }
  }
  return '';
}

function consumePermit(stateDir, toolName, coordinate) {
  const permitDir = path.join(stateDir, 'bulk-permits');
  if (!fs.existsSync(permitDir) || !coordinate) return false;

  const coordNorm = toPosixPath(coordinate).toLowerCase();
  const now = Date.now();
  let files = [];
  try {
    files = fs.readdirSync(permitDir).filter((f) => f.endsWith('.json'));
  } catch {
    return false;
  }

  for (const file of files) {
    const full = path.join(permitDir, file);
    const p = readJsonSafe(full);
    if (!p) continue;
    if (p.expiry && Date.parse(p.expiry) < now) {
      try {
        fs.unlinkSync(full);
      } catch {
        // ignore stale cleanup errors
      }
      continue;
    }
    const pCoord = toPosixPath(String(p.coordinate || '')).toLowerCase();
    if (p.tool === toolName && (pCoord === coordNorm || path.basename(pCoord) === path.basename(coordNorm) && pCoord === toPosixPath(path.resolve(coordinate)).toLowerCase())) {
      try {
        fs.unlinkSync(full);
      } catch {
        // ignore unlink errors
      }
      return true;
    }
  }
  return false;
}

export async function main() {
  const raw = readStdinRaw();
  if (!raw) return;

  // Fast-path byte length check BEFORE JSON.parse on raw stdin
  const rawBytes = Buffer.byteLength(raw, 'utf8');
  if (rawBytes < 64) return;

  const projectDir = resolveProjectDir();
  const config = loadConfig(projectDir);
  const mode = resolveHookMode(config, 'bulkResult', 'HARNESS_BULK_RESULT');
  if (mode === 'off') return;

  const warnBytes = Number(
    process.env.HARNESS_BULK_WARN_BYTES || config.hooks?.bulkResult?.warnBytes || 20480
  );
  const severeBytes = Number(
    process.env.HARNESS_BULK_SEVERE_BYTES || config.hooks?.bulkResult?.severeBytes || 102400
  );

  // Sub-threshold payloads exit immediately before calling JSON.parse(raw)
  if (rawBytes < warnBytes) return;

  const { ok, value: payload } = parseJsonSafe(raw);
  if (!ok || !payload) return;

  const skipSubagents = config.hooks?.bulkResult?.skipSubagents !== false;
  const isSubagent =
    Boolean(payload.agent_id) ||
    /[\\/]subagents[\\/]/.test(String(payload.transcript_path || ''));
  if (skipSubagents && isSubagent && payload.tool_name !== 'Agent') {
    return;
  }

  const resp = payload.tool_response;
  const respText = typeof resp === 'string' ? resp : JSON.stringify(resp ?? '');
  const respBytes = Buffer.byteLength(respText, 'utf8');
  if (respBytes < warnBytes) return;

  const ti = payload.tool_input || {};
  const assetCoord = String(ti.file_path || ti.url || '').trim();
  const stateDir = resolveStateDir();
  const toolName = String(payload.tool_name || 'unknown');

  if (assetCoord && BINARY_EXT_RE.test(assetCoord)) {
    emitAdditionalContext(
      'PostToolUse',
      `[BULK-RESULT excluded-asset] ${toolName} returned non-text payload (${respBytes} bytes); skipped admission clamp.`
    );
    return;
  }

  const coordinate = extractCoordinate(ti);
  if (consumePermit(stateDir, toolName, coordinate)) {
    appendJsonl(path.join(stateDir, 'bulk-result.jsonl'), {
      ts: new Date().toISOString(),
      hook: 'bulk-result-guard',
      session_id: payload.session_id || 'unknown',
      tool_name: toolName,
      bytes: respBytes,
      verdict: 'permit-honored',
      in_scope: false,
      false_positive: false,
    });
    emitAdditionalContext(
      'PostToolUse',
      `[BULK-RESULT permit-honored] ${toolName} result (${respBytes} bytes) admitted via single-use permit.`
    );
    return;
  }

  const severity = respBytes >= severeBytes ? 'escalated' : 'warn';
  const estTokens = Math.round(respBytes / 4);

  appendJsonl(path.join(stateDir, 'bulk-result.jsonl'), {
    ts: new Date().toISOString(),
    hook: 'bulk-result-guard',
    session_id: payload.session_id || 'unknown',
    tool_name: toolName,
    bytes: respBytes,
    est_tokens: estTokens,
    severity,
    verdict: mode === 'enforce' ? 'clamped-advisory' : 'would-clamp',
    in_scope: true,
    false_positive: false,
  });

  const banner = severity === 'escalated' ? 'BULK-RESULT SEVERE' : 'BULK-RESULT WARN';
  emitAdditionalContext(
    'PostToolUse',
    `[${banner}] ${toolName} output was ${respBytes} bytes (~${estTokens} tokens), exceeding ${warnBytes}-byte threshold. Prefer targeted slices or delegate large reads to a subagent; read-only workers must not write scratch files.`
  );
}

if (isMainModule(import.meta.url)) {
  await runHook('HARNESS_BULK_RESULT', main);
}
