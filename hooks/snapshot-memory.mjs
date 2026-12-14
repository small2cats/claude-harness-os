import fs from 'node:fs';
import path from 'node:path';
import {
  readHookInput,
  parseCliArgs,
  emitAdditionalContext,
  runHook,
  isMainModule,
} from './lib/io.mjs';
import { resolveProjectDir, loadConfig, resolveHookMode } from './lib/config.mjs';
import { atomicWriteJson } from './lib/jsonl.mjs';
import { toPosixPath } from './lib/paths.mjs';

function formatTimestampDir(date = new Date()) {
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return [
    date.getUTCFullYear(),
    pad(date.getUTCMonth() + 1),
    pad(date.getUTCDate()),
  ].join('-') + '_' + [
    pad(date.getUTCHours()),
    pad(date.getUTCMinutes()),
    pad(date.getUTCSeconds()),
  ].join('-') + `-${pad(date.getUTCMilliseconds(), 3)}`;
}

function collectFiles(dirPath, allowedExts, excludeNames, maxFileBytes) {
  if (!fs.existsSync(dirPath)) return [];
  const results = [];
  for (const name of fs.readdirSync(dirPath)) {
    const full = path.join(dirPath, name);
    let st;
    try {
      st = fs.statSync(full);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    const ext = path.extname(name).toLowerCase();
    if (!allowedExts.has(ext)) continue;
    if (excludeNames.has(name)) continue;
    if (maxFileBytes > 0 && st.size > maxFileBytes) continue;
    results.push({ name, full, size: st.size });
  }
  return results;
}

function pruneSnapshots(snapshotsRoot, retentionDays, maxSnapshots) {
  if (!fs.existsSync(snapshotsRoot)) return;
  const cutoffMs = Date.now() - retentionDays * 86400 * 1000;
  let dirs = [];
  for (const entry of fs.readdirSync(snapshotsRoot)) {
    const full = path.join(snapshotsRoot, entry);
    try {
      const st = fs.statSync(full);
      if (st.isDirectory()) {
        dirs.push({ name: entry, full, mtimeMs: st.mtimeMs });
      }
    } catch {
      continue;
    }
  }

  // Stage 1: prune snapshots older than retentionDays
  const kept = [];
  for (const d of dirs) {
    if (d.mtimeMs < cutoffMs) {
      fs.rmSync(d.full, { recursive: true, force: true });
    } else {
      kept.push(d);
    }
  }

  // Stage 2: enforce maxSnapshots count keeping newest
  kept.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  for (const extra of kept.slice(maxSnapshots)) {
    fs.rmSync(extra.full, { recursive: true, force: true });
  }
}

export async function main() {
  const { flags } = parseCliArgs();
  const { ok, payload } = readHookInput();
  const safePayload = ok && payload ? payload : {};

  const projectDir = resolveProjectDir(safePayload);
  const config = loadConfig(projectDir);
  const mode = resolveHookMode(config, 'snapshotMemory', 'HARNESS_SNAPSHOT_MEMORY');
  if (mode === 'off') return;

  const snapCfg = config.hooks?.snapshotMemory || {};
  const memDir = path.resolve(projectDir, snapCfg.memoryDir || 'memory');
  if (!fs.existsSync(memDir)) return;

  const snapshotsRoot = path.join(memDir, '.snapshots');
  const eventHint = String(
    flags.mode || safePayload.hook_event_name || process.env.CLAUDE_HOOK_EVENT_NAME || 'precompact'
  ).toLowerCase();

  if (eventHint === 'sessionstart') {
    const source = String(safePayload.source || 'compact').toLowerCase();
    if (source && source !== 'compact') return;
    if (!fs.existsSync(snapshotsRoot)) return;

    const dirs = fs
      .readdirSync(snapshotsRoot)
      .map((name) => {
        const full = path.join(snapshotsRoot, name);
        try {
          const st = fs.statSync(full);
          return st.isDirectory() ? { name, full, mtimeMs: st.mtimeMs } : null;
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));

    if (dirs.length === 0) return;
    const latestRel = toPosixPath(path.relative(projectDir, dirs[0].full));
    emitAdditionalContext(
      'SessionStart',
      `[SNAPSHOT-MEMORY] Pre-compaction snapshot available at '${latestRel}' (${dirs[0].name}).`
    );
    return;
  }

  // PreCompact snapshot creation
  const excludeNames = new Set(snapCfg.excludeLargeFiles || []);
  const maxFileBytes = Number(snapCfg.maxFileBytes ?? 262144);
  const retentionDays = Number(snapCfg.retentionDays ?? 14);
  const maxSnapshots = Number(snapCfg.maxSnapshots ?? 30);

  const stamp = formatTimestampDir();
  const snapDir = path.join(snapshotsRoot, stamp);
  fs.mkdirSync(snapDir, { recursive: true });

  const copied = [];
  const topFiles = collectFiles(memDir, new Set(['.md', '.json']), excludeNames, maxFileBytes);
  for (const f of topFiles) {
    fs.copyFileSync(f.full, path.join(snapDir, f.name));
    copied.push(f.name);
  }

  const decisionsDir = path.join(memDir, 'decisions');
  const decFiles = collectFiles(decisionsDir, new Set(['.md']), excludeNames, maxFileBytes);
  if (decFiles.length > 0) {
    fs.mkdirSync(path.join(snapDir, 'decisions'), { recursive: true });
    for (const f of decFiles) {
      fs.copyFileSync(f.full, path.join(snapDir, 'decisions', f.name));
      copied.push(`decisions/${f.name}`);
    }
  }

  atomicWriteJson(
    path.join(snapDir, '_manifest.json'),
    {
      snapshot: stamp,
      trigger: safePayload.hook_event_name || 'PreCompact',
      created_at: new Date().toISOString(),
      file_count: copied.length,
      files: copied,
    },
    true
  );

  pruneSnapshots(snapshotsRoot, retentionDays, maxSnapshots);
}

if (isMainModule(import.meta.url)) {
  await runHook('HARNESS_SNAPSHOT_MEMORY', main);
}
