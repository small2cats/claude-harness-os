---
name: eod
description: End-of-day / session closeout checklist running efficacy checks, content journal audit, checkpoint refresh, and scoped commits.
---

# End-of-Day / Session Closeout (`EOD`)

Close every working session cleanly so the next session — human or automated — resumes with zero lost context.

## Closeout Sequence

1. **Run Self-Audit Battery:**
   - `node tools/check-efficacy.mjs` (0 orphan hooks, 0 missing scripts, 0 nested `_comment` keys, all streams consumed)
   - `node tools/read-content-journal.mjs` (0 unresolved `H-A` reverts or `FAMILY-A` collisions)
   - `node tools/check-graduation.mjs` (inspect any `READY-FOR-REVIEW` hooks)
   - Project test suite (`npm test` / `node --test ...`)
2. **Age & Drain Deferrals:** Close resolved items in `memory/session-handoff.md`; assign explicit owners and review dates to any remaining deferrals. Never mark a red gate `complete` by copy-pasting yesterday's deferral line.
3. **Checkpoint State:** Refresh `memory/sessions/<slug>.md` and `memory/session-handoff.md` with verified artifact paths and next executable steps.
4. **Scoped Commit:** Verify `git status` and commit clean changes with pathspecs (`git commit -m "..." -- <paths>`). Verify exit code `0`.
