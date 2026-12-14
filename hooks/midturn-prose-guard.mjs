import path from 'node:path';
import {
  readHookInput,
  emitAdditionalContext,
  runHook,
  isMainModule,
} from './lib/io.mjs';
import { resolveProjectDir, loadConfig, resolveHookMode } from './lib/config.mjs';
import { resolveStateDir, appendJsonl } from './lib/jsonl.mjs';
import { extractCurrentTurn } from './lib/transcript.mjs';

export async function main() {
  const { ok, payload } = readHookInput();
  if (!ok || !payload) return;

  if (payload.stop_hook_active || payload.agent_id || payload.agent_transcript_path) return;

  const projectDir = resolveProjectDir(payload);
  const config = loadConfig(projectDir);
  const mode = resolveHookMode(config, 'midturnProse', 'HARNESS_MIDTURN_PROSE');
  if (mode === 'off') return;

  const stateDir = resolveStateDir();
  const logPath = path.join(stateDir, 'midturn-prose.jsonl');
  const sessionId = String(payload.session_id || 'unknown');
  const transcriptPath = String(payload.transcript_path || '').trim();

  const turn = extractCurrentTurn(transcriptPath);
  if (!turn.found) {
    appendJsonl(logPath, {
      ts: new Date().toISOString(),
      session_id: sessionId,
      verdict: 'INDETERMINATE',
      reason: 'no-turn-boundary',
    });
    return;
  }

  if (turn.toolCalls.length === 0) {
    appendJsonl(logPath, {
      ts: new Date().toISOString(),
      session_id: sessionId,
      tool_uses: 0,
      fragments: 0,
      midturn_words: 0,
      verdict: 'OK',
    });
    return;
  }

  const mpCfg = config.hooks?.midturnProse || {};
  const maxFragments = Number(mpCfg.maxFragments ?? 3);
  const maxMidturnWords = Number(mpCfg.maxMidturnWords ?? 120);

  const fragments = turn.midturnBlocks.length;
  const midturnWords = turn.midturnWords;

  const breaches = [];
  if (fragments > maxFragments) breaches.push(`${fragments} mid-turn fragments (max ${maxFragments})`);
  if (midturnWords > maxMidturnWords) breaches.push(`${midturnWords} mid-turn words (max ${maxMidturnWords})`);

  const verdict = breaches.length > 0 ? 'BREACH' : 'OK';
  appendJsonl(logPath, {
    ts: new Date().toISOString(),
    session_id: sessionId,
    tool_uses: turn.toolCalls.length,
    fragments,
    midturn_words: midturnWords,
    verdict,
    breaches,
  });

  if (verdict !== 'BREACH') return;

  emitAdditionalContext(
    'Stop',
    `[MIDTURN-PROSE] Previous tool-using turn scattered narration (${breaches.join('; ')}). On the NEXT turn, emit at most one brief opening line before tools and consolidate explanations into one closing message.`
  );
}

if (isMainModule(import.meta.url)) {
  await runHook('HARNESS_MIDTURN_PROSE', main);
}
