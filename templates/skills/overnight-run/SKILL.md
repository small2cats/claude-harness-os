---
name: overnight-run
description: Execute unattended serial engineering runs with explicit exit checks, git HEAD progress resets, and clean closeouts.
---

# Overnight Unattended Run

Run multi-step work safely overnight without human supervision.

## Execution Contract

1. **Serial Execution (`HARNESS_OVERNIGHT_ACTIVE=1`):** Keep parallel chain width at `1` so independent branches never collide in the working tree.
2. **Scoped Progress Commits:** Commit after every verified unit using `git commit -m "<msg>" -- <paths>`. Each `HEAD` advance resets `hooks/runaway-watchdog.mjs` turn and hour counters.
3. **Hard Loop & Time Caps:** Respect `runawayWatchdog` thresholds in `harness.config.json` (default `120` turns / `6` hours without a commit). If tripped, stop and emit a clean blocker report rather than spinning silently.
4. **No Swallowed Failures:** Check exit codes explicitly on every test, script, and git command. Never mask a failed check behind a green wrapper exit code `0`.
5. **Crash-Safe Recovery:** Run `hooks/checkpoint-guard.mjs` hygiene — refresh `memory/session-handoff.md` after every milestone and preserve pre-compact snapshots in `memory/.snapshots/`.
6. **Outbox Safety:** Never force-push (`destructive-git-guard.mjs`). Leave unverified experiments on a local topic branch.
