# Administrative MCP operations

Use these tools from the administrative Engineer Factory connection. Project-scoped MCP clients retain their existing permissions. All examples use fictional activities and illustrative digests. Replace them with the current values returned by your own connection. Response excerpts omit unrelated fields.

## Remote capability and operation coverage

Call `factory_capabilities` with `{}` before relying on a remote operation. Check `compatible`, `remoteSupported` and `remoteCoverage.supported`. General compatibility requires matching versions and administrative revision 1. The five activity tools also require the service to advertise `remoteOperations: 1`. If that support is missing, their operation entries become `local_only`.

Check each operation's `mode`, `reason` and `prerequisite` in both discovery views. The `tools` list describes the MCP client. The `recovery` list in `factory_capabilities` reflects compatible service support. For example, `task.change-model-preview` and `task.change-model` require `factory_change_model` in `recovery`. Both are `local_only` when the service lacks `activityRouting: true`, even with matching versions. An incompatible service disables the recovery tools, plan approval, the dedicated `factory_token_defaults` action and Full Auto operations. Reconnect after updating or reopening Factory and refresh capabilities.

When an operation includes `routes`, its top-level `tool` and `prerequisite` describe the first listed route. Check each route's own `tool` and `prerequisite` before choosing a workflow. An operation remains `interactive_decision` while a listed workflow is available, even when `recovery` is empty. Each workflow still requires its own eligibility checks and personal confirmation.

When `compatible` is false, both `factory_capabilities` and `factory_catalog` list these conditional routes.

| Operation | Available workflow and prerequisites |
| --- | --- |
| `task.start-preview`, `task.start` | Use `factory_create` during confirmed creation of a new eligible activity without `draftOnly`, or `factory_review_batch` for new PR review drafts in the confirmed batch. Confirm the displayed execution separately. Starting an existing draft through `factory_decision` requires a compatible service. |
| `task.budget` | Use `factory_decision` without `operation` for a paused activity with an exhausted budget or an eligible additional remediation round. Review and confirm the displayed limits. |
| `task.intake-resolve` | Use `factory_decision` without `operation` for a feature awaiting a discovery answer. Confirm the displayed question and answer. |
| `task.plan-retry-preview`, `task.plan-retry-prepare` | Use `factory_decision` without `operation` for a failed feature plan with no saved plan. Confirm the runner, limits and retry note. Preparation leaves execution pending. |
| `settings.activity-preview`, `settings.activity-apply` | Use `factory_configure` with `section: "settings"`, then **Budget defaults for new activities**, in the local desktop dialog for a shared project and confirm locally. The dedicated `factory_token_defaults` action is disabled while `compatible` is false and omitted from `routes`. |

With a compatible service, check `routes` again for eligible existing-activity starts through `factory_decision` and recovery workflows through `factory_resume`, `factory_answer` or `factory_budget`. For ordinary pending answers, `factory_answer` can request `task.start-preview` as part of the answer workflow.

For `settings.activity-preview` and `settings.activity-apply`, both discovery views distinguish the dedicated remote token-defaults action from the local desktop dialog. When `compatible` is true, `settings.activity-preview` is `direct` and `settings.activity-apply` is `interactive_decision`, both listing `factory_token_defaults` first (token defaults only, requiring a shared project and personal confirmation for `set`) and `factory_configure` second (`section: "settings"` -> **Budget defaults for new activities**, covering all activity limits in the local desktop dialog). When `compatible` is false, `factory_token_defaults` rejects calls with `incompatible` without invoking `settings.activity-preview` or `settings.activity-apply`, and both commands report `mode: "interactive_decision"` with only `factory_configure` in `routes`. Unshared projects are rejected with `scope_required` on both routes.

For an eligible documentation scope hold, use `factory_decision` from the originating connection. With a compatible service, `task.scope-preview` is `direct` and `task.scope-amend` is `interactive_decision`. Request `operation: "scope-preview"` first, then supply its exact digest with `operation: "scope-amend"` for personal confirmation. When `compatible` is false, both `factory_capabilities` and `factory_catalog` classify both commands as `local_only`. Restore compatibility and refresh discovery before requesting a new preview.

Use `factory_inbox` to read the activity inbox. The standard server reserves `factory.acknowledge` for Factory Review reports and their result digests. Its coverage entry is `local_only` even when `factory_acknowledge` appears in the tool list. Inspect the inbox locally. Marking an activity revision as read requires a separate service route.

Call `factory_catalog` with `{"projectId":"demo"}` for project-specific availability. Both responses include `remoteCoverage.operations`, keyed by application command, and `remoteCoverage.profiles`, keyed by creation route. For example, a supporting service reports this entry under `operations`.

```json
{
  "task.integrate": {
    "mode": "interactive_decision",
    "tool": "factory_integrate",
    "reason": "Evidence only, no merge",
    "prerequisite": "Originating connection and personal desktop or trusted mobile confirmation"
  }
}
```

| Mode | How to proceed |
| --- | --- |
| `direct` | Use the named tool within its stated limits. Check any existing authorization requirement, including an applicable Full Auto policy. |
| `draft` | Confirm creation of a draft. Execution requires a separate action. |
| `interactive_decision` | Review the displayed action and complete the required personal decision. Some commands are available only within the named workflow. |
| `local_only` | Follow the entry's `reason` and `prerequisite` in the local application or CLI. |

Check `requirements` and, when present, `available` before using `factory_create`. The catalog's `creation` list identifies `feature` and `code-review` as `create_and_start` routes with separate creation and execution decisions. Other built-in profiles create confirmed drafts. The map also covers `pr`, `pr-fix`, `issue` and `merge-conflict`. For a custom workspace draft use `kind: "workspace"`, `customActivityId` and `revision`. Look up `custom:<id>` in the project catalog. Read-only custom activities require local creation.

`factory_catalog` enforces a strict 96,000-byte UTF-8 transport limit on its combined JSON response, including `remoteCoverage`. Its closed input schema accepts `projectId` plus optional `offset` (integer `>= 0`) and `digest` (64-character lowercase hex SHA-256). When the combined catalog fits within 96,000 UTF-8 bytes, `factory_catalog` returns the complete response unchanged with no `continuation` field.

When the combined catalog exceeds 96,000 UTF-8 bytes, `factory_catalog` pages the six variable collections in fixed order (`skills`, `bindings`, `customActivities`, `flows`, `remoteCoverage.profiles` and `remoteCoverage.operations`) while repeating the remaining catalog metadata on every page. Each page stays within 96,000 UTF-8 bytes and includes `continuation` with `digest`, `offset`, `nextOffset`, `returned`, `total` and `complete`. `continuation.digest` hashes the full combined snapshot (separate from the top-level project catalog `digest` used by `factory_bind`). Request each subsequent page by passing `continuation.nextOffset` as `offset` and `continuation.digest` as `digest` until `continuation.nextOffset` is `null` (`complete: true`), then merge the paged collections to reconstruct the full catalog without silent truncation.

```json
{"projectId":"demo","offset":42,"digest":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}
```

`factory_catalog` rejects extra fields, invalid types, `offset > 0` without `digest`, `offset > 0` on a single-page catalog or an out-of-range `offset` with `invalid_fields`. If the project catalog, global workflow templates or service capabilities change between pages (or `digest` does not match the current combined snapshot), it returns `catalog_changed`; call `factory_catalog` again without `offset` and `digest` and read every page from the start. If the repeated envelope or any individual entry cannot fit within 96,000 UTF-8 bytes, it fails closed with `catalog_oversized` without partial output or silent truncation; inspect the project catalog locally.

Discovery grants no access. Use the named tool's schema. There is no arbitrary command forwarding. OS and provider login, enrollment, persistent mobile trust changes, push and PR publication stay local. Private installation in the existing start workflow requires its own decision. The test tools below cannot install dependencies.

## Activity replay, predecessor evidence and human review responses

### Inspect recorded activity state

Call `factory_replay` (`task.replay`) with `{"projectId":"demo","id":"activity-1"}`. This read compares recorded state and proposal receipts without starting recovery.

```json
{
  "id": "activity-1",
  "consistent": true,
  "issues": [],
  "unrecognizedIssues": false,
  "integrity": {"intact":true,"linked":true},
  "state": {"status":"interrupted","stage":"plan","attempts":1},
  "counts": {"events":8,"attempts":1,"decisions":0,"approvals":0,"applied":0},
  "recent": {"attempts":[{"stage":"plan","provider":"codex"}],"decisions":[],"approvals":[]},
  "next": "preview_resume"
}
```

Each `recent` array contains at most five entries. Attempts expose stage and provider, decisions expose their action and approvals expose their type. Unknown values can appear as `unknown`. Raw events, notes, proposal contents, local paths and credentials stay private.

Check `consistent`, `integrity`, `issues` and `unrecognizedIssues` before following `next`. An inconsistent replay returns `inspect_records`. Inspect the activity and receipts locally. Even `preview_resume` is advisory and grants no execution approval.

### Record an integration already performed

Use `factory_integrate` (`task.integrate`) after reconciling predecessor changes separately. The destination must be a verified workspace in `draft`, `blocked` or `interrupted` with 1–19 distinct predecessors in the same project. Each predecessor must be `ready_for_manual_review` or `completed` with an unchanged reviewed checkout and current instructions.

```json
{"projectId":"demo","id":"activity-2","note":"Manually reconciled the predecessor changes and checked the resulting workspace."}
```

Review the destination ID, `head`, previous `baseline`, `observedBaseline`, note and every predecessor's ID, status and `finalDigest`. Confirm only the exact observed result. A changed checkout can establish an initial baseline through this operation only at or before the `plan` stage, with no current plan, previously approved plan revision, proposal IDs, pending output or native hook checkpoint. The current stage must match its recorded position in the workflow.

For example, a blocked activity awaiting its first plan can record a manual integration. A blocked or interrupted execution with an approved plan cannot move that approval onto changed content. The service checks eligibility before presenting the decision and again under the workspace locks. If the baseline is unchanged, the ordinary integration checks still apply.

Immediately before saving, the service compares the integration record's workspace digest, HEAD, note and mapping of predecessor IDs to reviewed digests with the confirmed values. A mismatch at this check returns `remote_changed` before the service changes `task.integration` or `task.baseline` or emits `integration_recorded`. Inspect the current checkout and predecessor evidence before requesting a fresh confirmation.

```json
{"id":"activity-2","recorded":true,"baseline":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","predecessors":1,"noMerge":true,"started":false}
```

The service records the statement, HEAD and predecessor digests and updates the activity baseline to the observed workspace digest. It leaves files and execution status unchanged. A subsequent checkout change requires fresh evidence.

### Record an attributed human response

Read `factory_report` with `projectId` and `id`. Continue with `report.nextOffset` as `offset` and the same `report.digest` until `nextOffset` is null. Restart from the first page if the report changes. Select an exact report question or a finding's `rootCauseKey`. `factory_decision` with `operation: "inspect"` exposes available finding keys.

Request `factory_review_response` (`task.review-response`) using the current report digest.

```json
{
  "projectId": "demo",
  "id": "activity-3",
  "digest": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "subject": "Which contract?",
  "text": "The current contract applies.",
  "source": "Synthetic author"
}
```

Confirm the subject, response and attribution on the displayed baseline. Use nonblank text and a credential-free source. Supply a plain attribution such as `Synthetic author` or an HTTPS URL without user information, query parameters or a fragment. The service validates HTTPS references and displays their canonical form. For example, `https://example.com` appears as `https://example.com/`. Review that exact value before confirming. The decision digest covers the displayed source, and the service records it unchanged. A substituted source invalidates the decision. The limits are 4,000 characters for a subject or integration note, 10,000 for the response and 1,000 for its source.

```json
{"id":"activity-3","recorded":true,"baseline":"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc","resolvesFindings":false}
```

The response becomes part of the consolidated report and changes its digest. Read the report again before another response. Findings, verdict, execution status and approvals remain unchanged.

## Isolated test preview and execution

`factory_isolated_tests` configures a recipe through a separate decision. `factory_tests_preview` and `factory_tests_run` use the project's current isolated recipe. They require a verified workspace, current baseline, matching checked workspace validation, a ready executable, Bubblewrap isolation and eligible relative paths.

1. Call `factory_tests_preview` (`task.tests.preview`) with `{"projectId":"demo","id":"activity-4"}`. This read executes no tests.
2. Compare the recipe with the expanded command, every selected path, prerequisites, timeout, baseline and validation identity. Check the complete preview digest.
3. Request `factory_tests_run` (`task.tests.run`) with that exact digest. Review the same preview in the personal confirmation form before authorizing one execution.

A synthetic preview illustrates expansion of the standalone `{paths}` argument.

```json
{
  "taskId": "activity-4",
  "mode": "isolated",
  "scope": "touched-isolated",
  "recipe": {
    "mode": "isolated",
    "command": "node",
    "args": ["--test","{paths}"],
    "pathPattern": "example[.]test[.]mjs$",
    "prerequisites": "Synthetic offline fixture",
    "timeoutMs": 600000
  },
  "command": "node",
  "args": ["--test","tests/example.test.mjs"],
  "paths": ["tests/example.test.mjs"],
  "prerequisites": "Synthetic offline fixture",
  "timeoutMs": 600000,
  "requiresDependencyConfirmation": false,
  "baseline": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
  "validationIdentity": "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
  "recipeDigest": "1111111111111111111111111111111111111111111111111111111111111111",
  "isolatedRecipeDigest": "2222222222222222222222222222222222222222222222222222222222222222",
  "digest": "3333333333333333333333333333333333333333333333333333333333333333"
}
```

| Preview field | Meaning |
| --- | --- |
| `digest` | Exact preview to submit for execution. |
| `recipeDigest` | Current project recipe collection. |
| `isolatedRecipeDigest` | Individual isolated recipe. The run result and private report identify this recipe as `recipeDigest`. |

The run request contains only the activity identifiers and preview digest.

```json
{"projectId":"demo","id":"activity-4","digest":"3333333333333333333333333333333333333333333333333333333333333333"}
```

The service locks the workspace, refreshes readiness and rechecks the decision before execution. It checks the activity, access and validation inputs again before accepting evidence. The isolated runner uses the read-only sandbox with `runTriage: false`. There is no integration mode, host fallback, installation or model triage. Recipe timeouts range from 5,000 to 600,000 milliseconds.

After desktop or trusted mobile confirmation, cancelling `factory_tests_run` interrupts the HTTP request. The service forwards cancellation to workspace readiness checks and the isolated runner. The HTTP request also has an independent timeout of 900,000 milliseconds (15 minutes). The recipe's own timeout still applies during execution.

A successful result includes compact evidence such as the following fields.

```json
{
  "id": "activity-4",
  "mode": "isolated",
  "status": "passed",
  "recipeDigest": "2222222222222222222222222222222222222222222222222222222222222222",
  "reportId": "4444444444444444444444444444444444444444444444444444444444444444",
  "attemptReportId": "attempt-1",
  "exitCode": 0,
  "durationMs": 2
}
```

Retain the returned `baseline`, `digest`, report identifiers and `validationIdentity` when available. A `failed` result also carries `failureKind` and `reason`. Inspect the private report locally with `task.test-report` using the activity ID, returned baseline, `mode: "isolated"` and `attemptReportId`. Raw streams and error excerpts stay out of the MCP result.

## Connection authorization, prerequisites and recovery

All five tools require an active administrative connection and a shared project. Use the originating connection. Replay permits an absent recorded origin but rejects a conflicting one. The other four require a matching subscription grant or an eligible matching draft connection. A draft connection alone applies to ordinary workspace or read activities without custom activity, selected feedback or merge handling. Complete the operation locally if the required origin cannot be established.

Except for replay, select an idle, open activity with an available checkout, current runtime and unchanged instructions. The checkout must match the activity baseline except for the limited initial baseline update described in [Record an integration already performed](#record-an-integration-already-performed). Full Auto activities must have reached `ready_for_manual_review` or `completed` for these operations.

For integration, review responses and test execution, confirm personally in the desktop dialog or through a trusted mobile connection supporting `elicitation.form`. Check `factory_mobile` with `operation: "status"` and the project ID. Read every page before authorizing the final form. Continuing to another page grants no approval.

The service binds a single-use confirmation to the connection, project, activity, `operatorDigest`, instructions, workspace observations and operation-specific evidence. The confirmation expires within 15 minutes and can become invalid earlier. The transport and service recheck sharing and applicable mobile trust. A chat reply cannot authorize the operation. The five closed schemas reject extra fields, including `confirm`, `assistantClient`, `operatorDigest`, `mobileDecision` and `manageHere`.

| Blocker | Recovery |
| --- | --- |
| `remote_support` | Finish active work, reopen Factory, reconnect the administrative client, refresh `tools/list` and check capabilities again. |
| `scope_required`, `remote_origin` | Verify project sharing and the original connection locally. Check whether mobile trust or the session changed. |
| `remote_confirmation` | Restore the desktop dialog or use an authorized connection with form support. |
| `remote_workspace` | Check workspace ownership, checkout availability, running operations, activity state and current instructions locally. |
| `remote_runtime` | The activity runner changed. Review local recovery options or create a continuation with the current runner before requesting another decision. Refreshing the preview alone cannot resolve this mismatch. |
| `remote_replan` | The changed checkout cannot inherit the existing plan or authorization through integration evidence. Reconcile the checkout locally or create a continuation and review a new plan before resuming. |
| `remote_predecessors` | Verify the predecessor selection, project, review status, instructions and unchanged reviewed checkouts locally. |
| `remote_report`, `remote_changed` | Inspect current state, reread the report or obtain a fresh preview and review the new decision. |
| `remote_recipe`, `remote_preparation` | Configure the isolated recipe if missing. Run `task.validation-check` locally, resolve executable or dependency requirements and authorize any necessary installation separately. |
| `remote_sandbox` | Restore Bubblewrap support and refresh workspace validation locally. |
| `remote_paths`, `remote_display` | Inspect path selection and the complete operation locally. Unsafe or oversized details cannot be confirmed remotely. |

After cancellation or expiry, inspect the activity before requesting another form. Treat cancellation after dispatch, a timeout, a disconnect, a lost acknowledgment or `remote_uncertain` as an unknown outcome. Cancellation can arrive after execution has begun or evidence has been saved. It does not roll back completed work. Never retry automatically. An unrecognized HTTP 400 error after dispatch of a write can also mean `remote_uncertain`. The service may have saved the result before failing to append its journal event. A missing event does not establish that the operation had no effect.

Use `task.inspect` locally and compare the saved records with the intended action, even when the corresponding event is absent.

| Operation | Saved evidence | Journal event |
| --- | --- | --- |
| `factory_integrate` | Check `task.integration` for the note, HEAD, workspace digest and predecessor digests. Compare `task.baseline` with the confirmed observation. | `integration_recorded` |
| `factory_review_response` | Check `task.reviewResponses` for the subject, text, source and baseline. Read the current consolidated report again. | `review_response_recorded` |
| `factory_tests_run` | Check `task.focusedTests` and `task.testEvidence` for the attempt and recipe on the confirmed baseline. Inspect the private `task.test-report` when available. | `focused_tests` |

If the intended result is already recorded, retain that evidence and avoid submitting the operation again. Revocation during a test can prevent evidence acceptance even after execution began. Resolve any uncertainty before requesting a fresh personal decision. Final human review and delivery approvals remain separate.
