---
paths:
  - ".claude/campaign-state.json"
  - "memory/improve-queue.md"
  - ".claude/commands/campaign.md"
---

# Campaign Mode — Freeze Meta-Work During Delivery Sprints

During an active delivery campaign (`.claude/campaign-state.json` has `"active": true`), self-modification of harness files (`.claude/`, `hooks/`, `tools/`) is mechanically frozen by `hooks/campaign-mode-guard.mjs` so product delivery is never taxed per task by harness tuning.

## Active Sprint Rules

1. **Delivery stays unblocked:** Source code, tests, and product docs under non-harness paths edit normally.
2. **Queue harness improvements:** When a workflow gap surfaces mid-sprint, record the concrete symptom, trigger, and proposed guard in `memory/improve-queue.md` and keep shipping.
3. **Explicit override only:** Only a human-authorized emergency gate fix may set `HARNESS_CAMPAIGN_OVERRIDE=1` (`campaign-mode-guard.mjs`). Never self-enable campaign mode when modifying harness code outside a sprint.

## External-Outcome Grounding (Applies Always)

Every post-campaign or autonomous harness improvement loop must satisfy three rules:

- **R1 Separate driver from scorer:** The metric or agent proposing a harness tweak cannot be the sole oracle grading whether it worked.
- **R2 Outcome-triggered:** Tune rules only in response to real delivery slips, false positives, or measured token waste — never on a blind timer.
- **R4 Clear break-even:** Estimate runtime overhead (`tools/token-report.mjs`) before adding new always-loaded prose or hooks.
