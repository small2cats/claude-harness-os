import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Read raw UTF-8 text from stdin (fd 0) without throwing.
 * @returns {string}
 */
export function readStdinRaw() {
  try {
    if (process.stdin.isTTY) {
      return '';
    }
    const chunks = [];
    const buf = Buffer.allocUnsafe(65536);
    while (true) {
      try {
        const bytesRead = fs.readSync(0, buf, 0, buf.length, null);
        if (bytesRead === 0) break;
        chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
      } catch (err) {
        if (err && err.code === 'EAGAIN') {
          continue;
        }
        break;
      }
    }
    return Buffer.concat(chunks).toString('utf8');
  } catch {
    return '';
  }
}

/**
 * Safely parse a JSON object string, returning { ok, value }.
 * Strips UTF-8 BOM and rejects arrays/primitives.
 * @param {string} raw
 * @returns {{ ok: boolean, value: Record<string, any> | null }}
 */
export function parseJsonSafe(raw) {
  if (typeof raw !== 'string') return { ok: false, value: null };
  const trimmed = raw.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return { ok: false, value: null };
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { ok: true, value: parsed };
    }
    return { ok: false, value: null };
  } catch {
    return { ok: false, value: null };
  }
}

/**
 * Read and parse Claude Code hook JSON payload from stdin.
 * Captures raw byte length before parsing for fast-path guards.
 * @returns {{ raw: string, byteLength: number, ok: boolean, payload: Record<string, any> | null }}
 */
export function readHookInput() {
  const raw = readStdinRaw();
  const byteLength = Buffer.byteLength(raw, 'utf8');
  const { ok, value } = parseJsonSafe(raw);
  return { raw, byteLength, ok, payload: value };
}

/**
 * Emit a JSON payload as a single newline-terminated line on stdout.
 * @param {Record<string, any>} obj
 */
export function emitJson(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

/**
 * Emit a Claude Code hookSpecificOutput allow/updatedInput decision.
 * @param {string} hookEventName
 * @param {string} [reason]
 * @param {Record<string, any>} [updatedInput]
 */
export function emitAllow(hookEventName = 'PreToolUse', reason = '', updatedInput = undefined) {
  const hookSpecificOutput = {
    hookEventName,
    permissionDecision: 'allow',
  };
  if (reason) hookSpecificOutput.permissionDecisionReason = reason;
  if (updatedInput !== undefined) hookSpecificOutput.updatedInput = updatedInput;
  emitJson({ hookSpecificOutput });
}

/**
 * Emit a Claude Code PreToolUse deny decision.
 * @param {string} reason
 * @param {string} [hookEventName]
 */
export function emitDeny(reason, hookEventName = 'PreToolUse') {
  emitJson({
    hookSpecificOutput: {
      hookEventName,
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  });
}

/**
 * Emit a Claude Code PreToolUse updatedInput rewrite.
 * @param {Record<string, any>} updatedInput
 * @param {string} [reason]
 * @param {string} [hookEventName]
 */
export function emitUpdatedInput(updatedInput, reason = '', hookEventName = 'PreToolUse') {
  emitAllow(hookEventName, reason, updatedInput);
}

/**
 * Emit additionalContext for PreToolUse, PostToolUse, SessionStart, or Stop.
 * @param {string} hookEventName
 * @param {string} additionalContext
 */
export function emitAdditionalContext(hookEventName, additionalContext) {
  emitJson({
    hookSpecificOutput: {
      hookEventName,
      additionalContext,
    },
  });
}

/**
 * Emit a top-level Stop/SubagentStop blocking decision.
 * @param {string} reason
 */
export function emitBlockStop(reason) {
  emitJson({
    decision: 'block',
    reason,
  });
}

/**
 * Emit a top-level systemMessage notice.
 * @param {string} systemMessage
 */
export function emitSystemMessage(systemMessage) {
  emitJson({ systemMessage });
}

/**
 * Determine whether the current ES module is executed directly as CLI entry.
 * @param {string} importMetaUrl
 * @returns {boolean}
 */
export function isMainModule(importMetaUrl) {
  if (!process.argv[1]) return false;
  try {
    const selfPath = fs.realpathSync(fileURLToPath(importMetaUrl));
    const entryPath = fs.realpathSync(path.resolve(process.argv[1]));
    return selfPath === entryPath;
  } catch {
    return false;
  }
}

const DEFAULT_BOOLEAN_FLAGS = new Set([
  'force',
  'json',
  'no-cost',
  'no-statusline',
  'no-color',
  'silent',
  'help',
]);

/**
 * Lightweight zero-dependency CLI flag parser (--flag value, --flag=value, --bool).
 * @param {string[]} [argv]
 * @param {Set<string>} [booleanFlags]
 * @returns {{ flags: Record<string, string | boolean>, positional: string[] }}
 */
export function parseCliArgs(argv = process.argv.slice(2), booleanFlags = DEFAULT_BOOLEAN_FLAGS) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (!booleanFlags.has(key) && next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

/**
 * Standard fail-open hook wrapper enforcing HARNESS_<KEY>=0 kill switch.
 * Never throws or emits noise to stdout on internal errors.
 * @param {string} killEnvKey
 * @param {() => Promise<void> | void} fn
 */
export async function runHook(killEnvKey, fn) {
  if (killEnvKey && process.env[killEnvKey] === '0') {
    return;
  }
  try {
    await fn();
  } catch {
    // Fail-open invariant: hooks exit 0 silently on internal I/O/runtime faults.
    process.exitCode = 0;
  }
}
