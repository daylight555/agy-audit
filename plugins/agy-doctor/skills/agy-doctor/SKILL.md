---
name: agy-doctor
description: >-
  Run static health and schema diagnostics across Antigravity plugins, hooks,
  custom subagents, rules budgets, MCP configs, and permissions—catching silent
  config drops, sync hook stacking, and subagent tool-name hang traps.
---

# agy-doctor

Run deterministic static diagnostics against your global Antigravity config (`~/.gemini/config/`) and the active workspace (`.agents/`, `AGENTS.md`, `GEMINI.md`), complementing (without duplicating) `agy-dart`'s KV-cache/index checks.

## Workflow

### 1. Run the diagnostic engine
Execute the bundled Node.js script (prefer the installed plugin path, falling back to `<this-skill-dir>/../../scripts/doctor.mjs`):

```bash
node ~/.gemini/config/plugins/agy-doctor/scripts/doctor.mjs --workspace "<workspace>"
```

Useful flags:
- `--strict`: fail on `WARN` in addition to `ERROR` (models `codex --strict-config`).
- `--json`: emit machine-readable JSON for scripting or filtering.
- `--no-workspace`: audit only global `~/.gemini/config/` and CLI settings.

### 2. Prioritize and explain findings
Present the output clearly grouped by severity:
1. **`ERROR` (Fix first)**:
   - `AGENT_UNKNOWN_TOOL_HANG_RISK`: misspelled or unmapped tool names in custom agent YAML frontmatter can hang subagent execution indefinitely.
   - `HOOKS_MISPLACED_SUBDIR` / `HOOKS_UNKNOWN_EVENT` / `HOOKS_MISSING_GROUP_WRAPPER`: hooks that silently never run or break on load.
   - `PLUGIN_NAME_COLLISION` / `MCP_NAME_COLLISION`: global namespace collisions that silently drop plugins or tools.
   - `RULE_EXCEEDS_24KB_CAP` / `RULES_BUDGET_EXCEEDED`: truncated or demoted always-on rules.
2. **`WARN` (Address selectively)**:
   - `HOOKS_PRETOOL_OVERLAP` / `HOOKS_MULTI_STOP`: synchronous blocking hook latency and argument-overwrite conflicts across enabled plugins.
   - `PLUGIN_UNKNOWN_FIELDS`: top-level `plugin.json` keys silently dropped by the loader (common in third-party plugins; only fix in plugins you own).
   - `PERMISSION_DENY_SHADOWS_ALLOW` / `PERMISSION_ASK_SHADOWS_ALLOW` / `PERMISSION_EXACT_MATCH_DEGRADATION`: permission rules that do not behave as intended.

### 3. Safe remediation guardrail
- Never hand-edit `~/.gemini/config/config.json` to toggle plugins (guide the user via `[<name>](customization://<dir>)` instead).
- Before editing any third-party installed plugin files, confirm with the user—upstream updates will overwrite local edits.
