---
name: repo-delivery-understanding
description: Produce a concise, evidence-backed delivery explanation for an Engineer Factory change covering behavior, invariants, troubleshooting, and pending validation.
---

# Explain an Engineer Factory delivery

Inspect the final diff and authoritative sources (`AGENTS.md`, `docs/API_CONTRACT.md`, `src/`, `public/`, `tests/`).

Return the structured `understanding` report with exact file paths and symbols covering:
- **objective:** what operator or contributor problem was solved;
- **changes:** exact modified modules, commands, and UI controls;
- **decisions:** key architectural tradeoffs and why existing boundaries were preserved;
- **flow:** step-by-step execution path from UI/CLI command to persisted state;
- **troubleshooting:** where to inspect events, digests, or tests if behavior diverges;
- **validation:** distinguish what was statically verified vs what still requires operator execution (`pnpm test`, `node scripts/http-smoke.mjs`, live provider checks);
- **risks & questions:** residual edge cases or maintenance notes.
