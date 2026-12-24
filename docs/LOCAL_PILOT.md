# Local operator pilot

The dashboard, CLI and MCP client use the same service when they point to the same private data directory. A client disconnect does not stop a running service. The desktop package uses a separate user unit, port 14328 and a fresh desktop directory under the user's local application data. It never takes over a legacy service. Do not point two services at one directory.

## Evidence and remaining work

Baseline `de96206e6c13e0e19744544dd9a7a0233d79b9f9` matched the local main and origin/main tracking refs. The four activity checkouts were clean and already reachable from main. An additional UI checkout had untracked files and no resolved HEAD. All were left untouched. The [baseline CI run](https://github.com/ayrtonmsa/engineer-factory/actions/runs/48932918014) stopped at the pnpm minimum release age check before tests. A later local frozen install using pnpm 12.21.0 passed with lifecycle scripts disabled. Remote CI has not been rerun.

| Area | Service and CLI | Pilot clients | Evidence or gap |
| --- | --- | --- | --- |
| Projects | factory.projects, project.save, project.example-preview/create | Desktop picker and scoped MCP launcher | Registration and opt-in private example tested. The picker requires AGENTS.md at the instruction source. |
| Skills | project.operator-catalog, project.bind-skill, skill.edit-list/read/preview/apply | Choose an external instruction folder on registration and bind existing skills in Settings | Local editor supports creating and editing skills in configured writable roots. Digest, stale source and path checks tested. Pinned sources are read-only. |
| Flows | project.custom-activities, factory.template | Save and reuse templates in the local dialog | Stage provider, model and skill revision tests passed. The desktop edits project-wide offline checks using project.checks, project.check-preview and project.check-apply. Integration recipes remain separate. |
| Providers | factory.selection, factory.provider, factory.routing.current/preview/apply | Local defaults, stage settings and run overrides | Stale edits rejected, unrelated stages preserved, default persisted after restart. Existing personal Codex and Claude sessions verified by the service. First login on a clean desktop remains unverified. |
| Activities | task.create, task.start-preview, task.start, task.progress, task.stop | Local dialog for review, implementation, resume and interruption | The desktop PR picker limits import to the selected PR. Linked issues are outside that scope. Synthetic GitHub PR, Jira and Linear inputs with simulated connectors and models. Both simulated issue flows reached human review. A live GitHub import pinned both revisions in a clone without remotes. Both review stages returned partial assessments when protected paths were unavailable. The recorded token limit paused the second stage until an explicit increase and resume. The report digest survived service restart. A registered Jira connector imported a live issue. A separate private service accepted a minimal operator-supplied snapshot from that import without reusing OAuth or accessing linked items. Live Linear access remains unverified. |
| Reports | task.report, task.review-html, task.replay | MCP review markdown and digest, desktop history | Two SDK clients compared one simulated review. A separate live mixed review produced the same CLI and MCP report digest. Replay checks interrupted state and proposal receipts. Snapshot reviews under factory.inspect use a different record. |
| Decisions | task.approve-plan, proposal.decide | The client requests a local dialog by activity ID | Separate plan and proposal decisions tested with simulated UI. No publish tool. Native operator journey pending. |
| Maintenance | workspace.cleanup-preview and cleanup-apply | Project preview and single-worktree local confirmation | Synthetic hard links, preserved Python sources and caches, edited modules and a busy checkout tested. A private tmpfs probe verified the difference between preservation and deletion. Removal preserves files. A separate decision can delete one unchanged recovered Python bytecode cache. Dependencies remain protected. |
| Verification | verification.preview/run/report | Desktop after implementation review | Separate npm installation, offline ESLint, Node tests and TypeScript verified on a synthetic host fixture. Integration checks remain excluded. |

Standalone fixtures live in `tests/operator-actions.test.mjs`, `tests/parity.test.mjs` and `tests/independent-checks.test.mjs`. The model and connector simulations verify transitions and guards. They cannot establish a provider's accuracy, account access or billing policy.

Run `node scripts/operation-inventory.mjs` for a [static command inventory](OPERATION_INVENTORY.md). A dashboard literal can occur outside a call and dynamic calls may be absent. Listed means the CLI source mentions the command. Forwarded means the generic JSON-file path can pass the name to the service. Special commands have their own handlers. These are discovery hints, not end-to-end test results.

## Assistant onboarding

On first launch choose a detected CLI for user-level MCP registration, a dedicated Claude plugin launcher, or a manual stdio connection. The local tool probe checks the service without model dispatch. Reopen the chat client and ask for `factory_onboard` to verify client discovery. Choose **Connect or manage assistants** to add another client, repair a registration or revoke a connection. Existing project and single-activity launchers remain separate. The [orchestrator checklist](ORCHESTRATOR_CHECKLIST.md) describes permissions and examples. The inventory column for direct assistant calls excludes calls delegated to shared desktop actions.

## Local connections

Open the launcher and select **Connect or check subscription**. For Codex choose **Connect local ChatGPT login** and confirm the displayed account. The service rechecks the identity and links the existing login file in a temporary session. For Claude or Gemini, check the existing native session. If signed out, choose **Sign in using the browser** and confirm only if replacing the local CLI account is acceptable. The launcher runs the installed native login command and discards its output. Codex account selection requires a separate confirmation. Install a missing CLI first. Browser handoff has only simulated coverage. A login visible only inside another app can be unavailable to the service.

Codex requires a recognized personal plan, explicit ordinary usage permission and an explicit zero credit balance without available or unlimited credits. In the provider billing UI check that automatic reload is off or unavailable. The CLI snapshot does not prove that setting or reserve quota. Gemini requires positive weekly and five-hour percentages in the agy usage table. An exhausted window blocks dispatch even when another window is disabled or positive. A reported reset time never triggers an automatic retry. Claude requires first-party login and disabled extra usage. The service checks reported five-hour and seven-day exhaustion. A rate-limited Claude usage response can reuse a recent successful confirmation for the same credential for up to 15 minutes.

Use **Past synthetic test results** to read existing test receipts without dispatch. On the pilot host each of Claude and Codex identified the pre-insertion regression, accepted the correct post-insertion bound and returned insufficient evidence for a denied comparison. These were individual calls through the synthetic harness. A separate read-only synthetic checkout completed Quality with Codex and Code Review with Claude in two recorded attempts. Both found the pre-insertion regression. The CLI and the configured MCP launcher agreed on the report digest, which remained unchanged after restarting the service. Full native client interaction and live issue implementation remain open.

Start the service before the client. To run the plugin from a checkout, set ENGINEER_FACTORY_HOME to the absolute checkout directory, ENGINEER_FACTORY_DATA to the service's private directory and ENGINEER_FACTORY_PROJECT to one authorized project ID. Launch Claude Code with `claude --plugin-dir ./plugins/engineer-factory`. Use Node 24 on PATH. Never enter a session token in client settings.

For a local stdio client use Node with the absolute path to `factory/operator-mcp.mjs` and the same data directory and project ID in its environment. The desktop connection dialog displays these fields. For a read-only launcher limited to a single activity, set ENGINEER_FACTORY_ACTIVITY to its exact ID alongside the project ID. This filters listing, progress and report requests and disables all operator dialogs even with --interactive. A separate local launcher was verified with a live private review. The operator saw only the selected activity in OpenBot. Completion, verdict and the first 12 digest characters returned by the private client matched the CLI. Only connect clients approved to receive that project's review content. Reports can contain proprietary evidence. The size limit and known credential checks cannot detect every sensitive string.

* The default tools are factory_activities, factory_progress and factory_report. A null report means no review is available.
* In interactive mode (`--interactive`), factory_request_review, factory_request_feature and factory_request_settings take no arguments. factory_request_action accepts just an activity ID. The local operator chooses the source, scope and providers, and makes decisions in separate dialogs. Closing a dialog can leave a draft or an already prepared workspace. Check progress before retrying.
* Choose a local checkout or GitHub PR for Quality and Code Review. For an implementation, select a local goal or Jira/Linear link and confirm the base and new branch. Reopen the activity to inspect the plan, decide proposals and read the report. Stop at human review. Imported sources need existing authorized connections.
* The plugin enables interactive mode. Clients without a trusted local display should omit that argument. No tool accepts shell commands, plan approvals, cleanup authorization or publication decisions. Reconnect after updating a client that caches the tool list.

## Discovery before planning

When a feature pauses for questions in discovery, reopen it and record each operator decision separately. The dialog checks the current task digest. Saving an answer does not dispatch a model. When all questions are resolved, reopen the activity to inspect the answers and prepare a plan draft. Start that draft separately after checking the selected provider and remaining limits. This path allows one discovery call and one planning call without repeating discovery. A conditional plan can document missing external evidence. An answer that defers validation is not proof of compatibility and does not approve implementation.

A live private pilot completed discovery and recorded operator decisions. The plan failed step validation. The earlier build did not retain the rejected response, so the exact invalid field remains unknown. New step errors identify the step and missing field or candidate position. A fixture confirmed the rejected structured output is kept in private task history without adding write authority or dispatching a retry. This fix has not been retested with a live model.

For a failed feature plan, reopen the activity and review the cumulative token threshold, runner change, current provider and limits. This action is available only before any proposal or plan exists and with no open discovery questions. The prepared draft retains the same activity and answers. Starting it requires a second decision. An in-flight request can exceed the token threshold. A rejected output never authorizes an edit. A standalone fixture checks stale limits, changed files, runtime changes and explicit dispatch.

## Split delivery

When a feature requests a split decision, reopen the activity and choose a concurrency limit between 1 and 20. Check the branch, owned paths, dependencies and stage providers before confirming. The service also enforces its global concurrency ceiling. Child activities start with automatic proposal approval disabled. Each has its own copy of the displayed limits. There is no combined monetary limit.

Reopen the coordinator to check missing prerequisites and preview the exact integration contents. A child closed by an approved local commit must have a matching completed delivery receipt and HEAD. Ordinary closure does not fulfill the dependency. Conflicting reconstructions stop before application. The integration activity follows the review path with project checks and requires a separate human decision. The standalone split tests use synthetic repositories and simulated model transitions.

For new joins and final aggregates with configured offline recipes, run **Verify a clean copy offline** on the reviewed changes before planning commits. Commit planning requires successful checks for the current recipes and content. A replacement report invalidates a pending commit decision. The coordinator checks the content again after commit. Networked checks and CI remain separate.

## Evidence and limits

Desktop tasks can pause before the next model call when counted tokens reach a finite ceiling or attempts reach their limit. An in-flight call can exceed a finite token limit. Choose **No activity token limit** for a draft, or save it under **Budget defaults for new activities** and inherit it. The activity still records available usage and keeps unknown usage visible. The token setting removes token warnings and stops. Attempt, provider call, correction round, time, service-wide daily and subscription constraints still apply. Raising or removing a limit requires confirmation and leaves resumption as a separate action. Check subscription terms and available quota before starting.

Open **Local settings → Daily stage call limit** to cap stage dispatches across projects sharing this service directory. The default is unlimited. The counter starts with this release and includes unsuccessful dispatches. It resets at midnight UTC. Increasing or removing the limit requires reviewing the current count and confirming the change. Resume paused activities explicitly. Separate service directories, ad hoc model operations, native client requests and account charges are outside this counter.

Choose **Limit calls per provider and choose flow** when selecting a provider to set a per-activity cap of 1–50 stage calls per provider. Each dispatch reserves a slot even when interrupted or malformed. The desktop disables automatic format repair for capped runs. If enabled through the API, repair calls also count. Under this option optional decision calls and automatic test triage are skipped. It does not count CLI-internal requests or measure account charges.

Codex PR reviews include a bounded, filtered diff. The evidence server declares read-only MCP tools. If reads are denied, report any unverified paths as gaps. Codex stage runs use an isolated home, a filtered environment and a read-only evidence server. Shell tools, plugins and external app access are disabled. The fixture checks credential file exclusions and stripped SSH, GitHub and API variables. These controls do not constitute OS-level separation of publisher and executor accounts.

History reads journal frames without contacting a provider. A SHA-256 chain checks ordering and content across linked records. For new events, a separate journal head records the last sequence and digest. Replay and admission compare the current file against that head to catch lost final entries. A crash between writes can require manual reconciliation. Older events remain readable. This is unsigned and cannot detect coordinated rewriting of both records. Missing frames, mismatched records or uncertain proposal application require inspection. This view does not restore missing files or grant permission to resume.

**Restore missing activity record** in local settings is a separate operation. New non-delegated interrupted, completed and manual-review records retain a separate private snapshot in task-archives. Older link-only checkpoints remain readable. The final journal event binds its digest. A subsequent task update invalidates both copies. Recovery requires the original project, instructions, checkout, journal head and matching proposal receipts. The operator reviews the state and confirms the exact digest. An existing record cannot be overwritten. No model call, file application or restart follows recovery. Recovery can survive loss of the task file and its hard link together. It still needs a filesystem with exclusive hard-link creation. It cannot replace an existing damaged record, recover a lost volume or reconstruct missing journal events. Earlier activities have no retroactive checkpoints.

The maintenance dialog starts with a dry run. Choose **Close without removing anything** to leave it there. Removing a worktree requires a specific eligible path and a second confirmation. The service rechecks the displayed inventory. It retains the branch and preserves recovery items. Do not add multi-link allocations across directories. A same-device dependency rename releases zero dependency bytes. Total filesystem space released remains unknown. Visible Linux process working directories provide an extra veto and cannot identify all open files.

**Compress or restore recovered dependencies** is a separate local decision. After moving a worktree, choose **Preview compression**, or use project settings later. Review the selected recovery ID, paths and allocated bytes. GNU tar and zstd are required. Only unchanged ignored `node_modules` trees of at least 1 MiB without allocated multi-link files are eligible. The original metadata and the current manifest are checked even for legacy records that predate manifest hashes. A compressed copy preserves manual edits. The tool compares the archive to disk, rechecks metadata and persists the archive hash and receipt before retiring the original tree. A failed check keeps the source or its named staging directory. In an interrupted recovery leave any temporary paths in place and inspect the receipt before retrying. Unknown files and shared stores stay in place.

The local CLI accepts JSON files. Use `factory.archive-list` with `projectId`, then `factory.archive-preview` with that project and an optional `recoveryId`. Only after local approval pass the reviewed preview with `confirm` set to true to `factory.archive-apply`. Each candidate is rechecked, so inspect both `packed` and `blocked` when a batch finishes. For `factory.archive-restore`, supply the project ID, recovery ID and relative path, then confirm the returned SHA-256 in a separate request. The result is extracted to a new private folder. The archive stays intact. Observed filesystem deltas include other processes, so do not sum them across concurrent operations. No remote approval tool or automatic expiry is enabled.

**Delete recovered Python cache** lists completed recoveries with a bound manifest in the selected project. Only ignored, single-link, unchanged CPython bytecode candidates under __pycache__ with a matching name and header are offered. The confirmation covers one file. Any change to the candidate inventory invalidates the selection. Python sources, dependency trees, package stores and unrecognized files are never offered. Allocated bytes do not guarantee the same amount of free space after unlinking.

Run `bash scripts/verify-recovery-space.sh` with the checkout outside /tmp. The probe creates a synthetic Git worktree on a private tmpfs and exercises normal recovery. The two 4 MiB fixtures retain their original inodes after the move. Only the test then discards its generated files. The shared link released 0 bytes while the exclusive file released 4,194,304 bytes. This does not predict allocation on a compressed or copy-on-write volume.

In **Local settings**, choose **Configure offline checks**. Select a mode and enter the executable and one argument per line. Review the timeout, optional filter and prerequisites. Confirm the displayed change to save it without running code. An outdated project revision requires a fresh preview. Isolated tests apply before review for new workspace activities. Independent verification uses the current project recipes. Type and OpenAPI checks do not become pre-review tests.

Select **Check test isolation** in the launcher before relying on offline gates. This basic probe cannot verify every mount or dependency. On Ubuntu 24.04 with restricted user namespaces, the installed launcher offers an optional administrator action. Review the scope before accepting. It installs an AppArmor exception for the root-owned copy of Bubblewrap at /opt/engineer-factory/libexec/bwrap. Any local user able to run that binary can use the exception. The system binary and global restriction are unchanged. Package triggers refresh the copy after Bubblewrap updates. Removal deletes the copy and the unmodified profile. If unavailable, checks remain blocked.

After human review is reached, **Prepare verifier dependencies** shows a separate networked installation with lifecycle scripts disabled. Recheck the lockfile and manager before approving. The private artifact tree is hashed and mounted read-only. Run `node scripts/verify-npm-fixture.mjs` separately on a supported host with Node 24 and bundled npm to exercise real public dependency installation followed by offline gates.

For a finished implementation, choose independent verification to inspect a manifest digest, HEAD, baseline, selected recipes and missing checks. Confirm the preview to copy tracked files and non-ignored additions without Git metadata. The verifier refuses symlinks, protected paths and oversized snapshots. It runs eligible commands in Bubblewrap with no host network and a read-only source copy. The last report is historical evidence for its displayed inputs. A passing command alone does not satisfy all project gates.

## Packaging and validation

Stable packages target native Ubuntu Desktop 24.04 and newer, including 26.04, on amd64 and arm64. Check the target with `dpkg --print-architecture`. On the [latest stable release page](https://github.com/ayrtonmsa/engineer-factory/releases/latest), confirm the intended version and download `engineer-factory_<version>_amd64.deb` or `engineer-factory_<version>_arm64.deb` and `SHA256SUMS` from that same release. Substitute the version number without the `v` prefix. Wait for the 0.4.4 assets if you intend to install 0.4.4. Stop if the package or checksum is missing, the checksum differs, or the source, version or architecture cannot be verified. The optional experimental assistants are `Factory.exe` for Windows and `Factory.zip` for macOS. The Windows wizard still requires Ubuntu-24.04 on amd64 under WSL 2. The Ubuntu 24.04 AppArmor action retains its original scope.

Follow the [Ubuntu Desktop guide](../README.md#ubuntu-desktop) and use the [first manual upgrade procedure](MULTIPLATFORM.md#first-manual-upgrade-on-native-ubuntu) when migrating from 0.2.0 or if the installed helper rejects a newer native Ubuntu release. Repeat installation, upgrade, backup and recovery checks for each final package and architecture. The earlier pilot observations below apply to the recorded builds. Establish acceptance separately for each release package.

### Historical 0.1.4 installation evidence

Follow the [Ubuntu Desktop guide](../README.md#ubuntu-desktop). In Ubuntu Desktop 24.04.5 live sessions, App Center revision 1390 installed the original 0.1.4 candidate (SHA-256 prefix 40495d50) from a local file. During upgrade it displayed Installed for that file while dpkg still reported 0.1.3. GDebi completed the authenticated upgrade and preserved the synthetic project, original MCP launcher and mixed routing. The VMs used preloaded dependencies. A fresh OpenBot profile required its online account service. Repeat validation for each new digest.

### Release build and validation procedure

The commands below use the 0.4.4 amd64 package as an example. Use the filename for the candidate you built.

Install appstream, desktop-file-utils and Python 3 for check-package.sh. Use EF_OUTPUT_DIR to separate candidate artifacts. Local builds record localCandidate in build-info.json. Reusing offline dependencies requires EF_LOCAL_CANDIDATE=1. Release builds require a clean revision and fresh lockfile installation. CI checks the recorded revision and rejects local candidates. The desktop icon and AppStream metadata describe the installed application. A local package can still appear as unverified in App Center.

Use a clean revision for release builds. A local candidate can be built with `EF_LOCAL_CANDIDATE=1`. The build includes non-ignored files from the approved source directories, records the base revision and dirty status in `build-info.json`, and refuses to overwrite an existing package. Review new paths before packaging. For local offline validation only, `EF_OFFLINE_013=1` reuses runtime dependencies from the hash-pinned 0.1.3 package after comparing npm lock graphs. A clean release build uses npm ci. Run `bash packaging/ubuntu/check-package.sh dist/engineer-factory_0.4.4_amd64.deb` to compare the extracted source and exercise the independent snapshot before installing. For arm64, use a matching native runtime and the arm64 package. Check the prerequisites of each validation environment separately.

A 0.1.3 service cannot report the newer idle check. Stop that service after finishing work before opening 0.1.4. Newer launchers offer a confirmed restart only for an idle service with no enabled Jira policy. Check existing MCP connections after an upgrade and repair old launchers through the desktop menu. A new operator must still validate first login and clean single-provider onboarding on Ubuntu Desktop.

Build on Ubuntu with matching amd64 or arm64 tools, GNU tar, zstd, Git, Node 24 including its license file and bundled npm under lib/node_modules/npm and dpkg-deb. The following commands illustrate amd64 validation. Run `bash packaging/ubuntu/build.sh`, then `bash packaging/ubuntu/smoke.sh dist/engineer-factory_0.4.4_amd64.deb`. The smoke check extracts the package, starts a loopback service, checks the sample preview, saves a selection via a JSON file, restarts and reads it back. It does not install the package, invoke providers or test the graphical path. For a fresh apt installation test, run `bash packaging/ubuntu/cold-install.sh dist/engineer-factory_0.4.4_amd64.deb` with Docker and network access. The disposable container receives the package through stdin and checks the server as a regular user. The launcher requires a graphical user session and systemd user services. A provider installed only through a shell version manager may be absent from the service PATH.

Run `bash packaging/ubuntu/reboot-smoke.sh dist/engineer-factory_0.4.4_amd64.deb` on a host with Docker, KVM and QEMU. The script builds an Ubuntu 24.04 root filesystem and boots an offline guest. The first Xvfb session uses the packaged launcher to register an example. After a guest OS reboot, the SDK starts the same MCP command before any Factory UI. The test compares the project ID and file hashes, checks skills, cancels a local dialog, and verifies the user service. No host reboot or account login is involved.

Run `bash packaging/ubuntu/roles-smoke.sh dist/engineer-factory_0.4.4_amd64.deb` to check the extracted package in an offline container with three disposable Linux accounts. It exercises the packaged executor environment, private home permissions, a read-only handoff, syntax validation and rejection of a changed file by checksum. The test never publishes or provisions accounts on the host. A normal desktop installation still runs as the desktop user.

Run `bash packaging/ubuntu/gui-smoke.sh dist/engineer-factory_0.4.4_amd64.deb` for a fresh Ubuntu guest with Xvfb. It starts the installed service as an unprivileged user, navigates the desktop subscription selector and cancels at the final confirmation for each provider. No host home directory or display is mounted. This checks the UI paths without contacting a provider. It does not prove that an account can sign in or that any external CLI is installed.

### Historical pilot results

| Component | Pilot evidence |
| --- | --- |
| Ubuntu 26.04 amd64, Node 24.22.1 | Build and extracted service smoke test. Real npm 12.2.3 preparation and offline ESLint 9.39.1, Node and TypeScript 5.9.3 passed. |
| Ubuntu 24.04 amd64 container | Fresh package installation with apt dependencies and unprivileged service startup. A separate Xvfb run opened and cancelled the real Zenity login confirmation for each of the three provider choices. No login, user systemd boot or provider call was tested in the container. |
| Ubuntu 24.04.5 amd64 VM | GDebi installed the package on a virtual X display. The desktop entry started the user service and opened the Portuguese picker. The installer ran with administrative rights in the guest. First login and interactive privilege elevation remain untested. The initial probe failed. After explicit activation as administrator in a separate VM run, five focused tests and real npm preparation with offline ESLint, Node and TypeScript passed. The system binary stayed restricted. Package upgrade retained the working probe. The graphical Codex login menu opened. Package removal deleted the private binary and profile. |
| Claude Code 2.1.346 | Plugin loaded locally. Service ready with personal login and extra usage disabled. Three live synthetic results matched expectations. |
| OpenBot 0.89.0 | Desktop startup checked. The operator confirmed the in-app connection test, six activities (four completed and two drafts) and individual progress for one completed activity. IDs, status and stage matched the service records. The operator also retrieved the synthetic Claude report through factory_report. Completion, verdict and the first 12 digest characters matched the CLI. The configured stdio launcher exposed seven tools and read the same completed review as the CLI. One factory_request_review returned a closed dialog. The six IDs, stages, statuses and attempt counts were unchanged. Reaching the final preview and completing an approved start from OpenBot remain unverified. |
| Codex CLI 0.177.1 | Service ready after local account selection. Included usage allowed, credits unavailable and balance zero at test time. Three live synthetic results matched expectations. |
| Gemini via agy 1.5.29 and 1.5.30 | The synthetic regression matched on 1.5.29. Two earlier trials failed and retries were withheld during weekly exhaustion. After both windows showed positive quota, 1.5.30 returned no issue for the correct boundary and insufficient evidence for denied access. |

Three synthetic single-provider reviews completed both Quality and Code Review using existing native sessions. All three flagged the incorrect insertion boundary and left the similar valid comparison alone. Gemini also reported missing tests. After restarting the pilot, the configured MCP launcher returned the same three report digests as the CLI. The three legacy journals replayed consistently without inference. These runs shared one machine with multiple CLIs installed. They do not demonstrate clean single-CLI onboarding.

No mobile, marketplace, remote access, Windows or Docker support is asserted here. End-to-end live issue implementation, a novice desktop journey, separate OS accounts for publication, live parallel delivery, full state restoration and cost enforcement still require dedicated validation. See [LICENSE](../LICENSE) for FSL-1.1-MIT terms.

### Distribution privacy checks

Run these checks from the Engineer Factory repository root. They apply only to Factory distribution. They require no registered project, service account, Git hook or Git configuration change.

#### Before pushing

Use Python 3 and Git with a complete local history. For an existing branch, confirm that the base is the actual previous remote tip and that the selected head is the commit you intend to send. For example, when `origin/main` is current and is the destination branch, run:

```sh
python3 scripts/privacy/check.py source origin/main HEAD
```

The syntax is `source BASE [HEAD]`. The head defaults to `HEAD`. The check visits commits reachable from the head but absent from the base, including merged history. It examines commit metadata, changed names and both sides of each change, including content subsequently deleted. It also checks the complete final tree. Uncommitted work is outside this Git range. Repeat the check for each outgoing ref and after changing the commits.

When `HEAD` is attached to a branch, the check also inspects its full local name under `refs/heads/`. A detached `HEAD` or an explicit commit ID supplies no branch name. To check another local branch, pass its full ref as the head argument, for example `refs/heads/main`.

The local command cannot infer a different destination name from a push refspec. Review the full destination ref against the privacy rules and local deny terms before pushing. If a local branch with that exact name points to the outgoing commit, also run `source` with its full ref as the head argument and the verified previous tip of the destination as the base. Repeat the review if the destination changes.

For a new ref or when no previous tip can be established, check the entire reachable history:

```sh
python3 scripts/privacy/check.py source - HEAD
```

For each outgoing tag, pass its full local ref as the second argument to `source`. For example, check a new tag named `release-example` with the following command.

```sh
python3 scripts/privacy/check.py source - refs/tags/release-example
```

For an existing tag, replace `-` with its verified previous remote tip. Selecting `HEAD` or the target commit alone skips the tag name and annotation. The checker inspects the supplied ref name and follows up to 16 annotated tag objects, checking each annotation and tagger identity before scanning the commit history and final tree. Lightweight tags have no annotation. A chain deeper than 16 levels or a target that does not resolve to a commit causes refusal. Repeat the check if the tag changes, even when it still points to the same commit.

For a tag push, the `Validate` workflow checks out the commit with full history and fetches the exact remote tag ref separately into `refs/factory/event-tag`. The privacy step receives that ref as `FACTORY_EVENT_TAG`. An annotated push can carry the tag object ID in the event's `after` while `GITHUB_SHA` and `HEAD` identify the peeled commit. Checkout can also replace the local tag with that commit. The preserved object must equal `after`, and the local tag must identify either that object or the checked-out commit. For a lightweight tag the original object is the commit itself.

The checker verifies the outer tag name, annotation chain, tagger metadata, peeled commit, full reachable history and final tree. Replacing a lightweight tag with an annotation at the same commit still changes the event identity. Missing objects, inconsistent refs, unsafe metadata or secret findings stop verification. Investigate the original event and preserved ref before retrying. Substituting the peeled commit for missing annotation evidence loses the original identity. Branch pushes and pull requests retain their own event and history checks.

The checker validates email addresses in Git author, committer and tagger headers. Commit authors and committers can use their own email address, so contributors keep their attribution. Contributors who prefer not to publish it can use their GitHub `noreply` address. Machine-local addresses are refused, such as a single-label hostname or a domain ending in `.local`, `.internal` or `.lan`.

Tagger headers, commit messages, names and file contents are stricter. They accept only `git@github.com`, `noreply@github.com` and addresses under `users.noreply.github.com`, `example.invalid`, `example.com`, `example.org` or `example.test`. Address comparisons are case-insensitive. Any other address causes a `private-identifier` refusal.

A new ref can fail even when its final tree is clean. Earlier commits may contain personal email addresses in their messages or tags, or older media versions whose hashes no longer match the current policy. For an existing ref, use its verified previous remote tip as the base.

Shallow or grafted history, unavailable objects, unsupported entries and exceeded limits cause refusal. A range can contain at most 10,000 commits. Individual source blobs are limited to 64 MiB. Do not shorten the range to bypass a refusal. Resolve the missing evidence or review the affected history before pushing.

The scanner looks for sensitive filenames, recognizable credentials, personal paths, private endpoints and identifiers. It detects HTTP Basic credentials in `Authorization` and `Proxy-Authorization` headers in scanned files and commit messages. A reference to the authentication scheme alone is allowed. The scanner also checks assignments to known authentication variables such as `JIRA_TOKEN`, `CODEX_API_KEY` and `OPENAI_API_KEY`. In plain text assignments and JSON fields, it looks for opaque values of at least 12 characters in recognized authentication fields such as `refresh_token`, `idToken` and `authToken`. Quoted values can include punctuation. Unquoted values must match the recognized character set and delimiters. For a `credential` refusal, inspect assignments, authentication headers, copied commands and URLs locally.

For a `private-reference` refusal, inspect connection URLs for embedded user information, recognized private IP addresses and internal hostnames. The destination check applies across URL schemes, including PostgreSQL and Redis, even when the URL contains no credentials. Also check personal paths and private identifiers.

The rule for credential options such as `--token` and `--password` and URL parameters such as `key` and `auth` requires a value beginning with at least eight consecutive characters from the recognized character set after an optional opening quote. It covers options separated from their values by spaces, tabs, `=` or `:` and parameters introduced by `?`, `&` or `#`. Shorter values or values in other formats can escape this rule. Use `FACTORY_PRIVACY_DENY_FILE` as described below to supplement the built-in checks with known private terms.

Pattern matching can miss unfamiliar or encoded values and can flag legitimate examples. Review the changes manually as well. A successful check covers the selected Git objects only. The local command is opt-in and does not intercept a push.

#### Private terms and media review

Optionally set `FACTORY_PRIVACY_DENY_FILE` in the local process environment to the canonical absolute path of a regular UTF-8 file outside the checkout. Keep it private and out of Git, build inputs and CI logs. Use one literal term per line. Blank lines are ignored, surrounding whitespace is removed and matching is case-insensitive. The file must contain 1–512 terms of 2–256 characters after normalization and occupy at most 65,536 bytes. Unset the variable to use only the built-in rules. Never include actual deny terms in shared examples or failure reports.

`scripts/privacy/reviewed-media.json` maps repository-relative paths to SHA-256 hashes for PNG, WebP, GIF, MP4 and SVG files. The policy in the checkout must match `HEAD`. A new path or a change to the bytes requires review. Inspect the visual content, including animation frames, and examine metadata for private information. Remove sensitive material, calculate the SHA-256 of the final bytes and submit the exact path and hash for human review with the asset. Never regenerate the entire list merely to make a check pass.

For MP4 files, the checker reads supported metadata containers and checks decoded text against the privacy rules, including short local deny terms. It accepts UTF-8 and UTF-16 text in supported `ilst` data fields and UTF-8 in supported QuickTime user data and handler names. Each text value is limited to 1 MiB. The parser visits at most 100,000 boxes. Unsupported metadata representations or invalid text encodings can cause `unsupported-media-metadata` even when the file matches its approved hash.

The checker applies format-specific metadata checks and scans SVG text. It does not perform OCR or interpret every frame. The initial 15-entry inventory includes sampled animations and still requires human review. Historical versions must also satisfy the current policy. A single path can have only one approved hash, so a range containing different versions at that path can fail even after the final version has been reviewed. Stop for review in that case.

#### Source archives

Check a source tarball against the exact Git revision and archive prefix used to produce it. For an existing archive made with `git archive --format=tar --prefix=source/ HEAD`, run:

```sh
python3 scripts/privacy/check.py tar HEAD source.tar source/
```

Omit the last argument for an archive without a prefix. A supplied prefix must end in `/`. The tar bytes must match Git's output exactly, including headers and padding. Each exported regular file must also retain the exact bytes of its corresponding Git blob. The checker compares their SHA-256 hashes after removing the archive prefix from the member path. An `export-subst` expansion that changes file content fails this check even when the archive matches a fresh `git archive` of the same revision. A single gzip stream with no optional header flags is also accepted. The input and decoded tar are each limited to 512 MiB. Repacked archives, extra members, trailing data and incompatible compression metadata can cause refusal. Check the outgoing history separately.

#### CI and installer provenance

For 0.2.0, independently compare the standalone release tree with the reviewed tree before tagging. Audit the release revision and its full reachable history separately. Identical source trees do not establish identical history or transferable distribution receipts. Keep the Debian release checksums separate from the per-architecture host upload inventories below.

GitHub Actions checks occur after Git has received the commits. Run the local check before sharing sensitive work. For distribution, require the following sequence in `.github/workflows/validate.yml` and confirm it for both architectures before authorizing an upload.

1. Use a full-history checkout and run `python3 scripts/privacy/check.py ci` before dependency installation and tests. The command reads the GitHub push or pull request event and checks its identity against the checkout. A new push ref uses the full reachable history.
2. On a clean hosted Ubuntu runner, set `ARCH` to `amd64` or `arm64` for the job. Require `GITHUB_SHA` to match `HEAD` and a canonical, absolute `RUNNER_TEMP` directory outside the checkout. Run `python3 scripts/privacy/check.py clean "$ARCH"` before building. Start without `dist` or previous receipts. Use the packaging prerequisites above, `dpkg-deb` and the platform producer tools.
3. Immediately after the Ubuntu producer succeeds, run `python3 scripts/privacy/check.py record-deb "$ARCH"` in the same step. Keep the existing `check-package.sh`, smoke and cold-install checks. Run `bash packaging/ubuntu/upgrade-smoke.sh "$deb" "$deb"` with the same candidate in the existing Ubuntu job for a synthetic upgrade. See [Validation](VALIDATION.md#disposable-ubuntu-installation-and-upgrade) for the separate two-version check. Obtain the verified Debian SHA-256 with `python3 scripts/privacy/check.py guest "$ARCH"` and pass it to the appropriate host producer.
4. Immediately after the host producer succeeds, run `python3 scripts/privacy/check.py record-host "$ARCH"` in the same step. Generate `SHA256SUMS` in `dist/host` for the single expected installer. Keep both receipts in `RUNNER_TEMP` and outside the upload directory.
5. Run `python3 scripts/privacy/check.py verify "$ARCH"` immediately before upload. Require success. For the host artifact, upload only `dist/host/`. Its complete contents must be `Factory.exe` on amd64 or `Factory.zip` on arm64, plus `SHA256SUMS` containing the lowercase SHA-256, two spaces, the installer filename and a final newline. Stop on any missing check, failed command, changed input or receipt mismatch.

Verification matches the Debian identity, control files, build metadata, selected Git sources, `self-source.json` and actual package members. It checks the nine expected macOS ZIP entries and the embedded Debian digest. Windows verification relies on `packaging/windows/build.sh` extracting and comparing the NSIS payload before returning successfully. The final gate checks the executable signature prefix and recorded digest. It does not independently extract NSIS again. The receipts bind the revision, architecture, version and artifact hashes so that replacing an artifact and recalculating `SHA256SUMS` alone cannot satisfy the check.

This procedure assumes clean trusted runners, official Node setup, fresh locked `npm ci --ignore-scripts` dependencies, trusted packaging tools and reviewed producer scripts. Known runtime and vendor components and generated host resources rely on that provenance. The checks do not authenticate a publisher, establish reproducible builds, independently audit third-party binaries or protect against a compromised runner or producer.

#### Independent release evidence

For tag pushes, the privacy step supplies the original tag object to the Ubuntu verification jobs through `FACTORY_TAG_OBJECT`. After verifying the producer receipts, each architecture writes `factory-release-<arch>.json` in `RUNNER_TEMP`. The workflow uploads this separately from `dist/host/`. The configured retention is 90 days for each proof and one day for each `host-<arch>` artifact. Check actual availability and expiry before relying on either.

The proof artifact name carries the run attempt, architecture, Debian and host sizes and SHA-256 values, and a fingerprint of the producer record. The record binds the repository, workflow, run, attempt, tag ref, original object, peeled commit, tree, version and both installer identities. The auditor reconstructs the record from public Actions metadata and verifies its fingerprint. It does not need to download the private contents of an Actions archive.

#### Read-only release audit

From a checkout containing the reviewed commit, use Node.js 24+ and public network access to GitHub. The auditor targets `ayrtonmsa/engineer-factory`. Supply the numeric three-part version without `v`, the full lowercase 40-character SHA of the locally reviewed commit and the numeric Actions run ID for the tag push. Set `VERSION`, `REVIEWED_SHA` and `RUN_ID` to those verified values. Choose one invocation matching the exact published inventory.

```sh
node scripts/verify-release.mjs "$VERSION" "$REVIEWED_SHA" "$RUN_ID"
node scripts/verify-release.mjs "$VERSION" "$REVIEWED_SHA" "$RUN_ID" Factory.exe Factory.zip
```

The first form expects `engineer-factory_<version>_amd64.deb`, `engineer-factory_<version>_arm64.deb` and `SHA256SUMS`. Append `Factory.exe`, `Factory.zip` or both exactly once when distributed. Extra assets cause a mismatch. The release checksum file must contain exactly one line per selected installer with its lowercase SHA-256, two spaces and filename. Keep the host upload checksum files separate from this release-wide inventory.

Use the successful tag push run for `v<version>`. A standalone release snapshot may have a different commit from reviewed main when their trees match. The original tag object, peeled release commit, manifest version and CI run must still agree. The auditor requires the current attempt's five successful jobs, including standalone privacy, both Ubuntu verification and proof retention steps, Windows unattended-install refusal and macOS image and dialog checks. It requires a current, unexpired proof for each architecture even for a Debian-only release.

The auditor compares release metadata, downloaded sizes and SHA-256 values, independently recorded producer evidence and `SHA256SUMS`. It rechecks the tag, run, release, assets and proof inventory for changes during verification. It uses public reads without login credentials or publishing permissions. It cannot publish a release or authorize delivery.

| JSON `status` | Exit code | Operator action |
| --- | --- | --- |
| `verified` | 0 | Record the returned tag identity, tree, run, attempt and installer digests with the reviewed revision. Continue human review. |
| `mismatch` | 1 | Stop and investigate the returned `reason`, including identity, inventory, checksum or evidence changes. |
| `inconclusive` | 2 | Record the missing proof or access limitation. Check the local revision, public metadata, asset availability and proof expiry. Repeat only when the required evidence is available. |

Only `verified` establishes correspondence for the inspected inputs. A release predating independent receipts can remain inconclusive. Recalculating checksums from the release alone cannot replace missing CI evidence. Keep historical releases unchanged.

#### Handling refusals

A nonzero exit blocks distribution. Use the reported category to investigate locally.

For `sensitive-file`, inspect each component of the source path. Protected names are matched case-insensitively at any directory depth, even when the file contents are harmless. These include names beginning with `.env`, the `credential`, `credentials`, `secret` and `secrets` families with an optional leading dot and optional extensions, and exact names such as `config.toml`, `hosts.yml`, `auth.json` and `session.json`. Keep private configuration out of the distribution. For a genuinely public template, review its contents and use a descriptive name such as `config.toml.example` or `hosts.yml.example`. Recheck the full outgoing range. Renaming a file in the final tree does not remove its earlier versions from history.

For `private-identifier`, inspect the outgoing commit and tag identities as well as the scanned text locally. Verify that each address is permitted before retrying. For `unsupported-media-metadata`, inspect the MP4 metadata locally and remove or convert unsupported fields. Review the resulting file and submit its new hash for human approval if its bytes change. For `media-policy-drift`, check the policy against `HEAD`. For `archive-mismatch`, confirm the revision, prefix and original Git archive bytes. For `archive-content`, compare the exported files with their original Git blobs locally and inspect `.gitattributes` for `export-subst`. Resolve any content transformation before regenerating and checking the archive. For receipt or inventory failures, investigate the producer outputs and restart from a clean trusted build. Do not create replacement receipts for unexplained artifacts. Share only the refusal category and safe revision evidence. Keep matched values, private filenames and raw tool output out of reports. If a credential has already been exposed, follow the applicable incident response procedure.

Run `node --test tests/distribution-privacy.test.mjs` for the synthetic regression cases in an authorized validation environment. Confirm real clean builds and refusal before upload on both architectures separately.

## Pilot acceptance sequence

1. Run the standalone suite and the optional npm fixture. Confirm the combined offline check ran, since a blocked sandbox can pass a refusal test without executing the gate. Compare the generated operation inventory with the checked-in document.
2. Build a fresh package and run the extraction, roles, cold-install and GUI scripts above. Keep the package hash with the results. Isolated test accounts do not enable multi-user publishing on the host.
3. Use separate fresh Ubuntu Desktop sessions for single-provider onboarding. Start the timer when opening the package. Record installation prompts, account selection, project selection, flow confirmation, time to the first report, total clicks, errors and assistance. Stop before any overage prompt. Do not copy credentials or change sandbox policy to obtain a pass.
4. From a scoped client request a review of the private example. Check scope, provider and limits in the local dialog. Only the operator can approve the start. Close the requesting client, follow progress elsewhere and compare the report digest. Never test publication as part of this exercise.
5. For a live split run, inspect the decomposition and concurrency limit before authorizing the destinations. Review each child and the aggregate independently. Require a human decision for every plan, application and local delivery. Preserve failed checks, conflicts and unavailable evidence in the report.

## Jira automation

Use **Local settings → Connect GitHub or Jira** or the administrative tool `factory_configure` with `section=connections`. Select the local GitHub CLI identity or use the separate Factory login. Select Jira Cloud and complete browser authorization, then choose the site and inspect JQL availability. Check the selected GitHub identity and repository on the policy preview. The Ubuntu package requires gh and xdg-utils. The signed-in account must have push permission. The publisher uses HTTPS with the selected gh session, including when the confirmed origin uses SSH.

An approved policy binds the GitHub account ID, repository ID and original push URL. Changes require a new preview. After hooks, the committed paths, executable bits, Git blobs and single parent must match the independent snapshot. The remote base must match and the feature branch must be absent before the push. A changed commit requires a new review and verification. For a draft created without final confirmation, use **Check draft on GitHub** on the stopped policy. This reads the recorded PR number and updates local evidence without repeating publication or restarting the policy. If the creation response never arrived, inspect GitHub manually.

Use **Recover interrupted moves** to inspect and restore dependencies left in recovery after a failed worktree removal. A changed checkout, occupied path or mismatched identity blocks the move. Preserve both copies for manual review if automatic restoration is unavailable.

An operator can authorize one link or a bounded queue for one project. The service polls enabled policies every 15 seconds while running. Queue searches use up to 50 results every five minutes, oldest first. Only Jira issues matching the exact site, key prefix, assignee account ID and To Do category qualify. One policy accepts 1–10 issues sequentially within 24 hours. An issue URL is reserved once per local project, including interrupted attempts. Use the existing activity for recovery.

The confirmation binds the local base branch and SHA, instructions, project configuration, Jira connection, chosen provider and exact allowed files or directory prefixes ending in a slash. No wildcards. Use the narrowest practical scope. Review the provider account and repository hooks before granting authority. The configured provider receives issue and project context. The path list limits edits, not reads. Each activity permits 12 stage calls with no automatic format repair, a 30-minute stage timeout and a one-million adjusted token threshold between calls. The service-wide daily limit also applies.

**Human review** stops before local delivery. **Draft PR** requires a matching GitHub origin and an isolated test recipe. Configure Git identity, GitHub access, offline checks and verifier dependencies first. The service checks Quality and Review, runs independent gates, binds the delivery to the reviewed content and creates one feature branch and draft PR. The publisher checks the open draft via `gh pr list` for an existing PR or `gh pr view` after creation. A ready PR, fork, mismatched destination, SHA, title or body, or an unavailable confirmation stops the policy for manual reconciliation. Use `factory_policies` to see `manual_review_required` or the verified URL and verification time. Verification is a snapshot. There is no merge or Jira transition. An interrupted delivery may already have a commit or remote branch. Inspect its recorded IDs manually. Never rerun it blindly.

A product question, unsupported scope, deletion, changed issue, unavailable provider, failed check or changed policy input stops automatic decisions. Disable the policy to prevent further automation. An already running activity may continue to its next decision point. Use the activity stop command to interrupt it. Tests use synthetic issue and provider responses, a disposable checkout and simulated push and PR responses. They do not establish live Jira or GitHub permissions.

## Installed source and skill check

The package carries a SHA-256 manifest of source files, tests and skills without installed dependencies, private state or credentials. First user startup creates a dedicated private Git repository with a local baseline and no remote. The regular launcher runs the service from the package. Editing the project does not patch the running service. Upgrades leave an existing project intact and flag a different source manifest. A custom source service can opt in with ENGINEER_FACTORY_REGISTER_SELF=1. Keep dedicated issue and PR services scoped to the selected project.
