import fs from 'node:fs';
import path from 'node:path';
import { parseCliArgs, isMainModule } from '../hooks/lib/io.mjs';
import { loadConfig, resolveProjectDir } from '../hooks/lib/config.mjs';
import { resolveStateDir, readJsonl } from '../hooks/lib/jsonl.mjs';

const CANDIDATE_VERDICTS = new Set([
  'would-nudge',
  'would-block',
  'would-deny',
  'would-clamp',
  'flag-runaway',
  'deny',
  'block',
]);

function isCandidateRow(row) {
  if (!row || typeof row !== 'object') return false;
  if (row.in_scope === false) return false;
  if (CANDIDATE_VERDICTS.has(String(row.verdict || '').toLowerCase())) return true;
  if (CANDIDATE_VERDICTS.has(String(row.would || '').toLowerCase())) return true;
  return false;
}

/**
 * Evaluate observe logs against predicate_changed_at windows in harness.config.json.
 */
export function evaluateGraduation(options = {}) {
  const projectDir = path.resolve(options.projectDir || process.cwd());
  const config = options.config || loadConfig(projectDir);
  const stateDir = path.resolve(options.stateDir || resolveStateDir());
  const gradCfg = config.graduation || {};
  const minHits = Number(options.minHits ?? gradCfg.minHits ?? 10);
  const hooksTable = gradCfg.hooks || {};

  const results = [];
  for (const [hookName, spec] of Object.entries(hooksTable)) {
    const logRel = String(spec?.log || `${hookName}.jsonl`);
    const logPath = path.isAbsolute(logRel) ? logRel : path.join(stateDir, logRel);
    const predicateChangedAt = String(spec?.predicate_changed_at || '1970-01-01T00:00:00.000Z');
    const cutoffMs = Date.parse(predicateChangedAt);

    const { rows, badLines } = readJsonl(logPath);
    let totalCandidates = 0;
    let excludedPrePredicate = 0;
    let undated = 0;
    let inScopeHits = 0;
    let falsePositives = 0;
    const sessions = new Set();

    for (const row of rows) {
      if (!isCandidateRow(row)) continue;
      totalCandidates += 1;

      const tsMs = Date.parse(String(row.ts || row.utc || ''));
      if (!Number.isFinite(tsMs)) {
        undated += 1;
        continue;
      }
      if (Number.isFinite(cutoffMs) && tsMs < cutoffMs) {
        excludedPrePredicate += 1;
        continue;
      }

      if (row.false_positive === true) {
        falsePositives += 1;
      } else {
        inScopeHits += 1;
      }
      if (row.session_id) sessions.add(String(row.session_id));
    }

    const status =
      inScopeHits >= minHits && falsePositives === 0
        ? 'READY-FOR-REVIEW'
        : 'ACCUMULATING';

    results.push({
      hook: hookName,
      log: logPath,
      predicate_changed_at: predicateChangedAt,
      total_candidates: totalCandidates,
      excluded_pre_predicate: excludedPrePredicate,
      undated,
      bad_lines: badLines,
      in_scope_hits: inScopeHits,
      false_positives: falsePositives,
      distinct_sessions: sessions.size,
      min_hits: minHits,
      status,
    });
  }

  return {
    state_dir: stateDir,
    min_hits: minHits,
    hooks: results,
    ready_count: results.filter((r) => r.status === 'READY-FOR-REVIEW').length,
  };
}

export function main() {
  const { flags } = parseCliArgs();
  const projectDir = flags['project-dir']
    ? path.resolve(String(flags['project-dir']))
    : resolveProjectDir();
  let config = loadConfig(projectDir);
  if (flags.config) {
    const custom = JSON.parse(
      fs.readFileSync(path.resolve(String(flags.config)), 'utf8')
    );
    config = { ...config, ...custom };
  }

  const report = evaluateGraduation({
    projectDir,
    config,
    stateDir: flags['state-dir'] ? path.resolve(String(flags['state-dir'])) : undefined,
    minHits: flags['min-hits'] !== undefined ? Number(flags['min-hits']) : undefined,
  });

  if (flags.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }

  process.stdout.write(
    `Observe Graduation Check (state=${report.state_dir}, minHits=${report.min_hits}):\n`
  );
  for (const h of report.hooks) {
    process.stdout.write(
      `  - ${h.hook}: ${h.status} | inScope=${h.in_scope_hits}/${h.min_hits} | fp=${h.false_positives} | excludedPreChange=${h.excluded_pre_predicate} | since=${h.predicate_changed_at}\n`
    );
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
