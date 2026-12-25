# How to Use Engineer Factory

For mobile confirmations, scope reservations, cross-client decisions and agent opinions, see [Plan a phone session](MCP_GUIDE.md#plan-a-phone-session). Check the approval forecast before starting work.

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
| **Codex** | **Validated** | Initial selection on an unconfigured installation. Sign in through **Connections → Connect Codex** (isolated account, recommended) or adopt an existing local Codex login. |
| **Gemini (`agy`)** | **Validated** | Install Google Antigravity CLI (`agy`) on `PATH` and sign in interactively with `agy`. |
| **Claude Code** | **Validated** | Install `claude` on `PATH`, run `claude auth login` on Linux (file-backed OAuth session), and disable extra usage on that account. |
| **OpenAI-compatible (Ollama / vLLM)** | **Partially validated (Ollama)** | Expand **Connections → Local / OpenAI-compatible endpoint (Ollama / vLLM)** and save `Base URL` (for example `http://127.0.0.1:11434/v1` for Ollama, or any `https://` endpoint), `Model` (for example `qwen2.5-coder:7b`), and an optional **API key env var name** (only the variable name is stored; secret values are never saved in metadata or logs). Live-validated on local Ollama for `readiness`, structured `test-triage`, and read-only `question`; heavier `plan`/`execute`/`code-review` flows are recommended on Codex/Gemini or larger-context models. |

1. Under **Connections → Primary provider**, select Codex, Gemini, Claude or OpenAI-compatible. For a compatible endpoint, save its final API base URL and model first. Include the API prefix, such as `/v1`, if required. The Factory appends `/models` and `/chat/completions` to that URL. Both paths must respond directly because the Factory rejects HTTP redirects. You can use the compatible endpoint as the only worker.
2. Choose **Primary provider only** to keep every Factory stage on that provider. Enter a free-form **Primary model** ID or leave it blank. Codex, Gemini and Claude can select their native default. The compatible endpoint uses its configured model. IDs such as `organization/model:tag` retain their namespace and tag.
3. Expand **Edit effort and per-stage overrides**. Choose **Inherit effort** to preserve the project policy, including a fixed Codex project effort. Choose **Automatic by stage and risk** to request automatic calculation even when the project has a fixed default. Editing another stage preserves this explicit choice. **Executor default** asks the adapter to omit the effort parameter when that choice takes effect. You can also request a specific effort for each stage.

   To choose another provider or model for a stage, switch to **Mixed with per-stage overrides**. Changing a stage provider clears that stage's model and resets its effort to **Inherit effort**. Switching back to **Primary provider only** clears overrides for stages assigned to another provider and retains effort choices for stages already using the primary. Changing the primary provider clears the primary model and all stage overrides in the editor and returns to primary-only mode.
4. Select **Preview routing** (`Conferir roteamento`). Check the selected provider, requested model, requested effort and applied effort for each stage. Codex, Gemini and Claude can receive `low`, `medium`, `high`, `xhigh` and `max`. Codex also accepts `minimal`, `ultra` and `persistent`. Gemini also accepts `none`, which sends `--effort none`. A dash under **Applied effort** means the adapter omits the parameter. This happens for the executor default, unsupported choices and all OpenAI-compatible requests.
5. Review unavailable providers and the displayed digest, then select **Confirm displayed routing** (`Confirmar roteamento exibido`). The Factory retains your selection even when unavailable. Restore that provider's connection before running its stages. Any edit invalidates the confirmation. Preview again if the configuration or availability changes, the server restarts or ten minutes elapse.

> **Choosing overrides.** A mixed route can keep `plan` and `execute` on the primary, assign `test-triage` to a local endpoint and choose separate providers for `quality` and `review`. Existing saved routes remain active until you replace them or use **Clear per-stage routing**. Clearing removes the Factory model and stage defaults while retaining the primary provider.

Before creating an activity, inspect its stage preview with the intended project and risk settings. Project models, individual stages, custom steps and activity choices can override Factory defaults. An explicit flow provider normally bypasses the saved route. Workflow templates can retain flow and stage selections. Existing activities keep their frozen routing. Leave provider choices inherited on a continuation to retain the parent's policy. See the [routing contract](API_CONTRACT.md#factory-routing) for precedence and CLI inputs.

### B. Optional context & delivery connectors

Configure only the external services your team uses:

- **GitHub CLI (`gh`):** Needed to import GitHub PR links, fetch remote PR refs, and explicitly publish branches or draft PRs. Connect under **Connections → Connect GitHub CLI** (or adopt an existing local `gh` login).
- **Jira MCP:** Needed to import Jira cards and issue context. Click **Connect Jira MCP**, keep the MCP endpoint **`https://mcp.atlassian.com/v2/mcp`** (never enter your `.atlassian.net` site URL as the MCP endpoint), leave the token env var empty for OAuth (or enter an env var name), and authorize.
- **Linear MCP:** Needed to import Linear issues. Choose **Add connection → GitHub, Jira or Linear**, select **Linear MCP**, use **`https://mcp.linear.app/mcp`**, and authorize.

#### Finish Jira authorization and check issue access

Check `connector.jira.progress {id}` before requesting another login. This read returns no authorization URL, OAuth state, verifier or credentials.

| Status | Meaning and next action |
| --- | --- |
| `connecting` | Wait for the active operation. A concurrent connection request is rejected as busy. |
| `pending` | Complete the existing challenge. `connector.connect {id}` returns `status: "authorization_required"`, the same `authorizationUrl` and `reused: true`. Show the link only to the initiating operator. |
| `expired` | The challenge has reached its ten-minute lifetime. Discard the link and reconnect. |
| `cancelled` | The callback consumed the challenge and cleared the pending URL and verifier. Optional `reason: "access_denied"` indicates explicit denial. `reason: "authorization_failed"` indicates another reported authorization error. Older records may omit the reason. |
| `authorized` | OAuth succeeded. Continue discovery and site selection. |
| `unavailable` | Verification or the authorization exchange failed. Check access and reconnect explicitly. |
| `not_verified` or `connected` | Check site discovery and issue access separately. |

Without an active operation or challenge, progress returns the stored connection status, defaulting to `not_verified`. A callback requires matching, unexpired one-time state. Never reuse a consumed callback or share provider error details.

1. If a connection is in progress, wait for it to finish. If authorization is pending, return to the existing browser tab or reopen the same authorization request. Avoid starting another login. A pending link expires after ten minutes.
2. If the link expired, reconnect once and use the new link. If access was denied, check the intended account and consent before trying again. For a general authorization failure, check the MCP endpoint and account access. An older cancellation record may have no specific reason.
3. After authorization, refresh discovery and select the intended Jira site. Review the available reads before confirming. Guided setup selects `getJiraIssue` and also enables `listJiraIssueComments` and `searchJiraIssuesUsingJql` when each is available in the eligible catalog. Issue links still resolve through `getJiraIssue` for the selected site. Submit the selection once and wait. If saving fails, retry the selection or refresh the available sites. If authorization is requested again, complete that challenge before continuing. Closing an obsolete dialog leaves its late results out of the current selection.
4. Test a permitted issue link from the selected site. Check the returned title and description. If the site is missing, check site access with your administrator. If the site is available but the issue cannot be read, check the link origin, issue permissions and available read tools. Successful authorization alone does not establish issue access.

A successful test can prefill the activity form. Review the fields before explicitly creating an activity. Keep authorization links and account credentials out of reports and support messages.

#### Check an OpenBot connection

Choose **Another client or OpenBot · manual stdio MCP** in the desktop client setup. In OpenBot, use the generated launcher as the stdio command and leave its arguments empty. Reuse the existing entry when diagnosing a connection. Check that the command still points to the intended launcher and that the selected projects are authorized.

The local connection check initializes the launcher, calls `factory_onboard`, reads the tool catalog and calls `factory_capabilities`. Check OpenBot's own sign-in separately. A working launcher can still be paired with an older client catalog or service.

#### Refresh the administrative tool catalog

1. Reopen the existing client connection and refresh its tools. If it caches tools for the session, close and reopen the client. Check for `factory_capabilities`, `factory_diagnose`, `factory_revise_plan`, `factory_answer`, `factory_evidence`, `factory_budget`, `factory_change_model` and `factory_resume`.
2. Call `factory_capabilities` with `{}`. It needs no shared project. Look for `status: ready`, `compatible: true`, administrative revision 1 and matching MCP and service versions. Check that `recovery` lists all eight tools. An older process can have the same package version.
3. If local verification succeeds but tools are missing in the client, check its selected server, launcher, empty argument list and account session. Refresh that entry before considering launcher repair. Avoid duplicate registrations.
4. For `service_support_unavailable`, check the local service. For `unsupported_revision` or `version_mismatch`, compare the running processes with the intended installation. Finish active work before reopening Factory and reconnecting the existing entry. Repeat the read-only checks. A missing project in `factory_onboard` requires a separate sharing decision. Reconnecting must preserve existing grants.

#### Check client permissions and mobile readiness

1. Open **Projects → Client permissions** (**Projetos → Permissões dos clientes**). Select an active administrative connection from the list. Each shared project shows its ID and whether the connection has persistent mobile trust for that project.
2. **No active administrative connections** describes an empty connection list. **No shared projects** describes the selected connection. For an incomplete inventory, check the local connection picker. If a read is unavailable or sharing has changed, choose **Refresh permissions** (**Atualizar permissões**) and select the connection again.
3. On a shared project, choose **Check Full Auto** (**Consultar Full Auto**) to read the policy for that client and project. **Disabled** means there is no policy. **Active** means the policy passed the current checks. **Revoked** means authorization was withdrawn. **Expired** means the deadline passed. **Stale authorization** means the saved policy failed a current authorization check. For a recoverable mismatch, restore the approved conditions and check again. A recorded invalidation, including observed drift of a derived policy, requires a new approval. Restoring settings cannot undo it. In Portuguese, “Restaure as condições aprovadas” indicates a recheck, while “Autorização invalidada” requires “nova aprovação”. Revoke the authorization to prevent reuse. Review the duration mode, expiration and checkout-relative paths when shown. A status check can record a loss of project access detected during revalidation.
4. Use **Manage Full Auto** (**Gerenciar Full Auto**) to open the existing policy form for the selected pair. Follow the preview and confirmation steps below to authorize or revoke a policy. To share a project, request `factory_select` from that administrative connection and confirm in the local picker. In **Connect assistant**, select the connection and use **Manage mobile decisions** to change or revoke persistent trust, or **Revoke access** to revoke the connection. Panel reads grant no access, open no mobile session, start no activity and send no provider requests. Full Auto uses subscriptions only and stops at human review.

Expand **Mobile self-check** (**Autodiagnóstico móvel**) on the shared project. From the originating administrative MCP connection, call `factory_capabilities` with `{}` and check for `status: ready` and `compatible: true`. If compatibility fails, finish active work, reopen Factory and reconnect the existing client before checking again. Then call `factory_mobile` with `{"projectId":"example-project","operation":"status"}`, using the project ID shown in the panel.

- `supported` indicates whether the connection supports interactive forms. If false, use an authorized interactive MCP connection with `elicitation.form`.
- `enabled` indicates whether mobile decisions are currently available for that project on that connection. If false, check sharing and trust in the local picker.
- `persistent` indicates persistent trust. When `enabled` is true and `persistent` is false, check `until` for the temporary session deadline. Each decision form still requires human confirmation.

These checks cover the local service and the originating MCP connection's reported capabilities and authorization. Dot, Orca Relay and cellular connectivity remain unverified. The panel runs no external probes.

#### Set up Full Auto for future projects

1. In the native **Connect assistant** (**Conectar assistente**) menu, choose an existing administrative connection and open **Full Auto for future projects** (**Full Auto para projetos futuros**). The setting starts disabled. Use **Inspect authorization and criteria** (**Consultar autorização e critérios**) to check the saved state.
2. Choose **Configure future enrollment** (**Configurar inclusão futura**). Select a canonical parent folder and enter exact names of direct child repositories, such as `example-service`. Enter the checkout-relative files or directory prefixes the policy may cover, such as `file.txt` or `tests/`. Choose the allowed subscription providers and finite caps for tokens, attempts, calls per provider and remediation rounds.
3. Review the client, criteria, restrictions and digest. Confirm locally within five minutes to authorize persistent enrollment. The approval leaves sharing and goal submission to their separate controls.
4. Register a matching new project and explicitly approve its individual share with that client. Check the pair in the project's **Full Auto** form or with `factory_full_auto_policy` using `operation: "status"`. If the derived policy is active, continue with the goal submission in step 3 below. If derivation fails, the approved share remains. Check the saved criteria and the pair's status before taking another action. Sharing again does not retry enrollment.

To stop future enrollment and block later delegated actions for all policies derived from that approval, return to the connection menu and choose **Revoke enrollment and derived policies** (**Revogar inclusão e políticas derivadas**). Review the current digest and confirm locally. To revoke only one pair, use **Revoke Full Auto** in that project's options. Existing shares remain available in both cases. See [Future project enrollment](GUIDED_OPERATIONS.md#future-project-enrollment) for eligibility and troubleshooting.

#### Run one goal with Full Auto

1. Share the project with the trusted administrative client. In the desktop project's options, open **Full Auto**, enter that client ID and choose **Check policy** (`Consultar política`). If this pair already has an active policy, revoke it before previewing a replacement. Enter one checkout-relative path per line. End directory prefixes with `/`, for example `tests/`. Check subscription availability and account auto-reload settings before authorizing. An allowance check cannot confirm auto-reload settings or reserve quota for the run.
2. Keep **Temporary** to authorize goals in this service session for up to 24 hours from the preview. Choose **Persistent** explicitly to authorize future goals without expiration while the approved conditions hold. Choose **Preview policy** (`Ver política`). Check the client, project, paths, local branch and commit SHA, stage recipients, duration, restrictions and displayed digest. Select the confirmation checkbox and choose **Authorize Full Auto** (`Autorizar Full Auto`) within five minutes of the preview.
3. From that administrative client, call `factory_full_auto` with just the shared project ID and one credential-free goal, for example `{"projectId":"example-project","goal":"Update file.txt to explain the existing fixture behavior."}`. The server creates a new feature workspace on the approved base. It can approve the eligible plan and process verified proposals, lint, conditional documentation and required in-scope corrections without additional prompts. The same policy can authorize distinct goals while it remains active. Ordinary automatic conduct still begins with a separate plan approval.
4. Save the returned activity `id`. Use `factory_progress` with `projectId` and `id` to follow the run and `factory_diagnose` to inspect a blocker. When progress reaches `ready_for_manual_review`, use `factory_report` with those IDs to read the consolidated result and review the workspace locally. Git delivery and final human review require separate operator action.

If the response is lost, timed out or reports `already_reserved`, inspect `factory_activities` in the shared project before taking another action. A matching goal under the same policy can refer to an earlier reservation. Never resend automatically. Address ambiguous goals, scope changes, rejected proposals or unavailable subscriptions locally. Full Auto cannot install dependencies, switch providers, authorize paid credits or deliver changes through Git.

To withdraw authorization, reopen **Full Auto**, check the intended client for that project and choose **Revoke Full Auto** (`Revogar Full Auto`). Revocation prevents later delegated decisions and new calls under that policy, including for activities already started. A call already sent may still be counted. Other client and project pairs keep their own policies. After a service restart, check the policy before submitting a new goal. A valid persistent policy remains available for the same pair after restart and MCP reconnection. Temporary policies require fresh approval after service restart. Interrupted activities require explicit handling. For phone controls, see [Manage Full Auto from a phone](MCP_GUIDE.md#manage-full-auto-from-a-phone).

For project defaults, look for `factory_token_defaults` and `factory_full_auto_policy` in `factory_capabilities.tools`. Catalog entries confirm that the MCP client can discover the controls. Full Auto and unlimited token defaults also require support from the running service.

#### Enable persistent Full Auto for multiple projects

1. In the desktop project's options, open **Full Auto**, enter the authorized administrative client ID and choose **Enable for multiple projects** (`Ativar em vários projetos`). Select 2–10 projects already shared with that client. For each project, enter 1–50 distinct checkout-relative paths, one per line. End directory prefixes with `/`, for example `tests/`. If a selected pair already has an active policy, revoke it individually before previewing the batch.
2. Choose **Preview batch** (`Ver lote`). Check the client, every project and its full policy, each policy digest, the aggregate digest and the confirmation deadline. If you edit any selection or path, generate a new preview.
3. Within five minutes of previewing, choose **Confirm in desktop dialog** (`Confirmar no diálogo do sistema`). Review the same complete batch in the native dialog and confirm once to enable every displayed policy. Cancelling or letting the preview expire leaves the batch unapplied.
4. If the activation response is lost or uncertain, reopen **Full Auto** for each selected project and use **Check policy** (`Consultar política`) with the same client before trying again. Use **Revoke Full Auto** (`Revogar Full Auto`) for any individual pair you want to withdraw. The other policies remain in place.

The batch authorizes only the projects you selected and starts no activities. Valid policies survive restart while their approved conditions hold. To start a goal later, follow the Full Auto procedure above. Subscription access and human review still apply. See [Full Auto delegation](GUIDED_OPERATIONS.md#batch-activation-of-persistent-policies) for the local command reference.

#### Recover an activity

Use `factory_activities` to find the activity in the shared project. Send its `projectId` and `id` to `factory_diagnose`. Follow `next` and check `eligible` and `blockers`. The diagnosis can provide question IDs and validation item IDs with recipe digests. Read the actual questions and review the inputs in the trusted local dialog.

- For a pending plan, request `factory_revise_plan` with a `note` and optionally the current `questionId`. Other unanswered questions remain open. Review the revised plan separately.
- Use `factory_answer` with `text`. During discovery include one current `questionId`. After all discovery answers, resume can prepare a planning draft. An ordinary answer queues work immediately. Monitor it without sending another start.
- Use `factory_evidence` with `category`, `status` and a credential-free `reference`. For a fully covered item include `validationItemId`, `coversItem: true` and the current `recipeDigest` when applicable. Check the tested revision, suite and environment locally. Evidence belongs to the displayed baseline.
- Use `factory_budget` with `limits` and a `note` to request a supported increase or accounting change. Check consumption and proposed limits. Resume separately. A service-wide daily block requires waiting for the UTC reset or a separate local decision.
- If a subscription runs out, call `factory_change_model` with the project and activity IDs. Add `previewOnly: true` to inspect proposed replacements. Review the named stages and destination models in the local or authorized mobile form. Diagnose again and confirm resume separately. For a specific replacement, include a stage, provider and optionally a native model ID and reasoning effort.
- Use `factory_resume` only for eligible work. Already active work returns `started: false`. A failed feature plan retry requires a `note`. Omit `tokens` when the activity already has no token limit. For a finite activity, supply a higher finite limit if counted usage has exhausted the current one. Review the runner and cumulative limits. A prepared draft needs a separate start. Approved partial output recovery can queue retransmission. Follow the decision shown in the diagnosis for other holds.
- For an eligible documentation scope hold, call `factory_decision` with `projectId`, `id` and `operation: "scope-preview"`. Then request `operation: "scope-amend"` with the displayed `digest`. Review the current and proposed plans, paths, targets, evidence, baseline and next checks in the desktop dialog or trusted mobile form. Confirm and enter a reason only if the exact change is acceptable. After a timeout or lost response, inspect the activity and saved decision before requesting another confirmation.
- Check the recipients shown in the local confirmation, including conditional stages. `verifyAfterApplication` means that the Factory must inspect the actual changes before it can determine some work. An uncertain prediction alone grants no permission to contact another provider. A listed conditional recipient can still require an availability check.
- If execution stops with `execution_recipient_changed`, inspect the activity and request a fresh preview. Check `reconfirmation.stage`, `provider` and `reason` in the selection. For `pending_test_failure`, compare `attemptReportId` with the stored isolated test report. Confirm only if the pending work and current settings are acceptable. The Factory can resume unsent triage from the matching private report without rerunning the suite or replaying applied proposals. Never retry automatically after an uncertain send.
- A manual isolated run can replace the pending report. For `test_result_replaced`, inspect the latest report and request a fresh start preview. Compare its `attemptReportId`, stage and provider. An untriaged failure requires confirmation for `test-triage` with `pending_test_failure`. A completed replacement requires confirmation for the review stage, such as `quality`, with `test_result_replaced`. A further replacement while queued invalidates that confirmation even if the provider is unchanged. Confirm the latest work locally. The Factory retains earlier reports and can continue without repeating the suite.
- For `test_validation_changed`, restore the activity's recipe and compatible installation or run compatible isolated tests. Check the resulting evidence before requesting another preview. A stale preview cannot authorize the replacement.

If a dialog closes, a request times out or the state changes, inspect the activity list, progress and diagnosis before making another decision. The earlier action may already have succeeded. Never resend automatically, switch providers, authorize paid fallback or expand sharing to bypass a blocker. Stop at human review.

### C. Add a manual connection

Open **Connections → Add connection** (`Conexões → Adicionar conexão`). Choose a remote MCP server, a local MCP server or a CLI account. These connections let you run selected reads yourself. They do not change the execution worker, grant tools to agents or automatically attach results to activities. Keep using the dedicated GitHub, Jira and Linear flows for their existing integrations.

#### Remote MCP over HTTPS

1. Choose **Remote MCP · HTTPS** (`MCP remoto · HTTPS`). Enter a descriptive name and the server's actual Streamable HTTP endpoint, such as the fictional `https://mcp.example.com/mcp`. Use a public HTTPS hostname on the default port with no credentials, query or fragment. The generic client requires public IPv4 resolution and rejects redirects.
2. Choose **OAuth** for a server with same-origin authorization, or **Environment reference** (`Referência de ambiente`) for a privately configured bearer credential. For the latter, first follow the [registry setup](OPERATIONS.md#private-connection-profiles) and enter only the authorized variable name, for example `EF_CONNECTION_EXAMPLE`. Never paste a token into a form.
3. Choose **Register server** (`Cadastrar servidor`). Registration saves the endpoint without connecting. Choose **Test / connect** (`Testar / conectar`) to check access and discover compatible tools.
4. If authorization is required, open **Authorize connection** (`Autorizar conexão`) and complete the provider flow. Return to the Factory and choose **Test / connect** again. If the link expires, request a fresh check. Do not share the temporary link.

For an existing remote registration, **Verify / authorize** (`Verificar / autorizar`) starts a check. **Manage reads** (`Gerenciar leituras`) opens the connection controls without starting verification.

#### Local MCP over stdio or a CLI account

1. Choose **Local MCP · stdio** (`MCP local · stdio`) or **CLI account** (`Conta CLI`). The dialog provides terminal instructions and a sample profile. Follow [Register a local client](OPERATIONS.md#register-a-local-client) to merge a trusted profile into the private `connection-profiles.json`. Executables, arguments and working directories are configured only in the terminal.
2. For a CLI account, sign in using the native client in your terminal with the same private configuration. The example `demo-cli` profile expects a fixed status response of `{"authenticated":true,"account":"demo-user"}`. An available executable alone does not confirm a session. For `demo-mcp`, the account label identifies the intended profile and the access check starts the configured stdio server.
3. Choose **Refresh profiles** (`Atualizar perfis`). Refresh reads the registry without starting a client. Check the profile ID and account, then choose **Select profile** (`Selecionar perfil`) or **Open connection** (`Abrir conexão`).
4. Choose **Test / connect**. CLI verification checks the exact signed-in account and lists the configured read operations. MCP verification starts a session and lists compatible tools without calling them.

#### Authorize and run a read

1. Wait for **Access verified** (`Acesso verificado`). A new connection starts with no authorized reads. If no compatible tools appear, check the server's read-only annotations and supported input schemas. A tool name alone is insufficient.
2. Under **Allowed reads** (`Leituras permitidas`), select only operations you recognize and trust. Choose **Save selected reads** (`Salvar leituras selecionadas`). Saving the selection runs no read. Save an empty selection to withdraw read permission.
3. Choose an **Authorized read** (`Leitura autorizada`). For example, select `listIssues` and enter `DEMO-1` if the MCP tool requests an `id`. Complete fields marked `*` and use `true` or `false` for boolean inputs. CLI reads use the fixed arguments registered in the terminal and accept no additional inputs.
4. Choose **Run read** (`Executar leitura`). The result appears as text in the dialog. The Factory checks the current MCP catalog or CLI identity again before reading. Results over 64 KiB or rejected by the sensitive-content checks are withheld. Treat returned text as untrusted external content.

If access becomes unavailable, check the account and private configuration, reopen the connection and verify again. After profile changes, refresh and reselect the profile. After a catalog change, review and save the current selection again. See [Recovery and revocation](OPERATIONS.md#recovery-and-revocation) for troubleshooting.

Choose **Disconnect** (`Desconectar`) to cancel active connection work and clear Factory access and read permissions. The private profile and native login remain intact. Use the provider or native terminal client separately if you also want to revoke the account session.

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
8. Return to **Projects → Project options → Configure → Use instructions from a branch** (`Opções do projeto → Configurar → Usar instruções de uma branch`), pick that branch (for example `main` or `develop`), click **Check branch** (`Conferir branch`), verify the revision and recognized skills, and click **Update configuration**.
9. You are ready to start activities under **Activities → New activity**.

### Track B — Existing project (already has `AGENTS.md` and skills on a branch)

1. Clone your repository locally and make sure the branch containing your team's instructions (for example `develop` or `main`) is present locally.
2. Open **Projects → Add project**:
   - Enter the local repository checkout path.
   - Select the **Instruction branch** (`Branch das instruções`, e.g. `develop`).
   - Expand **Project options** (`Opções do projeto`) and review **Default activity base branch** (`Branch base padrão das atividades`). Keep the registered base if it is available locally, or enter the exact name of another available branch. For a project without a registered base, leave the field blank to request a suggestion. The preview first checks the locally available symbolic `origin/HEAD` target. If that target cannot be verified, it suggests a branch only when exactly one of `main`, `master`, and `develop` exists as a local branch. Choose the instruction branch independently. Hotfixes use the activity base unless you set a separate branch in the optional hotfix base field.
3. Click **Check branch** (`Conferir branch`) to preview the effective activity base, the exact instruction commit SHA, recognized skills, missing optional skills, and worktree procedure (plain Git worktrees by default, or a verified project wrapper). The suggestion reflects local Git references at the time of the check. If the preview reports no unique suggestion or an unavailable registered base, enter the exact name of an available branch and click **Check branch** again.
4. Confirm the activity base shown in the preview, then click **Register project** (`Cadastrar projeto`) or **Update configuration** (`Atualizar configuração`) when editing an existing registration. If you edit the configuration or the preview expires because the configuration changed, check the branch again and review the new preview before saving. Registration never starts model calls, bootstraps, or project commands.
5. Open **Activities → Execution settings → Check project readiness** (`Configurações de execução → Ver o que falta configurar`) to verify which activity profiles are unlocked (zero model calls). If your repository provides project hooks (`.codex/hooks/`), click **Inspect agent hooks** (`Conferir hooks do agente`), review the executable files and digest, and authorize them explicitly.
6. You are ready to start activities under **Activities → New activity**.

### Track C — Fast path: Read-only PR Review in 60 seconds (no repo setup required)

1. Register any local Git checkout under **Projects** (no `AGENTS.md` edits required to try a bounded review).
2. Either:
   - Open **Activities → New activity → Review changes** (`Revisar alteração`), enter the review goal, paste a GitHub PR link (plus optional Jira/Linear issue links), create the draft and start the review, or
   - Open **Factory Reviews** (`Reviews da Factory`), choose two local Git refs (`base` and `head`), check the Quality and Code Review selections, and preview the exact packet. Both stages can use one provider, or you can select a different provider for either stage. Inspect each recipient, model and applicable effort before authorizing the displayed digest. Code Review also receives the Quality report.
3. Read the consolidated verdict, PR-impact findings, CI validation gaps, and contextual Q&A in the dashboard, or export a standalone HTML report. Nothing is mutated locally or posted to GitHub.

### Find work on the production floor

**Projects** opens on the production floor. Choose **Add project** for your first checkout. Choose **New activity** (`Nova atividade`) for the active project or **Start activity** (`Iniciar atividade`) on a specific project card to open that project's activity chooser. Expand **Project options** on the card for configuration, skills, validation recipes, setup checks and Git preparation.

- **Planning**, **Implementation** and **Review** show open activities for the active project, with running, queued and waiting counts. Select a station to open its activities. **Review** includes work awaiting human review even after the last automated stage finishes.
- Expand the attention summary to see pending actions and usage warnings across projects. **Open** selects the corresponding project and displays the activity without starting it or approving anything.
- In **Activities**, expand **Execution settings** for readiness checks, workflow templates, concurrency and desktop notifications. **Stage visuals** (`Sala em pixel art`) toggles the pixel-art view.

### Choose an activity or workflow

Open **New activity** on **Projects** or **Activities**. The chooser shows built-in profiles, reusable flows saved for the selected project and workflow templates when supported. Each option shows its stage sequence. Options marked **Setup required** remain visible with the configuration details available for that project.

- Type in **Search by name or stage** to filter the choices. Search ignores case and accents. Clear the field to restore the list. Profiles and project flows remain usable while templates load or if templates are unavailable.
- The most used choices appear first. Each activity in the project's history counts once, including drafts. Opening the chooser and searching do not count. Renaming a saved flow preserves its history. With equal counts or no history, built-in profiles follow their default priority, followed by project flows and templates sorted by name within each group.
- Template usage is an estimate. The chooser checks activity goals for a matching template revision marker in the same project and profile. A single compatible match counts toward that revision. Missing or ambiguous matches count toward the underlying profile, as do activities for a profile whose template history lookup failed. A copied marker can affect the ranking. The ranking never grants approval or changes the selected revision.
- Select a profile, flow or template to open its form. Choose **Create new flow** (`Criar novo fluxo`) to build a reusable workflow, or **Edit** on a saved flow to change it. See [section 7](#7-turn-existing-project-skills-into-stages--custom-activities).

On **Activities**, **View all activity types** still offers direct profile shortcuts. Actions with a prefilled request can open the form directly. Links to existing activities and findings open their requested details.

### Search and filter activities

Choose **List** (`Lista`) or **Kanban** on **Activities**. List is the default. The browser remembers your last choice independently of **Stage visuals** (`Sala em pixel art`). Use the two view buttons with the keyboard and open cards through their existing controls.

Kanban arranges the filtered activities in status columns such as **Queued**, **Running**, **Waiting for parts**, **Awaiting a decision**, **Blockers and errors**, **Human review**, and **Completed**. Drafts and other states have their own columns when present. Each visible activity appears once, and column headings count the activities currently visible in that column. Cards show the status, stage and grouping context, with the next action, execution time, recorded token count and last recorded provider when available. The provider label reflects recorded history. Check the next execution preview for the upcoming route.

On a narrow screen the columns stack. Search, filters, station selection, archived history and live updates apply to both views. A status update can move a card to another column. Use the existing detail actions to manage the activity. The board is read-only and cards cannot be dragged between columns.

Press `/` outside an input or dialog to focus **Search by title or goal**. Title matches appear immediately. After a 250 ms typing pause, matching goals from the active project join the results. Search treats text literally, ignores case and accepts up to 200 UTF-16 code units. If goal search is unavailable, including on older servers, the interface indicates that only title matches are available.

Status counts reflect the current search and station. **Running** includes queued activities. **All** excludes archived activities. To search archived history, remove the station with its **×** control and choose **Archived**. Removing the station keeps the search text. Choose **Reset filters** or press `Escape` in the search field to clear the search, station and status filters together.

### Turn recurring review findings into a follow-up

Open an activity and choose **Browse prevention history** (**Consultar histórico de prevenção**) in **Review prevention** (**Prevenção de recorrências**). Use the picker to select an eligible earlier activity in the same project. For example, a fictional conversion feature might show the same empty-denominator check in Quality and in a later Code Review. Use the stage, round and result references to verify the recurrence. An empty report means no recurring cause was recorded. An unavailable report means the Factory could not verify eligible completion from the retained evidence.

Select an eligible recommendation and choose **Preview prevention draft** (**Conferir rascunho de prevenção**). Documentation and skill destinations must be covered by the project's configured `instructionPaths`. If the configuration covers `docs/conversion-checks.md`, select the documentation recommendation and enter that path under **Alternative destinations** to preview it. Check the source activity, destination path, revision and digest. Review the displayed activity limits, including stage attempts, remediation rounds, calls per provider and the token limit, which can be unlimited. If the project uses a separate instruction branch, check the displayed branch and explain any base exception in the decision reason. A missing required skill or an incompatible instruction source blocks preparation. Resolve the configuration and request a fresh preview. If the evidence or selection changes, review the current report and preview again. If the effective limits change, review a fresh preview before confirming.

Choose **Create linked draft** (**Criar rascunho vinculado**) after recording your reason. The draft opens separately with a link to its source. Start it explicitly, review the plan and decide on the file proposals. Prepare a validation script in its own draft and stop at human review. The prevention flow does not run the generated script.

The authenticated local CLI uses the same flow. Put `{"projectId":"demo-project"}` in `history.json` and `{"projectId":"demo-project","id":"demo-activity"}` in `report.json`, substituting IDs from your installation. Run `node src/cli.mjs task.prevention-list history.json`, then `node src/cli.mjs task.prevention-report report.json`. Copy the selectable recommendation ID from the report into `recommendationIds` alongside the project and activity IDs in `preview.json`. If the project's `instructionPaths` covers the example document, add `"destinationPaths":{"documentation":"docs/conversion-checks.md"}`. Run `node src/cli.mjs task.prevention-followup-preview preview.json`. After reviewing the preview, copy the same input into `confirm.json` and add the returned `digest`, `"confirm":true` and your decision `note`. Run `node src/cli.mjs task.prevention-followup-prepare confirm.json` to create or recover the linked draft. See the [command contract](API_CONTRACT.md#review-prevention) for paging and eligibility.

#### Prevention command reference

At human review handoff, eligible workspace activities record a local prevention summary and a `review_prevention_recorded` event. The same rule applies to standard, custom and Full Auto flows. Execute must have advanced under an approved plan, and the final Quality and Code Review results must have advanced with complete assessments on the final reviewed baseline. An approval with outstanding external validation can qualify when static inspection is complete. The report requires no provider call and grants no review or validation approval. Failed, paused and partial flows do not qualify while in those states. During remediation after handoff, the previous prevention summary is hidden from activity reads. A new eligible handoff publishes the updated summary for the newly reviewed baseline. Prevention follow-ups and their continuations are excluded.

The report groups compatible recurring findings across the recorded Quality and Code Review results. Each cause includes a count, stage and result references, remediation round when available, and recorded dispositions. Failed attempts appear separately. Guidance is marked `documented` when a reference can be verified in the frozen instructions, or `possible_guidance_gap` when the available evidence cannot establish existing guidance. Recorded output retries can suggest investigating orchestration. Only compatible occurrences marked `must_fix_in_scope` and selected for remediation throughout can offer selectable recommendations. Optional, rejected, untriaged and conflicting findings grant no authority.

| Command | Input and result |
| --- | --- |
| `task.prevention-list` | `{projectId,id?,offset?}` returns `{projectId,activities,nextOffset}`. Each activity includes `id`, `digest`, `baseline`, `recurrenceCount` and `failedAttempts`. An optional `id` restricts discovery within the project. The offset advances over up to 50 candidate activities, so an empty page can still have a `nextOffset`. |
| `task.prevention-report` | `{projectId,id,offset?,digest?}` returns `{projectId,id,report}`. Unverifiable completion returns `report: null` and `reason: "completion_unverified"`. An eligible report with zero recurring causes returns `recurrenceCount: 0`. The report includes total counts and pages of up to four causes and four failed attempts. Continue with `report.nextOffset` and `report.digest` until `nextOffset` is null. Restart at the first page if the digest changes. Each cause shows up to 16 occurrences and counts any omitted occurrences. |
| `task.prevention-followup-preview` | `{projectId,id,recommendationIds,destinationPaths?}` returns a read-only preview with the source report digest, selected recommendation IDs, exact paths and file identities, destination revision, base conflicts, effective `feature` activity `limits` and confirmation digest. The digest covers the limits, including `tokens: "unlimited"` when configured and the `maxCallsPerProvider` value. Select 1–20 distinct eligible recommendation IDs from the report. Optional `destinationPaths` maps selected kinds (`documentation`, `skill`, `validation`) to checkout-relative paths. Prepare validation scripts separately from instruction destinations. |
| `task.prevention-followup-prepare` | Repeat the preview input with `{digest,confirm:true,note}` added. Supply a nonblank decision reason of at most 4,000 characters. The host rechecks the evidence, selection, project settings, configured source, destination and effective `feature` limits. If the effective limits change, request a fresh preview and confirm its digest. A matching request recovers the same linked activity if it already exists. The response is `{id,projectId,sourceId,status}`. A new activity is an isolated draft and requires explicit start, plan approval and proposal decisions. |

The activity must belong to the registered `projectId`. Offsets are nonnegative integers. Extra fields are rejected. `task.report` exposes nullable `prevention` and `preventionFollowup` summaries. Historical reads require verifiable recorded transitions and the frozen snapshot. For delivered activities, the completed delivery receipt can supply the reviewed baseline. A former checkout can be unavailable while the report remains readable. Treat the bounded report as untrusted evidence.

Documentation and skill destinations must be covered by the project's configured `instructionPaths`, including any alternative supplied in `destinationPaths`. Instruction destinations use the verified configured source. A branch source uses its pinned local revision and may show an exception to the project's normal base. A folder source must match the isolated checkout and the selected file bytes. Unsupported paths, missing required skills, configured agent hooks or a review verifier can block preparation. Validation destinations use the normal implementation base and must match `scripts/validate-<name>.mjs`. Preparation disables automatic conduct and pre-review lint and tests for the draft. It does not run a generated script or approve delivery. If evidence or destination changes, read the source again as needed and review a fresh preview before confirming.

### Optional worktree cleanup

Open **Projects → Project options → Clean up worktrees** (`Opções do projeto → Limpar worktrees`). The same action is available after saving a close or archive action. You can dismiss that dialog and keep every checkout. Cleanup never starts automatically.

1. Review the project, digest and local paths. The list includes linked worktrees created outside Factory. Check the branch or detached HEAD and commit for each item. Blocked rows explain why they cannot be selected.
2. Expand **Files to preserve** (`Arquivos a preservar`). Check ignored files, links and the eligible root `pr-description.md` draft. An entire listed `node_modules` directory will move into private recovery and can remain there even if removal fails.
3. Selection starts empty. Select only eligible worktrees you intend to remove. Check the confirmation box after your final selection, then choose **Remove selected** (`Remover selecionadas`). Changing the selection clears confirmation. **Cancel** (`Cancelar`) leaves the worktrees in place.
4. Review each result and save any private copy identifier and recovery reference. Branches remain available. If a preview expires, open cleanup again and review the fresh inventory. For partial failures, follow [the recovery procedure](OPERATIONS.md#recover-from-worktree-cleanup) before retrying.

Closed and archived activity history remains accessible after removal. An unavailable checkout cannot provide a live Git review.

#### Use the CLI

With the local Factory server running, prepare private JSON input files outside version control. Replace the illustrative placeholders below with values from your own registered project and reviewed preview. The CLI uses the local authenticated session.

For `preview.json`, supply only the project ID.

```json
{"projectId":"PROJECT_ID"}
```

```sh
node factory/cli.mjs workspace.cleanup-preview preview.json
```

Inspect `candidates`, including each `status`, `blockers` and `preserve` list. For `apply.json`, copy the exact returned `digest` and only the eligible candidate IDs you selected. Set `confirm` to `true` only after reviewing the removal and preservation details.

```json
{
  "projectId": "PROJECT_ID",
  "candidateIds": ["ELIGIBLE_CANDIDATE_ID"],
  "digest": "EXACT_PREVIEW_DIGEST",
  "confirm": true
}
```

```sh
node factory/cli.mjs workspace.cleanup-apply apply.json
```

Check every entry in `results`, including `reason`, `recoveryId` and `recoveryRef` when present. A successful request can contain failed items. See the [command contract](API_CONTRACT.md#optional-worktree-cleanup) for the response fields.

### Close work delivered outside Factory

Use the dashboard, administrative MCP or CLI when you committed, pushed or merged activity work yourself and the activity is still open. Factory compares the reviewed content with the registered repository and, when the GitHub connection is available, with the pull requests for the activity branch. The check runs only on demand. It never fetches, changes branches or worktrees, or starts a model.

Reviewed content means the last applied proposal content for each path of the activity. A branch name, card key, missing worktree or deleted branch never proves delivery.

#### Dashboard

1. Open **Activities**, select the project and choose **Check outside deliveries**. The dialog shows how many open activities have been checked out of the total and follows the remaining pages. Closing the dialog stops further page requests. If a page fails, the dialog keeps the results received so far and marks the check incomplete. Loading or refreshing the dashboard never starts a check.
2. Expand **Check results** or open an activity. The card and details show the last known state, check time and **Stale** when the activity record has changed. Review the reasons, pull request number and state, differing paths, IDs of other activities sharing the branch or worktree, and the total and listed paths of any local work at risk. Check again when the evidence may have changed.
3. Choose **Preview closure** for a batch of up to 50 activities. Eligible activities appear first in the check results. Larger sets have separate preview buttons. The preview groups activities under **Eligible for closure**, **Local work at risk** and **Undetermined**. The last group includes other ineligible states such as `no_changes`. Each item retains its own state and reasons.
4. Review the warnings for an open pull request, content changed after review or a shared branch or worktree. Compare differing files and check the other activities before deciding. Only eligible activities can be selected. Every checkbox starts clear, even when the service suggests an item with `preselected: true`.
5. Select the activities to close, enter a **Closure reason** of up to 1,000 characters, confirm the selection and choose **Close selected**. Changing the selection clears confirmation. **Cancel** leaves the activities open.

Factory checks the preview digest and selected activities again before closing. A mismatch closes nothing. If the preview changed or was rejected, choose **Create a new preview** and review the selection again. If the dialog reports **Outcome unknown** after submission, inspect every selected activity before deciding what remains to be done. Factory does not resend the closure automatically.

Read **Closure results** for each activity, including the reason for any **Not closed** result. A later failure leaves earlier closures in place. Closure preserves worktrees, branches and files. An open pull request stays open.

#### Administrative MCP

If `listDigest` changes across pages, discard the partial list and restart at offset zero. This also applies to CLI checks. The dashboard reports an incomplete check when membership changes.

Use `factory_delivery_check` with `projectId` and follow `nextOffset` using `offset` to check open activities. For a closure preview, supply `projectId` and 1–20 distinct `ids` without `offset`. Review the states, reasons, pull requests, counts and filtered relative path samples. A list can be incomplete even when the reported total is larger. If `pathsOmitted` is true, inspect the evidence locally.

Request `factory_delivery_close` with the same `projectId`, `ids` and `digest`, explicit eligible `selectedIds` and a required `note` of up to 1,000 characters. Confirm the full preview and selection in the local desktop dialog. This closure has no mobile form. Review each result. For `delivery_changed`, obtain a new preview. For `uncertain`, inspect the selected activities before another decision and do not automatically repeat the request. See [Guided operations](GUIDED_OPERATIONS.md#close-work-delivered-outside-factory) for response limits and compatibility.

#### CLI

1. Check the open activities of one project. For `check.json`, supply the project ID.

   ```json
   {"projectId":"PROJECT_ID"}
   ```

   ```sh
   node factory/cli.mjs task.delivery-check check.json
   ```

   Each page covers up to 50 activities. Repeat with `offset` set to the returned `nextOffset` until it is null. To check specific activities, send `ids` with 1 to 50 activity IDs and omit `offset`.

2. Preview the closure. For `preview.json`, supply the activities you want to review.

   ```json
   {"projectId":"PROJECT_ID","ids":["ACTIVITY_ID","OTHER_ACTIVITY_ID"]}
   ```

   ```sh
   node factory/cli.mjs task.delivery-close-preview preview.json
   ```

   Review `state`, `eligible`, `evidence`, `pull`, `differingPaths`, `sharedWith`, `atRisk` and `reasons` for every item. An open pull request can still change or be closed later.

3. Confirm the closure. For `close.json`, repeat the same `ids`, list only the eligible activities in `selectedIds` and copy the exact `digest`. The note is required and accepts up to 1,000 characters.

   ```json
   {
     "projectId": "PROJECT_ID",
     "ids": ["ACTIVITY_ID", "OTHER_ACTIVITY_ID"],
     "selectedIds": ["ACTIVITY_ID"],
     "digest": "EXACT_PREVIEW_DIGEST",
     "confirm": true,
     "note": "Merged by the team outside Factory."
   }
   ```

   ```sh
   node factory/cli.mjs task.delivery-close close.json
   ```

   Factory reads all evidence again before closing. If anything changed, it rejects the whole request and closes nothing. Request a new preview. After that check, each activity closes separately, so inspect every entry in `results`. A `failed` entry with `activity_changed_or_active` leaves that activity open and keeps earlier closures.

Closure is administrative. It preserves the status, plan, approvals, findings and history. The organization note records your reason, the state, the evidence commit and the pull request. To undo it, send `{"id":"ACTIVITY_ID","action":"reopen","note":"REASON"}` to `task.organize`.

#### Delivery states

| State | Meaning |
| --- | --- |
| `merged` | All reviewed content appears together in one commit of the base history, or a merged pull request is confirmed and carries the work. This covers merge commits, squash merges and rebases. |
| `pull_request_open` | GitHub confirms one open pull request from the activity branch to its base. The state alone does not prove that it contains the reviewed content. |
| `pushed_without_pull_request` | The remote-tracking branch has its own commits on the reviewed paths and GitHub reports no matching pull request. |
| `local_changes_only` | Work exists only locally. |
| `no_changes` | The activity is read-only, or it has no net reviewed change and its worktree is clean. This includes a clean activity with no applied proposals on an already pushed shared branch without a pull request. It reports `no_reviewed_content` and is ineligible for closure. |
| `undetermined` | The evidence is missing, conflicting or beyond a limit. Read `reasons`. |

Common reasons include `base_reverted` when the base returned to earlier content, `content_not_proven` when the reviewed content was not found, `pull_request_closed` for a pull request closed without merge, and `github_login_required` or `github_unavailable` when the pull request state is unknown. Without GitHub, local evidence is still reported.

Factory uses the activity's base branch when it is a known branch other than the activity branch, and otherwise the project's `baseBranch`. It reads `refs/remotes/origin/<base>` when present and uses the local base only when that ref is absent. These refs can be out of date because the check never fetches. Update them through your normal Git workflow before checking again.

#### Eligibility

An activity is eligible only when its state is `merged` or `pull_request_open`, delivery is proven, no local work is at risk and the activity is idle. A missing worktree does not block closure when the content is proven elsewhere.

- **Open pull request.** The reviewed content must match the pull request head. The item is never preselected.
- **Closed pull request.** The item is eligible only if the reviewed content is proven in the base. It is never preselected.
- **Changed after review.** `changedAfterReview: true` means that you edited the reviewed files before delivery. `differingPaths` lists the files that differ. This requires an open or merged pull request from the activity branch in the same repository, a head commit available locally that contains the local tip, changes to the approved paths, a clean worktree on that branch and nothing unpushed. It does not prove that the edits preserve the reviewed behavior. Compare the files before selecting the item. It is never preselected.
- **Shared branch or worktree.** Each activity is evaluated by its own reviewed paths. `sharedWith` lists the other open activities, and the item is not preselected. Unproven local work in a shared worktree blocks all of them.

`preselected` is only a suggestion in the response. `task.delivery-close` acts on the explicit `selectedIds`.

#### Local work at risk

`atRisk` lists up to 100 paths that are `uncommitted`, `untracked` or `unpushed`, and `atRiskCount` gives the total. Closure stays blocked until their content is proven in the base or in the head of an open or merged pull request. Files ignored by Git are not reported, so check them yourself before removing a worktree.

#### Limits and saved results

A run stops after 60 seconds. Each Git read has 5 seconds and each GitHub read has 15 seconds. A run queries up to 20 distinct branches on GitHub and reads up to 200 matching commits per history search. Reaching a limit adds a reason and never makes an activity eligible. Retry with fewer `ids`.

`overview` and `task.inspect` include the last result as `outsideDelivery`, with its `checkedAt` time. `stale: true` means that the activity record changed after the check. Reading it starts no Git or GitHub request, so later repository changes appear only after another check. Results stay in memory and disappear when the service restarts. The field is absent until the activity is checked.

---

## 4. Run your first Feature Delivery activity (`Implementar`)

1. Select the active project in the top bar and choose **New activity** on **Projects** or **Activities**. Select **New feature** (`Nova funcionalidade`) or **Hotfix** for a fix.
2. The form focuses the goal first. Describe the intended outcome and acceptance criteria. Expand the optional title, image attachments or source import controls as needed. You can import a Jira/Linear link via your configured connector for context. For an identified card, the hotfix working branch is `fix/<CARD>`.
3. Check the selected workflow and choose a workspace. Expand **Type, stages and execution controls** to inspect the stages and adjust worker routing. Use **Change type** to select another profile or project flow. A template shows **Fixed revision** and locks its profile and stage selection. For a new implementation workspace, prepare the default remote base and check the remote name, comparison and starting refs, full SHAs and working branch. If the fetch fails, retry it or explicitly select a local revision and check its resolved SHA. You can also select an existing workspace.
4. Check the comparison and starting refs against the expected branch for the selected profile. A new hotfix workspace created from an imported PR also requires base confirmation. If the preview reports a conflict, change the selection and preview again or enter a reason for the displayed exception. Create the draft and inspect its recorded base before starting.
5. Review the delegation settings before starting. You still approve the displayed plan digest. `autoConduct` can apply verified proposals and route required in-scope fixes after plan approval. `delegateProposals` lets an authorized agent decide in-plan proposals. `delegateLintFixes` covers eligible ESLint fixes on changed lines in approved paths. Decisions use the applicable digests. The activity stops at `ready_for_manual_review`, and delivery requires separate authorization.

### Read progress before deciding

#### Set budgets before creation

Open **Budget defaults for new activities** in Settings or **New activity budgets** in guided setup. From chat, use `factory_configure` with the shared `projectId` and `section: "settings"` to open local settings. Choose a profile across projects, the current project or a profile in that project. Select **No activity token limit** and confirm the displayed preview. To restore a finite default, edit the same scope, enter a finite token limit and confirm the new preview. You can also remove the token override to inherit the next applicable default. Keep the other fields you want to retain when replacing defaults. Existing activities keep their limits.

For a single desktop draft, choose **Set this activity budget and choose flow**. In the browser creation form, use **Activity token limit** to inherit the default, enter a finite limit or choose **No activity token limit**. Each field uses the activity override first, followed by the project and profile combination, project, profile and built-in defaults. Check the effective values and their origins before confirming. After a stale preview, review the current values again.

From chat, add `"tokens": "unlimited"` to an otherwise complete `factory_create` or `factory_review_batch` request. For example, on a synthetic project with an unlimited default, send `"tokens": 250000` to give the new draft a finite ceiling. Omit `tokens` to inherit. Review the effective budget in the confirmation, then open the created activity to inspect its usage and saved limit.

| Setting | Accepted value | Built-in value |
| --- | --- | --- |
| Activity token limit | Integer from 1,000 through 10,000,000, or `"unlimited"` | 1,000,000 |
| Total attempts | 1–50 | The greater of 12 and the provider call cap |
| Calls per provider | 1–50 | 3 for reviews or 9 plus 3 per implementation correction round |
| Correction rounds | 0–5 | 3 for features and 0 for read-only reviews |

The guided limits count uncached input plus output, pause between calls when an applicable limit is reached and disable automatic format repair. An unlimited token setting keeps the usage count visible and removes token-based pauses and warnings. Attempt, provider call, correction round, time, service-wide daily and subscription limits still apply. A provider cap also suppresses automatic test triage and optional decision assessments. For a batch of PR reviews, check the limits for each draft and review the start previews separately from creation.

With an administrative MCP connection to a shared project, `factory_token_defaults` can change just the counted-token default. Omit `profile` for the project-wide value or select `feature` or `code-review` for that project's profile. A status result of `inherit` means the selected scope has no token override. New activities use the next applicable default. Other limits in the selected scope are preserved. Use `factory_budget` when you intend to change the budget of an existing activity.

Replace `PROJECT_ID` with the shared project ID. Each line is a separate prompt.

```text
Call factory_token_defaults with {"projectId":"PROJECT_ID","operation":"status"}.
Call factory_token_defaults with {"projectId":"PROJECT_ID","operation":"set","profile":"feature","tokens":3000000}. Open the form for me to review.
Call factory_token_defaults with {"projectId":"PROJECT_ID","operation":"set","profile":"feature","tokens":"unlimited"}. Open the form if the service supports this value.
Call factory_token_defaults with {"projectId":"PROJECT_ID","operation":"set","profile":"feature","tokens":"inherit"}. Open the form for me to review.
```

Review the project and profile, previous and proposed token values, preserved limits and digest in the form. The common-base service accepts integers and inheritance. `unlimited` removes the token ceiling on a supporting service and leaves other limits in effect. If the result is uncertain, inspect the same scope with `operation: "status"` before requesting another change.

#### Authorize one explicit Quality retry

Start an eligible new feature from the interactive desktop. Review the displayed checkout, provider selection, limits and sharing details. Sending context can include the goal, instructions, evidence, changes and accessible checkout files. Limits are checked between calls, so a running call can exceed a finite token limit.

Choose **Send context once** for ordinary confirmation. When available, **Send and allow one resume** grants optional permission in that same window. This choice requires a new workspace feature with assisted or automatic conduct, a verified local Codex account, an explicit Quality model, one Quality stage and a separate Code Review. The permission becomes usable only after approval of the matching plan and delegation. It lasts up to 30 minutes from the initial decision in the current service session.

When offered, **Send and allow one technical recovery** is a separate choice. It permits one explicit Quality resume within 30 minutes in the same service session only when the final local client check prevented sending and the Factory retained private proof. Check for `verified_unsent` in the consent history. Restore client verification and use the same installation, account, version, approved input and limits. Review the technical resume dialog. The original reservation remains counted. Cancellation, revocation, expiry, a changed client or an uncertain send prevents reuse. A technical permission cannot authorize a retry after provider capacity failure.

If the model or service tier changes while an authorized local Quality retry is queued, the retry fails with `Local authorization changed` before reservation. Inspect the activity and obtain fresh authorization. An ordinary protected start can instead pause for `activity_model_changed`. Review the scheduled settings before confirming again.

If Quality ends with a verified provider capacity failure and you selected **Send and allow one resume**, open the activity again from the interactive desktop and choose **Resume Quality**. This action consumes the one-time permission without another provider-send confirmation. The Factory never retries in the background. It rechecks the failed attempt, account, provider, model, effort, speed, runtime, project, workspace, frozen instructions, approved scope, shared input, validation evidence and limits. Subscription, included usage, zero-credit, readiness and budget checks still apply. A retry consumes another attempt.

Choose **Revoke authorized Quality resume** in the activity menu, or **Revoke** in the resume dialog, to withdraw permission. Cancelling the resume also ends permission. A decision expires after five minutes. A service restart, missing proof, changed context, intervention, rejection, cancellation or exhausted authorization prevents reuse. Request another start explicitly and use ordinary confirmation when available. Resolve any remaining blockers first. If a request fails during transport, inspect the activity before trying again.

Permission stays with this activity. Existing activities and continuations inherit no permission. Chat messages, MCP arguments and HTTP request fields cannot grant it. The activity history records sanitized `local_provider_consent` events. Plan, scope and proposal decisions, independent review, final human review and publication retain their own controls.

#### Interpret external validation results

For an external failure, review all reported paths before choosing a correction. The approved plan determines ownership. The forecast and manual correction use implementation, OpenAPI and other documentation groups in that order, within one round, followed by full reconciliation. Markdown approved as implementation stays with implementation. Empty paths allow manual triage against available implementation scope. Out-of-scope, omitted, ambiguous, artifact and unsupported repair paths are rejected. External evidence alone never starts a correction.

Check the latest compatible result for each run or linked item. For example, if `run-42` changes from `failed` to `pending`, the previous failure leaves the active review context and the check stays open. A later `failed` result activates it again. An independent failure for `run-43` remains active. Earlier records stay in the evidence history. Only a complete passing result linked to a review condition closes that condition.

Open the activity and check its current stage, recorded progress, remaining work, blockers and next action. The dialog updates the progress line when the next action or provider warning changes, even if the counters stay the same. A pending human decision can stop progress even when capacity remains. Older activities may lack some evidence. For an interrupted activity, inspect the recorded reason and resolve the blocker before resuming.

Before approving the plan, compare the projected stages for the selected route. Review the projection again after changing the selection. At a findings or proposal decision, check which correction groups remain and which later stages depend on the applied changes. A proposal can qualify for a shorter route only after the host verifies its application.

Until the next documentation assessment finishes, later OpenAPI and documentation stages can appear or disappear. Count conditional stages when checking available capacity. The minimum estimate excludes them. A required documentation correction before the assessment still counts separately. Check the updated schedule after the assessment finishes.

Review the start projection and any scheduled model settings before sending. When the activity lacks a sample, the Factory can use matching stage, provider, model, profile and accounting evidence from recent local project history. Check the sample count for each stage. An unknown upper bound means some stages lack measurements. The first draft start records an initial projection for later comparison. Estimates confer no execution permission.

Compare calls by provider with the available reservations. Check attempts, correction rounds and counted tokens separately. A single round can include code, OpenAPI and other documentation. Unknown token usage and sparse samples make the estimate uncertain. Allow for additional findings and retries. A capacity warning leaves the limits unchanged.

If you reach the round limit while an ordinary findings decision is pending, use the manual correction forecast even when delegation is enabled. Review the proposed limits and confirm the current budget digest only if you want to reserve another round. Cancelling keeps the existing limits. After confirmation, check the forecast again and select the findings separately to start correction. If a scope decision is required or correction groups have already started, check the owners and remaining groups shown for that route.

When approving an eligible initial automatic feature plan, you can check individual Markdown guides to authorize one later documentation extension. Leave all boxes unchecked to decide later. Review the conditional `documentation` provider when the execution preview includes it. If automatic conduct pauses for scope, review the proposed paths and their owners before confirming the displayed decision. A scope decision grants no additional execution consent. Only the matching hold can clear. Check the next action again for other blockers. Keep plan approval, scope changes and delivery decisions separate.

When a revised workspace plan awaits approval, review the complete plan, paths, documentation, exclusions, limits, checks and current permissions in the local confirmation. Check each repeated custom step and its provider. Confirm the displayed revision once, even when you previously delegated proposals. Cancelling leaves the decision pending. If the plan or activity changed, reopen it for a fresh confirmation. After a connection failure, inspect the activity before retrying because the command may already have succeeded.

Review the remaining mandatory causes and their repair paths together. Earlier decisions stay in history. The forecast and collective correction actions exclude findings already accepted, dismissed as false positives or marked out of scope on this baseline. If a review reports new validation failures, inspect the latest evidence and answer any pending question before continuing. A truncated summary may omit details. External evidence alone never authorizes changes.

With automatic conduct and proposal delegation enabled, eligible mandatory findings from `simplify` can proceed without another manual selection. After the last proposal is applied, the Factory verifies the approvals, workspace and proposal history and checks that the applied files do not overlap the repair paths. If verification fails, inspect the hold and decide the remaining findings manually. Assisted conduct still requires human triage. Resolve pending proposals, questions, scope and budget decisions separately. Automatic conduct stops at human review.

Open **Factory Improvements** and choose **All projects** or **Selected project**. Use **Analyze completion** on an eligible finished activity for its individual report. The desktop also presents completion indicators when you open the result. Compare recorded reservations, interruptions, elapsed time, repeated stages on the same revision, repeated decisions and missing tools. Compare projected and observed additional tokens only for activities with compatible accounting and available bounds. Check the comparable and uncertain activity counts. Missing measurements stay unknown. Neutral activity links open the corresponding history without displaying private titles in the analysis.

Use the report to investigate repeated stages, plan revisions, automatic holds, budget pauses and unusually long or high-volume activities. Start with the suggested validation step and use the separate local activity references to check the history. Compare equivalent activities before changing a workflow. The report runs on demand and makes no changes.

Use **Refresh** to include recent activity. The activity monitor continues running without recalculating the report. When you switch languages, wait for the preference to be saved and the recommendations to reload. If the page reports that it could not save the language, use **Refresh** to retry. Recommendations remain unavailable until the selected language is confirmed.

From the CLI, pass a JSON file to each command, for example `node factory/cli.mjs git.prepare git.json`. For a remote selection, run `git.prepare`, then pass the returned ID and digest as `gitSnapshotId` and `gitSnapshotDigest` in the `task.base-preview` and `task.create` inputs. Set `baseOrigin` to `remote` and copy the preview's `digest` into `baseChoiceDigest` for creation. For the local path, use `baseOrigin: "local"` and `revision` in both inputs and leave out the snapshot fields. If the selection conflicts with the convention, pass the reason in `baseOverrideNote`. Use `task.inspect` and then `task.start` with the draft's `id`.

To promote backlog cards, select the cards or use the ready selection, preview the base for each implementation, then confirm the batch. Question cards require no implementation base. In the CLI, use `task.triage-promote-preview` and `task.triage-promote` with the same selection and intended `start` flag. Supply the confirmed choices by card key as described in the [API contract](API_CONTRACT.md).
4. Walk through the explicit human gates:
   - **Gate 1 — Approve Plan:** Review target files, scope, and documentation impact. Answer any blocking questions if the worker paused.
   - **Gate 2 — Approve Diff Digest:** Inspect the exact before/after diff and content digest. Approving binds strictly to that digest; Factory verifies file state before writing to the isolated worktree.
   - **Verify & Review:** Run isolated `bwrap` lint, optional deterministic focused tests (see Section 5), Quality, and independent Code Review. Triage actionable findings.
   - **Human Handoff & Explicit Delivery:** Inspect the final diff, explanation, and evidence. Commit planning, hook approval, branch push, and draft PR publication each remain separate explicit decisions.

### Check workspace readiness

1. After creating the draft, open the activity's **Workspace validation** (**Preparação do workspace**) panel. It shows each tool's status, the dependency source and any differing manifest or lockfile paths. Use **Recheck workspace** (**Verificar novamente**) if the initial check is pending or after correcting a diagnostic. You can start planning while resolving a readiness issue. A readiness failure can block implementation only when the approved route still includes Quality or Code Review and the failing check is enabled. An isolated test recipe can block only when it applies to at least one path in the approved plan or already changed in the worktree. If no paths match at review time, the activity records `skipped_no_paths`. A check marked `not_declared` allows implementation to proceed. ESLint can also report `inconclusive` if the configuration probe reaches its file limit. Implementation can proceed, and review can lint the actual changed files.
2. If dependency inputs differ or principal ESLint verification fails and the panel offers **Preview installation** (**Prévia da instalação**), check the manager and version, install arguments, lockfile SHA-256 and private destination. The command shown is the manager name followed by its install arguments. For example, a project declaring `npm@10` can show `npm` version `10.8.1` and `npm ci --ignore-scripts --no-audit --no-fund`. Check that the full verified version matches the requested major or exact pin. The Factory can use a verified local npm distribution when the npm bundled with Node.js is incompatible. If the preview fails, check that a compatible local version is available and that a major-only declaration has exactly one supported root lockfile (`package-lock.json` or `npm-shrinkwrap.json`). If the host uses a locally cached Corepack distribution for pnpm or Yarn, the displayed digest also binds the private launcher selected by the host. Select **Approve installation** (**Aprovar instalação**) and enter an approval note to authorize the displayed digest. A stale preview requires a fresh preview and approval. This includes changes to the selected npm distribution's location or files even when its displayed version stays the same. The panel shows the status while the request runs and offers **Cancel installation** (**Cancelar instalação**).
3. After installation, review the refreshed checks even if the install status is `completed`. Fix any remaining issues and recheck. If implementation paused and the approved baseline still matches, use the activity's start/resume action to continue the approved stage. If workspace files changed the baseline, use a continuation. An integration recipe shown as ready still requires the separate confirmation in Section 5.

From the CLI, pass `{ "id": "<activity-id>" }` in the JSON file for `task.inspect`, `task.validation-check` and `task.install-preview`. For `task.install-approve`, pass the same `id`, the exact `digest` from the preview and a nonempty `note`. While approval is pending, call `task.progress` from another terminal with the same `id` to check `workspaceInstall.status` and `workspaceValidation`. Use `task.stop` with that `id` to cancel the request. After approval completes, read the returned `validation.checks` or inspect the activity again. Resume a blocked stage with `task.start` using the activity ID.

### Check merge validation after human review

Open the activity detail and read **Review status** (**Status da revisão**) and **Merge validation** (**Validação de merge**) separately. For example, **Approved with conditions** can appear with **Isolated tests** marked **Passed** and a full-suite condition marked **Pending**. A check that could not start has its own state and readiness reason under merge validation, when recorded. Older activities may show a check as unknown or not recorded.

- Under **Local checks** (**Verificações locais**), select the checks to run. Eligible ESLint, isolated tests and integration tests start selected. **Typecheck** (**Verificação de tipos**) and **OpenAPI validation** (**Validação OpenAPI**) require explicit selection and a recorded review on this baseline. Configure them under [Project validation recipes](#project-validation-recipes) first.
- Select **Preview pending checks** (**Prévia das verificações pendentes**). Verify the workspace, the working directory `.` at its root, the executable and each argument in the displayed JSON array, scope, environment, paths, prerequisites, timeout and exclusions. Changing the selection clears the preview and approval. Changing the display language preserves them. Confirm that the required services are available if integration is listed. Enter an approval note and select **Run approved checks** (**Executar verificações aprovadas**). If the preview expires, open a fresh one. If the reviewed workspace changed, create a continuation.
- Once the full suite has run on the reviewed content, select **Record external evidence** (**Registrar evidência externa**). Choose the full-suite condition under **Validation item**, enter the result and a plain run ID or credential-free HTTPS run URL without parameters or fragments, then confirm coverage of the entire item and save. A passing result closes that condition in **Merge validation**. The original verdict and condition text remain in the review record. Keep the condition pending if the run is still in progress or covered only part of the suite.
- To record an external run for a configured recipe, choose **Isolated tests**, **Integration tests**, **Typecheck** or **OpenAPI validation** under **Validation item**. The form selects the corresponding category. The form displays the recipe digest and includes it when you save. Confirm coverage only if the result covers the entire displayed recipe on the reviewed baseline. When a recipe is replaced, its previous result stays in the evidence history. The replacement needs its own result.
- Use the same **Validation item** selector for other external review conditions. The panel and selector show the gate name alongside the condition text when a gate is recorded. If two conditions have the same text, choose the intended gate, such as **Contracts**. From the CLI, find the condition by `reviewStatus.conditions[].sources[].gate`, match its `id` in `mergeValidation.checks` and pass that ID as `validationItemId`. A passing result with full coverage closes only the selected condition.
- If an external check could not start, choose **Did not start** (**Não iniciou**). If its environment interrupted the run, choose **Environment interrupted the run** (**Ambiente interrompeu a execução**). Enter the cause in **Notes** (**Observações**). **Merge validation** shows the reason with the state **Did not start** or **Pending**, respectively. From the CLI, send `status: "failed"`, `failureKind: "not_started"` or `"environment"`, and the reason in `note`.

If a CI failure is sent for correction through `validation.failure`, the activity detail still shows the review verdict and conditions. Under **Merge validation**, the external check shows **Unknown or not recorded** because the failure cause is unclassified. The evidence records the run as failed. Use the activity's finding decision controls to address the findings before requesting a new preview. Selective retry is blocked while those findings await a decision.

From the CLI, call `node factory/cli.mjs task.inspect activity.json` or `node factory/cli.mjs task.report activity.json` with `{ "id": "<activity-id>" }` in `activity.json`. Choose eligible local IDs from `mergeValidation.checks`. For example, save the following as `preview.json` when both configured checks are pending.

```json
{
  "id": "<activity-id>",
  "checkIds": ["typecheck", "openapi"]
}
```

Run `node factory/cli.mjs task.merge-validation-preview preview.json`. Review `checks`, `excluded`, the workspace and the reviewed `baseline`. If a selected check is excluded, resolve the cause or adjust the selection and request another preview. After reviewing the exact command and prerequisites, save the following as `approval.json` with the displayed preview digest and your approval note.

```json
{
  "id": "<activity-id>",
  "checkIds": ["typecheck", "openapi"],
  "digest": "<preview-digest>",
  "note": "Approve the displayed type and contract checks on the reviewed workspace."
}
```

Run `node factory/cli.mjs task.merge-validation-run approval.json`. Keep the same selection and order. For integration, include `"integration"` in both selections and add `"confirmDependenciesReady": true` to the approval only after verifying the required services. To preserve the previous selection of eligible ESLint, isolated and integration checks, omit `checkIds` from both files. An empty array is invalid.

Inspect each result even when the request returns `completed`. The handoff shows the latest compatible evidence and its source. Select **Open report** (**Abrir relatório**) beside a local attempt to inspect its bounded, redacted output. A failed attempt can appear as **Unknown or not recorded** when the cause is uncertain. A local pass leaves independent review conditions open until you explicitly record evidence covering them.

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

Without a configured executor, choose **Unlinked evidence** (**Registro avulso**) and the appropriate category, or select a review condition that the external result fully covers. For an unlinked CLI record, omit `validationItemId`, `coversItem` and `recipeDigest`. The result appears separately and leaves review conditions unchanged.

For a configured recipe, use its ID as `validationItemId`. Use category `unit` for `isolated` and the matching category for `integration`, `typecheck` or `openapi`. Keep `coversItem` set to `true` and copy `recipeDigest` from that check in `mergeValidation.checks`. A missing or stale recipe digest is rejected.

The selector omits **Not applicable** checks, and `task.evidence` rejects links to them. If ESLint was disabled before review, any old link to it remains visible in the evidence history and the check stays out of the retry preview.

Open the activity detail again or call `task.report` to check the updated item. The `digest` in `task.evidence` identifies the reviewed workspace content. The digest for `task.merge-validation-run` identifies the preview you are approving.

Record evidence while the activity is open and the workspace still matches the reviewed baseline. After commits close the activity, the dashboard still shows the original review, its conditions and the recorded evidence. In either view, an older condition link still applies if the ID identifies a single condition. An older link that could refer to several gates remains visible in the history and closes none of them. When the displayed review belongs to a different baseline from the current activity baseline, the dashboard explains that HTML export is unavailable. To retrieve lint or test reports for that review, pass `mergeValidation.baseline` as `baseline` to `task.lint-report` or `task.test-report`. The activity's own baseline now identifies the post-commit checkout.

If integration passed and its recipe was replaced before delivery, the earlier pass remains in the test report or external evidence history. The historical check shows the state of the replacement recipe at delivery. Older receipts without an integration recipe identity can show **Unknown or not recorded**. Historical views omit typecheck and OpenAPI checks that have no recipe identity in the receipt. If you reopen the activity, the historical review, conditions and evidence remain visible when the completed delivery receipt is available. If the post-commit baseline differs from the reviewed baseline, create a continuation before retrying validation or linking new evidence to a validation item on the post-commit baseline.

---

## 5. Deterministic focused tests & pluggable failure triage

Instead of burning subscription tokens by running full test suites inside an AI agent loop, Engineer Factory separates **deterministic test execution** from **optional AI failure triage**:

- **If tests pass (`exit 0`):** **0 AI tokens are spent.** The activity records compact evidence, including `status`, `scope`, `paths` and `durationMs`. Quality and Code Review can reuse a manual isolated run when its baseline matches the activity and, on a prepared workspace, its validation identity matches the current readiness check.
- **If tests fail (`exit != 0`):** The optional read-only **`test-triage`** stage summarizes eligible failures from redacted logs using its configured provider and model. Automatic triage requests `low` effort. A supported adapter can apply an explicit effort override. For example, choose a local Ollama endpoint in mixed mode to handle triage while keeping remediation on the primary provider. The next stage receives compact structured failure evidence. Inspect the test report for requested and reported model details.

### Project validation recipes

In **Projects**, expand **Project options → Validation recipes** (**Opções do projeto → Receitas de validação**) on the project card. Enable integration, typecheck or OpenAPI individually. Enter the executable, arguments as a JSON array of strings, optional path pattern, prerequisites and timeout. Choose **Save recipes** (**Salvar receitas**). The editor preserves the isolated recipe. Disabling a mode removes its configuration. Saving never starts a check.

For the CLI, save the following synthetic example as `recipes.json` and replace the project ID and example commands with reviewed values for your project. The example uses the supported flat form. You can also place the four mode keys inside `recipes`. Include every recipe you want to keep because the command replaces the collection. Use `expectedDigest: null` only for an unconfigured project. For an existing configuration, copy its current `testRecipesDigest` into `expectedDigest` and refresh the project if the save is rejected as stale.

```json
{
  "id": "<project-id>",
  "expectedDigest": null,
  "isolated": {
    "command": "node",
    "args": ["--test", "{paths}"],
    "pathPattern": "^tests/unit/.*\\.test\\.mjs$",
    "timeoutMs": 60000
  },
  "integration": {
    "command": "node",
    "args": ["--test", "{paths}"],
    "pathPattern": "^tests/integration/.*\\.test\\.mjs$",
    "prerequisites": "Docker + local Postgres running on localhost:5432",
    "timeoutMs": 180000
  },
  "typecheck": {
    "command": "node",
    "args": ["tools/check types.mjs", "--strict"],
    "prerequisites": "Offline type definitions are installed.",
    "timeoutMs": 60000
  },
  "openapi": {
    "command": "node",
    "args": ["tools/validate-contract.mjs", "spec/api.json"],
    "prerequisites": "The specification and its references are available locally.",
    "timeoutMs": 30000
  }
}
```

Run `node factory/cli.mjs project.test-recipes recipes.json`. Use explicit executables and separate arguments without credentials, shell commands or inline code. The path containing a space above is one argument. The timeout defaults to 120,000 ms and accepts 5,000 through 600,000 ms. After saving, use **Recheck workspace** or `node factory/cli.mjs task.validation-check activity.json` with the activity ID. Review each tool's readiness and prerequisites.

Typecheck and OpenAPI validation run only through [merge validation](#check-merge-validation-after-human-review), in a read-only Bubblewrap sandbox at the workspace root. They run across the project without a path filter. Add `pathPattern` to restrict applicability to matching changed files. Use `{paths}` as a separate argument to pass those paths individually or `{pathsJson}` to pass one JSON array string. The Factory never infers a command from a review condition. OpenAPI validation checks the supplied specification and does not generate documentation.

### Focused test modes

`task.tests.preview` and `task.tests.run` continue to support the two original modes.

- **`isolated` (unit tests):** runs inside Bubblewrap (`bwrap --unshare-all`, read-only filesystem, no network, no credentials), passing only the touched files matching `pathPattern` via `{paths}` (or `{pathsJson}`).
- **`integration` (DB / Docker / local network):** never runs automatically. In the activity detail dialog (**Other activity actions → Run focused tests**) or via CLI (`task.tests.preview` followed by `task.tests.run`), the operator inspects the exact command, focused paths, prerequisites, and digest, **explicitly confirms that local services (Docker/DB/network) are running**, and triggers the run.
- Both modes label their evidence honestly (`touched-isolated` vs `touched-integration`) and never claim to replace full project CI.

A manual test preview binds approval to the workspace content it observes. If you edit the workspace after previewing, generate a fresh preview. Each run is stored under the baseline it tested. Merge validation uses manual results from the reviewed baseline that match the current recipe for that mode. If you change the integration recipe after it passes, refresh readiness with `task.validation-check` and open a new merge validation preview. The previous pass remains available by attempt ID. The new recipe needs its own result if it has eligible paths.

To look up a manual run on different content, use the `baseline` returned by `task.tests.run`. For example, call `task.test-report` with `{ "id": "<activity-id>", "baseline": "<baseline-from-run>", "mode": "integration" }`. Add `"attemptReportId": "<attempt-id-from-run>"` to retrieve a specific attempt. Keep the run's baseline and mode in the request.

---

## 7. Turn Existing Project Skills into Stages & Custom Activities

If your repository already has skills under `.codex/skills/`, `.claude/skills/`, `.agents/skills/`, `.gemini/skills/`, or `skills/`, Engineer Factory discovers them automatically from the configured instruction source:

1. To build a flow directly, choose **New activity → Create new flow** (`Nova atividade → Criar novo fluxo`) and continue at step 3. To manage skill bindings or create a flow from one skill, open **Projects** and choose **Project options → Skills & flows** (`Opções do projeto → Skills e fluxos`) on your project card. Both routes use the same builder.
2. Under **Discovered project skills**:
   - Click **Create activity** to turn a skill into a reusable activity in one click (read-only skills become `[skill:<name>]`; write skills become `[plan, skill:<name>, review]`).
   - Or choose a standard stage (`plan`, `execute`, `quality`, `review`, `draft-pr`, etc.) and click **Bind** to wire your existing skill directly to that built-in stage without renaming files.
3. Name the flow, optionally describe it and choose read-only or workspace mode. Build a sequence of 1–15 stages.
   - Use **Insert stage** (`Inserir etapa`) to choose the end of the path or a position before an existing stage. Add a built-in stage or select a skill from the project's configured catalog and check its access mode. For example, a workspace flow can use `plan → skill:migration-helper → review` when the project provides that skill for writing proposals.
   - Follow the connected, numbered steps to check execution order. Labels identify access, reviews, human plan approval and proposals subject to approval. Use **Move up** (↑), **Move down** (↓) or **Remove** with the keyboard or pointer. Expand a step's settings to override its provider, model or reasoning effort.
   - Read-only flows cannot contain `plan`, `documentation-check` or write stages. In workspace mode, place `plan` before the first write stage and before `documentation-check`. If the editor flags the order, use its planning action to insert or move `plan` to the start, or reorder the steps yourself. Correct any mode or ordering errors before saving. Execution still requires human plan approval and applies the existing digest-bound proposal controls.
4. Save the flow. When opened from **New activity**, the editor returns to the chooser with the saved flow selected for keyboard focus. Saving only updates the project's reusable definition. Choose **Edit** beside its name to revise it, or select the flow by name to enter a goal and create a draft. Inspect the draft and start it separately.
5. Saved custom activities can also be launched via CLI with `profile: "custom"` + `customActivityId` (or `profile: "custom:<id>"`).
