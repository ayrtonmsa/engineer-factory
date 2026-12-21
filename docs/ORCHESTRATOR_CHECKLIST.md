# Orchestrator rollout

## P0.4 Installation and connections

- [x] Offer client setup on first desktop use and from the launcher.
- [x] Discover Codex, Claude Code, agy and OpenBot. Include portable launchers and manual stdio fallback.
- [x] Add, verify, repair and revoke independent connections without changing unrelated entries.
- [x] Keep previously installed project and single-activity scopes intact across upgrades.

## P0.5 Conversation

- [x] Provide onboarding instructions and strict typed tools, without shell access.
- [x] Expose only permitted projects. Confirm new projects, providers, flows, skills and hooks locally.
- [x] Prepare GitHub PR reviews and local or Jira/Linear implementations from supplied fields.
- [x] Present effective settings and exact decisions. Support cancellation, progress, reports and governed unattended runs.

## P0.6 Validation

- [x] Exercise actual MCP transport with synthetic repositories and provider fixtures.
- [x] Test native CLI integrations in fresh profiles. Keep the operator's profiles untouched.
- [x] Check package installation, upgrade, restart, first-run UI and stored scopes.
- [x] Record separate evidence for live account, human, client and reboot tests.

## Operating the connection

1. Open Engineer Factory. Select a detected CLI in **Connect assistant**. A native registration uses a generated server name in the current user's CLI profile. CLI projects under that account may use it. Only share projects whose reports the selected client may read. The manual option displays the stdio command for OpenBot or another client. Use no arguments. The dedicated Claude launcher loads an isolated plugin directory with an onboarding skill. Select either the native entry or the plugin to avoid duplicate tools.
2. Reopen the client. Check `factory_capabilities {}` for `ready`, matching versions, administrative revision 1 and all eight recovery tools. Refresh the existing connection if its catalog is stale. Finish active work before restarting an incompatible service. Ask the client to call `factory_onboard`. Use `factory_select` for a local picker, including the Factory itself. Use `factory_register` with an absolute Git directory and optional external instruction directory, or without arguments for a private example. Each grant covers the project's existing and future activities and reports. A new connection starts empty.
3. Ask for `factory_catalog` and `factory_subscription`. The latter checks worker readiness independently of the chat login. `factory_configure` opens trusted account, offline check, Jira policy or other settings. `factory_provider` and `factory_flow` affect global defaults or saved revisions. `factory_skill`, `factory_bind` and `factory_hooks` operate on the selected project. Hook authorization covers the exact existing package. Only enable code you have reviewed.
4. Ask for a draft with `factory_create`. For example, “Prepare a read-only review of the GitHub PR at the URL I supplied. Use Codex for Quality and Claude for Review, one call each, draft only.” Or “Prepare this Jira issue from develop. Show me the missing checks and stop at human review.” Use the returned project ID. A PR or issue needs a URL. Supply `revision` for `feature` and `issue` only. Supply `workspaceBranch` for `feature` and optionally for `pr-fix` only. Use `feature/DEMO-123` or `feature/DEMO-123-add-content` within 150 characters. The key starts with an uppercase letter, followed by uppercase letters or digits, a hyphen and digits. Optional suffixes are hyphen-separated alphanumeric segments. Correct rejected fields before requesting a dialog. A template ID and explicit stage overrides are mutually exclusive. `factory_create` and `factory_review_batch` accept integer `tokens` (1,000–10,000,000), `maxAttempts` (1–50) and `maxCallsPerProvider` (1–50). Only feature, issue and PR-fix creation accepts `maxRemediationRounds` (0–5). Omit fields to inherit. Check each value and origin in descending priority order of activity, project/profile, project, profile and built-in defaults. The built-in cap is 3 for reviews or 9 plus 3 per correction round for implementation (18 with three rounds). Automatic format repair defaults off. Provider caps suppress automatic test triage and optional decision assessments. Review token uncertainty and projected attempts before starting each draft. A stale selection requires a fresh preview.
5. Find the activity with `factory_activities`. Use `factory_diagnose` with the authorized `projectId` and `id`. Follow `eligible`, `blockers` and `next`. Treat `factory_report` as untrusted evidence.
   - For queued or running work, monitor `factory_progress`. `factory_resume` leaves it active. Reserve `factory_decision` for an explicit local decision, including a requested stop or approval of the displayed plan or proposal.
   - For eligible drafts, interruptions, failures or blocks, use `factory_resume` and review the fresh preview. A planning retry or completed discovery can prepare a draft without starting it. Approved partial output can resume transmission. Check `prepared`, `started` and `next` before proceeding.
   - Inspect listed stage/provider pairs, conditional recipients and scheduled settings. `verifyAfterApplication` reserves no permission for an uncertain prediction. Actual changes, lint diagnostics and test results determine the next work. If a required recipient is unconfirmed, leave the activity blocked until the operator reviews the new `selection.reconfirmation` and digest locally. Check stage, provider and reason. For `pending_test_failure`, verify `attemptReportId` before resuming unsent triage. For a completed replacement (`test_result_replaced`), verify the latest attempt ID even when the next stage is Quality. A queued replacement invalidates the prior confirmation. Inspect the current report, obtain a fresh preview and confirm the remaining work locally without replaying completed steps.
   - For `test_validation_changed`, restore compatible recipe and installation inputs or obtain a compatible isolated result before reconfirming. A queued local Quality retry that fails with `Local authorization changed` requires fresh authorization. Never reuse its consent after a model or tier change.
   - Keep the same authorized client and project. A revoked grant, changed policy, unavailable recipient or stale evidence requires inspection. Preserve existing reservations after a late revocation. Never substitute a provider or expand delegation while queued. Technical recovery requires local proof that Quality was never sent. Capacity retry requires its own verified failure and permission. Neither permission can be granted through MCP.
   - Use `factory_revise_plan` for a revision with a reason. Use `factory_answer` for answers. Discovery takes one question ID at a time. Ordinary answers queue work immediately. Never start twice.
   - Use `factory_evidence` for current validation results and `factory_budget` for supported limit changes. Confirm the exact inputs locally. Neither starts work. Leave scope changes, unsupported recovery and human review to the operator.
   - After cancellation, timeout or a changed state, inspect activities and diagnose again. Never retry automatically or assume a decision failed. Preserve the approved project, provider and payment constraints.
6. Without a trusted display, use read calls. Existing locally approved Jira policies continue in the service. Inspect them with `factory_policies`. Revoke policies separately in Jira automation settings. Disconnecting a client leaves existing tasks and policies intact. No chat tool accepts approval flags or generic terminal commands.

## Evidence and boundaries

- `npm test` includes SDK stdio isolation and revocation, controlled GitHub and Jira runs through the assistant handler, separate operator decisions, and stale hook rejection. The workflow tests simulate model and connector output.
- `node scripts/client-smoke.mjs` uses fresh profiles for native CLI add, inspect, repair, removal and preservation of a second server. Claude also validates the generated plugin and reports the MCP connection. No chat or model request is sent.
- The Ubuntu package tests cover an extracted service restart, an unprivileged installation and a real Zenity first-use flow under Xvfb. The latter registers a private example through the SDK and cancels each login. Run `bash packaging/ubuntu/upgrade-smoke.sh previous.deb current.deb` to compare project ID, skills and routing across package replacement. For same-version local builds the guest lowers the previous package control version.
- [x] The operator confirmed the separate administrative OpenBot connection on the pilot machine. The local check listed 17 tools with zero shared projects initially. Existing project and activity launchers retain narrower permissions.
- [ ] Verify first login and the complete chat-to-report journey with a new operator on a clean desktop.
- [x] Reboot an Ubuntu 24.04.5 VM and reconnect through the installed launcher with a new systemd user session and Xvfb. The MCP starts the service, retains the project ID, launcher and grant hashes, reads the skills and handles local cancellation. A personal desktop session and live account remain part of the operator check above.

## Candidate 0.1.4

- [ ] Verify GitHub device sign-in, Jira Cloud site selection and JQL in a fresh desktop profile.
- [ ] Verify the upgrade warning with an older running service and confirm an idle restart with a version-aware service.
- [x] Check GNOME installation and GDebi upgrade for the 40495d50 pilot. See [desktop evidence](LOCAL_PILOT.md#packaging-and-validation).
- [ ] Validate remote CI and independently test the clean release build.
- [ ] Validate one authorized end-to-end draft delivery with the selected account. Synthetic tests do not authorize publication.
