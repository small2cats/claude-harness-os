#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseCliArgs, isMainModule } from '../hooks/lib/io.mjs';
import { C11_BANNED_TERMS } from '../hooks/context-pressure-guard.mjs';
import { analyzeTokenUsage } from '../tools/token-report.mjs';
import { runEfficacyAudit } from '../tools/check-efficacy.mjs';
import { runManifestProof } from '../tools/mutation-proof/run.mjs';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function runHookProcess(hookRel, stdinPayload, envOverrides = {}, cwd = PACKAGE_ROOT) {
  const hookPath = path.join(PACKAGE_ROOT, 'hooks', hookRel);
  const stdout = execFileSync(process.execPath, [hookPath], {
    cwd,
    input: typeof stdinPayload === 'string' ? stdinPayload : JSON.stringify(stdinPayload),
    encoding: 'utf8',
    env: { ...process.env, ...envOverrides },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return stdout.trim() ? JSON.parse(stdout.trim()) : null;
}

function badge(pass, noColor) {
  if (noColor) return pass ? '[PASS]' : '[FAIL]';
  return pass ? '\x1b[32m[PASS]\x1b[0m' : '\x1b[31m[FAIL]\x1b[0m';
}

export function runDemo(options = {}) {
  const noColor = Boolean(options.noColor || process.env.NO_COLOR);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-harness-demo-'));
  const stateDir = path.join(tmpRoot, 'state');
  fs.mkdirSync(stateDir, { recursive: true });

  const steps = [];
  const record = (name, ok, detail) => {
    steps.push({ name, ok, detail });
    if (!options.silent && !options.json) {
      process.stdout.write(`${badge(ok, noColor)} ${name}: ${detail}\n`);
    }
  };

  try {
    // 1. Bulk Admission Preflight (25KB file -> deny)
    const bigFile = path.join(tmpRoot, 'large-spec.md');
    fs.writeFileSync(bigFile, 'A'.repeat(25600), 'utf8');
    const bulkOut = runHookProcess(
      'bulk-admission-preflight.mjs',
      { tool_name: 'Read', tool_input: { file_path: bigFile }, cwd: PACKAGE_ROOT },
      { CLAUDE_PROJECT_DIR: PACKAGE_ROOT, HARNESS_STATE_DIR: stateDir }
    );
    assert.equal(bulkOut?.hookSpecificOutput?.permissionDecision, 'deny');
    record(
      '1. bulk-admission-preflight',
      true,
      `Denied 25,600-byte Read (${bulkOut.hookSpecificOutput.permissionDecisionReason.slice(0, 72)}...)`
    );

    // 2. Destructive Git Guard (reset --hard denied; rg allowed)
    const gitDeny = runHookProcess(
      'destructive-git-guard.mjs',
      { tool_name: 'Bash', tool_input: { command: 'git reset --hard HEAD~1' }, cwd: PACKAGE_ROOT },
      { CLAUDE_PROJECT_DIR: PACKAGE_ROOT, HARNESS_STATE_DIR: stateDir }
    );
    const gitSafe = runHookProcess(
      'destructive-git-guard.mjs',
      { tool_name: 'Bash', tool_input: { command: 'rg "git reset --hard" hooks/' }, cwd: PACKAGE_ROOT },
      { CLAUDE_PROJECT_DIR: PACKAGE_ROOT, HARNESS_STATE_DIR: stateDir }
    );
    assert.equal(gitDeny?.hookSpecificOutput?.permissionDecision, 'deny');
    assert.equal(gitSafe, null);
    record(
      '2. destructive-git-guard',
      true,
      'Denied `git reset --hard`, allowed `rg "git reset --hard"`'
    );

    // 3. Context Pressure Guard (C6 negative control + C11 vocabulary check)
    const planDir = path.join(tmpRoot, 'plan');
    fs.mkdirSync(planDir, { recursive: true });
    const lowTranscript = path.join(tmpRoot, 'low.jsonl');
    fs.writeFileSync(
      lowTranscript,
      JSON.stringify({
        type: 'assistant',
        message: {
          model: 'claude-sonnet-4-6',
          usage: { input_tokens: 12000, cache_read_input_tokens: 18000, cache_creation_input_tokens: 0 },
        },
      }) + '\n'
    );
    const c6Out = runHookProcess(
      'context-pressure-guard.mjs',
      { transcript_path: lowTranscript, session_id: 'demo-c6' },
      {
        CLAUDE_PROJECT_DIR: PACKAGE_ROOT,
        HARNESS_STATE_DIR: stateDir,
        HARNESS_CHAIN_PLANDIR: planDir,
        HARNESS_CHAIN_SLICE: 'slice-low',
        HARNESS_CONTEXT_PRESSURE_THROTTLE_SECONDS: '0',
      }
    );
    assert.equal(c6Out, null);
    assert.equal(fs.existsSync(path.join(planDir, '_closeouts', 'slice-low-handoff-due.json')), false);

    const highTranscript = path.join(tmpRoot, 'high.jsonl');
    fs.writeFileSync(
      highTranscript,
      JSON.stringify({
        type: 'assistant',
        message: {
          model: 'claude-sonnet-4-6',
          usage: { input_tokens: 45000, cache_read_input_tokens: 112000, cache_creation_input_tokens: 5000 },
        },
      }) + '\n'
    );
    const c11Out = runHookProcess(
      'context-pressure-guard.mjs',
      { transcript_path: highTranscript, session_id: 'demo-c11' },
      {
        CLAUDE_PROJECT_DIR: PACKAGE_ROOT,
        HARNESS_STATE_DIR: stateDir,
        HARNESS_CHAIN_PLANDIR: planDir,
        HARNESS_CHAIN_SLICE: 'slice-02',
        HARNESS_CONTEXT_PRESSURE_THROTTLE_SECONDS: '0',
      }
    );
    const injected = String(c11Out?.hookSpecificOutput?.additionalContext || '');
    assert.ok(injected.length > 0);
    const lower = injected.toLowerCase();
    const bannedHits = C11_BANNED_TERMS.filter((term) => lower.includes(term));
    assert.equal(bannedHits.length, 0);
    record(
      '3. context-pressure-guard (C6 + C11)',
      true,
      `C6 silent under ceiling; high-usage checkpoint emitted with 0/${C11_BANNED_TERMS.length} banned terms`
    );

    // 4. Midturn Prose Guard
    const midTranscript = path.join(tmpRoot, 'midturn.jsonl');
    const midRows = [
      { type: 'user', message: { content: 'Inspect files and fix bug.' } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Opening check.' },
            { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.js' } },
          ],
        },
      },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Narrating step two here.' },
            { type: 'tool_use', id: 't2', name: 'Grep', input: { pattern: 'x' } },
          ],
        },
      },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't2', content: 'ok' }] } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Narrating step three.' },
            { type: 'tool_use', id: 't3', name: 'Read', input: { file_path: 'b.js' } },
          ],
        },
      },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't3', content: 'ok' }] } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Narrating step four.' },
            { type: 'tool_use', id: 't4', name: 'Edit', input: { file_path: 'b.js' } },
          ],
        },
      },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't4', content: 'ok' }] } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }] } },
    ];
    fs.writeFileSync(midTranscript, midRows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const midOut = runHookProcess(
      'midturn-prose-guard.mjs',
      { transcript_path: midTranscript, session_id: 'demo-mid' },
      { CLAUDE_PROJECT_DIR: PACKAGE_ROOT, HARNESS_STATE_DIR: stateDir }
    );
    assert.ok(midOut?.hookSpecificOutput?.additionalContext.includes('MIDTURN-PROSE'));
    record('4. midturn-prose-guard', true, 'Flagged 4 scattered mid-turn narration fragments');

    // 5. Saturation Guard
    const satTranscript = path.join(tmpRoot, 'sat.jsonl');
    const calls = Array.from({ length: 13 }, (_, idx) => ({
      type: 'tool_use',
      id: `s${idx}`,
      name: 'Read',
      input: { file_path: `f${idx}.mjs` },
    }));
    const satRows = [
      { type: 'user', message: { content: 'Inspect all modules.' } },
      { type: 'assistant', message: { content: calls } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Reviewed.' }] } },
    ];
    fs.writeFileSync(satTranscript, satRows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const satOut = runHookProcess(
      'saturation-guard.mjs',
      { transcript_path: satTranscript, session_id: 'demo-sat' },
      {
        CLAUDE_PROJECT_DIR: PACKAGE_ROOT,
        HARNESS_STATE_DIR: stateDir,
        HARNESS_SATURATION_GUARD_MODE: 'enforce',
      }
    );
    assert.equal(satOut?.decision, 'block');
    record('5. saturation-guard', true, 'Blocked under-parallelized turn (13 direct calls, 0 Agent dispatches)');

    // 6. Judgment Seat Repair
    const repTranscript = path.join(tmpRoot, 'rep.jsonl');
    fs.writeFileSync(
      repTranscript,
      JSON.stringify({ type: 'assistant', message: { model: 'claude-sonnet-4-6' } }) + '\n'
    );
    const repOut = runHookProcess(
      'judgment-seat-repair.mjs',
      {
        tool_name: 'Agent',
        tool_input: { subagent_type: 'reviewer', prompt: 'Review diff and SendMessage findings.' },
        transcript_path: repTranscript,
        session_id: 'demo-rep',
      },
      {
        CLAUDE_PROJECT_DIR: PACKAGE_ROOT,
        HARNESS_STATE_DIR: stateDir,
        HARNESS_SESSION_MAX_TIER: 'cli-restricted',
      }
    );
    assert.equal(repOut?.hookSpecificOutput?.updatedInput?.model, 'opus');
    record('6. judgment-seat-repair', true, 'Rewrote restricted seat `reviewer` -> updatedInput.model="opus"');

    // 7. Token Report
    const tokDir = path.join(tmpRoot, 'transcripts');
    const subDir = path.join(tokDir, 'sess1', 'subagents');
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(
      path.join(tokDir, 'sess1.jsonl'),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-01T10:00:00Z',
        message: {
          id: 'm1',
          model: 'claude-opus-4-6',
          usage: { input_tokens: 10000, output_tokens: 2000, cache_read_input_tokens: 80000, cache_creation_input_tokens: 10000 },
        },
      }) + '\n'
    );
    fs.writeFileSync(
      path.join(subDir, 'agent-1.jsonl'),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-01T10:01:00Z',
        message: {
          id: 'm2',
          model: 'claude-sonnet-4-6',
          usage: { input_tokens: 8000, output_tokens: 1200, cache_read_input_tokens: 10000, cache_creation_input_tokens: 14000 },
        },
      }) + '\n'
    );
    fs.writeFileSync(path.join(subDir, 'agent-1.meta.json'), JSON.stringify({ agentType: 'worker' }));
    const tokReport = analyzeTokenUsage({ projectDir: tokDir });
    assert.equal(tokReport.dispatch_break_even.p90, 22000);
    assert.equal(tokReport.delegation.top_tier_over_concentrated, true);
    record(
      '7. token-report',
      true,
      `P90 setup=${tokReport.dispatch_break_even.p90} tok, opus share=${tokReport.delegation.top_tier_token_share_pct}% (flagged)`
    );

    // 8. Check Efficacy on package repo
    const eff = runEfficacyAudit(PACKAGE_ROOT);
    assert.equal(eff.ok, true);
    record(
      '8. check-efficacy',
      true,
      `${eff.disk_hooks} hooks wired, 0 orphans, 0 missing scripts, ${eff.streams_checked} streams consumed`
    );

    // 9. Mutation Proof (3-arm CRLF byte-exact)
    const mutWork = path.join(tmpRoot, 'mutation-example');
    fs.cpSync(path.join(PACKAGE_ROOT, 'tools', 'mutation-proof', 'examples'), mutWork, {
      recursive: true,
    });
    const mutResults = runManifestProof(path.join(mutWork, 'manifest.tsv'), mutWork);
    assert.equal(mutResults[0].verdict, 'CAUGHT');
    assert.equal(mutResults[0].restored_sha256, mutResults[0].baseline_sha256);
    record(
      '9. mutation-proof (3-arm CRLF)',
      true,
      `CAUGHT mutation; restored SHA-256 ${mutResults[0].restored_sha256.slice(0, 12)} == baseline`
    );

    const summary = { ok: true, passed: steps.length, total: steps.length, steps };
    if (options.json) {
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    } else if (!options.silent) {
      process.stdout.write(`\nDemo complete: ${steps.length}/${steps.length} checks passed.\n`);
    }
    return summary;
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

export function main() {
  const { flags } = parseCliArgs();
  try {
    runDemo({ json: Boolean(flags.json), noColor: Boolean(flags['no-color']) });
  } catch (err) {
    process.stderr.write(`DEMO FAILED: ${err.message}\n`);
    process.exitCode = 1;
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
