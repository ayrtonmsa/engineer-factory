# Local application command contract

Protocol version: 1. Bind only to `127.0.0.1`. This is a single-user local interface, not an externally hosted API.

The browser obtains a local token from `GET /api/session`. Commands use `POST /api/command` with JSON `{ "command": "...", "input": {} }` and `X-Engineer-Token`. The server rejects foreign Host/Origin values and cross-site session reads. Errors return JSON `{ "error": "..." }` with HTTP 400. The OAuth callback is the only state-authorized GET exception and validates an expiring one-time OAuth state.

| Command family | Contract |
| --- | --- |
| project.save / project.diagnose | Register explicit repository and instruction roots; static diagnosis never executes project scripts. |
| workspace.create | Resolve a local revision and create an owned independent clone. No remote fetch or original checkout writes. |
| task.create / start / inspect / stop | New private task state, explicit execution, evidence inspection and owned cancellation. |
| task.approve-plan | Pending plan digest and nonempty human note; unchanged baseline required. |
| task.answer | Answer pending questions; rerun the same stage under the existing frozen instructions. |
| task.findings | Human remediation or acceptance decision with a reason. |
| task.integrate | Human integration statement bound to the child revision/diff and fresh predecessor digests. |
| proposal.decide | Pending exact digest, human note and unchanged before-content for every file. |
| proposal.revise | Replace a pending proposal with a new digest; no approval carries over. |
| proposal.revert | Prepare an inverse instruction proposal; still requires human approval. |
| feedback.save / history.import | Explicit triage and read-only legacy evidence import. |
| connector.* / auth.* | Explicit connection, OAuth/device login, read-tool selection and reads only. |
| agent.ask / agent.materialize | Retained for CLI compatibility and existing conversation records; no browser chat screen. Persist conversational task proposals; explicitly create their task graph. No implicit write authorization. |

Private credentials and authentication tokens are not returned by overview or task inspection. Device-auth codes and OAuth authorization URLs are intentionally shown only to complete an operator-initiated connection.

## Activity and workspace creation
`task.create` accepts optional `createWorkspace: true` and `revision` (default project `baseBranch`, falling back to `develop`) for write profiles without a `workspaceId`. Validation precedes clone allocation. The returned draft task references its owned workspace and does not start execution. Synchronous creation failures clean up only a newly allocated workspace without a persisted task reference. Existing selected workspaces are never removed. `workspace.create` remains available for explicit standalone preparation. This is not crash-atomic persistence.


## Lifecycle commands

| Commands | Inputs and guarantees |
| --- | --- |
| git.prepare / git.checkout | `projectId`, optional `remote`, `baseBranch`, `headBranch`; then `snapshotId` and displayed `digest`. Fetches private refs and checks out exact SHA without touching the registered checkout. |
| project.skills | Project `id`; returns frozen-source skill metadata. `task.create` accepts `executionSkill`, `skillInput`, `images`, `risk`, and `intakeMode`. |
| task.revise-plan | `taskId`, displayed plan `digest`, `note`; invalidates prior approval and returns to planning. |
| question.research / cancel | `taskId`, `questionId`, optional `followup`; bounded read-only source research under the task snapshot. Cancel uses `taskId`. |
| question.resolve | `taskId`, `questionId`, `kind` (`operator_decision` or `source_fact`), `note`; source resolution requires fresh hashed evidence. |
| question.reuse | Target `taskId`/`questionId`, `sourceTaskId`/`sourceQuestionId`; requires exact matching question, baseline and instruction evidence. Decisions only admits a reusable candidate. |
| findings.select | `taskId`, selected finding `ids`, `decision`, `note`; selects complete root-cause clusters, preserves unselected blockers and records disposition. |
| dependencies.prepare / approve | `taskId`; then integration `id`, displayed `digest`, `note`. No write during preparation; checks all predecessor digests before applying. |
| artifact.import / approve | `taskId`, external `source`, approved destination `path`, `provenance`, `reference`; then artifact `id`, `digest`, `proposalDigest` (null for attestation), `note`. Required artifacts block reviews until approved. |
| validation.failure | `taskId`, current `digest`, `reference`, `failures:[{title,recommendation,paths}]`; produces required findings within approved scope. |
| proposal.reverse / recover | Reverse uses applied proposal `id` and `note` and creates a new approval. Recover first inspects by `id`; application requires fresh recovery `digest`, `action` (`finish`/`rollback`) and `note`. |
| context.promote / task.report | Promotion: `taskId`, `kind`, `note`, source `paths`. Report: task `id`; returns context freshness, approvals, stage evidence and related cycles. |
| decisions.* | Status, key save/remove, configuration, synthetic verify and `calibrate` with human `labels:[{id,expected,note}]`. No returned secret or automatic threshold change. |
| factory.openai-compatible | `{baseUrl, model, apiKeyEnv?}`; validates HTTPS or loopback HTTP (`127.0.0.1`/`localhost`), rejects embedded URL credentials, stores only the optional env var name (never secret values) and makes the endpoint available to any stage via `stageProviders`. |
| project.test-recipes | Project `id` plus optional `isolated` and `integration` recipes (`command`, `args`, optional `pathPattern`, `prerequisites`, `timeoutMs`). Rejects shell syntax; persists recipes with a content `testRecipesDigest`. |
| task.tests.preview / run / task.test-report | Preview: `{id, mode}` resolves touched paths and returns exact executable, expanded args, prerequisites, `requiresDependencyConfirmation` and `digest` without executing. Run: `{id, mode, digest, confirmDependenciesReady?, runTriage?, triageProvider?, triageReasoning?}` verifies exact `digest`, requires `confirmDependenciesReady: true` for `integration`, executes deterministically (`bwrap --unshare-all` for `isolated`; sanitized host env for `integration`), redacts secrets, persists the full redacted output in private `test-reports` (readable on demand via `task.test-report {taskId, baseline?, mode?}`), returns compact evidence without raw stdout/stderr when passing or when `test-triage` succeeds, spends zero model calls on `exitCode === 0`, and routes failure `test-triage` to the configured cheap/local model without injecting workspace files. New workspace activities with `project.testRecipes.isolated` enable `testBeforeReview: true` by default (pass `testBeforeReview: false` to opt out), running isolated unit tests automatically before `quality`/`review` and attaching only compact `testEvidence` (never raw logs) to reviews and handoff summaries. |
| factory.routing.preview / apply / clear | Preview: `{preferredProvider?, providers?}` probes all 4 workers (`codex`, `gemini`, `claude`, `openai-compatible`), reports sanitized readiness status without exposing credentials, and returns a digest-bound per-stage recommendation (`provider`, `model`, `reasoning`, `role`, `reason`) tailored to the exact count of functional providers (single-provider tiering for 1 worker, cross-model Code Review for 2+, 3-way Quality/Review separation for 3+, and local `openai-compatible` or cheapest fast model for `test-triage`). Apply: `{digest}` (or explicit `{defaultProvider, stages}`) persists Factory defaults in `settings/routing` and `settings/provider` for new activities while preserving existing tasks' frozen routing. Clear removes saved per-stage defaults. |
| task.triage-promote | `{taskId, keys?, readyOnly?, profile?, createWorkspace?, start?}`; promotes chosen cards or all `readiness: "ready"` non-covered cards from a completed Jira/Linear `backlog-triage` activity onto the pipeline without duplicates (draft by default; optional `start: true` enqueues explicitly). |
| git.plan / git.commit | Plan: `taskId`, `groups:[{message,paths}]`. Commit: delivery `id`, exact `digest`, `note`, `hooksAuthorized:true`. Missing/changed hooks or content prevents completion. |
| git.publish-plan / git.publish | Plan: `deliveryId`, credential-free `remote`, `branch`. Publish: publication `id`, exact `digest`, `note`. No force push or remote configuration mutation. |
| pr.plan / pr.publish | Plan: `publicationId`, `title`, `body`, `baseBranch`. Publish: PR `id`, exact `digest`, `note`. Remote SHA must match; creates only a draft or recognizes an identical existing PR. |

`task.inspect` includes review provenance, checkpoints, artifact records, delivery/publication/PR plans and integrations. Imported artifacts remain outside ordinary proposal approval controls. Newly added runtime code invalidates old task runtime identities: use a continuation rather than reuse earlier approvals.

`task.progress` includes a stage-count estimate at a review decision when mandatory findings can be remediated. The estimate follows the currently scheduled documentation and review stages. Operator decisions, additional findings and retries can change it. The CLI command `node src/cli.mjs task.watch input.json` takes the same activity ID, emits one JSON line per state transition, and exits when the activity needs attention or finishes.


## Simplification and understanding

Write tasks schedule `plan -> execute -> simplify -> documentation-check -> [openapi/documentation] -> configured reviews -> understanding`. Implementation remediation restarts at simplify and then reassesses documentation and repeats reviews. OpenAPI-only remediation selected during Quality or Code Review returns to the configured reviews after specialist reconciliation. Custom profiles cannot omit simplify or understanding. These stages consume the activity attempt and per-stage time limits; operators must allow sufficient attempts for optional documentation and correction cycles. Token usage produces warnings rather than blocking execution. Limits are not silently increased.

`simplify` uses the normal exact-digest proposal decision. Its write set is the intersection of approved implementation paths and the current changed/untracked files; documentation and generated artifacts are excluded. A required finding pauses for triage even when no proposal was produced. No-op needs an explanation. Rejecting a code proposal retains the existing continuation requirement.

`understanding` is read-only. Its structured result requires nonempty objective, changes, decisions, flow, troubleshooting, validation, risks and questions, with source paths. The host binds the report to the workspace baseline and instruction digest; these checks establish presence/provenance, not truth or human comprehension. Blocking findings still require triage. `task.report` includes the explanation and its current/stale flag.

Profiles `simplify` and `understanding` are available to the frontend and agent intent schema. The former plans and approves a bounded cleanup; the latter explains an existing flow/diff without allocating a workspace. Optional project bindings `simplify` and `understanding` select frozen project skills; absent bindings discover `repo-simplify` and `repo-delivery-understanding` in that snapshot. Generic product procedures supply portable guidance if neither exists. Explicit bindings missing from the snapshot still block.

## Connection and model configuration

- `connector.connect` returns a read-only tool catalog and, for compatible Jira servers, `jira: {supported, sites}`. Discovery may perform the explicit read-only site-list request. `connector.jira.configure {id, siteId}` rechecks current discovery before saving a site-bound issue-read mapping. `connector.resolve {id, url}` reads through that mapping; a guided Jira connection rejects links from another origin and returns readable title/body alongside the source response. Advanced `connector.tools` replaces the guided binding.
- `overview.projects[].modelPreviews` contains policy-derived rows per risk. `task.inspect.modelPreview` uses the task's frozen project settings and current Decisions configuration. Null model means unresolved executor default; escalation is conditional. Successful workflow results record `requestedRuntime`, and a `runtime_selected` event precedes the request. These fields are not provider-reported identity or availability verification.
- `task.create` accepts `gitSnapshotId` and `gitSnapshotDigest` from `git.prepare`, mutually exclusive with `workspaceId`. The snapshot must belong to the selected project and match the displayed digest. Instructions-only profiles reject it. Cloning occurs after task prevalidation and does not start execution. Base provenance and `baseBranch` are retained for task inspection and PR defaults.

## Local environment selection

- `local.inspect {}` returns a five-minute in-memory inspection digest, sanitized Codex/GitHub readiness and account labels, and compatible Jira endpoint/token-variable references. It selects nothing. Raw CLI output, credential contents and local credential paths are not returned.
- `local.select {service: "codex"|"github", mode: "local", digest}` rechecks the displayed identity and requires an idle application before persisting that service's local selection. `mode: "isolated"` restores the private connection without deleting logins; it also requires idle state. Local selection never authorizes task execution, commits or publication.
- `local.jira {digest, candidateId}` rechecks the displayed MCP candidate and creates/reuses a normal Jira connector. OAuth candidates still require separate authorization. Token candidates store only the environment variable name.
- `overview.localIntegrations` returns selected modes/account labels, not credentials or private source paths. `auth.start` rejects login commands for services in local mode; manage those accounts outside the application or explicitly return to isolated mode.


## Multi-link source import

`source.import` accepts a registered `projectId`, 1–10 HTTPS `links` (URL strings or `{url, connectorId}` entries), and an optional connector override. It returns a private saved record with `id`, `items`, `errors`, and `fetchedAt`. Automatic matching uses GitHub URLs, Linear issue URLs and the configured Jira site; ambiguous matches require explicit selection. GitHub can use the existing executor account without a duplicate connector. Linear can configure a discovered compatible read-only `get_issue`/`getIssue` tool with an `id` argument; unsupported schemas require explicit connector configuration.

GitHub PR reads include description, base/head refs and SHAs, change counts, comments and reviews (bounded pagination with `truncated`). One level of explicit Jira/Linear links in the PR description is added within the ten-link limit. Bare issue keys, arbitrary URLs and attachment contents are not expanded. Importing PR metadata does not switch the selected analysis worktree or fetch its Git branches; the existing base controls remain authoritative.

`task.create` accepts `sourceImportId` to attach the previewed server-side snapshot without refetching. The record must belong to the project, contain items and have no errors. Partial failures must be resolved and reimported. Importing never creates or starts a task. Legacy single-link `sourceUrl`/`connectorId` remains supported. Imported provider content is task context, not approval or project instructions.

## Parallelism and locale settings

`settings.save` accepts `{ "concurrency": 10 }` with an integer from 1 to 50 (or `null` for unlimited queued workflow stages) and/or `{ "locale": "pt-BR" | "en" }` (default `"pt-BR"`). `factory.locale` accepts `{ "locale": "pt-BR" | "en" }` directly. `overview.settings` returns both `concurrency` and `locale`. The persisted locale controls operator-facing model prose (while keeping source files in English), desktop notifications, and exported HTML review reports (`task.review-html` also accepts an explicit optional `locale`). Settings persist per local installation across projects and restarts; existing stored limits remain valid. Raising capacity pumps the queue immediately; lowering it does not abort active stages. Unlimited mode does not bypass directory reservations, dependency checks, task budgets or approvals.

## Imported PR review preparation

`git.prepare-imported-pr` accepts `projectId`, `sourceImportId`, and optionally `url` to select one PR from a multi-PR import. It validates project ownership and matching GitHub origin, fetches the base branch and `refs/pull/<number>/head` into private storage, and rejects SHA drift against imported metadata. The snapshot records `sourceImportId` and `pullUrl`; task creation rejects a snapshot bound to a different source import. Existing `git.prepare` remains available for explicit manual base selection.

## Imported card branches

`source.import.items[].card` contains a recognized `{key,title,url}` for non-PR items. `task.create` may send `cardUrl`, `sourceImportId` and the displayed `workspaceBranch` for feature/hotfix creation in a new workspace. The host rederives the card from the stored source and validates `feature/<key>` or `fix/<key>` against the chosen profile, accepting an optional hyphenated description after the key. Empty titles default to the card title. The task records `card` and `branch`; the workspace records `branch`. Workspace creation uses the existing owned-clone boundary with a named branch and preserves the registered checkout. Missing or ambiguous identifiers require operator context rather than invented identifiers.

## Project worktree lifecycle

`project.worktree.configure` accepts `projectId`, a selected-source `skillPath` (default `.codex/skills/repo-worktree/SKILL.md`), optional `createScript`, `scriptPaths`, and an argument array. Supported standalone placeholders are `{branch}`, `{path}`, `{base}`, `{sha}`, `{repository}`. The host pins skill/script digests and executes Node with an argument array, never shell interpolation. A wrapper must receive branch, path and SHA. The command changes future workspace creation only; existing clones remain valid.

Linked workspaces carry `kind: project-worktree`, `slug`, `branch`, `readiness`, instruction provenance and bootstrap information. Ownership is checked through Git common-directory identity, actual branch, registered worktree path and a marker in the worktree's Git administrative directory. Remote snapshots import pinned objects into a private ref namespace in the common repository without moving project branches.

A failed or interrupted creation retains its record as `needs_attention`. `workspace.recover` accepts `id` and a nonempty operator `note`; it verifies path/common directory, branch, base SHA and clean status before accepting manually completed preparation. Worktrees are never automatically deleted by task-creation rollback. No lifecycle cleanup or branch reuse is implicit.
# Review annotations and stage protocol

`task.review-response` accepts `{ id, digest, subject, text, source }`. The digest must match the currently displayed consolidated report; subject must match a report question or causal key; the current workspace must match its recorded baseline. The task must be idle and open. This appends an attributed response without changing findings, approvals, execution status or technical verdict. New continuations capture the prior report and responses as historical context, not executable authority.

Tasks created by the current protocol use `contractVersion: 2`. Model output includes stage-specific `planDetails`, `answerDetails`, `deliveryDetails` and `reviewAssessment` (null outside the applicable stage). Reviews supply baseline, verdict, objective coverage, gate evidence, changed-file coverage and prior-finding resolutions. `incomplete` is a read-only execution that finished its stages but still has explicit unfinished static review checks. It requires a continuation, not implicit approval.


### Procedure-backed delivery and continuation

- `git.suggest`: `{taskId,notes?,refresh?}`; read-only frozen-skill planning on a reviewed activity. A pending plan with the same reviewed digest, instructions, hook inputs and notes is reused (`delivery_preparation_reused`) unless `refresh: true`. Stores `commitPlanning`, scope questions and pending delivery groups. Does not stage or commit.
- `git.plan` also accepts `excluded:[{path,reason}]` and `summary`; each changed file must belong to exactly one group or exclusion.
- `git.replan-preview`: `{id}` for a failed delivery; returns a digest-bound current diff, file contents, staging and existing commits. Unexpected files/exclusion changes require separate review.
- `git.replan`: `{id,digest,note}`; confirms that preview, unstages only its listed paths and supersedes the failed plan without deleting changes or commits.
- `git.correct-hook`: `{id,digest,note,acceptRuntime:true}`; explicitly adopts the current executor for a bounded same-task correction, followed by proposal approval and fresh reviews. Uses only originally approved selected implementation paths.
- `pr.draft`: `{taskId,notes?}`; read-only project PR skill, requiring a committed branch range. Stores reusable title/body and provenance.
- `pr.draft-file-preview`: `{taskId}`; prepares the exact `pr-description.md` proposal. `pr.save-draft`: `{taskId,digest,note}` approves only that displayed file proposal, not publication.
- `task.approve-plan`: `{id, digest, note, activityModel?, runnerChange?, selectedStages?, lintBeforeReview?, testBeforeReview?, useRecommended?}`; approves the displayed plan digest. When a workspace plan completes, `task.recommendedStageRoute` classifies the planned scope (`test_only`, `docs_only`, or `standard` for any production code) and recommends post-execute stages with reasons. Operators may approve the recommended lean route (`useRecommended: true`) or pass explicit `selectedStages` / `lintBeforeReview` / `testBeforeReview` (omitting them preserves the full profile pipeline). After `execute` applies proposals, if the actual applied diff breaks a `test_only` or `docs_only` classification, the host automatically restores `documentation-check` and `quality` (and on `docs_only` escalation, also re-enables `lintBeforeReview` and, when `project.testRecipes.isolated` is configured, `testBeforeReview`) and records `stage_route_escalated`.
- `project.enable-skill-catalog`: `{id}`; explicitly selects the legacy literal catalog from the configured instruction source for new snapshots. No project code is evaluated.
- `project.skills`: `{id}`; lists all `SKILL.md` skills discovered in the configured instruction source across `.codex/skills/`, `.claude/skills/`, `.agents/skills/`, `.gemini/skills/`, and `skills/` (priority order) with `name`, `path`, `source`, `label`, `description`, `access`, and `alternatePaths`.
- `project.bind-skill`: `{id, stage, skill}`; binds a discovered project skill path (or clears the binding when `skill` is empty) to a standard stage (`plan`, `execute`, `quality`, `review`, `draft-pr`, etc.) after verifying the file exists in the frozen instruction source.
- `project.custom-activities`: `{id, action: "list"|"from-skill"|"upsert"|"delete"|"replace", ...}`; manages reusable per-project custom activities composed of built-in stages and `skill:<name>` stages (with optional per-step `provider`, `model`, `reasoning`, and `mode: "read"|"write"`). Enforces read-only safety on `read` activities and requires `plan` (with human approval) before any `write` stage on `workspace` activities. Launch via `task.create` with `profile: "custom", customActivityId: "<id>"` or `profile: "custom:<id>"`.
- `question.resolve` and `task.revise-plan` accept optional `continue:true` to queue the same task immediately after a complete resolution/revision request.
For an operator answer to a current Quality or Code Review question, optional `findingDecision: {findingId, effect}` records the answer and its finding cluster together on the reviewed baseline. Select `future_debt` to defer without a merge prerequisite or `before_merge` to retain that prerequisite outside the activity. Creating a continuation alone sets neither effect. Omit the field for an ordinary answer. A later review needs new evidence to reopen that cause.


## Conditional feature splitting

New write activities record `splitPolicy` (default true). A bounded `splitAssessment` on the existing plan/review output may schedule the frozen `repo-feature-decompose` or `repo-feature-split-prs` procedure. A recommendation must include a reason and evidence; hotfixes, split children, legacy tasks without this policy, missing frozen skills and cohesive work do not acquire an automatic split stage. Planning decomposition applies to feature/workspace/review correction; final extraction also applies to simplification. Documentation-only and read-only review flows do not automatically split.

A keep-together assessment resumes the original plan approval or handoff. An unresolved integrated analysis uses the existing answer-and-continue state. A concrete split recommendation pauses at `awaiting_split_decision`; it never creates branches from model output alone. Standalone analysis profiles remain read-only until a separate host approval.

- `split.preview`: `{taskId,integrationBranch?}` returns pinned local base/source SHAs, source fingerprint, configured project digest, branch destinations, ownership, dependency graph, exact text extraction and a digest. Remote freshness is explicitly unverified unless previously recorded. All source changes must be accounted for. Shared files need ordered semantic before/after edits. Unsupported binaries, mode changes, unsafe paths, occupied destinations and unresolved decisions fail closed.
- `split.approve`: `{taskId,digest,note,integrationBranch?}` approves that exact preview, preserves the source, records a coordinator in `splits`, and changes the original activity to `awaiting_parts`. Roots use the configured project worktree procedure or owned private clones. Child activities inherit frozen instructions and base choices, have bounded ownership, and cannot recursively split. Decomposition children retain plan/file approval; extraction is applied through the proposal boundary and independently reviewed.
- `split.keep`: `{taskId,digest,note}` binds to `task.inspect.analysisDigest` and resumes the original plan or delivery without allocation.
- `split.answer`: `{taskId,digest,text}` answers a completed standalone analysis with open questions and requeues that same analysis, preserving its instructions and history.
- `split.advance-preview`: `{taskId}` shows reviewed clean committed predecessor SHAs, releasable parts, exact aggregate content, pending work and a digest. Multiple predecessors without a common containing head require an isolated integration activity, its reviews and an explicitly approved commit before the consumer can start. No automatic merge, staging or commit occurs.
- `split.advance`: `{taskId,digest,note}` accepts that displayed dependency/integration preview. It resumes preserved partial destinations, releases ready children or creates aggregate review work. After all parts and final integration are reviewed and committed, it verifies the actual aggregate against approved reconstruction before completing the parent with a `splitDelivery` link. Changed prerequisites/source/aggregate stop continuation.

`task.inspect` exposes `split` and `analysisDigest`. Split children also expose their actual start/PR target topology and target diff in the review packet. A child targeting the destination branch may include inherited prerequisite changes; the UI warns about this. The aggregate PR may remain large. Git commit/hooks, publishing branches and publishing PRs retain their separate approvals. Partial worktrees are never deleted by split recovery; configured-worktree bootstrap recovery continues through `workspace.recover`.

Supported extraction is UTF-8 regular text within the proposal size limit, including BOM, trailing newlines and deletions. Existing mode-preserving file edits are supported; new executable files, symlinks, binary content and mode changes require another explicit procedure. Unrelated source changes must be resolved or scoped in a new assessment before executable extraction; there is no silent exclusion or conflict resolution. Content equivalence is not runtime validation.

## Guided setup from a published instruction branch

`project.prepare` takes a repository root and optional name. It reuses a unique registration or registers the current branch as the default activity base with local folder instructions. Creating and starting an onboarding activity are separate commands.

`project.setup-preview` accepts `{id?, repository, name?, instructionsRef?, nativeWorktree?, baseBranch?, model?, stageModels?, riskModel?, reasoning?}`. The default instruction ref and activity base are `develop`; they are independent. It reads committed instructions directly from the selected local Git ref, discovers `repo-*` skills without requiring the legacy catalog, and reports the resolved SHA, missing workflow skills, compatible wrapper candidate, static local wrapper dependencies and local executable mismatches. A project without a wrapper defaults to native Git at the pinned SHA unless nativeWorktree is false. AGENTS.md supplies the instruction anchor when the worktree skill is absent. unavailableSkills lists optional stage bindings absent from the ref. It never fetches, checks out another branch, executes project code or starts a model. Its returned digest covers the configuration and prior project record.

`project.setup` accepts the same fields plus `digest`. It rechecks the preview, requires the entry instructions and matching local recipe files, then saves the project and pinned worktree recipe. Configuration changes are blocked while that project's workflows, research or delivery preparation are active. Saving enables the displayed project-owned wrapper for later explicit workspace creation; it is not bootstrap authorization for model stages.

Projects with `instructionsRef` read only Git blobs at that local ref. New tasks freeze the then-current ref/contents; existing snapshots remain unchanged. Required instructions do not fall back to another checkout or to uncommitted files. The local principal checkout supplies executable scripts only after their bytes and the committed branch bytes match the pinned recipe. Wrapper/skill updates require reviewed setup again. Manual source-directory projects retain their existing semantics, including explicitly selected uncommitted instructions.

`task.inspect.instructions` includes the frozen `ref` and `revision`. Wrapper JSON that reports `environment: operator_pending` or `nodeModules: missing` is retained as pending preparation, not bootstrap completion. No project-specific database, package-manager or architecture rule is built into guided registration.


`product.improvements` reads local task events across all projects and returns
ranked Engineer Factory process observations, affected activity references, suggested
investigations and validation steps. It requires no project selection and performs
no model invocation or mutation. Counts are not causal diagnoses. Project feedback,
review findings, raw errors and question contents are excluded. The existing
`improvement` activity remains a separate, explicitly named project-instruction
workflow for compatibility. It requires an explicit `project.skills.propose` binding
to a skill present in the frozen project source; no built-in procedure is supplied.


`project.readiness` accepts a project `id` and checks activity skill requirements
against its configured source (committed ref or local folder). It returns source
provenance, per-activity missing skills/configuration, and last-known connection
status. It does not authenticate remotely or run project scripts. The overview
includes the same source/skill availability for disabling unavailable activity
choices. Optional provider connections do not block unrelated local activities.


### Git preparation progress

`git.prepare` and `git.prepare-imported-pr` accept an optional unique `requestId`. While the command runs, `git.prepare-progress` accepts `{ projectId, requestId }` and returns `phase`, optional `percent`, `elapsedSeconds`, `reusedObjects` and `finished`. Progress is advisory and never confirms a snapshot or authorizes an activity. Only the successful preparation response supplies the snapshot ID and approval digest. Provider diagnostics and credential-bearing output are never returned as progress.

Preparation seeds an independent bare repository from the latest available snapshot for the same project and remote, or the configured project repository. Local immutable Git objects may share filesystem hard links; snapshots never depend on an alternates file. A shallow or unavailable seed falls back to an empty repository. Every preparation still fetches the selected remote refs, verifies imported PR SHAs when applicable, and computes the merge base. Failure cannot substitute cached refs for fresh remote evidence. Source branches, worktree files and previously confirmed snapshots remain unchanged.

### Proposal review and continuations

`proposal.hunks` takes the proposal ID and displayed digest and returns zero-based line ranges from its stored before/after snapshots. Creation and deletion are whole-file choices. `proposal.revise` accepts the retained changes and a note, and the browser supplies the source digest. A revision replaces the pending proposal. Applying the replacement requires a decision on its own digest. An explicit `outsideScope: true` on revision counts that superseded proposal as an out-of-scope correction in the delivery summary.

`findings.select` can route one explicit selection across implementation and OpenAPI. Implementation runs first and any proposals require approval before the documentation group runs. Both groups count as one remediation round and retain their own allowed paths. An exclusively OpenAPI correction from Quality or Code Review can return directly to the configured reviews after specialist reconciliation. Combined changes retain the implementation reconciliation pipeline.

`task.revise-plan` accepts an optional current `questionId` to record the scope response and invalidate the old plan together. Other open questions still require answers. `task.inspect.delivery` reports linked activities, their original statuses, plan approvals, applied and superseded proposals, and time of first recorded validation result. Validation evidence belongs to its recorded diff.

## Per-activity execution and partial delivery

- `task.inspect.events` includes `delivery_incomplete` when a stage requires revision due to incomplete delivery. The event's `data.stage` identifies the stage, and `data.remainingWork` contains the array reported by that stage, which may be empty. When execution requires revision while evaluating proposal output transmission, `data.missingOutputPaths` also lists the missing proposal paths and may be empty. Historical `delivery_incomplete` events can have empty `data`. The separate `output_incomplete` event tracks partial proposal output and whether transmission will be retried.

- Feature and hotfix creation accepts a descriptive branch such as `feature/TEST-123-add-content` with or without a card import. With an imported card the branch must match its key and activity profile.
- `task.continue-plan {id,digest,workspaceId?}` prepares a linked activity for fresh plan approval when the original plan awaits approval or execution failed before any retained proposal. It verifies the target checkout, original commit, baseline, scope and frozen instructions before reuse. The default target is the original workspace.
- The provider receives path-keyed operations for bounded mixed batches of anchored edits and full-content writes. Approval, storage and application still use the canonical change list.
- Usage reports reconcile stage results with the provider event journal by thread, including failed calls. Duration and failure reasons appear when recorded.
- A documentation assessment can mark a topic `current` with read-only evidence outside the approved write scope. Only required writes must match the approved documentation paths and targets. The documentation retry preview can reuse a retained, baseline-matched assessment when that evidence alone triggered a scope hold. Quality and review still check the contract. Remediation confined to tests and approved OpenAPI files can return directly to configured reviews. Small changes carry exact edited lines into previously completed independent assessments on the matching baseline.

- New activities inherit project stage and risk routing. Optional `model` and `reasoning` override that routing for one activity. `task.model {id, activityModel}` replaces the override at the next stage; an empty object clears it. All model calls explicitly request the standard service tier. Historical clients can send `serviceTier: "fast"`; the host normalizes it to the standard tier. Runtime records report the requested configuration.
- Existing UTF-8 files can be proposed as `{path,baseSha256,edits:[{search,replacement}]}`. The hash is of the original bytes. For an approved workspace edit the host supplies available original SHA-256 values in the stage prompt (up to 64 paths, 1 MiB per file and 8 MiB in total). A literal search must be unique when startLine is absent or null. An explicit 1-based startLine anchors the exact literal at the beginning of that original line. All ranges must be disjoint. The host materializes the full reviewable diff before the normal digest-bound file decision. Full contents and explicit deletions remain supported.
- An incomplete execution can report `deliveryDetails.missingOutputPaths` when transmission is its only pending work. The host keeps complete proposals read-only and requests only the missing approved files under the same plan and baseline. After a retry without progress, `task.resume-output {id,digest}` resumes under the displayed plan digest and the existing attempt budget. Other incomplete work retains its normal review hold.
- An approved continuation can request `planDetails.reuseParentDocumentation`. For a verified test-only change, the host can directly reuse matching parent evidence. For a behavior-preserving internal correction eligible for focused review, the reviewer checks the parent documentation for both API and operational impact. Unconfirmed or stale evidence restores the documentation assessment and both reviews.
- `task.inspect` and `task.report` expose `flowMetrics` with time until proposal creation, first and last application, last application to first human review, and time per stage. Each review pass reports inspected and inherited file counts and new and repeated finding keys. Timing fields without a recorded event are null.

For Jira backlog triage, call `source.import` with the project and 1–10 issue links, then `task.create` with the same `projectId`, `sourceImportId` and `profile: "backlog-triage"`. Creation fetches develop from origin into a snapshot and prepares an isolated read-only analysis checkout. Start with `task.start`; `task.inspect` returns the pinned SHA, usage and one structured decision per issue under the stage result's `cards`. The default is one GPT-6.2 Sol medium turn per batch. Running an implementation is a separate operator-selected activity.

Code reviews use the frozen project simplification guide as read-only criteria in the Quality and Code Review design gates when present. Both stages retain their own primary skill. Completed and incomplete code reviews generate a standalone HTML file in the private reports directory. Use `task.review-html` with the task ID to regenerate a report from recorded results, including historical reviews and subsequent author responses. The default response contains the file path and filename. Set `includeHtml: true` to receive the document for browser preview or download.

New code-review findings compare the pinned base with the reviewed head or working diff. Each review stage records introduced, amplified, preexisting or uncertain attribution with before/after evidence and an explanation. Unchanged preexisting debt is optional. Historical records without this comparison remain unclassified. When reviewers disagree about PR versus debt attribution, the report surfaces the disagreement.

For contextual Q&A, use `review.ask-finding` with `id`, the displayed report `digest`, the finding's `rootCauseKey` as `finding`, and `question`. The host retrieves the finding and frozen project Q&A skill, verifies the workspace baseline before and after the read-only turn and stores the answer separately from author responses. The local HTML preview can submit directly. A downloaded report can hand a draft question to the originating local installation or copy the question and recorded evidence for another developer.

New workspace activities run ESLint by default. Pass `lintBeforeReview: false` to opt out. The activity runs ESLint on changed JavaScript and TypeScript files before its first configured Quality or Code Review for each workspace baseline. This also applies after remediation. The Linux host runs the principal checkout installation read-only with bubblewrap. The task records missing tooling, unmatched installations, errors and warnings as review evidence. Fixes wholly inside changed lines and approved implementation paths use the existing proposal approval action. The host verifies approved fixes once, then shares the result with the reviewers and commit planner. Existing activities retain their selected workflow.

New workspace records carry `origin` as `created` or `registered`. Commit hook evidence includes Husky shell helpers sourced by the principal checkout hooks and lists missing helpers. Batch validation, commit and publication resolve hooks from the principal repository, retaining the activity working directory, branch and index. Node dependencies resolve from the principal checkout in a private mount namespace. A changed hook source requires a new plan.

## Activity scope, review evidence and handoff

- On a documentation scope hold, `task.scope-preview {taskId}` shows the prior plan digest, retained implementation paths, documentation ownership, target additions and the proposed amendment digest. `task.scope-amend {taskId,digest,note}` approves those exact changes on the recorded workspace baseline and resumes from the retained assessment. Findings with named repair paths outside the authorized stage require a plan revision before scheduling remediation.
- Before a remediation diff exists, the budget estimate distinguishes confirmed and conditional stages. The pending proposal supplies its actual paths for a narrower prediction. Review-only routing after test or OpenAPI changes uses the same path classification.
- `task.lint-report {taskId,baseline}` returns the stored report for that activity and baseline, including the selected installation versions, sanitized diagnostics and their changed-line attribution. The pre-approval ESLint preview runs against proposed bytes at their original paths. Unavailable or unstable previews and candidates that introduce outstanding diagnostics produce no autofix proposal.
- `task.inspect` and `overview` include a handoff summary for manual review. It identifies the final workspace baseline, available lint evidence and outstanding checks recorded by Quality and Code Review. Historical reports can lack diagnostic messages.
- New backlog triage results expose readiness independently of effort and report any outstanding decision. `task.triage-effort {taskId,key,previous,effort,note}` records a revised estimate against the original checkout while preserving the original stage result.
- Workspace activities accept an explicit `delegateProposals` option. An operator can change the setting on an idle approved plan with `task.delegation {id,planDigest,enabled}`. An authorized agent supplies `delegated: true`, the current approved `planDigest` and the pending proposal digest to `proposal.decide`. The stored decision identifies the delegated actor. Product questions, scope amendments, plans and manual review retain their own decision boundaries.
- Workspace activities accept `delegateLintFixes`, also changeable with `task.delegation {id,planDigest,enabled,lintFixes}`. When set, the server approves only the pending ESLint fix proposal (`lint_fixes_proposed`) after verifying its digest, the current approved plan digest and that every path is within the approved plan. The decision is recorded with actor `delegated_lint`. Other proposals still need the operator or `delegateProposals`.

### Commit preparation during final review

For a workspace in queued or running quality, review, or understanding with an approved plan, `skill.resolve` can route `repo-commit` to `git.suggest`. A requested read-only preparation may overlap the review. It records a private draft independently of the running task. A matching reviewed workspace, instruction snapshot and hook configuration are required before the draft can become a pending commit plan. A change to those inputs invalidates the draft. Questions remain operator decisions. The normal commit digest and explicit hook authorization are still required. A hook inspection may be reused for matching paths and configuration when its recorded dependencies are self-contained.

Plans classify every proposed path and cite its checkout-relative `precedentPath`. The host verifies cited source files before plan approval. A boundary change with no applicable precedent can record null together with search evidence. Plans trace public representation changes through the affected layers using one observable example.

### Focused continuation review

An approved continuation of a completed workspace review pins its starting files and the rest of the checkout. Feature, hotfix, simplification and human review corrections can use one focused review for up to four existing files and 16,000 characters of exact edits. Multi-file corrections must follow planned existing patterns. The host verifies the before/after chain for each file, its index, mode and the unchanged checkout. Red risk, planned boundary changes, new or deleted files, and external artifacts keep full review. The reviewer inspects every edit and affected consumers and checks changed instructions. Changes to contracts, concurrency, migrations, shared infrastructure or operational behavior, and insufficient evidence, restore the full review sequence. Unchanged coverage retains its source baseline and outstanding validation gaps.

Reviewed activities close administratively after all approved commit groups succeed. The organization record identifies the delivery. Replaying the same approved commit returns its receipt. Hook failures and partially completed groups leave the activity open. Post-commit delivery operations retain their own approvals.

Activity timing in the overview and inspection uses observable transitions. Execution ends at stage output, failure or interruption. Decision and recovery intervals accumulate separately. First human review and first subsequent successful commit are distinct milestones. The activity list shows median and nearest-rank P90 for activities reaching human review in the selected project and profile. Historical records with incomplete transition evidence can undercount waits.

A remediation route records applied paths, proposal references, findings and the selected remaining stages. Matching baseline evidence can focus later reviews. Missing review coverage may receive one corrective response within the existing attempt and timeout limits. Unambiguous, validated proposal groups from an incomplete execution can enter the existing plan-bound partial-output recovery.

### Same-activity scope decisions

`findings.scope-preview` accepts a task ID and selected finding IDs from the current Quality or Code Review. The preview groups exact repair paths by implementation, OpenAPI and other documentation ownership. `findings.scope-approve` accepts the same selection, the displayed digest and a decision note. Each group can propose changes only to its displayed paths. File proposals retain their own approval. Continuations expose their parent's reviewed paths as planning evidence.

For a reserved external artifact created inside the checkout, `artifact.path-preview` accepts `taskId`, `reservedPath`, the actual relative `path`, `provenance` and `reference`. The preview includes the complete text and content digest. Only a new untracked file can be reconciled, and excluding it must reproduce the approved workspace baseline. `artifact.path-approve` takes the same inputs, the preview digest and a note, and records the already generated file under its actual path. After the last reservation is satisfied, `task.start` resumes documentation assessment.

When an approved plan reserves all writable paths for documentation or generated artifacts, the host journals skipped implementation and simplification stages with the plan digest. Simplification also skips when its candidate diff is empty. Inspect and report include objective-wide continuation count, elapsed time to the first observed human review and repeated recorded stages on the same workspace baseline.

The browser requests `overview` with `view: "dashboard"` for compact task summaries. Omit the view for full CLI/API records. The dashboard reuses checkout observations for 15 seconds. Folder instruction readiness has the same display TTL. Branch readiness checks the selected ref on each refresh and reuses successful assessments by commit and project configuration. Manual refresh sends `fresh: true`. Snapshots, inspections, approvals and delivery commands continue to verify their own inputs.

Quality, Code Review and delivery explanations share a private change index keyed by checkout, comparison base, workspace baseline and frozen instructions. Hunk ranges, lexical symbol occurrences and test candidates support navigation. Full coverage and independent assessment still belong to the reviewer. Lint prompts carry a bounded sample of changed-line diagnostics and a pointer to the complete report. A PR draft is reusable when its full prompt, reviewed baseline and committed evidence match.

Consultative question and duplicate assessments run on demand via `decisions.advise {taskId}` on the latest current result. They consume the configured Decisions budget and never advance an activity. `project.readiness {id}` returns the deterministic instruction and flow inventory.

A project may set `executable: false` in its skill catalog descriptor to exclude a skill from implementation selection.

A standalone project skill can provide `calculator.json` and `calculate.cjs` alongside its frozen SKILL.md. The version 1 descriptor lists fixed project source paths in `sources` and names of input parameters holding source paths in `fields`. `skill.resolve` returns `skill.calculate` with the project, selected workspace and recipe digest. Pass these plus `inputs` to calculate. The script receives one JSON object containing `inputs` and a `files` map on stdin and returns JSON on stdout. The host mounts the frozen program and Node runtime in an isolated Linux namespace. Source bytes come from the selected checkout. The result includes source hashes. Changed instructions require a new resolution.

Workspace activities inherit the optional boolean `autoConduct` from their project and can override it at creation. Once the operator approves the plan digest, the server processes verified in-scope proposals and required findings classified as in scope. Questions, scope changes and human review remain operator decisions. The existing agent delegation option continues to support client-driven approvals. On an idle approved plan, `task.delegation` accepts `autoConduct` to change server conduct. A failed verification records an automatic hold.

Pre-review ESLint applies deterministic fixes through the proposal boundary. A changed in-scope error matching a frozen project lint repair rule can trigger one local repair before semantic review. Automatic model routing selects Sol with low effort for this repair. Explicit model settings retain precedence. The normal lint check verifies the resulting baseline.

### Delivery checks and first-pass evidence

Commit and push plans capture principal hook file contents and modes, Husky entry points, the installed dispatcher and tracked files under `.husky/`. A change requires a fresh plan. External programs, user initialization files and helpers outside that directory are outside this inventory.

New activities freeze the optional project-owned `.codex/review-policy.json` from the configured instruction source. Example configuration:

```json
{"version":1,"lintRepairRules":["example/rule"],"verifier":{"path":".codex/review/check.mjs","sha256":"<SHA-256 of script bytes>","extensions":[".ts"],"messages":{"convention":"Check this convention against project precedents."}}}
```

Both capabilities are optional. An absent policy enables neither. A verifier reads `/review/input.json` with `version`, `base`, `baselinePaths` and matching `changes` (path and current content, null for deletion). It prints JSON with a `findings` array of `{path,rule}` pairs referring to supplied changes and declared messages. The sandbox exposes only the runtime and frozen inputs. A script digest mismatch produces `unverified_script`; an execution or result error produces `tool_failed`. ESLint assessment still runs when enabled independently of repair policy.

`task.report` and `task.inspect` expose `flowMetrics.firstPassHandoff` (null until human review), observed rework event counts and individual timed check operations. Timings are milliseconds for ESLint assessment including preview verification, batch pre-commit, and each complete Git commit including its hooks. Older journals have no operation timings. First-pass status concerns observed rework in this activity before its first human handoff. Post-handoff delivery failures still appear in the cause counts.

### Project agent hooks

The project readiness panel exposes `project.hooks-preview {id}`. It inspects the configured instruction source and returns the selected event names, files and content digest. The supported synchronous command contract dispatches to `.codex/hooks/dispatcher.mjs`. The host supports both the explicit Node command and the legacy repository-root dispatcher wrapper. Unsupported commands fail inspection. `project.hooks-enable {id,digest,authorizeExecution:true}` authorizes the displayed revision. `project.hooks-disable {id,digest}` revokes selection for new activities. Existing activities retain their frozen inputs.

Onboarding accepts `prepareAgentHooks:true` to propose a project-specific manifest and JavaScript handlers under `.codex/hooks/`. Applying a proposal and authorizing its execution require separate decisions. Branch-sourced projects must make the reviewed files available at the configured instruction ref before authorization.

Codex stages use a temporary native hook manifest, a private per-run state directory, the target checkout mounted read-only and the approved scripts from the frozen package. Native callbacks receive matching events. Edit and compaction events require an actual matching operation. Host proposal application is a separate operation. A missing required session, prompt or stop callback, or a recorded dispatcher failure, prevents a successful stage. Hook evidence records observed events. Claude stages pass the frozen handlers through per-run CLI settings. Antigravity stages use a private workspace-level `.agents/hooks.json` and translate native camel-case callback fields for the dispatcher. The first `PreInvocation` maps to `UserPromptSubmit`. Tool matchers use the executing CLI's tool names. Antigravity rejects compaction hooks, unsupported session filters and tool rewrites. For both providers the adapter checks the event and handler index for required callbacks before accepting the result. The native login must be usable from the isolated run environment.

After a workspace proposal is applied, the host dispatches the matching PostToolUse change-impact handler with the proposal ID and paths. The evidence distinguishes the host action from a native editing tool. Advisory messages and hook failures are available in activity history and in the next stage context. Changing a provider does not change this host boundary.

An onboarding request may set `prepareWorktreeWrapper: true` to include `scripts/worktree.cjs` in its frozen source and proposal scope. Applying a proposal, committing the reviewed wrapper and enabling the verified recipe are separate operations.

When the frozen `repo-agent-context` skill includes `scripts/build-context.mjs`, `skill.resolve` returns `skill.context-build` with the selected project, optional workspace and recipe digest. The UI exposes the same action under **Escolher skill especializada**. The command runs the frozen standalone Node module without a model in a Linux Bubblewrap namespace. It receives a read-only source view at `/workspace` and a slug derived from the project repository name as positional arguments. The view includes supported text source files from Git's tracked and non-ignored untracked inventory and excludes dependency, build and private configuration directories. Source limits are 50,000 files and 256 MiB. The builder writes up to 64 top-level Markdown or JSON files totaling at most 16 MiB under `ENGINEER_FACTORY_CONTEXT_OUTPUT` (also available at `/tmp/codex-agent-context-kit/<slug>/output`). Successful runs return the private result directory, file hashes and source count. The checkout and project scripts are never output destinations.

For PR drafts, new instruction snapshots include the referenced Markdown template from the configured instruction source. Place a standalone line such as `` PR template: `docs/reviews/change.md` `` in the bound PR skill to select a repository-relative file explicitly. Conventional templates in the root, docs or .github directory, including named templates under PULL_REQUEST_TEMPLATE, are recognized case-insensitively. An explicit selection takes precedence. A missing required template or ambiguous selection blocks drafting until a new snapshot captures the correction. An inline skill format works without a separate template.
