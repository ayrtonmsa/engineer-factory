# Planner research through MCP

Use `factory_research` to investigate one open planning question, reuse current source evidence or record a verified `source_fact`. Each operation leaves execution stopped. Product choices and other human decisions remain with the operator.

## Check access and select a question

1. Use the originating administrative connection with the project shared. The activity must belong to that connection and project, be idle, open and unarchived, and have `stage: "plan"` and `status: "awaiting_answers"`. Full Auto activities are excluded. Wait for active research, workspace validation, installation or verification preparation to finish and for any conflicting workspace reservation to clear.
2. Call `factory_diagnose` with `projectId` and `id`. Select an open planning question from `questionIds`. The runtime, workspace baseline and frozen instructions must still match.
3. For mobile confirmation, call `factory_mobile` with the project ID and `operation: "status"`. Check form support and authorization. Manage persistent trust in the local assistant picker or request `operation: "enable"` with local confirmation for a session of up to eight hours. Without mobile authorization, use the local confirmation dialog.

Review each mobile form personally within its 15-minute window across all pages. The local confirmation dialog for `operation: "research"` allows up to five minutes. Check the connection, project, activity, question, baseline, action, evidence, recipient and limits. Trust enables the form. Each action still needs its own decision. Never approve through chat.

The planner checks the activity's reservation history against the event journal even when usage is cached. For every `factory_research` operation (`preview`, `research` and `apply`), the tool first requests a fresh preview (`planner.research-preview` or `planner.resolve-preview`). An inconsistent history or active work returns `action: "blocked"` without a confirmation or write. `missing[].code` is `activity_history_changed` or `activity_busy`, with a fixed `message` and `next` step. For `activity_history_changed`, inspect the event journal locally with `task.inspect` before requesting a fresh preview. For `activity_busy`, wait for active research, validation, installation or verification to finish, then request a fresh preview. Direct write commands (`planner.research` and `planner.resolve`) still reject these conditions, and other errors keep the generic refusal. Do not edit private records or assume that missing reservations restore capacity.

## Preview the next action

The examples use synthetic identifiers. Replace them with the current values.

```json
{"projectId":"demo","id":"activity-1","questionId":"question-1","operation":"preview"}
```

The preview returns `action`, `baseline`, `instructionDigest`, `operatorDigest`, `limits`, `missing` and `digest`. It can check subscription readiness without running a research model or changing the activity. Read `missing` and check for `accepted: false` before acting.

| Preview | Next step |
| --- | --- |
| `apply_source_fact` | Review the question's existing evidence and use `apply`. |
| `reuse` with no missing prerequisites | Review `source`, `evidence` and `suggestedAnswer`. Use `research` to request local reuse. |
| `research` | Review the subscription provider and remaining capacity. Use `research` to request one bounded investigation. |
| `blocked` or `accepted: false` | Follow `missing[].message` and `missing[].next`. A `reuse` action can also carry `accepted: false`. |

The tool first checks the question's latest research, then searches other activities in the same project for identical question text, matching baseline and instructions, current file hashes and no remaining questions. A matching candidate without an eligible assessment prevents automatic fallback to a new provider call.

## Research or reuse evidence

```json
{"projectId":"demo","id":"activity-1","questionId":"question-1","operation":"research","note":"Check the contents of file.txt."}
```

The tool prepares a fresh preview and requests confirmation for the selected action. The host supplies the connection identity, digest and confirmation internally. Do not add these fields to MCP arguments. Existing current evidence directs you to `apply` without another investigation.

**Local reuse.** Check `cacheOnly: true`, `provider: null`, the source activity and question IDs, and the exact evidence. The planner uses only an existing accepted `qna_reuse` assessment with choice `supported`, less than 15 minutes old and never future-dated. The question, answer, evidence, baseline, configuration and key identity must match. Both active and shadow modes require a complete eligible entry.

Reuse requires Codex for the planning stage, enabled Decisions with `qna_reuse`, a configured key, remaining Decisions capacity and no per-provider call cap. The planner never contacts Decisions, fills its cache or reserves a call, even on a miss. Expired, incomplete or mismatched entries can produce `decisions_routing` or `reuse_not_accepted`. Review the candidate locally or use the separate human answer workflow. Keep existing limits and recipient restrictions in force.

Confirmed reuse records `reusedFrom` and leaves the question open. It consumes no additional attempts or tokens.

**New research.** The frozen `answer` route must select a ready Codex, Claude or Gemini subscription. Check `factory_subscription` for the displayed provider if readiness fails. Restore the approved login or wait for allowance to reset. Do not switch recipients or enable paid overages to bypass a block.

The host rechecks the selection after the subscription check, before reserving an attempt and immediately before sending the request to the provider. It verifies access, applicable mobile authorization, the activity and question, workspace baseline, frozen instructions, selected recipient, evidence and budget. A change during model preparation can stop dispatch even after confirmation.

Each new investigation reserves one activity attempt and one call for the selected provider. Match the `attemptId` in `question_research_started` with the `runtime_selected` event for the `answer` stage. Failure, cancellation or a block after reservation retains both counts. Reported research usage counts once in `task.inspect` and `task.report`. A block before reservation consumes neither count.

For example, with `maxCallsPerProvider: 2` and one prior Codex reservation, a new Codex investigation uses the last slot. Another investigation requiring Codex reports `provider_calls_exhausted`. Resuming through that provider also requires available capacity.

Research is unavailable once the question has five research records. Check `remainingAttempts`, provider call limits, the time limit and daily stage capacity. The planner checks daily capacity before dispatch. The underlying question research command does not reserve a daily workflow stage call.

Finite token limits expose `remainingTokens`. `pause_before_call` blocks a new call at the limit. `warning_only` retains warning behavior. `tokens: "unlimited"` omits `remainingTokens` and preserves usage accounting and the other limits. Review any budget change separately. Daily capacity resets at 00:00 UTC.

The activity's `limits.minutes` bounds the investigation, up to 180 minutes. The local HTTP request for `planner.research` allows 181 minutes to receive the result. The MCP server adds that allowance only for `operation: "research"`. Confirmation deadlines remain independent. External clients can impose shorter deadlines.

### Optional public reference

For `preview` or `research`, supply an optional reference with exactly `url` and `version`.

```json
{"projectId":"demo","id":"activity-1","questionId":"question-1","operation":"research","reference":{"url":"https://docs.example.com/api/v2","version":"2.1.0"}}
```

Use a credential-free HTTPS URL of up to 2,000 characters without a query or fragment and a nonempty version of up to 120 characters. The reference carries `trust: "untrusted"`. New research includes it as follow-up text for the approved provider. The Factory never fetches the URL or accepts it as source evidence. Keep notes within 4,000 characters and exclude secrets and private configuration.

## Inspect and apply one fact

An accepted research result contains `summary`, `questions`, `evidence` and `suggestedAnswer`. Each evidence entry identifies a checkout-relative file and its SHA-256 digest. For example, a synthetic `file.txt` containing exactly `abc` without a trailing newline has this evidence entry.

```json
{"path":"file.txt","digest":"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"}
```

Check the answer against the referenced files. A suggestion requires a nonempty summary, evidence and no remaining questions. If `questions` contains unresolved decisions, review them personally through `factory_answer`, whose ordinary workflow can queue execution. `factory_research` cannot apply an `operator_decision`.

```json
{"projectId":"demo","id":"activity-1","questionId":"question-1","operation":"apply"}
```

Omit `note` to use the suggested answer or supply a reviewed factual note. Omit `reference`. The tool prepares a separate resolution preview and requests fresh confirmation of the note and evidence. The confirmation shows the full evidence, `suggestedAnswer` and `noteSource`. Without a note, `noteSource` is `suggested_answer` and the suggested answer appears only once. With your note, `noteSource` is `operator` and the note appears as well. The digest binds the effective note. It calls `question.resolve` with `kind: "source_fact"` and `continue: false`.

Check `applied: true`, `queued: false` and `remainingQuestions`. Each confirmation resolves only the selected question. For example, with two open questions, applying the first fact preserves the second question and returns `status: "awaiting_answers"`, `remainingQuestions: 1` and `queued: false`. Select the second question and obtain a fresh confirmation for its verified fact.

Resolving the last question returns `status: "draft"`, `remainingQuestions: 0` and `queued: false`. Inspect the current state and request `factory_resume` separately when ready. Plan approval, file decisions and final human review remain separate.

## Recover safely

- For `source_fact_required`, preview the question again and inspect the proposed research or reuse action. For `ambiguous_research`, resolve the outstanding human decision separately.
- If the activity, authorization, limits, cache entry or evidence changed, discard the old confirmation. Recheck access and obtain a fresh preview. A changed workspace can require a continuation.
- The planner rejects sensitive content and limits each serialized compact response to 16,000 bytes, including metadata, any public reference and the `next` step in the response. Rejected output is never stored as research evidence. The question's checkpoint keeps only a content-free `researchFailures[]` receipt with `reason: "question_research_rejected"` and `plannerRejected: true`. The receipt retains attempt and usage accounting and counts toward the five-record limit. It blocks subsequent planner previews, research and application for that question, which cannot serve as a reuse candidate. Older records in `research[]` marked `plannerRejected` also block. The planner checks each earlier record before any action. It checks the combined previous evidence only before forwarding history to a new provider call, so applying or reusing a valid latest record does not depend on the combined size. For older records without the marker, it can reconstruct only the stored fields. Inspect the activity locally and use the human answer or plan revision workflow as appropriate. Keep rejected content out of subsequent prompts and shared reports.
- After cancellation, timeout or an uncertain response, check `factory_activities` and `factory_diagnose`. Inspect the question's checkpoint, `research`, `researchFailures`, reservation events and usage in `task.inspect` before deciding what remains. A failed investigation can retain reported usage. A lost response does not establish whether the request completed. Never replay a write automatically. Obtain a fresh preview and personal confirmation for any further action.
