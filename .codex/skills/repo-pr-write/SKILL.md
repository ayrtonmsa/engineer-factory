---
name: repo-pr-write
description: Draft a clear, evidence-backed GitHub PR title and description for Engineer Factory contributions including test and Factory metric sections.
---

# Draft an Engineer Factory PR

Inspect the committed branch diff, task context, and recorded evidence. Never publish or claim unrun validation passed.

Produce `pullRequest.title` (concise Conventional Commit style) and `pullRequest.body` with:
1. **Summary:** what changed and why.
2. **Behavior & Boundaries:** key state transitions, digest/approval invariants, and backwards compatibility preserved.
3. **Validation Evidence:** exact status of `pnpm test` (`makeSut` behavioral tests added/updated), `node scripts/http-smoke.mjs`, and any live provider check (marking unrun checks explicitly as pending).
4. **Engineer Factory Metrics:** activity stages run, duration/usage highlights from `task.inspect`, consolidated Quality / Code Review verdict, and before/after `product.improvements` signals when applicable.
