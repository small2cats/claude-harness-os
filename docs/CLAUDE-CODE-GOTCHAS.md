# Claude Code Runtime Gotchas (Engineering Field Manual)

Eighteen concrete platform behaviors, silent traps, and CLI edge cases verified in production and accounted for inside `claude-harness-os`.

---

## 1. Dense Markdown Tokenizes at ~2.4 Bytes/Token (Not 4)
- **The Trap:** Estimating prompt-corpus budgets using `bytes / 4` undercounts real token usage on dense Markdown tables, YAML frontmatter, and code snippets by **`35–40%`**.
- **Why It Happens:** Short symbols (`|`, `-`, backticks, colons, indented bullets) split into separate subword tokens far more often than plain English prose.
- **The Fix:** [`hooks/corpus-cap-guard.mjs`](../hooks/corpus-cap-guard.mjs) uses `bytesPerToken: 2.4` by default so `12,000` always-loaded tokens enforces a realistic `28,800`-byte cap.

## 2. Subagents Hold a 5-Minute Prompt-Cache TTL vs. 1-Hour Main-Thread TTL
- **The Trap:** Re-dispatching a fresh subagent every few minutes instead of continuing an existing worker re-pays the full system + repo-rules prefix (`P90 = 125,502` tokens measured in production).
- **Why It Happens:** Main sessions hold longer cache retention, whereas subagent conversation prefixes age out much sooner (`~5` minutes).
- **The Fix:** Continue active implementation workers with `SendMessage` within the cache window; reserve cold fresh-context spawns strictly for independent `reviewer` and `meta-rca` audits ([`templates/rules/conductor-doctrine.md`](../templates/rules/conductor-doctrine.md)).

## 3. Reading Raw JSONL Transcripts or `TaskOutput` Blows Up Parent Context
- **The Trap:** Polling or reading raw subagent JSONL transcripts directly inside the main thread pulls tens of thousands of tool-call JSON tokens into parent context.
- **Why It Happens:** Raw transcript files store full `tool_use` inputs, verbose `tool_result` dumps, and thinking blocks across every child step.
- **The Fix:** Require subagents to return concise `<= 2 KB` distillates ([`hooks/dispatch-delivery-guard.mjs`](../hooks/dispatch-delivery-guard.mjs)), offload parsing to [`hooks/lib/transcript.mjs`](../hooks/lib/transcript.mjs), and enforce `20 KB` `Read` admission limits via [`hooks/bulk-admission-preflight.mjs`](../hooks/bulk-admission-preflight.mjs).

## 4. `WebSearch` Caps Are Shared Across Parent + Subagents
- **The Trap:** Spawning multiple parallel research subagents that each call `WebSearch` burns through a single shared session search quota unexpectedly fast.
- **Why It Happens:** Per-session web-search allowances aggregate across the parent session and its child dispatches.
- **The Fix:** Deduplicate queries in the orchestrator before dispatching workers and prefer local repo/doc lookups via `researcher` first.

## 5. A Parent Blocked Waiting on a Child Cannot Receive `SendMessage`
- **The Trap:** If a coordinator blocks synchronously waiting on a nested child agent, peer messages sent to that coordinator queue unprocessed until the nested call returns.
- **Why It Happens:** Synchronous agent waits block the parent's message loop.
- **The Fix:** Dispatch independent workers asynchronously or keep tree depth shallow (`orchestrator -> workers`), collecting final results cleanly at step boundaries.

## 6. Read-Only Explorer Sandboxes Block Bash File Writes & Redirects
- **The Trap:** Prompting an `Explore` / read-only research worker to "write findings to `notes/out.md`" or run shell redirection (`> out.txt`) fails at runtime or throws sandbox permission denials.
- **Why It Happens:** Read-only explorer agents run under a write-restricted tool sandbox.
- **The Fix:** Instruct `researcher` workers to return structured `<= 2 KB` findings directly in their reply instead of writing scratch files ([`hooks/bulk-result-guard.mjs`](../hooks/bulk-result-guard.mjs) warns explicitly against scratch files).

## 7. Live Context Usage Must Be Derived From `message.usage` Max-Tail
- **The Trap:** Reading only the final assistant row's `usage` object can report `0` tokens when the last transcript row is a synthetic stop/summary record, masking real context pressure.
- **Why It Happens:** Context size equals `input_tokens + cache_read_input_tokens + cache_creation_input_tokens`, and trailing metadata rows sometimes carry zeroed counters.
- **The Fix:** [`hooks/lib/transcript.mjs`](../hooks/lib/transcript.mjs) (`extractMaxTailUsage`) scans the trailing window of assistant records and takes both the maximum active context footprint and latest non-zero reading.

## 8. `fallbackModel` Silently Downgrades Subagents Pinned With `model:`
- **The Trap:** Running under fallback tiers or restricted environments silently executes `reviewer` or `meta-rca` subagents (`model: opus`) on a mid-tier model (`2,175` downgraded reviews observed in 3 days).
- **Why It Happens:** Session-level fallback overrides can ignore subagent frontmatter `model:` pins when spawning workers.
- **The Fix:** [`hooks/judgment-seat-repair.mjs`](../hooks/judgment-seat-repair.mjs) inspects `PreToolUse` `Agent` inputs and repairs restricted judgment-seat dispatches via `hookSpecificOutput.updatedInput`.

## 9. `settings.json` Comment Keys Inside `hooks` Silently Drop Bindings
- **The Trap:** Adding `"_comment": "..."` inside `.claude/settings.json`'s `"hooks"` object or inside an event matcher block causes Claude Code to silently skip registering hooks without failing startup.
- **Why It Happens:** The settings hook loader expects strict event-name keys inside `"hooks"` (`PreToolUse`, `PostToolUse`, `Stop`, etc.).
- **The Fix:** Keep `_comment` keys strictly at JSON root ([`templates/settings.json`](../templates/settings.json)), enforced automatically by [`tools/check-efficacy.mjs`](../tools/check-efficacy.mjs).

## 10. Plain `stdout` From `PreToolUse` Advisories Is Invisible to the Model
- **The Trap:** A hook prints a helpful warning via plain stdout (`console.log(...)`) and exits `0`, logs `"nudged: true"`, and the model repeats the mistake immediately.
- **Why It Happens:** Claude Code injects advisories into the model context **only** when formatted inside structured JSON (`hookSpecificOutput.additionalContext` or `decision: "block"` / `permissionDecision: "deny"`).
- **The Fix:** Every hook emits exclusively through typed helpers in [`hooks/lib/io.mjs`](../hooks/lib/io.mjs).

## 11. Short-Lived Statusline Subprocesses Get Reaped by `libuv`
- **The Trap:** Spawning slow HTTP polls or long-running child commands inside the statusline script gets truncated or killed mid-flight, or freezes UI updates.
- **Why It Happens:** Claude Code invokes `statusLine` on tight timeouts and closes pipe handles via `libuv` quickly.
- **The Fix:** [`tools/statusline.mjs`](../tools/statusline.mjs) performs strictly synchronous local JSON cache reads (`atomicWriteJson` no-clobber writebacks, dimming caches `>= 10` minutes old as `~N%`) and leaves slow network polling to out-of-band helpers.

## 12. Byte-Mode Line-Ending Corruption Breaks Windows/Linux Diffs
- **The Trap:** Normalizing `.replace(/\r\n/g, '\n')` blindly before writing a file flips every line ending on CRLF files, producing noisy diffs or failing byte-level checks.
- **Why It Happens:** Mixed cross-platform repositories contain deliberate LF and CRLF files (and UTF-8 BOMs).
- **The Fix:** [`hooks/corpus-cap-guard.mjs`](../hooks/corpus-cap-guard.mjs) preserves BOM and CRLF/LF when simulating sizes, [`tools/mutation-proof/run.mjs`](../tools/mutation-proof/run.mjs) mutates raw buffers byte-for-byte with CR-delta verification, and [`.gitattributes`](../.gitattributes) pins explicit line endings.

## 13. High-Concurrency Hook Spawns Pay `JSON.parse` Tax on Every Payload
- **The Trap:** Running a `PostToolUse` hook across `Read|Grep|Glob|Bash|WebFetch|Agent|mcp__.*` parses multi-megabyte JSON payloads even when 95% of calls return tiny outputs.
- **Why It Happens:** Parsing large `tool_response` JSON strings synchronously on every tool call adds cumulative latency.
- **The Fix:** [`hooks/bulk-result-guard.mjs`](../hooks/bulk-result-guard.mjs) checks `Buffer.byteLength(raw, 'utf8')` *before* calling `JSON.parse`, exiting immediately on sub-threshold payloads.

## 14. Bare `git commit` Sweeps Foreign Staged Files; `-- <path>` Breaks `git rm --cached`
- **The Trap:** Two complementary git hazards hit multi-agent trees: (a) running `git add fileA && git commit -m "..."` sweeps `fileB` already staged by another session; (b) running `git commit -m "..." -- untracked_rm` silently re-adds a file staged with `git rm --cached`.
- **Why It Happens:** `git commit -- <path>` uses `--only` semantics against the working tree, bypassing the staged index deletion.
- **The Fix:** Use `git commit -m "..." -- <paths>` for ordinary edits (and never run `git add -A`), use a normal index commit only after checking `git status` when running `git rm --cached`, and re-read shared files right before editing ([`templates/rules/git-safety.md`](../templates/rules/git-safety.md)).

## 15. Path-Scoped `.claude/rules/` Load on `Read` — Not `Edit`, `Write`, or `Bash`
- **The Trap:** Putting `paths: ["src/**"]` frontmatter in `.claude/rules/api.md` does not inject the rule when Claude edits `src/handler.mjs` directly or updates it via `Bash`.
- **Why It Happens:** Claude Code loads `paths:`-scoped rules when `Read` accesses a matching path, not on direct mutations or shell commands, and `/compact` or `/clear` wipes loaded context.
- **The Fix:** [`hooks/rule-load-guard.mjs`](../hooks/rule-load-guard.mjs) denies edits or matched commands until the session reads the governing rule file, and resets session state on `SessionStart` `compact|clear`.

## 16. `autoCompact` Interruptions Risk Losing Uncommitted Context
- **The Trap:** Relying on automatic compaction to preserve working memory loses nuance, file paths, and un-persisted reasoning across long sessions — or loses state if a session terminates abruptly.
- **Why It Happens:** Compaction summarizes selectively and cannot reconstruct uncommitted state left only in chat.
- **The Fix:** [`hooks/snapshot-memory.mjs`](../hooks/snapshot-memory.mjs) snapshots `memory/` automatically at `PreCompact` and restores a compact index summary at `SessionStart` (`compact`), backed by [`hooks/checkpoint-guard.mjs`](../hooks/checkpoint-guard.mjs).

## 17. Bash Timeouts Background Unbounded Regex Loops Instead of Killing Them
- **The Trap:** Running a regex tool (`grep`, `git grep`, `sed`, `awk`) with huge bounded repeats (`{1000,}`) hits tool timeout and continues chewing memory/CPU in the background.
- **Why It Happens:** Shell command timeouts move timed-out commands into background execution rather than terminating process groups cleanly.
- **The Fix:** Keep pattern quantifiers bounded, avoid nested backtracking regexes in shell invocations, and prefer `rg` with concrete prefixes or fixed strings (`-F`).

## 18. Remote/Headless Sessions Pause Differently Under Usage Limits
- **The Trap:** Interactive terminal sessions pause cleanly for manual resume when rate limits hit, whereas unattended chained or remote sessions can lose in-flight momentum or misinterpret stale usage caches.
- **Why It Happens:** Rate-limit recovery windows behave differently across interactive vs headless execution loops, and statusline caches go stale between polls.
- **The Fix:** [`tools/statusline.mjs`](../tools/statusline.mjs) never clears a `rejected` usage flag on stale `<100%` updates and dims stale caches `>=10m` old, while [`hooks/context-pressure-guard.mjs`](../hooks/context-pressure-guard.mjs) checkpoints chained slices to disk cleanly before exit.
