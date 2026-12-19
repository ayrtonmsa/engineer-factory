# Engineer Factory contributor instructions

- Keep this product independent of project-specific ORM, architecture and validation rules. Project instructions belong to the configured source, never a target-worktree fallback.
- Source and documentation are English. The local UI supports Portuguese and English (`PT-BR` / `EN`, defaulting to Portuguese).
- Preserve legacy installations and their state. Do not migrate a live legacy run or modify old runners as a shortcut.
- Model stages are read-only. File mutations belong to the proposal application boundary and require the correct plan/scope and human decision.
- Human approval binds to the displayed digest. Do not silently refresh stale proposals, bypass rejected decisions or apply improvements from untriaged reviews.
- Use the application command boundary for CLI, browser and agent actions. Never expose credentials through overview, task output or logs.
- Keep private state, OAuth credentials, preservation copies and local project paths out of Git.
- Use behavioral tests with makeSut for state transitions, stale approvals, filesystem boundaries and recovery. Keep validation separate from target project CI.
- Run standalone validation with `npm test`; its fixtures are separate from registered projects. This does not authorize tests, migrations or tasks in registered projects. Report missing evidence; never describe source inspection or mocked workflows as real provider validation.
- No commits, pushes, remote creation, publication or messages without explicit operator authorization.

- Route registered-project work through the corresponding Activity and application commands. For a new named worktree, use the Activity's workspaceBranch and revision. Register an existing worktree only when the operator selects an existing checkout. Keep lintBeforeReview enabled on new implementation Activities unless the operator opts out. Resolve delivery hooks and their dependencies from the registered principal checkout. Use its evidence in commit planning. Report a missing capability before making target-project changes through another path.

- For local Ubuntu package upgrades, check the idle service, preserve private state and use the verified local package with scripts/install-guest.sh. Simulate and install with --no-remove. Never add --no-download to local .deb installs.
