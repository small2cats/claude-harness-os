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

test('chat-readability-guard: flags length/internal IDs, exempts URLs/TASK keys, never blocks, kill switch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-read-'));
  const stateDir = path.join(dir, 'state');
  try {
    // Positive breach: internal ID + long sentence
    const breachMsg = 'Fixed EINV-03 and commit a1b2c3d4 ' + Array.from({ length: 30 }, () => 'word').join(' ') + '.';
    const breachRes = runHook(
      'chat-readability-guard.mjs',
      { session_id: 'r1', last_assistant_message: breachMsg },
      { HARNESS_STATE_DIR: stateDir }
    );
    assert.equal(breachRes.json?.decision, undefined);
    assert.ok(breachRes.json?.hookSpecificOutput?.additionalContext.includes('READABILITY'));

    // Negative control: concise reply with explicit URL containing hex hash and allowed TASK key
    const okMsg = 'Updated TASK-42 and published commit notes at https://github.com/small2cats/repo/commit/a1b2c3d4e5f6. All tests pass.';
    const okRes = runHook(
      'chat-readability-guard.mjs',
      { session_id: 'r2', last_assistant_message: okMsg },
      { HARNESS_STATE_DIR: stateDir }
    );
    assert.equal(okRes.json, null);

    // Kill switch + malformed stdin
    const killed = runHook(
      'chat-readability-guard.mjs',
      { session_id: 'r3', last_assistant_message: breachMsg },
      { HARNESS_STATE_DIR: stateDir, HARNESS_CHAT_READABILITY: '0' }
    );
    assert.equal(killed.json, null);
    const bad = runHook('chat-readability-guard.mjs', '{bad', { HARNESS_STATE_DIR: stateDir });
    assert.equal(bad.code, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('midturn-prose-guard: flags >3 fragments or >120 words, skips thinking/0-tool turns, kill switch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-mid-'));
  const stateDir = path.join(dir, 'state');
  try {
    const tBreach = path.join(dir, 'breach.jsonl');
    const rows = [
      { type: 'user', message: { content: 'Inspect and fix.' } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Frag 1.' }, { type: 'tool_use', id: '1', name: 'Read', input: {} }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: '1', content: 'ok' }] } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Frag 2.' }, { type: 'tool_use', id: '2', name: 'Read', input: {} }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: '2', content: 'ok' }] } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Frag 3.' }, { type: 'tool_use', id: '3', name: 'Read', input: {} }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: '3', content: 'ok' }] } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Frag 4.' }, { type: 'tool_use', id: '4', name: 'Read', input: {} }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: '4', content: 'ok' }] } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Closing answer.' }] } },
    ];
    fs.writeFileSync(tBreach, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');

    const breachRes = runHook(
      'midturn-prose-guard.mjs',
      { session_id: 'm1', transcript_path: tBreach },
      { HARNESS_STATE_DIR: stateDir }
    );
    assert.ok(breachRes.json?.hookSpecificOutput?.additionalContext.includes('MIDTURN-PROSE'));

    // Negative control: thinking blocks do NOT count as mid-turn prose
    const tOk = path.join(dir, 'ok.jsonl');
    const okRows = [
      { type: 'user', message: { content: 'Answer concisely.' } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'thinking', thinking: 'x '.repeat(200) },
            { type: 'text', text: 'Checking config.' },
            { type: 'tool_use', id: '1', name: 'Read', input: {} },
          ],
        },
      },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: '1', content: 'ok' }] } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'All clear.' }] } },
    ];
    fs.writeFileSync(tOk, okRows.map((r) => JSON.stringify(r)).join('\n') + '\n');

    const okRes = runHook(
      'midturn-prose-guard.mjs',
      { session_id: 'm2', transcript_path: tOk },
      { HARNESS_STATE_DIR: stateDir }
    );
    assert.equal(okRes.json, null);

    // Kill switch + malformed stdin
    const killed = runHook(
      'midturn-prose-guard.mjs',
      { session_id: 'm3', transcript_path: tBreach },
      { HARNESS_STATE_DIR: stateDir, HARNESS_MIDTURN_PROSE: '0' }
    );
    assert.equal(killed.json, null);
    const bad = runHook('midturn-prose-guard.mjs', '{bad', { HARNESS_STATE_DIR: stateDir });
    assert.equal(bad.code, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('destructive-git-guard: denies high-blast commands, allows safe flags/rg/sed/URLs, audited bypass, kill switch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-git-'));
  const stateDir = path.join(dir, 'state');
  try {
    const dangerous = [
      'git reset --hard',
      'git push --force origin main',
      'git clean -fdx',
      'git checkout -- .',
      'git branch -D release-cut',
      'rm -rf /',
      'rm -rf ~',
      'mkfs.ext4 /dev/sda1',
    ];
    for (const cmd of dangerous) {
      const res = runHook(
        'destructive-git-guard.mjs',
        { tool_name: 'Bash', tool_input: { command: cmd } },
        { HARNESS_STATE_DIR: stateDir }
      );
      assert.equal(
        res.json?.hookSpecificOutput?.permissionDecision,
        'deny',
        `Expected deny for command: ${cmd}`
      );
    }

    const safe = [
      'rg "git reset --hard" hooks/',
      "sed 's/rm -rf \\//safe/g' file.txt",
      'echo "https://example.com/a/b -f main"',
      'git push --force-with-lease origin feature/demo',
      'rm -rf /tmp/demo-build-dir',
      'git clean -nd',
    ];
    for (const cmd of safe) {
      const res = runHook(
        'destructive-git-guard.mjs',
        { tool_name: 'Bash', tool_input: { command: cmd } },
        { HARNESS_STATE_DIR: stateDir }
      );
      assert.equal(res.json, null, `Unexpected block for safe command: ${cmd}`);
    }

    // Explicit audited bypass
    const bypassed = runHook(
      'destructive-git-guard.mjs',
      { tool_name: 'Bash', tool_input: { command: 'git reset --hard' } },
      { HARNESS_STATE_DIR: stateDir, HARNESS_ALLOW_DESTRUCTIVE: '1' }
    );
    assert.ok(bypassed.json?.hookSpecificOutput?.additionalContext.includes('HARNESS_ALLOW_DESTRUCTIVE=1'));
    const auditText = fs.readFileSync(path.join(stateDir, 'destructive-git-audit.jsonl'), 'utf8');
    assert.ok(auditText.includes('"action":"bypassed"'));

    // Kill switch + malformed stdin
    const killed = runHook(
      'destructive-git-guard.mjs',
      { tool_name: 'Bash', tool_input: { command: 'rm -rf /' } },
      { HARNESS_STATE_DIR: stateDir, HARNESS_DESTRUCTIVE_GUARD: '0' }
    );
    assert.equal(killed.json, null);
    const bad = runHook('destructive-git-guard.mjs', '{bad', { HARNESS_STATE_DIR: stateDir });
    assert.equal(bad.code, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('checkpoint-guard: SessionStart stale warning, Stop block + cooldown, clean memory negative control, kill switch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-cp-'));
  const stateDir = path.join(dir, 'state');
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir });
    fs.mkdirSync(path.join(dir, 'memory'), { recursive: true });
    const handoff = path.join(dir, 'memory', 'session-handoff.md');
    fs.writeFileSync(handoff, '# Handoff\n');
    execFileSync('git', ['add', '.'], { cwd: dir });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });

    // Backdate handoff file by 6 hours -> SessionStart should warn (>4h stale vs HEAD)
    const sixHoursAgo = new Date(Date.now() - 6 * 3600 * 1000);
    fs.utimesSync(handoff, sixHoursAgo, sixHoursAgo);

    const startRes = runHook(
      'checkpoint-guard.mjs',
      { hook_event_name: 'SessionStart', session_id: 'cp-1' },
      { HARNESS_STATE_DIR: stateDir },
      dir,
      ['--mode', 'sessionstart']
    );
    assert.ok(startRes.json?.hookSpecificOutput?.additionalContext.includes('STALE-HANDOFF GUARD'));

    // Modify repo + expire cooldown in state file -> Stop should block
    fs.writeFileSync(path.join(dir, 'work.txt'), 'dirty\n');
    const stateFile = path.join(stateDir, 'checkpoint-cp-1.json');
    fs.writeFileSync(
      stateFile,
      JSON.stringify({ startAtMs: Date.now() - 2 * 3600 * 1000, lastNudgeAtMs: Date.now() - 2 * 3600 * 1000 })
    );

    const stopBlock = runHook(
      'checkpoint-guard.mjs',
      { hook_event_name: 'Stop', session_id: 'cp-1' },
      { HARNESS_STATE_DIR: stateDir },
      dir,
      ['--mode', 'stop']
    );
    assert.equal(stopBlock.json?.decision, 'block');

    // Immediate second Stop hits 1h cooldown -> silent
    const cooldownSilent = runHook(
      'checkpoint-guard.mjs',
      { hook_event_name: 'Stop', session_id: 'cp-1' },
      { HARNESS_STATE_DIR: stateDir },
      dir,
      ['--mode', 'stop']
    );
    assert.equal(cooldownSilent.json, null);

    // Fresh handoff update -> negative control passes even without cooldown
    fs.writeFileSync(handoff, '# Updated Handoff\n');
    fs.writeFileSync(
      stateFile,
      JSON.stringify({ startAtMs: Date.now() - 2 * 3600 * 1000, lastNudgeAtMs: Date.now() - 2 * 3600 * 1000 })
    );
    const freshOk = runHook(
      'checkpoint-guard.mjs',
      { hook_event_name: 'Stop', session_id: 'cp-1' },
      { HARNESS_STATE_DIR: stateDir },
      dir,
      ['--mode', 'stop']
    );
    assert.equal(freshOk.json, null);

    // Kill switch + malformed stdin
    const killed = runHook(
      'checkpoint-guard.mjs',
      { hook_event_name: 'SessionStart', session_id: 'cp-2' },
      { HARNESS_STATE_DIR: stateDir, HARNESS_CHECKPOINT_GUARD: '0' },
      dir
    );
    assert.equal(killed.json, null);
    const bad = runHook('checkpoint-guard.mjs', '{bad', { HARNESS_STATE_DIR: stateDir }, dir);
    assert.equal(bad.code, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
