import fs from 'node:fs';
import path from 'node:path';
import { parseCliArgs, isMainModule } from '../hooks/lib/io.mjs';
import { loadConfig, resolveProjectDir } from '../hooks/lib/config.mjs';
import { readJsonSafe } from '../hooks/lib/jsonl.mjs';

const MODEL_WEIGHTS = {
  opus: { in: 15.0, out: 75.0, cr: 1.5, cw5m: 18.75 },
  sonnet: { in: 3.0, out: 15.0, cr: 0.3, cw5m: 3.75 },
  haiku: { in: 0.8, out: 4.0, cr: 0.08, cw5m: 1.0 },
  other: { in: 3.0, out: 15.0, cr: 0.3, cw5m: 3.75 },
};

export function normalizeModelFamily(modelId) {
  const m = String(modelId || '').toLowerCase();
  if (!m) return 'other';
  if (m.includes('opus')) return 'opus';
  if (m.includes('sonnet')) return 'sonnet';
  if (m.includes('haiku')) return 'haiku';
  return 'other';
}

export function normalizeModelName(modelId) {
  return String(modelId || 'unknown')
    .trim()
    .toLowerCase()
    .replace(/\[[^\]]+\]$/, '')
    .replace(/-\d{8}$/, '');
}

function nearestRankPercentile(sortedAsc, pct) {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.min(
    sortedAsc.length - 1,
    Math.max(0, Math.round((pct / 100) * (sortedAsc.length - 1)))
  );
  return sortedAsc[idx];
}

function collectTranscriptFiles(projectDir, sessionId) {
  if (!fs.existsSync(projectDir)) return [];
  const files = [];

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        if (sessionId) {
          const base = path.basename(full, '.jsonl');
          const rel = path.relative(projectDir, full);
          if (base === sessionId || rel.split(path.sep)[0] === sessionId) {
            files.push(full);
          }
        } else {
          files.push(full);
        }
      }
    }
  }

  walk(projectDir);
  return files.sort();
}

function parseTranscriptDeduplicated(filePath, cutoffMs) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);

  // Pass 1: Deduplicate streaming assistant chunks by message.id keeping max output_tokens
  const winners = new Map();
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.includes('assistant') || !line.includes('usage')) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (obj?.type !== 'assistant' || !obj?.message?.usage) continue;
    const model = String(obj.message.model || '').trim();
    if (!model || model.toLowerCase().includes('synthetic')) continue;

    if (cutoffMs > 0 && obj.timestamp) {
      const tsMs = Date.parse(obj.timestamp);
      if (Number.isFinite(tsMs) && tsMs < cutoffMs) continue;
    }

    const msgId = obj.message.id ? String(obj.message.id) : `noid|${filePath}|${i}`;
    const outTok = Number(obj.message.usage.output_tokens || 0);
    const prev = winners.get(msgId);
    if (!prev || outTok >= prev.outTok) {
      winners.set(msgId, { outTok, lineIndex: i, obj });
    }
  }

  return [...winners.values()]
    .sort((a, b) => a.lineIndex - b.lineIndex)
    .map((w) => w.obj);
}

/**
 * Scan project transcripts and produce token, delegation-share, and subagent setup cost telemetry.
 */
export function analyzeTokenUsage(options = {}) {
  const projectDir = path.resolve(options.projectDir || process.cwd());
  const sessionId = options.sessionId ? String(options.sessionId) : '';
  const days = Number.isFinite(Number(options.days)) ? Number(options.days) : 0;
  const cutoffMs = !sessionId && days > 0 ? Date.now() - Math.abs(days) * 86400 * 1000 : 0;
  const thresholdPct = Number(options.topTierThreshold ?? 40);

  const files = collectTranscriptFiles(projectDir, sessionId);
  const byModel = new Map();
  const byFamily = new Map();
  const setupCosts = [];

  let mainRequests = 0;
  let mainTokens = 0;
  let subagentRequests = 0;
  let subagentTokens = 0;
  let totalRequests = 0;
  let totalTokens = 0;
  let totalCostIndex = 0;

  for (const file of files) {
    const records = parseTranscriptDeduplicated(file, cutoffMs);
    if (records.length === 0) continue;

    const metaPath = file.replace(/\.jsonl$/, '.meta.json');
    const hasSidecar = fs.existsSync(metaPath);
    const isSubagent =
      hasSidecar || /[\\/]subagents[\\/]/.test(file);

    const meta = hasSidecar ? readJsonSafe(metaPath, {}) : null;
    const seat = isSubagent ? String(meta?.agentType || 'subagent') : 'main';

    let isFirstInTranscript = true;
    for (const rec of records) {
      const usage = rec.message.usage || {};
      const uIn = Number(usage.input_tokens || 0);
      const uOut = Number(usage.output_tokens || 0);
      const uCr = Number(usage.cache_read_input_tokens || 0);
      const uCw = Number(usage.cache_creation_input_tokens || 0);
      const reqTokens = uIn + uOut + uCr + uCw;

      const modelRaw = String(rec.message.model || 'unknown');
      const modelNorm = normalizeModelName(modelRaw);
      const family = normalizeModelFamily(modelNorm);
      const rate = MODEL_WEIGHTS[family] || MODEL_WEIGHTS.other;

      const reqCost =
        (uIn * rate.in + uOut * rate.out + uCr * rate.cr + uCw * rate.cw5m) / 1e6;

      totalRequests += 1;
      totalTokens += reqTokens;
      totalCostIndex += reqCost;

      if (isSubagent) {
        subagentRequests += 1;
        subagentTokens += reqTokens;
      } else {
        mainRequests += 1;
        mainTokens += reqTokens;
      }

      if (isSubagent && isFirstInTranscript) {
        setupCosts.push({
          seat,
          family,
          setupTokens: uIn + uCw,
          file: path.basename(file),
        });
      }
      isFirstInTranscript = false;

      const mEntry = byModel.get(modelNorm) || {
        model: modelNorm,
        family,
        requests: 0,
        input_tokens: 0,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_creation_tokens: 0,
        total_tokens: 0,
        cost_index: 0,
      };
      mEntry.requests += 1;
      mEntry.input_tokens += uIn;
      mEntry.output_tokens += uOut;
      mEntry.cache_read_tokens += uCr;
      mEntry.cache_creation_tokens += uCw;
      mEntry.total_tokens += reqTokens;
      mEntry.cost_index += reqCost;
      byModel.set(modelNorm, mEntry);

      const fEntry = byFamily.get(family) || {
        family,
        requests: 0,
        total_tokens: 0,
        output_tokens: 0,
        cost_index: 0,
      };
      fEntry.requests += 1;
      fEntry.total_tokens += reqTokens;
      fEntry.output_tokens += uOut;
      fEntry.cost_index += reqCost;
      byFamily.set(family, fEntry);
    }
  }

  const opusStats = byFamily.get('opus') || {
    requests: 0,
    total_tokens: 0,
    output_tokens: 0,
    cost_index: 0,
  };
  const topTierTokenSharePct =
    totalTokens > 0 ? Number(((opusStats.total_tokens / totalTokens) * 100).toFixed(2)) : 0;
  const topTierCostSharePct =
    totalCostIndex > 0 ? Number(((opusStats.cost_index / totalCostIndex) * 100).toFixed(2)) : 0;
  const delegationSharePct =
    totalTokens > 0 ? Number(((subagentTokens / totalTokens) * 100).toFixed(2)) : 0;

  const effectiveTopSharePct = options.noCost ? topTierTokenSharePct : topTierCostSharePct;
  const topTierOverConcentrated =
    totalRequests > 0 && (topTierTokenSharePct > thresholdPct || (!options.noCost && topTierCostSharePct > thresholdPct));

  const setupValues = setupCosts.map((s) => s.setupTokens).sort((a, b) => a - b);
  const setupCostSummary = {
    subagent_dispatches: setupValues.length,
    min: setupValues.length ? setupValues[0] : 0,
    p50: nearestRankPercentile(setupValues, 50),
    p90: nearestRankPercentile(setupValues, 90),
    max: setupValues.length ? setupValues[setupValues.length - 1] : 0,
  };

  const models = [...byModel.values()]
    .map((m) => ({
      ...m,
      cost_index: Number(m.cost_index.toFixed(4)),
    }))
    .sort((a, b) => b.total_tokens - a.total_tokens || a.model.localeCompare(b.model));

  return {
    transcript_files: files.length,
    total_requests: totalRequests,
    total_tokens: totalTokens,
    total_cost_index: Number(totalCostIndex.toFixed(4)),
    models,
    delegation: {
      main_requests: mainRequests,
      main_tokens: mainTokens,
      subagent_requests: subagentRequests,
      subagent_tokens: subagentTokens,
      subagent_share_pct: delegationSharePct,
      top_tier_family: 'opus',
      top_tier_token_share_pct: topTierTokenSharePct,
      top_tier_cost_share_pct: topTierCostSharePct,
      effective_top_tier_share_pct: effectiveTopSharePct,
      threshold_pct: thresholdPct,
      top_tier_over_concentrated: topTierOverConcentrated,
    },
    dispatch_break_even: setupCostSummary,
  };
}

function formatTextReport(report, noCost) {
  const lines = [
    `Token Report (${report.transcript_files} transcript files, ${report.total_requests} requests, ${report.total_tokens} total tokens)`,
    '',
    'Per-Model Usage:',
  ];
  if (report.models.length === 0) {
    lines.push('  (no assistant usage records found)');
  } else {
    for (const m of report.models) {
      const costPart = noCost ? '' : ` · cost_idx=${m.cost_index.toFixed(2)}`;
      lines.push(
        `  - ${m.model} [${m.family}]: req=${m.requests} in=${m.input_tokens} cr=${m.cache_read_tokens} cc=${m.cache_creation_tokens} out=${m.output_tokens} total=${m.total_tokens}${costPart}`
      );
    }
  }
  lines.push('');
  lines.push(
    `Delegation Share: main=${report.delegation.main_requests} req (${report.delegation.main_tokens} tok) | subagents=${report.delegation.subagent_requests} req (${report.delegation.subagent_tokens} tok, ${report.delegation.subagent_share_pct}%)`
  );
  lines.push(
    `Top-Tier (opus) Share: ${report.delegation.top_tier_token_share_pct}% tokens` +
      (noCost ? '' : ` / ${report.delegation.top_tier_cost_share_pct}% cost-weighted`) +
      ` [threshold >${report.delegation.threshold_pct}% -> ${report.delegation.top_tier_over_concentrated ? 'FLAGGED' : 'OK'}]`
  );
  lines.push(
    `Subagent Setup Cost (input + cache_creation): n=${report.dispatch_break_even.subagent_dispatches} P50=${report.dispatch_break_even.p50} P90=${report.dispatch_break_even.p90} max=${report.dispatch_break_even.max}`
  );
  return lines.join('\n');
}

export function main() {
  const { flags, positional } = parseCliArgs();
  const projectDir = resolveProjectDir();
  const config = loadConfig(projectDir);
  const targetDir = flags['project-dir']
    ? path.resolve(String(flags['project-dir']))
    : positional[0]
      ? path.resolve(positional[0])
      : projectDir;

  const report = analyzeTokenUsage({
    projectDir: targetDir,
    sessionId: flags.session ? String(flags.session) : '',
    days: flags.days !== undefined ? Number(flags.days) : 0,
    topTierThreshold:
      flags['top-tier-threshold'] !== undefined ? Number(flags['top-tier-threshold']) : 40,
    noCost: Boolean(flags['no-cost']),
    config,
  });

  if (flags.json) {
    const out = flags['no-cost']
      ? {
          ...report,
          total_cost_index: undefined,
          models: report.models.map(({ cost_index: _c, ...rest }) => rest),
        }
      : report;
    process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatTextReport(report, Boolean(flags['no-cost']))}\n`);
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
