---
name: pstack-feature
description: Explicitly run the pstack feature playbook through BB child threads. Use only when the user explicitly requests pstack-feature or asks to use pstack/poteto-mode for a feature.
---

# Pstack feature for BB

Use this workflow only when explicitly requested. It adapts the bundled `upstream-feature.md` to BB. Read it for the original steps; the BB mapping below controls execution. Respect user instructions, existing repository rules and permissions. Do not automatically create PRs, push, publish, or perform external actions unless explicitly requested. This version supports features only; do not claim other pstack workflows are implemented.

## Coordinator

1. Inspect the repository and trace the relevant subsystem. Form a design, including the data shape and interfaces. Record the four-part throughput checkpoint: prerequisites, independent workstreams, shared mutable state, and smallest safe decomposition. State `n/a` and why for inapplicable parts.
2. Delegate implementation to a BB child thread in an isolated worktree based on the exact intended commit. A dirty checkout cannot safely serve as its base: do not silently omit uncommitted changes. Explain the blocker or use a user-approved safe base. Non-Git projects are not supported by this BB dispatch path. Do not silently use the same writable directory.
3. Give the worker a precise task, relevant design, success criteria, base revision, and these rules: implement and test the feature, report commands and results, commit the changes on its own branch, do not push or open a PR, and do not spawn more agents. Supply a self-contained prompt: children do not inherit all conversation context. The parent must not modify the worker's worktree while it is active.
4. After the worker finishes, inspect its output and branch. Integrate its commit only after checking the base and diff. Then launch a separate read-only reviewer thread with the feature goal and actual integrated revision; require concrete findings with file locations, and no edits or external actions. If the review cannot run, report it as missing, not passed.
5. Independently inspect the changes, run appropriate verification, address findings, and report changes, checkpoint, review, tests and remaining limitations. A failing or inconclusive test is not a pass. Do not perform git rebase or create PRs automatically solely because upstream mentions them.

## BB thread transport

Every feature child uses **BB provider `pi`**, including OpenAI or Claude models available through Pi. A request to use a different BB provider is unsupported; clarify rather than silently ignoring it. Model and effort requests go through Settings → Pstack for BB (or ask the user to confirm the configured values); do not change persistent settings on their behalf. Do not use Pi internal subagents or copy execution flags from the coordinator.

1. Get the parent project, environment and machine from `"${BB_CLI:-bb}" thread show --self --json` (or `bb status` for project and thread IDs). For implementation, **provision the exact target before spawning** so Pi discovery can inspect its workspace. On the coordinator’s machine, use a ready BB-managed `git-worktree`, separate from the coordinator. For example, with `base_sha` set to the intended full commit and `host_id` from the coordinator’s environment:

   ```bash
   inputs=$(jq -cn --arg sha "$base_sha" '{branch:{kind:"named",name:$sha},folders:[]}') &&
   "${BB_CLI:-bb}" environment create --project "$BB_PROJECT_ID" --machine "$host_id" \
     --provider git-worktree --inputs "$inputs" --name "Pstack feature implementation" --json
   ```

   Use `bb environment show <env-id> --json` to confirm the returned ID, project, machine, ready status, managed worktree, and distinct path; run `git -C "$worker_path" rev-parse HEAD` and `git -C "$worker_path" status --porcelain` to verify the exact commit and a clean checkout before spawning. If provisioning or verification is unavailable, stop rather than validating against a different checkout. Retain the environment ID; a pre-created environment is user-held. Report it if dispatch is blocked; do not delete worktrees with worker changes.
2. Before **each** spawn, run `"${BB_CLI:-bb}" pstack resolve --role implementation --environment "$target_env" --json` from the coordinating thread, or use `--role review` and the coordinator’s environment ID after integration. The resolver reads the destination machine’s role settings, inherits reasoning from the coordinator’s recorded active turn (not next-turn defaults) when effort is unset, and checks the exact model and effort against BB’s Pi catalog for that environment. BB can serve cached data; this is not a live authentication check. If it errors, stop that dispatch and show the reason. Do not omit flags, substitute another model or effort, or retry with a different provider. If review is blocked, report it as missing. If the returned values do not honor an explicit task request, ask for a settings change and resolve again.
3. Spawn into the validated environment, using the returned `args` verbatim as separate arguments. The pattern below is Bash; set `role`, `target_env`, `title` and absolute `brief` for each dispatch. Use a quoted heredoc or a prompt file for task text, never interpolate it into shell code.

   ```bash
   resolved=$("${BB_CLI:-bb}" pstack resolve --role "$role" --environment "$target_env" --json) || exit 1
   # Validate structure and scope before extracting argv; never eval the output.
   jq -e --arg env "$target_env" --arg project "$BB_PROJECT_ID" --arg parent "$BB_THREAD_ID" '
     .environmentId == $env and .projectId == $project and .parentThreadId == $parent and
     .provider == "pi" and (.model | type == "string" and length > 0) and
     (.reasoningLevel | type == "string" and length > 0) and
     .args == ["--provider", "pi", "--model", .model, "--reasoning-level", .reasoningLevel]
   ' <<< "$resolved" >/dev/null || exit 1
   execution_args=()
   while IFS= read -r arg; do execution_args+=("$arg"); done < <(jq -r '.args[]' <<< "$resolved")
   [ "${#execution_args[@]}" -eq 6 ] || exit 1
   "${BB_CLI:-bb}" thread spawn --project "$BB_PROJECT_ID" --parent-thread "$BB_THREAD_ID" \
     --environment "$target_env" "${execution_args[@]}" --title "$title" --prompt-file "$brief" --json
   ```

Retain the returned thread ID. Check `bb thread show <thread-id> --json` for the expected environment and Pi provider. For the dispatched model and reasoning, inspect `bb thread log <thread-id> --json` for the opening `client/turn/requested` event’s `data.execution` and its matching `turn/input/accepted` event; `thread show` reports next-turn options, not the turn that ran. Report a mismatch or provider model fallback as a dispatch failure, not a successful delegation. Use `bb thread wait <thread-id> --timeout 60s` and `bb thread output <thread-id>`. A timeout is not success: inspect `thread show`, then wait again or report the blocked/failed state. Do not assume a thread that is idle succeeded; read its output and status. Children are visible in BB. Include explicit read-only instructions for the reviewer, and obtain and inspect its output. Use `bb thread tell` for follow-up only if needed. Communicate progress while waiting. The user explicitly invoking this workflow authorizes the worker and reviewer threads needed for it, within the user’s task scope.
