# Guided operations

## First use

Open **Setup** from the desktop or request `factory_onboard` followed by `factory_setup`. Return to the checklist whenever needed. Choose the language, subscription, accounts, notifications and conduct. Enabling desktop alerts sends a test. The inbox works independently of desktop notifications.

A worker subscription and repository access use separate credentials. Select the local GitHub CLI account or a dedicated login in the Linux session. Verify access to the intended repository. PR reviews read GitHub alone by default. Jira is optional. Finish authorization in the browser and select the Jira site. Reuse the same connection while waiting. An expired or cancelled challenge requires a fresh authorization. Never send a login URL or code in chat.

Use `factory_register_batch` to select a parent folder. Review the direct Git children and choose each instruction source. The UI offers local worktree candidates and an external folder picker. Folders without an initial commit, linked working copies and common backup names are excluded from discovery. Entries without AGENTS.md are skipped. Existing projects retain their source. Check `factory_catalog` for missing skills and profile availability. Sharing a project includes its activity history.

## Reviews and adjustments

Use `factory_review_batch` for up to ten URLs from a project. Confirm the read, isolated drafts and provider startup in groups. Check every SHA and cap. An incomplete import stops preparation. Check the affected account, URL, permissions or network. Inspect `factory_activities` before another request, especially after cancellation or timeout. Repeat only missing work. Matching URL, HEAD and profile reuse the existing unarchived activity. For a refreshed discussion on the same HEAD, review the previous work locally before closing or archiving it and preparing a fresh activity.

For adjustments, choose **Address PR feedback** or `factory_create` with kind `pr-fix`, a URL and the goal. Optionally provide a new workspace branch and string comment IDs. Inspect the displayed selection. Resolved or outdated inline threads are excluded. Ordinary issue comments and review summaries require human judgment. The Factory compares the open PR and discussion snapshot before execution, remediation and human handoff. It stops on changes or incomplete evidence. Posting replies, resolving threads, committing and publishing remain separate decisions.

## Conduct and limits

- Manual keeps proposal decisions local.
- Assisted applies verified in-plan proposals and ESLint fixes after plan approval. The operator retains control over findings.
- Automatic starts after local plan approval and applies verified changes within that plan. It can route required findings with approved repair paths. Changed scope, questions, external prerequisites and exhausted limits can still stop the run. Human review remains the final decision.

Use `factory_delegation` to review the current approved plan and change or revoke delegation while idle. For a read-only review the initial suggestion is three calls per worker and zero correction rounds. An implementation defaults to eighteen calls per worker, eighteen attempts overall and three correction rounds. The desktop shows these limits before startup. Explicit lower caps still apply. Projections depend on the remaining stages. Token checks occur between calls. Approving a budget change does not restart a worker.

For guided implementations inspect workspace checks before the first worker call. If a declared ESLint installation fails verification, review the private installation preview, including network access, package manager version and lockfile. Equal manifests can still require private dependencies. The principal checkout is preserved. Resume the same draft after verification. Other project tools and generated assets can require separate preparation. See [operations](OPERATIONS.md).

## Follow-up

Use **Inbox and results**, the dashboard inbox or `factory_inbox`. Open an item to inspect the local activity. Read receipts bind to one revision. Timing distinguishes execution, awaiting decisions and recovery. Interruption counts reflect state transitions, including transient decisions, and do not measure the number of dialogs seen. Failed alert counts measure reported notification errors. The desktop cannot prove someone read a notification.

For a complete review use `factory_report`. While `nextOffset` is present and non-null, pass it as `offset` with the same report digest. Restart from the beginning if the digest changes. Static findings, executed checks and approval to merge are distinct.
