import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { parseJsonSafe, parseCliArgs } from '../hooks/lib/io.mjs';
import { loadConfig, resolveHookMode } from '../hooks/lib/config.mjs';
import {
  sanitizeId,
  atomicWriteJson,
  readJsonSafe,
  appendJsonl,
  readJsonl,
} from '../hooks/lib/jsonl.mjs';
import {
  toPosixPath,
  relativeToProject,
  matchGlob,
  matchesAnyGlob,
  parseFrontmatter,
} from '../hooks/lib/paths.mjs';
import {
  extractMaxTailUsage,
  extractServedModels,
  extractCurrentTurn,
  discoverSubagentTranscripts,
} from '../hooks/lib/transcript.mjs';

function makeTmpDir(prefix = 'harness-lib-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('io.mjs: parseJsonSafe handles BOM, objects, arrays, and invalid JSON', () => {
  assert.deepEqual(parseJsonSafe('\uFEFF{"a":1}'), { ok: true, value: { a: 1 } });
  assert.equal(parseJsonSafe('[1,2,3]').ok, false);
  assert.equal(parseJsonSafe('').ok, false);
  assert.equal(parseJsonSafe('{bad json').ok, false);
});

test('io.mjs: parseCliArgs handles --flag val, --key=val, and boolean flags', () => {
  const parsed = parseCliArgs(['--target', '/tmp/foo', '--profile=solo', '--force', 'pos1']);
  assert.equal(parsed.flags.target, '/tmp/foo');
  assert.equal(parsed.flags.profile, 'solo');
  assert.equal(parsed.flags.force, true);
  assert.deepEqual(parsed.positional, ['pos1']);
});

test('config.mjs: loadConfig merges overrides and fails open on malformed JSON', () => {
  const dir = makeTmpDir();
  try {
    fs.writeFileSync(
      path.join(dir, 'harness.config.json'),
      JSON.stringify({ hooks: { bulkAdmission: { maxReadBytes: 4096 } } })
    );
    const merged = loadConfig(dir);
    assert.equal(merged.hooks.bulkAdmission.maxReadBytes, 4096);
    assert.equal(merged.hooks.bulkAdmission.mode, 'enforce');
    assert.equal(merged.tiers.judgment, 'opus');

    fs.writeFileSync(path.join(dir, 'harness.config.json'), '{not-valid-json');
    const fallback = loadConfig(dir);
    assert.equal(fallback.hooks.bulkAdmission.maxReadBytes, 20480);

    assert.equal(resolveHookMode(merged, 'bulkAdmission', ''), 'enforce');
    process.env.HARNESS_TEST_MODE_KEY = '0';
    assert.equal(resolveHookMode(merged, 'bulkAdmission', 'HARNESS_TEST_MODE_KEY'), 'off');
    delete process.env.HARNESS_TEST_MODE_KEY;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('jsonl.mjs: atomicWriteJson, appendJsonl, readJsonl, and sanitizeId', () => {
  const dir = makeTmpDir();
  try {
    assert.equal(sanitizeId('sess/123:abc?'), 'sess_123_abc_');
    const jsonFile = path.join(dir, 'nested', 'state.json');
    atomicWriteJson(jsonFile, { ok: true, count: 3 });
    assert.deepEqual(readJsonSafe(jsonFile), { ok: true, count: 3 });

    const logFile = path.join(dir, 'events.jsonl');
    appendJsonl(logFile, { id: 1 });
    fs.appendFileSync(logFile, 'corrupt-line\n');
    appendJsonl(logFile, { id: 2 });
    const parsed = readJsonl(logFile);
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.badLines, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('paths.mjs: cross-platform path normalization, globs, and frontmatter parsing', () => {
  assert.equal(toPosixPath('D:\\workspace\\repo\\src\\app.mjs'), 'D:/workspace/repo/src/app.mjs');
  assert.equal(
    relativeToProject('D:\\workspace\\repo', 'D:\\workspace\\repo\\src\\app.mjs'),
    process.platform === 'win32' ? 'src/app.mjs' : 'src/app.mjs'
  );
  assert.equal(relativeToProject('/tmp/proj', '/tmp/other/file.mjs'), null);

  assert.equal(matchGlob('memory/**/*.md', 'memory/session-handoff.md'), true);
  assert.equal(matchGlob('memory/**/*.md', 'memory/decisions/arch.md'), true);
  assert.equal(matchGlob('.claude/{rules,skills}/**', '.claude/rules/sec.md'), true);
  assert.equal(matchesAnyGlob(['src/*.ts', 'docs/*.md'], 'docs/readme.md'), true);
  assert.equal(matchesAnyGlob(['src/*.ts'], 'docs/readme.md'), false);

  const mdInline = `---\ndescription: "Check API boundaries"\npaths: ["src/**/*.ts", "lib/*.mjs"]\n---\nBody here`;
  const fm1 = parseFrontmatter(mdInline);
  assert.equal(fm1.description, 'Check API boundaries');
  assert.deepEqual(fm1.paths, ['src/**/*.ts', 'lib/*.mjs']);

  const mdList = `---\npaths:\n  - "tools/**/*.mjs"\n  - "bin/*.mjs"\n---\nBody`;
  const fm2 = parseFrontmatter(mdList);
  assert.deepEqual(fm2.paths, ['tools/**/*.mjs', 'bin/*.mjs']);
});

test('transcript.mjs: usage max-tail, turn extraction excluding thinking, and subagent discovery', () => {
  const dir = makeTmpDir();
  try {
    const tPath = path.join(dir, 'sess.jsonl');
    const subDir = path.join(dir, 'sess', 'subagents');
    fs.mkdirSync(subDir, { recursive: true });

    const lines = [
      { type: 'user', message: { content: '1. Inspect alpha\n2. Fix beta' } },
      {
        type: 'assistant',
        message: {
          model: 'claude-sonnet-4-6',
          usage: { input_tokens: 10000, cache_read_input_tokens: 150000, cache_creation_input_tokens: 5000 },
          content: [
            { type: 'thinking', thinking: 'Internal reasoning should not count as midturn prose.' },
            { type: 'text', text: 'Opening check.' },
            { type: 'tool_use', id: 'u1', name: 'Read', input: { file_path: 'a.mjs' } },
          ],
        },
      },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'u1', content: 'ok' }] } },
      {
        type: 'assistant',
        isSidechain: true,
        message: {
          model: 'claude-haiku-4-5',
          content: [{ type: 'text', text: 'Sidechain text ignored' }],
        },
      },
      {
        type: 'assistant',
        message: {
          model: 'claude-sonnet-4-6',
          usage: { input_tokens: 0, output_tokens: 0 },
          content: [{ type: 'text', text: 'Final summary.' }],
        },
      },
    ];
    fs.writeFileSync(tPath, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');

    fs.writeFileSync(
      path.join(subDir, 'agent-1.jsonl'),
      JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 'c1', name: 'Read', input: {} }] },
      }) + '\n'
    );
    fs.writeFileSync(path.join(subDir, 'agent-1.meta.json'), JSON.stringify({ agentType: 'reviewer' }));

    const usage = extractMaxTailUsage(tPath);
    assert.equal(usage.maxTokens, 165000);
    assert.equal(usage.model, 'claude-sonnet-4-6');

    const models = extractServedModels(tPath);
    assert.deepEqual(models, ['claude-haiku-4-5', 'claude-sonnet-4-6']);

    const turn = extractCurrentTurn(tPath);
    assert.equal(turn.found, true);
    assert.equal(turn.askCount, 2);
    assert.equal(turn.toolCalls.length, 1);
    assert.equal(turn.midturnBlocks.length, 1);
    assert.equal(turn.closingText, 'Final summary.');

    const subs = discoverSubagentTranscripts(tPath);
    assert.equal(subs.length, 1);
    assert.equal(subs[0].agentType, 'reviewer');
    assert.equal(subs[0].toolCalls, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
