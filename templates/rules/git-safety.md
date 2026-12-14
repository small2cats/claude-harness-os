# Git Safety — Scoped Commits, Exit Checks & Shared-Tree Hygiene

Multi-agent and concurrent sessions fail most silently at `git` boundaries. Protect worktrees mechanically and verify every state-changing git command.

## Scoped Staging & Pathspec Commits

1. **Check status first:** Run `git status` before staging so you never inherit unrelated working-tree changes.
2. **Never run blind `git add -A` or bare `git commit` on shared trees:** Stage only files you touched and commit with an explicit pathspec:
   ```bash
   git commit -m "Fix retry timeout handling" -- src/retry.mjs tests/retry.test.mjs
   ```
3. **Two known `git commit -- <path>` traps:**
   - **De-tracking (`git rm --cached`):** Committing with `-- <path>` uses `--only` semantics against the working tree and silently re-adds an existing file you staged for untracking. Use a regular index commit (`git commit -m "..."`) after verifying `git status` when removing tracked files.
   - **Same-file concurrency:** Pathspec commits isolate *files*, not two agents editing the *same* file. Re-read shared files immediately before writing and assert untouched sections remain intact.

## Exit Codes, Destructive Ops & Credentials

- **Verify git postconditions:** Check every `git` exit code and inspect `git status` after `merge --abort`, `rebase --abort`, or `stash pop` before reporting the tree clean.
- **High-blast commands blocked:** `hooks/destructive-git-guard.mjs` blocks `git reset --hard`, `git push --force`, `git clean -fdx`, `git checkout -- .`, and `rm -rf /` unless explicitly bypassed with `HARNESS_ALLOW_DESTRUCTIVE=1` (logged to audit trail).
- **Prefer `Edit` over `Write` on existing files:** `Write` overwrites blindly; `Edit` fails loudly if concurrent changes shifted the target text.
- **Zero credentials:** Never stage `.env*`, `*.pem`, `*secret*`, or local runbooks (`How to run.txt`).
