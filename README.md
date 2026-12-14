# Pstack for BB (experimental)

An explicitly invoked BB skill adapting the pstack feature playbook to BB child threads. Pi is the default worker provider; request Claude Code or Codex to select another provider. This first version implements the feature workflow only. No PR, push, or publication is automatic.

Invoke in a BB thread: `/poteto-mode implement ...` or `Use poteto-mode to implement ...`. Poteto mode selects the playbook; only the feature playbook is currently adapted. Other task types are identified but reported as unsupported. Start from a clean Git checkout with a committed base so BB can create an isolated worker worktree. The coordinator integrates the worker result, asks a separate thread for a read-only review, and runs verification. Other playbooks are not yet adapted.

Upstream: https://github.com/michael-denyer/pstack-claude commit 8d24912110966c8c470bff32079c6fdcb4216c47. The copied feature playbook is covered by LICENSE-pstack.

Install from GitHub: `bb plugin install https://github.com/luindayk-tech/pstack-for-bb.git`. For local development, run `bb plugin build` then `bb plugin install .`. Installed skills become available when BB constructs a new agent session. See BB's plugin list for status.

The complete upstream poteto-mode playbooks, references, scripts, worker instructions and original skill are included under `skills/poteto-mode/` for porting and inspection. They remain upstream reference material: inclusion does not mean they are supported or tested on BB. Only the feature workflow is currently adapted.
