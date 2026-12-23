# Validation

## Guided operation acceptance

Use synthetic accounts, repositories and responses for automated checks. Verify the initial checklist and cancel one account. Reopen setup, complete the other account and confirm its status independently. Reject a stale Jira return. Select external instructions for one folder in a batch. Check that a second review request reuses the matching activity. Edit a selected comment after planning and confirm the activity stops. Exercise automatic conduct through human review and reopen the inbox after restart. Verify a changed revision is unread. Compare both guest source manifests and confirm the stable installation remains separate. Real provider sign-in and native host behavior require separate acceptance.

## Automated checks

The full Factory suite requires Node.js 24+, Git, and a Linux host where Bubblewrap (`bwrap`) can create the required namespaces. The cases in `tests/host-sandbox.test.mjs` start Bubblewrap themselves. Run the full suite from the host outside the Factory's isolated test sandbox.

```sh
npm ci
npm test
```

The GitHub workflow runs the same suite on Ubuntu. Tests use temporary repositories, fixture hooks, simulated model/provider responses and jsdom. They do not run tests, migrations or activities in registered projects.

Coverage includes:

- Project registration, selected instruction sources, frozen snapshots and worktree ownership.
- Workflow transitions, questions, plan/file approvals, stale decisions and recovery.
- Documentation scope, external artifacts and finding triage.
- Conditional splitting, dependencies, source preservation and aggregate reconstruction.
- Commit planning, hook failures and separate publication approvals.
- Credential isolation, connector boundaries and local authentication adapters.
- UI forms, navigation, pending actions and preservation of unsent answers.

Keep regression coverage beside the behavior it verifies. Use `makeSut` fixtures and test observable outcomes rather than mirroring implementation details. Test results belong in CI or the change description; do not maintain a dated execution journal in this document.

### Split assistant suite

The assistant tests are divided into `tests/assistant-*.test.mjs` so that `node --test` can run them in parallel. Each file also runs alone from the repository root:

```sh
node --test tests/assistant-triage.test.mjs
```

Shared setup lives in `tests/assistant-fixture.mjs`. `tests/assistant-cases.mjs` holds the visibility and ordinary creation cases. The `visibility-resume`, `visibility-answer`, `missing-creation` and `retained-creation` files each register the part of those cases given in their name. Neither shared module is matched as a test file.

To verify the split, install the dependencies and use a checkout whose Git history contains the source commit pinned in the script.

```sh
node scripts/split-test-suite.mjs check
```

`check` rebuilds the files from that commit, compares them byte for byte with the checkout and reports remaining references to the original file. It verifies the original split. Later intentional edits to these files are reported as differences, so do not use it as a permanent CI check.

To compare test names, counts and skipped tests before and after the split, create a report from each checkout with the command below. Use the same host and user, and write the reports outside the checkouts.

```sh
node --test --test-reporter=junit --test-reporter-destination=/path/to/report.xml tests/*.test.mjs
node scripts/split-test-suite.mjs compare /path/to/before.xml /path/to/after.xml
```

`compare` exits with an error if a test is missing, added or changes state, or if either report contains failed or cancelled tests.

### Reliability regression checks

Use a disposable standalone checkout matching the candidate bytes. Record the revision, workspace baseline, Node.js version, platform, exit codes and test counts. Run focused checks first, then the complete `npm test` suite above. The `Validate` workflow runs `pnpm test` with its locked dependencies. Keep project CI and registered projects outside these fixtures.

```sh
node --test tests/ui.test.mjs tests/connectors.test.mjs tests/release-guards.test.mjs tests/assistant-*.test.mjs
node --test tests/distribution-privacy.test.mjs tests/verify-release.test.mjs tests/ubuntu-installation.test.mjs
node --test tests/factory-read-mcp.test.mjs tests/local-integrations.test.mjs tests/workflow.test.mjs
```

- Use synthetic Git histories for lightweight and nested annotated tags. Include an annotated event whose `after` differs from the peeled checkout and whose local tag was replaced. Reject a substituted object at the same commit, a wrong tag name, missing objects, private metadata and unsafe history. Check the specific refusal and retain branch and pull request coverage.
- Use simulated release, run, job, artifact and download responses. Accept a different reviewed commit with the same tree. Reject inconsistent tag or CI identity, stale attempts, replaced proofs and changed installer bytes even when the release checksums change too. Verify separate outcomes for missing evidence and conflicting evidence. See the [read-only release audit](LOCAL_PILOT.md#read-only-release-audit).
- In PT-BR and EN, exercise pending, expired and denied Jira authorization, site discovery and issue access. Confirm that the first site selection submits once, a concurrent click adds no request, an error permits recovery and late responses cannot replace a newer dialog. Check that a test issue prefills the form without creating an activity. Verify that OpenBot guidance distinguishes local MCP readiness from the application's account session.
- Check the exact authorized workflow read and rejection of stale hashes, injected scope, aliases, links, other protected paths and secret content. Confirm that declaring an unchanged file does not make it a Git change.
- Inject installation state and MCP responses to check version mismatches, a missing upgrade marker, changed project identity, skills, revision, provider selection, launcher, grant or project scope. These fixtures do not install packages.

### Disposable Ubuntu installation and upgrade

Use an authorized disposable Ubuntu runner with Docker, network access and matching package architecture. Repeat on amd64 and arm64. Set `CANDIDATE_DEB` to the checked candidate package and `PREVIOUS_DEB` to the checked earlier package when testing a real upgrade. Record the package versions and SHA-256 values with the results. Keep the host home directory, credentials and registered projects outside the container.

```sh
bash packaging/ubuntu/cold-install.sh "$CANDIDATE_DEB"
bash packaging/ubuntu/upgrade-smoke.sh "$CANDIDATE_DEB" "$CANDIDATE_DEB"
```

The existing Ubuntu CI matrix runs the clean installation once per architecture and adds the second command for an upgrade rehearsal. Equal package versions cause the script to lower only the previous fixture's Debian control version inside the disposable container. Label this result **synthetic upgrade**. It exercises the package transition with the same application payload.

For separate evidence of compatibility across actual versions, supply two distinct packages in ascending Debian version order.

```sh
bash packaging/ubuntu/upgrade-smoke.sh "$PREVIOUS_DEB" "$CANDIDATE_DEB"
```

The scripts use a disposable Ubuntu 24.04 container. Package installation runs inside the container and the service checks run as a regular user. Check the installed Debian version, service and MCP versions, synthetic self-registration, skills, revision, provider selection and active manual grant. The original launcher must survive the upgrade, complete MCP initialization and return only the authorized project through `factory_onboard`. The saved state must match the earlier marker. Investigate any failed comparison before accepting the upgrade.

Check `tools/list` for `factory_capabilities`, `factory_diagnose`, `factory_revise_plan`, `factory_answer`, `factory_evidence`, `factory_budget`, `factory_change_model` and `factory_resume`. Require all eight tools on a clean installation (`cold`) and after an upgrade (`after`). Only the previous installation (`before`) may report the complete original seven without `factory_change_model` or omit recovery entirely. When recovery is entirely absent, skip the capabilities call and retain the version, identity, onboarding, project scope and grant checks before saving the comparison marker. Reject a partial recovery catalog in every phase.

For a complete catalog, call `factory_capabilities` with `{}`. Require a successful response, `compatible: true`, `administrativeRevision: 1`, matching installed, session, MCP and reported service versions, and all required names in `recovery` for that phase. Apply these rules even when the previous and candidate packages have the same version. Discovery requires no model call or activity start. Preserve the original grant and launcher throughout the comparison.

The synthetic launcher check in `tests/release-guards.test.mjs` expects the service requests `factory.projects`, `factory.setup-status`, `factory.selection` and `factory.capabilities` in that order. `tests/assistant-access.test.mjs` compares the SDK catalog with the reported tools. `tests/ubuntu-installation.test.mjs` covers upgrades from a legacy catalog with unchanged or different versions, partial catalogs, missing tools, refused discovery, unsupported revision, incompatible service and stale version reports. Record synthetic results separately from an installed-package run. Neither establishes provider account readiness.

Report clean installation, synthetic upgrade and real two-version upgrade separately. A successful container run leaves graphical installation, real provider sign-in and interactive account access for manual acceptance.

### Synthetic recovery and authorization checks

Use the standalone `makeSut` fixtures in an isolated copy of the exact candidate. Record its revision, workspace baseline, test command, totals and failures. Keep external Git filters disabled and use synthetic providers, accounts and executors. Preserve all existing positive and negative assertions.

| Case | Required observations |
| --- | --- |
| Retained exclusion restoration | Reveal `later.test.js` outside the approved implementation while `new.txt` stays visible. With three attempts, observe execute, simplify and documentation-check without probing the repair or triage providers. With four, retain the eligible triage selection and exclude out-of-plan repair. Repeat with an approved test and an unchanged exclusion. |
| Restored attributes | Restore `text` attributes and deliver a missing LF-to-CRLF edit that Git can normalize to the base blob. Compare the empty and visible inventories with three and four attempts. Verify actual simplification, lint paths and focused test paths. Only an empty inventory permits the planned-path fallback. |
| Uncertain creation | In `clean-planned`, restore an unrelated exclusion while a tracked planned test stays clean and `new.txt` remains visible. Unavailable repair and triage providers must not block recovery solely through speculative fallback. Include exact restorations, retained deletions, ignored creations and edits, and both transmission orders where applicable. |
| Pending recipient | Inspect the fixture's approved plan, frozen policy, remaining attempts and provider identities first. Compare the displayed selection, availability probes, reservations, calls and final Git inventory. A missing consent must stop the affected work before its probe, reservation or send. Confirm the exact current stage and provider locally. |
| Pending test failure | Verify one deterministic execution and a private redacted report before the pause. Match `attemptReportId` in the new confirmation and verify one subsequent triage send using the same report. Reject stale reports, changed recipes, validation identities and baselines. Check that completed stages, proposals and tests are not replayed. |
| Uncertain visibility | Compare the 64th and 65th ignored candidates under restored rules. Include an absent test still excluded after an unrelated pattern changes, in both transmission orders. Verify that uncertainty alone triggers no repair or triage probe. Compare actual revealed paths after application with the confirmed recipients. |
| Replaced evidence | Replace a pending failure manually before confirmation and again while queued. Cover both another untriaged failure and a completed result after Quality reconfirmation. Require `test_result_replaced`, unchanged attempts, no premature probes, preparations, reservations or sends, preserved historical reports and no raw excerpt in compact evidence. Reject stale starts. Reconfirm the latest `attemptReportId` for triage or Quality and check the evidence actually sent without another suite run. |
| Validation identity | Change the installation during the suite and during adapter preparation. Verify `test_validation_changed` where applicable and prevent stale dispatch. Restore compatible inputs or obtain a compatible isolated result, then verify fresh confirmation. |

Exercise `factory_resume`, `factory_answer`, partial-output recovery and direct dispatch. Include unavailable recipients, explicit conditional consent, scheduled model resets, changed Decisions eligibility, cross-client access, batch starts, cancellation and revocation during asynchronous preparation. Verify that late revocation prevents sending while preserving a reservation already made. Check each native adapter with synthetic dependencies. Never infer an unsent attempt from an ordinary transport error.

In `tests/operator-actions.test.mjs`, distinguish terminal capacity consent from technical recovery with private `verified_unsent` proof. Check one use, expiry, client and version identity, revocation, restart and the last check before dispatch. Confirm that uncertain outcomes receive no automatic retry. Preserve the `queued model` and `queued tier` assertions. Each invalidated local Quality retry must fail with `Local authorization changed` before reservation. Separately verify the ordinary protected model-change hold and cancellation behavior.

### Budget, review and operational evidence

- Check the four creation limits independently, inherited origins, replacement and removal of defaults, invalid bounds, stale selections and unchanged existing drafts. Cover delegated creation, successful and failed imports and review batches. Check scheduled model projections, comparable local history, sparse samples, incomplete cache evidence and unchanged approval digests.
- Compare paired synthetic workflows on equivalent inputs. Record stage recipients, reservations, repeated stages on the same revision, decisions, history reads and context bytes where measured. Preserve independent Quality and Code Review coverage, attribution, disposition, late validation failures and reconciliation after mixed corrections. Report measured differences only for the exact candidate.
- Inspect global, project and activity reports in PT-BR and EN. Check initial projections against compatible observed usage, including zero and unknown values. Verify neutral links, scope isolation, stale-response rejection, absence of private text and no background analysis polling.
- Run the standalone suite on the materialized copy. Verify `docs/API_CONTRACT.md` is below 156,000 UTF-8 bytes and the serialized default review packet below 160,000 bytes. Confirm the default rules contain only `AGENTS.md` and `docs/API_CONTRACT.md`, with no missing required references. Compare the operation inventory with static discovery and inspect indirect consumers separately. Keep synthetic results separate from HTTP, MCP, installed-client and live-provider evidence.

## Local HTTP check

Start the application with `npm start`, then run:

```sh
node scripts/http-smoke.mjs
```

Both commands honor `ENGINEER_FACTORY_PORT`. The smoke check verifies served assets, security headers, authenticated overview access and rejection of missing tokens or foreign origins/hosts. It supports empty and populated installations without creating activities or calling providers.

## Manual acceptance

Keep real Jira consent, site permissions, issue reads and OpenBot in-app authentication in a separately authorized manual session. A launcher handshake cannot establish an application's login state. Windows and macOS host acceptance remains experimental and manual. Record the host version, installer digest and observed interactive behavior separately from automated package, refusal and disk-image checks. Never include credentials or temporary authorization links in evidence.

For changes affecting onboarding or the interface, check:

- A clean installation with no copied credentials or activity state.
- Project setup from a committed instruction branch and from an explicit source folder.
- Desktop and narrow layouts, navigation, forms, error states and keyboard focus.
- A paused activity showing the required decision and continuing after a valid response.
- Restart and stale-content recovery without losing files or reusing invalid approvals.

Real Codex, Gemini (`agy`), Claude Code, GitHub and MCP authentication require each operator's account and permissions. **Codex, Gemini (`agy`) and Claude Code have been validated in real usage.** Claude Code was exercised live on a disposable repository across question (including an image), discovery, feature with documentation, review-fix, code-review, audit, understanding, simplify, onboarding, feature-decompose, feature-split-prs, pr-draft, commit planning, test triage, finding Q&A and Factory Reviews, with project hooks observed on every stage. Validate provider behavior separately, using a bounded authorized activity. Simulated responses, generated prompts, HTTP health and static review are not evidence of successful provider execution, project CI or production behavior.

## Platform setup

For the packaged 0.2.0 alpha, see the [multiplatform preview](MULTIPLATFORM.md). The following instructions cover running from source.

The standalone suite and local HTTP checks have passed on Linux. Windows with WSL 2 and macOS with a Linux VM have documented setup procedures and await testing on Windows and Mac hardware, respectively.

### Windows with WSL 2

Install an Ubuntu distribution with `wsl --install -d Ubuntu` in an elevated PowerShell session. Restart if requested, complete Ubuntu user setup, and check `wsl -l -v` for version 2. In the Linux shell, clone both Factory and target repositories under the Linux home directory. Use the Linux installations of Git, Node.js 24+, pnpm and the selected worker CLI, and configure provider credentials inside the distribution. Install Bubblewrap with the distribution package manager. Use the README's install and start commands in that shell. Open `http://localhost:4328` in the Windows browser and run the HTTP check from Linux. See Microsoft's [WSL installation](https://learn.microsoft.com/en-us/windows/wsl/install), [filesystem guidance](https://learn.microsoft.com/en-us/windows/wsl/filesystems) and [localhost networking](https://learn.microsoft.com/en-us/windows/wsl/networking).

### macOS with a Linux VM

Run Factory, the target checkouts, Git, Node, the selected worker CLI and Bubblewrap together inside a Linux VM, for example an Ubuntu guest created with [Multipass](https://canonical.com/multipass/docs/latest/how-to-guides/manage-instances/create-an-instance/). Use the guest filesystem for worktrees and private state. Install and authenticate inside the guest, then start Factory there. If the guest has SSH access configured for your account, forward its loopback listener from the Mac:

```sh
ssh -N -L 127.0.0.1:4328:127.0.0.1:4328 <guest-user>@<guest-address>
```

Open `http://127.0.0.1:4328` on the Mac. Factory stays bound to loopback in the guest. This is a Linux execution path. Native macOS support would require an isolation implementation for hooks, calculators, context generation and lint with equivalent filesystem, process and network boundaries. Disk diagnostics currently inspect Linux procfs, and optional desktop alerts use notify-send.

### Accepting either environment

Run `npm test` in the guest or distribution, then start the service and run `node scripts/http-smoke.mjs` from a second terminal. In the host browser, register a disposable Git project and create a worktree at a known commit. Verify both the branch and SHA. Exercise a sandboxed context builder or calculator, and lint with an overlay when using shared dependencies. Confirm Bubblewrap can create namespaces and supports the mount flags required by these features. A binary version check alone cannot establish this. Check a real subscription login for the selected worker and a bounded read-only activity with your own account. If desktop alerts are needed, test delivery to the host desktop separately.
