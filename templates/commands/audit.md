# /audit — Control-Plane & Completeness Audit

Verify harness wiring, telemetry stream consumers, graduation readiness, and cross-artifact consistency.

## Steps

1. Run `node tools/check-efficacy.mjs` (verify 0 orphan hooks, 0 missing scripts, 0 nested `_comment` keys, all streams consumed).
2. Run `node tools/check-graduation.mjs` and `node tools/read-content-journal.mjs`.
3. Run the project test suite and confirm `corpus-cap-guard` limits are healthy (`CLAUDE.md` + `.claude/rules/`).
4. If reviewing feature deliverables, run `auditor` (`opus`) to verify every `AC-*` links to passing evidence and no unclosed `OPEN:` markers linger silently.
5. Report exact counts and file paths.
