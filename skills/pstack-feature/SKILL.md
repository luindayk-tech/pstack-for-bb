---
name: pstack-feature
description: Explicitly run the pstack feature playbook through BB child threads. Use only when the user explicitly requests pstack-feature or asks to use pstack/poteto-mode for a feature.
---

# Pstack feature for BB

Use this workflow only when explicitly requested. It adapts the bundled `upstream-feature.md` to BB. Read it for the original steps; the BB mapping below controls execution. Respect user instructions, existing repository rules and permissions. Do not automatically create PRs, push, publish, or perform external actions unless explicitly requested. This version supports features only; do not claim other pstack workflows are implemented.

## Coordinator

1. Inspect the repository and trace the relevant subsystem. Form a design, including the data shape and interfaces. Record the four-part throughput checkpoint: prerequisites, independent workstreams, shared mutable state, and smallest safe decomposition. State `n/a` and why for inapplicable parts.
2. Delegate implementation to a BB child thread in an isolated worktree based on the exact intended commit. A dirty checkout cannot safely serve as its base: do not silently omit uncommitted changes. Explain the blocker or use a user-approved safe base. For a non-Git project, require an equivalent isolated copy and a safe way to integrate the result. Do not silently use the same writable directory.
3. Give the worker a precise task, relevant design, success criteria, base revision, and these rules: implement and test the feature, report commands and results, commit the changes on its own branch, do not push or open a PR, and do not spawn more agents. Supply a self-contained prompt: children do not inherit all conversation context. The parent must not modify the worker's worktree while it is active.
4. After the worker finishes, inspect its output and branch. Integrate its commit only after checking the base and diff. Then launch a separate read-only reviewer thread with the feature goal and actual integrated revision; require concrete findings with file locations, and no edits or external actions. If the review cannot run, report it as missing, not passed.
5. Independently inspect the changes, run appropriate verification, address findings, and report changes, checkpoint, review, tests and remaining limitations. A failing or inconclusive test is not a pass. Do not perform git rebase or create PRs automatically solely because upstream mentions them.

## BB thread transport

Use `"${BB_CLI:-bb}"` for commands. Check `bb status` and `bb thread spawn --help` if the environment differs. The current project and parent are available through `BB_PROJECT_ID` and `BB_THREAD_ID`, or `bb status`. Use `--project <project-id> --parent-thread <current-thread-id>`. Choose `--provider pi` by default; use `--provider claude-code` or `--provider codex` only when the user requests it. Omit a model unless explicitly specified, so BB selects an available default. Never silently replace a failed provider with another.

For implementation, use `--new-environment worktree` with an exact committed base where BB supports it; confirm the returned environment and base before allowing changes. Use a quoted heredoc or a prompt file for multiline prompts, never interpolate task text into shell code. Use `--json` and retain the returned thread ID. Example structure:

```sh
"${BB_CLI:-bb}" thread spawn --project "$BB_PROJECT_ID" --parent-thread "$BB_THREAD_ID" --provider pi --new-environment worktree --base-branch <base-ref> --title "Pstack: implement feature" --prompt-file /absolute/path/to/brief.txt --json
"${BB_CLI:-bb}" thread wait <thread-id> --timeout 60s
"${BB_CLI:-bb}" thread output <thread-id>
```

A timeout is not success: inspect `thread show`, then wait again or report the blocked/failed state. Do not assume a thread that is idle succeeded; read its output and status. Children are visible in BB. Launch the reviewer in a separate thread in the parent environment after integration, with explicit read-only instructions; obtain and inspect its output. Use `bb thread tell` for follow-up only if needed. Communicate progress while waiting. The user explicitly invoking this workflow authorizes the worker and reviewer threads needed for it, within the user's task scope.
