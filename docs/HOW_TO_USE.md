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

Open **Connections** in the left sidebar. You can check client versions before choosing a worker or signing in. Choose a default execution worker for activities and enable only the context and delivery connectors your workflow uses.

### Check client versions

1. In **Client versions** (`Versões dos clientes`), choose **Check versions** (`Consultar versões`). The check runs only when requested. With the server running, you can also run `node factory/cli.mjs factory.runtimes` from the Factory checkout to get the same information as JSON.
2. Read the Codex SDK, Codex SDK CLI, Antigravity `agy` and Claude Code results separately. **Installed** (`Instalado`) includes the detected version. **Missing** (`Ausente`) means the lookup found no installation. **Unavailable** (`Indisponível`) means the Factory could not safely verify the installation or version. Other results remain usable.
3. For Codex, compare **Pinned version**, **On disk** and **Loaded in process**. **Not loaded yet** is normal before the first successful SDK import. If you want Codex and see an installation notice, restore the pinned dependencies. You can leave the optional SDK absent when using other workers.
4. Use **Copy** (`Copiar`) beside a command or official guide. If clipboard access fails, press `Ctrl+C` to copy the selected text. Review commands before running them yourself. Use `agy update` or `claude update` only when offered for a confirmed native installation. Otherwise follow the official guide or use the original package manager. For an SDK version change, follow [Manual client updates](OPERATIONS.md#manual-client-updates) to keep both lockfiles consistent.
5. Choose **Check again** (`Consultar novamente`) after an update or a failed check. If the pinned version changed since startup, restart the Factory even if the SDK has not loaded yet. A restart is also required if the loaded SDK differs from the installed or pinned version. In either case, finish installing dependencies and restart the Factory when idle before starting new activities. Check versions again after restarting.

The panel never installs clients, changes credentials or selects a provider or model. Choose models separately. OpenAI-compatible uses the endpoint you supply below. The version check does not contact it.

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

### Check workspace readiness

1. After creating the draft, open the activity's **Workspace validation** (**Preparação do workspace**) panel. It shows each tool's status, the dependency source and any differing manifest or lockfile paths. Use **Recheck workspace** (**Verificar novamente**) if the initial check is pending or after correcting a diagnostic. You can start planning while resolving a readiness issue. A readiness failure can block implementation only when the approved route still includes Quality or Code Review and the failing check is enabled. An isolated test recipe can block only when it applies to at least one path in the approved plan or already changed in the worktree. If no paths match at review time, the activity records `skipped_no_paths`. A check marked `not_declared` allows implementation to proceed. ESLint can also report `inconclusive` if the configuration probe reaches its file limit. Implementation can proceed, and review can lint the actual changed files.
2. If dependency inputs differ and the panel offers **Preview installation** (**Prévia da instalação**), check the manager and version, install arguments, lockfile SHA-256 and private destination. The command shown is the manager name followed by its install arguments. If the host uses a locally cached Corepack distribution for pnpm or Yarn, the displayed digest also binds the private launcher selected by the host. Select **Approve installation** (**Aprovar instalação**) and enter an approval note to authorize the displayed digest. A stale preview requires a fresh preview and approval. The panel shows the status while the request runs and offers **Cancel installation** (**Cancelar instalação**).
3. After installation, review the refreshed checks even if the install status is `completed`. Fix any remaining issues and recheck. If implementation paused and the approved baseline still matches, use the activity's start/resume action to continue the approved stage. If workspace files changed the baseline, use a continuation. An integration recipe shown as ready still requires the separate confirmation in Section 5.

From the CLI, pass `{ "id": "<activity-id>" }` in the JSON file for `task.inspect`, `task.validation-check` and `task.install-preview`. For `task.install-approve`, pass the same `id`, the exact `digest` from the preview and a nonempty `note`. While approval is pending, call `task.progress` from another terminal with the same `id` to check `workspaceInstall.status` and `workspaceValidation`. Use `task.stop` with that `id` to cancel the request. After approval completes, read the returned `validation.checks` or inspect the activity again. Resume a blocked stage with `task.start` using the activity ID.

### Check merge validation after human review

Open the activity detail and read **Review status** (**Status da revisão**) and **Merge validation** (**Validação de merge**) separately. For example, **Approved with conditions** can appear with **Isolated tests** marked **Passed** and a full-suite condition marked **Pending**. A check that could not start has its own state and readiness reason under merge validation, when recorded. Older activities may show a check as unknown or not recorded.

- To retry local checks, select **Preview pending checks** (**Prévia das verificações pendentes**). Review the listed commands, files and prerequisites. Confirm that the required services are available if integration is listed. Enter an approval note and select **Run approved checks** (**Executar verificações aprovadas**). If the preview expires, open a fresh one. If the reviewed workspace changed, create a continuation.
- Once the full suite has run on the reviewed content, select **Record external evidence** (**Registrar evidência externa**). Choose the full-suite condition under **Validation item**, enter the result and a plain run ID or credential-free HTTPS run URL without parameters or fragments, then confirm coverage of the entire item and save. A passing result closes that condition in **Merge validation**. The original verdict and condition text remain in the review record. Keep the condition pending if the run is still in progress or covered only part of the suite.
- To record an external run for a configured test recipe, choose **Isolated tests** or **Integration tests** under **Validation item**. The form displays the recipe digest and includes it when you save. Confirm coverage only if the result covers the entire displayed recipe on the reviewed baseline. When a recipe is replaced, its previous result stays in the evidence history. The replacement needs its own result.
- Use the same **Validation item** selector for other external review conditions. For example, if a Contracts gate asks for confirmation in an external environment after static review is complete, select that condition by its text. From the CLI, copy its ID from `mergeValidation.checks` into `validationItemId`.
- If an external check could not start, choose **Did not start** (**Não iniciou**). If its environment interrupted the run, choose **Environment interrupted the run** (**Ambiente interrompeu a execução**). Enter the cause in **Notes** (**Observações**). **Merge validation** shows the reason with the state **Did not start** or **Pending**, respectively. From the CLI, send `status: "failed"`, `failureKind: "not_started"` or `"environment"`, and the reason in `note`.

If a CI failure is sent for correction through `validation.failure`, the activity detail still shows the review verdict and conditions. Under **Merge validation**, the external check shows **Unknown or not recorded** because the failure cause is unclassified. The evidence records the run as failed. Use the activity's finding decision controls to address the findings before requesting a new preview. Selective retry is blocked while those findings await a decision.

From the CLI, call `task.inspect` or `task.report` with `{ "id": "<activity-id>" }` in the JSON input file. Call `task.merge-validation-preview` with the same input. For `task.merge-validation-run`, pass the activity ID as `id`, the preview's exact `digest` and an approval `note`. Include `"confirmDependenciesReady": true` when the approved selection includes integration and its services are available.

For an external result, copy the reviewed baseline from `mergeValidation.baseline` and the full-suite item ID from `mergeValidation.checks`. For example, pass the following input file to `node factory/cli.mjs task.evidence evidence.json` after the full suite passes.

```json
{
  "id": "<activity-id>",
  "digest": "<reviewed-baseline>",
  "validationItemId": "<full-suite-item-id>",
  "coversItem": true,
  "category": "manual",
  "status": "passed",
  "reference": "https://ci.example/runs/42",
  "suite": "Full test suite"
}
```

For a result covering a configured focused-test recipe, use `validationItemId` set to `isolated` or `integration` with category `unit` or `integration`, respectively. Keep `coversItem` set to `true` and copy `recipeDigest` from that check in `mergeValidation.checks`. A missing or stale recipe digest is rejected.

Open the activity detail again or call `task.report` to check the updated item. The `digest` in `task.evidence` identifies the reviewed workspace content. The digest for `task.merge-validation-run` identifies the preview you are approving.

Record evidence while the activity is open and the workspace still matches the reviewed baseline. After commits close the activity, the dashboard still shows the original review, its conditions and the recorded evidence. When the displayed review belongs to a different baseline from the current activity baseline, the dashboard explains that HTML export is unavailable. To retrieve lint or test reports for that review, pass `mergeValidation.baseline` as `baseline` to `task.lint-report` or `task.test-report`. The activity's own baseline now identifies the post-commit checkout.

If integration passed and its recipe was replaced before delivery, the earlier pass remains in the test report or external evidence history. The historical check shows the state of the replacement recipe at delivery. For older receipts with no recipe identity for that mode, the check shows **Unknown or not recorded**. If you reopen the activity, the historical review, conditions and evidence remain visible when the completed delivery receipt is available. If the post-commit baseline differs from the reviewed baseline, create a continuation before retrying validation or linking new evidence to a validation item on the post-commit baseline.

---

## 5. Deterministic focused tests & pluggable failure triage

Instead of burning subscription tokens by running full test suites inside an AI agent loop, Engineer Factory separates **deterministic test execution** from **optional AI failure triage**:

- **If tests pass (`exit 0`):** **0 AI tokens are spent.** The activity records compact evidence, including `status`, `scope`, `paths` and `durationMs`. Quality and Code Review can reuse a manual isolated run when its baseline matches the activity and, on a prepared workspace, its validation identity matches the current readiness check.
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

A manual test preview binds approval to the workspace content it observes. If you edit the workspace after previewing, generate a fresh preview. Each run is stored under the baseline it tested. Merge validation uses manual results from the reviewed baseline that match the current recipe for that mode. If you change the integration recipe after it passes, refresh readiness with `task.validation-check` and open a new merge validation preview. The previous pass remains available by attempt ID. The new recipe needs its own result if it has eligible paths.

To look up a manual run on different content, use the `baseline` returned by `task.tests.run`. For example, call `task.test-report` with `{ "id": "<activity-id>", "baseline": "<baseline-from-run>", "mode": "integration" }`. Add `"attemptReportId": "<attempt-id-from-run>"` to retrieve a specific attempt. Keep the run's baseline and mode in the request.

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
