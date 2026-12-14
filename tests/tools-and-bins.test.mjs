import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { renderStatusline, writeRateLimitsCache } from '../tools/statusline.mjs';
import { analyzeTokenUsage } from '../tools/token-report.mjs';
import { evaluateGraduation } from '../tools/check-graduation.mjs';
import { runEfficacyAudit } from '../tools/check-efficacy.mjs';
import { analyzeContentJournal } from '../tools/read-content-journal.mjs';
import {
  applyByteMutation,
  runSingleMutationProof,
  runManifestProof,
  sha256Buffer,
  MutationError,
} from '../tools/mutation-proof/run.mjs';
import { initHarness, PROFILE_TEMPLATES } from '../bin/init.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('statusline.mjs: atomic no-clobber writeback, never-invent-clearance, >=10m stale ~N% dimming, pending badge', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-status-'));
  try {
    const cachePath = path.join(dir, 'usage', 'work.json');
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    const now = Date.now();

    // Seed poller cache with rejected status + extra poller fields
    fs.writeFileSync(
      cachePath,
      JSON.stringify({
        account: 'work',
        ts: now - 1000,
        src: 'poll',
        status: 'rejected',
        pollTs: now - 1000,
        fallback: 'sonnet',
        fiveH: 45,
      })
    );

    // Stdin sends <100% rate limit: must preserve status='rejected', keep fallback, and delete pollTs
    const written = writeRateLimitsCache(
      cachePath,
      { rate_limits: { five_hour: { used_percentage: 42, resets_at: Math.floor(now / 1000) + 3600 } } },
      'work',
      { nowMs: now }
    );
    assert.equal(written.status, 'rejected');
    assert.equal(written.fallback, 'sonnet');
    assert.equal(written.pollTs, undefined);
    assert.equal(written.fiveH, 42);

    // Stale cache (>=10 min old) renders dimmed ~N% without traffic-light green/yellow/red
    const staleCache = {
      account: 'work',
      ts: now - 15 * 60 * 1000,
      fiveH: 38,
      sevenD: 64,
    };
    fs.mkdirSync(path.join(dir, 'memory'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'memory', '.pending-decisions.json'),
      JSON.stringify({ decisionCount: 2, buildCount: 1 })
    );

    const rendered = renderStatusline(
      {
        model: { display_name: 'Claude Sonnet' },
        context_window: { used_percentage: 27 },
        session_name: 'Session Two',
        workspace: { project_dir: dir },
      },
      { account: 'work', cache: staleCache, writeCache: false, nowMs: now, noColor: false }
    );
    assert.ok(rendered.includes('~38%'));
    assert.ok(rendered.includes('~64%'));
    assert.ok(rendered.includes('Session Two'));
    assert.ok(rendered.includes('[!] 2 need you'));
    assert.ok(rendered.includes('1 build'));
    // Ensure stale 64% wasn't colored yellow (\x1b[33m) or green (\x1b[32m) on 5h/7d segment
    assert.equal(rendered.includes('\x1b[33m64%'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('token-report.mjs: deduplicates message.id, flags >40% top-tier concentration, computes P50/P90 setup cost', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-tok-'));
  try {
    const subDir = path.join(dir, 's1', 'subagents');
    fs.mkdirSync(subDir, { recursive: true });

    // Streaming duplicate message.id (keep max output_tokens = 900)
    fs.writeFileSync(
      path.join(dir, 's1.jsonl'),
      [
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-12-01T10:00:00Z',
          message: {
            id: 'msg_dup',
            model: 'claude-opus-4-6-20260601',
            usage: { input_tokens: 5000, output_tokens: 100, cache_read_input_tokens: 60000, cache_creation_input_tokens: 5000 },
          },
        }),
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-12-01T10:00:01Z',
          message: {
            id: 'msg_dup',
            model: 'claude-opus-4-6-20260601',
            usage: { input_tokens: 5000, output_tokens: 900, cache_read_input_tokens: 60000, cache_creation_input_tokens: 5000 },
          },
        }),
      ].join('\n') + '\n'
    );

    // 3 subagent dispatches with setup costs 10000, 20000, 50000
    [
      [1, 4000, 6000],
      [2, 5000, 15000],
      [3, 10000, 40000],
    ].forEach(([idx, uIn, uCw]) => {
      fs.writeFileSync(
        path.join(subDir, `agent-${idx}.jsonl`),
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-12-01T10:05:00Z',
          message: {
            id: `sub_${idx}`,
            model: 'claude-haiku-4-5',
            usage: { input_tokens: uIn, output_tokens: 200, cache_read_input_tokens: 99999, cache_creation_input_tokens: uCw },
          },
        }) + '\n'
      );
      fs.writeFileSync(path.join(subDir, `agent-${idx}.meta.json`), JSON.stringify({ agentType: 'worker' }));
    });

    const report = analyzeTokenUsage({ projectDir: dir, topTierThreshold: 40 });
    assert.equal(report.total_requests, 4);
    assert.equal(report.dispatch_break_even.subagent_dispatches, 3);
    assert.equal(report.dispatch_break_even.p50, 20000);
    assert.equal(report.dispatch_break_even.p90, 50000);
    assert.equal(report.delegation.top_tier_over_concentrated, true);

    // CLI --no-cost omits cost_index
    const cliOut = execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'tools', 'token-report.mjs'), '--project-dir', dir, '--no-cost', '--json'],
      { encoding: 'utf8' }
    );
    const parsed = JSON.parse(cliOut);
    assert.equal(parsed.total_cost_index, undefined);
    assert.equal(parsed.models[0].cost_index, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('check-graduation.mjs: filters pre-predicate-change rows and classifies READY-FOR-REVIEW', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-grad-'));
  try {
    const logPath = path.join(dir, 'saturation-observe.jsonl');
    const rows = [
      // 3 rows BEFORE predicate_changed_at -> excluded
      ...Array.from({ length: 3 }, (_, i) => ({
        ts: '2026-05-01T00:00:00.000Z',
        session_id: `old-${i}`,
        verdict: 'would-nudge',
      })),
      // 10 rows AFTER predicate_changed_at -> READY-FOR-REVIEW
      ...Array.from({ length: 10 }, (_, i) => ({
        ts: '2026-10-01T00:00:00.000Z',
        session_id: `new-${i}`,
        verdict: 'would-nudge',
        in_scope: true,
        false_positive: false,
      })),
    ];
    fs.writeFileSync(logPath, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');

    const cfg = {
      graduation: {
        minHits: 10,
        hooks: {
          saturation: { log: 'saturation-observe.jsonl', predicate_changed_at: '2026-09-01T00:00:00.000Z' },
        },
      },
    };
    const res = evaluateGraduation({ projectDir: dir, stateDir: dir, config: cfg });
    assert.equal(res.hooks[0].excluded_pre_predicate, 3);
    assert.equal(res.hooks[0].in_scope_hits, 10);
    assert.equal(res.hooks[0].status, 'READY-FOR-REVIEW');

    // Adding a false positive blocks READY-FOR-REVIEW
    fs.appendFileSync(
      logPath,
      JSON.stringify({ ts: '2026-10-02T00:00:00.000Z', session_id: 'fp', verdict: 'would-nudge', false_positive: true }) + '\n'
    );
    const blocked = evaluateGraduation({ projectDir: dir, stateDir: dir, config: cfg });
    assert.equal(blocked.hooks[0].false_positives, 1);
    assert.equal(blocked.hooks[0].status, 'ACCUMULATING');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('check-efficacy.mjs: passes on repo root and catches orphan hooks, missing scripts, _comment keys, and unconsumed streams', () => {
  const repoAudit = runEfficacyAudit(REPO_ROOT);
  assert.equal(repoAudit.ok, true);
  assert.equal(repoAudit.disk_hooks, 16);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-eff-'));
  try {
    fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'hooks'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'tools'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'hooks', 'wired.mjs'), '// ok\n');
    fs.writeFileSync(path.join(dir, 'hooks', 'orphan.mjs'), '// orphan\n');
    fs.writeFileSync(
      path.join(dir, '.claude', 'settings.json'),
      JSON.stringify({
        hooks: {
          _comment: 'Must be caught!',
          PreToolUse: [
            { hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/hooks/wired.mjs"' }] },
            { hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/hooks/ghost.mjs"' }] },
          ],
        },
      })
    );
    fs.writeFileSync(
      path.join(dir, 'harness.config.json'),
      JSON.stringify({
        streams: [{ name: 's1', log: 's1.jsonl', producer: 'hooks/wired.mjs', consumer: 'tools/missing-consumer.mjs' }],
      })
    );

    const broken = runEfficacyAudit(dir);
    assert.equal(broken.ok, false);
    const checks = new Set(broken.findings.map((f) => f.check));
    assert.equal(checks.has('invalid-hooks-key'), true);
    assert.equal(checks.has('orphan-hook'), true);
    assert.equal(checks.has('missing-hook-script'), true);
    assert.equal(checks.has('unconsumed-stream'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('read-content-journal.mjs: detects H-A REVERT, H-B NEVER-PERSISTED, and FAMILY-A COMMIT-COLLISION', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-rcj-'));
  try {
    const jDir = path.join(dir, 'journal');
    fs.mkdirSync(jDir, { recursive: true });

    // H-A REVERT (A -> B -> A with same head_commit across 2 session files)
    fs.writeFileSync(
      path.join(jDir, 'journal-s1.jsonl'),
      [
        JSON.stringify({ utc: '2026-10-01T10:00:00Z', path: 'memory/index.md', sha256_worktree: 'aaa', head_commit: 'c1', matches_head: true, trigger: 'hook' }),
        JSON.stringify({ utc: '2026-10-01T10:01:00Z', path: 'memory/index.md', sha256_worktree: 'bbb', head_commit: 'c1', matches_head: false, trigger: 'hook' }),
      ].join('\n') + '\n'
    );
    fs.writeFileSync(
      path.join(jDir, 'journal-s2.jsonl'),
      [
        JSON.stringify({ utc: '2026-10-01T10:02:00Z', path: 'memory/index.md', sha256_worktree: 'aaa', head_commit: 'c1', matches_head: true, trigger: 'sampler' }),
        // H-B NEVER-PERSISTED
        JSON.stringify({ utc: '2026-10-01T10:03:00Z', path: 'memory/frozen.md', sha256_worktree: 'fff', head_commit: 'c1', matches_head: true, trigger: 'hook' }),
        JSON.stringify({ utc: '2026-10-01T10:04:00Z', path: 'memory/frozen.md', sha256_worktree: 'fff', head_commit: 'c1', matches_head: true, trigger: 'hook' }),
        // FAMILY-A COMMIT-COLLISION
        JSON.stringify({ utc: '2026-10-01T10:05:00Z', path: 'memory/collide.md', sha256_worktree: '111', head_commit: 'c1', matches_head: true, trigger: 'hook' }),
        JSON.stringify({ utc: '2026-10-01T10:06:00Z', path: 'memory/collide.md', sha256_worktree: '222', head_commit: 'c2', matches_head: true, trigger: 'hook' }),
      ].join('\n') + '\n'
    );

    const res = analyzeContentJournal({ projectDir: dir, journalDir: jDir });
    assert.equal(res.counts.ha_revert >= 1, true);
    assert.equal(res.counts.hb_never_persisted, 1);
    assert.equal(res.counts.family_a_commit_collision, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mutation-proof/run.mjs: CRLF byte-exact round-trip proof, survived check, and needle abort guards', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-mut-'));
  try {
    // 1. Worked CRLF example proof
    const exDir = path.join(dir, 'examples');
    fs.cpSync(path.join(REPO_ROOT, 'tools', 'mutation-proof', 'examples'), exDir, { recursive: true });
    const samplePath = path.join(exDir, 'sample-guard.mjs');
    const beforeBuf = fs.readFileSync(samplePath);
    assert.equal(beforeBuf.includes(Buffer.from('\r\n')), true);

    const proofRes = runManifestProof(path.join(exDir, 'manifest.tsv'), exDir);
    assert.equal(proofRes[0].verdict, 'CAUGHT');
    assert.equal(proofRes[0].arm1_code, 0);
    assert.notEqual(proofRes[0].arm2_code, 0);
    assert.equal(proofRes[0].arm3_code, 0);
    assert.equal(proofRes[0].restored_sha256, proofRes[0].baseline_sha256);

    const afterBuf = fs.readFileSync(samplePath);
    assert.equal(Buffer.compare(beforeBuf, afterBuf), 0);
    assert.equal(sha256Buffer(afterBuf), proofRes[0].baseline_sha256);

    // 2. SURVIVED verdict when test command passes despite mutation
    const trivialTarget = path.join(dir, 'trivial.txt');
    const needle = path.join(dir, 'n.txt');
    const repl = path.join(dir, 'r.txt');
    fs.writeFileSync(trivialTarget, 'lineA\r\nlineB\r\n');
    fs.writeFileSync(needle, 'lineA\n');
    fs.writeFileSync(repl, 'lineZ\n');
    const surv = runSingleMutationProof({
      target: trivialTarget,
      needle,
      replacement: repl,
      testCmd: `${JSON.stringify(process.execPath)} -e "process.exit(0)"`,
      cwd: dir,
    });
    assert.equal(surv.verdict, 'SURVIVED');
    assert.equal(fs.readFileSync(trivialTarget).toString('utf8'), 'lineA\r\nlineB\r\n');

    // 3. Abort on empty, absent, and ambiguous needles
    const emptyNeedle = path.join(dir, 'empty.txt');
    fs.writeFileSync(emptyNeedle, '\n');
    assert.throws(() => applyByteMutation(trivialTarget, emptyNeedle, repl), (e) => e instanceof MutationError && e.code === 'EMPTY_NEEDLE');

    const absentNeedle = path.join(dir, 'absent.txt');
    fs.writeFileSync(absentNeedle, 'missing-token');
    assert.throws(() => applyByteMutation(trivialTarget, absentNeedle, repl), (e) => e instanceof MutationError && e.code === 'ABSENT_NEEDLE');

    const dupTarget = path.join(dir, 'dup.txt');
    fs.writeFileSync(dupTarget, 'dup\ndup\n');
    const dupNeedle = path.join(dir, 'dup-n.txt');
    fs.writeFileSync(dupNeedle, 'dup');
    assert.throws(() => applyByteMutation(dupTarget, dupNeedle, repl), (e) => e instanceof MutationError && e.code === 'AMBIGUOUS_NEEDLE');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bin/init.mjs & bin/demo.mjs: E2E profile installs, template completeness, corpus headroom, non-clobber guard, efficacy pass, and demo CLI', () => {
  // Verify templates/ starter kit integrity (36 files) & root-only _comment placement
  const tplRoot = path.join(REPO_ROOT, 'templates');
  const expectedTplFiles = [
    'CLAUDE.md',
    'harness.config.json',
    'settings.json',
    'output-styles/readable.md',
    ...PROFILE_TEMPLATES.team.rules.map((r) => `rules/${r}`),
    ...PROFILE_TEMPLATES.team.agents.map((a) => `agents/${a}`),
    ...PROFILE_TEMPLATES.team.commands.map((c) => `commands/${c}`),
    ...PROFILE_TEMPLATES.team.skills.map((s) => `skills/${s}`),
  ];
  assert.equal(expectedTplFiles.length, 36);
  for (const rel of expectedTplFiles) {
    assert.equal(fs.existsSync(path.join(tplRoot, rel)), true, `Missing template file: ${rel}`);
  }

  const tplSettings = JSON.parse(fs.readFileSync(path.join(tplRoot, 'settings.json'), 'utf8'));
  assert.equal(typeof tplSettings._comment, 'string');
  assert.equal(typeof tplSettings._hooks_comment, 'string');
  for (const [ev, blocks] of Object.entries(tplSettings.hooks)) {
    assert.equal(ev.startsWith('_'), false, `Unexpected _-key directly in hooks: ${ev}`);
    for (const blk of blocks) {
      for (const k of Object.keys(blk)) {
        assert.equal(k.startsWith('_'), false, `Unexpected _-key in matcher block ${ev}: ${k}`);
      }
    }
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bin-e2e-'));
  try {
    for (const profile of ['minimal', 'solo', 'team']) {
      const target = path.join(dir, `proj-${profile}`);
      const res = initHarness({ target, profile });
      assert.equal(res.efficacy_ok, true, `Efficacy failed for profile=${profile}`);
      assert.equal(fs.existsSync(path.join(target, '.claude', 'settings.json')), true);
      assert.equal(fs.existsSync(path.join(target, 'harness.config.json')), true);
      assert.equal(fs.existsSync(path.join(target, 'CLAUDE.md')), true);
      assert.equal(fs.existsSync(path.join(target, '.claude', 'output-styles', 'readable.md')), true);
      assert.equal(fs.existsSync(path.join(target, 'memory', 'session-handoff.md')), true);

      for (const r of PROFILE_TEMPLATES[profile].rules) {
        assert.equal(fs.existsSync(path.join(target, '.claude', 'rules', r)), true, `${profile} missing rule ${r}`);
      }
      for (const a of PROFILE_TEMPLATES[profile].agents) {
        assert.equal(fs.existsSync(path.join(target, '.claude', 'agents', a)), true, `${profile} missing agent ${a}`);
      }
      for (const c of PROFILE_TEMPLATES[profile].commands) {
        assert.equal(fs.existsSync(path.join(target, '.claude', 'commands', c)), true, `${profile} missing command ${c}`);
      }
      for (const s of PROFILE_TEMPLATES[profile].skills) {
        assert.equal(fs.existsSync(path.join(target, '.claude', 'skills', s)), true, `${profile} missing skill ${s}`);
      }
    }

    // Team profile keeps CLAUDE.md + resident rules comfortably under corpus-cap-guard 2.4 B/tok ceiling
    const teamTarget = path.join(dir, 'proj-team');
    const claudeText = fs.readFileSync(path.join(teamTarget, 'CLAUDE.md'), 'utf8');
    const capRes = execFileSync(
      process.execPath,
      [path.join(teamTarget, 'hooks', 'corpus-cap-guard.mjs')],
      {
        cwd: teamTarget,
        input: JSON.stringify({
          tool_name: 'Edit',
          tool_input: {
            file_path: path.join(teamTarget, 'CLAUDE.md'),
            old_string: '# Project Harness Constitution',
            new_string: '# Project Harness Constitution\n\n<!-- verified headroom -->',
          },
        }),
        encoding: 'utf8',
        env: { ...process.env, CLAUDE_PROJECT_DIR: teamTarget },
      }
    );
    assert.equal(capRes.trim(), '');
    assert.ok(claudeText.length > 500);

    // Non-clobber vs --force
    const custTarget = path.join(dir, 'proj-minimal');
    const settingsPath = path.join(custTarget, '.claude', 'settings.json');
    fs.writeFileSync(settingsPath, '{"custom":true}\n');
    const second = initHarness({ target: custTarget, profile: 'minimal', force: false });
    assert.equal(second.skipped.includes(settingsPath), true);
    assert.equal(fs.readFileSync(settingsPath, 'utf8'), '{"custom":true}\n');

    const forced = initHarness({ target: custTarget, profile: 'minimal', force: true });
    assert.equal(forced.overwritten.includes(settingsPath), true);
    assert.equal(forced.efficacy_ok, true);

    // bin/demo.mjs E2E CLI execution
    const demoOut = execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'bin', 'demo.mjs'), '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8' }
    );
    const demoParsed = JSON.parse(demoOut);
    assert.equal(demoParsed.ok, true);
    assert.equal(demoParsed.passed, 9);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
