import path from 'node:path';
import {
  readHookInput,
  emitAdditionalContext,
  runHook,
  isMainModule,
} from './lib/io.mjs';
import { resolveProjectDir, loadConfig, resolveHookMode } from './lib/config.mjs';
import { resolveStateDir, appendJsonl } from './lib/jsonl.mjs';
import { extractCurrentTurn, countWords } from './lib/transcript.mjs';

const INTERNAL_PATTERNS = [
  /\bVL-\d+\b/g,
  /\bE?INV-\d+\b/g,
  /\bCLASS-[A-Z0-9][A-Z0-9-]{3,}\b/g,
  /\bAC-(?:[A-Z0-9]+-)*\d+[a-z]?\b/g,
  /\b(?:CD|RF|SD|QC|MF|BV|EC|LR|WS|HC)-\d+[a-z]?\b/g,
  /\bH-\d+\b/g,
  /(?<![A-Za-z0-9`#])(?=[0-9a-f]{7,40}(?![A-Za-z0-9`]))[a-f]*[0-9][0-9a-f]*/g,
];

function stripCodeAndUrls(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/(?:https?|file):\/\/[^\s)>]+/gi, ' ');
}

function longestSentenceWords(prose) {
  const sentences = prose
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  let maxLen = 0;
  for (const s of sentences) {
    const wc = countWords(s);
    if (wc > maxLen) maxLen = wc;
  }
  return maxLen;
}

function findInternalIds(prose, allowedKeyRegex) {
  const found = new Set();
  for (const pat of INTERNAL_PATTERNS) {
    const matches = prose.match(pat) || [];
    for (const m of matches) {
      if (allowedKeyRegex && allowedKeyRegex.test(m)) continue;
      found.add(m);
    }
  }
  return [...found];
}

export async function main() {
  const { ok, payload } = readHookInput();
  if (!ok || !payload) return;

  // Main-thread closing message only
  if (payload.stop_hook_active || payload.agent_id || payload.agent_transcript_path) return;

  const projectDir = resolveProjectDir(payload);
  const config = loadConfig(projectDir);
  const mode = resolveHookMode(config, 'chatReadability', 'HARNESS_CHAT_READABILITY');
  if (mode === 'off') return;

  const stateDir = resolveStateDir();
  const logPath = path.join(stateDir, 'chat-readability.jsonl');
  const sessionId = String(payload.session_id || 'unknown');

  const turn = payload.transcript_path ? extractCurrentTurn(payload.transcript_path) : { found: false, askCount: 1, closingText: '' };
  const closingMsg =
    typeof payload.last_assistant_message === 'string' && payload.last_assistant_message.trim()
      ? payload.last_assistant_message.trim()
      : turn.closingText;

  if (!closingMsg) {
    appendJsonl(logPath, {
      ts: new Date().toISOString(),
      session_id: sessionId,
      verdict: 'NO-PAYLOAD',
    });
    return;
  }

  const crCfg = config.hooks?.chatReadability || {};
  const askCount = turn.found ? turn.askCount : 1;
  const baseMaxWords = Number(crCfg.baseMaxWords ?? 220);
  const perExtraAsk = Number(crCfg.perExtraAskWords ?? 40);
  const maxWords = baseMaxWords + Math.max(0, askCount - 1) * perExtraAsk;
  const maxSentLimit = Number(crCfg.maxSentenceWords ?? 25);
  const maxHeadings = Number(crCfg.maxHeadings ?? 2);

  let allowedKeyRegex = null;
  if (crCfg.allowedExternalKeyPattern) {
    try {
      allowedKeyRegex = new RegExp(crCfg.allowedExternalKeyPattern);
    } catch {
      allowedKeyRegex = null;
    }
  }

  const prose = stripCodeAndUrls(closingMsg);
  const words = countWords(prose);
  const longestSent = longestSentenceWords(prose);
  const internalIds = findInternalIds(prose, allowedKeyRegex);
  const headings = (closingMsg.match(/(?:^|\n)\s{0,3}#{2,6}\s/g) || []).length;

  const breaches = [];
  if (words > maxWords) breaches.push(`${words} words (limit ${maxWords})`);
  if (longestSent > maxSentLimit) breaches.push(`sentence of ${longestSent} words (limit ${maxSentLimit})`);
  if (internalIds.length > 0) breaches.push(`internal IDs (${internalIds.slice(0, 3).join(', ')})`);
  if (headings > maxHeadings) breaches.push(`${headings} headings (limit ${maxHeadings})`);

  const verdict = breaches.length > 0 ? 'BREACH' : 'OK';
  appendJsonl(logPath, {
    ts: new Date().toISOString(),
    session_id: sessionId,
    ask_count: askCount,
    words,
    max_words: maxWords,
    longest_sentence: longestSent,
    internal_ids: internalIds,
    headings,
    verdict,
    breaches,
  });

  if (verdict !== 'BREACH') return;

  // Never block Stop to avoid double wall-of-text; inject feedback for next turn
  emitAdditionalContext(
    'Stop',
    `[READABILITY] Previous closing message breached output style (${breaches.join('; ')}). Keep the NEXT closing reply under ${maxWords} words, <=${maxSentLimit} words per sentence, and avoid internal identifiers.`
  );
}

if (isMainModule(import.meta.url)) {
  await runHook('HARNESS_CHAT_READABILITY', main);
}
