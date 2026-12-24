# Operations

## Local ownership

Each developer runs a local instance with independent credentials and state. The private data directory defaults to `.data/`; set `ENGINEER_FACTORY_DATA` to use another directory outside the source checkout. Never reuse another application's data store or publish credentials, snapshots or activity records.

Implementation writes require an owned clone or linked worktree. Project instruction changes require a separate proposal approval. Keep the principal checkout, selected instruction source and activity worktree distinct in configuration.

A single-server lock protects each data directory. Workspace locks coordinate this application's instances for the same local user, but cannot stop manual editors or other tools. External edits invalidate reviewed baselines and approvals.

## Private connection profiles

The operator maintains `connection-profiles.json` directly under the initialized Factory data directory. Keep the registry, working directories and native account state outside version control. Use the same data root and operating-system account as the running instance. The browser can list and select profiles but cannot edit executable definitions. These instructions assume a POSIX environment.

### Register a local client

1. Choose a trusted, non-interactive executable outside registered projects and workspaces. Review its behavior, configuration sources and every fixed argument. A read-like name cannot guarantee that a program is harmless. Do not use a shell, an interpreter with inline code or a project-controlled launcher to implement a profile.
2. In a terminal, change to the existing private data directory. Confirm its ownership and permissions before editing. Preserve existing entries and merge only the profiles and bindings you need. The following example prepares two separate working directories for fictional clients.

```sh
umask 077
mkdir -p connection-work/demo-cli connection-work/demo-mcp
chmod 700 connection-work connection-work/demo-cli connection-work/demo-mcp
${EDITOR:-vi} connection-profiles.json
chmod 600 connection-profiles.json
```

3. Adapt this synthetic registry to the actual clients. Replace the example executable paths before refreshing. Omit unused profiles and bindings. Keep `profiles` as an empty array for a registry containing only remote bindings.

```json
{
  "version": 1,
  "profiles": [
    {
      "id": "demo-cli",
      "kind": "cli",
      "account": "demo-user",
      "executable": "/opt/example/bin/account-client",
      "args": [],
      "cwd": "demo-cli",
      "env": [],
      "status": ["auth", "status", "--json"],
      "reads": [
        {"name": "listIssues", "args": ["issues", "list", "--json"]}
      ]
    },
    {
      "id": "demo-mcp",
      "kind": "stdio",
      "account": "demo-user",
      "executable": "/opt/example/bin/mcp-server",
      "args": ["--stdio"],
      "cwd": "demo-mcp",
      "env": ["EF_CONNECTION_DEMO_CONFIG"]
    }
  ],
  "bindings": [
    {
      "endpoint": "https://mcp.example.com/mcp",
      "tokenEnv": "EF_CONNECTION_EXAMPLE"
    }
  ]
}
```

4. Make every listed environment variable available to the Factory process through your private launch environment. Restart the instance through its normal lifecycle if the process environment has changed. Registry-only edits can be picked up with **Connections → Add connection → Local MCP · stdio** or **CLI account → Refresh profiles**. Refresh does not launch a client.

### Registry requirements

- Use UTF-8 JSON, version `1`, at most 128 KiB, up to 32 profiles and up to 32 optional bindings. Unknown fields, duplicate profile IDs and duplicate normalized endpoint bindings are rejected. A missing registry represents an empty catalog.
- The data root, `connection-work`, each selected working directory and the registry must belong to the current user with no group or other permissions. Use mode `0700` for directories and `0600` for the regular, single-link registry file. Use real paths without symbolic links. `cwd` is a directory identifier under `connection-work`, never a browser-supplied path.
- Use unique profile IDs and directory identifiers matching `^[a-z][a-z0-9_-]{0,47}$`. Account labels match `^[A-Za-z0-9][A-Za-z0-9_.@+-]{0,95}$`. IDs and account labels appear in the UI. Keep them free of secrets.
- Each executable must be an absolute, canonical, single-link regular file with execute permission, owned by the operator or root and without group or other write permission. Its parent directories must also have trusted ownership and permissions. The validator allows root-owned sticky shared directories. Keep the working directory private and separate from project content.
- `args` is the fixed argument prefix. CLI profiles append either the nonempty `status` array or the selected read's nonempty `args` array. Each array allows up to 32 strings of up to 512 characters without NUL or line breaks. CLI profiles require 1–24 uniquely named reads. Use supported read names such as `listIssues` or `get_issue`. Never put credentials in arguments.
- `env` allows up to eight distinct names matching `^EF_CONNECTION_[A-Z][A-Z0-9_]{0,63}$`. Every listed value must be present and nonempty. The child receives only these variables. Do not rely on inherited `HOME`, `PATH` or a shell. Choose a client that can find its private configuration in this environment. The Factory runs the executable directly with its fixed arguments and working directory. This is a trust boundary for the operator, not an operating-system sandbox.

### Native CLI authentication

Sign in with the client's own interactive command in a separate operator terminal, using the same private account configuration that the fixed commands will see. For the fictional client above the login command would be `/opt/example/bin/account-client auth login`. Never put the login command in `status` or `reads`.

The fixed status command must exit successfully and print JSON such as `{"authenticated":true,"account":"demo-user"}` to stdout. A version check, a zero exit code alone or a different account cannot establish access. A client that cannot report this identity in the required format is incompatible with the generic CLI check. CLI stdin and stderr are ignored. Both status and read stdout are limited to 64 KiB per invocation. The check runs again before every read.

Stdio servers must speak MCP over stdin and stdout without interactive prompts. Stdio output is limited to 512 KiB and 128 messages per transport. Server-initiated requests are rejected. The Factory attempts to stop the subprocess group when the operation ends or is cancelled. Only trust clients whose startup and discovery behavior you understand.

### Remote environment references and OAuth

For an environment-backed remote connection, bind the exact normalized endpoint, including its path, to an approved variable name in `bindings`. The example uses `EF_CONNECTION_EXAMPLE`. Supply its value privately to the Factory process and enter only the name in the browser. Generic remote access rechecks the binding before using the bearer credential. New manual Jira or Linear registrations with a token reference also require a matching binding. Avoid sharing a variable across unrelated destinations.

For generic OAuth, omit the environment reference and use the authorization link from an explicit connection check. The public HTTPS endpoint must resolve to public IPv4 addresses on the default HTTPS port. Generic transport and OAuth requests must stay on that origin. Redirects, compressed responses, IPv6-only destinations and separate OAuth origins are unsupported. Complete the callback and verify access again. See the [manual connection contract](CONNECTION_CONTRACT.md#manual-mcp-and-cli-connections) for request and output limits.

### Recover a legacy remote MCP environment reference

Use this procedure for an existing generic remote MCP connection whose saved variable name predates the `EF_CONNECTION_*` requirement, such as `MCP_TOKEN`. Recover the existing registration to keep its ID, endpoint and task mapping. A new registration starts without a task mapping.

1. Open **Recover environment reference** on the existing connection and confirm the displayed endpoint, including its path. This action is available only for an incompatible saved environment reference.
2. In the private `connection-profiles.json`, add or update the `bindings` entry for that exact normalized endpoint. Use a variable name matching `^EF_CONNECTION_[A-Z][A-Z0-9_]{0,63}$`, such as `EF_CONNECTION_EXAMPLE`. Supply its value privately to the Factory process. Keep the value out of the registry, browser and command input.
3. Enter only the authorized variable name and choose **Replace reference**. The browser sends `connector.rebind` with the existing ID, the displayed revision and the new variable name. For an older record without a revision, it sends an explicit `null`. If the connection changed, refresh and review the current registration before retrying. If an operation is active, wait for it to finish.
4. Choose **Verify / authorize** and review the newly discovered tools. Save the intended reads again, including the mapped task tool if it remains eligible and you need task imports. Replacing the reference clears stored OAuth credentials, pending authorization, the previous catalog and read permissions. The preserved task mapping can be used only after the required tool is verified and selected again.

### Recovery and revocation

- If the registry is invalid, check JSON structure, ownership, permissions, executable paths, private directories and every profile and binding. One invalid entry rejects the entire registry. A failed profile refresh revokes existing local selections. Correct the registry, refresh and select the profiles again.
- A changed profile, replaced executable or recreated working directory can invalidate its revision. Refresh after edits, verify the intended account and select the reads again. If CLI authentication fails, use the native terminal client to inspect or renew the intended session privately.
- If a catalog changes or a read fails, reopen the connection and verify it again. Review the current tools before saving a new selection. Do not broaden permissions to work around an incompatible schema or oversized response.
- Use **Disconnect** before retiring a profile or remote binding. Disconnect clears Factory access and pending OAuth state for that connection. Remove any obsolete registry entry separately. Native logout and provider-side revocation remain operator actions. Keep credentials, authorization links and raw diagnostics out of support reports and Git.

## Instructions and project preparation

Branch-based sources read committed instructions from the selected local ref. New activities capture its current contents; existing activities retain their snapshots. Folder-based sources also include selected uncommitted files. Neither mode silently falls back to another checkout.

Update branches through the normal Git workflow. When a configured worktree skill or wrapper changes, review the project setup again before creating an environment. Worktree creation does not certify dependency, environment, graph or hook readiness; follow the project's preparation policy and check the state shown by the application.

## Desktop notifications

In Atividades, enable desktop notifications to receive a local alert when a task finishes or needs operator input. The server uses Linux `notify-send` through the graphical session. The browser can be closed. Desktops that support notification body links can open the specific activity. Enabling the setting sends a test notification; subsequent delivery failures appear in the task event history.

## Workflow capacity and automatic holds

Before approving a plan or correction, compare `task.inspect.budget.projection` with the current limits and recorded usage. Check the minimum and conditional stage sequences, provider reservations, cumulative attempts and remediation rounds separately. A mixed correction can require several calls in one round. A repeated stage may be mandatory in one position and conditional in another.

Treat missing token samples as unknown. Inspect `tokens.unknownStages` and `tokens.uncertain`. For a finite token limit, compare `tokens.observedHigh` with the remaining allowance. For `limits.tokens: "unlimited"`, read the token projection as a usage estimate. Even a complete sample range can underestimate retries or a later correction.

Check the actual `stopReason` before recovery. An unlimited activity can still stop for attempts, provider calls, remediation rounds, time, the daily stage limit or subscription availability. Omit `tokens` when requesting a failed plan retry for an already unlimited activity. If a limit needs adjustment, review the current budget digest and authorize the specific change with a note through `task.budget`. Resume separately when required. A projection never raises a quota.

When automatic conduct pauses, inspect the current stage, pending decision, `automaticHold` and activity events before resuming.

1. Confirm that the checkout, baseline, approved plan digest, delegation and remaining rounds are current. Check for pending questions, rejected or deferred proposals, reserved artifacts and missing repair paths.
2. For mixed findings, verify complete causal clusters and the owner of each repair path. Implementation, OpenAPI and other documentation can run in separate groups in one round. Automatic conduct requires eligible required findings wholly inside the approved scope.
3. If scope needs a decision, inspect `findings.scope-preview` and review the selected IDs, routes and added paths. Confirm only that exact selection with `findings.scope-approve`, its displayed digest and a decision note. Refresh a stale preview before deciding.
4. Inspect the activity again. Only a `finding_scope` hold with the matching preview digest and recorded message clears through this approval. Investigate unrelated holds and older holds without matching evidence separately. Preserve rejected decisions and resolve outstanding authorization or recovery requirements through their normal commands. Delivery still stops for human review.

### Recover a documentation scope hold

Inspect the retained `documentation-check` result, current baseline, plan approval and pending decisions. Use `task.scope-preview` to compare the current plan with the proposed additions and scheduled checks. In administrative MCP, use `factory_decision` with `scope-preview`, then request `scope-amend` with the displayed digest. Review the full change in the desktop dialog or trusted mobile form and record a reason. If the response is lost, check the activity and its `documentation_scope_amended` event before requesting another decision.

An eligible automatic feature can use a guide selection approved with its initial plan for one extension. Check the selected file identities, original authorization and actor in `task.inspect`. If a guide changed, a path falls outside the selection or the authorization was revoked, review the whole extension manually. To revoke the guide authorization, turn off automatic conduct or proposal delegation through `task.delegation` using the current plan digest. Turning automation back on leaves the earlier authorization revoked.

When an execution preview lists `documentation` as a conditional recipient, review its provider before authorizing execution. If the route, access or availability changes, inspect the hold and restore readiness or obtain a fresh execution confirmation through the applicable recovery flow. A scope amendment grants no additional provider access. Continue through the file proposal checks and stop at human review.

### Compare equivalent synthetic runs

Use the standalone fixtures with the same stage selection, provider policy, limits and validation settings. Record the forecast before the decision and compare it with `remediation_route`, the scheduled stages, distinct call reservations, attempts, rounds, counted tokens and elapsed time. Keep missing measurements explicit.

- In `tests/parity.test.mjs`, compare all six applied internal correction cases. Run the single-file and adjacent-test variants with current and stale documentation evidence. Repeat the adjacent-test variant with current evidence and each frozen review policy separately, once with `lintRepairRules` and once with `verifier`. The pair must contain one existing internal JS/TS file and its existing sibling with the same stem and extension plus `.test` or `.spec` before the extension. Both files must change only eligible indentation and fit the combined 16,000-character before-and-after limit. Check coverage for each file and confirm that revising the proposal invalidates its old digest.
- In the two cases with current evidence and no custom review policy, expect conditional `simplify` and `documentation-check` rows before approval. After verification, `verified_internal_indentation` should schedule `quality -> review -> understanding`. In the four cases with stale evidence or either frozen review policy, expect all five forecast rows to be mandatory and `full_reconciliation` to schedule `simplify -> documentation-check -> quality -> review -> understanding`. Compare both applied contents and the unchanged workspace scope. The expected saving is two scheduled stages per eligible correction. Measure actual reservations and retries separately. Keep enabled lint and tests, independent reviews and the human handoff.
- In `tests/activity-progress.test.mjs`, check the negative cases for behavioral edits, unrelated tests, missing coverage, security or consent paths, mixed ownership and custom checks. A forecast grants no approval. Verify the applied route before counting a saving.
- In `tests/operator-actions.test.mjs`, compare stable Codex `1.0.0` with consent at `1.0.0`, original Quality preparation at `1.1.0` and restoration to `1.0.0` before explicit resume. Only the stable case should offer reuse after the eligible terminal capacity failure. Missing, empty, blocked or failed original version probes must leave ordinary authorized execution available and require ordinary confirmation for another start. Check that cancelling that confirmation adds no reservation or dispatch. Compare the sent attempt ID with the consent events and repeat the queued version, cancellation, revocation and budget checks. The probe establishes the version observed during preparation and cannot guarantee an unchanged installation through dispatch.
- In the mixed correction cases, verify group ownership and one round. Repeat with missing delegation, omitted paths, reserved artifacts, stale approval, external scope, questions and rejected decisions. Confirm that protected cases cannot acquire automatic authority.
- In `tests/product-improvements.test.mjs`, compare repeated and reduced synthetic histories. Check one activity listing and one history read per activity. The repeated-stage fixture expects two distinct reservations, 3,660 elapsed seconds and 1,000,050 counted tokens for its measured activity. Check the privacy sentinel and the independent delivery metrics.

Use equivalent coverage and accounting bases when comparing runs. Total event spans include decision waits. Overlapping signal groups cannot be added to obtain a unique total. The standalone suite requires separate execution evidence before reporting measured savings.

## Restart and locks

Stop the server gracefully when possible. Shutdown aborts its own model and authentication processes. After restart, queued/running activities are marked interrupted and require explicit resumption. No model request or file write is automatically replayed.

Never delete locks merely because a browser disconnected. Automatic recovery reclaims only a lock whose recorded process is confirmed absent. A live or reused PID blocks recovery. Inspect ownership before resolving an interrupted recovery lock manually.

Runtime updates preserve activity snapshots and previous decisions. Use the displayed recovery/adoption action when available; otherwise create a continuation. Old approvals cannot authorize new content or a different executor silently.

## Manual client updates

With the local server running, use **Connections → Client versions → Check versions** or run `node factory/cli.mjs factory.runtimes` from the Factory checkout. The command returns the same [local version report](CONNECTION_CONTRACT.md#local-client-versions) without requiring a provider login. Use `factory.providers` separately for personal-account readiness. The version check never queries a package registry or runs an update.

### Diagnose an installation

- `installed` means a version was identified. Check `codexSdk` and `codexCli` separately. Device login, session checks, Codex integration discovery and native hook inspection resolve the CLI from the optional SDK, even when its dependencies are nested. Installing a global `codex` does not repair that dependency.
- `missing` means the lookup found no component. If Codex was intentionally omitted, other workers remain available. For `agy` and `claude`, check the `PATH` inherited by the server.
- `unavailable` can occur even when a client works in an interactive shell. Check the first matching executable, its resolved location, ownership, permissions and Bubblewrap support. For a recognized native symlink, the Factory verifies the directories containing the original `PATH` entry independently of the physical target and its parent directories. The link must point directly to the physical target using a recognized absolute or relative path. The Factory rejects intermediate symlinks even when both endpoints have safe permissions. If the link is indirect or either permission check is unsafe or inconclusive, the Factory skips the version probe and offers the official guide without an update command. For `agy` and `claude`, a relative `PATH` entry or an absolute entry containing a `..` segment stops the search before path normalization. The Factory reports `unavailable` without probing the client, even if a later entry contains a valid installation. An unrecognized wrapper or link target, an unsafe permission chain, a failed or timed-out probe, or unexpected version output can also prevent verification. The check does not skip a shadowing executable to run a later match.

For user installations, group-writable entries can qualify under an owner-only ancestor or a verified private primary group. A group-writable file with multiple hard links cannot rely on the private ancestor alone. Shared or uncertain group membership does not establish private ownership. World-writable entries and unexpected owners fail verification. Review the installation with its original manager and keep the sandbox and permission checks enabled.

When a group-writable file or directory relies on a private primary group for verification, the Factory requires `/usr/bin/getfacl` to confirm a complete basic access ACL with only owner, owning group and other entries. If the tool is missing, the check is inconclusive or the access ACL is extended, the Factory skips the version probe. Even an additional read-only ACL entry prevents verification.

In these cases, a CLI that the Factory has already located reports `unavailable`. If the installed Codex SDK matches its pin, `codexSdk.installRequired` remains `false`. Check the availability of `/usr/bin/getfacl` and review the access permissions before checking versions again.

### Restore or change the Codex SDK

Compare `codexSdk.pin`, `version` and `loadedVersion`. The current optional pin is `0.177.1`. A null `loadedVersion` means this server has not successfully imported the SDK yet. The report compares local versions and makes no claim about the latest published release.

To restore the approved pin when `installRequired` is true and you want Codex, run `pnpm install --frozen-lockfile` in the Factory checkout. For an npm installation, use `npm ci` with optional dependencies enabled. Check the SDK and its CLI again.

To change the pin deliberately, replace `X.Y.Z` with the approved exact version and run both commands in order from the Factory checkout using the repository's declared pnpm version and npm.

```sh
pnpm add --save-optional --save-exact @openai/codex-sdk@X.Y.Z
npm install --package-lock-only --ignore-scripts --include=optional
```

Review `package.json`, `pnpm-lock.yaml` and `package-lock.json` together. Confirm that the SDK remains optional and that the exact SDK, CLI and platform packages agree across both lockfiles. Investigate unrelated dependency changes before accepting the update.

### Update Antigravity or Claude Code

For a confirmed native installation with an identified version, copy and run only the command offered for that client, `agy update` or `claude update`. For a managed installation, use the original package manager. If the source or version cannot be confirmed, consult the [Antigravity guide](https://antigravity.google/) or [Claude Code setup guide](https://code.claude.com/docs/en/setup). The Factory displays these instructions for the operator and never performs a global update.

### Recheck and restart

Choose **Check again** or repeat `node factory/cli.mjs factory.runtimes`. A pin change since startup sets `restartRequired` to true even when the installed SDK matches the new pin and `loadedVersion` is null. The runner identity includes optional dependencies and is captured at startup. A loaded SDK that differs from the installed or pinned version also requires a restart. If `restartRequired` is true, finish installing the intended dependencies, wait until the Factory is idle and follow [Restart and locks](#restart-and-locks) before starting new activities. Check versions again after restarting the server. Updating a client leaves provider routing and model selection unchanged. OpenAI-compatible uses the endpoint supplied by the operator, which this diagnostic does not contact.

## Interrupted file application

File proposals record their before/after contents and progress before applying writes. A failed or interrupted application remains `recovery_required`.

Use the recovery preview to inspect the current files, then explicitly approve completion or rollback. Unknown or manually changed content blocks recovery. Multi-file application is not a filesystem transaction. Do not overwrite files or edit private state to bypass a hold.

Partial worktree preparation preserves its directory and branch. Inspect them, finish project-authorized preparation and use the worktree recovery action. Do not delete or repurpose the destination automatically.

## Review and delivery

Answer pending questions and resolve findings through the activity controls. Plan changes, documentation decisions, imported artifacts and file proposals keep their respective approval boundaries.

Use the reviewed activity to prepare commits. Hook execution requires approval; a failing hook cannot be bypassed. Unexpected hook changes require reconciliation and review. Branch publication and draft PR publication are separate decisions tied to the exact committed SHA.

Dependency release requires fresh reviewed prerequisite content. Split coordination preserves the original source and checks the aggregate; conflicting changes or changed predecessors require reconciliation. Content equality does not establish runtime correctness.

Tokens produce warnings at configured accounting milestones; they do not block execution. Stage-count and per-stage time limits still apply. Adjust limits through the displayed activity action without resetting recorded usage.

In the activity's usage table, check **Stage provider** and **Codex speed** for the attempt in question. With `task.inspect {id}`, find its row in `usage.stages` and match its `attemptId` to the `runtime_selected` event when available. For example, `{"provider":"codex","requestedServiceTier":"fast","serviceTier":"fast","serviceTierApplied":true}` records a request for Fast. If the provider was Claude with the same preference, the row has `requestedServiceTier: "fast"`, `serviceTier: null` and `serviceTierApplied: false`. Older records can lack tier evidence. The rows attribute token usage to the original request. Account availability, observed speed and billing must be confirmed with the provider.

If `question.research` fails or is cancelled, open `task.inspect {id}` and find the question by its ID in `checkpoints`. Check `researchFailures` for the receipt's `requestedRuntime` and `usage`. The question remains open. Use `usage.total` and `usage.cached` in `task.inspect` or `task.report {id}` to check the activity totals, including the failed call.

If `git.suggest` or `pr.draft` returns an error during preparation, open `task.inspect {id}` and look for `delivery_preparation_failed` in `events`. For an exception during commit preparation started in final review, look for `early_commit_plan_failed`.

If early `git.suggest` returns `earlyCommitStatus: "waiting"`, check `earlyCommitStatus` in `task.inspect` after review. The command can also return `earlyCommitStatus: "discarded"` if finalization rejects the draft before the response. In either case, look for `early_commit_plan_discarded` in `events` to confirm a discard during finalization.

When the provider reports valid usage, locate the receipt in `task.deliveryUsage` by stage (`commit-plan` or `draft-pr`) and timestamp. Check its `callId`, `requestedRuntime` and `usage`. The recorded usage stays in the activity totals after a preparation exception or a draft discard.

If an activity restarts after a focused continuation review requests `full_review`, find `continuation_review_expanded` in `events` and use the preceding `runtime_selected` event's `data.attemptId` to locate the focused call in `usage.stages`. Its row retains the original runtime and any reported tokens. The later `interrupted_on_restart` event applies to the activity, with any active provider attempt tracked separately.

If `review.ask-finding` returns an error after invoking the provider, open `task.inspect {id}` and find the `finding_question_rejected` event in `events`. Match its `data.attemptId` to the receipt in `task.findingQuestionFailures` and the row in `usage.stages`. The receipt's `requestedRuntime` shows the provider and speed selected for that attempt. The matching usage row shows any recorded tokens.

If a focused-test triage response is rejected, read its own report with `task.test-report {taskId, baseline, mode, attemptReportId}`. Use the `baseline`, `mode` and `attemptReportId` from `task.tests.run` or, for automatic triage, from `task.inspect.task.testEvidence`. Look for `triageMeta.status: "triage_failed"`. Check `triageMeta.requestedRuntime` for the selected provider and tier, and `triageMeta.usage` for any token counts received before the error.

### Retry merge validation after review

Use the activity detail or `task.inspect {id}` to check the reviewed baseline, open merge checks and their sources. If a tool or sandbox prevented a check from starting, read the recorded reason and use [workspace readiness diagnostics](#diagnose-workspace-validation-and-recover-an-installation) to restore the prerequisite. Use the configured host setup for integration services and confirm they are available when approving an integration run. A readiness check can confirm the tool is available. The pass still requires a validation result.

Request `task.merge-validation-preview {id,checkIds?}` after resolving prerequisites. Omitting `checkIds` retains eligible ESLint, isolated and integration checks. For an explicit retry, select distinct local IDs in `pending` or `did_not_start`. Typecheck and OpenAPI require explicit selection, configured recipes and a recorded review on the current baseline. A whole-project check needs no changed files. A filtered check needs matching reviewed paths. Passed, inapplicable, unknown and confirmed code-failure states are outside the retry selection.

Compare the workspace ID, baseline, working directory `.`, executable, argument array, environment, scope, paths, prerequisites, timeout and exclusions with the intended run. If a selected check was excluded, repair the prerequisite or adjust the selection and preview again. Approve with `task.merge-validation-run` using the identical selection and order, displayed digest and a nonempty note. Preserve omission of `checkIds` when using the legacy selection. Integration runs on the host with a filtered environment and requires `confirmDependenciesReady: true` after the operator verifies the services. Typecheck and OpenAPI stay in the read-only sandbox even when preparation fails. No model stage runs during merge validation.

Read `results[].evidence` and the refreshed `mergeValidation.checks` even when the request status is `completed`. A selected typecheck or OpenAPI executor can record a failed startup attempt when its binary or sandbox is unavailable.

| Recipe failure kind | Handoff state | Recovery |
|---|---|---|
| `not_started` | `did_not_start` | Check the executable, permissions, dependency inputs and Bubblewrap. Refresh readiness before retrying. |
| `environment` | `pending` | Check cancellation, timeout, output limits and service availability. Restore the environment and obtain a fresh approval. |
| `code` | `failed_code` | Inspect the reported failure and follow the correction and review workflow for changed content. |
| `unknown` | `unknown` | Inspect the attempt report and establish the cause. A nonzero exit alone does not establish a code failure. Record verified external evidence when available. |

If the workspace is busy, wait for the active operation before requesting a new preview. If the selection, recipe, tool or evidence changed, read and approve the new preview. If the reviewed content changed before or during a run, create a continuation for the changed content. A result is accepted only after rechecking the baseline and validation inputs. Each accepted result is stored as it completes, so a later interruption preserves earlier accepted results. Use `task.stop {id}` to request cancellation from another terminal. After an interruption, inspect the activity and generate a fresh preview to see what remains eligible. Use `task.lint-report {taskId,baseline,attemptReportId}` for ESLint or `task.test-report {taskId,baseline,mode,attemptReportId}` for a recipe. Copy the reviewed baseline and attempt ID from the handoff and set `mode` to the executed recipe ID. Reports contain bounded, redacted output when available. Keep the private reports and avoid copying sensitive diagnostics into evidence notes.

For a check run on the host or in CI, record the outcome with `task.evidence` on the reviewed baseline. Use a credential-free run ID or HTTPS run URL without parameters or fragments. For a review condition, find its text and gate in `reviewStatus.conditions` and match its ID in `mergeValidation.checks`. For example, after static review is complete, a pending Contracts gate can ask for confirmation in an external environment. If another gate asks for the same confirmation, use `sources[].gate` to identify the Contracts condition. Copy that check's ID into `validationItemId` and set `coversItem: true` when the result covers the entire item. Check the merge validation view after recording the result. The activity retains the original review alongside the updated item state and the operator evidence history. Record evidence for a review condition while the activity is open and the workspace still matches the reviewed baseline.

Check applicability before linking a result. `task.evidence` rejects links to `not_applicable` checks. When `lintBeforeReview` is `false`, existing ESLint links remain in the evidence history and the check stays out of selective retry. An existing condition link still applies if its ID identifies a single condition. If an older ID could refer to multiple gates, use the history to inspect the previous result and record full coverage against the current ID for the intended gate. The ambiguous link leaves each gate's state unchanged.

If the external check could not start, record `status: "failed"` and `failureKind: "not_started"`. If the environment interrupted it after it started, use `status: "failed"` and `failureKind: "environment"`. Add the cause in `note`, such as an unavailable CI runner image. The reason appears on the merge validation check, with state `did_not_start` for a start failure or `pending` for an environment interruption. An empty note displays a default reason.

To link an external run to a configured recipe, select `isolated`, `integration`, `typecheck` or `openapi` in `mergeValidation.checks` and confirm the run covered the entire recipe on the reviewed baseline. Pass the check's `id` as `validationItemId`, its current `recipeDigest` and `coversItem: true` to `task.evidence`. Use category `unit` for `isolated` and the matching category for `integration`, `typecheck` or `openapi`. Without a configured executor, omit the item link and recipe digest for an independent category record, or link an explicitly selected review condition with full coverage. Local results never close conditions through similar wording. If the recipe changes, its earlier result stays in the evidence history. Record a result that covers the replacement recipe using its current digest.

If you route a CI failure for correction with `validation.failure`, inspect `task.inspect {id}` or `task.report {id}` for the external check alongside the existing review verdict and conditions. The evidence records `failed`, and the check shows `unknown` because the failure cause is unclassified. Use the activity's finding decision controls or `findings.select` to address the required findings. Selective retry rejects both preview and run requests while the activity is in `awaiting_findings_decision`. Check the activity state before requesting a fresh preview.

After commits close an activity, `task.inspect` and `task.report` still show the review verdict, conditions and recorded evidence under the baseline in the linked delivery receipt. The activity baseline refers to the post-commit checkout. Use `mergeValidation.baseline` explicitly when reading a lint or test report for the reviewed content. Selective retry and external evidence entry are unavailable while the activity is closed.

For historical test checks, use the recipe identities recorded in the delivery receipt. If a recipe was replaced before delivery, find the earlier local pass with `task.test-report` using the reviewed baseline, mode and `attemptReportId`, or find the earlier operator pass in `validationEvidence`. The historical check uses evidence for the recipe in effect at delivery. Later recipe edits leave that selection intact. For older receipts, missing recipe identity can leave an isolated or integration check `unknown`. Typecheck and OpenAPI checks without a recorded recipe digest are omitted. Earlier reports remain available for inspection. Use the captured `scope` and `hasMatchingFiles` when present to interpret applicability at delivery.

Reopening an activity closed by commits keeps the historical review, conditions and validation evidence available through `task.inspect` and `task.report` when the completed delivery receipt is available. If the post-commit checkout is on a different baseline from the review, create a continuation before requesting a selective retry or linking evidence to a validation item on the post-commit baseline.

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

New projects default to automatic reasoning effort. In project settings, model and effort can be overridden independently per stage. For an existing project, select **Automático por etapa e risco** to opt in. Automatic selection adjusts effort without assigning a vendor model ID.

With automatic stage and risk selection, ordinary work and backlog triage request `medium`. Test failure triage, documentation and delivery stages request `low`. A local lint repair requests `low` outside red risk. Replanning, red-risk planning and yellow-risk Code Review request `high`. Red-risk implementation, remediation, simplification and Quality request `high`, and red-risk Code Review normally requests `xhigh`. Required high-priority fixes and recurring findings can change the request to `high`. Check the activity preview and the recorded runtime for the actual stage and attempt.

Compare `reasoning` with `appliedReasoning` in the routing preview. Codex, Gemini and Claude adapters forward `low`, `medium`, `high`, `xhigh` and `max`. Codex also forwards `minimal`, `ultra` and `persistent` through `modelReasoningEffort`. Gemini and Claude use `--effort`. Gemini additionally forwards `none` as `--effort none`. OpenAI-compatible requests omit effort entirely.

A null `appliedReasoning` means the adapter leaves the native option unset. Check for **Executor default** or an effort unsupported by the selected adapter. If the requested effort differs from the Factory preview, inspect the project's settings and the activity's frozen policy. In `primary` and `mixed` routes, an omitted effort can preserve a fixed Codex project default. Explicit routing `reasoning: "auto"` requests calculation by stage and risk. Codex speed remains independent. Verify support for the selected effort with the installed executor, model and account before relying on it in production.

For other layouts, **Opções do projeto → Usar fonte de instruções manual** preserves explicit directory/path/model/skill configuration. Custom worktree recipes can use `project.worktree.configure` through the CLI. Configure only trusted repositories: approving a wrapper enables that project-owned Node script for future environment creation.

### Codex speed settings

In project settings, open **Modelos por etapa** and set **Velocidade do Codex** (**Codex speed** in English) for each stage that should request Fast. In guided setup, preview the updated settings before saving. New activities inherit those saved choices by stage. Existing activities use their frozen project settings.

To set Fast for a custom skill stage, add an entry such as `"skill:fixture": {"serviceTier":"fast"}` to `stageModels` in the `project.save` command input. Include the other stage entries you want to keep because the map replaces the saved settings. In guided setup, pass the same map to `project.setup-preview` and `project.setup` with the new preview digest on confirmation. The dashboard project forms preserve saved custom stage entries when you edit other settings. In the activity creation preview, check the speed for each custom step by its label and provider, even when several steps use the same skill.

When creating an activity or editing an unfinished one under **Modelo e velocidade desta atividade** (**Activity model and speed**), use the same speed selector.

- **Herdar velocidade** (**Inherit speed**) uses the stage's project setting, with Codex default if the stage has no preference.
- **Padrão do Codex** (**Codex default**) explicitly requests the default tier and overrides inherited Fast.
- **Fast** requests the Codex Fast tier. Check the stage preview to see whether its provider applies the setting. For example, a continuation that inherits Claude shows Fast as **Não aplicado** (**Not applied**) for that stage.

To turn Fast off for an existing activity, choose **Codex default**. Choose **Inherit speed** to restore the frozen project setting, which may still request Fast. A change saved while an activity is queued or running takes effect at the next stage start. If that stage runs automatic test triage, the Factory applies the pending activity setting before triage. A change made during triage waits for the following stage. In `task.inspect`, compare `modelPreview` for the current settings, `scheduledModel` for any pending change and the recorded runtime for earlier attempts.

**Historical verification for version `0.173.0`.** The following static inspection covered the installed `@openai/codex-sdk` and `@openai/codex` at `0.173.0`. It does not establish compatibility or live validation for `0.177.1`. The SDK declares `CodexOptions.config` in `dist/index.d.ts` and serializes it through `serializeConfigOverrides` and `toTomlValue` in `dist/index.js`, passing `--config service_tier="default"` or `--config service_tier="fast"` to the CLI. In the installed Linux x64 CLI, `vendor/x86_64-unknown-linux-musl/bin/codex` (SHA-256 `fd23df981d9e8453e0ce40dd40017ea0d171bc46d78e47dde3ce793ee31d9d63`), static inspection confirmed that the CLI recognizes `default` and `fast`. The embedded catalog lists `fast` under `additional_speed_tiers` and labels the tier with ID `priority` as Fast. The Factory accepts `default` and `fast` as command inputs.

## Workspaces, validation and delivery

Guided registration uses worktrees under `<repository>/.worktrees/`. The configured project procedure receives an exact start SHA. Existing private-clone installations remain supported; existing activities and legacy runs are not migrated.

To implement in an existing linked checkout, open **Alterar base ou ambiente da atividade → Selecionar worktree existente**. Confirm its branch, path and commit. Registration preserves local changes and uses the configured project instructions.

To carry an applied proposal from a reviewed delivery into another linked checkout, open the proposal and choose **Transferir para outra worktree**. Check the destination, commit and file changes before approving. Files with conflicting contents or staged changes block the transfer. A new preview identifies files already applied after an interrupted transfer. The source activity retains its original review and records the destination.

A worktree being created does not mean dependencies, environment or graph context are prepared. A project's wrapper can leave dependency and environment preparation to the operator. Follow that project's setup policy; models do not install dependencies, run tests or migrations. The UI distinguishes operator-pending preparation from wrapper completion.

Feature/fix/documentation activities use approved plans, exact file proposals, documentary assessment, Quality, Code Review and a delivery explanation. Questions can be answered in the same activity. Scope changes and findings retain their explicit decisions. Runtime updates preserve previous evidence; resumption may require an explicit recovery/runtime decision.

Feature decomposition and PR splitting are conditional: cohesive work and hotfixes do not automatically split. An evidenced recommendation invokes the frozen project skill, then shows destinations and changes for approval. The original activity coordinates child worktrees, reviewed committed prerequisites and aggregate verification. Standalone analysis is also available. Binary/mode extraction is not supported.

Commit planning invokes `repo-commit` in the reviewed worktree. Commits/hooks, branch publication and PR publication remain separate approvals. No publishing occurs merely by finishing an activity. Static review or content equality does not establish project CI or production behavior.

### Prepare for optional worktree cleanup

Use the [cleanup guide](HOW_TO_USE.md#optional-worktree-cleanup) to request a fresh preview. Cleanup considers local linked worktrees reported by the registered principal's Git inventory, including external locations. Independent clones are outside this inventory. Closing or archiving an activity only offers the action.

Review the absolute path, branch or detached commit, blockers and preservation list for every selection. Stop external writers and allow active jobs and static previews to finish. Factory checks activity working directories and workspace IDs. Completed, closed and archived activities alone do not block removal. Running or queued work, ongoing research and active operations can still block it.

Leave protected, missing, locked, prunable or ambiguous entries untouched. Resolve ownership or preparation problems through the appropriate workspace workflow. Nested repositories, submodules, unsafe links, unsupported index entries, conflicts and Git operations in progress prevent cleanup. A tracked file whose bytes or executable mode differ from the index can also block removal, including differences introduced by checkout filters.

The only permitted non-ignored local change is a single untracked regular `pr-description.md` at the checkout root. Tracked edits, staged changes and other untracked files block removal. Factory privately preserves the eligible draft and uses a process-local Git exclusion for its removal. It does not edit the index. Never bypass a refusal with force, reset, clean or prune.

Apply rechecks the inventory under the worktree lock, then locks and rechecks each selected workspace before removal. Concurrent external changes can still occur between checks. Keep the checkout idle throughout the operation. Git performs ordinary `git worktree remove` without force. Cleanup never deletes branches.

### Recover from worktree cleanup

Keep the per-item results private. For each `recoveryId`, locate `worktree-recovery-<recoveryId>/` under the Factory state root. Its `manifest.json` records the assessed checkout and preservation metadata. `files/` holds preserved entries at their original relative paths. Treat both as sensitive local data and keep them out of Git, shared logs and public reports.

- Factory copies ordinary ignored files and eligible drafts, checks file hashes and permission bits, and recreates safe symbolic links without following them. Unknown ignored files and caches can require substantial private storage.
- An ignored `node_modules` directory with no tracked descendants can appear as one directory entry. Factory inventories descendant metadata and link targets, then moves the tree intact by rename and verifies it in recovery. It does not hash every dependency file or fall back to a recursive copy. The move requires the same filesystem as private storage, readable mount information and no mounts in the dependency tree. Inspection still takes time on large trees.
- Relative dependency links may cross package boundaries inside the checkout. For example, `node_modules/pkg` may point to `../packages/pkg`. Factory checks links against the entire checkout and checks moved trees again against the recovery `files/` root. Absolute targets, escapes, intermediate symbolic links and paths into root Git metadata are rejected. A preserved link can legitimately have a missing target when the target was tracked or otherwise absent from recovery. Never dereference links while restoring them.
- For detached HEAD, Factory creates and verifies `refs/engineer-factory/recovery/<recoveryId>` locally before Git removal. Keep the returned `recoveryRef` until the commit has been recovered and verified.

If an item fails, inspect the actual checkout and private recovery directory before retrying. A manifest describes the intended inventory and does not prove that every directory was moved. Dependency directories already moved stay in recovery even when a later check or Git removal fails. A failed batch does not reverse successful items. If `status` is `removed` with `reason` set to `record`, verify Git's inventory and the workspace registration separately. Avoid reusing the path while its identity is uncertain.

For manual recovery:

1. Compare the result and manifest with the current Git inventory. If the original checkout remains, inspect it for concurrent changes. Otherwise recreate a checkout in a safe, unused location from the retained branch or detached recovery ref and verify the expected commit.
2. Compare the manifest with the entries actually present in `files/`. Restore only reviewed entries to their intended relative paths. Preserve permissions and link text, check destination parents and link boundaries, and never overwrite newer files. Recheck links after restoring tracked targets.
3. Verify restored files, dependencies and the checkout identity before resuming work. Keep the private copy and recovery ref until recovery is confirmed. `workspace.recover` handles interrupted preparation and does not undo cleanup.

Activity records remain available for historical inspection. A removed or mismatched checkout cannot supply a current Git review. Select a verified workspace for subsequent work.

### Diagnose workspace validation and recover an installation

Open **Workspace validation** (**Preparação do workspace**) in the activity detail or call `task.inspect {id}`. Compare the reported manifest, workspace declaration and lockfile paths. The Factory compares current bytes and file presence across the target and principal checkouts, including declared workspace members. Matching inputs select the principal installation. When inputs differ, the Factory selects only the activity's approved private cache variant, provided that the installation is complete and compatible with the current inputs. If that variant is absent or unusable, the report shows `dependencyOrigin: "none"`. ESLint, isolated focused tests, typecheck and OpenAPI validation run from the target checkout with the selected modules mounted read-only. ESLint resolves the target configuration for the reported JavaScript or TypeScript file. Integration recipes use their host execution environment and require separate confirmation to run.

For an unavailable executable, check the command, installed versions and execute permissions. For an ESLint configuration failure, check the target file, its ignore rules, parser and plugins. A sandbox failure calls for checking Bubblewrap and its namespace and mount support. If inputs differ, review the relative differences and request a private installation for managed ESLint, isolated focused tests, typecheck and OpenAPI validation. For `invalid_dependency_inputs`, correct the unreadable or invalid dependency metadata through the appropriate workspace workflow. For `sandbox_unavailable`, restore Bubblewrap support before requesting a fresh check. The managed runners do not switch to host execution. For those checks, dependency selection is limited to the principal checkout or the activity's approved private cache. Use the project's setup procedure for commands that need dependencies installed directly in the target checkout, such as integration recipes. `not_declared` is expected for an absent tool declaration or recipe. Use `task.validation-check {id}` after fixing the environment.

After adding, replacing or removing any validation recipe, run `task.validation-check {id}` while the activity and installation are idle, even if the workspace files are unchanged. Check the returned `baseline` and `recipeDigests` for the updated report. Merge validation uses stored readiness for a configured recipe only when the reviewed baseline and that mode's recipe digest match. A local pass also belongs to the recipe that ran. If integration changes, the earlier integration pass stays in the attempt history and the replacement can be selected for retry when its paths and tools are eligible. An unchanged isolated recipe can still use its matching pass. Generate a fresh `task.merge-validation-preview` and review the selection before approving it.

A private install requires an unambiguous supported root lockfile and a matching manager available to the Factory host.

For `"packageManager": "npm@10"`, provide exactly one supported root lockfile, either `package-lock.json` or `npm-shrinkwrap.json`, and a stable local npm 10.x.y distribution. The major must be a decimal integer without leading zeros. A range, a partial version such as `npm@10.8` or a prerelease cannot satisfy this major-only selection. An exact pin such as `npm@10.8.1` still requires that exact version. Existing npm lockfile precedence for exact pins is unchanged.

The host first checks `lib/node_modules/npm` under the running Node.js prefix, then checks `/usr/local/lib/node_modules/npm`, `/usr/lib/node_modules/npm` and `/usr/share/nodejs/npm`, skipping duplicate locations. It also checks up to 32 canonical version directories in the operator's private home under `~/.nvm/versions/node` in descending Node version order. The corresponding prefix's `bin/npm` must resolve to the distribution's `bin/npm-cli.js`. The host checks the npm manifest, launcher, file permissions and distribution tree, then uses the running Node.js executable to probe `--version` offline in Bubblewrap. The reported version must match the manifest and the distribution fingerprint must remain unchanged during the probe. The host does not search the project or ambient `PATH` for npm, accept a project-supplied launcher or download npm automatically.

If no candidate passes verification, check the declared version, local installation layout, permissions and Bubblewrap availability before requesting another preview. Both standard and independent approvals bind the selected distribution and its contents. A change to the selected location or any fingerprinted file requires a fresh preview and approval, including before reuse of a completed private installation.

 For pnpm and Yarn, the host can use the declared `packageManager` version already present in its local Corepack cache. It probes that distribution offline and mounts it read-only when running the install. `task.install-preview` identifies the manager version, manager name and install arguments, SHA-256 of the lockfile, logical destination and approval digest. Approve that digest explicitly with `task.install-approve`. Custom manager configuration, some local dependency references and inputs that need credentials can require external preparation. Use the preview error to identify the prerequisite.

The host gives the manager five minutes in Bubblewrap with network access, a controlled environment and a private home and cache. Its install policies are:

- npm uses `npm ci --ignore-scripts --no-audit --no-fund`.
- pnpm uses `pnpm install --frozen-lockfile --ignore-scripts --store-dir /install/.cache/pnpm --config.enable-global-virtual-store=false`.
- Yarn Classic uses `yarn install --frozen-lockfile --ignore-scripts`.
- Yarn 2 and later use `yarn install --immutable --mode=skip-build` with `YARN_ENABLE_SCRIPTS=false` and `YARN_NODE_LINKER=node-modules`. The `--mode=skip-build` argument appears in the preview, is bound to the approval digest, and skips the build phase that would run workspace member lifecycle scripts.

The cache lives under `validation-dependencies` in Factory-private state outside registered checkouts. If the data directory's cache path is inside a registered checkout, the Factory uses an instance-specific directory under `~/.local/state/engineer-factory/`. The lockfile SHA-256 groups installations. The variant distinguishes the dependency inventory, manager, installation policy and runtime. A per-variant lock coordinates equivalent approvals. The host publishes validated staging atomically and reuses completed entries only when the receipt and installed artifacts verify. If artifacts are missing or no longer match the receipt, the next `task.validation-check {id}` reports `dependencyOrigin: "none"` for the incompatible inputs. Generate a fresh `task.install-preview` and approve it with `task.install-approve` to rebuild the variant. The host replaces the unusable entry after validating the new installation. Both checkouts retain their files and dependency installations.

Use **Cancel installation** (**Cancelar instalação**) or `task.stop {id}` to cancel an activity's request. An equivalent request with another active approval can finish. Cancelling the last request aborts its installation. After failure, timeout or restart, inspect the activity, resolve the reported prerequisite, then generate a fresh preview and approve it again if needed. Restart marks unfinished requests as `interrupted`. An abandoned partial directory is discarded when the next installer acquires its lock. A completed installation can be reused. Check lock ownership before intervening manually. After a `completed` response, check the refreshed readiness report and resume the approved stage if the workspace baseline still matches.

## CLI and development

For the Factory's `isolated` recipe, use `project.test-recipes` to add `tests/host-sandbox.test.mjs` to the `pathPattern` exclusions while preserving existing exclusions. This file contains tests that start Bubblewrap themselves and require a host that permits the needed namespaces. The full `npm test` suite includes the file, and `tests/parity.test.mjs` remains eligible for isolated runs.

```sh
node src/cli.mjs --help
node src/cli.mjs overview
npm test
node scripts/http-smoke.mjs
```

The CLI and browser use the same running server and command boundary. JSON input files supply structured commands and displayed approval digests. The HTTP smoke check needs the local server and honors `ENGINEER_FACTORY_PORT`; it works with both empty and populated installations without creating activities. Tests use temporary repositories and simulated providers.

Never share `.data/`, `preservation/`, credentials, environment files or dependency installations. Keep `src/`, `public/`, `skills/`, tests and the package lock in Git. No team credentials or local project paths belong in a shared preset.

See the [command contract](API_CONTRACT.md) and [validation guide](VALIDATION.md).

### Monitor an activity

The server rebuilds its task index at startup and summarizes event journals on first use. Writes through the application update the indexes. Keep a single writer per data directory. The compact dashboard reuses unchanged activity cards and refreshes their clocks. Use a manual refresh to recheck cached workspace observations. Execution still checks the saved task, checkout and applicable approvals. The CLI and dashboard use `activity.wait` to detect stage changes and retain polling compatibility with older servers.

With the local server running, put `{"id":"<activity-id>"}` in `input.json`, replacing the placeholder with the activity ID. Run `node src/cli.mjs task.progress input.json` for a single read or `node src/cli.mjs task.watch input.json` to follow the activity until it leaves `queued` or `running`.

The watcher prints distinct observed states. A quiet period can include repeated 15-second waits with no state change. Use `node src/cli.mjs task.inspect input.json` to inspect the full event history. If the server reports `Too many activity monitors.`, close redundant watchers and retry after pending waits finish. See [Activity monitoring](API_CONTRACT.md#activity-monitoring) for the `activity.wait` request and response fields.

The browser combines a global wait with a four-second refresh interval. If an activity changes while you are editing it, the dialog preserves your draft. Save or copy your edits before choosing to discard the draft and reload. Use manual refresh to clear cached dashboard observations when checking whether a checkout has become available again.

### Run the local synthetic benchmark

From the Factory repository root, use Node.js 24 or later and Git with a writable temporary directory.

```sh
node scripts/benchmark-activities.mjs
```

The script creates a temporary Git repository, local activity data and a simulated model. It runs the application in process without a running server, provider account or registered production project. It closes the application and removes the temporary directory in its cleanup block.

The fixture contains 101 pinned instruction files, 300 historical tasks and proposals, and a journal with 5,000 model events. Creation is measured separately from execution. The seven-stage feature workflow uses immediate synthetic approvals.

The `40 patches` row measures six calls to `workspaceContext` over the same 40 modified fixture files. Each sample times only the synchronous call to `workspaceContext`, using `performance.now()` immediately before and after the call. Fixture preparation, sample storage, result parsing and patch assertions are outside the timed interval. After each call the script checks that `omitted` is empty, the sorted paths match all 40 expected paths exactly, and every patch contains non-whitespace text. An assertion failure invalidates the run.

Read `first ms` as the first sample and `warm median ms` for `40 patches` as the median of the remaining five samples. Separate rows cover activity creation, question and review workflows, inspection, dashboard reads, progress, search and the feature workflow. `Prompt characters` reports the first observed prompt length per stage. Compare runs under similar local conditions. These synthetic timings do not establish provider latency or production performance.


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

For a standalone ESLint installation check, pass `projectId` and optionally `workspaceId` to `lint.preflight`. It checks the target's root declaration, inventory compatibility with the principal checkout, its ESLint executable and declared lint package versions. Use `task.validation-check` for an activity's effective ESLint configuration, test recipe executables and private cache selection.


## Provider routing and recovery

Use **Connections** to select a primary worker and optional model. Choose **Primary provider only** for one worker with editable stage effort, or **Mixed with per-stage overrides** to route selected stages elsewhere. Codex, Gemini, Claude and OpenAI-compatible are all eligible primary providers. An installation using only another provider does not need a Codex login for those stages.

The CLI and browser use the same application commands. For example, put `{"mode":"primary","defaultProvider":"gemini","stages":{"plan":{"reasoning":"high"}}}` in `routing.json` and run `node factory/cli.mjs factory.routing.preview routing.json`. Inspect `detected` and `effectiveStages`. To confirm, put only `{"digest":"<displayed-digest>"}` in `confirmation.json` and run `node factory/cli.mjs factory.routing.apply confirmation.json`. Use the returned digest exactly. Omit the optional simulated `providers` input when checking live readiness.

- **Unexpected routing.** Inspect `overview.defaultProvider`, `overview.factoryRouting` and the project's risk-specific `modelPreviews`. Check flow, stage, custom-step, activity and risk overrides. Saved legacy routes remain active until replaced or cleared. `factory.provider` saves a primary and removes previous routing defaults. `factory.routing.clear` retains the primary and removes the route. Existing activities keep their frozen policy. Check `task.continuation-model-previews` before creating a continuation.
- **Unavailable provider.** Read its readiness reason and restore the selected CLI, login or compatible endpoint. An unavailable provider remains selected. The Factory does not retry through another provider. A successful readiness probe alone cannot establish that a model ID is accessible to the account.
- **Compatible endpoint redirects.** If readiness reports `endpoint_unreachable`, check whether the server or reverse proxy redirects `GET /models`. If readiness succeeds but execution fails, check `POST /chat/completions` separately. The Factory rejects redirects on both paths. Configure the final API base URL directly in the effective connection settings, including any required API prefix, and verify that both paths respond without redirects. After changing the base URL, generate a fresh Factory Review preview and authorize its digest before starting the review.
- **Invalid or expired confirmation.** Request a new preview and inspect the digest again. Previews expire after ten minutes and can be invalidated earlier by a save, a server restart, cache eviction, a changed effective endpoint or a change in live availability. Editing the form removes the previous confirmation. Never reuse a digest for edited choices.
- **Unexpected local model.** Compare `overview.compatibleModel` with `overview.openaiCompatible`. Environment configuration takes precedence when either `ENGINEER_FACTORY_OPENAI_BASE_URL` or `ENGINEER_FACTORY_OPENAI_MODEL` is set. Supply both together. A compatible model selected for the stage overrides the connection model. Compare `requestedRuntime.model` with `reportedModel` where available. A missing or unknown reported model leaves the actual provider selection unverified.

The [command contract](API_CONTRACT.md#factory-routing) describes the supported inputs and legacy compatibility. Verify native defaults and account-specific model access separately in an authorized live run. Synthetic fixtures and static inspection establish no live provider result.

## Review pilot

Run `npm run cli -- factory.providers` for personal-account readiness. Run `npm run cli -- factory.review gemini limit-coverage` or replace the provider with `codex` or `claude`. Use `all` in place of the case name for the seven synthetic cases. Results, including blocked and incomplete attempts, are saved privately under the data directory in factory-pilot. The pilot sends bundled fictional diffs only. Activity stages and project preparation use their selected worker, including a configured compatible endpoint. The bundled pilot exercises the named subscription CLI separately from activity routing. Codex, Gemini (`agy`) and Claude Code are validated in real usage. Claude reuses a billing confirmation from the last 15 minutes only while the usage endpoint answers HTTP 429, and reports a reached plan limit explicitly. Gemini uses Google's Antigravity CLI, cached personal authentication and plan mode. The adapter passes `--model` only when a model is selected. Otherwise `agy` chooses its native default. If `agy` fails while running a pilot case, `factory.review` prints a record with `status: failed` and `reason: provider_or_contract_failure` and exits with code 1. A failed, blocked or interrupted Gemini record saved under factory-pilot includes `usage` only when the call reported one valid, unambiguous measurement, normalized to `input_tokens`, `cached_input_tokens`, `cache_write_input_tokens`, `output_tokens` and `reasoning_output_tokens`. Invalid, absent or ambiguous usage omits the field. The record never stores raw provider usage fields or the rejected answer. Claude requires a Claude.ai login on Linux with extra usage disabled. No provider fallback is performed.

## Workflow templates and operations

When the Gemini adapter recognizes a usage limit after `agy` exits unsuccessfully, the activity stage error shows `Gemini usage limit reached. Retry after it resets.` A missing login shows `gemini: login_required`, a local watchdog or expired `--print-timeout` shows `gemini CLI timed out.` and a missing `agy` binary shows `gemini CLI is not installed.` For other `agy` CLI failures, the stage error shows `gemini CLI failed.` For usage limits, missing login and generic CLI failures, the adapter preserves the numeric exit code when available. A provider timeout sets `error.code` to `PROVIDER_TIMEOUT`, even when `agy` exits with a numeric code and reports `print-timeout`. Raw stderr stays out of the diagnostic. See [Provider deadlines and diagnostics](PROVIDER_DEADLINES.md) for stage time limits, Claude Code diagnostics and final JSON handling.

Use `factory.template-save file.json` with a name, profile and optional stages. Saving an edited template yields a distinct content digest. `factory.template-create DIGEST input.json` creates a draft through the application command boundary. All normal plan and proposal decisions still apply. `factory.worktrees` lists Git worktrees and their registered activity associations; it does not delete files.

The Reviews da Factory page also supports bounded project comparisons. Select two local Git refs and check the Quality and Code Review providers independently. They may be identical or different. Inspect the displayed context, recipients, models, requested and applied effort, and Codex speed before starting. The authorization digest covers these settings. Each stage uses its authorized `appliedReasoning`. A null or missing value keeps the effort parameter unset even after an adapter upgrade. For compatible endpoints, older packets without `endpointIdentity` are blocked with `endpoint_preview_required`. A changed base URL, changed connection model or missing connection produces `endpoint_changed_or_unconfigured`. Check the connection, generate a new review preview and authorize its digest before starting again. The captured packet includes the merge base, head, exact patches and selected instruction content. Authorized dispatcher guidance is collected against an isolated comparison during snapshot preparation. The UI shows native events that the snapshot cannot reproduce. The review gets the same packet and the quality report. Every changed file requires a matching excerpt. Missing coverage leads to an incomplete result. The operator acknowledges a digest of the final reports. Interrupted or blocked requests require a new decision; no external request is replayed. Existing full-context activities continue with their frozen provider policies. Changing Factory defaults leaves previously captured review packets intact.

For a registered workspace, `factory.disk-preview WORKSPACE_ID` inventories common build, dependency and Python cache directories. It separates logical bytes from single-link and shared allocated bytes. Open files, other processes, other filesystems and unknown ignored content can affect recovery; the inventory never deletes paths.

For frontend test data, send `factory.preview-start` with `workspaceId`, `directory` equal to `build` or `dist` and `approveTestData:true` through the authenticated application boundary. It serves an existing static build on a unique loopback origin. Use `factory.preview-list` and `factory.preview-stop {id}` to inspect and close only an owned listener. A service restart closes its own previews. User projects keep control over how builds are produced.

Review context follows the configured quality/review bindings and follows local Markdown references from the frozen instruction entry, required documents and selected optional Markdown files present in the snapshot. The initial selection skips absent optional files. A local reference to an absent file from an included document still appears as missing in the preview. Missing references remain visible in the preview and prevent a complete report. The Factory sends the context shown for that run to the explicitly selected providers only.

In eligible Gemini and Claude sessions, the `factory_read` MCP tool `read_file` can read the current worktree copy of an instruction file, including uncommitted edits, when its exact relative file path is declared in the session's review paths. Use `ref: "head"` or omit `ref`. A directory declaration grants no access to its children, and appearing in a diff grants no access. Other instruction paths remain blocked, and protected paths and secret checks still apply. The exception applies only to this worktree read. The activity's frozen instruction bundle remains authoritative, and the worktree copy serves as review evidence.

### Batch reads and read activity

Use the `factory_read` tool `read_batch` when several needed file ranges or literal searches are already known. Use `read_file` or `search_code` for a single item, and avoid adding reads just to fill a batch. Diffs, the changed-file list and frozen instructions keep their own tools.

```json
{"files":[{"path":"src/example.mjs","startLine":1,"endLine":80}],"searches":[{"query":"exampleSymbol","pathPrefix":"src"}]}
```

- A batch accepts 1 to 8 items in total across `files` and `searches`. Items take the same arguments as `read_file` and `search_code`. An empty batch, too many items or an invalid top-level structure rejects the whole call.
- Every item passes the same path, link, protected-path, workflow authorization, instruction and secret checks as the corresponding single read. A batch grants no additional access.
- Each entry in `results` has a `type` (`file` or `search`), its zero-based `index` in that input array and a `status`. A rejected or malformed item has `status: "error"` and its own `error`. The other items are still returned. `rejected` counts the failed items.
- All items share one serialized result of at most 48,000 bytes. `batchTruncated` marks an item cut by this shared limit. The separate `truncated` field can also mean that a file continues past the requested range or that a search reached its match limit.
- For a cut file, continue from `batchTruncated.nextStartLine`. If `partialLine` is true, that line was itself cut. Read it with `read_file` from the same line to obtain it whole. For a cut search, narrow the query or `pathPrefix`, or run it separately.
- Git reads in a batch share a 40-second limit. Items that cannot finish in time return an error asking for a separate retry. This limit does not guarantee compatibility with the tool timeout of every MCP client.

To compare calls per stage, read `flowMetrics.readActivity` in `task.inspect {id}` or `task.report {id}`. Each recorded stage has these totals.

| Field | Meaning |
| --- | --- |
| `attempts` | Provider runs with recorded `factory_read` calls, including failed runs. |
| `calls` | All `factory_read` calls, including rejected calls. A batch counts once. |
| `batchCalls` | Calls to `read_batch`, already included in `calls`. |
| `batchItems` | Items requested in accepted batches. |
| `rejectedItems` | Batch items that returned an error. Rejected single calls are not included. |

1. Choose runs with the same stage, provider, model, effort and a comparable goal and change size.
2. Compare `calls` divided by `attempts`. Within one run, `calls - batchCalls + batchItems` estimates the calls needed if every batch item had been read separately.
3. Compare the token usage of the same attempts in `usage.stages`. Fewer calls alone do not establish lower token usage, because a batch can return more content per call.

A missing stage means that no read activity was recorded. Do not treat it as a measured zero. Activities that ran before this measurement was added have no values to compare. Question research and delivery preparation are not included.

### Protected workflow evidence

`factory_read` treats `.github/workflows/validate.yml` as a separate, narrowly authorized worktree read. The executor must verify a workspace plan approved by the local operator with a note, the plan digest, frozen instruction digest, current workspace baseline, exact planned and requested path and an eligible stage. Eligible stages are `execute`, `remediate`, `simplify`, `quality`, `review`, `understanding` and `documentation-check`.

Before presenting the plan for approval, the executor records the workflow's SHA-256 in `workflowSha256` when the planned file is tracked by Git or is untracked and non-ignored, and its hash is available. The plan digest covers this field. At initial `execute` on the approved plan baseline, the hash observed at dispatch must match the recorded value. An ignored untracked workflow receives no initial authorization, even if creating or replacing it leaves the workspace baseline unchanged. Older plans without `workflowSha256` also cannot authorize this initial read.

For a different baseline or another eligible stage, the executor independently verifies the latest applied proposal for this workflow, its approval digest, task, workspace and applied path, and matches the recorded result against the current file. This verification does not require `workflowSha256` in the plan. The executor supplies the authorization separately from ordinary evidence and declared review paths.

Use `read_file` with the exact path and `ref: "head"` or omit `ref`. The reader checks the complete file against the authorized hash even when returning a line range. A base revision, alternate spelling, link, stale authorization or sensitive content cannot establish valid evidence. Other hidden paths remain protected. Declaring the file alone grants no access.

`list_changed_files` reports visible Git differences against the base and non-ignored untracked files. It filters protected and instruction paths. A planned path alone does not constitute a change, and an omitted protected workflow does not establish that its bytes are unchanged.

If the reader reports unavailable or stale workflow evidence, stop the affected inspection. Check the approved plan, current baseline and applicable proposal receipt. For an initial read, check Git tracking and ignore rules and compare `workflowSha256` with the current file hash. If the field is missing or the hash differs, obtain a fresh plan and local approval covering the eligible file before relying on initial read access. Request a fresh executor-verified snapshot with the exact path and SHA-256 when direct inspection is unavailable. Reconcile any mismatch through the normal approval process. Do not retry automatically, relax the path filters or treat an older snapshot as current.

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
