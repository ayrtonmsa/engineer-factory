# Engineer Factory changelog

## 0.1.4 · Local candidate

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
