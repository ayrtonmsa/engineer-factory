---
name: install-factory
description: Set up Engineer Factory through the local assistant connection, verify project skills and subscription readiness, or guide a source installation.
---

# Install Engineer Factory

Use the operator's chosen chat client independently of the worker for each stage. Never modify target repositories, run project tests, post to a remote or consume a model call during setup.

## Desktop or connected assistant

1. If `factory_onboard` is available, call it first. Reuse this connection and the selected service. For a project-only connection with `factory_activities` but no onboarding tool, keep that scope intact. Do not create another service or request its token.
2. On Ubuntu amd64 verify the published SHA-256, then choose **Open With → App Center** for the first installation. For upgrades finish activities, disable policies, close MCP clients, stop the user service and back up its private state as described in the README Ubuntu Desktop guide. If App Center says Installed for a newer file, open it with GDebi and let the operator authenticate locally. Confirm the installed version with `dpkg-query -W engineer-factory` before claiming success. Recheck projects, grants and stage routing. Open **Engineer Factory** and select **Connect assistant** on first use, or **Connect or manage assistants** later. Do not run the package alongside a pilot sharing its directory. The desktop package includes the runtime. No developer checkout or dashboard is required.
3. Let the operator choose an installed Codex, Claude Code or agy CLI for user-level MCP registration. Claude also supports a dedicated plugin launcher. OpenBot and other manual clients use the displayed stdio name and command without arguments. Reopen the chosen client and verify `factory_onboard`. If missing, use **Test and repair**. A successful local probe alone does not verify the chat client.
4. Offer `factory_setup` to choose language, subscriptions, GitHub, optional Jira, notifications and conduct. Keep sign-in local. Use `factory_register_batch` for multiple folders and review each instruction source. Offer `factory_select` to share an existing project, including the Factory itself. Use `factory_register` with the chosen absolute Git path and optional external instruction root for a new project. Omit both fields only for a requested private example. Sharing includes activity history and reports. Never initialize Git in a user folder as a workaround.
5. Check `factory_catalog` and report missing skills. Use `factory_subscription` for the requested worker. For login, request `factory_configure` with the project ID and section `account`. Let the operator complete the official flow. Keep existing routing unless the operator explicitly requests a change. Use `factory_provider` for persistent defaults and `factory_flow` for a reusable revision.
6. Stop after setup. Only on a separate activity request, agree on the source, per-stage workers, permitted data and call limits. Review the suggested caps of three calls for read-only reviews and eighteen calls with three correction rounds for implementations. A single-worker Quality and Review run requires two calls. Use `factory_review_batch` for grouped reviews and `pr-fix` for selected feedback. Check `factory_inbox` for decisions. Use `factory_create` with `draftOnly` true for a draft. Confirm the local previews separately. Never retry on timeout. Check `factory_activities` first. Use `factory_progress` and `factory_report` with the authorized project and activity IDs.

Use the remaining steps only for a requested source installation or dashboard workflow.

For GitHub and Jira, request `factory_configure` with section `connections` for a shared project. Leave account approval, device sign-in and site selection to the operator in the trusted local UI. Never request credentials or codes in chat.

## 1. Intake (read-only checks & primary worker detection)

Before changing anything, inspect the local environment and detect which worker(s) the operator already has installed and signed in (existence checks only — **never read or print credential files or tokens**):

1. **OS & Isolation:** Check `uname -s` and `command -v bwrap`. Linux is validated; Windows WSL 2 and macOS Linux VM steps live in `docs/VALIDATION.md#platform-setup`.
2. **Runtime:** Check `node -v` (requires Node.js 24+), `git --version`, and `pnpm -v` (or `npm -v`).
3. **Detect connected workers (primary + optional secondary/local):**
   - **Codex (primary/default — validated in live usage):** bundled via `@openai/codex-sdk` on normal `pnpm install` / `npm ci`; check `command -v codex` and whether `~/.codex/auth.json` exists (`test -f ~/.codex/auth.json`, never print its contents).
     In the desktop launcher use **Connect or check subscription** to select an existing local ChatGPT login. Check service readiness with `node factory/cli.mjs factory.subscription-status provider.json` where the file contains `{"provider":"codex"}`. This checks the service account without invoking a model. Require explicit included usage and zero available credit balance. Ask the operator to verify that automatic reload is off or unavailable before a subscription-only trial.
   - **Gemini (`agy` / Google Antigravity — validated in live usage):** check `command -v agy`.
   - **Claude Code (validated in live usage):** check `command -v claude` and `test -f ~/.claude/.credentials.json` (never print contents).
   - **OpenAI-compatible (Ollama / vLLM — partially validated live on local Ollama for `readiness`, structured `test-triage`, and read-only `question`; heavier `plan`/`execute`/`code-review` flows are recommended on Codex/Gemini or larger-context models):** check whether local Ollama responds (`curl -sf http://127.0.0.1:11434/v1/models`) or whether `ENGINEER_FACTORY_OPENAI_BASE_URL` and `ENGINEER_FACTORY_OPENAI_MODEL` are set.
4. **Optional connectors:** Check `command -v gh` (GitHub CLI) and ask whether the operator also wants Jira MCP or Linear MCP connectors.

Present a concise readiness table highlighting the **available workers** (installation and credential files alone do not prove readiness), and wait for the operator to confirm the primary worker (plus any secondary/local stage workers) before installing.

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
   node factory/cli.mjs factory.self-status
   ```
   The installed user service and default npm or pnpm startup register Engineer Factory. For a dedicated custom installation, run `node factory/cli.mjs factory.self-register` in that installation only. Never add this project to a scoped customer instance. Verify `ready`, ten skill names and an empty `missing` array. Existing checkout edits must survive updates.
4. Check real local readiness through the application boundary (zero secrets exposed):
   ```sh
   node factory/cli.mjs local.inspect
   node factory/cli.mjs factory.providers
   ```
5. Run `node factory/cli.mjs factory.selection` first. Keep existing routing unless the operator explicitly chooses to replace it. The legacy unguarded provider command clears model and stage defaults. For a routed installation use `factory.routing.preview` and confirm the exact digest before `factory.routing.apply`. Repeat `factory.selection` after restarting the same service with the same data directory.
   Save the operator's confirmed **primary worker** through the dashboard (**Conexões** / **Connections**) or via CLI (using `codex`, `gemini`, `claude`, or `openai-compatible` as confirmed):
   ```sh
   # Example for a confirmed Codex selection on a fresh installation.
   input=$(mktemp) || exit 1
   printf '%s\n' '{"provider":"codex","onlyIfUnrouted":true}' > "$input"
   node factory/cli.mjs factory.provider "$input" && node factory/cli.mjs factory.selection
   rm -f "$input"
   ```
   - If the operator uses **Codex** or **GitHub CLI** and wants to adopt their existing local login, guide them through **Connections → Inspect local integrations** (or `local.inspect` → `local.select` with the displayed digest).
   - If local Ollama / OpenAI-compatible is available, optionally save `factory.openai-compatible` so lightweight stages (such as `test-triage`, `simplify`, or `draft-pr`) can run locally without consuming subscription tokens while keeping the primary worker for `plan`, `execute`, and `review`.

## 3. Choose a first run

Offer the operator two clear starting paths:

- **Option A — Read-Only PR Review (zero changes to your repo):**
  1. Ask for the local Git checkout path of the repository to review and the GitHub PR link (or two local Git refs under **Reviews da Factory** / **Factory Reviews**).
  2. Register the project read-only without mutating files.
  3. Start **Revisar** (or a bounded Git comparison), review the displayed snapshot packet, and inspect the consolidated report or exported HTML (`PT-BR` or `EN`). Nothing is written to the repo or posted to GitHub.
- **Option B — Configure one or more existing or new projects end-to-end:**
  1. Ask which local Git checkout paths the operator wants to register (each must have at least one commit).
  2. Inspect each repository **read-only** (`AGENTS.md`, skills under `.codex/skills/`, `.claude/skills/`, `.agents/skills/`, `.gemini/skills/`, and `skills/`, `scripts/worktree.cjs`, `package.json` / `pom.xml` / `pyproject.toml`, and unit vs integration test suites) without running target project tests or modifying files.
  3. If the repository already has `AGENTS.md` and skills on a branch, guide the operator through **Projects → Add project → Check branch (`Conferir branch`) → Register project**, hook approval if present, and **Projects → Skills & flows** to bind existing skills to standard stages (`project.bind-skill`) or compose project custom activities (`project.custom-activities`).
  4. If it is the first time preparing the repo for Factory, use **Prepare this repository for Factory** (`Preparar este repositório para a Factory`), let the operator inspect and approve the proposed `AGENTS.md` / docs (`docs/ARCHITECTURE.md`, `docs/TESTING.md`, etc.) / skills digest, and commit through the project's normal Git workflow.
  5. If the repository has unit or integration test suites, propose explicit `project.test-recipes` (`isolated` in `bwrap` and/or `integration` requiring explicit operator confirmation of Docker/DB services) and wait for the operator's approval before saving via `node factory/cli.mjs project.test-recipes recipes.json` with the approved JSON file.

## Guardrails

- Never copy OAuth credentials, tokens, or `.data/` state into Git, and never print secret file contents.
- Never bypass human approval of plans, digests, or project hook packages.
- Report real-provider validation honestly: **Codex** (primary), **Gemini (`agy`)** and **Claude Code** are validated in live usage; **OpenAI-compatible (Ollama)** is partially validated live (`readiness`, structured `test-triage`, and read-only `question` on `qwen2.5-coder:7b`, while heavier `plan`/`execute`/`code-review` flows are recommended on Codex/Gemini or larger-context models).
