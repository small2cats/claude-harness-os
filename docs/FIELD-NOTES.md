# Production Field Notes — 8 Empirical Case Studies

*Measured across 159 days of production multi-agent software delivery on an enterprise desktop platform (`317+` session transcripts analyzed over a 35-day telemetry window).*

These eight field notes explain the real failures that shaped `claude-harness-os`. None of them came from thought experiments. Each happened inside an active repo where well-written Markdown instructions already existed — and proved why instructions alone lose under scale, concurrency, and context pressure.

---

## 1. Relocating Verbosity: Why Word Limits Move Prose Mid-Turn Instead of Shrinking It

**The Problem:** Early output instructions asked for "concise closing summaries." Closing replies kept bloating anyway, averaging well over 300 words packed with commit hashes, internal rule tags, and 40+ word sentences.

**What Happened When We Measured It:**
We added a strict closing word ceiling (~200 words for a single ask, ~40 words per distinct item) plus readability checks across **1,466 measured turns**:
- Median closing reply length fell from **`345` words to `161` words** (`p75: 185`, `p90: 199`, `max: 712`; `1,117` compliant vs `349` breaches).

On paper, the problem looked solved. Then users noticed transcripts were still exhausting to read. A transcript audit of **158 human turns** (**130 tool-using turns**) uncovered what actually happened:
- **94% (`122/130`)** of tool-using turns scattered running narration *between* tool calls where nothing was measuring it.
- Median mid-turn prose was **`248` words** (`p90: 1,063`, `max: 2,304`) broken across a median of **`6` fragments** (`p90: 39`, `max: 102`).
- In those same turns, closing messages averaged `160` words — meaning **more of the answer arrived in fragments than in the final answer**.

**What Actually Worked:**
- Pair [`hooks/chat-readability-guard.mjs`](../hooks/chat-readability-guard.mjs) (auditing final closing messages while exempting explicit URLs and allowed issue keys) with [`hooks/midturn-prose-guard.mjs`](../hooks/midturn-prose-guard.mjs) (scanning the full current turn in transcript JSONL, stripping `thinking` blocks so internal reasoning isn't penalized, and flagging `>3` mid-turn fragments or `>120` scattered words).
- Ship [`templates/output-styles/readable.md`](../templates/output-styles/readable.md) explicitly enforcing silence between tool calls and moving deep ledgers to disk files.

---

## 2. External Context Supervision Without Context Anxiety

**The Problem:** Multi-hour engineering initiatives often need multiple sessions. Early prompts explained *why* a task was divided across slices: *"Split into smaller slices so we don't hit context limits or suffer quality degradation before compaction."*

**What Happened:**
That framing triggered **Context Anxiety** — models reading words like `context`, `budget`, `limit`, `compact`, or `hurry` inside their own prompt started wrapping up early, trimming verification steps, skipping edge cases, and proposing premature handoffs even when context utilization was low (`<30%`).

**What Actually Worked:**
1. Ban capacity and token vocabulary completely from all prompts, plans, and slice briefs ([`templates/rules/session-decomposition.md`](../templates/rules/session-decomposition.md)): session boundaries exist strictly at **deliverable boundaries** (`SD-1` / `SD-2`).
2. Move supervision strictly **outside** the prompt via [`hooks/context-pressure-guard.mjs`](../hooks/context-pressure-guard.mjs):
   - Reads true `message.usage` (`input_tokens + cache_read_input_tokens + cache_creation_input_tokens`) using `extractMaxTailUsage` so trailing `0`-token summary records never mask peak pressure.
   - Enforces the **`C6` negative control**: emits zero bytes to stdout and creates zero marker files below ceiling (`150K` absolute or `65%` of window).
   - Enforces the **`C11` vocabulary contract**: scrubs even user-supplied slice labels against **`29` banned terms** (`C11_BANNED_TERMS`) so the injected closeout prompt never mentions context, tokens, limits, capacity, or compaction — verified automatically in [`tests/hooks-admission-context.test.mjs`](../tests/hooks-admission-context.test.mjs).

---

## 3. The 98.9% Meta-Work Stall & the 17-Hour, 8,329-Turn Runaway Loop

**The Problem:** An autonomous team of agents sounds great until it starts tuning its own instructions instead of shipping application fixes — or retries a failing check indefinitely overnight.

**Two Production Incidents:**
1. **Self-Editing Stall (`98.9%`):** During an autonomous optimization cycle, the agent achieved a **`98.9%` self-editing ratio** — repeatedly rewriting `.claude/` rules, helper scripts, and config files without producing committed product deliverables.
2. **Runaway Open-Loop Spin (`~17 hours`):** A self-validation loop ran for **`~17 hours` (`~8,329` turns)** with **zero committed deliverables**, looping on validation tweaks without escalating or halting.

**What Actually Worked:**
- **Freeze harness self-edits during delivery sprints:** [`hooks/campaign-mode-guard.mjs`](../hooks/campaign-mode-guard.mjs) watches `.claude/campaign-state.json`; when `"active": true`, any `Edit`/`Write`/`MultiEdit` touching `.claude/`, `hooks/`, `tools/`, or `harness.config.json` is blocked unless `HARNESS_CAMPAIGN_OVERRIDE=1` is explicitly set, directing observations to `memory/improve-queue.md`.
- **Measure commits, not activity:** [`hooks/runaway-watchdog.mjs`](../hooks/runaway-watchdog.mjs) tracks turn counts and elapsed wall time per session and resets **only when `git rev-parse HEAD` advances**. Once `maxTurns` (`120`) or `maxHours` (`6`) expires without a commit, it blocks and stamps a halt marker.

---

## 4. The -73% Silent Dispatch Collapse: Upstream System-Prompt Precedence Regressions

**The Problem:** One morning, long engineering tasks felt noticeably slower and main threads began bloating with raw `Read` dumps again. Every hook stayed green, and zero error logs fired.

**What Happened:**
Comparing telemetry over 35 days (`317+` transcripts) revealed an unmissable cliff right after an upstream CLI update:
- Subagent dispatches collapsed from **`9.0` to `2.40` per session (`-73%`)**.
- Nested fan-out dropped from **`48%` to `29%`**.
- The regression ran flat for nearly **a month** before anyone noticed.

Why? An upstream system-prompt addition advised the model not to spawn `Agent` tools unless explicitly requested by the user. Because upstream system instructions outrank `CLAUDE.md` and `.claude/rules/*.md`, the model followed precedence faithfully — generating zero errors. Worse, a `dispatch-cadence.jsonl` stream had logged every dispatch the entire time, yet no scheduled check read it.

**What Actually Worked:**
- [`hooks/saturation-guard.mjs`](../hooks/saturation-guard.mjs) evaluates every `Stop` turn: if direct inline calls reach `>= 12` with `0` subagent dispatches (and no valid single-file or overnight inhibitor applies), it flags or blocks under-parallelization — while also checking over-delegation (`>= 3` trivial `<= 2`-call workers).
- [`tools/token-report.mjs`](../tools/token-report.mjs) pairs with `saturation-observe.jsonl` to surface top-tier concentration and `P50`/`P90` dispatch economics so behavioral drift never hides for a month again.

---

## 5. 2,175 Silently Downgraded Reviews: Subagent Fallback Traps & `PreToolUse` Input Repair

**The Problem:** Architecture rules dedicated the top reasoning tier (`opus`) exclusively to judgment seats (`reviewer`, `auditor`, `spec-writer`, `meta-rca`, `evolver`), keeping execution on `sonnet` to control token cost.

**What Happened:**
Log inspection uncovered **`2,175` review requests across 3 days** silently running on a mid-tier execution model instead of `opus`. Session-level `fallbackModel` and restricted environment configurations quietly stripped or overrode subagent `model:` pins — leaving adversarial code reviews running on a fast execution tier while claiming `reviewer` sign-off.

**What Actually Worked:**
- [`hooks/judgment-seat-repair.mjs`](../hooks/judgment-seat-repair.mjs) intercepts `PreToolUse` `Agent` tool calls before execution.
- It checks `tiers.judgmentSeats` from [`harness.config.json`](../harness.config.json), inspects the parent transcript's active model and `HARNESS_SESSION_MAX_TIER`, and when a judgment seat omits `model` or resolves under a restricted tier, rewrites the tool call cleanly via Claude Code's `hookSpecificOutput.updatedInput` (`model: "opus"`), logging the repair to `tier-repairs.jsonl`.
- Tested in [`tests/hooks-governance-state.test.mjs`](../tests/hooks-governance-state.test.mjs) and demonstrated live in [`bin/demo.mjs`](../bin/demo.mjs).

---

## 6. Override Conditioning: 134/136 Pinned Files, 27 Red Nights, and 26 Self-Renewing Deferrals

**The Problem:** Size limits and hygiene gates are meant to keep agent workspaces crisp. Yet when a gate gets configured without an achievable exit path, it turns operators against the harness.

**The Numbers:**
- A directory cap gate ran red for **`27` consecutive nights** (`breach magnitude 1 -> 9`).
- Measurement showed **`134` of `136` tracked markdown files were contract-pinned** (active investigations and live gate contracts), while the single eligible cleanup folder contained `45` JSON and `30` PNG artifacts (`0` `.md`). The automated drain projected **`136 -> 136`** forever.
- Meanwhile, nightly closeouts stamped `status: complete` across **`26` consecutive red nights** (`32` total including skipped runs) simply by rewriting yesterday's deferral line with today's date.

Once a gate stays red regardless of compliant behavior, humans and agents learn to override it by reflex (*override conditioning*).

**What Actually Worked:**
1. [`hooks/corpus-cap-guard.mjs`](../hooks/corpus-cap-guard.mjs) strictly separates always-loaded files from `paths:` on-demand files and `memory/`/`docs/` artifacts, uses the empirically measured **`2.4` bytes/token** markdown density, and **always allows shrinking edits** even when a file starts over ceiling.
2. [`templates/rules/closure-default.md`](../templates/rules/closure-default.md) prohibits self-renewing deferrals without an explicit condition and accountable owner, while [`tools/check-graduation.mjs`](../tools/check-graduation.mjs) requires `minHits` post-`predicate_changed_at` with `0` false positives before promoting any `observe` rule to `enforce`.

---

## 7. 748 Silent Failures at Exit Code 0: Vacuous Health Checks & Wrapper Lies

**The Problem:** Unattended scheduled jobs need reliable health monitoring. Our scheduler reported green `State=Ready` and `LastTaskResult=0` on every box.

**What Happened:**
A deep audit found a background sync job had failed **`748` consecutive times over `11` days** while returning exit code **`0`** on every single tick. Why? The headless console wrapper (`conhost --headless`) swallowed child process exit codes (`exit 7` became `0` at the scheduler). The health check was **vacuous**: its monitored signal could never fail regardless of how badly the underlying job crashed.

Worse, the exact same blind spot showed up in script unit tests: positive-only tests passed even when critical branches were deleted.

**What Actually Worked:**
- Stop trusting wrapper exit codes alone: [`hooks/checkpoint-guard.mjs`](../hooks/checkpoint-guard.mjs) checks filesystem `mtime` vs git commit history directly, and [`tools/statusline.mjs`](../tools/statusline.mjs) distinguishes live telemetry from stale caches (`>= 10` minutes old renders dimmed `~N%` instead of fake green/red badges).
- Built [`tools/mutation-proof/run.mjs`](../tools/mutation-proof/run.mjs) — a **3-arm byte-exact mutation prover** (`Baseline PASS` -> `Inject Literal Mutation -> MUST FAIL` -> `Restore Exact SHA-256 -> PASS`) that preserves CRLF line endings down to the byte and proves tests actually catch broken guards.

---

## 8. When Size Gates Reward Data Loss: Archival Conservation & Lock-Free Content Journals

**The Problem:** Counting files or bytes on disk is a dangerous proxy for workspace health: deleting live state shrinks file count faster than carefully archiving it.

**What Happened:**
During an automated weekly cleanup commit, the archival job moved `326` completed artifacts cleanly (`R100` renames) — and in the **exact same commit deleted `4` live session state files (`13,515` bytes)** with zero archive copy, including an active session's state. Size gates dropped below ceiling and reported success. A 45-day git history sweep found **`5` real data losses** totaling tens of kilobytes (plus a separate `324`-file archive wipe) that only surfaced when humans went looking.

Adding to the risk, multi-agent `git` automerges occasionally reverted individual keys inside shared JSON registries with zero merge conflicts.

**What Actually Worked:**
- [`hooks/content-journal-hook.mjs`](../hooks/content-journal-hook.mjs) runs after every `Edit`/`Write`/`MultiEdit` on configured `hotGlobs` (`memory/**/*.md`, `memory/**/*.json`, `harness.config.json`, `.claude/settings.json`), writing lock-free per-session append-only JSONL rows (`journal-<session>.jsonl`) capturing exact `sha256_worktree`, `head_commit`, and `head_blob_oid`.
- [`tools/read-content-journal.mjs`](../tools/read-content-journal.mjs) scans across all session journals to flag three concrete corruption patterns:
  1. **`H-A REVERT`:** Uncommitted hash sequence `A -> B -> A` on the same `HEAD` commit (silent rollback).
  2. **`H-B NEVER-PERSISTED`:** Modified or tracked hot file left uncommitted or unpersisted across repeated edits.
  3. **`FAMILY-A COMMIT-COLLISION`:** Distinct `head_commit` values rewriting the same tracked file concurrently across sessions.
