# How to Use Engineer Factory

This step-by-step guide walks you through starting Engineer Factory, configuring workers and connectors, onboarding either a **brand-new repository (from scratch)** or an **existing configured repository**, running your first activities, and using **deterministic focused tests + pluggable failure triage**.

---

## 1. Install and start the local dashboard

**Prerequisites (Linux validated):** Git, Node.js 24+, `pnpm` (or `npm`), and Bubblewrap (`bwrap`). For Windows WSL 2 and macOS Linux VM setup, see [VALIDATION.md](VALIDATION.md#platform-setup).

```sh
pnpm install --frozen-lockfile   # or: npm ci (use --omit=optional to skip Codex SDK)
pnpm start                       # or: npm start
```

Open **http://127.0.0.1:4328**.
- Use the **`PT-BR` / `EN`** toggle in the left sidebar to switch the dashboard language at any time.
- From a second terminal, you can verify the running server without calling any model:
  ```sh
  node scripts/http-smoke.mjs
  ```

---

## 2. Configure Connections (`Conexões` / `Connections`)

Open **Connections** in the left sidebar. Connections are split into **execution workers** (required: choose at least one default) and **context/delivery connectors** (optional: enable only what your workflow uses).

### A. Execution workers (default + per-stage overrides)

| Worker | Status | How to configure |
| --- | --- | --- |
| **Codex** | **Validated (primary)** | Default worker. Sign in through **Connections → Connect Codex** (isolated account, recommended) or adopt an existing local Codex login. |
| **Gemini (`agy`)** | **Validated** | Install Google Antigravity CLI (`agy`) on `PATH` and sign in interactively with `agy`. |
| **Claude Code** | **Validated** | Install `claude` on `PATH`, run `claude auth login` on Linux (file-backed OAuth session), and disable extra usage on that account. |
| **OpenAI-compatible (Ollama / vLLM)** | **Partially validated (Ollama)** | Expand **Connections → Local / OpenAI-compatible endpoint (Ollama / vLLM)** and save `Base URL` (for example `http://127.0.0.1:11434/v1` for Ollama, or any `https://` endpoint), `Model` (for example `qwen2.5-coder:7b`), and an optional **API key env var name** (only the variable name is stored; secret values are never saved in metadata or logs). Live-validated on local Ollama for `readiness`, structured `test-triage`, and read-only `question`; heavier `plan`/`execute`/`code-review` flows are recommended on Codex/Gemini or larger-context models. |

Select your default worker under **Executor da Factory** and click **Save provider**.

> **Tip — Per-stage routing:** Every activity and workflow template lets you override the worker per stage (`stageProviders`), so you can run heavy stages (`plan`, `execute`, `review`) on **Codex** or **Gemini (`agy`)** and route lightweight stages (`test-triage`, `simplify`, `documentation-check`, `draft-pr`, `commit-plan`) to a local **Ollama / OpenAI-compatible** model or a lower-effort setting.

### B. Optional context & delivery connectors

Configure only the external services your team uses:

- **GitHub CLI (`gh`):** Needed to import GitHub PR links, fetch remote PR refs, and explicitly publish branches or draft PRs. Connect under **Connections → Connect GitHub CLI** (or adopt an existing local `gh` login).
- **Jira MCP:** Needed to import Jira cards and issue context. Click **Connect Jira MCP**, keep the MCP endpoint **`https://mcp.atlassian.com/v2/mcp`** (never enter your `.atlassian.net` site URL as the MCP endpoint), leave the token env var empty for OAuth (or enter an env var name), and authorize.
- **Linear MCP:** Needed to import Linear issues. Click **Add other integrations**, choose **Linear MCP**, use **`https://mcp.linear.app/mcp`**, and authorize.

---

## 3. Connect your repository

Choose the track that matches your repository today:

### Track A — From scratch (repository has no `AGENTS.md` or Factory skills yet)

1. Clone your repository locally and make sure it has at least one commit.
2. Open **Projects → Add project** and enter the absolute path to your local Git checkout.
3. *(Optional)* If you want to keep instructions outside the repository, enter an existing local folder under **External instructions and skills folder** (`Pasta externa das instruções e skills`).
4. Click **Prepare this repository for Factory** (`Preparar este repositório para a Factory`).
5. Review the generated onboarding goal, click **Create activity**, and start it.
   - *(Optional)* To also generate a custom worktree bootstrap script, select **Propose `scripts/worktree.cjs`** and describe which local templates, dependencies, or generated files fresh worktrees need.
6. Inspect the proposed `AGENTS.md` and project skills diffs and approve the displayed digest. Factory applies the approved files only after your confirmation.
7. Commit the approved instruction files using your repository's normal Git workflow.
8. Return to **Projects → Configure → Use instructions from a branch** (`Usar instruções de uma branch`), pick that branch (for example `main` or `develop`), click **Check branch** (`Conferir branch`), verify the revision and recognized skills, and click **Update configuration**.
9. You are ready to start activities under **Activities → New activity**.

### Track B — Existing project (already has `AGENTS.md` and skills on a branch)

1. Clone your repository locally and make sure the branch containing your team's instructions (for example `develop` or `main`) is present locally.
2. Open **Projects → Add project**:
   - Enter the local repository checkout path.
   - Select the **Instruction branch** (`Branch das instruções`, e.g. `develop`).
   - Select the **Activity base branch** (`Branch base padrão`). Features and hotfixes share this branch (`baseBranch`), which defaults to `develop`. If the project uses a separate hotfix base, explicitly set `hotfixBaseBranch` to its exact name. Select the instruction branch independently.
3. Click **Check branch** (`Conferir branch`) to preview the exact commit SHA, recognized skills, missing optional skills, and worktree procedure (plain Git worktrees by default, or a verified project wrapper).
4. Click **Register project** (`Cadastrar projeto`). Registration never starts model calls, bootstraps, or project commands.
5. Open **Activities → Check project readiness** (`Ver o que falta configurar`) to verify which activity profiles are unlocked (zero model calls). If your repository provides project hooks (`.codex/hooks/`), click **Inspect agent hooks** (`Conferir hooks do agente`), review the executable files and digest, and authorize them explicitly.
6. You are ready to start activities under **Activities → New activity**.

### Track C — Fast path: Read-only PR Review in 60 seconds (no repo setup required)

1. Register any local Git checkout under **Projects** (no `AGENTS.md` edits required to try a bounded review).
2. Either:
   - Open **Activities → New activity → Code review (`Revisar`)**, paste a GitHub PR link (plus optional Jira/Linear issue links), and run; or
   - Open **Factory Reviews** (`Reviews da Factory`), choose two local Git refs (`base` and `head`), pick a Quality worker and an independent Code Review worker, preview the exact packet and recipients, and authorize the run.
3. Read the consolidated verdict, PR-impact findings, CI validation gaps, and contextual Q&A in the dashboard, or export a standalone HTML report. Nothing is mutated locally or posted to GitHub.

---

## 4. Run your first Feature Delivery activity (`Implementar`)

1. Select your project in the top bar and open **Activities → New activity**.
2. Choose **New feature** / **Implementar** or select the hotfix profile for a fix. You can import a Jira/Linear link via your configured connector for context. For an identified card, the hotfix working branch is `fix/<CARD>`.
3. Write a bounded goal and acceptance criteria, then select a workspace and any per-stage worker routing. For a new implementation workspace, prepare the default remote base and check the remote name, comparison and starting refs, full SHAs and working branch. If the fetch fails, retry it or explicitly select a local revision and check its resolved SHA. You can also select an existing workspace.
4. Check the comparison and starting refs against the expected branch for the selected profile. A new hotfix workspace created from an imported PR also requires base confirmation. If the preview reports a conflict, change the selection and preview again or enter a reason for the displayed exception. Create the draft and inspect its recorded base before starting.
5. Review the delegation settings before starting. You still approve the displayed plan digest. `autoConduct` can apply verified proposals and route required in-scope fixes after plan approval. `delegateProposals` lets an authorized agent decide in-plan proposals. `delegateLintFixes` covers eligible ESLint fixes on changed lines in approved paths. Decisions use the applicable digests. The activity stops at `ready_for_manual_review`, and delivery requires separate authorization.

From the CLI, pass a JSON file to each command, for example `node factory/cli.mjs git.prepare git.json`. For a remote selection, run `git.prepare`, then pass the returned ID and digest as `gitSnapshotId` and `gitSnapshotDigest` in the `task.base-preview` and `task.create` inputs. Set `baseOrigin` to `remote` and copy the preview's `digest` into `baseChoiceDigest` for creation. For the local path, use `baseOrigin: "local"` and `revision` in both inputs and leave out the snapshot fields. If the selection conflicts with the convention, pass the reason in `baseOverrideNote`. Use `task.inspect` and then `task.start` with the draft's `id`.

To promote backlog cards, select the cards or use the ready selection, preview the base for each implementation, then confirm the batch. Question cards require no implementation base. In the CLI, use `task.triage-promote-preview` and `task.triage-promote` with the same selection and intended `start` flag. Supply the confirmed choices by card key as described in the [API contract](API_CONTRACT.md).
4. Walk through the explicit human gates:
   - **Gate 1 — Approve Plan:** Review target files, scope, and documentation impact. Answer any blocking questions if the worker paused.
   - **Gate 2 — Approve Diff Digest:** Inspect the exact before/after diff and content digest. Approving binds strictly to that digest; Factory verifies file state before writing to the isolated worktree.
   - **Verify & Review:** Run isolated `bwrap` lint, optional deterministic focused tests (see Section 5), Quality, and independent Code Review. Triage actionable findings.
   - **Human Handoff & Explicit Delivery:** Inspect the final diff, explanation, and evidence. Commit planning, hook approval, branch push, and draft PR publication each remain separate explicit decisions.

---

## 5. Deterministic focused tests & pluggable failure triage

Instead of burning subscription tokens by running full test suites inside an AI agent loop, Engineer Factory separates **deterministic test execution** from **optional AI failure triage**:

- **If tests pass (`exit 0`):** **0 AI tokens are spent.** Compact structured evidence (`status: "passed"`, `scope`, `paths`, `durationMs`) is saved directly on the activity for Quality and Code Review.
- **If tests fail (`exit != 0`):** Redacted logs (credentials stripped automatically) can be summarized by the read-only **`test-triage`** stage using **any worker and effort level you choose** — such as a local **Ollama** model (`openai-compatible`, zero subscription cost) or a low-effort subscription model (`codex` with `low` effort). The stronger model in `remediate` receives only compact structured failures instead of thousands of log lines.

### Two explicit project-owned test modes

Configure recipes once per project via the CLI (`project.test-recipes`), using explicit executables and argument arrays (never shell strings):

```sh
node factory/cli.mjs project.test-recipes '{
  "id": "<project-id>",
  "isolated": {
    "command": "node",
    "args": ["--test", "{paths}"],
    "pathPattern": "^tests/.*\\.test\\.mjs$",
    "timeoutMs": 60000
  },
  "integration": {
    "command": "node",
    "args": ["--test", "{paths}"],
    "pathPattern": "^tests/integration/.*\\.test\\.mjs$",
    "prerequisites": "Docker + local Postgres running on localhost:5432",
    "timeoutMs": 180000
  }
}'
```

- **`isolated` (unit tests):** runs inside Bubblewrap (`bwrap --unshare-all`, read-only filesystem, no network, no credentials), passing only the touched files matching `pathPattern` via `{paths}` (or `{pathsJson}`).
- **`integration` (DB / Docker / local network):** never runs automatically. In the activity detail dialog (**Other activity actions → Run focused tests**) or via CLI (`task.tests.preview` followed by `task.tests.run`), the operator inspects the exact command, focused paths, prerequisites, and digest, **explicitly confirms that local services (Docker/DB/network) are running**, and triggers the run.
- Both modes label their evidence honestly (`touched-isolated` vs `touched-integration`) and never claim to replace full project CI.

---

## 7. Turn Existing Project Skills into Stages & Custom Activities

If your repository already has skills under `.codex/skills/`, `.claude/skills/`, `.agents/skills/`, `.gemini/skills/`, or `skills/`, Engineer Factory discovers them automatically from the configured instruction source:

1. Open **Projects** and click **Skills & flows** (`Skills e fluxos`) on your project card.
2. Under **Discovered project skills**:
   - Click **Create activity** to turn a skill into a reusable activity in one click (read-only skills become `[skill:<name>]`; write skills become `[plan, skill:<name>, review]`).
   - Or choose a standard stage (`plan`, `execute`, `quality`, `review`, `draft-pr`, etc.) and click **Bind** to wire your existing skill directly to that built-in stage without renaming files.
3. Under **Custom activity builder**, chain built-in stages and project `skill:<name>` stages in any order, optionally overriding provider, model, or reasoning effort per step (for example `skill:domain-check → plan → skill:migration-helper → skill:security-audit`).
   - Safety boundary: write skill stages always require `plan` (with human approval) earlier in the flow, and all file edits go through digest-bound proposals.
4. Saved custom activities appear directly inside **New Activity** (`Nova atividade`) for that project and can also be launched via CLI with `profile: "custom"` + `customActivityId` (or `profile: "custom:<id>"`).
