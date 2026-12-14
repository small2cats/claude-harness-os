# Memory Hygiene — Continuous Checkpoints & Slim Budgets

Assume every session can end without a wrap-up turn. State only survives if it is on disk.

## Continuous Checkpoint Discipline

At every logical work-item boundary (completed fix, decision made, direction pivot, or before a long wait):

1. Capture durable decisions, slips, or learnings immediately rather than deferring to end-of-turn.
2. Update your scoped working note (`memory/sessions/<slug>.md`, supersede in place — never append infinite history chains) and update `memory/session-handoff.md` with pointer paths and next verification commands.
3. `hooks/checkpoint-guard.mjs` warns at `SessionStart` if `memory/session-handoff.md` lags git history (`>4h`) and nudges at `Stop` when changes stay uncheckpointed (`>60 min`).
4. `hooks/snapshot-memory.mjs` creates pre-compaction snapshots under `memory/.snapshots/` and restores a compact resume summary after `/compact`.

## Token-Denominated Corpus Ceilings

- Dense markdown tokenizes at roughly **`2.4` bytes/token** (`bytes / 4` undercounts by `35-40%`).
- `hooks/corpus-cap-guard.mjs` blocks edits that push always-loaded instructions (`CLAUDE.md` + unscoped `.claude/rules/*.md`), on-demand `paths:` rules, or agent/skill descriptions above `harness.config.json` ceilings. Shrinking edits are always allowed.
- **Residency Test:** Before adding text to an always-loaded file, ask: *"Does this change behavior on a turn where no specific activity has started yet?"* If no, move it behind `paths:` frontmatter, into a skill, or into `docs/`.
- **Demote rationale before splitting:** Keep executable rules slim in `.claude/rules/` and move history or rationale to `docs/` — splitting one resident file into two resident files adds fixed framing overhead without freeing always-loaded bytes.
