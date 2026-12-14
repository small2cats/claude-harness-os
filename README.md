# claude-harness-os

[![CI](https://github.com/small2cats/claude-harness-os/actions/workflows/ci.yml/badge.svg)](https://github.com/small2cats/claude-harness-os/actions/workflows/ci.yml)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](./LICENSE)
[![Node.js >=20](https://img.shields.io/badge/node-%3E%3D20-339933.svg)](https://nodejs.org/)
[![Dependencies: Zero](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](./package.json)
[![Latest Release](https://img.shields.io/github/v/release/small2cats/claude-harness-os)](https://github.com/small2cats/claude-harness-os/releases/latest)

`CLAUDE.md` rules work great in week one. By week three — under long sessions, parallel subagents, `/compact` resets, and overnight runs — markdown instructions get skipped, rules silently contradict each other, subagents quietly downgrade models, and closing word limits push rambling narration into mid-turn tool calls instead.

**`claude-harness-os`** is the missing mechanical control plane for Claude Code: **16 zero-dependency cross-platform Node.js (`>=20` ESM) hooks**, **6 CLI telemetry & self-auditing tools**, a **36-file token-budgeted starter kit**, and a **field manual of 48 production failure modes** distilled across **159 days of production multi-agent software delivery on an enterprise desktop platform**.

![claude-harness-os demo preview](./docs/assets/demo-preview.svg)

---

## 60-Second Quickstart (Zero Dependencies, Offline Demo)

Works identically on **Ubuntu**, **macOS**, and **Windows** with Node.js `>=20` and zero `npm install` packages:

```bash
git clone https://github.com/small2cats/claude-harness-os.git
cd claude-harness-os

# 1. Run the 9-step offline control-plane demo (zero API keys needed)
npm run demo

# 2. Run all unit + E2E tests and audit hook/stream wiring
npm test && npm run check:efficacy

# 3. Install into any project (choose: minimal | solo | team)
node bin/init.mjs --profile solo --target /path/to/your-repo
```

---

## Three-Layer Control Loop

```mermaid
flowchart LR
    A["PreToolUse Prevention<br/>(20 KB read cap, git guard, 2.4 B/tok cap,<br/>rule-load lock, campaign freeze, tier repair)"] --> B["Tool Execution<br/>(Read / Edit / Bash / Agent / MCP)"]
    B --> C["PostToolUse & Stop Measurement<br/>(content journal, max-tail pressure, readability,<br/>mid-turn scatter, saturation, runaway watchdog)"]
    C --> D["CLI Verifiers & Graduation<br/>(check-efficacy, check-graduation,<br/>token-report, mutation-proof)"]
    D -->|"minHits >= 10, 0 FP post-change"| A
```

---

## Prompt-Only Frameworks vs. Mechanically Enforced Control Plane

| Dimension | Prompt-Only Rules (`CLAUDE.md` + Skills) | `claude-harness-os` |
| :--- | :--- | :--- |
| **Oversized Reads & Tool Dumps** | Hopes the model reads `offset`/`limit` advice | Denies `>20 KB` `Read` calls before execution (`bulk-admission-preflight.mjs`) |
| **Mid-Turn Narration & Verbosity** | Limits closing replies while models scatter `248` median words across `6` mid-turn fragments | Audits both closing replies AND full turn transcript excluding thinking blocks |
| **Subagent Model Pins** | `fallbackModel` silently downgraded `2,175` reviews in 3 days | Rewrites judgment seats (`reviewer`, `meta-rca`, `auditor`) back to `opus` via `updatedInput` |
| **Context Window Splits** | In-prompt capacity talk triggers Context Anxiety & early quits | External `message.usage` max-tail supervisor scrubbed against `29` banned terms (`C11`) |
| **Path-Scoped Rules** | Rules behind `paths:` load on `Read` — skipped on direct `Edit`/`Bash` | Blocks mutations until matching scoped rules are read; resets cleanly on `/compact` |
| **Corpus Size Sizing** | Naive `bytes / 4` undercounts dense Markdown by `35–40%` | Enforces exact `2.4` bytes/token projections across `CLAUDE.md` and `.claude/rules/` |
| **Self-Healing & Wire Rot** | Hooks silently orphan, `_comment` keys inside `hooks` drop bindings | `check-efficacy.mjs` catches orphans, missing scripts, nested comments, and unread streams |
| **Test & Guard Proof** | Happy-path tests pass even if the guard check is deleted | 3-arm CRLF byte-exact `mutation-proof/run.mjs` proves tests actually fail when guards break |

---

## 16 Cross-Platform Hooks (`hooks/*.mjs`)

| Lifecycle Event | Hook Script | Responsibility |
| :--- | :--- | :--- |
| `PreToolUse` (`Read`) | [`bulk-admission-preflight.mjs`](./hooks/bulk-admission-preflight.mjs) | Blocks whole-file `Read` over `20 KB` unless targeted (`offset`/`limit`) or binary-exempt |
| `PreToolUse` (`Bash`) | [`destructive-git-guard.mjs`](./hooks/destructive-git-guard.mjs) | Blocks `reset --hard`, `push --force`, `clean -fdx`, `checkout -- .`, `rm -rf /`; exempts `rg`/`sed`/URLs; audited `HARNESS_ALLOW_DESTRUCTIVE=1` |
| `PreToolUse` (`Edit\|Write\|MultiEdit`) | [`corpus-cap-guard.mjs`](./hooks/corpus-cap-guard.mjs) | Enforces `2.4` B/tok caps on `CLAUDE.md`, rules, and descriptions while permitting shrinks |
| `PreToolUse` (`Edit\|Write\|MultiEdit`) | [`campaign-mode-guard.mjs`](./hooks/campaign-mode-guard.mjs) | Freezes non-critical `.claude/`, `hooks/`, `tools/` edits during delivery sprints |
| `PreToolUse` (`Edit\|Write\|MultiEdit\|Bash`) | [`rule-load-guard.mjs`](./hooks/rule-load-guard.mjs) | Requires reading matching `paths:` rules before edits; resets on `compact\|clear` |
| `PreToolUse` (`Agent`) | [`dispatch-delivery-guard.mjs`](./hooks/dispatch-delivery-guard.mjs) | Advises when a named agent prompt lacks an explicit `SendMessage` or output delivery clause |
| `PreToolUse` (`Agent`) | [`judgment-seat-repair.mjs`](./hooks/judgment-seat-repair.mjs) | Repairs restricted/omitted judgment-seat `model` back to `"opus"` via `updatedInput` |
| `PostToolUse` (`Read\|Grep\|...\|mcp__*`) | [`bulk-result-guard.mjs`](./hooks/bulk-result-guard.mjs) | Raw-stdin byte fast-path before `JSON.parse`; enforces single-use `bulk-permits/` |
| `PostToolUse` (`Edit\|Write\|Bash\|Agent`) | [`context-pressure-guard.mjs`](./hooks/context-pressure-guard.mjs) | External chained-slice supervision (`C6` silent under threshold, `C11` zero banned terms) |
| `PostToolUse` (`Edit\|Write\|MultiEdit`) | [`content-journal-hook.mjs`](./hooks/content-journal-hook.mjs) | Lock-free per-session SHA-256 + `HEAD` blob OID logging on configured `hotGlobs` |
| `PreCompact` / `SessionStart` | [`snapshot-memory.mjs`](./hooks/snapshot-memory.mjs) | Creates `memory/.snapshots/`, excludes large logs, prunes `>14d`/`>30`, restores resume index |
| `SessionStart` / `Stop` | [`checkpoint-guard.mjs`](./hooks/checkpoint-guard.mjs) | Warns on stale handoffs vs `git log` (`>4h`); nudges uncheckpointed changes at `Stop` |
| `Stop` / `SubagentStop` | [`saturation-guard.mjs`](./hooks/saturation-guard.mjs) | Detects under-parallelization (`>=12` direct calls) & trivial over-delegation |
| `Stop` | [`chat-readability-guard.mjs`](./hooks/chat-readability-guard.mjs) | Audits word limits, `<=25`-word sentences, and undecodable internal codes (`TASK-42` OK) |
| `Stop` | [`midturn-prose-guard.mjs`](./hooks/midturn-prose-guard.mjs) | Flags `>3` mid-turn fragments or `>120` scattered words (excludes `thinking` blocks) |
| `Stop` | [`runaway-watchdog.mjs`](./hooks/runaway-watchdog.mjs) | Halts open-loop spins (`>120` turns / `>6h`), resetting only when `git HEAD` advances |

Every hook fails open (`exit 0`, zero noise on malformed input) and exposes an instant kill switch (`HARNESS_<HOOK>=0`) plus `off` / `observe` / `enforce` modes in [`harness.config.json`](./harness.config.json).

---

## 6 CLI & Verification Tools (`tools/*.mjs`)

| Tool | Purpose |
| :--- | :--- |
| [`tools/check-efficacy.mjs`](./tools/check-efficacy.mjs) | Verifies zero orphan hooks, zero missing scripts, zero nested `_comment` keys in `settings.json.hooks`, and active stream consumers |
| [`tools/check-graduation.mjs`](./tools/check-graduation.mjs) | Filters JSONL logs strictly after `predicate_changed_at` and gates `observe -> enforce` on `minHits >= 10` with `0` false positives |
| [`tools/token-report.mjs`](./tools/token-report.mjs) | Deduplicates streamed `message.id` rows, computes `P50`/`P90` subagent dispatch setup cost, and flags `>40%` top-tier share |
| [`tools/read-content-journal.mjs`](./tools/read-content-journal.mjs) | Detects silent reverts (`H-A REVERT`), unpersisted hot-file edits (`H-B`), and concurrent collisions (`FAMILY-A`) |
| [`tools/statusline.mjs`](./tools/statusline.mjs) | Atomic no-clobber rate-limit cache writer dimming stale caches `>=10m` old as `~N%` plus pending decision badge |
| [`tools/mutation-proof/run.mjs`](./tools/mutation-proof/run.mjs) | 3-arm byte-exact CRLF mutation prover (`Baseline PASS -> Mutate & FAIL -> SHA-256 Restore & PASS`) |

---

## Progressive Installer Profiles (`bin/init.mjs`)

| Profile | Hooks Wired | Starter Templates Included | Best For |
| :--- | :---: | :--- | :--- |
| **`minimal`** | `4` | `CLAUDE.md`, `readable.md`, 3 core rules, 2 agents (`builder`, `reviewer`), 2 commands, 2 skills | Drop-in safety floor without changing team style |
| **`solo`** | `10` | Adds bulk result, readability, mid-turn, corpus cap, rule-load & content journal + 9 rules, 8 agents, 6 commands, 7 skills | Single-developer high-velocity projects |
| **`team`** | `16` | Full control plane + RBAC (`roles-rbac.md`) + non-blocking feedback capture (`feedback-capture`) + all 8 agents/skills | Multi-session or multi-developer teams |

Existing files are never overwritten unless `--force` is passed, and `bin/init.mjs` automatically runs `check-efficacy.mjs` on the installed directory.

---

## Landmark Documentation Suite (`docs/`)

- **[`docs/FAILURE-MODES.md`](./docs/FAILURE-MODES.md)** — **48 Production Failure Modes of Autonomous Coding Agents** organized into 7 chapters (`Symptom` -> `Field Observation` -> `Why Prose Rules Failed` -> `Mechanical Control + Verification Test`):
  - *`1,466` measured closing turns:* median dropped `345 -> 161` words while **`94%` (`122/130`)** of tool-using turns relocated `248` median words across `6` mid-turn fragments (max `2,304`).
  - *`-73%` dispatch collapse (`9.0 -> 2.40` per session):* upstream system-prompt precedence overriding repository rules with zero errors.
  - *`2,175` silently downgraded reviews:* `fallbackModel` bypassing subagent `model:` pins across 3 days.
  - *`134/136` contract-pinned files & `27` consecutive red nights:* unsatisfiable caps training override conditioning alongside `26` self-renewing deferrals.
  - *`748` failed runs reporting `rc=0` over `11` days:* wrapper exit-code swallowing and `98.9%` self-editing / `~17h` (`~8,329`-turn) runaway spins.
- **[`docs/FIELD-NOTES.md`](./docs/FIELD-NOTES.md)** — 8 deep anonymized empirical case studies unpacking the metrics behind the control loop.
- **[`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md)** — Three-layer control plane, `P90 = 125,502` subagent setup token economics, fresh-context adversarial review topology, and `HARNESS_ROLE=owner|member` RBAC.
- **[`docs/CLAUDE-CODE-GOTCHAS.md`](./docs/CLAUDE-CODE-GOTCHAS.md)** — 18 verified Claude Code runtime & CLI quirks (`2.4` B/tok density, 5-min subagent cache TTL, `settings.json` comment traps, `Read`-only path-rule loading, `--only` pathspec pitfalls, `libuv` statusline reaping).

---

## Ecosystem Companion: `atlassian-mcp-bridge`

Connecting autonomous workflows to Jira or Confluence? Pair `claude-harness-os` with **[`small2cats/atlassian-mcp-bridge`](https://github.com/small2cats/atlassian-mcp-bridge)** — a lightweight local STDIO Node.js MCP server (`13` tools + attachment CLI) featuring lossless ADF-to-Markdown conversion, epic-sync truncation refusal, cheap version-only Confluence staleness probes, read-back verification, and hard read-only mode.

---

## Author & License

Built by **Umer Farooq Baig** ([umer.f@outlook.com](mailto:umer.f@outlook.com) · [GitHub](https://github.com/small2cats) · [LinkedIn](https://www.linkedin.com/in/ufb) · [small2cats.github.io](https://small2cats.github.io)).

Released under the **GNU General Public License v3.0** — see [`LICENSE`](./LICENSE) or download the source release at [`releases/latest`](https://github.com/small2cats/claude-harness-os/releases/latest).
