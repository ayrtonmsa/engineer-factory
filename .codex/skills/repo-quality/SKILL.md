---
name: repo-quality
description: Perform an objective quality audit of an Engineer Factory change against AGENTS.md, docs/API_CONTRACT.md, security boundaries, and behavioral tests.
---

# Quality audit for Engineer Factory

Audit the current diff against `AGENTS.md`, `docs/API_CONTRACT.md`, and `docs/OPERATIONS.md`.

1. Verify every changed file has explicit `coverage` with observed behavior, source/test evidence, or exact gaps.
2. Check core invariants:
   - **Scope & architecture:** no target-project ORM/framework coupling, no fallback to target worktree instructions.
   - **Security:** no credential leaks in overview/logs/UI, no shell string interpolation, `safePath` on user-supplied paths, strict digest binding on approvals.
   - **Contracts:** `src/application.mjs` command inputs/outputs match `docs/API_CONTRACT.md` and preserve legacy stored records.
   - **Tests:** behavioral tests with `makeSut` protect every material state transition and rejection path; flag unrun `pnpm test` / `node scripts/http-smoke.mjs` as `validationGaps` (never claim tests ran).
   - **Locale:** source/docs in English; UI changes keep `PT-BR` default and `EN` translations in `public/app.js`.
3. Separate PR-introduced defects (`must_fix_in_scope`) from preexisting technical debt (`optional`).
