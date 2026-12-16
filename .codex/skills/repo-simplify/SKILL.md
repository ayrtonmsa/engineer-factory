---
name: repo-simplify
description: Assess an approved Engineer Factory diff for behavior-preserving simplifications without changing contracts, safety gates, or unrelated files.
---

# Simplify an Engineer Factory diff

Follow `AGENTS.md` and inspect only the approved diff and its direct callers.

1. Look for duplicated helpers, dead branches, unclear names, or redundant checks introduced in the changed files.
2. Never remove or weaken digest checks, `safePath` checks, read-only model boundaries, credential redaction, or backwards-compatibility paths for legacy state.
3. Propose only small, behavior-preserving edits within approved paths; if no simplification is warranted, return zero proposals and explain why in `summary`.
