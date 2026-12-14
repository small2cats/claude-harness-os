import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { parseCliArgs, isMainModule } from '../../hooks/lib/io.mjs';

export class MutationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'MutationError';
    this.code = code;
  }
}

function stripBomAndOuterNewlines(buf) {
  let out = buf;
  if (out.length >= 3 && out[0] === 0xef && out[1] === 0xbb && out[2] === 0xbf) {
    out = out.subarray(3);
  }
  let start = 0;
  let end = out.length;
  while (start < end && (out[start] === 0x0d || out[start] === 0x0a)) start += 1;
  while (end > start && (out[end - 1] === 0x0d || out[end - 1] === 0x0a)) end -= 1;
  return out.subarray(start, end);
}

function toCrlfBuffer(buf) {
  const bytes = [];
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i] === 0x0a && (i === 0 || buf[i - 1] !== 0x0d)) {
      bytes.push(0x0d, 0x0a);
    } else {
      bytes.push(buf[i]);
    }
  }
  return Buffer.from(bytes);
}

function countSubBuffer(haystack, needle) {
  if (needle.length === 0) return 0;
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    count += 1;
    pos = idx + needle.length;
  }
  return count;
}

function countByte(buf, byteVal) {
  let c = 0;
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i] === byteVal) c += 1;
  }
  return c;
}

export function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Byte-mode, newline-preserving literal needle/replacement mutator.
 * Aborts loudly if needle is empty, absent, no-op, or ambiguous.
 */
export function applyByteMutation(targetPath, needlePath, replacementPath) {
  const srcBuf = fs.readFileSync(targetPath);
  const rawNeedle = stripBomAndOuterNewlines(fs.readFileSync(needlePath));
  const rawRepl = stripBomAndOuterNewlines(fs.readFileSync(replacementPath));

  if (rawNeedle.length === 0) {
    throw new MutationError('EMPTY_NEEDLE', `Needle file '${needlePath}' is empty.`);
  }

  const crlfNeedle = toCrlfBuffer(rawNeedle);
  const asIsCount = countSubBuffer(srcBuf, rawNeedle);
  const crlfCount =
    Buffer.compare(crlfNeedle, rawNeedle) !== 0 ? countSubBuffer(srcBuf, crlfNeedle) : 0;

  if (asIsCount > 0 && crlfCount > 0) {
    throw new MutationError(
      'AMBIGUOUS_LINE_ENDINGS',
      `Target '${targetPath}' contains mixed line endings matching both LF and CRLF forms of needle.`
    );
  }

  let activeNeedle = rawNeedle;
  let activeRepl = rawRepl;
  let matchCount = asIsCount;

  if (asIsCount === 0 && crlfCount > 0) {
    activeNeedle = crlfNeedle;
    activeRepl = toCrlfBuffer(rawRepl);
    matchCount = crlfCount;
  }

  if (matchCount === 0) {
    throw new MutationError(
      'ABSENT_NEEDLE',
      `Needle not found in '${targetPath}' (0 matches).`
    );
  }
  if (matchCount > 1) {
    throw new MutationError(
      'AMBIGUOUS_NEEDLE',
      `Ambiguous needle in '${targetPath}': found ${matchCount} occurrences (expected exactly 1).`
    );
  }
  if (Buffer.compare(activeNeedle, activeRepl) === 0) {
    throw new MutationError(
      'NOOP_MUTATION',
      `Needle and replacement produce identical bytes in '${targetPath}'.`
    );
  }

  const idx = srcBuf.indexOf(activeNeedle);
  const outBuf = Buffer.concat([
    srcBuf.subarray(0, idx),
    activeRepl,
    srcBuf.subarray(idx + activeNeedle.length),
  ]);

  fs.writeFileSync(targetPath, outBuf);
  const readBack = fs.readFileSync(targetPath);
  if (Buffer.compare(readBack, outBuf) !== 0) {
    throw new MutationError('READBACK_MISMATCH', `Read-back verification failed for '${targetPath}'.`);
  }

  const expectedCrDelta = countByte(activeRepl, 0x0d) - countByte(activeNeedle, 0x0d);
  const actualCrDelta = countByte(readBack, 0x0d) - countByte(srcBuf, 0x0d);
  if (actualCrDelta !== expectedCrDelta) {
    throw new MutationError(
      'CR_DRIFT',
      `CR byte count drifted outside mutated span (expected delta ${expectedCrDelta}, got ${actualCrDelta}).`
    );
  }

  return {
    originalBuf: srcBuf,
    mutatedBuf: outBuf,
    baselineSha256: sha256Buffer(srcBuf),
    mutatedSha256: sha256Buffer(outBuf),
    lineEndingAdapted: asIsCount === 0 && crlfCount > 0,
  };
}

function runCommand(cmd, cwd) {
  const cleanEnv = { ...process.env };
  delete cleanEnv.NODE_TEST_CONTEXT;
  delete cleanEnv.NODE_TEST_WORKER_ID;
  try {
    const stdout = execSync(cmd, {
      cwd,
      env: cleanEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, output: stdout };
  } catch (err) {
    const combined = `${err.stdout || ''}${err.stderr || ''}`;
    return { code: typeof err.status === 'number' ? err.status : 1, output: combined };
  }
}

/**
 * Run 3-arm mutation proof:
 *   1. Baseline test command MUST pass
 *   2. Inject byte-exact mutation & assert test command FAILS (CAUGHT)
 *   3. Restore original bytes verbatim, verify SHA-256 identity, and assert test command PASSES
 */
export function runSingleMutationProof({ target, needle, replacement, testCmd, cwd = process.cwd(), label = 'mutation' }) {
  const absTarget = path.resolve(cwd, target);
  const absNeedle = path.resolve(cwd, needle);
  const absRepl = path.resolve(cwd, replacement);

  const originalBuf = fs.readFileSync(absTarget);
  const baselineSha256 = sha256Buffer(originalBuf);

  // Arm 1: Baseline
  const arm1 = runCommand(testCmd, cwd);
  if (arm1.code !== 0) {
    throw new MutationError(
      'BASELINE_FAILED',
      `[${label}] Baseline test command failed with exit ${arm1.code}:\n${arm1.output}`
    );
  }

  let mutatedSha256 = '';
  let arm2 = { code: 0, output: '' };

  try {
    // Arm 2: Mutate & assert test fails
    const mut = applyByteMutation(absTarget, absNeedle, absRepl);
    mutatedSha256 = mut.mutatedSha256;
    arm2 = runCommand(testCmd, cwd);
  } finally {
    // Arm 3: Always restore exact original bytes
    fs.writeFileSync(absTarget, originalBuf);
  }

  // Verify byte-exact restore + SHA-256
  const restoredBuf = fs.readFileSync(absTarget);
  const restoredSha256 = sha256Buffer(restoredBuf);
  if (restoredSha256 !== baselineSha256 || Buffer.compare(restoredBuf, originalBuf) !== 0) {
    throw new MutationError(
      'RESTORE_MISMATCH',
      `[${label}] Restored SHA-256 ${restoredSha256} != baseline ${baselineSha256}`
    );
  }

  const arm3 = runCommand(testCmd, cwd);
  if (arm3.code !== 0) {
    throw new MutationError(
      'RESTORE_TEST_FAILED',
      `[${label}] Restored test command failed with exit ${arm3.code}:\n${arm3.output}`
    );
  }

  const verdict = arm2.code !== 0 ? 'CAUGHT' : 'SURVIVED';
  return {
    label,
    target: absTarget,
    baseline_sha256: baselineSha256,
    mutated_sha256: mutatedSha256,
    restored_sha256: restoredSha256,
    arm1_code: arm1.code,
    arm2_code: arm2.code,
    arm3_code: arm3.code,
    verdict,
  };
}

export function runManifestProof(manifestPath, cwdOverride = null) {
  const absManifest = path.resolve(manifestPath);
  const manifestDir = path.dirname(absManifest);
  const cwd = cwdOverride ? path.resolve(cwdOverride) : manifestDir;
  const lines = fs.readFileSync(absManifest, 'utf8').split(/\r?\n/);
  const results = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const cols = line.split('\t');
    if (cols.length < 3) {
      throw new MutationError('INVALID_MANIFEST', `Invalid manifest row: ${line}`);
    }
    const [label, targetRel, testCmd] = cols;
    const needle = path.join(manifestDir, `${label}.needle`);
    const replacement = path.join(manifestDir, `${label}.repl`);
    const res = runSingleMutationProof({
      label,
      target: targetRel,
      needle,
      replacement,
      testCmd,
      cwd,
    });
    results.push(res);
  }
  return results;
}

export function main() {
  const { flags } = parseCliArgs();
  try {
    let results;
    if (flags.manifest) {
      results = runManifestProof(
        String(flags.manifest),
        flags.cwd ? String(flags.cwd) : null
      );
    } else {
      if (!flags.target || !flags.needle || !flags.replacement || !flags['test-cmd']) {
        process.stderr.write(
          'Usage: node tools/mutation-proof/run.mjs --target <file> --needle <file> --replacement <file> --test-cmd "<cmd>" [--cwd <dir>] [--json]\n' +
            '   or: node tools/mutation-proof/run.mjs --manifest <manifest.tsv> [--cwd <dir>] [--json]\n'
        );
        process.exitCode = 2;
        return;
      }
      results = [
        runSingleMutationProof({
          label: flags.label ? String(flags.label) : 'mutation',
          target: String(flags.target),
          needle: String(flags.needle),
          replacement: String(flags.replacement),
          testCmd: String(flags['test-cmd']),
          cwd: flags.cwd ? path.resolve(String(flags.cwd)) : process.cwd(),
        }),
      ];
    }

    const survived = results.filter((r) => r.verdict !== 'CAUGHT');
    if (flags.json) {
      process.stdout.write(
        `${JSON.stringify({ ok: survived.length === 0, results }, null, 2)}\n`
      );
    } else {
      for (const r of results) {
        process.stdout.write(
          `[${r.verdict}] ${r.label} | baseline=${r.baseline_sha256.slice(0, 12)} mutated=${r.mutated_sha256.slice(0, 12)} restored=${r.restored_sha256.slice(0, 12)}\n`
        );
      }
    }
    if (survived.length > 0) {
      process.exitCode = 1;
    }
  } catch (err) {
    if (flags.json) {
      process.stdout.write(
        `${JSON.stringify({ ok: false, error: err.code || 'ERROR', message: err.message })}\n`
      );
    } else {
      process.stderr.write(`MUTATION-PROOF ABORT [${err.code || 'ERROR'}]: ${err.message}\n`);
    }
    process.exitCode = err.code === 'SURVIVED' ? 1 : 2;
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
