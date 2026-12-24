# Planner recovery procedures

This guide covers two idle planner recovery procedures for workspace `feature` activities. Neither procedure starts a model call automatically.

## Change the planner route while questions are pending

When an open workspace `feature` activity pauses in stage `plan` with status `awaiting_answers`, no recorded `plan`, and one or more pending questions, you can switch its planner route without losing the pending questions or recorded evidence.

1. Run `factory_diagnose`. When the runtime is current, reservation history is intact, and the activity has no `draftConnection`, scheduled model, custom steps, `repeatedReviewId`, or provider-review block, `eligible` includes `factory_change_model` and `next` remains `factory_answer`. If the runner itself changed while planning questions were pending, `factory_diagnose` still returns `confirm_planning_runner_locally` first.
2. Call `factory_change_model` with `projectId` and `id` (add `previewOnly: true` to inspect without writing):
   - Omit `provider` to propose replacements only for remaining stages whose worker has confirmed `included_usage_exhausted` (optionally limited to one `stage`, and optionally filtered and ordered with `fallbackOrder`).
   - Supply `stage` and `provider` (with optional `model` and `reasoning`, without `fallbackOrder`) to propose an explicit replacement for that stage.
   - Underlying `task.change-model-preview` and `task.change-model` enforce all existing guards: the activity must be open and idle (not `queued` or `running`) with no active research (`currentResearch`) or active recovery operation, matching workspace `baseline`, unchanged frozen instructions, intact reservation history, and subscription routing. Destination providers that would exceed the activity budget are marked blocked (`activity_budget`).
3. Confirm the change personally in the desktop dialog or an authorized mobile form on the same connection grant within the 15-minute preview window. Stale, expired, or declined previews, and requests from a different grant, are rejected without changing the activity.
4. Applying the change returns `started: false` and writes only `project.activityRoutes`, `pendingRouteChange` (the preview `digest` and originating `grant`), and `fallbackOrder` when supplied. `status`, `stage`, `questions`, `questionCheckpoints`, `answers`, `results`, `invalidOutputs`, `attempts`, `limits`, `baseline`, and `snapshotId` remain unchanged. Nothing is started or replayed automatically.
5. While `pendingRouteChange` is set, calling `task.answer` without a fresh subscription `startDigest`, or from a different connection grant, is rejected without modifying the activity (`Confirm the changed recipients in a fresh execution preview on the originating connection.`).
6. Run `factory_diagnose` again, then call `factory_answer` on the originating connection. It builds a fresh execution preview (`task.start-preview` with `recoveryAction: "task.answer"`) showing the selected `plan` provider and model. After fresh confirmation, `task.answer` with that `recoveryDigest` records the answer, binds `subscriptionRecipients` to the selected route, clears `pendingRouteChange`, and queues the activity so the next planner run uses the chosen provider.

## Retry a plan rejected for invalid documentation impact

A failed, unapproved workspace `feature` plan whose recorded output was rejected only for an invalid documentation impact classification can prepare one safe retry draft while preserving its recorded history.

### Eligibility

`task.plan-retry-preview` (without `preserveQuestions`) accepts a paused, open workspace `feature` activity (`contractVersion: 2`) in stage `plan` with status `failed` when all of the following hold:

- There is no `plan`, no `pendingOutput`, no proposals, no pending `questions`, no open `questionCheckpoints`, no `currentResearch`, no split linkage (`splitId` or `splitParentId`), and no active delegation flags (`autoConduct`, `delegateProposals`, `delegateLintFixes`).
- `task.error` is `Invalid documentation impact: openApi` or `Invalid documentation impact: other`.
- Every recorded row in `results` matches the current workspace `baseline`, and the last row is in stage `plan`.
- Every non-`intake` row in `results` is a `plan` row with empty `proposals`, `questions`, and `uncertainties`.
- Revalidating each non-`intake` `plan` row with `documentationImpact` fails with an `Invalid documentation impact: ...` error, and the final row reproduces `task.error` exactly.
- Standard planning retry checks pass: unchanged workspace `baseline` and frozen instructions, consistent `activityReplay` with no applied proposals and last attempt matching the current `plan` subscription provider (`codex`, `claude`, or `gemini`), and no stored proposals for the activity.

### Preparation, limits, and preserved history

1. `factory_diagnose` returns `next: "confirm_plan_retry_locally"` with `factory_resume` in `eligible` (and `minimumTokens` when a finite token limit must be raised).
2. Prepare the retry via `factory_resume` (with a nonempty `note` and optional `tokens`) or locally via `task.plan-retry-preview` followed by `task.plan-retry-prepare` with the exact preview `digest`, `note`, `acceptRuntime: true`, and `confirm: true`.
3. Existing retry limits remain unchanged: `maxAttempts` becomes `attempts + 1`, `maxCallsPerProvider` becomes `calls + 1` (both below 50), `tokenPolicy` is `pause_before_call`, and `autoRepair` is `false`. Omit `tokens` when `limits.tokens` is `"unlimited"`; for a finite limit, `tokens` must be an integer at least equal to the current limit and strictly greater than counted token usage.
4. Preparation moves the activity to `draft`, clears `error`, preserves `results` and `invalidOutputs` as history, returns `started: false`, and makes no model call. Start the draft separately after reviewing it (or change its model from `draft` before starting if needed).

### Cases that remain blocked

Failed feature plans outside this narrow rejected-documentation case remain ineligible: `factory_diagnose` reports blocker `planning_recovery_required` (`next: "review_locally"`, without `factory_resume`), and `task.plan-retry-preview` rejects them (`Select a failed feature plan without unresolved decisions or writes.`).

Examples that cannot retry include:

- A `task.error` that does not match the error reproduced by revalidating the final recorded `plan` row, or an error outside `Invalid documentation impact: openApi|other`.
- A recorded `plan` row whose documentation impact revalidates as valid.
- Pending questions, open question checkpoints, or non-empty `proposals`, `questions`, or `uncertainties` in any recorded `plan` row.
- Recorded proposals, writes, workspace or instruction drift, or an inconsistent replay history.
