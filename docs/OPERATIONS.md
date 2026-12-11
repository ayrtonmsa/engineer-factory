# Operations

## Local ownership

Each developer runs a local instance with independent credentials and state. The private data directory defaults to `.data/`; set `ENGINEER_FACTORY_DATA` to use another directory outside the source checkout. Never reuse another application's data store or publish credentials, snapshots or activity records.

Implementation writes require an owned clone or linked worktree. Project instruction changes require a separate proposal approval. Keep the principal checkout, selected instruction source and activity worktree distinct in configuration.

A single-server lock protects each data directory. Workspace locks coordinate this application's instances for the same local user, but cannot stop manual editors or other tools. External edits invalidate reviewed baselines and approvals.

## Instructions and project preparation

Branch-based sources read committed instructions from the selected local ref. New activities capture its current contents; existing activities retain their snapshots. Folder-based sources also include selected uncommitted files. Neither mode silently falls back to another checkout.

Update branches through the normal Git workflow. When a configured worktree skill or wrapper changes, review the project setup again before creating an environment. Worktree creation does not certify dependency, environment, graph or hook readiness; follow the project's preparation policy and check the state shown by the application.

## Desktop notifications

In Atividades, enable desktop notifications to receive a local alert when a task finishes or needs operator input. The server uses Linux `notify-send` through the graphical session. The browser can be closed. Desktops that support notification body links can open the specific activity. Enabling the setting sends a test notification; subsequent delivery failures appear in the task event history.

## Restart and locks

Stop the server gracefully when possible. Shutdown aborts its own model and authentication processes. After restart, queued/running activities are marked interrupted and require explicit resumption. No model request or file write is automatically replayed.

Never delete locks merely because a browser disconnected. Automatic recovery reclaims only a lock whose recorded process is confirmed absent. A live or reused PID blocks recovery. Inspect ownership before resolving an interrupted recovery lock manually.

Runtime updates preserve activity snapshots and previous decisions. Use the displayed recovery/adoption action when available; otherwise create a continuation. Old approvals cannot authorize new content or a different executor silently.

## Interrupted file application

File proposals record their before/after contents and progress before applying writes. A failed or interrupted application remains `recovery_required`.

Use the recovery preview to inspect the current files, then explicitly approve completion or rollback. Unknown or manually changed content blocks recovery. Multi-file application is not a filesystem transaction. Do not overwrite files or edit private state to bypass a hold.

Partial worktree preparation preserves its directory and branch. Inspect them, finish project-authorized preparation and use the worktree recovery action. Do not delete or repurpose the destination automatically.

## Review and delivery

Answer pending questions and resolve findings through the activity controls. Plan changes, documentation decisions, imported artifacts and file proposals keep their respective approval boundaries.

Use the reviewed activity to prepare commits. Hook execution requires approval; a failing hook cannot be bypassed. Unexpected hook changes require reconciliation and review. Branch publication and draft PR publication are separate decisions tied to the exact committed SHA.

Dependency release requires fresh reviewed prerequisite content. Split coordination preserves the original source and checks the aggregate; conflicting changes or changed predecessors require reconciliation. Content equality does not establish runtime correctness.

Tokens produce warnings at configured accounting milestones; they do not block execution. Stage-count and per-stage time limits still apply. Adjust limits through the displayed activity action without resetting recorded usage.

## Backups and compatibility

Keep local state backups private. Stop the application before making a consistent filesystem backup, and preserve the associated workspaces separately. Backing up state alone does not preserve external worktree contents. Verify recovery in an isolated environment before relying on a backup procedure.

Existing private clones, older activity records and legacy evidence imports remain supported. Importing history does not transfer approvals or ownership, and other runners retain their own state. Removing historical development documents does not remove these compatibility guarantees.

## Register a project

1. Clone the project using your own Git access. Select a local instruction branch with the team's committed AGENTS.md. Add project skills for the activities your team intends to use.
2. In **Projetos → Adicionar projeto**, enter the local repository path. Set **Branch das instruções** to that branch.
3. Select **Conferir branch**. Check the commit, recognized skills, missing prerequisites and the procedure that will create worktrees.
4. Select **Cadastrar projeto**. No activity, bootstrap, model request or project command is started by registration.
5. Configure `baseBranch` for features and hotfixes. It defaults to `develop`. If the project uses a separate hotfix base, explicitly set `hotfixBaseBranch` to the exact branch name. The instruction branch is selected independently.

### Base preparation and promotion recovery

- If a fetch fails, retry remote preparation or explicitly switch the selection to a local revision. For the local choice, clear the snapshot fields, resolve the revision in a new preview and confirm the full SHA. Creation requires a valid selection before allocating a workspace.
- If a base choice is rejected as stale or the pinned objects are unavailable, prepare or preview the current selection again and review the expected branch, comparison and starting refs, and their full SHAs. If a ref differs from the convention, correct the selection and preview again or provide a justification for the displayed digest. Inspect `implementationBase` on the draft to confirm the saved origin and any exception.
- If card promotion is interrupted, preview the same selection again and confirm any still-pending cards. Existing children are reused by identity, including a child saved before its promotion link. To resume enqueueing a recovered draft, repeat with `start: true` when the original promotion requested start. A child originally created as a draft can be started explicitly with `task.start`.
- Before starting or confirming immediate promotion, check the effective delegation in the preview. The operator approves the plan digest, and automation stops for human review at `ready_for_manual_review`. Authorize delivery separately.

Projects without a custom wrapper default to native Git. A worktree skill is optional.

The guided setup discovers versioned `repo-*` skills and `scripts/worktree.cjs` with the explicit branch/base/start-ref/path interface. It pins the wrapper and its statically imported local dependencies. Include `.codex/skill-catalog.json` in the configured instruction selection to supply specialized input fields. Without a descriptor, the Factory provides a scope field. The Factory does not read descriptors from historical TypeScript catalogs. When `.codex/engineer-loop/src/skill-catalog.mts` is present in the frozen instruction snapshot, eligible skills are read-only unless `access: workspace-write` is declared in `SKILL.md` frontmatter or in the selected JSON descriptor. If the file is absent from the snapshot, including when its path is still selected, the Factory uses the skill's declared access or its usual default. By default, `repo-*` skills have `workspace-write` access and other skills are read-only. Built-in read-only skills remain read-only.

Existing registrations keep their saved instruction paths, and existing activities retain their frozen snapshots. Stored workspace context remains readable, including historical `context.graph` values. New worktrees record the instruction source and mode. If an existing registration requires `RTK.md`, update its selected and required instruction paths when that file is removed from the configured source, before creating new snapshots.

To select an editable instruction directory, choose **Usar arquivos de uma pasta local** in project configuration. Each new activity captures the current files, including uncommitted and untracked instructions under the selected paths. Existing activities keep their original bundle. **Preparar projeto** checks this bundle for stage skills, selected documents and Markdown references, including project-specific test guidance.

In **Preparar projeto**, choose automatic preparation, architecture, testing, both topics, or the general procedure alone. Automatic selection adds a topic when the selected bundle lacks a nonempty architecture or testing reference with a recognized filename. Use explicit selection to review an existing document. The worker checks equivalent guidance and can return zero proposals. The common procedure and selected Markdown guides are captured at activity creation with a content digest visible under **Código, branch e contexto**. The guides live in `skills/prepare-project/prompts/`. New activities read edits there. Preparation requires an existing Git revision; source inspection and a design for a future project supply different evidence.

In branch mode, only committed instructions from the selected local ref are used. Dirty files, untracked skills and another checked-out branch do not replace them. New activities capture the current local ref's instruction contents and commit; existing activities retain their frozen snapshots. No automatic fetch/pull or branch switching occurs. When the worktree skill or wrapper changes, use **Configurar → Conferir branch → Atualizar configuração** before creating another environment. If executable files in the principal checkout differ from the selected ref, registration/creation stops instead of executing different code. Keep the principal checkout on the updated instruction branch for this setup; implementation branches live in separate worktrees.

If the selected instruction branch is missing required procedures, setup lists them. New repositories can use the preparation path in the README before guided registration. Add the project-owned skills needed by the workflows you intend to use. Do not copy another person's `.data/` or instruction worktree to bypass this check.

New projects default to automatic reasoning effort. Every stage requests medium unless a yellow-risk review requests high, or a red-risk activity requests high for planning, feature decomposition, PR splitting, quality and remediation, and xhigh for code review. In project settings, model and effort can be overridden independently per stage. For an existing project, select **Automático por etapa e risco** to opt in. Set the project model to `gpt-6.2-astra` to request Astra explicitly.

For other layouts, **Opções do projeto → Usar fonte de instruções manual** preserves explicit directory/path/model/skill configuration. Custom worktree recipes can use `project.worktree.configure` through the CLI. Configure only trusted repositories: approving a wrapper enables that project-owned Node script for future environment creation.

## Workspaces, validation and delivery

Guided registration uses worktrees under `<repository>/.worktrees/`. The configured project procedure receives an exact start SHA. Existing private-clone installations remain supported; existing activities and legacy runs are not migrated.

To implement in an existing linked checkout, open **Alterar base ou ambiente da atividade → Selecionar worktree existente**. Confirm its branch, path and commit. Registration preserves local changes and uses the configured project instructions.

To carry an applied proposal from a reviewed delivery into another linked checkout, open the proposal and choose **Transferir para outra worktree**. Check the destination, commit and file changes before approving. Files with conflicting contents or staged changes block the transfer. A new preview identifies files already applied after an interrupted transfer. The source activity retains its original review and records the destination.

A worktree being created does not mean dependencies, environment or graph context are prepared. A project's wrapper can leave dependency and environment preparation to the operator. Follow that project's setup policy; models do not install dependencies, run tests or migrations. The UI distinguishes operator-pending preparation from wrapper completion.

Feature/fix/documentation activities use approved plans, exact file proposals, documentary assessment, Quality, Code Review and a delivery explanation. Questions can be answered in the same activity. Scope changes and findings retain their explicit decisions. Runtime updates preserve previous evidence; resumption may require an explicit recovery/runtime decision.

Feature decomposition and PR splitting are conditional: cohesive work and hotfixes do not automatically split. An evidenced recommendation invokes the frozen project skill, then shows destinations and changes for approval. The original activity coordinates child worktrees, reviewed committed prerequisites and aggregate verification. Standalone analysis is also available. Binary/mode extraction is not supported.

Commit planning invokes `repo-commit` in the reviewed worktree. Commits/hooks, branch publication and PR publication remain separate approvals. No publishing occurs merely by finishing an activity. Static review or content equality does not establish project CI or production behavior.

## CLI and development

For the Factory's `isolated` recipe, use `project.test-recipes` to add `tests/host-sandbox.test.mjs` to the `pathPattern` exclusions while preserving existing exclusions. This file contains four tests that start Bubblewrap themselves and require a host that permits the needed namespaces. The full `npm test` suite includes the file, and `tests/parity.test.mjs` remains eligible for isolated runs.

```sh
node src/cli.mjs --help
node src/cli.mjs overview
npm test
node scripts/http-smoke.mjs
```

The CLI and browser use the same running server and command boundary. JSON input files supply structured commands and displayed approval digests. The HTTP smoke check needs the local server and honors `ENGINEER_FACTORY_PORT`; it works with both empty and populated installations without creating activities. Tests use temporary repositories and simulated providers.

Never share `.data/`, `preservation/`, credentials, environment files or dependency installations. Keep `src/`, `public/`, `skills/`, tests and the package lock in Git. No team credentials or local project paths belong in a shared preset.

See the [command contract](API_CONTRACT.md) and [validation guide](VALIDATION.md).


Simplification and delivery-understanding stages require `repo-simplify` and
`repo-delivery-understanding` (or explicit project skill bindings) in the activity's
frozen instruction source. Engineer Factory supplies orchestration, approval boundaries
and output contracts, not replacement procedures for these stages. Missing skills
stop the stage before a model invocation. Updating a live source does not silently
replace an existing activity's frozen instructions or approvals.

The project-instruction improvement activity requires an explicit `skills.propose`
binding to a skill in the project's frozen instruction source. There is no built-in
continuous-improvement procedure or automatic substitute. Configure this binding
under the project's advanced “Skills por etapa” settings, for example
`{"propose":"your-project-skill"}`. Missing bindings or frozen files stop before
model execution. This optional activity is separate from “Melhorias do Engineer Factory”,
which analyzes the application's operational events. Only `prepare-project` remains
a bundled skill for initial project integration.

### Routing an explicit project skill from Codex

Use `node src/cli.mjs skill.resolve repo-commit /absolute/checkout` to resolve an explicitly requested project skill. The dollar-prefixed spelling is also accepted when shell-quoted. The lookup uses the registered target and configured instruction source. It returns the next application command or the missing prerequisite. For a new activity, supply the operator's goal and required skill inputs before creating it. A standalone PR draft needs the intended branch range. Commit preparation requires a current reviewed activity. Approvals and Git mutations still use their respective host commands.

When lint is requested, `lint.preflight` accepts the resolved projectId and optional workspaceId. For root-declared ESLint it checks direct lint package versions against installed manifests, and considers sibling Git worktrees only with the same lockfile. It reports an unverified installation when versions cannot be established. Run the project's authorized lint command from the target checkout with the verified dependencies and project configuration.


## Review pilot

Run `npm run cli -- factory.providers` for personal-account readiness. Run `npm run cli -- factory.review gemini limit-coverage` or replace the provider with `codex` or `claude`. Use `all` in place of the case name for the six synthetic cases. Results, including blocked and incomplete attempts, are saved privately under the data directory in factory-pilot. The pilot sends bundled fictional diffs only. Activity stages and project preparation use the selected subscription worker. Set the default in **Conexões** and override it in the flow or stage settings. Codex, Gemini (`agy`) and Claude Code are validated in real usage. Claude reuses a billing confirmation from the last 15 minutes only while the usage endpoint answers HTTP 429, and reports a reached plan limit explicitly. Gemini uses Google's Antigravity CLI, an explicit Gemini model, cached personal authentication and plan mode. If `agy` fails while running a pilot case, `factory.review` prints a record with `status: failed` and `reason: provider_or_contract_failure` and exits with code 1. Claude requires a Claude.ai login on Linux with extra usage disabled. No provider fallback is performed.

## Workflow templates and operations

When the Gemini adapter recognizes a usage limit after `agy` exits unsuccessfully, the activity stage error shows `Gemini usage limit reached. Retry after it resets.` For other `agy` CLI failures, the stage error shows `gemini CLI failed.` The adapter preserves the original exit code on its error when available and keeps raw stderr out of the diagnostic.

Use `factory.template-save file.json` with a name, profile and optional stages. Saving an edited template yields a distinct content digest. `factory.template-create DIGEST input.json` creates a draft through the application command boundary. All normal plan and proposal decisions still apply. `factory.worktrees` lists Git worktrees and their registered activity associations; it does not delete files.

The Reviews da Factory page also supports bounded project comparisons. Select two local Git refs, a quality executor and a review executor. Inspect the displayed context and recipients before starting. The captured packet includes the merge base, head, exact patches and selected instruction content. Authorized dispatcher guidance is collected against an isolated comparison during snapshot preparation. The UI shows native events that the snapshot cannot reproduce. The review gets the same packet and the quality report. Every changed file requires a matching excerpt. Missing coverage leads to an incomplete result. The operator acknowledges a digest of the final reports. Interrupted or blocked requests require a new decision; no external request is replayed. Existing full-context activities continue through their established Codex stages.

For a registered workspace, `factory.disk-preview WORKSPACE_ID` inventories common build, dependency and Python cache directories. It separates logical bytes from single-link and shared allocated bytes. Open files, other processes, other filesystems and unknown ignored content can affect recovery; the inventory never deletes paths.

For frontend test data, send `factory.preview-start` with `workspaceId`, `directory` equal to `build` or `dist` and `approveTestData:true` through the authenticated application boundary. It serves an existing static build on a unique loopback origin. Use `factory.preview-list` and `factory.preview-stop {id}` to inspect and close only an owned listener. A service restart closes its own previews. User projects keep control over how builds are produced.

Review context follows the configured quality/review bindings and follows local Markdown references from the frozen instruction entry, required documents and selected optional Markdown files present in the snapshot. The initial selection skips absent optional files. A local reference to an absent file from an included document still appears as missing in the preview. Missing references remain visible in the preview and prevent a complete report. The Factory sends the context shown for that run to the explicitly selected providers only.

In eligible Gemini and Claude sessions, the `factory_read` MCP tool `read_file` can read the current worktree copy of an instruction file, including uncommitted edits, when its exact relative file path is declared in the session's review paths. Use `ref: "head"` or omit `ref`. A directory declaration grants no access to its children, and appearing in a diff grants no access. Other instruction paths remain blocked, and protected paths and secret checks still apply. The exception applies only to this worktree read. The activity's frozen instruction bundle remains authoritative, and the worktree copy serves as review evidence.

### Snapshot review hooks

A project can provide `.codex/hooks/snapshot-review.mjs` in its approved hook
package. Factory invokes this entry point once per comparison in the same
read-only hook sandbox. JSON input on stdin contains `hook_event_name`
(`SnapshotReview`), `cwd`, `mergeBase`, `head`, and the complete changed
`paths`. Return the existing dispatcher output format. Use this entry point
to classify those paths and audit the comparison together. Packages without
this file retain their existing lifecycle mapping. Adding or modifying the
entry point changes the package digest and requires package approval.

The service retains up to 64 successful hook results in memory. Repeated
previews reuse evidence for the same repository, project, merge base, head,
instructions and hook package. Restarting the service clears the cache. Setup
and per-call durations in milliseconds describe the original collection.
Each preview still requires authorization for its own displayed packet.
