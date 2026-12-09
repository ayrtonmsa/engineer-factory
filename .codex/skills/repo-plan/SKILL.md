---
name: repo-plan
description: Plan bounded, product-independent changes for Engineer Factory grounded in AGENTS.md, docs/API_CONTRACT.md, and existing src/ and tests/ precedents.
---

# Plan an Engineer Factory change

Follow `AGENTS.md` and `docs/API_CONTRACT.md` as the authoritative product rules.

1. Inspect the exact owning modules under `src/`, `factory/`, `public/`, and `tests/` before listing candidate paths.
2. Preserve core product invariants:
   - Keep Engineer Factory independent of any target project's ORM, framework, or validation rules.
   - Keep model stages read-only; all file writes belong to the proposal application boundary with digest-bound human approval.
   - Route CLI, browser, and agent actions through `src/application.mjs`.
   - Keep source and docs in English, and maintain bilingual `PT-BR` / `EN` support in `public/app.js` (defaulting to `PT-BR`).
   - Never expose credentials, OAuth tokens, `.data/` state, or local machine paths.
3. For every planned write path, cite an existing file precedent in `patternChecks` (or classify a `boundary_change` with affected consumers).
4. Include behavioral tests with `makeSut` in `tests/` for state transitions, stale digests, filesystem boundaries, or recovery paths.
5. Check `docs/API_CONTRACT.md`, `docs/OPERATIONS.md`, `docs/HOW_TO_USE.md`, and `README.md` for documentation impact.
