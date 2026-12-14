# /overnight — Serial-First Unattended Marathon

Run bounded multi-step unattended execution safely without runaway spins, silent failures, or merge collisions.

## Steps

1. Set `HARNESS_OVERNIGHT_ACTIVE=1` (suppresses parallel fan-out pressure from `saturation-guard.mjs` so chain width stays strictly `1`).
2. Follow `.claude/skills/overnight-run/SKILL.md`: execute one bounded deliverable slice at a time, verify exit codes explicitly, and commit after every verified milestone (`runaway-watchdog.mjs` resets turn/hour timers on each `git` `HEAD` advance).
3. Respect `context-pressure-guard.mjs` checkpoints when chained (`_closeouts/<slice>-handoff-due.json`), writing cold-start executable handoffs before exiting cleanly.
4. Leave the working tree clean or explicitly committed on a feature branch; never force-push.
