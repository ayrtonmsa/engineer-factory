---
name: repo-worktree
description: Create and validate linked Git worktrees from main for Engineer Factory activities using native Git.
---

# Engineer Factory worktree procedure

## Mode and base

- Use native Git worktrees without a custom wrapper script; Engineer Factory does not use `scripts/worktree.cjs`, database bootstrap, or ORM codegen.
- Default base branch is `main`. Each new worktree starts from the exact commit SHA resolved from the activity's selected `revision` (typically `main`).
- Place linked worktrees under `<repository>/.worktrees/<slug>`, where `<slug>` is the branch name with `/` replaced by `-`.

## Creation and ownership

- Create one branch per worktree using native Git (`git -c core.hooksPath=/dev/null worktree add -b <branch> -- <path> <sha>`).
- Never reuse or overwrite an existing `.worktrees/<slug>` directory or an existing local/remote branch.
- Keep the principal checkout on the instruction branch; run implementation activities in separate linked worktrees.
- Register an existing worktree only when the operator explicitly selects an existing checkout.
- Preserve partial worktrees (`needs_attention`) for manual inspection and explicit recovery rather than deleting or repurposing them automatically.

## Isolation and validation

- Keep `.data/`, `preservation/`, OAuth credentials, and local project paths out of worktrees and Git.
- Worktree creation does not install dependencies, run tests, or start servers.
- When operator-authorized standalone validation is needed in a worktree (Node.js 24+ and pnpm 12.21.0 or npm), install dependencies explicitly (`pnpm install --frozen-lockfile` or `npm ci`) and run `npm test`.
