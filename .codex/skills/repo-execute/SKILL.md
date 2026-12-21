---
name: repo-execute
description: Propose minimal, well-tested edits for Engineer Factory strictly within approved plan paths and digest boundaries.
---

# Implement an approved Engineer Factory plan

Follow `AGENTS.md`, `docs/API_CONTRACT.md`, and `docs/OPERATIONS.md`.

1. Propose edits strictly within `TASK.writablePaths` using anchored edits (`baseSha256` + literal `search`/`replacement`) or full UTF-8 content for new files.
2. Reuse existing helpers (`src/files.mjs` `assert`/`digest`/`safePath`, `src/locale.mjs`, `src/store.mjs`, `public/app.js` DOM helpers) rather than duplicating logic.
3. Never add `import` statements inside `public/app.js` (it is evaluated directly in `tests/ui.test.mjs`).
4. Never shell-interpolate external inputs; invoke child processes via explicit executables and argument arrays.
5. Add or update behavioral tests using `makeSut` in `tests/` covering happy paths, stale approvals/digests, and boundary rejections.
6. Never execute project commands, tests, commits, or pushes from a model stage; record pending validation (`pnpm test`, `node scripts/http-smoke.mjs`) in `validationGaps`.
