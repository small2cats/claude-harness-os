---
name: context-loading-gate
description: Enforce path-scoped rule reading and pre-read bulk admission discipline before editing protected surfaces or large files.
---

# Context Loading Gate

Claude Code loads `paths:`-scoped rules on `Read` — not automatically on `Edit`, `Write`, `Bash`, or MCP calls.

## Required Steps Before Mutating Protected Targets

1. **Check Applicable Scoped Rules:** Before editing files governed by `.claude/rules/*.md` with `paths:` frontmatter, `Read` the matching rule file in the current session (and re-read after `/compact` or `/clear`). `hooks/rule-load-guard.mjs` blocks edits until this read is recorded.
2. **Respect `20 KB` Admission Limits:** Never `Read` whole files exceeding `20 KB` (`hooks/bulk-admission-preflight.mjs`) for lookup questions. Use `rg` first and read targeted `offset`/`limit` slices, or dispatch a read-only `researcher`.
3. **Issue Tracker Sync Discipline:** When using an external issue bridge (such as [`atlassian-mcp-bridge`](https://github.com/small2cats/atlassian-mcp-bridge)), summarize large payloads inside a worker or sync pages selectively instead of pulling raw JSON blobs into main context.
4. **Honor One-Use Permits Cleanly:** Only request an edit-target bypass when editing a specific large file directly, never to ingest reference docs inline.
