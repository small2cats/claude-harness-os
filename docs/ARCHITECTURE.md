# Control-Plane Architecture

`claude-harness-os` separates **policy prose** (`.claude/rules/`, `CLAUDE.md`) from **mechanical enforcement** (`hooks/*.mjs`, `tools/*.mjs`). Markdown tells the agent what good looks like; Node.js hooks bound every file read, edit, agent dispatch, git command, and turn boundary cross-platform across Linux, macOS, and Windows.

---

## 1. Three-Layer Control Plane

```mermaid
flowchart TD
    A["PreToolUse Prevention<br/>(bulk-admission, destructive-git, corpus-cap,<br/>rule-load, campaign-mode, judgment-seat-repair)"] --> B["Tool Execution<br/>(Read / Edit / Write / Bash / Agent / MCP)"]
    B --> C["PostToolUse Measurement<br/>(rule-load record, bulk-result,<br/>context-pressure, content-journal)"]
    C --> D["Stop & Lifecycle Gates<br/>(saturation, chat-readability, midturn-prose,<br/>checkpoint-guard, runaway-watchdog, snapshot-memory)"]
    D --> E["JSONL Telemetry Streams<br/>(HARNESS_STATE_DIR/*.jsonl + _closeouts/)"]
    E --> F["CLI Verifiers & Graduation<br/>(check-efficacy, check-graduation,<br/>token-report, read-content-journal, mutation-proof)"]
    F -->|"minHits >= 10, 0 FP after predicate_changed_at"| A
```

### Layer 1: `PreToolUse` Prevention (Before Waste or Damage Happens)
Hooks intercept dangerous or expensive actions *before* tokens burn or files get wiped:
- [`hooks/bulk-admission-preflight.mjs`](../hooks/bulk-admission-preflight.mjs): Blocks raw `Read` calls over `20 KB` unless targeted (`offset`/`limit`) or binary-exempt.
- [`hooks/destructive-git-guard.mjs`](../hooks/destructive-git-guard.mjs): Denies high-blast commands (`git reset --hard`, `git push --force`, `git clean -fdx`, `git checkout -- .`, `rm -rf /`) while allowing safe `rg`/`sed`/URL strings and explicit `HARNESS_ALLOW_DESTRUCTIVE=1` audited overrides.
- [`hooks/corpus-cap-guard.mjs`](../hooks/corpus-cap-guard.mjs): Projects exact post-edit byte deltas at `2.4` bytes/token and blocks expanding `CLAUDE.md` or `.claude/rules/*.md` past configured token caps while permitting shrinks.
- [`hooks/rule-load-guard.mjs`](../hooks/rule-load-guard.mjs): Blocks edits to path-scoped code until matching `.claude/rules/*.md` files have been `Read` in the active context (and resets cleanly on `compact|clear`).
- [`hooks/campaign-mode-guard.mjs`](../hooks/campaign-mode-guard.mjs): Freezes non-critical `.claude/`, `hooks/`, and `tools/` self-edits during active delivery sprints.
- [`hooks/judgment-seat-repair.mjs`](../hooks/judgment-seat-repair.mjs): Rewrites omitted or fallback-downgraded `model:` parameters on judgment-seat `Agent` calls back to `"opus"` via `hookSpecificOutput.updatedInput`.
- [`hooks/dispatch-delivery-guard.mjs`](../hooks/dispatch-delivery-guard.mjs): Advises when a named worker dispatch omits an explicit delivery clause.

### Layer 2: `PostToolUse` & `Stop` Measurement
After tools run or turns end, hooks record exact facts without guessing:
- [`hooks/content-journal-hook.mjs`](../hooks/content-journal-hook.mjs): Appends lock-free per-session SHA-256 and git blob OID receipts for hot files.
- [`hooks/context-pressure-guard.mjs`](../hooks/context-pressure-guard.mjs): Supervises chained runs using real `message.usage` max-tail tokens without injecting banned capacity terms (`C6` + `C11`).
- [`hooks/bulk-result-guard.mjs`](../hooks/bulk-result-guard.mjs): Uses a raw-stdin byte-length fast path before calling `JSON.parse`, consuming single-use `bulk-permits/` tokens cleanly.
- [`hooks/saturation-guard.mjs`](../hooks/saturation-guard.mjs), [`hooks/chat-readability-guard.mjs`](../hooks/chat-readability-guard.mjs), [`hooks/midturn-prose-guard.mjs`](../hooks/midturn-prose-guard.mjs), [`hooks/checkpoint-guard.mjs`](../hooks/checkpoint-guard.mjs), [`hooks/runaway-watchdog.mjs`](../hooks/runaway-watchdog.mjs), and [`hooks/snapshot-memory.mjs`](../hooks/snapshot-memory.mjs) enforce turn-end discipline, continuous handoffs, pre-compaction backups, and commit-gated loop limits.

### Layer 3: Observe-to-Enforce Graduation
New heuristics should never start as blocking gates on day one — false positives train users to set `HARNESS_*=0` kill switches.
- Every hook supports `off` / `observe` / `enforce` in [`harness.config.json`](../harness.config.json) (overridable via `HARNESS_<HOOK>_MODE` or `HARNESS_<HOOK>=0`).
- [`tools/check-graduation.mjs`](../tools/check-graduation.mjs) filters each hook's JSONL log strictly after `predicate_changed_at` (so old rule versions never inflate hit counts) and requires `minHits` (`10`) with **`0` false positives** before reporting `READY-FOR-REVIEW`.

---

## 2. Self-Auditing Efficacy & Mutation Proof

A control plane can rot just like code. Two tools audit the harness itself:

1. **[`tools/check-efficacy.mjs`](../tools/check-efficacy.mjs)** enforces four invariants on any repo root or installed target:
   - **Zero orphan hooks:** Every `hooks/*.mjs` file on disk is wired inside `.claude/settings.json`.
   - **Zero missing scripts:** Every `hooks/*.mjs` command referenced in `.claude/settings.json` exists on disk.
   - **Zero nested comment traps:** Rejects `_comment` or unknown non-event keys nested inside `settings.json.hooks` or matcher blocks (which cause Claude Code to drop hook bindings silently).
   - **100% stream coverage:** Every entry in `harness.config.json` `streams` resolves to an existing `consumer` script.

2. **[`tools/mutation-proof/run.mjs`](../tools/mutation-proof/run.mjs)** guarantees unit tests actually catch broken guards via a **3-arm CRLF byte-exact proof**:
   - **Arm 1:** Run the baseline test command -> must exit `0`.
   - **Arm 2:** Apply a single-match literal byte mutation (`needle -> replacement`, adapting LF/CRLF automatically without touching bytes outside the matched span) and run tests -> must exit non-zero (`CAUGHT`).
   - **Arm 3:** Restore the exact original buffer in `finally`, assert `SHA-256` byte identity, and re-run tests -> must exit `0`.

---

## 3. Conductor Doctrine & Token Economics

Measured across production transcripts (`317+` sessions):
- **Subagent cold-start overhead:** `P90 = 125,502` setup tokens (`input_tokens + cache_creation_input_tokens`) per fresh dispatch, because each worker pays the prompt prefix cost once.
- **Prompt-cache TTL asymmetry:** Main threads hold ~1-hour prompt-cache lifetimes while subagents expire after ~5 minutes. Continuing an active implementation worker via `SendMessage` within 5 minutes reuses its warm prefix; cold-starting fresh subagents for trivial lookups wastes setup tokens.
- **Pre-tiering waste:** Without explicit seat separation, **`71.4%`** of total tokens burned on the top reasoning tier (`opus`). Routing mechanical implementation and read-only research (`builder`, `researcher`, `orchestrator`) to `sonnet` while reserving `opus` strictly for judgment seats (`reviewer`, `auditor`, `spec-writer`, `meta-rca`, `evolver`) cuts top-tier spend dramatically while protecting review quality via [`hooks/judgment-seat-repair.mjs`](../hooks/judgment-seat-repair.mjs).
- **Dense Markdown sizing (`2.4` bytes/token):** Naive `bytes / 4` estimators undercount structured Markdown rules and tables by **`35–40%`**. [`hooks/corpus-cap-guard.mjs`](../hooks/corpus-cap-guard.mjs) uses `2.4` bytes/token directly from `harness.config.json`.

[`tools/token-report.mjs`](../tools/token-report.mjs) calculates exact per-model token totals (deduplicating streamed `message.id` chunks), flags `>40%` top-tier concentration, and computes `P50`/`P90` subagent dispatch break-even costs across local session transcripts.

---

## 4. Adversarial Fresh-Context Verification Topology

| Stage | Seat / Model | Context Rule | Purpose |
| :--- | :--- | :--- | :--- |
| **1. Design / Spec** | `spec-writer` (`opus`) / Main | Shared or clean | Authors `AC-*` criteria, boundaries, and negative controls |
| **2. Research** | `researcher` (`sonnet`) | Reusable within 5m | Synthesizes `>20 KB` files into `<=2 KB` cited distillates |
| **3. Implementation** | `builder` (`sonnet`) | **Continue via `SendMessage`** | Implements scoped globs and runs local tests |
| **4. Code Review** | `reviewer` (`opus`) | **Fresh context mandatory** | Adversarial diff + negative-control + concurrency check |
| **5. Root Cause** | `meta-rca` (`opus`) | **Fresh context mandatory** | Finds why gates missed a defect and specs mechanical fix |
| **6. Control Audit** | `auditor` (`opus`) + `check-efficacy` | Fresh or CLI | Verifies `AC-*` joins, wired hooks, and stream consumers |

Never let the same worker context that wrote code certify its own completeness.

---

## 5. Starter Profiles, RBAC & Issue-Tracker Integration

[`bin/init.mjs`](../bin/init.mjs) installs one of three progressive profiles into any target repository and runs `check-efficacy.mjs` automatically:

- **`minimal` (`4` hooks):** `bulk-admission-preflight`, `destructive-git-guard`, `checkpoint-guard`, `snapshot-memory` + 3 core rules + 2 agents + 2 commands + 2 skills.
- **`solo` (`10` hooks):** Adds `bulk-result-guard`, `chat-readability-guard`, `midturn-prose-guard`, `corpus-cap-guard`, `rule-load-guard`, `content-journal-hook` + 9 rules + 8 agents + 6 commands + 7 skills.
- **`team` (`16` hooks):** Adds `context-pressure-guard`, `saturation-guard`, `dispatch-delivery-guard`, `judgment-seat-repair`, `campaign-mode-guard`, `runaway-watchdog` + all 10 rules (including `roles-rbac.md`) + 8 agents + 6 commands + 8 skills (including `feedback-capture`).

### Owner vs. Member RBAC (`HARNESS_ROLE`)
In multi-developer teams ([`templates/rules/roles-rbac.md`](../templates/rules/roles-rbac.md)):
- **`HARNESS_ROLE=owner` (default):** Full edit access to `.claude/`, `hooks/`, `harness.config.json`, graduation ratifications, and feedback triage.
- **`HARNESS_ROLE=member`:** Distributed control-plane files stay read-only; harness bugs, false positives, or owner questions write cleanly into a non-blocking feedback outbox ([`templates/skills/feedback-capture/SKILL.md`](../templates/skills/feedback-capture/SKILL.md)) while the member continues on safe reversible defaults.

### Optional Issue-Tracker Companion
For teams connecting Jira and Confluence workflows, pair `claude-harness-os` with [`small2cats/atlassian-mcp-bridge`](https://github.com/small2cats/atlassian-mcp-bridge) — a lightweight local STDIO MCP server providing ADF-to-Markdown conversion, truncation refusal on bulk epic syncs, cheap version-only Confluence staleness checks, post-write read-back verification, and an optional hard read-only mode.
