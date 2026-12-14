# /campaign — Freeze Meta-Work During Delivery Sprints

Manage delivery campaign mode (`.claude/campaign-state.json`) and triage queued harness improvements afterward.

## Steps

1. **Activate sprint freeze:** Write `.claude/campaign-state.json` with `{"active": true, "campaignId": "<slug>", "improveQueuePath": "memory/improve-queue.md"}`. `hooks/campaign-mode-guard.mjs` will freeze non-critical `.claude/`, `hooks/`, and `tools/` edits.
2. **During sprint:** Log any harness pain points into `memory/improve-queue.md` and keep shipping product fixes.
3. **Deactivate & review:** Flip `"active": false` once the sprint closes, run `node tools/check-graduation.mjs` and `node tools/token-report.mjs`, and promote only outcome-grounded improvements (`R1`/`R2`/`R4`).
