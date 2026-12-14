import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function runHook(hookFile, stdinInput, envOverrides = {}, cwd = REPO_ROOT, args = []) {
  const script = path.join(REPO_ROOT, 'hooks', hookFile);
  try {
    const stdout = execFileSync(process.execPath, [script, ...args], {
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

test('snapshot-memory: creates snapshot, excludes large/excluded files, prunes >14d, emits compact resume, kill switch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-snap-'));
  try {
    const memDir = path.join(dir, 'memory');
    const decDir = path.join(memDir, 'decisions');
    const oldSnap = path.join(memDir, '.snapshots', '2020-01-01_00-00-00-000');
    fs.mkdirSync(decDir, { recursive: true });
    fs.mkdirSync(oldSnap, { recursive: true });
    const oldTime = new Date(Date.now() - 20 * 86400 * 1000);
    fs.utimesSync(oldSnap, oldTime, oldTime);

    fs.writeFileSync(path.join(memDir, 'session-handoff.md'), '# Handoff\n');
    fs.writeFileSync(path.join(memDir, 'audit-session-log.md'), '# Excluded\n');
    fs.writeFileSync(path.join(decDir, 'adr-01.md'), '# Decision\n');

    const pre = runHook('snapshot-memory.mjs', { hook_event_name: 'PreCompact' }, {}, dir, ['--mode', 'precompact']);
    assert.equal(pre.code, 0);
    assert.equal(fs.existsSync(oldSnap), false);

    const snaps = fs.readdirSync(path.join(memDir, '.snapshots'));
    assert.equal(snaps.length, 1);
    const snapPath = path.join(memDir, '.snapshots', snaps[0]);
    assert.equal(fs.existsSync(path.join(snapPath, 'session-handoff.md')), true);
    assert.equal(fs.existsSync(path.join(snapPath, 'decisions', 'adr-01.md')), true);
    assert.equal(fs.existsSync(path.join(snapPath, 'audit-session-log.md')), false);

    const post = runHook(
      'snapshot-memory.mjs',
      { hook_event_name: 'SessionStart', source: 'compact' },
      {},
      dir,
      ['--mode', 'sessionstart']
    );
    assert.ok(post.json?.hookSpecificOutput?.additionalContext.includes('SNAPSHOT-MEMORY'));

    // Non-compact SessionStart is silent
    const clearStart = runHook(
      'snapshot-memory.mjs',
      { hook_event_name: 'SessionStart', source: 'clear' },
      {},
      dir,
      ['--mode', 'sessionstart']
    );
    assert.equal(clearStart.json, null);

    // Kill switch + malformed stdin
    const killed = runHook(
      'snapshot-memory.mjs',
      { hook_event_name: 'SessionStart', source: 'compact' },
      { HARNESS_SNAPSHOT_MEMORY: '0' },
      dir
    );
    assert.equal(killed.json, null);
    const bad = runHook('snapshot-memory.mjs', '{bad', {}, dir);
    assert.equal(bad.code, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('corpus-cap-guard: enforces 2.4 B/tok ceiling on growth, allows shrinks & memory/, kill switch, fail-open', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-corpus-'));
  try {
    fs.mkdirSync(path.join(dir, '.claude', 'rules'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'memory'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'harness.config.json'),
      JSON.stringify({
        hooks: { corpusCap: { mode: 'enforce', bytesPerToken: 2.4, alwaysLoadedMaxTokens: 50, onDemandMaxTokens: 100, descriptionsMaxTokens: 50 } },
      })
    );

    const ruleFile = path.join(dir, '.claude', 'rules', 'always.md');
    fs.writeFileSync(ruleFile, 'X'.repeat(160)); // already over 50 tokens (160/2.4=67)

    // Expanding over ceiling -> denied
    const denyGrow = runHook(
      'corpus-cap-guard.mjs',
      {
        tool_name: 'Edit',
        tool_input: { file_path: ruleFile, old_string: 'X'.repeat(10), new_string: 'Y'.repeat(40) },
      },
      {},
      dir
    );
    assert.equal(denyGrow.json?.hookSpecificOutput?.permissionDecision, 'deny');

    // Shrinking an over-cap file -> allowed
    const allowShrink = runHook(
      'corpus-cap-guard.mjs',
      {
        tool_name: 'MultiEdit',
        tool_input: {
          file_path: ruleFile,
          edits: [{ old_string: 'X'.repeat(100), new_string: 'Z'.repeat(20) }],
        },
      },
      {},
      dir
    );
    assert.equal(allowShrink.json, null);

    // Captures in memory/ never blocked regardless of size
    const memWrite = runHook(
      'corpus-cap-guard.mjs',
      {
        tool_name: 'Write',
        tool_input: { file_path: path.join(dir, 'memory', 'notes.md'), content: 'M'.repeat(5000) },
      },
      {},
      dir
    );
    assert.equal(memWrite.json, null);

    // Kill switch + malformed JSON
    const killed = runHook(
      'corpus-cap-guard.mjs',
      { tool_name: 'Write', tool_input: { file_path: ruleFile, content: 'W'.repeat(500) } },
      { HARNESS_CORPUS_CAP: '0' },
      dir
    );
    assert.equal(killed.json, null);
    const bad = runHook('corpus-cap-guard.mjs', '{bad', {}, dir);
    assert.equal(bad.code, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rule-load-guard: blocks unloaded scoped rule, unlocks after Read, exempts rules dir, resets on compact, kill switch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-rule-'));
  const stateDir = path.join(dir, 'state');
  try {
    fs.mkdirSync(path.join(dir, '.claude', 'rules'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    const ruleFile = path.join(dir, '.claude', 'rules', 'api.md');
    fs.writeFileSync(ruleFile, '---\npaths: ["src/**/*.mjs"]\n---\nValidate all inputs.\n');
    const srcFile = path.join(dir, 'src', 'handler.mjs');
    fs.writeFileSync(srcFile, 'export const ok = true;\n');

    // Unloaded edit blocked
    const blocked = runHook(
      'rule-load-guard.mjs',
      { hook_event_name: 'PreToolUse', session_id: 'rl1', tool_name: 'Edit', tool_input: { file_path: srcFile } },
      { HARNESS_STATE_DIR: stateDir },
      dir,
      ['--mode', 'enforce']
    );
    assert.equal(blocked.json?.hookSpecificOutput?.permissionDecision, 'deny');
    assert.ok(blocked.json?.hookSpecificOutput?.permissionDecisionReason.includes('.claude/rules/api.md'));

    // Editing .claude/rules/* itself is exempt
    const selfEdit = runHook(
      'rule-load-guard.mjs',
      { hook_event_name: 'PreToolUse', session_id: 'rl1', tool_name: 'Edit', tool_input: { file_path: ruleFile } },
      { HARNESS_STATE_DIR: stateDir },
      dir,
      ['--mode', 'enforce']
    );
    assert.equal(selfEdit.json, null);

    // Read rule file -> record -> now Edit allowed
    runHook(
      'rule-load-guard.mjs',
      { hook_event_name: 'PostToolUse', session_id: 'rl1', tool_name: 'Read', tool_input: { file_path: ruleFile } },
      { HARNESS_STATE_DIR: stateDir },
      dir,
      ['--mode', 'record']
    );
    const allowed = runHook(
      'rule-load-guard.mjs',
      { hook_event_name: 'PreToolUse', session_id: 'rl1', tool_name: 'Edit', tool_input: { file_path: srcFile } },
      { HARNESS_STATE_DIR: stateDir },
      dir,
      ['--mode', 'enforce']
    );
    assert.equal(allowed.json, null);

    // Compact reset clears state -> blocked again
    runHook(
      'rule-load-guard.mjs',
      { hook_event_name: 'SessionStart', source: 'compact', session_id: 'rl1' },
      { HARNESS_STATE_DIR: stateDir },
      dir,
      ['--mode', 'reset']
    );
    const blockedAgain = runHook(
      'rule-load-guard.mjs',
      { hook_event_name: 'PreToolUse', session_id: 'rl1', tool_name: 'Edit', tool_input: { file_path: srcFile } },
      { HARNESS_STATE_DIR: stateDir },
      dir,
      ['--mode', 'enforce']
    );
    assert.equal(blockedAgain.json?.hookSpecificOutput?.permissionDecision, 'deny');

    // Kill switch + malformed stdin
    const killed = runHook(
      'rule-load-guard.mjs',
      { hook_event_name: 'PreToolUse', session_id: 'rl1', tool_name: 'Edit', tool_input: { file_path: srcFile } },
      { HARNESS_STATE_DIR: stateDir, HARNESS_RULE_LOAD: '0' },
      dir
    );
    assert.equal(killed.json, null);
    const bad = runHook('rule-load-guard.mjs', '{bad', { HARNESS_STATE_DIR: stateDir }, dir);
    assert.equal(bad.code, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dispatch-delivery-guard: advisory only for named agents without delivery clause, silent otherwise, kill switch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-deliv-'));
  const stateDir = path.join(dir, 'state');
  try {
    const nudged = runHook(
      'dispatch-delivery-guard.mjs',
      { tool_name: 'Agent', tool_input: { name: 'worker-1', subagent_type: 'general', prompt: 'Inspect files.' } },
      { HARNESS_STATE_DIR: stateDir }
    );
    assert.equal(nudged.json?.hookSpecificOutput?.permissionDecision, undefined);
    assert.ok(nudged.json?.hookSpecificOutput?.additionalContext.includes('DISPATCH-DELIVERY'));

    const hasDelivery = runHook(
      'dispatch-delivery-guard.mjs',
      { tool_name: 'Agent', tool_input: { name: 'worker-1', prompt: 'Inspect files and SendMessage findings.' } },
      { HARNESS_STATE_DIR: stateDir }
    );
    assert.equal(hasDelivery.json, null);

    const unnamed = runHook(
      'dispatch-delivery-guard.mjs',
      { tool_name: 'Agent', tool_input: { subagent_type: 'Explore', prompt: 'Search repo.' } },
      { HARNESS_STATE_DIR: stateDir }
    );
    assert.equal(unnamed.json, null);

    const killed = runHook(
      'dispatch-delivery-guard.mjs',
      { tool_name: 'Agent', tool_input: { name: 'worker-1', prompt: 'Inspect.' } },
      { HARNESS_STATE_DIR: stateDir, HARNESS_DISPATCH_DELIVERY: '0' }
    );
    assert.equal(killed.json, null);
    const bad = runHook('dispatch-delivery-guard.mjs', '{bad', { HARNESS_STATE_DIR: stateDir });
    assert.equal(bad.code, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('judgment-seat-repair: rewrites restricted/omitted judgment model via updatedInput, preserves unrestricted/non-judgment, kill switch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-tier-'));
  const stateDir = path.join(dir, 'state');
  try {
    const cliT = path.join(dir, 'cli.jsonl');
    fs.writeFileSync(cliT, JSON.stringify({ type: 'assistant', message: { model: 'claude-sonnet-4-6' } }) + '\n');

    const repaired = runHook(
      'judgment-seat-repair.mjs',
      {
        tool_name: 'Agent',
        tool_input: { subagent_type: 'reviewer', prompt: 'Audit PR', description: 'Review diff' },
        transcript_path: cliT,
        session_id: 'tier-1',
      },
      { HARNESS_STATE_DIR: stateDir }
    );
    assert.equal(repaired.json?.hookSpecificOutput?.permissionDecision, 'allow');
    assert.equal(repaired.json?.hookSpecificOutput?.updatedInput?.model, 'opus');
    assert.equal(repaired.json?.hookSpecificOutput?.updatedInput?.prompt, 'Audit PR');

    // Unrestricted session serving restricted top model -> untouched
    const proT = path.join(dir, 'pro.jsonl');
    fs.writeFileSync(proT, JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-pro' } }) + '\n');
    const proOk = runHook(
      'judgment-seat-repair.mjs',
      { tool_name: 'Agent', tool_input: { subagent_type: 'reviewer', prompt: 'Audit' }, transcript_path: proT },
      { HARNESS_STATE_DIR: stateDir }
    );
    assert.equal(proOk.json, null);

    // Non-judgment seat untouched
    const exploreOk = runHook(
      'judgment-seat-repair.mjs',
      { tool_name: 'Agent', tool_input: { subagent_type: 'Explore', prompt: 'Find files' }, transcript_path: cliT },
      { HARNESS_STATE_DIR: stateDir }
    );
    assert.equal(exploreOk.json, null);

    // Kill switch + malformed stdin
    const killed = runHook(
      'judgment-seat-repair.mjs',
      { tool_name: 'Agent', tool_input: { subagent_type: 'reviewer', prompt: 'Audit' }, transcript_path: cliT },
      { HARNESS_STATE_DIR: stateDir, HARNESS_TIER_REPAIR: '0' }
    );
    assert.equal(killed.json, null);
    const bad = runHook('judgment-seat-repair.mjs', '{bad', { HARNESS_STATE_DIR: stateDir });
    assert.equal(bad.code, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('campaign-mode-guard: silent when inactive, freezes .claude meta-edits when active, honors override & kill switch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-camp-'));
  try {
    fs.mkdirSync(path.join(dir, '.claude', 'rules'), { recursive: true });
    const ruleTarget = path.join(dir, '.claude', 'rules', 'test.md');

    // Inactive -> silent
    const inactive = runHook(
      'campaign-mode-guard.mjs',
      { tool_name: 'Edit', tool_input: { file_path: ruleTarget } },
      {},
      dir
    );
    assert.equal(inactive.json, null);

    // Active
    fs.writeFileSync(
      path.join(dir, '.claude', 'campaign-state.json'),
      JSON.stringify({ active: true, campaignId: 'release-prep', improveQueuePath: 'memory/improve-queue.md' })
    );

    const startMsg = runHook('campaign-mode-guard.mjs', { hook_event_name: 'SessionStart' }, {}, dir, ['--mode', 'sessionstart']);
    assert.ok(startMsg.json?.hookSpecificOutput?.additionalContext.includes('CAMPAIGN MODE ACTIVE'));

    const blocked = runHook(
      'campaign-mode-guard.mjs',
      { tool_name: 'Write', tool_input: { file_path: ruleTarget, content: 'edit' } },
      {},
      dir,
      ['--mode', 'pretooluse']
    );
    assert.equal(blocked.json?.hookSpecificOutput?.permissionDecision, 'deny');
    assert.ok(blocked.json?.hookSpecificOutput?.permissionDecisionReason.includes('memory/improve-queue.md'));

    // Normal source file edit still allowed
    const srcAllowed = runHook(
      'campaign-mode-guard.mjs',
      { tool_name: 'Write', tool_input: { file_path: path.join(dir, 'src', 'index.mjs'), content: 'ok' } },
      {},
      dir,
      ['--mode', 'pretooluse']
    );
    assert.equal(srcAllowed.json, null);

    // Override & kill switch & malformed stdin
    const override = runHook(
      'campaign-mode-guard.mjs',
      { tool_name: 'Write', tool_input: { file_path: ruleTarget } },
      { HARNESS_CAMPAIGN_OVERRIDE: '1' },
      dir
    );
    assert.equal(override.json, null);
    const killed = runHook(
      'campaign-mode-guard.mjs',
      { tool_name: 'Write', tool_input: { file_path: ruleTarget } },
      { HARNESS_CAMPAIGN_MODE: '0' },
      dir
    );
    assert.equal(killed.json, null);
    const bad = runHook('campaign-mode-guard.mjs', '{bad', {}, dir);
    assert.equal(bad.code, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runaway-watchdog: trips on turn/hour thresholds, resets on git HEAD advance, kill switch, fail-open', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-runaway-'));
  const stateDir = path.join(dir, 'state');
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'a.txt'), 'v1\n');
    execFileSync('git', ['add', '.'], { cwd: dir });
    execFileSync('git', ['commit', '-q', '-m', 'c1'], { cwd: dir });

    // Below threshold -> silent
    const t1 = runHook(
      'runaway-watchdog.mjs',
      { session_id: 'rw1' },
      { HARNESS_STATE_DIR: stateDir, HARNESS_RUNAWAY_WATCHDOG_MODE: 'enforce', HARNESS_RUNAWAY_MAX_TURNS: '3' },
      dir
    );
    assert.equal(t1.json, null);
    const t2 = runHook(
      'runaway-watchdog.mjs',
      { session_id: 'rw1' },
      { HARNESS_STATE_DIR: stateDir, HARNESS_RUNAWAY_WATCHDOG_MODE: 'enforce', HARNESS_RUNAWAY_MAX_TURNS: '3' },
      dir
    );
    assert.equal(t2.json, null);

    // 3rd turn hits threshold -> blocks & writes halt marker
    const t3 = runHook(
      'runaway-watchdog.mjs',
      { session_id: 'rw1' },
      { HARNESS_STATE_DIR: stateDir, HARNESS_RUNAWAY_WATCHDOG_MODE: 'enforce', HARNESS_RUNAWAY_MAX_TURNS: '3' },
      dir
    );
    assert.equal(t3.json?.decision, 'block');
    const haltMarker = path.join(stateDir, 'runaway-halted', 'rw1.json');
    assert.equal(fs.existsSync(haltMarker), true);

    // Committing resets clock & clears halt marker
    fs.writeFileSync(path.join(dir, 'a.txt'), 'v2\n');
    execFileSync('git', ['add', '.'], { cwd: dir });
    execFileSync('git', ['commit', '-q', '-m', 'c2'], { cwd: dir });

    const afterCommit = runHook(
      'runaway-watchdog.mjs',
      { session_id: 'rw1' },
      { HARNESS_STATE_DIR: stateDir, HARNESS_RUNAWAY_WATCHDOG_MODE: 'enforce', HARNESS_RUNAWAY_MAX_TURNS: '3' },
      dir
    );
    assert.equal(afterCommit.json, null);
    assert.equal(fs.existsSync(haltMarker), false);

    // Kill switch + malformed stdin
    const killed = runHook(
      'runaway-watchdog.mjs',
      { session_id: 'rw1' },
      { HARNESS_STATE_DIR: stateDir, HARNESS_RUNAWAY_WATCHDOG: '0' },
      dir
    );
    assert.equal(killed.json, null);
    const bad = runHook('runaway-watchdog.mjs', '{bad', { HARNESS_STATE_DIR: stateDir }, dir);
    assert.equal(bad.code, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('content-journal-hook: records SHA-256 & git OIDs for hot globs, skips non-hot files, kill switch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-cj-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir });
    fs.mkdirSync(path.join(dir, 'memory'), { recursive: true });
    const hotFile = path.join(dir, 'memory', 'handoff.md');
    fs.writeFileSync(hotFile, 'v1\n');
    execFileSync('git', ['add', '.'], { cwd: dir });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });

    fs.writeFileSync(hotFile, 'v2 modified\n');
    const res = runHook(
      'content-journal-hook.mjs',
      { session_id: 'cj1', tool_name: 'Edit', tool_input: { file_path: hotFile } },
      {},
      dir
    );
    assert.equal(res.code, 0);
    assert.equal(res.stdout, '');

    const jPath = path.join(dir, 'memory', '.content-journal', 'journal-cj1.jsonl');
    assert.equal(fs.existsSync(jPath), true);
    const row = JSON.parse(fs.readFileSync(jPath, 'utf8').trim());
    assert.equal(row.path, 'memory/handoff.md');
    assert.equal(row.matches_head, false);
    assert.equal(row.sha256_worktree.length, 64);

    // Non-hot file ignored
    runHook(
      'content-journal-hook.mjs',
      { session_id: 'cj2', tool_name: 'Edit', tool_input: { file_path: path.join(dir, 'src', 'app.mjs') } },
      {},
      dir
    );
    assert.equal(fs.existsSync(path.join(dir, 'memory', '.content-journal', 'journal-cj2.jsonl')), false);

    // Kill switch + malformed stdin
    runHook(
      'content-journal-hook.mjs',
      { session_id: 'cj3', tool_name: 'Edit', tool_input: { file_path: hotFile } },
      { HARNESS_CONTENT_JOURNAL: '0' },
      dir
    );
    assert.equal(fs.existsSync(path.join(dir, 'memory', '.content-journal', 'journal-cj3.jsonl')), false);
    const bad = runHook('content-journal-hook.mjs', '{bad', {}, dir);
    assert.equal(bad.code, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
