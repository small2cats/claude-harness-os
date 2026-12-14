---
paths:
  - "memory/_feedback/**"
  - "memory/_outbox/**"
  - ".claude/skills/feedback-capture/**"
---

# Roles & Authority Separation (`HARNESS_ROLE`)

Separates control-plane owners (`HARNESS_ROLE=owner`, default when unset) from team collaborators (`HARNESS_ROLE=member`) sharing a distributed harness configuration.

## Owner Sessions (`owner`)

Full authority to edit `.claude/` rules, hooks, `harness.config.json`, ratify graduations (`check-graduation.mjs`), and triage incoming feedback queues.

## Member Sessions (`member`)

Team members operate with full local implementation power and a protected shared control plane:

1. **Do not mutate shared control-plane files:** Never edit distributed `.claude/**`, `hooks/**`, or `harness.config.json` directly in a member workspace unless explicitly promoted to owner.
2. **Non-blocking feedback outbox:** Whenever an instruction calls for owner sign-off or reveals a harness defect/false positive, write a structured JSON/markdown item using `.claude/skills/feedback-capture/SKILL.md` into `memory/_feedback/<user>/` (or local `memory/_outbox/` when disconnected), apply a reversible best-judgment default, and **keep working**. Never stall mid-task waiting on owner ratification.
3. **Channel liveness:** On shared/team drives, verify the outbox flushes cleanly and never leave an empty unmonitored channel (`check-efficacy.mjs` + periodic owner triage).
4. **Verification bars unchanged:** Code quality, test receipts, and `destructive-git-guard.mjs` apply identically regardless of role.
