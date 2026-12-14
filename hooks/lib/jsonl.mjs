import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Resolve harness state directory (HARNESS_STATE_DIR or ~/.claude/harness-state) and ensure it exists.
 * @returns {string}
 */
export function resolveStateDir() {
  const dir = process.env.HARNESS_STATE_DIR
    ? path.resolve(process.env.HARNESS_STATE_DIR)
    : path.join(os.homedir(), '.claude', 'harness-state');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Sanitize an arbitrary ID string for safe cross-platform filenames.
 * @param {string} raw
 * @param {string} [fallback]
 * @returns {string}
 */
export function sanitizeId(raw, fallback = 'default') {
  const cleaned = String(raw ?? '').trim().replace(/[^A-Za-z0-9._-]/g, '_');
  return cleaned || fallback;
}

/**
 * Atomically write a UTF-8 string or Buffer using same-directory temp file + rename.
 * @param {string} filePath
 * @param {string | Buffer} data
 */
export function atomicWriteFile(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  );
  try {
    fs.writeFileSync(tmpPath, data);
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore temp cleanup failures
    }
    throw err;
  }
}

/**
 * Atomically serialize and write JSON to filePath.
 * @param {string} filePath
 * @param {any} obj
 * @param {boolean} [pretty]
 */
export function atomicWriteJson(filePath, obj, pretty = false) {
  const text = `${JSON.stringify(obj, null, pretty ? 2 : 0)}\n`;
  atomicWriteFile(filePath, Buffer.from(text, 'utf8'));
}

/**
 * Read and parse a JSON file safely, returning fallback on missing/malformed files.
 * @param {string} filePath
 * @param {any} [fallback]
 * @returns {any}
 */
export function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/**
 * Append a single JSONL record atomically as one newline-terminated UTF-8 write.
 * @param {string} filePath
 * @param {Record<string, any>} record
 */
export function appendJsonl(filePath, record) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, `${JSON.stringify(record)}\n`, 'utf8');
}

/**
 * Read a JSONL file into parsed rows while counting malformed lines.
 * @param {string} filePath
 * @returns {{ rows: Record<string, any>[], badLines: number }}
 */
export function readJsonl(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { rows: [], badLines: 0 };
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const rows = [];
  let badLines = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      rows.push(JSON.parse(trimmed));
    } catch {
      badLines += 1;
    }
  }
  return { rows, badLines };
}
