# Remote decisions

## Overview and trust model

Engineer Factory can collect personal operator confirmations through an interactive administrative MCP client that advertises `elicitation.form` (for example Dot, OpenBot, or another compatible client). Client names alone provide no capability guarantee.

Mobile trust is authorized locally per administrative connection (`client`) and shared project (`projectId`):

- **Persistent trust**: configured in the local assistant picker (**Manage mobile decisions** / `factory.mobile-apply`) for an explicit set of shared projects. Persistent trust survives MCP reconnections until changed or revoked.
- **Temporary 8-hour session**: requested with `factory_mobile {projectId, operation: "enable"}` and confirmed locally on the desktop (`factory.mobile-session`). It lasts at most 8 hours, ends on MCP restart or any trust-revision change, and can be revoked with `operation: "disable"`.

Without active mobile trust for the current connection and project, confirmations normally use the local desktop dialog. Set `remoteOnly: true` on `factory_commit_preview`, `factory_commit`, or `factory_cleanup` to prevent desktop fallback.

Every remote confirmation is separate, personal, and bound inside an MCP form to the tool, label, exact displayed packet, and active trust revision. Approval arguments and chat text are never accepted. Each form expires after 15 minutes, and multi-page forms allow authorization only on the final page.

## Capability discovery with `factory_mobile`

Inspect interactive form support, current authorization, and decision boundaries before requesting remote actions:

```json
{"projectId": "PROJECT_ID", "operation": "status"}
```

The response reports:

| Field | Meaning |
| --- | --- |
| `supported` | Whether the connected MCP client advertises `elicitation.form`. |
| `enabled` | Whether remote form authorization is currently active for this connection and project. |
| `persistent` | Whether trust is persistent across reconnections. Temporary sessions omit `persistent: true` and include `until`. |
| `reopen` | Optional in-memory hint `{tool, until}` after a form timeout or interruption. Inspect the saved state before requesting another form. |
| `cancelled` | Optional in-memory hint `{tool, until, next: "inspect_then_request_fresh_form"}` after an explicit cancellation or decline. |
| `next` | Actionable guidance when the client lacks `elicitation.form` or when `enable`/`disable` is called under persistent trust. |
| `remoteDecisions` | Lists of `supported` remote tools, tools accepting `remoteOnly`, and `desktopOnly` operations. |

## Supported remote decisions

When mobile trust is active for the connection and project, the following tools in `remoteDecisions.supported` use trusted MCP forms:

- **Project defaults and policy**: `factory_token_defaults`, `factory_full_auto_policy`
- **Activity and review decisions**: `factory_agent_review`, `factory_create`, `factory_review_batch`, `factory_decision`, `factory_answer`, `factory_resume`, `factory_change_model`, `factory_revise_plan`, `factory_budget`, `factory_evidence`, `factory_delegation`, `factory_verify`
- **Delivery and worktree maintenance**: `factory_commit_preview`, `factory_commit`, `factory_cleanup`

`factory_acknowledge` retains its legacy form routing but is excluded from `remoteDecisions.supported`. The production server handles `factory.acknowledge` as a Factory Review completion requiring a report digest. Do not rely on this tool to mark an activity inbox revision as read remotely.

### Commit planning, commits, and worktree cleanup

1. **Commit planning (`factory_commit_preview`)**
   - Call with `{projectId, id, notes?, remoteOnly?}` on an activity in `ready_for_manual_review`.
   - Before calling `git.suggest`, the form displays the activity `id`, `operatorDigest`, `baseline`, optional `notes`, and the resolved `commit-plan` `route` (which must use a ready subscription provider: `codex`, `claude`, or `gemini`). No commit or push occurs.
   - To inspect an existing delivery without a model call, pass `deliveryId` (without `notes`). Pending deliveries return `{id, deliveryId, digest, status, groups, excluded}`; already `completed` or `failed` deliveries return their read-only receipt `{id, deliveryId, digest, status, commits}`.

2. **Creating local commits (`factory_commit`)**
   - Call with `{projectId, id, deliveryId, digest, note, remoteOnly?}` using the exact pending `deliveryId` and `digest` from `factory_commit_preview`.
   - The remote form displays the complete approval packet: activity `id`, `operatorDigest`, non-empty decision `note`, and the pending `plan` (`id`, `digest`, `status: "pending"`, `groups`, `excluded`, and `hooks`).
   - After explicit confirmation, the transport sends `git.commit` with `hooksAuthorized: true` and an ephemeral `mobileDecision`. It never pushes.

3. **Removing eligible worktrees (`factory_cleanup`)**
   - Inspect candidates first with `factory_cleanup_preview {projectId}`.
   - Call `factory_cleanup` with `{projectId, digest, candidateIds, remoteOnly?}` selecting 1 to 20 distinct `eligible` candidate IDs matching the current inventory `digest`.
   - The remote form displays `digest` and the selected eligible `candidates` with local `path` fields stripped so absolute filesystem paths are not disclosed to the remote client.
   - After explicit confirmation, the transport sends `workspace.cleanup-apply` with `confirm: true` and an ephemeral `mobileDecision`. Branches and recovery files are preserved.

### Service-side verification

For remote approvals of `git.suggest`, `git.commit`, and `workspace.cleanup-apply`, the MCP transport rechecks the live trust revision and project scope before dispatch and attaches an ephemeral `mobileDecision` (`{client, projectId, revision, session?}`). The service removes `mobileDecision` from the command input and calls `verifyMobile` before execution. The following checks apply.

- The trust `revision` matches the current `factory.mobile-preview` revision for that `client`.
- The `projectId` is still shared and authorized either persistently or by an unexpired temporary `session` bound to the same `client`, `projectId`, and `revision`.
- For `git.commit`, the service resolves the owning activity from the delivery record (`taskId`) and enforces both project ownership and the originating administrative connection (`subscriptionGrantDigest`), in addition to exact plan digest, `hooksAuthorized: true`, workspace baseline, and project hook checks.
- For `workspace.cleanup-apply`, the service enforces project, client, and trust-revision checks alongside the exact inventory digest and per-candidate eligibility checks.

## Opt-in `remoteOnly` and fail-closed behavior

`factory_commit_preview`, `factory_commit`, and `factory_cleanup` (listed in `remoteDecisions.remoteOnly`) accept an optional boolean `remoteOnly`.

When `remoteOnly: true`:

- Remote form authorization (`client` present and `factory_mobile` `enabled: true` for that `projectId`) is checked at the start of dispatch—before reading delivery state, calling a model, or running previews or writes—and checked again immediately before opening confirmation.
- The desktop confirmation dialog is never opened.
- Even when `factory_commit_preview` receives a `deliveryId` and opens no form, the transport rechecks authorization before each read, before retrying an interrupted `task.inspect` and before returning the result. A trust revision change during the request, including revocation, can return `changed` and withhold the result. Check `factory_mobile` status for the originating connection and project, restore access locally if needed and inspect the same delivery again without resubmitting the commit.
- **Before submission**, missing `elicitation.form` support, an absent grant at dispatch or an expired temporary session can return `remote_unavailable`. The following message applies when authorization is unavailable before the action is submitted.

```text
remote_unavailable · Remote form authorization is unavailable for this connection and project. Enable mobile trust locally with an interactive elicitation.form client, or retry without remoteOnly on the desktop.
```

**After submission**, if `remote_unavailable` reports that remote authorization ended after submission, the transport withholds the result. The operation may already have completed. **Do not resubmit it.** Restore access locally for the originating connection and project before inspecting the outcome.

- For `factory_commit_preview` or `factory_commit`, inspect the saved plan or receipt in the activity. If you have the original `deliveryId`, use it with `factory_commit_preview` and omit `notes` to read the existing delivery without another planning call or commit.
- For `factory_cleanup`, request a fresh `factory_cleanup_preview` and check the current inventory against the original selection. Reconcile any unclear results locally before making another decision.

When `remoteOnly` is omitted or `false`, desktop use stays unchanged: active mobile trust routes confirmation to the remote form, and otherwise the local desktop dialog opens.

## Actions that require the desktop

`remoteDecisions.desktopOnly` lists operations that always stay local on the desktop:

| Identifier | Why it requires the desktop |
| --- | --- |
| `enrollment` | Full Auto enrollment (`full-auto.enrollment-*`) rejects `mobileDecision` and `assistantClient` in the service. |
| `os_login` | Operating-system, GitHub, Jira, and provider authentication challenges stay local. |
| `persistent_mobile_trust` | Granting, changing, or revoking persistent mobile trust (`factory.mobile-apply`) runs only through the local assistant picker. |
| `project_registration` | Registering repositories and instruction sources requires local desktop confirmation. |
| `project_sharing` | Sharing a project and its history with an administrative client requires local desktop confirmation. |
| `project_hooks` | Authorizing or disabling project hook packages requires local desktop confirmation. |
| `full_auto_batches` | Full Auto batch commands (`full-auto.batch-*`) reject `mobileDecision` in the service. |

In addition:

- Starting a temporary 8-hour session (`factory_mobile {projectId, operation: "enable"}`) requires local desktop confirmation before leaving the PC.
- Branch and PR publication (`git.publish`, `pr.publish`) remain separate operations outside remote commit and cleanup forms.
- For `factory_commit_preview`, `factory_commit`, and `factory_cleanup`, a remote packet exceeding 96,000 bytes or matching a recognized secret pattern returns `remote_unavailable` with guidance to review the decision on the desktop. The transport withholds the packet, submits no action and opens no desktop dialog automatically. Review the decision locally on the PC. Omitting `remoteOnly` alone still selects the remote form while mobile trust is active.
- A client can advertise `elicitation.form` and still reject the form request with JSON-RPC `Method not found` (`-32601`). For the same three tools, this returns `remote_unavailable` without submitting the action or opening a desktop dialog. Check the client's interactive form support or review the decision on the PC. This failure records neither a personal cancellation nor a form expiry.

## Reopening after expiry, cancellation, disconnect, or stale grants

An explicit cancellation or decline (`Remote form cancelled.`) or expiry during the 15-minute form window (`Form expired.`) prevents submission through that form.

For `factory_commit_preview`, `factory_commit` and `factory_cleanup`, declining **Continue reading without authorizing** on an intermediate page (`next: false`) counts as a personal cancellation. No action is submitted. An existing pending commit plan remains pending. The temporary `cancelled` hint can appear without `reopen`. Inspect the pending decision and request a fresh form if you still want to proceed. Only the final page can authorize the action.

A disconnect can also occur after submission. If the request was interrupted or its outcome is unclear, inspect the saved state before taking further action. Never retry a write automatically.

1. Reconnect through the originating administrative connection and call `factory_mobile {projectId, operation: "status"}`. Check `supported` and `enabled`. If a temporary session expired or was lost, request `operation: "enable"` and confirm locally on the desktop. Manage persistent trust in the local assistant picker. A changed trust revision invalidates the earlier form.
2. Treat `reopen` and `cancelled` as temporary hints. They are held in memory for at most 15 minutes after the event, subject to the grant's lifetime. A new transport, a trust revision change or a session reset can clear them. Persistent trust can remain enabled after reconnection even when both hints are absent.
3. Inspect the host's current activity and delivery records with `factory_activities`, `factory_diagnose` and, for an existing delivery, `factory_commit_preview` with `deliveryId`. For cleanup, obtain a fresh `factory_cleanup_preview` and verify the current inventory, eligibility and exact candidate IDs. Follow these steps even when neither hint is present.
4. Only if the action is still pending and the operator wants to proceed, request a fresh form for the verified target and current digest. Review the full packet and confirm personally again. A matching retained timeout or interruption can produce **Fresh confirmation after expiry** (`Nova confirmação após expiração` in PT-BR) when the tool, label, packet and trust revision still match. An explicit cancellation or decline does not produce that expiry label.

If authorization or project access changed, stop and restore the appropriate access locally. Use the originating connection for protected activities. Obtain a fresh preview and confirmation after any change to the target or digest. Earlier confirmations grant no permission to resubmit.

## Checking an ambiguous commit without retrying

Once `git.commit` submission has been attempted, a transport failure or timeout can leave the outcome unknown. This includes a lost connection before response headers arrive, an interrupted body after successful HTTP headers, or truncated JSON. In these cases `factory_commit` returns `uncertain` without repeating the write. A failed trust refresh before submission or an explicit HTTP rejection retains its own diagnostic.

```text
uncertain · Request outcome unknown. Inspect factory_activities and factory_diagnose. Never retry automatically.
```

Inspect the durable delivery record before taking any further action:

1. Call `factory_commit_preview` with the original `{projectId, id, deliveryId}` and omit `notes`. Use `remoteOnly: true` for remote-only access after checking authorization. Supplying `deliveryId` reads the saved delivery without a new planning call or write confirmation, even if `reopen` and `cancelled` are absent.
2. If the delivery already completed or failed, `factory_commit_preview` returns the read-only receipt `{id, deliveryId, digest, status, commits}` showing `status` (`"completed"` or `"failed"`) and the recorded commit SHAs in `commits`, with no model call and no second commit.
3. For `"completed"`, verify the recorded SHAs and stop. For `"failed"`, check for partially completed groups and inspect the workspace and hooks locally before replanning any remaining work.
4. If `status` is still `"pending"`, inspect `factory_activities` and `factory_diagnose` and verify the current plan and digest before requesting a fresh personal confirmation. If the receipt is unavailable or the outcome remains unclear, reconcile the delivery locally before requesting another commit.

## After a lost connection

Keep the trusted host and Factory running. Inspect the mobile status and diagnose the same activity. Check receipts before repeating a request. For an eligible pending decision or planner answer, open the indicated tool on the same authorized connection and project. Review all pages of the current action. An expired challenge requires a fresh form. Cancellation does not authorize any action. If the scope, plan, budget, trust or checkout changed, stop and review the new decision. Do not run Plan again just to reopen a form.

Recovery is limited to supported decision and answer records. A client name does not establish personal identity. Protect the authenticated client and its device. Use the local dashboard for structural exceptions, runner transitions and limit changes. Creation and resume retain their own confirmations. If the result cannot be reconciled, inspect locally before launching anything. For release testing, disconnect after acceptance on a phone using cellular data while Ubuntu is locked. Confirm the same receipt and one launch after reconnecting, and zero launches for expiry and cancellation.
