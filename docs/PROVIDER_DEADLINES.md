# Provider deadlines and diagnostics

This document describes how the Claude Code (`claude`) and Gemini (`agy`) adapters bound native CLI calls, how they report failures and how they read the final JSON answer. It complements the [command contract](API_CONTRACT.md) and [operations guide](OPERATIONS.md). No command, route or payload changes are involved.

## Stage deadlines

The approved activity limit `task.limits.minutes` (an integer from 1 to 180) remains the hard ceiling for each stage. The workflow computes `stageDeadline` from that limit when the stage starts. It forwards the deadline through `Model.run` to the adapter only for the `claude` and `gemini` providers and only for these activity stages: `plan`, `execute`, `remediate`, `simplify`, `quality`, `review`, `documentation`, `openapi`, `propose`, `understanding` and custom `skill:*` stages. Other providers and stages receive no `stageDeadline`.

With a stage deadline, long active executions run until the remaining stage time is consumed instead of stopping at a fixed 510-second or 120-second limit. The adapter never extends a call beyond 180 minutes.

| Call | Effective limit |
| --- | --- |
| Claude Code with `stageDeadline` | Remaining stage time, capped at 180 minutes. Text and image requests use the same limit, with or without MCP reads. |
| Gemini with `stageDeadline` | Remaining stage time, capped at 180 minutes. |
| Gemini Quality with `qualityDeadline` | The earlier of `qualityDeadline` and `stageDeadline`. |
| Claude Code without a deadline | 510 seconds with MCP reads, otherwise 120 seconds. |
| Gemini without a deadline | `--print-timeout 8m` and a 510-second local watchdog. |
| Readiness probes (`--version`, `auth status`, `usage --json`) | 30 seconds for `agy` and `claude`. |

Calls outside activity stages, such as readiness, `factory.review` pilot cases, `agent.ask`, test triage and direct adapter calls without a deadline, keep these bounded defaults.

For a Gemini deadline the adapter reserves a shutdown margin of 10% of the remaining time, between 1 and 30 seconds. It passes the rest as `--print-timeout` in whole seconds and sets the local watchdog to the full remaining time. A call that would start with less than 2 seconds remaining is refused with `Insufficient time remaining for Gemini Quality.` (Quality) or `Insufficient time remaining for the stage.` (other stages, including Claude Code). Gemini Quality keeps its existing checks: `Invalid Gemini Quality deadline.`, `Gemini Quality deadline exceeded.` for a result received after the deadline (see [Usage after a deadline rejection](#usage-after-a-deadline-rejection)), and `GEMINI_NO_OUTPUT: Gemini returned no Quality output.` for an empty result.

### Stage time limit versus cancellation

When the stage timer expires, the workflow aborts the running call with a `STAGE_TIMEOUT` reason. The activity becomes `failed` with the error `Stage time limit exceeded.` A manual stop (`task.stop`) or a shutdown still marks the activity `interrupted`. Resume or adjust limits through the normal activity actions. Limits never rise silently.

### Usage after a deadline rejection

A Gemini, Claude text or Claude image call can finish with one complete result that is rejected only because it arrived at or after the absolute deadline (`stageDeadline`, or for Gemini Quality the earlier `qualityDeadline`). The adapter still records the usage reported for that call when all of the following hold:

- the CLI exited with code 0, the local watchdog did not expire and the call was not cancelled;
- the output is a valid stream or envelope with exactly one unambiguous result;
- for Gemini, the result has `status: "SUCCESS"` and a `usage` object;
- for Claude, `is_error` is absent or `false` and `usage` is present.

`Model.run` normalizes the measurement and emits one `usage` event, which counts toward the activity's token totals. Reported usage that cannot be normalized produces no event. Missing, invalid, competing or ambiguous output records no usage. The late answer is never returned. The error is unchanged (`Gemini Quality deadline exceeded.` or `PROVIDER_TIMEOUT`), and precedence remains cancellation, then the local watchdog, then the deadline, then output validation.

## Failure diagnostics

Before dispatch, `Model.run` checks provider readiness. A blocked check reports a reason such as `cli_missing` for a missing executable, `login_required` for a confirmed missing login or `personal_login_or_quota_unverified` when the check cannot verify access. `Model.run` prefixes the reason with the provider name and stops before sending the request.

The table below describes execution failures. The adapters use fixed diagnostic messages. Prompts, CLI arguments, stdout and stderr never appear in error messages or activity events. The Gemini adapter matches patterns against a bounded 8 KiB stderr tail without copying it. For a nonzero Gemini exit classified as a usage limit, missing login or generic CLI failure, the error's `code` retains the numeric exit code. A provider timeout uses `PROVIDER_TIMEOUT`, even when `agy` exits with a numeric code such as `1` and reports `print-timeout` on stderr.

| Category | Message | Notes |
| --- | --- | --- |
| Local timeout | `claude CLI timed out.` or `gemini CLI timed out.` | Error code `PROVIDER_TIMEOUT`. Raised when the local watchdog kills the CLI, or for Gemini when stderr reports an expired `--print-timeout`. For Claude image requests, after checking cancellation and the watchdog, the adapter returns `PROVIDER_TIMEOUT` for a zero exit at or after the absolute deadline, even if the stream is invalid. A nonzero exit retains its process diagnostic when neither cancellation nor the watchdog takes precedence. A single valid result rejected only by the deadline still reports its usage (see [Usage after a deadline rejection](#usage-after-a-deadline-rejection)). |
| Stage time limit | `Stage time limit exceeded.` | Activity status `failed`. See above. |
| Cancellation | The abort reason (an `AbortError` for manual stops) | Activity status `interrupted`. Checked before any other classification. |
| Usage limit | `Claude subscription usage limit reached. Retry after it resets.` or `Gemini usage limit reached. Retry after it resets.` | Claude uses the result envelope's HTTP 429 status. Gemini recognizes quota wording on stderr and excludes disk quota messages. |
| Missing login | `claude: login_required` or `gemini: login_required` | Claude uses HTTP 401 or a login message in the envelope. Gemini recognizes login wording on stderr. Usage limits take precedence. |
| Missing CLI | `claude CLI is not installed.` or `gemini CLI is not installed.` | Error code `ENOENT`. |
| Output limit | `claude CLI output exceeded the limit.` | Non-streaming calls buffer at most 8,000,000 bytes. |
| Invalid or incomplete output | `Incomplete Claude result.` (code `INVALID_OUTPUT`), `Incomplete provider result` (Gemini), an `InvalidReviewJson` message or a schema mismatch (code `INVALID_OUTPUT`) | See [Final JSON answers](#final-json-answers). |
| Generic CLI failure | `claude CLI failed.`, `gemini CLI failed.` or `Claude image request failed.` | Any other unsuccessful exit. |

The usage-limit and login messages are the strings recognized by the activity summary (`provider_login_required` and the usage-limit states in the dashboard). Stderr classification is pattern-based. Unrecognized wording falls back to the generic failure. Confirm account state with `factory.providers` or `factory.subscription-status` before retrying.

## Final JSON answers

The Gemini adapter checks the entire `agy` event stream before selecting an answer. Each nonblank line must be a JSON object with a nonblank string `event` field. The stream must contain exactly one `result` event, and that event must contain a `result` object. Activity events may appear before or after it.

If `agy` exits successfully, a missing, competing or ambiguous result, an invalid result payload or a malformed or truncated event anywhere in the stream produces `Incomplete provider result` with code `INVALID_OUTPUT`. This applies even when another event contains a valid structured or fenced answer. A nonzero exit takes precedence over stream validation and follows the [failure diagnostics](#failure-diagnostics) above. If a malformed intermediate event invalidates the stream, the Factory can still record one normalized usage measurement from a single unambiguous `SUCCESS` result with valid usage. A truncated event counts as a competing result when its valid JSON prefix already contains a complete top-level `event` member whose decoded value is `result`. This applies whether the truncated event comes before or after the complete result, including when the member name or value uses JSON escapes. Ambiguous or competing results yield no usage measurement.

Before selecting an answer, the adapters require unique decoded JSON member names within each object in a Claude text envelope or in a Claude or Gemini result event. This includes nested objects, names that decode identically after JSON escapes and repeated names with identical values. Separate objects may reuse the same name. A repeated top-level `type` (Claude) or `event` (Gemini) with any occurrence set to `result` makes the result ambiguous, even if a later occurrence names an intermediate event. After these integrity checks and the missing-output checks, the adapters select the final answer in the following order.

1. Use `structured_output` if it matches the requested JSON schema. An array cannot satisfy an object schema, and an object missing required fields fails validation.
2. Otherwise, check Claude's string `result` or Gemini's `response`. Parse strings with `parseFinalAnswer` and validate the resulting value against the same schema. Gemini can also supply an object directly for validation.
3. If neither candidate matches, an older `structured_output` stage reply can still qualify under the compatibility schema. This permits specific omissions of inactive fields and optional delivery metadata. The adapter preserves the original reply and the host still enforces stage and proposal checks.

If no candidate qualifies, the adapter checks whether either candidate otherwise satisfies the applicable schema but has fewer `reviewAssessment.coverage` entries than the number of required files. In that case, `IncompleteReviewCoverage` takes precedence over a parsing error in the alternative text. A valid alternative still takes precedence over an incomplete assessment.

For Quality and Code Review activities with `contractVersion` 2 or later, the host identifies the missing paths and records `invalid_review_output`. The rejected assessment cannot complete the stage. The host may request one corrected, complete assessment (`review_response_retry`) if `autoRepair` is enabled and the remaining budget, attempt limit, original stage deadline and execution checks permit it.

In other cases where no candidate qualifies, a parsing failure retains its `InvalidReviewJson` diagnostic. A schema mismatch returns `INVALID_OUTPUT` and asks for all required fields with their declared types. Missing output retains the provider-specific diagnostics, including `GEMINI_NO_OUTPUT` for an empty Gemini Quality response without structured output.

`parseFinalAnswer` accepts exactly one complete JSON value. Only two lossless recoveries are permitted:

- a single leading UTF-8 byte order mark is removed;
- an answer consisting solely of one complete fenced block (```` ```json ```` or ```` ``` ````) with no other text and no nested fence is parsed from the block contents.

The parser never repairs syntax, selects one of several values or truncates residual text. Empty answers, truncated JSON, multiple values or blocks, text around the value (for example `{} trailing`) and syntax errors throw `InvalidReviewJson` with `code: "INVALID_OUTPUT"` and a `reason` of `empty`, `truncated`, `ambiguous` or `syntax`. The message starts with `The final answer must contain exactly one valid JSON value.`, adds a fixed sentence for the reason and asks for only the JSON result matching the requested schema. The error carries the raw answer in a non-enumerable `raw` property and keeps it out of the diagnostic message.

In Quality and Code Review, after applicable hook, deadline, cancellation and workspace baseline checks, the Factory stores the raw answer in a private `invalid-review-answers` artifact before deciding whether to retry. The `invalid_review_output` event records only the artifact ID and diagnostic message. The Factory includes the raw answer in the next prompt only when the existing format repair checks permit a retry.

For a successful Claude text request, the adapter parses all of stdout as one JSON object. A single multiline envelope is valid. Multiple envelopes, truncation, trailing text or repeated decoded member names produce `Incomplete Claude result.` with code `INVALID_OUTPUT`. For an unsuccessful text request, the adapter checks only the last line for a known error and requires an unambiguous envelope for that classification.

For a successful Claude image request, each nonblank line must be a JSON event with a nonempty string `type`. Intermediate events are allowed and exactly one `result` event is required. A malformed event, including one after a valid result, or a missing, competing or ambiguous result produces `Incomplete Claude result.` with code `INVALID_OUTPUT`. Reported usage and model are recorded before the answer is parsed.

## Preserved safeguards

- Gemini runs with `useG1Credits: false`, `--sandbox`, `--mode plan` and `--disable-slash-commands`. MCP access is limited to `factory_read` when granted and denied otherwise.
- Claude Code runs with `--setting-sources ''`, `forceLoginMethod: "claudeai"`, `disableClaudeAiConnectors: true`, `--tools ''`, `--strict-mcp-config` and the personal executor environment.
- Subscription and paid-usage checks in readiness, stage gates, attempt counts and budget limits are unchanged. Counted tokens include the usage of a single valid result rejected only by the deadline, as described in [Usage after a deadline rejection](#usage-after-a-deadline-rejection).
- No adapter retries a failed call automatically or falls back to another provider. Rejected answers produce no partial file proposals.

## Validation

The standalone suite covers these paths with synthetic CLIs and fake timers in `tests/provider-deadlines.test.mjs`, `tests/native-provider.test.mjs` and `tests/workflow.test.mjs`. Run `npm test` from the Factory checkout. Synthetic fixtures do not establish the exact stderr wording of the installed `agy` or `claude` releases. Verify login, quota and timeout messages in an authorized live run before relying on them operationally.
