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

## Local HTTP check

Start the application with `npm start`, then run:

```sh
node scripts/http-smoke.mjs
```

Both commands honor `ENGINEER_FACTORY_PORT`. The smoke check verifies served assets, security headers, authenticated overview access and rejection of missing tokens or foreign origins/hosts. It supports empty and populated installations without creating activities or calling providers.

## Manual acceptance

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
