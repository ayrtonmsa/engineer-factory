---
name: prepare-project
description: Prepare project-owned documentation and stage skills for Engineer Factory from a new project brief or an existing checkout.
---

# Prepare a project

1. For a new project, start from the operator's brief and identify design decisions as planned. For an existing project, read manifests, actual source owners and existing documentation. State unresolved contradictions, including runtime versions and package managers.
2. Inspect command bodies. Never execute discovered scripts. Identify broad process termination, writes, migrations and shared service effects.
3. Separate observed conventions from recommendations. Find at least two source precedents before asserting a reusable project convention; if there are fewer, present the uncertainty for human review.
4. Propose an entry instruction, a short architecture/conventions reference and skills only when the project requires a specialized procedure. Do not copy another project's ORM, directory layout or testing rules.
5. Use the configured instruction paths. Preserve existing documentation. Propose full file contents with evidence and an explanation of each change.
6. Return no proposals if existing instructions are sufficient. Mark missing external validation separately from instruction gaps.
7. Never apply proposals. The host displays the exact changes and requires an explicit human decision.


## Verify flow prerequisites

Use the host inventory directly for file presence, bindings, broken references and affected flows. Inspect content to determine procedural adequacy or resolve an ambiguous reference. Use the frozen preparation inventory to report which flows have their instructions, which have gaps and which depend on a conditional procedure. Check configured bindings, specialized skills in the project catalog and the Markdown files each flow uses. OpenAPI applies to HTTP contracts, worktree creation uses the project's selected procedure, and instruction improvement requires an explicit binding.

For each gap, identify the affected flow, referring document, expected path and smallest correction. Trace indirect and plain-text references. Distinguish empty files, files outside the selection, misplaced files and optional examples. Verify the procedure inside each relevant skill. Recommend binding or source-selection corrections when the appropriate document already exists.

Identify where the project documents test authorship and validation, and compare the guidance with actual suites. Reuse equivalent guidance under any filename. Identify which validation requires CI or the operator.

For a new project brief or a documentation gap, use [project documentation](prompts/project-docs.md). For missing or incomplete stage procedures, use [project skills](prompts/project-skills.md). Both prompts can also be used directly against an existing checkout.

## Project agent hooks

Inspect the selected source for `.codex/hooks.json` and its dispatcher. Identify lifecycle context, prompt routing, shell guidance, change impact and completion rules separately. For an existing repository derive each rule from its own contracts, paths and validation policy. Record unsupported provider events and distinguish advisory messages from blocking decisions. When hooks were requested and are missing, propose a project-specific manifest and dispatcher with synthetic behavioral checks through the normal proposal review. Use the explicit command `node .codex/hooks/dispatcher.mjs`, a bounded integer timeout and a SessionStart handler. Keep credentials and provider-specific discovery out of project scripts. Installation and execution authorization are separate decisions.
