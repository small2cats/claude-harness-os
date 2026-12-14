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
import { resolveStateDir, appendJsonl, readJsonSafe } from './lib/jsonl.mjs';
import { toPosixPath } from './lib/paths.mjs';

const BINARY_EXT_RE = /\.(png|jpe?g|gif|bmp|webp|svg|pdf|ipynb|dll|exe|zip|gz|tgz|tar|woff2?|ttf|bin|dat)$/i;

function hasActivePermit(stateDir, filePath) {
  const permitDir = path.join(stateDir, 'bulk-permits');
  if (!fs.existsSync(permitDir)) return false;
  const targetNorm = toPosixPath(path.resolve(filePath)).toLowerCase();
  const now = Date.now();

  let entries = [];
  try {
    entries = fs.readdirSync(permitDir).filter((f) => f.endsWith('.json'));
  } catch {
    return false;
  }

  for (const file of entries) {
    const p = readJsonSafe(path.join(permitDir, file));
    if (!p) continue;
    if (p.expiry && Date.parse(p.expiry) < now) continue;
    if (p.tool !== 'Read') continue;
    if (p.reason !== 'edit-target' && p.reason !== 'diagnostic-replay') continue;
    const coord = toPosixPath(path.resolve(String(p.coordinate || ''))).toLowerCase();
    if (coord === targetNorm) return true;
  }
  return false;
}

export function estimateReadSliceBytes(filePath, offset, limit) {
  const limitNum = Number(limit || 0);
  if (limitNum > 0) {
    const text = fs.readFileSync(filePath, 'utf8');
    const lines = text.split(/\r?\n/);
    const start = Math.max(0, (Number(offset || 1)) - 1);
    const end = Math.min(lines.length, start + limitNum);
    const slice = lines.slice(start, end).join('\n');
    return Buffer.byteLength(slice, 'utf8');
  }
  return fs.statSync(filePath).size;
}

export async function main() {
  const { ok, payload } = readHookInput();
  if (!ok || !payload) return;
  if (payload.tool_name && payload.tool_name !== 'Read') return;

  const projectDir = resolveProjectDir(payload);
  const config = loadConfig(projectDir);
  const mode = resolveHookMode(config, 'bulkAdmission', 'HARNESS_BULK_ADMISSION');
  if (mode === 'off') return;

  const ti = payload.tool_input || {};
  const filePath = typeof ti.file_path === 'string' ? ti.file_path.trim() : '';
  if (!filePath || !fs.existsSync(filePath)) return;
  if (BINARY_EXT_RE.test(filePath)) return;

  const stateDir = resolveStateDir();
  if (hasActivePermit(stateDir, filePath)) return;

  const maxReadBytes = Number(
    process.env.HARNESS_BULK_MAX_BYTES || config.hooks?.bulkAdmission?.maxReadBytes || 20480
  );
  const sliceBytes = estimateReadSliceBytes(filePath, ti.offset, ti.limit);
  if (sliceBytes <= maxReadBytes) return;

  const estTokens = Math.round(sliceBytes / 4);
  const verdict = mode === 'enforce' ? 'deny' : 'would-deny';

  appendJsonl(path.join(stateDir, 'bulk-admission.jsonl'), {
    ts: new Date().toISOString(),
    hook: 'bulk-admission-preflight',
    session_id: payload.session_id || 'unknown',
    file_path: toPosixPath(filePath),
    slice_bytes: sliceBytes,
    threshold_bytes: maxReadBytes,
    est_tokens: estTokens,
    verdict,
    in_scope: true,
    false_positive: false,
  });

  const reason = `Oversized Read (~${estTokens} tokens, ${sliceBytes} bytes > ${maxReadBytes}-byte ceiling) on '${filePath}'. Use targeted offset/limit slicing or delegate to a reader subagent.`;
  if (mode === 'enforce') {
    emitDeny(reason, 'PreToolUse');
  } else {
    emitAdditionalContext('PreToolUse', `[BULK-ADMISSION observe] ${reason}`);
  }
}

if (isMainModule(import.meta.url)) {
  await runHook('HARNESS_BULK_ADMISSION', main);
}
