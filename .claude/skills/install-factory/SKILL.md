---
name: install-factory
description: Guided interactive setup for Engineer Factory — detects the operator's already-connected primary worker, checks prerequisites, starts the local dashboard, and walks through a 60-second read-only PR review or full project setup.
---

# Install Engineer Factory

Guide the operator through starting **Engineer Factory** safely on their local machine using their **already-connected primary coding worker** (defaulting to **Codex** when available, while supporting **Gemini (`agy`)**, **Claude Code**, and **OpenAI-compatible / Ollama**). Never modify target repositories, run target project tests, or expose credential contents without explicit operator confirmation.

## 1. Intake (read-only checks & primary worker detection)

Before changing anything, inspect the local environment and detect which worker(s) the operator already has installed and signed in (existence checks only — **never read or print credential files or tokens**):

1. **OS & Isolation:** Check `uname -s` and `command -v bwrap`. Linux is validated; Windows WSL 2 and macOS Linux VM steps live in `docs/VALIDATION.md#platform-setup`.
2. **Runtime:** Check `node -v` (requires Node.js 24+), `git --version`, and `pnpm -v` (or `npm -v`).
3. **Detect connected workers (primary + optional secondary/local):**
   - **Codex (primary/default — validated in live usage):** bundled via `@openai/codex-sdk` on normal `pnpm install` / `npm ci`; check `command -v codex` and whether `~/.codex/auth.json` exists (`test -f ~/.codex/auth.json`, never print its contents).
   - **Gemini (`agy` / Google Antigravity — validated in live usage):** check `command -v agy`.
   - **Claude Code (validated in live usage):** check `command -v claude` and `test -f ~/.claude/.credentials.json` (never print contents).
   - **OpenAI-compatible (Ollama / vLLM — partially validated live on local Ollama for `readiness`, structured `test-triage`, and read-only `question`; heavier `plan`/`execute`/`code-review` flows are recommended on Codex/Gemini or larger-context models):** check whether local Ollama responds (`curl -sf http://127.0.0.1:11434/v1/models`) or whether `ENGINEER_FACTORY_OPENAI_BASE_URL` and `ENGINEER_FACTORY_OPENAI_MODEL` are set.
4. **Optional connectors:** Check `command -v gh` (GitHub CLI) and ask whether the operator also wants Jira MCP or Linear MCP connectors.

Present a concise readiness table highlighting the **detected primary worker** (preferring the operator's active/signed-in worker, with Codex as default when multiple are available), and wait for the operator to confirm the primary worker (plus any secondary/local stage workers) before installing.

## 2. Install dependencies for the chosen worker and start the dashboard

Once confirmed:

1. Install dependencies tailored to the chosen primary worker:
   - **Codex as primary (recommended / full multi-provider install):** `pnpm install --frozen-lockfile` (or `npm ci`) — installs `@openai/codex-sdk` and supports Codex, Gemini (`agy`), Claude Code, and OpenAI-compatible endpoints.
   - **Gemini-only, Claude-only, or OpenAI-compatible-only install (skipping Codex SDK):** `npm ci --omit=optional`.
2. Start the local control plane (`127.0.0.1:4328` by default, private state in `.data/`):
   ```sh
   pnpm start
   ```
   (or `npm start`, optionally setting `ENGINEER_FACTORY_PORT` and `ENGINEER_FACTORY_DATA`).
3. Verify health from a second shell without making any model calls:
   ```sh
   node scripts/http-smoke.mjs
   ```
4. Check real local readiness through the application boundary (zero secrets exposed):
   ```sh
   node factory/cli.mjs local.inspect
   node factory/cli.mjs factory.providers
   ```
5. Save the operator's confirmed **primary worker** through the dashboard (**Conexões** / **Connections**) or via CLI (using `codex`, `gemini`, `claude`, or `openai-compatible` as confirmed):
   ```sh
   node factory/cli.mjs factory.provider '{"provider":"codex"}'
   ```
   - If the operator uses **Codex** or **GitHub CLI** and wants to adopt their existing local login, guide them through **Connections → Inspect local integrations** (or `local.inspect` → `local.select` with the displayed digest).
   - If local Ollama / OpenAI-compatible is available, optionally save `factory.openai-compatible` so lightweight stages (such as `test-triage`, `simplify`, or `draft-pr`) can run locally without consuming subscription tokens while keeping the primary worker for `plan`, `execute`, and `review`.

## 3. Choose the fastest first run

Offer the operator two clear starting paths:

- **Option A — 60-second Read-Only PR Review (zero changes to your repo):**
  1. Ask for the local Git checkout path of the repository to review and the GitHub PR link (or two local Git refs under **Reviews da Factory** / **Factory Reviews**).
  2. Register the project read-only without mutating files.
  3. Start **Revisar** (or a bounded Git comparison), review the displayed snapshot packet, and inspect the consolidated report or exported HTML (`PT-BR` or `EN`). Nothing is written to the repo or posted to GitHub.
- **Option B — Configure one or more existing or new projects end-to-end:**
  1. Ask which local Git checkout paths the operator wants to register (each must have at least one commit).
  2. Inspect each repository **read-only** (`AGENTS.md`, skills under `.codex/skills/`, `.claude/skills/`, `.agents/skills/`, `.gemini/skills/`, and `skills/`, `scripts/worktree.cjs`, `package.json` / `pom.xml` / `pyproject.toml`, and unit vs integration test suites) without running target project tests or modifying files.
  3. If the repository already has `AGENTS.md` and skills on a branch, guide the operator through **Projects → Add project → Check branch (`Conferir branch`) → Register project**, hook approval if present, and **Projects → Skills & flows** to bind existing skills to standard stages (`project.bind-skill`) or compose project custom activities (`project.custom-activities`).
  4. If it is the first time preparing the repo for Factory, use **Prepare this repository for Factory** (`Preparar este repositório para a Factory`), let the operator inspect and approve the proposed `AGENTS.md` / docs (`docs/ARCHITECTURE.md`, `docs/TESTING.md`, etc.) / skills digest, and commit through the project's normal Git workflow.
  5. If the repository has unit or integration test suites, propose explicit `project.test-recipes` (`isolated` in `bwrap` and/or `integration` requiring explicit operator confirmation of Docker/DB services) and wait for the operator's approval before saving via `node factory/cli.mjs project.test-recipes`.

## Guardrails

- Never copy OAuth credentials, tokens, or `.data/` state into Git, and never print secret file contents.
- Never bypass human approval of plans, digests, or project hook packages.
- Report real-provider validation honestly: **Codex** (primary), **Gemini (`agy`)** and **Claude Code** are validated in live usage; **OpenAI-compatible (Ollama)** is partially validated live (`readiness`, structured `test-triage`, and read-only `question` on `qwen2.5-coder:7b`, while heavier `plan`/`execute`/`code-review` flows are recommended on Codex/Gemini or larger-context models).
