# How Engineer Factory Works

Engineer Factory supports three subscription workers — **Codex** and **Gemini (`agy` / Google Antigravity)** (both validated in real usage), plus **Claude Code** (also validated in real usage). Each activity can override the default worker for the full flow or for individual stages.

## Overview

```mermaid
flowchart TD
    start["Choose project, base ref, and goal"] --> profile{"Activity profile?"}
    profile -->|Read-only| investigate["Investigate code or review diff"]
    investigate --> report["Deliver answer or review report with evidence"]
    profile -->|Change| plan["Prepare plan"]
    plan --> approvePlan["Operator approves scope"]
    approvePlan --> propose["Selected worker proposes diff (read-only)"]
    propose --> approveDiff["Operator approves displayed digest"]
    approveDiff --> apply["Factory verifies digest and applies patch"]
    apply --> review["Simplify, check documentation, and run reviews"]
    review --> handoff["Explain delivery, evidence, and gaps"]
```

## Change sequence

This sequence follows a feature implementation in a registered project.

```mermaid
sequenceDiagram
    actor O as Operator
    participant F as Engineer Factory
    participant W as Subscription Worker<br/>(Codex / Gemini / Claude)
    participant P as Local Project

    O->>F: Choose profile, goal, base ref, and worker routing
    F->>P: Identify checkout and freeze instructions snapshot
    F->>W: Request plan with activity context (read-only)
    W-->>F: Propose scope and target files
    F-->>O: Display plan
    O->>F: Approve plan
    F->>W: Request change proposal within approved scope (read-only)
    W-->>F: Return exact diff
    F-->>O: Display exact proposal and digest
    O->>F: Approve displayed version
    F->>P: Verify digest and file state before applying to worktree
    F->>W: Request simplification and documentation assessment
    opt Additional change within approved scope
        W-->>F: Return new proposal
        F-->>O: Display new diff and digest
        O->>F: Approve displayed version
        F->>P: Verify digest and apply proposal
    end
    F->>W: Request Quality and independent Code Review
    W-->>F: Report findings and validation gaps
    opt Findings require a decision
        F-->>O: Present findings
        O->>F: Select fixes or accept findings with justification
        Note over O,P: Selected fixes follow the review and remediation cycle below
    end
    F->>W: Request explanation of the reviewed delivery
    W-->>F: Summarize behavior, decisions, and evidence
    F-->>O: Present delivery for human handoff
```

## Review and remediation cycle

```mermaid
flowchart TD
    plan["Approved plan"] --> proposal["Prepare proposal (read-only)"]
    proposal --> decision{"Operator approves diff?"}
    decision -->|Yes| verify{"Digest and files match?"}
    decision -->|Reject code proposal| reviseScope["Revise proposal in a continuation"]
    verify -->|No| pause["Stop application and reconcile drift"]
    verify -->|Yes| apply["Apply patch to worktree"]
    apply --> checks["Run relevant verification stages"]
    checks --> findings{"Findings require decision?"}
    findings -->|No| handoff["Explain delivery"]
    findings -->|Yes| triage{"How to handle finding?"}
    triage -->|Accept| record["Record justification"]
    record --> handoff
    triage -->|Fix| selectFix["Select fix"]
    selectFix --> proposal
```

Commit preparation, hook execution, branch push, and PR publication each require separate explicit operator decisions after review.
