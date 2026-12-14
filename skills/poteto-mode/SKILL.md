---
name: poteto-mode
description: Explicit entry point for pstack on BB. When the user requests /poteto-mode or poteto-mode, classify their task and select the corresponding playbook. Currently only feature is adapted for BB.
---

# Poteto mode for BB

Use this skill only when the user explicitly invokes `/poteto-mode` or asks for poteto-mode. Determine the task category from the user's goal and available project context, not merely keywords. Tell the user which playbook you selected. A new capability or enhancement routes to feature: find and read the installed `pstack-feature` skill's SKILL.md, then follow it to coordinate BB child threads. Do not execute other categories as feature. Bug fixes, refactoring, investigations, performance, and other upstream playbooks are not adapted or validated in this plugin version: say which playbook would apply and explicitly state that BB support for it is not implemented. Do not claim to have run it. Respect the user's instructions and repository rules.

Feature implementation and review both use BB provider `pi`. Claude and OpenAI models can be selected **through Pi** in Pstack’s BB plugin settings; Claude Code and Codex are not alternate BB worker providers. Follow `pstack-feature` and use `bb pstack resolve` on each actual target environment before spawning. Report unavailable models or effort; never substitute silently. Invoking poteto-mode for an implemented workflow authorizes the BB child threads needed for the requested task, subject to all higher-priority permissions and project rules.

The bundled `playbooks/`, `references/`, `scripts/`, `worker.md`, and `upstream-SKILL.md` are upstream reference material, not proof of BB compatibility. Only `pstack-feature` has been adapted and tested. Do not execute other upstream playbooks or scripts as BB workflows until adapted and verified; many contain runtime-specific tool names and external actions.
