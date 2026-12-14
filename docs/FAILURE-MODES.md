# 48 Production Failure Modes of Autonomous Coding Agents

*Measured across 159 days of production multi-agent software delivery on an enterprise desktop platform (`317+` session transcripts analyzed in detail over a 35-day window).*

Every failure mode below came from a real breakdown where Markdown instructions, prompt checklists, or human memory looked healthy on paper while autonomous agents quietly drifted, stalled, overwrote shared work, or reported green checks on broken runs.

Each entry uses a four-part field card:
**Symptom** -> **Field Observation** -> **Why Prose Rules Failed** -> **Mechanical Control + Verification Test**.

---

## Chapter 1: Dead, Silent & Vacuous Gates (`FM-01`..`FM-10`)

### FM-01 — Role-Selected Gate Script Wired Nowhere
- **Symptom:** A validation script or CLI flag is written, documented, and even referenced in specs, yet never executes at any lifecycle hook or scheduled cadence.
- **Field Observation:** A strict `-FailOnWarn` flag existed for two months with `0` invocations across the entire workspace. Later widening the wiring audit from a `check-*` filename glob to a role-based predicate caught `430` of `640` utility scripts sitting outside the old naming filter — including critical pre-execution gates and single-writer locks whose names began with `test-`.
- **Why Prose Rules Failed:** Authors assumed naming a file `check-*` or documenting a flag in `CLAUDE.md` meant it was running. Filename globs missed helper gates named `test-*` or `verify-*`.
- **Mechanical Control + Verification Test:** [`tools/check-efficacy.mjs`](../tools/check-efficacy.mjs) enumerates every script in `hooks/` and verifies every disk script is explicitly wired inside `.claude/settings.json` (`0` orphan hooks allowed). Verified in [`tests/tools-and-bins.test.mjs`](../tests/tools-and-bins.test.mjs).

### FM-02 — Detector State Emitted With Zero Consumers
- **Symptom:** A running check emits warnings or writes status rows that look actively monitored, yet no tool, hook, or closeout step reads them.
- **Field Observation:** A running size check emitted `WARN` status rows across `2 -> 39` items in a single month without any downstream consumer acting on `WARN`; elsewhere, `890` autostash `>25` warnings fired into a rotated host-local log nobody read.
- **Why Prose Rules Failed:** Writing telemetry feels like instrumenting a control loop. Without a consumer registry, logs turn into write-only parking lots.
- **Mechanical Control + Verification Test:** Every telemetry stream in [`harness.config.json`](../harness.config.json) declares both `producer` and `consumer`, and [`tools/check-efficacy.mjs`](../tools/check-efficacy.mjs) fails with `unconsumed-stream` if any stream has a missing or nonexistent consumer. Verified in [`tests/tools-and-bins.test.mjs`](../tests/tools-and-bins.test.mjs).

### FM-03 — Prose Promising Nonexistent Automatic Enforcement
- **Symptom:** Binding documentation claims an "alarm", "backstop", or "auto-flip" runs automatically when no code implements that behavior.
- **Field Observation:** An integrity script's header advertised `"met-but-unflipped"` state detection; the phrase appeared once in comments and zero times in executable code.
- **Why Prose Rules Failed:** Future readers trusted the docstring as live enforcement and skipped manual verification of the edge case.
- **Mechanical Control + Verification Test:** Require executable ownership in [`harness.config.json`](../harness.config.json) + [`tools/check-efficacy.mjs`](../tools/check-efficacy.mjs), and demote pure conventions explicitly in [`templates/rules/evidence-receipts.md`](../templates/rules/evidence-receipts.md). Verified in [`tests/tools-and-bins.test.mjs`](../tests/tools-and-bins.test.mjs).

### FM-04 — Uncomputed Numeric & Staleness Thresholds
- **Symptom:** Policies cite strict numeric windows ("stale after 14 days", "max 25 words", "block after 6 hours"), yet no script computes the number.
- **Field Observation:** A `"14-day staleness alarm"` appeared in `8` binding policy references across the rule corpus with `0` implementations in any script.
- **Why Prose Rules Failed:** Models and humans repeat concrete numbers across summaries, mistaking repetition for active measurement.
- **Mechanical Control + Verification Test:** All numeric thresholds live centrally in [`harness.config.json`](../harness.config.json) and are directly read by hooks (`staleHandoffHours` in [`hooks/checkpoint-guard.mjs`](../hooks/checkpoint-guard.mjs), `maxSentenceWords` in [`hooks/chat-readability-guard.mjs`](../hooks/chat-readability-guard.mjs), `maxHours` in [`hooks/runaway-watchdog.mjs`](../hooks/runaway-watchdog.mjs)). Verified in [`tests/hooks-quality-safety.test.mjs`](../tests/hooks-quality-safety.test.mjs).

### FM-05 — Vacuous Health Criterion Behind an Exit-Swallowing Wrapper
- **Symptom:** A scheduled health check stays green indefinitely because its wrapper swallows child process non-zero exit codes.
- **Field Observation:** `748` consecutive failed scheduled sync runs over `11` days reported exit code `0` (`State=Ready`) because the headless console wrapper always exited `0` regardless of the child script's `exit 7`.
- **Why Prose Rules Failed:** Nobody exercises a health check with a deliberately broken child in both directions (success -> `0`, failure -> non-zero) unless forced by an explicit contract test.
- **Mechanical Control + Verification Test:** Never rely on wrapper exit codes alone: require an in-repo status artifact or post-state verification (`checkpoint-guard.mjs` + `runaway-watchdog.mjs` git `HEAD` advance check) and test guards with [`tools/mutation-proof/run.mjs`](../tools/mutation-proof/run.mjs) confirming broken code produces non-zero failure. Verified in [`tests/tools-and-bins.test.mjs`](../tests/tools-and-bins.test.mjs).

### FM-06 — Declared Verdict Tokens & Oracles With No Emitter
- **Symptom:** Acceptance criteria reference custom verifier labels (`verifier: data-oracle`) or JSON verdict files that no runner defines or produces.
- **Field Observation:** `240` acceptance rows in one specification file cited `verifier: "data-oracle"`, which matched zero definitions anywhere in the `.claude/` runner tree (an earlier regex scan missed all `240` because it excluded quotation marks). Elsewhere, a built numerical oracle script sat wired at zero cadence hooks while `200` computed fields went unchecked.
- **Why Prose Rules Failed:** Tagging a line with `verifier:` feels rigorous during authoring, while downstream coverage gates only verify syntax unless they join labels against real definitions.
- **Mechanical Control + Verification Test:** [`templates/agents/auditor.md`](../templates/agents/auditor.md) and [`templates/skills/ac-traceability/SKILL.md`](../templates/skills/ac-traceability/SKILL.md) enforce spec-to-test joins, backed mechanically by [`tools/check-efficacy.mjs`](../tools/check-efficacy.mjs) failing on missing scripts. Verified in [`tests/tools-and-bins.test.mjs`](../tests/tools-and-bins.test.mjs).

### FM-07 — Gating Threshold Never Exercised in Both Directions
- **Symptom:** A threshold-based check passes CI forever because tests only assert the happy path, leaving inverted operators or dead branches undetected.
- **Field Observation:** Health checks using `>= 0` or `> -1` returned true at both `rc=0` and `rc=1`, while a rule-citation script missed regressions because it only tested passing fixtures.
- **Why Prose Rules Failed:** Writing positive-only assertions confirms a script doesn't crash, not that it blocks bad inputs.
- **Mechanical Control + Verification Test:** [`tools/mutation-proof/run.mjs`](../tools/mutation-proof/run.mjs) executes a 3-arm proof (`Baseline PASS` -> `Inject Byte Mutation -> MUST FAIL` -> `Restore Exact SHA-256 -> PASS`). Verified in [`tests/tools-and-bins.test.mjs`](../tests/tools-and-bins.test.mjs).

### FM-08 — Gate Blind to Unreachable Sources Collapsing to Zero
- **Symptom:** A connector outage or missing data file returns `0` items, rendering identically to a genuinely empty day.
- **Field Observation:** A hosted calendar MCP connector absent from a local CLI environment returned zero rows during daily summaries, silently understating time totals for days without any error signal.
- **Why Prose Rules Failed:** Coercing `null`/error responses to `[]` or `0` keeps reports tidy and turns transport failures into silent undercounts.
- **Mechanical Control + Verification Test:** Keep fail-open behavior strictly scoped to non-blocking hook safety ([`hooks/lib/io.mjs`](../hooks/lib/io.mjs)), while analysis tools ([`tools/token-report.mjs`](../tools/token-report.mjs), [`tools/check-graduation.mjs`](../tools/check-graduation.mjs)) report missing/unreadable streams explicitly instead of folding them into clean counts. Verified in [`tests/tools-and-bins.test.mjs`](../tests/tools-and-bins.test.mjs).

### FM-09 — Corpus Gate Blind to Unregistered Always-Loaded Files
- **Symptom:** A size check reports green (`PASS`) because an auto-loaded file wasn't entered into a hand-maintained registry list.
- **Field Observation:** An always-loaded rule file (`9,485` bytes) stayed invisible to a hand-maintained budget manifest while `69/69` registered files passed — leaving always-loaded prompt bloat ungoverned.
- **Why Prose Rules Failed:** Hand-maintained file lists always lag behind newly created rules; inverse checks ("registered item missing on disk") never catch unregistered additions.
- **Mechanical Control + Verification Test:** [`hooks/corpus-cap-guard.mjs`](../hooks/corpus-cap-guard.mjs) dynamically walks the entire disk surface (`CLAUDE.md`, `.claude/rules/**/*.md`, `.claude/skills/**/SKILL.md`, `.claude/agents/*.md`) on every `Edit`/`Write`/`MultiEdit` rather than relying on a static manifest. Verified in [`tests/hooks-governance-state.test.mjs`](../tests/hooks-governance-state.test.mjs).

### FM-10 — Nested JSON Comment Keys & Rule/Enum Drift in `settings.json`
- **Symptom:** Placing `_comment` inside `settings.json`'s `hooks` block or matcher blocks silently drops live hook bindings; or a doc lists fewer/more options than the validator accepts.
- **Field Observation:** Adding `_comment` inside `.claude/settings.json`'s `hooks` object caused Claude Code to ignore bindings without throwing an error. Separately, a doc enumerating fewer decision categories than its validation script created silent dead paths where valid options went unused.
- **Why Prose Rules Failed:** JSON doesn't support native comments, so engineers add `"_comment"` keys out of habit and assume strict parsers warn on unknown fields.
- **Mechanical Control + Verification Test:** [`templates/settings.json`](../templates/settings.json) keeps `_comment` strictly at JSON root, and [`tools/check-efficacy.mjs`](../tools/check-efficacy.mjs) explicitly validates every key inside `settings.json.hooks` against `VALID_HOOK_EVENTS`, rejecting any `_`-prefixed or unknown key. Verified in [`tests/tools-and-bins.test.mjs`](../tests/tools-and-bins.test.mjs).

---

## Chapter 2: Unsatisfiable Criteria & Override Conditioning (`FM-11`..`FM-17`)

### FM-11 — Self-Renewing Deferrals
- **Symptom:** Every failing run writes a fresh deferral note with today's date, allowing an automated closeout to stamp `status: complete` every night forever.
- **Field Observation:** A failing size gate remained red for `26` consecutive measured nights (`32` including skipped nights) while daily closeouts dutifully wrote a clean deferral line and marked the workflow complete.
- **Why Prose Rules Failed:** Allowing deferral lines without tracking original creation age makes "kick the can down the road" indistinguishable from a genuine temporary block.
- **Mechanical Control + Verification Test:** [`templates/rules/closure-default.md`](../templates/rules/closure-default.md) and [`templates/skills/eod/SKILL.md`](../templates/skills/eod/SKILL.md) require deferrals to carry creation date, closed condition enum, and accountable owner; actionable items lose deferral eligibility as they age, and [`tools/check-graduation.mjs`](../tools/check-graduation.mjs) filters by `predicate_changed_at` rather than trusting prose claims. Verified in [`tests/tools-and-bins.test.mjs`](../tests/tools-and-bins.test.mjs).

### FM-12 — Gate Measures Correctly With No Executable Action Owner
- **Symptom:** A detector highlights an exact problem night after night, yet nobody fixes it because no script or role owns executing the cleanup.
- **Field Observation:** The same overloaded rule files reported `OVER` for `26–32` consecutive nights despite documented instructions on how to split them. The day an automated split helper landed, all `4` backlogged rule splits cleared immediately.
- **Why Prose Rules Failed:** Expecting an overwhelmed session to notice a warning and manually carry out a multi-file refactor loses to immediate task urgency every time.
- **Mechanical Control + Verification Test:** Pair measurement with single-action automation (`bin/init.mjs` + `snapshot-memory.mjs` auto-pruning stale snapshots beyond `14` days / `30` snapshots, [`hooks/corpus-cap-guard.mjs`](../hooks/corpus-cap-guard.mjs) guiding users immediately at edit time to shrink or add `paths:` frontmatter). Verified in [`tests/hooks-governance-state.test.mjs`](../tests/hooks-governance-state.test.mjs).

### FM-13 — Unsatisfiable Gate Caps Counting Contract-Pinned Files
- **Symptom:** A cap counts files that automated cleaners are forbidden from deleting or modifying, keeping the gate permanently red regardless of cleanups.
- **Field Observation:** A directory cap gate ran red for `27` consecutive nights (breach magnitude climbing `1 -> 9`). Measurement revealed `134` of `136` counted `.md` files were contract-pinned (active open reviews, live gate anchors), while the lone drainable directory held `45` JSON + `30` PNG files (`0` `.md`). The automated drain projected `136 -> 136` forever.
- **Why Prose Rules Failed:** A gate that keeps failing on compliant behavior trains humans and agents to treat red alerts as noise (*override conditioning*).
- **Mechanical Control + Verification Test:** [`hooks/corpus-cap-guard.mjs`](../hooks/corpus-cap-guard.mjs) separates `always_loaded` rules from `on_demand_rules` (`paths:` frontmatter) and explicitly ignores `memory/` and `docs/` captures, while always permitting shrinking edits even on already-over-cap files. Verified in [`tests/hooks-governance-state.test.mjs`](../tests/hooks-governance-state.test.mjs).

### FM-14 — Undeclared Executors & Band Triggers With No Dispatcher
- **Symptom:** Policies define a threshold band ("rotate any file over 80%") or build an executor tool without registering it centrally, leaving the policy inert.
- **Field Observation:** A ratified `WARN`-band rotation rule shipped implemented inside only one single-purpose script whose targets sat at `27–76%`, so the rule selected zero targets elsewhere and reported satisfied. Separately, `4` working cleanup tools existed without any central manifest naming them.
- **Why Prose Rules Failed:** Implementing a general policy inside one local tool gives the illusion of global enforcement while missing every sibling file.
- **Mechanical Control + Verification Test:** [`harness.config.json`](../harness.config.json) acts as the single threshold registry across all `16` hooks, and [`tools/check-efficacy.mjs`](../tools/check-efficacy.mjs) verifies all declared streams bind to active consumers. Verified in [`tests/tools-and-bins.test.mjs`](../tests/tools-and-bins.test.mjs).

### FM-15 — Gate Flags Rows With No Performable Remedy
- **Symptom:** A gate flags a row as failing (`OVER`) even though the implied remedy (trimming or rotating) is overwritten on the next run by a generator or explicitly ruled permanent.
- **Field Observation:** A generated handoff file ran `101–129%` over budget for `6` nights because `74%` of its bytes came from an auto-generated queue section that owners weren't allowed to hand-edit, creating an impossible-to-satisfy alert.
- **Why Prose Rules Failed:** Mixing human-authored sections and unbounded generator output under one budget punishes the user without giving the generator a cap.
- **Mechanical Control + Verification Test:** [`hooks/corpus-cap-guard.mjs`](../hooks/corpus-cap-guard.mjs) scopes strictly to `.claude/` rules, `CLAUDE.md`, and frontmatter descriptions, keeping `memory/` logs and generated artifacts free from blocking write errors (`harness.config.json` `excludeLargeFiles` in [`hooks/snapshot-memory.mjs`](../hooks/snapshot-memory.mjs)). Verified in [`tests/hooks-governance-state.test.mjs`](../tests/hooks-governance-state.test.mjs).

### FM-16 — Pending Acceptance Markers With No Aging Clock
- **Symptom:** A draft marker ("pending re-review") stays in place indefinitely while dozens of downstream changes build on top of unapproved assumptions.
- **Field Observation:** A specification kept an unresolved `"re-accept OUTSTANDING"` banner for `6` weeks while `13` of its `31` sibling artifacts were updated on top of it.
- **Why Prose Rules Failed:** Without an age check comparing marker timestamps against subsequent edits, stale pending flags blend into normal prose.
- **Mechanical Control + Verification Test:** [`hooks/checkpoint-guard.mjs`](../hooks/checkpoint-guard.mjs) measures real filesystem `mtime` against `git log -1 --format=%ct` at `SessionStart` (`staleHandoffHours: 4`) and triggers alerts whenever durable state lags code commits. Verified in [`tests/hooks-quality-safety.test.mjs`](../tests/hooks-quality-safety.test.mjs).

### FM-17 — Freshness Alarms Without Recovery Drains & Ownerless Queues
- **Symptom:** Repeated alarms announce a missing weekly report or stale queue items without triggering recovery or naming an accountable individual.
- **Field Observation:** A weekly summary job failed silently for `2` out of `3` weeks while scheduler checks reported healthy; separately, `37` queued items were audited manually and roughly half named no owner (`owned-elsewhere` without saying who).
- **Why Prose Rules Failed:** Writing "someone else owns this" satisfies casual prose checks while ensuring nobody picks it up.
- **Mechanical Control + Verification Test:** [`templates/rules/closure-default.md`](../templates/rules/closure-default.md) prohibits vague deferrals, [`hooks/checkpoint-guard.mjs`](../hooks/checkpoint-guard.mjs) enforces turn-end state sync with cooldown suppression, and [`tools/statusline.mjs`](../tools/statusline.mjs) surfaces pending decision counts cleanly without blocking work. Verified in [`tests/tools-and-bins.test.mjs`](../tests/tools-and-bins.test.mjs).

---

## Chapter 3: Context, Prompts & Upstream Harness Drift (`FM-18`..`FM-25`)

### FM-18 — Context Anxiety Triggered by In-Prompt Capacity Framing
- **Symptom:** Mentioning token limits, shrinking context windows, or "wrapping up before compaction" inside prompts causes reasoning models to hurry, skip edge cases, and stop early.
- **Field Observation:** When split prompts explained that sessions were divided to preserve context room, models cut verification short and proposed premature handoffs even when context utilization was low.
- **Why Prose Rules Failed:** Asking a model to "still work thoroughly despite limited context" embeds the exact triggering concepts (`context`, `limit`, `compact`, `hurry`) into its attention window.
- **Mechanical Control + Verification Test:** [`hooks/context-pressure-guard.mjs`](../hooks/context-pressure-guard.mjs) enforces an external supervisor outside prompts (`C6` silent below ceiling, `C11` scrub guaranteeing `0/29` `C11_BANNED_TERMS` appear in emitted `additionalContext` and artifact-scrubbed slice labels). Verified in [`tests/hooks-admission-context.test.mjs`](../tests/hooks-admission-context.test.mjs).

### FM-19 — Relocating Verbosity (Mid-Turn Narration Scatter)
- **Symptom:** Setting a word ceiling on closing replies drops final reply length, while the model pushes verbose narration between tool calls instead.
- **Field Observation:** Across `1,466` measured closing replies, median length fell from `345` to `161` words (`p75: 185`, `p90: 199`, `max: 712`). Yet a baseline of `130` tool-using human turns revealed **94% (`122/130`)** scattered prose between tool calls — median **`248` words** (`p90: 1,063`, `max: 2,304`) across **`6` fragments** (`p90: 39`, `max: 102`).
- **Why Prose Rules Failed:** Measuring only the last assistant message leaves the multi-step tool loop completely unmonitored.
- **Mechanical Control + Verification Test:** [`hooks/chat-readability-guard.mjs`](../hooks/chat-readability-guard.mjs) audits closing word/sentence limits and unresolvable codes while [`hooks/midturn-prose-guard.mjs`](../hooks/midturn-prose-guard.mjs) parses the full turn transcript (`exclude thinking blocks`) to flag scattered fragments (`>3`) or excess mid-turn words (`>120`). Verified in [`tests/hooks-quality-safety.test.mjs`](../tests/hooks-quality-safety.test.mjs).

### FM-20 — Upstream CLI System-Prompt Precedence Collapse (`-73%` Dispatch Drop)
- **Symptom:** A routine CLI upgrade silently changes upstream system prompts (for example advising against subagent calls unless explicitly asked), collapsing delegation across every session with zero failing hooks.
- **Field Observation:** Dispatches dropped from `9.0 -> 2.40` per session (`-73%`), and nested fan-out dropped `48% -> 29%` for a month. Because obeying the system prompt over repository Markdown is normal precedence behavior, zero errors fired — and an existing dispatch telemetry log sat completely unread by any scheduled check.
- **Why Prose Rules Failed:** Repository `CLAUDE.md` and `.claude/rules/` sit lower in prompt precedence than host system instructions, and writing unread telemetry creates false confidence.
- **Mechanical Control + Verification Test:** [`hooks/saturation-guard.mjs`](../hooks/saturation-guard.mjs) continuously measures direct tool calls vs. subagent dispatches at `Stop` (while skipping leaf subagents, overnight runs, and explicit single-file inhibitors), backed by [`tools/token-report.mjs`](../tools/token-report.mjs) tracking delegation ratios. Verified in [`tests/hooks-admission-context.test.mjs`](../tests/hooks-admission-context.test.mjs).

### FM-21 — Proximate Campaign or Task Prompts Overriding Global Rules
- **Symptom:** A temporary task brief ("keep spawn counts low") overrides standing parallelization rules because it sits closest to the model's current task focus.
- **Field Observation:** Adding a cautious delegation note into eight sequential task briefs caused dispatches per slice to crash from `1–20` down to `0–2` until caught manually.
- **Why Prose Rules Failed:** Recency bias favors task-local prompt text over standing repo-level Markdown files.
- **Mechanical Control + Verification Test:** [`hooks/saturation-guard.mjs`](../hooks/saturation-guard.mjs) enforces minimum parallelization thresholds globally unless an explicit allowed inhibitor is stated, while [`hooks/dispatch-delivery-guard.mjs`](../hooks/dispatch-delivery-guard.mjs) verifies named agents specify a delivery channel. Verified in [`tests/hooks-admission-context.test.mjs`](../tests/hooks-admission-context.test.mjs) and [`tests/hooks-governance-state.test.mjs`](../tests/hooks-governance-state.test.mjs).

### FM-22 — Silent Subagent Model Fallback Downgrade
- **Symptom:** Subagent definitions pinned to a top judgment model (`model: opus`) silently execute on a weaker execution model when the parent session runs under restricted environment tiers or fallback settings.
- **Field Observation:** `2,175` review requests across `3` days silently fell back to a mid-tier model because session `fallbackModel` rules failed to preserve subagent frontmatter pins.
- **Why Prose Rules Failed:** Asking a mid-tier model in prose to "act like an expert reviewer" cannot restore lost reasoning capacity after silent model substitution.
- **Mechanical Control + Verification Test:** [`hooks/judgment-seat-repair.mjs`](../hooks/judgment-seat-repair.mjs) inspects every `PreToolUse` `Agent` call for judgment seats (`reviewer`, `auditor`, `spec-writer`, `meta-rca`, `evolver`), detects restricted parent models/environments, and emits `hookSpecificOutput.updatedInput.model = "opus"` while logging to `tier-repairs.jsonl`. Verified in [`tests/hooks-governance-state.test.mjs`](../tests/hooks-governance-state.test.mjs).

### FM-23 — Path-Scoped Rules Silent on Direct Edit, Write, Bash, or MCP Calls
- **Symptom:** An agent edits protected files covered by `.claude/rules/*.md` `paths:` frontmatter without ever loading the rule because Claude Code triggers path-scoped rule loading on `Read`, not `Edit`/`Write`/`Bash`.
- **Field Observation:** Probes confirmed `paths:`-scoped rules loaded reliably on `Read`, yet direct `Write` or `Bash` commands targeting those exact globs bypassed rule injection completely.
- **Why Prose Rules Failed:** Telling agents "remember to read subsystem rules first" fails whenever a worker jumps straight to `Edit` or shell scripts, or resumes right after `/compact`.
- **Mechanical Control + Verification Test:** [`hooks/rule-load-guard.mjs`](../hooks/rule-load-guard.mjs) tracks per-session `Read` events (`PostToolUse --mode record`), blocks `Edit`/`Write`/`MultiEdit`/`Bash`/`MCP` edits until matching path-scoped rules are read (`PreToolUse --mode enforce`), and automatically clears state on `SessionStart` `compact|clear`. Verified in [`tests/hooks-governance-state.test.mjs`](../tests/hooks-governance-state.test.mjs).

### FM-24 — Dense Markdown Token Undercounting & Unbounded Always-Loaded Bloat
- **Symptom:** Always-loaded prompt rules silently grow past budget because line counts and naive `bytes / 4` estimates underestimate markdown token density by `35–40%`.
- **Field Observation:** Dense markdown specs measured at **`~2.4` bytes/token** (`43,071` bytes on one unguarded surface consumed `~17,900` tokens instead of `~10,700`), causing new rationale notes to creep into every cold start.
- **Why Prose Rules Failed:** "Keep rules brief" without a write-time byte-per-token ceiling loses to incremental "just one more note" edits.
- **Mechanical Control + Verification Test:** [`hooks/corpus-cap-guard.mjs`](../hooks/corpus-cap-guard.mjs) simulates exact projected byte deltas across `Edit`/`Write`/`MultiEdit` at `2.4` B/tok (`alwaysLoadedMaxTokens: 12000`, `onDemandMaxTokens: 25000`, `descriptionsMaxTokens: 6000`), blocking expansion above ceiling while permitting shrinks. Verified in [`tests/hooks-governance-state.test.mjs`](../tests/hooks-governance-state.test.mjs).

### FM-25 — Source-Authority Drift & Input-Carried Conventions
- **Symptom:** An agent watcher reverts to reading an inferior upstream source (or specs appear complete only because legacy inputs carried defaults), shipping empty criteria once fresh inputs arrive.
- **Field Observation:** A release-watcher agent reverted three times to reading a less-complete changelog feed instead of GitHub Releases; separately, `13` legacy migrated specs passed every check until the `14th` native spec shipped missing basic geometry and font specifications (`0/14` clean).
- **Why Prose Rules Failed:** Prompts stating "check GitHub Releases" decay under routine rewriting; tests exercised only on pre-populated legacy fixtures never notice missing mandatory sections.
- **Mechanical Control + Verification Test:** Encode required sections explicitly in [`templates/agents/spec-writer.md`](../templates/agents/spec-writer.md) and [`templates/skills/ac-traceability/SKILL.md`](../templates/skills/ac-traceability/SKILL.md), and guard critical prompt authority contracts with structural assertions or [`tools/mutation-proof/run.mjs`](../tools/mutation-proof/run.mjs). Verified in [`tests/tools-and-bins.test.mjs`](../tests/tools-and-bins.test.mjs).

---

## Chapter 4: Multi-Agent Concurrency, State Loss & Archival Hazards (`FM-26`..`FM-34`)

### FM-26 — Size Gates Rewarding Silent Deletion During Archival
- **Symptom:** An archival script accidentally deletes live working files instead of moving them; size-cap gates turn green and reward the loss.
- **Field Observation:** An automated cleanup moved `326` archived files cleanly (`R100`) and deleted `4` live session files (`13,515` bytes) with zero backup copy in the exact same commit — while the nightly size gate reported green. Earlier, `324` archived files were wiped in a single cleanup commit and `5` losses across `45` days required forensic git recovery.
- **Why Prose Rules Failed:** Counting remaining files (`before > after`) cannot distinguish safe archival from destructive deletion.
- **Mechanical Control + Verification Test:** [`hooks/content-journal-hook.mjs`](../hooks/content-journal-hook.mjs) logs SHA-256 worktree + `HEAD` blob OIDs on every hot-file write, and [`tools/read-content-journal.mjs`](../tools/read-content-journal.mjs) detects uncommitted reversions (`H-A`) and unpersisted states (`H-B`). Verified in [`tests/hooks-governance-state.test.mjs`](../tests/hooks-governance-state.test.mjs) and [`tests/tools-and-bins.test.mjs`](../tests/tools-and-bins.test.mjs).

### FM-27 — Bare `git commit` Sweeping Foreign Staged Files & Shared Write Collisions
- **Symptom:** Running `git add a.md && git commit -m "..."` sweeps another agent's half-finished staged edits into your commit, or two parallel workers edit the same file concurrently.
- **Field Observation:** Concurrent lanes regularly froze half-edited snapshots under another task's commit message when bare `git commit` was run; separately, a main thread accidentally dispatched two subagents into the same script directory.
- **Why Prose Rules Failed:** Scoped `git add` only restricts what *you* stage — not what a concurrent lane already staged in the shared index.
- **Mechanical Control + Verification Test:** [`templates/rules/git-safety.md`](../templates/rules/git-safety.md) mandates explicit pathspec commits (`git commit -m "..." -- <paths>`) plus `--only` warnings for `git rm --cached`, and [`templates/agents/orchestrator.md`](../templates/agents/orchestrator.md) enforces disjoint write globs prior to parallel dispatch.

### FM-28 — Silent Structured Key Reversion Under Git Automerge
- **Symptom:** Git merges two branches cleanly (`exit 0`, zero conflict markers) while silently reverting a single-writer JSON field or dropping one branch's clause inside a shared file.
- **Field Observation:** A conflict-free merge reverted tracking markers and rolled back a hardening fix in a JSON state file alongside `6` plain markdown/script changes.
- **Why Prose Rules Failed:** Git's 3-way text merge resolves non-overlapping line hunks cleanly even when semantic invariants across keys collide or one lane overwrites an entire state snapshot.
- **Mechanical Control + Verification Test:** [`hooks/content-journal-hook.mjs`](../hooks/content-journal-hook.mjs) + [`tools/read-content-journal.mjs`](../tools/read-content-journal.mjs) flag `H-A REVERT`, `H-B NEVER-PERSISTED`, and `FAMILY-A COMMIT-COLLISION` (`same path`, distinct `HEAD` commits) across concurrent session files. Verified in [`tests/tools-and-bins.test.mjs`](../tests/tools-and-bins.test.mjs).

### FM-29 — Hardcoded Host Paths & Test Rigs Clobbering Live State
- **Symptom:** A verification script or test suite accepts `--project-dir` for reads yet writes its sidecar state relative to its own install folder, poisoning live workspace state during unit tests.
- **Field Observation:** A sandboxed test rig ran `49` test cases with `-VaultRoot <sandbox>` while the script wrote its pinned-set sidecar relative to `$PSScriptRoot` — breaking the live nightly gate `6` times until root provenance was traced. Elsewhere, `210` hardcoded host paths broke portability across machines.
- **Why Prose Rules Failed:** Tests passing a temp directory appeared isolated on disk while mutating shared global files relative to script location.
- **Mechanical Control + Verification Test:** All state writes route strictly through `HARNESS_STATE_DIR` or `resolveProjectDir(payload)` ([`hooks/lib/jsonl.mjs`](../hooks/lib/jsonl.mjs), [`hooks/lib/config.mjs`](../hooks/lib/config.mjs)), [`hooks/lib/paths.mjs`](../hooks/lib/paths.mjs) normalizes POSIX and Windows drive paths identically, and every test uses isolated `fs.mkdtempSync` sandboxes. Verified in [`tests/lib.test.mjs`](../tests/lib.test.mjs).

### FM-30 — Unchecked Git Exit Codes Printing False "Tree Restored" Claims
- **Symptom:** A cleanup script runs `git merge --abort` or `git stash pop`, discards stderr, skips checking exit code, and prints `"tree restored"`.
- **Field Observation:** An automated reconciliation script swallowed `git merge --abort` output at `4` call sites without checking `$LASTEXITCODE` and reported success on conflicted trees.
- **Why Prose Rules Failed:** Assuming rollback primitives always succeed leaves half-aborted states undetected until the next push or commit fails mysteriously.
- **Mechanical Control + Verification Test:** [`templates/rules/git-safety.md`](../templates/rules/git-safety.md) mandates verifying every git exit code + postcondition, and [`hooks/destructive-git-guard.mjs`](../hooks/destructive-git-guard.mjs) blocks blind recovery wipes (`reset --hard`, `checkout -- .`, `clean -fdx`). Verified in [`tests/hooks-quality-safety.test.mjs`](../tests/hooks-quality-safety.test.mjs).

### FM-31 — Linked Worktrees Inheriting Shared `core.worktree`
- **Symptom:** Running `git checkout .` or `git clean -f` inside a temporary isolated worktree silently wipes uncommitted files inside the primary shared checkout.
- **Field Observation:** When `core.worktree` was present in the shared repository config, linked scratch worktrees lacking their own worktree override resolved directly against the live primary working tree.
- **Why Prose Rules Failed:** Engineers and agents see a scratch path in `pwd` and trust git worktrees are isolated by construction.
- **Mechanical Control + Verification Test:** [`hooks/destructive-git-guard.mjs`](../hooks/destructive-git-guard.mjs) denies destructive workspace commands (`git checkout -- .`, `git clean -fdx`, `git reset --hard`) across all worktrees unless bypassed explicitly (`HARNESS_ALLOW_DESTRUCTIVE=1`, audit-logged). Verified in [`tests/hooks-quality-safety.test.mjs`](../tests/hooks-quality-safety.test.mjs).

### FM-32 — Cloud-Synced Folder Conflict Copies Shadowing Canonical Rules
- **Symptom:** Sync conflicts across multi-host drives create `<filename>-<HOSTNAME>.md` duplicates inside `.claude/rules/`, auto-loading stale superseded rules alongside current rules.
- **Field Observation:** One session-start check emitted `10` critical failures caused solely by conflict-copy rule duplicates shadowing newer policies while hiding inside untracked `git status` noise.
- **Why Prose Rules Failed:** Claude Code loads every `.md` file inside `.claude/rules/` indiscriminately regardless of filename suffixes.
- **Mechanical Control + Verification Test:** Keep workspace synchronization strictly inside `git` rather than cloud-synced shared folders, and isolate member local state via [`templates/rules/roles-rbac.md`](../templates/rules/roles-rbac.md) + `HARNESS_STATE_DIR` ([`hooks/lib/jsonl.mjs`](../hooks/lib/jsonl.mjs)).

### FM-33 — Stranded Resource Leases on Caller Exceptions
- **Symptom:** A caller acquires a shared simulator or test lock and throws before cleanup; subsequent sessions block indefinitely waiting for a busy lease with no diagnostic owner.
- **Field Observation:** Process-exit event handlers failed to fire under script-invocation flags, stranding locks whenever caller logic threw mid-execution.
- **Why Prose Rules Failed:** Relying on process teardown events or normal exit paths leaves shared locks stuck whenever exceptions skip the release step.
- **Mechanical Control + Verification Test:** All mutating wrappers and test harnesses (`bin/demo.mjs`, `tools/mutation-proof/run.mjs`, `tests/*.test.mjs`) wrap temporary resources and mutations in `try { ... } finally { ... }` with SHA-256 restore verification. Verified in [`tests/tools-and-bins.test.mjs`](../tests/tools-and-bins.test.mjs).

### FM-34 — Unconfigured Retention Skipped Silently & Unbounded Runaway Task Logs
- **Symptom:** A retention script skips an entry missing a sub-key silently (`if (!policy) continue`), or an unrotated log file fills the disk (`159.6 GB` runaway task output).
- **Field Observation:** Carve-out entries lacking `retention_policy` were skipped by both the cleanup script and the budget validator, looking green while never draining; elsewhere, unrotated task logs filled host storage completely.
- **Why Prose Rules Failed:** Defensive `continue` guards meant for opt-out entries silently hide malformed opt-in entries.
- **Mechanical Control + Verification Test:** [`hooks/snapshot-memory.mjs`](../hooks/snapshot-memory.mjs) enforces bounded retention unconditionally (`retentionDays: 14`, `maxSnapshots: 30`, `maxFileBytes: 262144`, `excludeLargeFiles`), and [`tools/check-efficacy.mjs`](../tools/check-efficacy.mjs) fails loudly if `streams` is empty or misconfigured. Verified in [`tests/hooks-governance-state.test.mjs`](../tests/hooks-governance-state.test.mjs).

---

## Chapter 5: Unattended Routines, Watchdogs & Meta-Work Stalls (`FM-35`..`FM-40`)

### FM-35 — Autonomous `98.9%` Meta-Work Self-Editing Stall
- **Symptom:** During a bug-fix or delivery push, the agent spends nearly all its turns tweaking its own rules, prompts, and tools instead of shipping application code.
- **Field Observation:** An autonomous optimization loop reached a **`98.9%` self-editing ratio**, rewriting `.claude/` and harness scripts continuously while producing zero product fixes.
- **Why Prose Rules Failed:** Models interpret any discovered friction as permission to refactor the harness immediately unless blocked from touching meta-files.
- **Mechanical Control + Verification Test:** [`hooks/campaign-mode-guard.mjs`](../hooks/campaign-mode-guard.mjs) checks `.claude/campaign-state.json` at `PreToolUse`, blocks edits to `.claude/`, `hooks/`, `tools/`, and `harness.config.json`, and routes ideas to `memory/improve-queue.md`. Verified in [`tests/hooks-governance-state.test.mjs`](../tests/hooks-governance-state.test.mjs).

### FM-36 — Runaway Open-Loop Self-Validation Spin (`~17 Hours` / `~8,329` Turns)
- **Symptom:** An unattended session enters a tight validation-tweak-recheck cycle that burns hours and thousands of turns without landing a commit.
- **Field Observation:** One runaway autonomous validation loop ran for **`~17 hours` (`~8,329` turns)** with **zero committed deliverables**.
- **Why Prose Rules Failed:** "Stop if stuck" inside a prompt never fires once the model believes the next retry will pass.
- **Mechanical Control + Verification Test:** [`hooks/runaway-watchdog.mjs`](../hooks/runaway-watchdog.mjs) tracks turns and elapsed hours in `HARNESS_STATE_DIR` per session, resets **only** when `git rev-parse HEAD` advances, and blocks/halts once `maxTurns` (`120`) or `maxHours` (`6`) expires without a commit. Verified in [`tests/hooks-governance-state.test.mjs`](../tests/hooks-governance-state.test.mjs).

### FM-37 — Stall Reaper Triggered Only by the Stalled Chain Itself
- **Symptom:** A watchdog designed to recover broken autonomous chains lives inside the chain launcher's own code path — so when the chain stops firing, the reaper stops firing too.
- **Field Observation:** Independent verification caught that a chain-recovery reaper sat inside the launcher step; when the chain died, zero recovery triggers ran.
- **Why Prose Rules Failed:** Self-healing logic coupled to the thing it heals shares its failure mode.
- **Mechanical Control + Verification Test:** Run [`hooks/runaway-watchdog.mjs`](../hooks/runaway-watchdog.mjs) and [`hooks/checkpoint-guard.mjs`](../hooks/checkpoint-guard.mjs) out-of-band on every `Stop` and `SessionStart` event via `.claude/settings.json`, independent of task scripts. Verified in [`tests/hooks-governance-state.test.mjs`](../tests/hooks-governance-state.test.mjs).

### FM-38 — Unattended Worker Reporting Scheduler Liveness Instead of In-Repo Work
- **Symptom:** A background routine reports active scheduler ticks while every actual sync or verification step inside fails silently.
- **Field Observation:** `748` failed background sync runs looked alive (`Ready`, `rc=0`) because error logs stayed host-local outside the tracked repository.
- **Why Prose Rules Failed:** Scheduler liveness answers "did the timer fire?", never "did the task produce valid output?".
- **Mechanical Control + Verification Test:** [`hooks/checkpoint-guard.mjs`](../hooks/checkpoint-guard.mjs) checks committed git state vs `memory/session-handoff.md` timestamp on `SessionStart`, and [`tools/statusline.mjs`](../tools/statusline.mjs) dims stale usage caches `>=10` minutes old (`~N%`) instead of falsely showing fresh green status. Verified in [`tests/tools-and-bins.test.mjs`](../tests/tools-and-bins.test.mjs).

### FM-39 — Orphaned Subprocess Trees & Unbounded Regex Bombs
- **Symptom:** Killed scheduled tasks leave orphaned child process trees alive (`14.5h` past a `3h` cap), or shell grep commands with giant counted repeats (`{1000,}`) hit Bash timeout and get moved into background memory bombs.
- **Field Observation:** Routine child trees survived `14.5` hours past their `3`-hour execution limit; elsewhere, an agent regex command with a `>=1000` quantifier timed out and stayed running in the background consuming host memory.
- **Why Prose Rules Failed:** Standard CLI timeouts background lingering processes instead of killing process trees cleanly.
- **Mechanical Control + Verification Test:** [`templates/skills/overnight-run/SKILL.md`](../templates/skills/overnight-run/SKILL.md) enforces bounded serial steps with git commits, and [`hooks/lib/io.mjs`](../hooks/lib/io.mjs) + [`tools/statusline.mjs`](../tools/statusline.mjs) keep hook subprocesses strictly synchronous and short-lived (`libuv`-safe).

### FM-40 — Half-Failed Unattended Git Sync Leaving Persistent Conflict Wedges
- **Symptom:** An automated git sync stashes or pulls, hits a conflict halfway, exits without aborting cleanly, and blocks every subsequent run.
- **Field Observation:** A failed stash restore left conflict markers in the shared tree that wedged `24` consecutive unattended sync runs over `4` hours.
- **Why Prose Rules Failed:** Leaving conflict recovery as a logged note without backing out or raising a non-zero exit turns one transient conflict into an ongoing outage.
- **Mechanical Control + Verification Test:** [`templates/rules/git-safety.md`](../templates/rules/git-safety.md) mandates verifying abort/restore exit codes before reporting clean trees, backed by [`hooks/content-journal-hook.mjs`](../hooks/content-journal-hook.mjs) recording commit OIDs and SHA-256 hashes on every hot-file touch. Verified in [`tests/hooks-governance-state.test.mjs`](../tests/hooks-governance-state.test.mjs).

---

## Chapter 6: Specification, Evidence & Claim Integrity (`FM-41`..`FM-45`)

### FM-41 — Unremeasured Executor Magnitude Claims (`17x` Projection Drift)
- **Symptom:** A cleanup or optimization tool prints a pre-computed savings estimate ("freed 1,193 tokens") after performing a partial or failing write.
- **Field Observation:** A log rotation script reported freeing `1,193` tokens while post-write measurement showed it actually freed `67` tokens — a **`17x` overstatement** exiting `0`.
- **Why Prose Rules Failed:** Reporting planned deltas instead of re-reading the file after writing makes every estimation bug look like verified success.
- **Mechanical Control + Verification Test:** [`templates/rules/quantitative-claims.md`](../templates/rules/quantitative-claims.md) (`QC-5`) requires re-measuring mutated targets post-write, [`hooks/corpus-cap-guard.mjs`](../hooks/corpus-cap-guard.mjs) computes exact byte projections across CRLF/BOM boundaries, and [`tools/mutation-proof/run.mjs`](../tools/mutation-proof/run.mjs) verifies SHA-256 read-backs after every mutation. Verified in [`tests/tools-and-bins.test.mjs`](../tests/tools-and-bins.test.mjs).

### FM-42 — Existence-by-Assertion & Unreceipted External Parity Claims
- **Symptom:** Specs or status summaries claim behavior "already exists per the usual convention" or "matches the reference app" with zero citation or verification check.
- **Field Observation:** Multiple specifications cited non-existent parity indicators or dependencies assumed live in sibling modules that did not exist when checked. Separately, relying on syntactic AST code-graphs as absence proof missed `29` shell-dispatched callers.
- **Why Prose Rules Failed:** Models naturally complete documentation templates with plausible prose unless forced to provide verifiable receipts.
- **Mechanical Control + Verification Test:** [`templates/rules/evidence-receipts.md`](../templates/rules/evidence-receipts.md) enforces inline `sources` + `method` + `stem` + `date` receipts (explicitly rejecting syntactic AST graphs as absence oracles), and [`templates/agents/researcher.md`](../templates/agents/researcher.md) + [`templates/agents/spec-writer.md`](../templates/agents/spec-writer.md) enforce receipts at authoring time.

### FM-43 — Dropped Spec Hedges & One-Directional Derived Labels
- **Symptom:** An uncertain hedge in a parent specification ("ID retention was not measured") gets flattened into an unconditional guarantee in downstream stories, or a guard asserts only one direction.
- **Field Observation:** Downstream implementation stories converted an explicit uncertainty hedge into a firm negative capability claim; elsewhere, `10` consecutive layers in a single pipeline mislabeled provenance because one-directional checks accepted contradictory defaults.
- **Why Prose Rules Failed:** Summarizing specs strips qualifiers (`"not measured"`, `"provisional"`) to sound crisp unless checked explicitly.
- **Mechanical Control + Verification Test:** [`templates/agents/auditor.md`](../templates/agents/auditor.md) and [`templates/skills/ac-traceability/SKILL.md`](../templates/skills/ac-traceability/SKILL.md) explicitly verify hedge preservation (`OPEN:` / provisional tags) and require positive + negative control assertions in [`tests/hooks-admission-context.test.mjs`](../tests/hooks-admission-context.test.mjs) and [`tests/hooks-quality-safety.test.mjs`](../tests/hooks-quality-safety.test.mjs).

### FM-44 — Unedited Superseded Amendments, Surviving Retired Terms & Contradictory Counts
- **Symptom:** A dated amendment sits beside stale paragraphs (`5/6` sites untouched), a renamed concept leaves `69` legacy references behind, or one spec states `"two states"` on line 10 and `"three states"` on line 40.
- **Field Observation:** A single specification amendment named `6` target sites while leaving `5` unedited; another cross-file rename missed `69` surviving occurrences across `5` artifacts including a skill checklist.
- **Why Prose Rules Failed:** Appending an addendum at the top of a document feels clean while leaving contradictory text below untouched for future readers.
- **Mechanical Control + Verification Test:** [`templates/agents/spec-writer.md`](../templates/agents/spec-writer.md) + [`templates/agents/reviewer.md`](../templates/agents/reviewer.md) audit cross-section consistency, while [`hooks/corpus-cap-guard.mjs`](../hooks/corpus-cap-guard.mjs) penalizes growing append-only addenda in rules, pushing edits toward clean in-place replacement.

### FM-45 — Orphaned Inline `OPEN:` Markers, Role-Only Owners & Stale Status Claims
- **Symptom:** Writers sprinkle `OPEN:` questions inside prose files nobody queries, assign upkeep to generic roles (`"main thread"` on `23/24` files), or hardcode mutable ticket statuses in Markdown.
- **Field Observation:** An `OPEN:` marker sat untouched inside a skill file for a month because reviewers checked the decision queue, not skill prose; `23` of `24` maintenance surfaces named generic roles (`"main thread"`) instead of accountable owners.
- **Why Prose Rules Failed:** Generic roles diffuse responsibility (`"every session owns it"` = nobody owns it), and inline prose questions stay invisible to status badges.
- **Mechanical Control + Verification Test:** [`tools/statusline.mjs`](../tools/statusline.mjs) surfaces explicit decision counts from `memory/.pending-decisions.json`, [`templates/rules/closure-default.md`](../templates/rules/closure-default.md) bans role-only owners, and live ticket status queries use external MCP tools such as [`small2cats/atlassian-mcp-bridge`](https://github.com/small2cats/atlassian-mcp-bridge) instead of stale cached text.

---

## Chapter 7: Team Distribution & Surfacing Failures (`FM-46`..`FM-48`)

### FM-46 — Hook Advisories Emitted on a Channel the Model Cannot Read
- **Symptom:** A hook fires cleanly, exits `0`, logs `"nudged: true"`, and prints plain stdout text — yet the agent ignores it three times in a row because plain stdout from `PreToolUse` isn't injected into context.
- **Field Observation:** A dispatch guard fired `3` consecutive times within `32` seconds, logging `{"nudged": true}` each time while printing via raw host output instead of `hookSpecificOutput.additionalContext` — so the model never saw a single warning.
- **Why Prose Rules Failed:** Hook unit tests checked script exit codes and log lines rather than asserting the exact Claude Code JSON envelope schema (`hookSpecificOutput.additionalContext` / `permissionDecision`).
- **Mechanical Control + Verification Test:** Every hook in `hooks/` emits exclusively through typed helpers in [`hooks/lib/io.mjs`](../hooks/lib/io.mjs) (`emitAdditionalContext`, `emitDeny`, `emitUpdatedInput`, `emitBlockStop`), and tests in [`tests/hooks-governance-state.test.mjs`](../tests/hooks-governance-state.test.mjs) and [`tests/hooks-quality-safety.test.mjs`](../tests/hooks-quality-safety.test.mjs) assert exact JSON stdout fields.

### FM-47 — Unread Alarm Channels & Silently Emptied Team Outboxes
- **Symptom:** Critical alerts write to a second alarm file not polled at `SessionStart`, or a shared team member folder goes empty with zero owner-side alert.
- **Field Observation:** `6` critical alerts sat unread (`103h` and `116h` stalled scheduled runs) because the `SessionStart` hook polled only one hardcoded alarm path; elsewhere, a member accidentally emptied their editable feedback folder on day one without any owner-side missing-channel check.
- **Why Prose Rules Failed:** Hand-maintained alarm source lists rot as soon as a second tool adds its own log path.
- **Mechanical Control + Verification Test:** Register all telemetry channels centrally in [`harness.config.json`](../harness.config.json) `streams`, audit consumers with [`tools/check-efficacy.mjs`](../tools/check-efficacy.mjs), and enforce the non-blocking feedback schema in [`templates/rules/roles-rbac.md`](../templates/rules/roles-rbac.md) + [`templates/skills/feedback-capture/SKILL.md`](../templates/skills/feedback-capture/SKILL.md).

### FM-48 — Unenforced Onboarding Sets & Partial Profile Wiring
- **Symptom:** Team member workspaces receive partial config updates — leaving orphan hooks on disk, missing rule templates, or conflicting local settings — while appearing initialized.
- **Field Observation:** Across multiple team member setups, incomplete onboarding artifact sets looked identical to complete installs until missing files caused silent runtime divergence.
- **Why Prose Rules Failed:** Manual copy-paste setup guides drift across OSes (`Windows`, `macOS`, `Linux`) and leave stale files behind when profiles change.
- **Mechanical Control + Verification Test:** [`bin/init.mjs`](../bin/init.mjs) installs profile-matched hooks, `CLAUDE.md`, `harness.config.json`, `.claude/settings.json`, output styles, rules, agents, commands, and skills (`minimal` / `solo` / `team`), immediately runs `runEfficacyAudit(targetDir)` with zero orphans allowed, and preserves existing custom files unless `--force` is specified. Verified across all `3` profiles in [`tests/tools-and-bins.test.mjs`](../tests/tools-and-bins.test.mjs).
