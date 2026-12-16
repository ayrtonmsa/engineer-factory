# Engineer Factory changelog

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
