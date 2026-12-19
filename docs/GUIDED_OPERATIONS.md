# Guided operations

## First use

Use `factory_onboard` to inspect shared projects and saved stage defaults without opening a window. Open **Setup** from the desktop or request `factory_setup` only when changing preferences or resolving a missing prerequisite. Return to the checklist whenever needed. Choose the language, subscription, accounts, notifications and conduct. Enabling desktop alerts sends a test. The inbox works independently of desktop notifications.

A worker subscription and repository access use separate credentials. Select the local GitHub CLI account or a dedicated login in the Linux session. Verify access to the intended repository. PR reviews read GitHub alone by default. Jira is optional. Finish authorization in the browser and select the Jira site. Reuse the same connection while waiting. An expired or cancelled challenge requires a fresh authorization. Never send a login URL or code in chat.

Use `factory_register_batch` to select a parent folder. Review the direct Git children and choose each instruction source. The UI offers local worktree candidates and an external folder picker. Folders without an initial commit, linked working copies and common backup names are excluded from discovery. Entries without AGENTS.md are skipped. Existing projects retain their source. Check `factory_catalog` for missing skills and profile availability. Sharing a project includes its activity history.

## Local delivery and maintenance

After human review, call `factory_commit_preview` with the project and activity IDs. Confirm sharing with the displayed subscription worker for planning, or supply a pending delivery ID to inspect it without a model call. Review scope questions locally. Request `factory_commit` with the same IDs, delivery ID, digest and decision note. Confirm the exact groups and hooks locally. Publication is separate.

Use `factory_cleanup_preview` before `factory_cleanup`. Select only eligible candidate IDs from the same project and digest. Check paths and preservation details in the local dialog. Removing worktrees retains branches. Refresh a stale inventory and review it again.

## Reviews and adjustments

Omit `provider` on `factory_create` and `factory_review_batch` to inherit stage defaults. An explicit provider selects one worker for the activity. Use `stageProviders` for individual overrides or `factoryTemplateId` for a saved flow. Review the effective stages before sending context. Existing activities keep their recorded configuration.

Use `factory_review_batch` for up to ten URLs from a project. Confirm the read, isolated drafts and provider startup in groups. Check every SHA and cap. A failed PR is excluded from later confirmations. Shared authentication, connection or rate-limit failures stop preparation. A target branch may advance only by fast-forward with an unchanged head and the same unique merge base. Inspect the imported and fetched SHAs in the affected row. Refresh the PR and verify its refs before retrying a history failure. Check the affected account, URL, permissions or network. Inspect `factory_activities` before another request, especially after cancellation or timeout. Repeat only missing work. Matching URL, HEAD and profile reuse the existing unarchived activity. For a refreshed discussion on the same HEAD, review the previous work locally before closing or archiving it and preparing a fresh activity.

For adjustments, choose **Address PR feedback** or `factory_create` with kind `pr-fix`, a URL and the goal. Omit `workspaceBranch` to keep the original branch. Supply an alternative only with explicit operator approval. Optionally provide string comment IDs. Inspect the displayed selection. Resolved or outdated inline threads are excluded. Ordinary issue comments and review summaries require human judgment. The Factory compares the open PR and discussion snapshot before execution, remediation and human handoff. It stops on changes or incomplete evidence. Posting replies, resolving threads, committing and publishing remain separate decisions.

A PR fix pins the head, remote and selected comments. In projects configured for linked worktrees the preview selects a clean compatible checkout under `.worktrees`, attaches the existing branch, or creates it from the pinned revision. Attaching an existing branch leaves bootstrap pending instead of calling a new-branch wrapper. Check the recovery preview before confirming. A dirty, busy, divergent, locked or unsupported checkout stops preparation. Reconcile stale remote-tracking refs before retrying. For forks, select an explicit alternative. A project without linked worktrees can use a private clone when no original local checkout or branch exists. A review-only PR always uses an isolated copy.

## Conflict resolution

Choose **Resolve merge conflicts** or use `factory_create` with `kind=merge-conflict`, `revision` (ours), `mergeRevision` (theirs) and a new `workspaceBranch`. Both revisions must be locally available. Inspect the pinned commits and file list. This activity prepares a squashed resolution in an isolated workspace. It never continues a pending merge or creates a merge commit. A temporary Git object store produces text conflicts. The host adds clean changes to the same proposal and checks for unresolved markers. Binary files, deletions, mode changes, protected paths and oversized merges require separate handling.

## Interactive decisions away from the desktop

With the host running, check `factory_mobile` with the project and `operation=status`. Only use a trusted client that displays MCP forms directly to the operator. Enabling this delegates display of private planning questions, answers, plans and proposal details and collection of decisions to that client. Confirm `operation=enable` locally before leaving. Authorization lasts eight hours at most, ends on MCP restart and can be revoked with `operation=disable`. Use `factory_decision` on a pending plan or proposal selection. Review the displayed details, select the authorization checkbox and submit the form. The server binds the exact packet to the interactive request. No digest entry or chat approval is accepted. Declining or timing out leaves the decision pending. Packets up to 96,000 bytes (up to 4 MiB for an interactive proposal selection with unchanged outer lines folded) can span multiple pages within one deadline. Set the client tool timeout to accommodate the whole call, including two 15-minute forms during workspace creation and provider start. Only the last page can authorize an action. Unsupported clients, larger packets and other decisions require the desktop. No public network listener is needed.

### Decide what the reviewer is asking for

Select 1 to 100 comments using unique nonempty string IDs. Choose a subset if more than 100 are eligible. For a `pr-fix` activity with selected discussions, inspect each comment's intent and applicability separately. A request for coverage preserves established public behavior. A question about behavior needs an explanation of the intended result before anyone writes an assertion. For a mixed request, keep the coverage work separate from the behavior decision. Pause for clarification when the request is ambiguous.

Review the cited operations, callers, tests and contracts from the pinned base. Compare their inputs and observable guarantees with the operation under discussion. The bounded search can miss relevant code or return unrelated matches. Check the search limitations and contrary evidence. If support is missing or conflicting, resolve the blocking question before proceeding. Never turn the current implementation alone into the expected result.

For a provider without repository tools, check whether the supplied excerpts cover the cited lines and give enough context to establish the intended behavior. The search prioritizes previously approved references, but its size limits can omit relevant evidence. Treat omitted references as unavailable. If the evidence cannot establish the expected result, keep the question open and request clarification before adding assertions.

When preserving behavior, compare the observed and intended results again after approval. They must agree after trimming surrounding whitespace. If the observed result differs, stop proposals and partial transmission, explain the discrepancy and request a decision. Quality and Code Review must block the mismatch and report a required finding. A public change requires a revised plan and explicit authorization.

A selected discussion cannot reserve or import external artifacts. If the proposed plan requires one, request a revised plan that avoids the reservation. Do not generate the file manually or attempt to reconcile it through artifact approval.

### Approve the behavior and each change

1. Compare the observed and intended results in the displayed plan. For a public contract change, explicitly confirm the change and record your reason against the displayed plan digest. Cancel if the intended result is unclear. Answering a question or approving the general plan alone cannot authorize the change.
2. An automatic plan that explicitly permits delegation for unchanged behavior can apply verified proposals and delegated lint fixes after rechecking the selected discussion and checkout. For manual decisions, review the exact proposal or selection against the approved behavior and confirm the plan and proposal digests. If a proposal changes the contract beyond the decision, stop and request a revised plan. A replacement proposal requires a fresh confirmation.
3. If the PR or discussion changes, review a fresh snapshot. If verification is unavailable, check access before retrying. Reassess changed evidence or scope with a new plan. After an interruption, inspect the stored decision before finishing recovery. Do not carry consent over to different content.
4. Keep Quality and Code Review enabled. Both check the actual changes against the intent, cited evidence and approved behavior. Complete human review and the separate delivery decisions as usual.

The Factory checks the discussion and PR HEAD before reserving an attempt, again before sending a request, and after assessment. Repairs repeat the checks. If the activity stops with `feedback_check_blocked`, inspect the reason and attempt history before retrying. For `changed`, review a fresh snapshot. For `unavailable`, restore access and verify the discussion again. A failed check before reservation consumes no new attempt. An existing reservation remains counted even if dispatch stops, and earlier calls retain their recorded usage. If the activity changed during a decision, reload it and review the current digests before confirming again.

Before integration, verify compatibility across the workspace package, installed service, desktop and operator clients, and the [discussion approval protocol](API_CONTRACT.md#selected-pr-discussion-assessments-and-approvals). Check that the service and clients report the same candidate version. Confirm that the clients display and submit both required decisions and that historical activities remain readable. Stop integration if compatibility is unverified. Existing records do not grant consent for a new contract change.

## Conduct and limits

For Codex, `factory_codex_speed` sets `serviceTier` to `fast` or `default` for future activity creation. Override it on `factory_create` with the same field. Check the effective settings at startup. Other providers keep their own settings.

For subscription-based Codex execution, `retryIncomplete=true` requests one corrective response per approved plan, stage and remediation round. Confirm this in the preview. A missing claimed file triggers a request for the entire proposal with the original hashes. Calls, attempts, tokens and daily reservations remain subject to the existing limits. This does not authorize replay of failed MCP tools. The existing missing-file transport can still complete a valid partial transmission. An approved deletion-only plan can produce a local pending proposal without an execution call. Review the deletion before applying it or delegating.

A first review covers the complete change. A verified correction focuses the next pass on its impact and retains coverage obligations. Check `review_scope_selected` for the reason when a full pass is required. Automatic remediation stops for repeated required causes or repeated repairs on the same paths. Inspect the earlier decisions, agree on the shared invariant and regression test, and reconsider the approved scope before proceeding.

## Delivery checks

Filtered isolated test recipes include related test files with matching source names. Configure the optional `full` recipe without path filters for projects requiring a complete offline suite before commit. Use `factory_verify` after human-review handoff. A matching successful independent report can be reused. Set `force=true` for a fresh run. A new revision, change to reviewed content, recipe or prepared dependency identity requires fresh evidence. Review and approve execution separately. A missing or failed mandatory report blocks commit planning. External CI remains separate.

## Delegation

- Manual keeps proposal decisions local.
- Assisted applies verified in-plan proposals and ESLint fixes after plan approval except in the protected discussion flow. The operator retains control over findings.
- Automatic starts after local plan approval and can apply verified changes within that plan except in the protected discussion flow. It can route required findings with approved repair paths. Changed scope, questions, external prerequisites and exhausted limits can still stop the run. Human review remains the final decision.

For selected PR discussions under the new protocol, assisted and automatic preferences can remain saved. Every proposal still stops for local human confirmation, including ESLint fixes. Delegation and automation policies cannot supply either the public contract decision or the proposal confirmation.

Use `factory_delegation` to review the current approved plan and change or revoke delegation while idle. For a read-only review the initial suggestion is three calls per worker and zero correction rounds. An implementation defaults to eighteen calls per worker, eighteen attempts overall and three correction rounds. The desktop shows these limits before startup. Explicit lower caps still apply. Projections depend on the remaining stages. Token checks occur between calls. Approving a budget change does not restart a worker.

For guided implementations inspect workspace checks before the first worker call. If a declared ESLint installation fails verification, review the private installation preview, including network access, package manager version and lockfile. Equal manifests can still require private dependencies. The principal checkout is preserved. Resume the same draft after verification. Other project tools and generated assets can require separate preparation. See [operations](OPERATIONS.md).

## Follow-up

Use **Inbox and results**, the dashboard inbox or `factory_inbox`. Open an item to inspect the local activity. Read receipts bind to one revision. Timing distinguishes execution, awaiting decisions and recovery. Interruption counts reflect state transitions, including transient decisions, and do not measure the number of dialogs seen. Failed alert counts measure reported notification errors. The desktop cannot prove someone read a notification.

For a complete review use `factory_report`. While `nextOffset` is present and non-null, pass it as `offset` with the same report digest. Restart from the beginning if the digest changes. Static findings, executed checks and approval to merge are distinct.

### Planning evidence and interrupted answers

During planning, read_file can read an exact tracked .swcrc, .eslintrc or .prettierrc path (also JSON, JS, CJS and YAML variants of the latter two). Only regular files matching HEAD up to 64 KiB are eligible. Secret screening still applies. Never execute the configuration. New workspace activities freeze referenced rules and command guides from the configured instruction source under docs or supported agent directories. Existing snapshots stay immutable.

After reconnecting the client, authorize factory_mobile locally for the project. For a pending plan question use factory_answer with a proposed text. Review the preview, edit the answer if needed and confirm the form. A confirmed answer queues work. Other stages still require a desktop confirmation.

After a timeout inspect factory_diagnose first. If the same question remains, obtain explicit permission and call factory_answer with recoverExpired=true instead of text. Only the last timed-out planner draft per project is held in connection memory for up to 15 minutes. Reopening requires the same task, preview, instruction digest and questions, plus fresh confirmation. A decline, disconnect or changed context requires a new answer. No automatic retries.

When factory_diagnose returns confirm_planning_runner_locally, use factory_resume with a reason and no token change. Review the previous and current runner digests on the desktop. Acceptance preserves the workspace, frozen source, questions, attempts and limits. It does not start work. Run factory_diagnose again before answering.

### Local candidate 0.2.3

For new Codex activities, factory_codex_speed sets the locally confirmed default. An explicit serviceTier on factory_create takes priority. Check the recorded service tier on every run. Existing activities retain their setting.

Use factory_auto_approve with an explicit GitHub owner/repository and project to authorize read-only imports for automatic pr-fix for up to eight hours on that connection. Disable revokes the project grant. It never follows linked issues. Workspace choice, provider access and the displayed plan still require consent. An authorized form can confirm a plan revision request. Revisions require fresh approval. Only corrections within the approved scope can be delegated. Commit, push and publication remain separate.

Small automatic test-only PR plans show the reduced route before approval. Code review remains mandatory. Quality remains when no isolated recipe is configured. An incompatible change restores the standard route. The first review is comprehensive. Reuse after a revised test plan requires matching acceptance criteria, scope, previous coverage, provenance and a verified chain of edits. An incomplete assessment requires full review.

Use factory_isolated_tests to preview a project-specific offline executable, argument array with an exact {paths} argument, timeout and test path pattern. The local confirmation binds the project revision and recipe. It does not run tests or mutate active activities. Check verification.isolated and verification.lintChanged on the PR activity. Integration checks with services still require a prepared environment and explicit confirmation. ESLint previews use project rules including Prettier where configured. Safe partial fixes are revalidated without rejected files before being proposed.

On the desktop, Updates and backup includes storage totals, a low-space warning and offline backup retention. Retention is opt-in. Keep at least two verified copies. The policy runs under the service lock after a new desktop backup from the UI or a direct `backupState` call, leaving damaged or unrecognized copies untouched. Desktop backups reuse an identical verified snapshot by default. Reuse does not trigger deletion. Backups preserve shared Git objects as hard links within each new copy only. Restore creates independent files. Space checks use logical bytes, so actual disk allocation may be lower. No active data, credentials, project files or standalone packages are rotated by this policy.

### Local candidate 0.2.4

New implementation activities include Prettier in delegated lint fixes. A verified root installation matching the lockfile can preview one contiguous changed range per approved file. The formatter uses a read-only offline sandbox with a shared 15 second budget. Multiple ranges, unavailable tools and edits outside the range fall back to ESLint. ESLint checks the original diagnostics and proposed bytes before proposal submission. Human review and delivery gates still apply.

The trusted form client can confirm workspace creation and provider start or resume. Each form allows up to 15 minutes, subject to client timeouts and grant expiry. After a timeout check factory_mobile status, factory_activities and factory_diagnose. Obtain explicit permission before requesting a fresh preview. Use factory_decision for an existing draft, plan or proposal. Never recreate a saved draft. A timeout saves no approval. The connection can recognize the same preview for another 15 minutes. New connections require fresh trust. Automatic PR reads honor inherited automatic conduct and stay scoped to the authorized repository. The dashboard caches free space and logical backup totals for one minute. Logical size can differ from allocated disk blocks.

### Local candidate 0.2.5

Set the global or project implementation preference in Setup. Automatic conduct takes effect with the displayed plan and its delegation. Existing activities keep their own permissions. Paused questions, scope changes, budget increases, expired consent, conflicts and final review remain operator decisions. Delivery requires separate authorization.

On the dashboard or desktop, select proposals together and enter a shared reason. The service checks every selected digest, path, original file and the activity revision before starting. Each application retains its own receipt and recovery journal. A later filesystem failure can leave earlier proposals applied. Inspect the receipts before any new decision.

Use factory_decision with operation inspect for pending IDs. Use all or select with proposal IDs to request a group decision. The trusted mobile form allows applying, deferring or rejecting the selection with one reason. Large files show changed text with context and the original digest. Use triage with finding IDs and disposition accept, false_positive, out_of_scope or remediate for a locally confirmed decision. Select complete root causes. Scope extensions and recurring failures still need separate review.

On a lost acknowledgment the client checks matching saved decisions without replaying the write. A changed activity requires a fresh decision. Restore an unavailable service and inspect before continuing.

The first Quality pass covers the full change. Later passes reuse compatible verified edits, with full coverage required when the previous scope or evidence cannot be verified. Keep independent enhancements in the activity backlog. Automatic test-only resolution requires approved changes, intact receipts, a matching isolated test recipe, a successful current result covering the affected tests and a subsequent Quality stage. External test summaries cannot close findings.

### Switch workers from a phone

Before leaving the desktop, enable `factory_mobile` locally for the project and trusted client. The eight-hour grant allows the client to display individual confirmation forms. Keep the host online and use the same connection. Check that `factory_capabilities.recovery` includes `factory_change_model`.

1. Use `factory_diagnose` on the existing activity. Wait for an active call to finish. Model changes are available for compatible feature and code-review activities in draft, interrupted, blocked or failed states.
2. For confirmed quota exhaustion, request `factory_change_model` with the project and activity IDs. Factory checks remaining stages, including conditional work. It skips exhausted, unverified and budget-limited destinations. The default order is Codex Astra, Claude Opus, Gemini Neon, at high effort. To prefer Gemini and allow only Claude as the next choice, add `"fallbackOrder":["gemini","claude"]`. A login error or unknown billing state alone never triggers a quota replacement.
3. To change only one stage, supply explicit fields such as `"stage":"review","provider":"codex","model":"gpt-6.3-astra","reasoning":"high"`. Other stages can still block resume. Provider readiness does not verify access to a specific model.
4. Read the before and after selections in the form. Approval saves routing only for this activity. A declined or expired form does not change routing. After any uncertain result, inspect the activity before taking another action.
5. Diagnose again. If eligible, request `factory_resume` and review the separate provider-sharing confirmation. Existing plan, scope, recovery, budget and manual review requirements still apply. No previous call is refunded. For failed planning, prepare the retry on the original provider first. Change the model once the activity returns to draft, before starting it.
