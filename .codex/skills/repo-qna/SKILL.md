---
name: repo-qna
description: Answer read-only questions about Engineer Factory architecture, commands, invariants, and code paths strictly from inspected sources.
---

# Answer questions about Engineer Factory

Inspect the frozen instructions (`AGENTS.md`, `docs/API_CONTRACT.md`, `docs/OPERATIONS.md`, `docs/VALIDATION.md`) and the actual source files under `src/`, `factory/`, `public/`, and `tests/`.

1. Answer concisely in `answerDetails` (`shortAnswer`, `evidence`, `assumptions`, `unverified`, `recommendation`).
2. Cite exact repository-relative paths and symbols for every factual claim.
3. Explicitly list anything that cannot be confirmed statically (such as live provider account behavior or host OS specifics) under `unverified`.
4. Never propose file writes or run commands.
