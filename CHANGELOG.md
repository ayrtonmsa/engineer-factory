# Engineer Factory changelog

## Unreleased

## 0.4.7

- Keep reservations and causal history visible across restarts. Distinguish a queued checkpoint from a dispatch with an unknown outcome. Allow a local first approval of an unchanged pending plan across a runner upgrade.
- Verify test-only Simplify proposals using a bound isolated recipe. Preserve Quality and Review. Hold ambiguous recurrence, stale evidence and changes outside the approved scope.
- Recover eligible mobile decisions with fresh confirmation and reconcile recorded outcomes before a retry. Keep structural exceptions and budget changes under local control.
- Verify plugin version evidence against its exact manifest. Distinguish synthetic package checks from an upgrade between two builds.

- Warn when the open activity list changes between pages. CLI and MCP clients can compare `listDigest` across pages.
- Recognize activity work committed, pushed or merged outside Factory through the dashboard, administrative MCP and CLI using read-only Git and GitHub evidence. Check open activities on demand, review delivery states and confirm a reversible batch closure with explicit selection. Factory rechecks the evidence and blocks closure when local work is at risk. MCP closure requires local desktop confirmation.
- Corrected the delivery state for a clean activity without applied proposals on an already pushed shared branch without a pull request. It now reports `no_changes` with `no_reviewed_content` and remains ineligible for closure.

## 0.4.6

- Added `read_batch` to the read-only checkout tools so an agent can request up to eight known file ranges or literal searches in one bounded call. Each item passes the same access checks as a single read.
- Added read activity totals per recorded stage to `task.inspect` and `task.report`.
- Split the assistant test suite into files that run in parallel, with the same tests.
- Accept contributors' own email addresses as commit author and committer in the distribution privacy check. Files, messages and tags keep the stricter rule.

## 0.4.5 · Local candidate

- Investigate, reuse or record evidence for one open planning question through MCP, with a separate confirmation for each action.
- Change the planner route while questions are pending, and prepare a safe retry for a plan rejected only for its documentation impact classification.
- Extend remote decisions for trusted MCP forms, with capability discovery and a `remoteOnly` option for commit and cleanup confirmations.
- Apply the approved activity time limit to Claude Code and Gemini stages instead of a fixed adapter limit.
- Report clearer Gemini failures for usage limits, missing login and timeouts.
- Page large MCP activity and inbox responses.

## 0.4.4

- Added mobile confirmation choices with editable reasons and guidance for fresh decisions after cancellation.
- Added activity forecasts, confirmed profile drafts, scoped shared decisions, and agent opinions at handoff.
- Added documentation-only reservations for exact guides named in a Full Auto policy.
- Included the 0.4.3 prevention history, effective limits and handoff fixes.
- Fixed the Ubuntu upgrade smoke test so archive extraction inside the container no longer restores the owners recorded in the tar archive (`tar --no-same-owner`).

## 0.4.3 · Local candidate

- Summarize recurring Quality and Code Review findings across rounds at the end of eligible implementation flows, without an extra model call.
- Browse eligible past activities by project and preview prevention recommendations in the dashboard, CLI and MCP.
- Confirm a separate draft for selected documentation, skill or validation script improvements before any file changes.

## 0.4.2 · Local candidate

- Separate project access from optional enrollment and clarify recoverable and invalidated policies.
- Resolve tracking-only activity bases locally and report execution, decisions and subscription blocks separately.
- Keep desktop notification text generic.

- Detect local base branches during setup and require a choice when the result is ambiguous.
- Inspect client permissions and mobile readiness from the project dashboard.
- Preview and authorize persistent Full Auto policies for selected projects in one local decision.
- Enroll eligible future projects under a revocable policy after explicit sharing.

## 0.4.1 · Local candidate

- Allow independent temporary or persistent Full Auto policies per client and project.
- Manage mixed subscription routes from the dashboard and trusted MCP forms.
- Revalidate stored approvals on use and discard stale client selections.

## 0.4.0 · Local candidate

- Add an MCP guide, visual demonstrations and an activity board.
- Support opt-in Full Auto and unlimited activity token budgets.
- Bound Gemini by the Quality deadline and distinguish missing output from invalid data.
- Manage token defaults and Full Auto policies through administrative MCP.
- Preview documentation amendments on mobile and preauthorize selected guides at plan approval.
- Allow persistent mobile trust for selected projects on an existing administrative connection.

## 0.3.2 · Local candidate

- Inherit saved stage routing for grouped PR reviews and expose the selected workers.
- Add locally confirmed commit planning, commit execution and worktree maintenance to MCP.
- Identify local prompts, serialize desktop decisions and simulate local package installs before elevation.

## 0.3.1 · Local candidate

- Preview quota fallbacks and change individual activity stages from administrative MCP, with local or trusted mobile approval and a separate resume decision.

## 0.3.0 · Local candidate

- Reconcile feedback assessment with verified automatic application, grouped decisions, mandatory contract consent and technical reviews.
- Recheck the checkout after remote waits, exclude planned files from independent precedents and guard automatic test triage.
- Preserve test coverage of review-only deletions without requesting lint for an absent file.

## 0.2.5 · Local candidate

- Review proposal groups and finding clusters through local and trusted mobile decisions. Reconcile lost decision receipts without replaying writes.
- Reuse compatible review evidence, track optional improvements and verify applied test fixes before advancing to Quality.

## 0.2.4 · Local candidate

- Replace manual digest entry with explicit mobile confirmation, allow 15 minutes per form and recognize expired prompts without retaining consent.

- Preview lockfile-matched Prettier formatting in the offline lint sandbox and verify proposals with ESLint.
- Support trusted mobile workspace and provider start forms and inherited automatic PR import consent.
- Reference identical PR fix summaries once and show cached storage totals on the dashboard.

## 0.2.3 · Local candidate

- Verify identical backups before reuse, support offline retention and warn on low disk space.
- Pin policy references and read the pull request merge base throughout planning and review.
- Offer a smaller approved test-only PR route, keep verified ESLint fixes per file and support focused offline test setup.
- Expose Codex speed and validation evidence, scoped automatic PR reads and interactive plan revision requests.

## 0.2.2 · Local candidate

- Read verified development configuration during planning, freeze referenced instruction guides and allow trusted forms to answer planner questions and reopen timed-out drafts.

- Allow a fast-forward of the target branch for imported PR feedback only when the head and unique merge base stay unchanged.
- Prepare conflict resolutions in isolated workspaces and recover the original branch for PR feedback.
- Add optional interactive MCP decisions, Codex speed settings and a bounded incomplete-proposal retry.
- Focus follow-up reviews on verified changes, pause recurring remediation, and prepare deletion-only proposals locally.
- Select related tests, reuse matching independent evidence and support a mandatory full suite before commit.

## [0.2.0](https://github.com/ayrtonmsa/engineer-factory/releases/tag/v0.2.0) · Stable

- Set the stable distribution version to 0.2.0 based on 0.2.0-alpha.5. Release requirements include final package validation, an independent comparison of the release and reviewed trees, and a separate audit of the release revision and its full reachable history.
- Extend the shared installer and updater preview to native Ubuntu Desktop 24.04 and newer, including 26.04, on amd64 and arm64. Keep the guided Windows guest on Ubuntu-24.04 and retain the existing AppArmor scope.
- Support stable and alpha versions in distribution checks and Windows and macOS package metadata. Preserve checksum, receipt and human approval requirements.
- Use `engineer-factory_0.2.0_amd64.deb` or `engineer-factory_0.2.0_arm64.deb` for the matching Ubuntu architecture and verify it against `SHA256SUMS`. `Factory.exe` for Windows and `Factory.zip` for macOS remain optional experimental host assistants.
- Document the [first manual upgrade](docs/MULTIPLATFORM.md#first-manual-upgrade-on-native-ubuntu) for older clients that require Ubuntu 24.04. Keep a verified private backup and review the dependency preview before installation.

## 0.2.0-alpha.5 · Local preview

- With prior local authorization, explicitly resume Quality once after an eligible Codex capacity failure. The Factory rechecks the approved context, account, client version and execution limits.
- Consolidate review findings only when variants share the same verified cause and correction. Keep independent findings separate.
- Reuse simplification and documentation assessments for eligible, verified indentation-only corrections to an internal file, optionally with its adjacent test. Configured reviews still run.

## 0.2.0-alpha.4 · Local preview

- Guide account setup, project discovery and instruction selection. Reuse pending Jira authorization and report import blockers without exposing credentials.
- Group pull request reviews, select open feedback on a pinned revision and check freshness again before handoff.
- Review conduct and budgets locally. Track decisions, results, timing, remaining calls and unread changes. Page through complete reports.
- Check ESLint readiness before starting guided implementations. Support private dependency preparation for matching manifests with an unverified principal installation and verify local npm major declarations.
- Keep the earlier Linux, Windows and macOS preview work in this candidate.

## 0.2.0-alpha.3 · Local preview

- Check stable GitHub releases on demand or opt into a daily notification. Require confirmation before downloading and verify the guest package digest.
- Back up and restore offline desktop state with digest checks and preservation of the previous tree.
- Export a dedicated host configuration directly to a new file from the guest.
- Prepare native Ubuntu ARM64 packaging and cross-platform validation jobs. Host and ARM64 acceptance remain pending.

## 0.2.0-alpha.2 · Local preview

- Check local Ubuntu upgrades from the desktop shortcut. Compare the package checksum, installed version and APT preview again before handing off to the system installer.
- Add host client selectors to both assistants. Support user-scoped Claude Code registration and display manual OpenBot fields alongside the Codex option.

## 0.2.0-alpha.1 · Local preview

- Build an unsigned Windows x64 preview wizard with optional WSL preparation, package preview and explicit installation approval.
- Package a Mac assistant for verified transfer to an existing VM. Offer opt-in Codex registration with a host dialog and configuration readback.
- Generate separate revocable MCP configurations for Windows with WSL 2 and macOS with a local Linux VM.
- Preview a verified Ubuntu package in the guest before explicitly installing it. Host testing remains pending.

## 0.1.4

- Bind unattended delivery to the verified file contents, executable bits, parent commit, remote branch, GitHub repository and publisher. Stop on a mismatch.
- Configure GitHub and Jira in the local UI through the administrative MCP. Confirmations can be cancelled while the window is open.
- Recover interrupted dependency moves and reconcile unconfirmed draft receipts without retrying publication.
- Check service version at launch. Finish all work, disable policies, stop the previous user service and back up private state before upgrading. Recheck existing client launchers.
- Include GitHub CLI and browser integration dependencies. Verify the source manifest and run package checks in CI.
- Add a launcher icon, AppStream metadata and a bilingual guide for first installation and verified GDebi upgrades.

This candidate has no published release. First account sign-in, live draft publication and remote CI remain pending. See the local pilot guide for build-specific validation.

## 0.1.3 · Local candidate

- Verify draft state, repository, branches, SHA, title and description after creating or finding a GitHub PR.
- Expose verified links and stop reasons in the administrative MCP.

## 0.1.2 · Local candidate

- Add optional verified compression and restoration of recovered dependencies. Preserve shared files and local changes.
