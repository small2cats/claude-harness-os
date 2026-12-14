---
name: feedback-capture
description: Write non-blocking structured feedback, defect reports, and owner decision requests in team member workspaces.
---

# Team Feedback Capture

Used when `HARNESS_ROLE=member` encounters a harness bug, missing rule, false-positive guard, or genuine owner decision.

## Non-Blocking Outbox Contract

1. **Never Stall Mid-Task:** Write the structured record, apply a safe reversible default in your local workspace, and continue executing the user's task.
2. **Record Schema (`memory/_feedback/<user>/<YYYY-MM-DD>-<slug>.json`):**
   ```json
   {
     "id": "fb-2026-12-14-example",
     "author": "team-member",
     "category": "ecosystem-defect | capability-gap | po-decision-needed | knowledge-candidate",
     "created_at": "2026-12-14T10:00:00Z",
     "summary": "Short actionable summary",
     "evidence": "Command output, hook name, or file:line",
     "reversible_default_taken": "What the session did to stay unblocked"
   }
   ```
3. **Verify Before Queuing:** Run local research first (`evidence-receipts.md`) so resolvable implementation questions never clutter the owner lane.
4. **Confirm Flush Liveness:** If offline/local staging (`memory/_outbox/`), verify records sync cleanly to the shared feedback directory on reconnect so the channel never goes silently dead.
