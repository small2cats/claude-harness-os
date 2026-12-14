import fs from 'node:fs';
import path from 'node:path';

/**
 * Read up to maxLines from the tail of a JSONL transcript within maxBytes.
 * Uses shared read open and skips any leading truncated line when offset > 0.
 * @param {string} transcriptPath
 * @param {number} [maxBytes]
 * @param {number} [maxLines]
 * @returns {string[]}
 */
export function readTranscriptTailLines(transcriptPath, maxBytes = 1048576, maxLines = 500) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return [];
  const stat = fs.statSync(transcriptPath);
  if (stat.size === 0) return [];

  const bytesToRead = Math.min(stat.size, maxBytes);
  const startOffset = stat.size - bytesToRead;
  const buf = Buffer.allocUnsafe(bytesToRead);
  const fd = fs.openSync(transcriptPath, 'r');
  try {
    let total = 0;
    while (total < bytesToRead) {
      const n = fs.readSync(fd, buf, total, bytesToRead - total, startOffset + total);
      if (n === 0) break;
      total += n;
    }
    let text = buf.subarray(0, total).toString('utf8');
    if (startOffset > 0) {
      const nl = text.indexOf('\n');
      text = nl === -1 ? '' : text.slice(nl + 1);
    }
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length > maxLines) {
      return lines.slice(lines.length - maxLines);
    }
    return lines;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Sum total input context tokens from a Claude API message.usage object.
 * @param {Record<string, any> | null | undefined} usage
 * @returns {number}
 */
export function extractUsageTokens(usage) {
  if (!usage || typeof usage !== 'object') return 0;
  const input = Number(usage.input_tokens || 0);
  const cacheRead = Number(usage.cache_read_input_tokens || 0);
  const cacheCreate = Number(usage.cache_creation_input_tokens || 0);
  return input + cacheRead + cacheCreate;
}

/**
 * Inspect transcript tail for maximum non-zero assistant message.usage token count.
 * Taking the max across the tail avoids masking high usage with trailing 0-token or synthetic records.
 * @param {string} transcriptPath
 * @param {number} [tailLines]
 * @returns {{ maxTokens: number, latestTokens: number, model: string, latestModel: string, count: number }}
 */
export function extractMaxTailUsage(transcriptPath, tailLines = 400) {
  const lines = readTranscriptTailLines(transcriptPath, 1048576, tailLines);
  let maxTokens = 0;
  let latestTokens = 0;
  let model = '';
  let latestModel = '';
  let count = 0;

  for (const line of lines) {
    if (!line.includes('usage')) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (obj?.type !== 'assistant') continue;
    const msg = obj.message;
    if (!msg || typeof msg !== 'object') continue;
    const msgModel = String(msg.model || '');
    if (msgModel.toLowerCase().includes('synthetic')) continue;
    const tok = extractUsageTokens(msg.usage);
    if (tok <= 0) continue;

    count += 1;
    latestTokens = tok;
    if (msgModel) latestModel = msgModel;
    if (tok >= maxTokens) {
      maxTokens = tok;
      if (msgModel) model = msgModel;
    }
  }

  return { maxTokens, latestTokens, model, latestModel, count };
}

/**
 * Extract unique served non-synthetic model IDs from transcript tail.
 * @param {string} transcriptPath
 * @param {number} [tailLines]
 * @returns {string[]}
 */
export function extractServedModels(transcriptPath, tailLines = 400) {
  const lines = readTranscriptTailLines(transcriptPath, 1048576, tailLines);
  const seen = new Set();
  for (const line of lines) {
    if (!line.includes('"model"')) continue;
    try {
      const obj = JSON.parse(line);
      const m = String(obj?.message?.model || '').trim();
      if (m && !m.toLowerCase().includes('synthetic')) {
        seen.add(m);
      }
    } catch {
      continue;
    }
  }
  return [...seen].sort();
}

function isToolResultOnlyUserRecord(obj) {
  if (obj?.tool_use_id) return true;
  const content = obj?.message?.content ?? obj?.content;
  if (!Array.isArray(content) || content.length === 0) return false;
  return content.every((block) => block && block.type === 'tool_result');
}

/**
 * Extract plain user-visible text blocks from message content (strictly excludes thinking blocks).
 * @param {string | Array<Record<string, any>> | undefined} content
 * @returns {string[]}
 */
export function extractTextBlocks(content) {
  if (typeof content === 'string') {
    const t = content.trim();
    return t ? [t] : [];
  }
  if (!Array.isArray(content)) return [];
  const texts = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      const t = block.text.trim();
      if (t) texts.push(t);
    }
  }
  return texts;
}

export function countWords(text) {
  if (!text) return 0;
  const matches = text.match(/[A-Za-z0-9][A-Za-z0-9'_-]*/g);
  return matches ? matches.length : 0;
}

/**
 * Estimate distinct asks in a human prompt (bounded 1..8) for readability ceiling scaling.
 * @param {string} userText
 * @returns {number}
 */
export function estimateAskCount(userText) {
  if (!userText) return 1;
  const numbered = userText.match(/(?:^|\n)\s*(?:\d+[.)]|[-*]\s)/g)?.length || 0;
  const questions = userText.match(/\?/g)?.length || 0;
  return Math.max(1, Math.min(8, Math.max(numbered, questions, 1)));
}

/**
 * Parse current human turn from transcript tail, extracting tool calls,
 * mid-turn assistant fragments (excluding thinking/meta/sidechain), and closing message.
 * @param {string} transcriptPath
 * @param {number} [maxBytes]
 */
export function extractCurrentTurn(transcriptPath, maxBytes = 1048576) {
  const lines = readTranscriptTailLines(transcriptPath, maxBytes, 1000);
  const records = [];
  for (const line of lines) {
    try {
      records.push(JSON.parse(line));
    } catch {
      continue;
    }
  }

  let turnStartIdx = -1;
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const rec = records[i];
    if (rec?.type !== 'user') continue;
    if (rec.isMeta || rec.isSidechain) continue;
    if (isToolResultOnlyUserRecord(rec)) continue;
    turnStartIdx = i;
    break;
  }

  if (turnStartIdx === -1) {
    return {
      found: false,
      userText: '',
      askCount: 1,
      toolCalls: [],
      midturnBlocks: [],
      midturnWords: 0,
      closingText: '',
      inhibitorText: '',
    };
  }

  const slice = records.slice(turnStartIdx);
  const userRec = slice[0];
  const userText = extractTextBlocks(userRec?.message?.content ?? userRec?.content).join('\n');
  const askCount = estimateAskCount(userText);

  const toolCalls = [];
  const textEntries = [];
  let eventIndex = 0;
  let lastToolEventIndex = -1;

  for (let i = 1; i < slice.length; i += 1) {
    const rec = slice[i];
    if (rec?.isMeta || rec?.isSidechain) continue;
    if (rec?.type !== 'assistant') continue;

    const content = rec?.message?.content ?? rec?.content;
    if (typeof content === 'string') {
      const trimmed = content.trim();
      if (trimmed) {
        textEntries.push({ text: trimmed, idx: eventIndex });
        eventIndex += 1;
      }
      continue;
    }

    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'tool_use') {
        toolCalls.push({
          name: String(block.name || ''),
          id: String(block.id || ''),
          input: block.input && typeof block.input === 'object' ? block.input : {},
        });
        lastToolEventIndex = eventIndex;
        eventIndex += 1;
      } else if (block.type === 'text' && typeof block.text === 'string') {
        const trimmed = block.text.trim();
        if (trimmed) {
          textEntries.push({ text: trimmed, idx: eventIndex });
          eventIndex += 1;
        }
      }
      // Explicitly ignore block.type === 'thinking'
    }
  }

  let closingText = '';
  let midturnBlocks = [];

  if (toolCalls.length === 0) {
    closingText = textEntries.length > 0 ? textEntries[textEntries.length - 1].text : '';
  } else if (textEntries.length > 0) {
    const lastEntry = textEntries[textEntries.length - 1];
    if (lastEntry.idx > lastToolEventIndex) {
      closingText = lastEntry.text;
      midturnBlocks = textEntries.slice(0, -1).map((e) => e.text);
    } else {
      // Turn ended with tool_use and no trailing closing text block
      midturnBlocks = textEntries.map((e) => e.text);
    }
  }

  const midturnWords = midturnBlocks.reduce((acc, blk) => acc + countWords(blk), 0);
  const inhibitorText = textEntries.map((e) => e.text).join('\n');

  return {
    found: true,
    userText,
    askCount,
    toolCalls,
    midturnBlocks,
    midturnWords,
    closingText,
    inhibitorText,
  };
}

/**
 * Discover sibling/nested subagent transcripts under <dir>/<stem>/subagents/*.jsonl.
 * Counts tool_use calls per child transcript for over-delegation detection.
 * @param {string} transcriptPath
 * @returns {Array<{ path: string, id: string, agentType: string, toolCalls: number }>}
 */
export function discoverSubagentTranscripts(transcriptPath) {
  if (!transcriptPath) return [];
  const dir = path.dirname(transcriptPath);
  const stem = path.basename(transcriptPath, path.extname(transcriptPath));
  const candidates = [
    path.join(dir, stem, 'subagents'),
    path.join(dir, 'subagents'),
  ];

  const subDir = candidates.find((p) => fs.existsSync(p));
  if (!subDir) return [];

  let files = [];
  try {
    files = fs
      .readdirSync(subDir)
      .filter((f) => f.endsWith('.jsonl'))
      .sort()
      .slice(0, 40);
  } catch {
    return [];
  }

  const results = [];
  for (const file of files) {
    const full = path.join(subDir, file);
    let raw = '';
    try {
      raw = fs.readFileSync(full, 'utf8');
    } catch {
      continue;
    }

    let toolCalls = 0;
    for (const line of raw.split(/\r?\n/)) {
      if (!line.includes('tool_use')) continue;
      try {
        const obj = JSON.parse(line);
        const content = obj?.message?.content ?? obj?.content;
        if (Array.isArray(content)) {
          for (const block of content) {
            if (block?.type === 'tool_use') toolCalls += 1;
          }
        }
      } catch {
        continue;
      }
    }

    const metaPath = full.replace(/\.jsonl$/, '.meta.json');
    let agentType = 'subagent';
    try {
      if (fs.existsSync(metaPath)) {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        if (meta?.agentType) agentType = String(meta.agentType);
      }
    } catch {
      // ignore invalid meta
    }

    results.push({
      path: full,
      id: path.basename(file, '.jsonl'),
      agentType,
      toolCalls,
    });
  }

  return results;
}
