---
name: post-task-evolution
description: Evaluate graduation logs, token economics, and content journals after tasks to propose evidence-backed harness refinements.
---

# Post-Task Evolution

Turn concrete friction or slips into durable control-plane upgrades — strictly grounded in external outcomes.

## Cadence Check

1. **Skip During Delivery Sprints:** If `.claude/campaign-state.json` has `"active": true`, log ideas in `memory/improve-queue.md` and return to product work immediately.
2. **Inspect Telemetry First:**
   - `node tools/check-graduation.mjs` — identify `observe`-mode hooks meeting `minHits` (`>= 10`) post-`predicate_changed_at` with `0` false positives (`READY-FOR-REVIEW`).
   - `node tools/token-report.mjs` — check `P50`/`P90` subagent cold-start setup tokens and top-tier model share (`>40%` flag).
   - `node tools/read-content-journal.mjs` — scan for `H-A`, `H-B`, or `FAMILY-A` anomalies.
3. **Ground Every Proposal (`R1`/`R2`/`R4`):** Require a real delivery slip or token metric, verify an independent check scores it (`R1`), and confirm break-even savings exceed maintenance cost (`R4`).
4. **Prove Both Directions:** Every new guard needs a positive trigger test, a negative-control test, and (for critical invariants) a 3-arm mutation test (`tools/mutation-proof/run.mjs`).
