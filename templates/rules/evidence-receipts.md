# Evidence Receipts — Verify Negative and Pre-Escalation Claims

Never escalate a question or assert that something does not exist in the codebase without an inline verification receipt.

## Pre-Escalation Research Receipt

Before routing a question to a human or declaring a missing capability, confirm and cite:

1. **Local files checked** (exact paths searched or sliced).
2. **Issue/documentation searches run** (queries or page IDs, if external tools are connected).
3. **Exact gap remaining** after those checks.

If you cannot populate these fields, run the investigation first.

## Negative-Evidence Receipt ("X Does Not Exist")

Any load-bearing negative claim ("unused", "not wired anywhere", "missing handler") must state inline:

- **Sources checked** (named directories, manifests, or config files).
- **Method** (`rg` stem search, file enumeration, runtime probe) + **date**.
- **Scope & stem searched** (search the root noun and case variants, not just one exact camelCase spelling).

Without a receipt, mark the claim explicitly as `UNRECEIPTED — provisional`.

## Probe Adequacy

- Your probe must be capable of finding the target and distinguishing *absent* from *broken probe*.
- **Syntactic AST / code-graph tools are navigation aids, never absence oracles.** Shell scripts, hook commands, dynamic imports, and config strings often hide outside static AST edges. Confirm absence with text search (`rg`) and semantic or runtime checks.
- For dead-code claims on dynamically dispatched symbols (reflection, event matchers, config registries), verify the dispatch table before deleting.
