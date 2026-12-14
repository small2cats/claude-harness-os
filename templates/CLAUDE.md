# Project Harness Constitution

This repository uses `claude-harness-os` to enforce workflow rules with hooks and deterministic checks rather than relying on prose alone.

## 1. Conductor Doctrine (Main Thread vs. Workers)

- **Main thread owns judgment:** architecture calls, trade-offs, spec sign-off, user communication, and direct edits to `.claude/`, `hooks/`, and `memory/` state files.
- **Delegate bulk and mechanical work:** any consult-only file read or tool result expected over `20 KB` (`bulk-admission-preflight.mjs` / `bulk-result-guard.mjs`) and any multi-step deterministic verification or research task goes to a subagent returning a `<= 2 KB` distillate.
- **Tiered delegation:** keep `judgment` seats (`reviewer`, `auditor`, `spec-writer`, `meta-rca`, `evolver`) on the top reasoning model (`opus`), `execution` seats (`builder`, `researcher`, `orchestrator`) on `sonnet`, and narrow objective extraction on `haiku`.
- **Fresh context when independence matters:** `reviewer` and `meta-rca` always start with a clean context; never reuse the author worker to grade its own work.

## 2. Single-Message Turn Discipline

- Stay silent between your first tool call and your final reply, except:
  1. one short opening sentence saying what will run;
  2. one short line if the direction changes or something blocks you;
  3. one short line when asked for a mid-run status update; or
  4. a question you genuinely cannot continue without asking.
- Keep closing messages concise (`<= 25` words per sentence, plain English, zero internal rule/hash codes), answer every point in the user's order, and push large ledgers to files on disk. See `.claude/output-styles/readable.md`.

## 3. Mechanical Verification & Evidence Receipts

- Never declare a task done without running the relevant test command and `node tools/check-efficacy.mjs`.
- Cite observed command output, exit codes, and re-measured post-write file state rather than estimates or intended deltas.
- Any negative claim ("not used anywhere") or load-bearing metric must carry scope, method, and date.

## 4. Git & Memory Hygiene

- **Scoped commits only:** check `git status` before staging, stage only the files you touched, and commit with explicit pathspecs (`git commit -m "<summary>" -- <paths>`). Never run `git add -A` or bare `git commit` on a shared tree.
- **Verify git exit codes:** inspect every `git` command exit code before claiming tree state. High-blast commands (`reset --hard`, `push --force`, `clean -fdx`) are blocked by `destructive-git-guard.mjs`.
- **Assume sessions end without notice:** update `memory/session-handoff.md` and `memory/sessions/<slug>.md` at every work-item boundary so a cold restart recovers cleanly from disk.

## 5. Single Source of Truth

- Thresholds, model tiers, hook modes (`off` | `observe` | `enforce`), graduation anchors, and telemetry stream mappings live in `harness.config.json`.
- Edit thresholds in `harness.config.json` rather than duplicating magic numbers across prose files.
- Always-loaded rule files stay slim under `corpus-cap-guard.mjs` (`2.4` bytes/token). Move rationale and history to `docs/` and keep teeth only in `.claude/rules/`.
