import fs from 'node:fs';
import path from 'node:path';
import { parseCliArgs, isMainModule } from '../hooks/lib/io.mjs';
import { resolveProjectDir, loadConfig } from '../hooks/lib/config.mjs';
import { readJsonl } from '../hooks/lib/jsonl.mjs';
import { toPosixPath } from '../hooks/lib/paths.mjs';

function collapseRuns(seq) {
  const runs = [];
  for (const entry of seq) {
    const sha = String(entry.sha256_worktree || '');
    const commit = String(entry.head_commit || '');
    const last = runs[runs.length - 1];
    if (last && last.sha === sha) {
      last.entries.push(entry);
      if (commit) last.commits.add(commit);
    } else {
      runs.push({
        sha,
        entries: [entry],
        commits: new Set(commit ? [commit] : []),
      });
    }
  }
  return runs;
}

/**
 * Merge journal-*.jsonl files and classify H-A REVERT, H-B NEVER-PERSISTED, and FAMILY-A COMMIT-COLLISION.
 */
export function analyzeContentJournal(options = {}) {
  const projectDir = path.resolve(options.projectDir || process.cwd());
  const config = loadConfig(projectDir);
  const journalDir = path.resolve(
    options.journalDir ||
      process.env.HARNESS_JOURNAL_DIR ||
      path.join(projectDir, config.hooks?.contentJournal?.journalDir || 'memory/.content-journal')
  );
  const sinceMs = options.since ? Date.parse(options.since) : 0;
  const pathFilter = options.pathFilter ? toPosixPath(options.pathFilter) : '';

  if (!fs.existsSync(journalDir)) {
    return {
      journal_dir: journalDir,
      files: 0,
      total_entries: 0,
      bad_lines: 0,
      paths_analyzed: 0,
      counts: { ha_revert: 0, hb_never_persisted: 0, family_a_commit_collision: 0 },
      findings: [],
      verdict: 'NO-JOURNAL-DIR',
    };
  }

  const files = fs
    .readdirSync(journalDir)
    .filter((f) => /^journal-.*\.jsonl$/.test(f))
    .sort()
    .map((f) => path.join(journalDir, f));

  const allEntries = [];
  let badLines = 0;

  for (const file of files) {
    const res = readJsonl(file);
    badLines += res.badLines;
    for (let i = 0; i < res.rows.length; i += 1) {
      const row = res.rows[i];
      if (!row || typeof row !== 'object') continue;
      const utcMs = Date.parse(String(row.utc || ''));
      if (sinceMs > 0 && (!Number.isFinite(utcMs) || utcMs < sinceMs)) continue;
      const relPath = toPosixPath(String(row.path || ''));
      if (!relPath) continue;
      if (pathFilter && relPath !== pathFilter) continue;

      allEntries.push({
        ...row,
        path: relPath,
        _ms: Number.isFinite(utcMs) ? utcMs : 0,
        _order: allEntries.length,
      });
    }
  }

  const byPath = new Map();
  for (const e of allEntries) {
    if (!byPath.has(e.path)) byPath.set(e.path, []);
    byPath.get(e.path).push(e);
  }

  const findings = [];
  for (const [relPath, entries] of [...byPath.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    entries.sort((a, b) => a._ms - b._ms || a._order - b._order);

    // Adjacent pair scans: REVERT-TO-HEAD & FAMILY-A COMMIT-COLLISION
    let foundRevertForPath = false;
    for (let i = 1; i < entries.length; i += 1) {
      const prev = entries[i - 1];
      const cur = entries[i];

      if (
        prev.head_commit &&
        cur.head_commit &&
        prev.head_commit === cur.head_commit &&
        prev.matches_head === false &&
        cur.matches_head === true &&
        prev.sha256_worktree !== cur.sha256_worktree
      ) {
        foundRevertForPath = true;
        findings.push({
          classification: 'H-A REVERT',
          subkind: 'REVERT-TO-HEAD',
          path: relPath,
          from_utc: prev.utc,
          to_utc: cur.utc,
          head_commit: cur.head_commit,
        });
      }

      if (
        prev.head_commit &&
        cur.head_commit &&
        prev.head_commit !== cur.head_commit &&
        prev.sha256_worktree !== cur.sha256_worktree
      ) {
        findings.push({
          classification: 'FAMILY-A COMMIT-COLLISION',
          subkind: 'COMMIT-CHANGED-CONTENT',
          path: relPath,
          from_utc: prev.utc,
          to_utc: cur.utc,
          prev_commit: prev.head_commit,
          cur_commit: cur.head_commit,
        });
      }
    }

    // Run-length A -> B -> A revert with zero intervening commits
    if (!foundRevertForPath) {
      const runs = collapseRuns(entries);
      for (let i = 0; i < runs.length; i += 1) {
        for (let j = i + 2; j < runs.length; j += 1) {
          if (runs[i].sha !== runs[j].sha) continue;
          const commitsSpan = new Set();
          for (let k = i; k <= j; k += 1) {
            for (const c of runs[k].commits) commitsSpan.add(c);
          }
          if (commitsSpan.size <= 1) {
            findings.push({
              classification: 'H-A REVERT',
              subkind: 'A-B-A',
              path: relPath,
              from_utc: runs[i].entries[0].utc,
              to_utc: runs[j].entries[0].utc,
              head_commit: [...commitsSpan][0] || null,
            });
            i = j;
            break;
          }
        }
      }
    }

    // H-B NEVER-PERSISTED: writer hook fired while file stayed frozen at HEAD across writes
    const hookWrites = entries.filter((e) => e.trigger === 'hook');
    const allFrozenAtHead =
      entries.length >= 2 &&
      hookWrites.length >= 2 &&
      entries.every(
        (e) => e.matches_head === true && e.sha256_worktree === entries[0].sha256_worktree
      );
    if (allFrozenAtHead) {
      findings.push({
        classification: 'H-B NEVER-PERSISTED',
        subkind: 'FROZEN-AT-HEAD',
        path: relPath,
        from_utc: entries[0].utc,
        to_utc: entries[entries.length - 1].utc,
        hook_writes: hookWrites.length,
        head_commit: entries[0].head_commit || null,
      });
    }
  }

  const counts = {
    ha_revert: findings.filter((f) => f.classification === 'H-A REVERT').length,
    hb_never_persisted: findings.filter((f) => f.classification === 'H-B NEVER-PERSISTED').length,
    family_a_commit_collision: findings.filter(
      (f) => f.classification === 'FAMILY-A COMMIT-COLLISION'
    ).length,
  };

  const verdict =
    counts.ha_revert > 0
      ? 'H-A REVERT'
      : counts.hb_never_persisted > 0
        ? 'H-B NEVER-PERSISTED'
        : counts.family_a_commit_collision > 0
          ? 'FAMILY-A COMMIT-COLLISION'
          : 'NO-ANOMALIES';

  return {
    journal_dir: journalDir,
    files: files.length,
    total_entries: allEntries.length,
    bad_lines: badLines,
    paths_analyzed: byPath.size,
    counts,
    findings,
    verdict,
  };
}

export function main() {
  const { flags } = parseCliArgs();
  const projectDir = flags['project-dir']
    ? path.resolve(String(flags['project-dir']))
    : resolveProjectDir();
  const report = analyzeContentJournal({
    projectDir,
    journalDir: flags['journal-dir'] ? path.resolve(String(flags['journal-dir'])) : undefined,
    since: flags.since ? String(flags.since) : undefined,
    pathFilter: flags.path ? String(flags.path) : undefined,
  });

  if (flags.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }

  process.stdout.write(
    `Content Journal Analysis: ${report.verdict} (${report.total_entries} entries across ${report.paths_analyzed} path(s), ${report.files} file(s))\n`
  );
  for (const f of report.findings) {
    process.stdout.write(
      `  - [${f.classification} / ${f.subkind}] ${f.path} (${f.from_utc} -> ${f.to_utc})\n`
    );
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
