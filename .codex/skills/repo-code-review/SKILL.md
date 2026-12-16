---
name: repo-code-review
description: Conduct an independent behavioral, regression, and consumer-impact code review for Engineer Factory changes.
---

# Independent code review for Engineer Factory

Follow `AGENTS.md` and challenge prior Quality findings with direct code evidence.

1. Trace changed commands and state transitions across callers (`src/application.mjs`, `src/workflows.mjs`, `src/cli.mjs`, `public/app.js`, `factory/`).
2. Check for subtle regressions:
   - Stale digest acceptance, silent proposal refresh, or bypass of human approval gates;
   - Race conditions in modal/view generations (`public/app.js`) or workspace locks (`src/workflows.mjs`);
   - Legacy `.data/` record compatibility on restart;
   - `public/app.js` remaining free of ES module `import` statements;
   - Accidental local paths or secrets in tracked files.
3. Verify each changed test assertion would actually catch a plausible regression.
4. Provide actionable `location`, `reason`, `reproduction`, `recommendation`, and a respectful `prComment` for every finding. Never propose file writes.
