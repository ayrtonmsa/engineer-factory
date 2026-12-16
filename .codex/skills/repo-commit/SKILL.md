---
name: repo-commit
description: Plan clean, atomic Conventional Commit groups for an Engineer Factory change without staging, committing, or pushing.
---

# Plan commits for Engineer Factory

Inspect the reviewed workspace diff and group files into logical, atomic Conventional Commits (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`).

1. Account for every changed and untracked file in either a commit group or `excluded` with a clear reason.
2. Keep private state (`.data/`), credentials, and local scratch files excluded.
3. Keep implementation changes paired with their behavioral tests and contract docs when they form one atomic unit, or split independent concerns cleanly.
4. Never stage, commit, or push; return the structured plan for human approval.
