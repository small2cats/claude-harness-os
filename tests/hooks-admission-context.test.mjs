import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { C11_BANNED_TERMS } from '../hooks/context-pressure-guard.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function runHook(hookFile, stdinInput, envOverrides = {}, cwd = REPO_ROOT) {
  const script = path.join(REPO_ROOT, 'hooks', hookFile);
  try {
    const stdout = execFileSync(process.execPath, [script], {
      cwd,
      input: typeof stdinInput === 'string' ? stdinInput : JSON.stringify(stdinInput),
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PROJECT_DIR: cwd, ...envOverrides },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const trimmed = stdout.trim();
    return { code: 0, stdout: trimmed, json: trimmed ? JSON.parse(trimmed) : null };
  } catch (err) {
    return {
      code: typeof err.status === 'number' ? err.status : 1,
      stdout: String(err.stdout || '').trim(),
      stderr: String(err.stderr || '').trim(),
      json: null,
    };
  }
}

test('bulk-admission-preflight: denies oversized Read, allows sliced Read, kill switch, fail-open', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-bulk-adm-'));
  const stateDir = path.join(dir, 'state');
  try {
    const bigFile = path.join(dir, 'big.txt');
    fs.writeFileSync(bigFile, Array.from({ length: 1000 }, (_, i) => `line ${i} ` + 'x'.repeat(30)).join('\n'));
    const imgFile = path.join(dir, 'pic.png');
    fs.writeFileSync(imgFile, Buffer.alloc(30000));

    // Positive trigger (enforce)
    const denyRes = runHook(
      'bulk-admission-preflight.mjs',
      { tool_name: 'Read', tool_input: { file_path: bigFile } },
      { HARNESS_STATE_DIR: stateDir }
    );
    assert.equal(denyRes.code, 0);
    assert.equal(denyRes.json?.hookSpecificOutput?.permissionDecision, 'deny');

    // Observe mode
    const obsRes = runHook(
      'bulk-admission-preflight.mjs',
      { tool_name: 'Read', tool_input: { file_path: bigFile } },
      { HARNESS_STATE_DIR: stateDir, HARNESS_BULK_ADMISSION_MODE: 'observe' }
    );
    assert.equal(obsRes.json?.hookSpecificOutput?.permissionDecision, undefined);
    assert.ok(obsRes.json?.hookSpecificOutput?.additionalContext.includes('BULK-ADMISSION observe'));

    // Negative control: targeted slice under ceiling
    const sliceRes = runHook(
      'bulk-admission-preflight.mjs',
      { tool_name: 'Read', tool_input: { file_path: bigFile, offset: 1, limit: 20 } },
      { HARNESS_STATE_DIR: stateDir }
    );
    assert.equal(sliceRes.json, null);

    // Binary exemption
    const imgRes = runHook(
      'bulk-admission-preflight.mjs',
      { tool_name: 'Read', tool_input: { file_path: imgFile } },
      { HARNESS_STATE_DIR: stateDir }
    );
    assert.equal(imgRes.json, null);

    // Kill switch
    const killed = runHook(
      'bulk-admission-preflight.mjs',
      { tool_name: 'Read', tool_input: { file_path: bigFile } },
      { HARNESS_STATE_DIR: stateDir, HARNESS_BULK_ADMISSION: '0' }
    );
    assert.equal(killed.json, null);

    // Malformed stdin fail-open
    const bad = runHook('bulk-admission-preflight.mjs', '{bad-json', { HARNESS_STATE_DIR: stateDir });
    assert.equal(bad.code, 0);
    assert.equal(bad.stdout, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bulk-result-guard: warn/severe thresholds, subagent skip, permit consume, kill switch, fail-open', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-bulk-res-'));
  const stateDir = path.join(dir, 'state');
  fs.mkdirSync(path.join(stateDir, 'bulk-permits'), { recursive: true });
  try {
    // Sub-threshold fast-path
    const small = runHook(
      'bulk-result-guard.mjs',
      { tool_name: 'Read', tool_response: 'small payload' },
      { HARNESS_STATE_DIR: stateDir }
    );
    assert.equal(small.json, null);

    // Warn (>=20KB)
    const warnOut = runHook(
      'bulk-result-guard.mjs',
      { tool_name: 'Grep', tool_input: { pattern: 'foo' }, tool_response: 'X'.repeat(25000) },
      { HARNESS_STATE_DIR: stateDir }
    );
    assert.ok(warnOut.json?.hookSpecificOutput?.additionalContext.includes('BULK-RESULT WARN'));

    // Severe (>=100KB)
    const sevOut = runHook(
      'bulk-result-guard.mjs',
      { tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: 'Y'.repeat(105000) },
      { HARNESS_STATE_DIR: stateDir }
    );
    assert.ok(sevOut.json?.hookSpecificOutput?.additionalContext.includes('BULK-RESULT SEVERE'));

    // Subagent transcript skip
    const subOut = runHook(
      'bulk-result-guard.mjs',
      {
        tool_name: 'Read',
        transcript_path: '/tmp/sess/subagents/agent-1.jsonl',
        tool_response: 'Z'.repeat(30000),
      },
      { HARNESS_STATE_DIR: stateDir }
    );
    assert.equal(subOut.json, null);

    // One-use permit consumed
    const permitFile = path.join(stateDir, 'bulk-permits', 'p-read.json');
    fs.writeFileSync(
      permitFile,
      JSON.stringify({ tool: 'Read', reason: 'edit-target', coordinate: '/tmp/target.txt' })
    );
    const permitOut = runHook(
      'bulk-result-guard.mjs',
      { tool_name: 'Read', tool_input: { file_path: '/tmp/target.txt' }, tool_response: 'W'.repeat(25000) },
      { HARNESS_STATE_DIR: stateDir }
    );
    assert.ok(permitOut.json?.hookSpecificOutput?.additionalContext.includes('permit-honored'));
    assert.equal(fs.existsSync(permitFile), false);

    // Kill switch + malformed JSON
    const killed = runHook(
      'bulk-result-guard.mjs',
      { tool_name: 'Bash', tool_response: 'W'.repeat(25000) },
      { HARNESS_STATE_DIR: stateDir, HARNESS_BULK_RESULT: '0' }
    );
    assert.equal(killed.json, null);
    const bad = runHook('bulk-result-guard.mjs', 'not json at all ' + 'a'.repeat(25000), { HARNESS_STATE_DIR: stateDir });
    assert.equal(bad.code, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('context-pressure-guard: C6 negative control, C11 29-term vocabulary control, idempotency, kill switch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-ctx-'));
  const stateDir = path.join(dir, 'state');
  const planDir = path.join(dir, 'plan');
  fs.mkdirSync(planDir, { recursive: true });

  try {
    const tLow = path.join(dir, 'low.jsonl');
    fs.writeFileSync(
      tLow,
      JSON.stringify({
        type: 'assistant',
        message: { model: 'claude-sonnet-4-6', usage: { input_tokens: 10000, cache_read_input_tokens: 20000 } },
      }) + '\n'
    );

    // Inactive outside chain
    const nonChain = runHook('context-pressure-guard.mjs', { transcript_path: tLow }, { HARNESS_STATE_DIR: stateDir });
    assert.equal(nonChain.json, null);

    // C6: Active chain + low usage -> empty stdout & NO handoff marker written
    const c6Res = runHook(
      'context-pressure-guard.mjs',
      { transcript_path: tLow, session_id: 'c6-sess' },
      {
        HARNESS_STATE_DIR: stateDir,
        HARNESS_CHAIN_PLANDIR: planDir,
        HARNESS_CHAIN_SLICE: 'slice-c6',
        HARNESS_CONTEXT_PRESSURE_THROTTLE_SECONDS: '0',
      }
    );
    assert.equal(c6Res.stdout, '');
    assert.equal(fs.existsSync(path.join(planDir, '_closeouts', 'slice-c6-handoff-due.json')), false);

    // High usage followed by trailing 0-token record (max-tail protects against masking)
    const tHigh = path.join(dir, 'high.jsonl');
    fs.writeFileSync(
      tHigh,
      [
        JSON.stringify({
          type: 'assistant',
          message: {
            model: 'claude-sonnet-4-6',
            usage: { input_tokens: 30000, cache_read_input_tokens: 105000, cache_creation_input_tokens: 5000 },
          },
        }),
        JSON.stringify({ type: 'assistant', message: { model: 'claude-sonnet-4-6', usage: { input_tokens: 0, output_tokens: 0 } } }),
      ].join('\n') + '\n'
    );

    // Trigger with slice label containing a banned term to verify scrubbing too
    const c11Res = runHook(
      'context-pressure-guard.mjs',
      { transcript_path: tHigh, session_id: 'c11-sess' },
      {
        HARNESS_STATE_DIR: stateDir,
        HARNESS_CHAIN_PLANDIR: planDir,
        HARNESS_CHAIN_SLICE: 'slice-budget-test',
        HARNESS_CONTEXT_PRESSURE_THROTTLE_SECONDS: '0',
      }
    );
    const additionalContext = c11Res.json?.hookSpecificOutput?.additionalContext || '';
    assert.ok(additionalContext.length > 0);

    // C11 exact 29-term assertion
    const lower = additionalContext.toLowerCase();
    for (const term of C11_BANNED_TERMS) {
      assert.equal(
        lower.includes(term),
        false,
        `C11 violation: found banned term '${term}' inside '${additionalContext}'`
      );
    }

    const markerFile = path.join(planDir, '_closeouts', 'slice-budget-test-handoff-due.json');
    assert.equal(fs.existsSync(markerFile), true);
    const marker = JSON.parse(fs.readFileSync(markerFile, 'utf8'));
    assert.equal(marker.tokens, 140000);
    assert.equal(marker.tripped_on, 'percent');

    // Idempotent on second call
    const repeat = runHook(
      'context-pressure-guard.mjs',
      { transcript_path: tHigh, session_id: 'c11-sess' },
      {
        HARNESS_STATE_DIR: stateDir,
        HARNESS_CHAIN_PLANDIR: planDir,
        HARNESS_CHAIN_SLICE: 'slice-budget-test',
        HARNESS_CONTEXT_PRESSURE_THROTTLE_SECONDS: '0',
      }
    );
    assert.equal(repeat.stdout, '');

    // Kill switch + malformed stdin
    const killed = runHook(
      'context-pressure-guard.mjs',
      { transcript_path: tHigh },
      {
        HARNESS_STATE_DIR: stateDir,
        HARNESS_CHAIN_PLANDIR: planDir,
        HARNESS_CHAIN_SLICE: 'slice-other',
        HARNESS_CONTEXT_PRESSURE: '0',
      }
    );
    assert.equal(killed.stdout, '');
    const bad = runHook(
      'context-pressure-guard.mjs',
      '{broken',
      { HARNESS_STATE_DIR: stateDir, HARNESS_CHAIN_PLANDIR: planDir, HARNESS_CHAIN_SLICE: 'slice-other' }
    );
    assert.equal(bad.code, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('saturation-guard: under-parallelization, over-delegation, inhibitor exemption, overnight suppression, kill switch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-sat-'));
  const stateDir = path.join(dir, 'state');
  try {
    // Under-parallelization
    const underT = path.join(dir, 'under.jsonl');
    const directCalls = Array.from({ length: 12 }, (_, i) => ({
      type: 'tool_use',
      id: `d${i}`,
      name: 'Read',
      input: { file_path: `f${i}.mjs` },
    }));
    fs.writeFileSync(
      underT,
      [
        { type: 'user', message: { content: 'Audit modules.' } },
        { type: 'assistant', message: { content: directCalls } },
      ]
        .map((r) => JSON.stringify(r))
        .join('\n') + '\n'
    );
    const underRes = runHook(
      'saturation-guard.mjs',
      { transcript_path: underT, session_id: 'sat-under' },
      { HARNESS_STATE_DIR: stateDir, HARNESS_SATURATION_GUARD_MODE: 'enforce' }
    );
    assert.equal(underRes.json?.decision, 'block');
    assert.ok(underRes.json?.reason.includes('12 direct tool calls'));

    // Admission-awareness exemption
    const inhibT = path.join(dir, 'inhib.jsonl');
    fs.writeFileSync(
      inhibT,
      [
        { type: 'user', message: { content: 'Edit single module.' } },
        {
          type: 'assistant',
          message: {
            content: [
              { type: 'text', text: 'Working inline because of a shared write target across edits.' },
              ...directCalls,
            ],
          },
        },
      ]
        .map((r) => JSON.stringify(r))
        .join('\n') + '\n'
    );
    const inhibRes = runHook(
      'saturation-guard.mjs',
      { transcript_path: inhibT, session_id: 'sat-inhib' },
      { HARNESS_STATE_DIR: stateDir, HARNESS_SATURATION_GUARD_MODE: 'enforce' }
    );
    assert.equal(inhibRes.json, null);

    // Over-delegation (3 trivial children <= 2 calls)
    const overT = path.join(dir, 'over.jsonl');
    const subDir = path.join(dir, 'over', 'subagents');
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(
      overT,
      [
        { type: 'user', message: { content: 'Check 3 files.' } },
        {
          type: 'assistant',
          message: {
            content: [1, 2, 3].map((n) => ({ type: 'tool_use', id: `a${n}`, name: 'Agent', input: {} })),
          },
        },
      ]
        .map((r) => JSON.stringify(r))
        .join('\n') + '\n'
    );
    for (const n of [1, 2, 3]) {
      fs.writeFileSync(
        path.join(subDir, `agent-${n}.jsonl`),
        JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'x', name: 'Read', input: {} }] } }) + '\n'
      );
    }
    const overRes = runHook(
      'saturation-guard.mjs',
      { transcript_path: overT, session_id: 'sat-over' },
      { HARNESS_STATE_DIR: stateDir, HARNESS_SATURATION_GUARD_MODE: 'enforce' }
    );
    assert.equal(overRes.json?.decision, 'block');
    assert.ok(overRes.json?.reason.includes('Over-delegation'));

    // Overnight suppression & Subagent leaf skip
    const overnightRes = runHook(
      'saturation-guard.mjs',
      { transcript_path: underT, session_id: 'sat-on' },
      { HARNESS_STATE_DIR: stateDir, HARNESS_SATURATION_GUARD_MODE: 'enforce', HARNESS_OVERNIGHT_ACTIVE: '1' }
    );
    assert.equal(overnightRes.json, null);

    const leafRes = runHook(
      'saturation-guard.mjs',
      {
        hook_event_name: 'SubagentStop',
        agent_id: 'sub-1',
        agent_type: 'reviewer',
        agent_transcript_path: underT,
        session_id: 'sat-leaf',
      },
      { HARNESS_STATE_DIR: stateDir, HARNESS_SATURATION_GUARD_MODE: 'enforce' }
    );
    assert.equal(leafRes.json, null);

    // Kill switch + malformed JSON
    const killed = runHook(
      'saturation-guard.mjs',
      { transcript_path: underT, session_id: 'sat-kill' },
      { HARNESS_STATE_DIR: stateDir, HARNESS_SATURATION_GUARD: '0' }
    );
    assert.equal(killed.json, null);
    const bad = runHook('saturation-guard.mjs', '{bad', { HARNESS_STATE_DIR: stateDir });
    assert.equal(bad.code, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
