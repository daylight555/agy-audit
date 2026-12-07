# agy-audit

[![CI](https://github.com/daylight555/agy-audit/actions/workflows/ci.yml/badge.svg)](https://github.com/daylight555/agy-audit/actions/workflows/ci.yml)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

English | [简体中文](./README.md)

**agy-audit** is a zero-dependency Node.js ESM plugin suite for **Google Antigravity (App / CLI / IDE)** containing **`agy-review`** and **`agy-doctor`**, bringing Codex-grade adversarial code review and strict static configuration diagnostics with **zero runtime hook overhead**.

---

## Design Principles

1. **Zero Hook Latency Tax**: Both plugins ship with **0 Hooks, 0 MCP servers, and 0 always-on `rules/AGENTS.md`**. They will never stack synchronous hook latency on top of existing plugins (such as `agy-cmd` or `agy-dart`) or consume your always-on rules budget.
2. **Deterministic Scripts + Constrained Subagent**: Mechanical git diff collection and config schema validation run in zero-dependency Node.js ESM scripts; code review is isolated inside a physically read-only subagent to eliminate confirmation bias.
3. **Safe Installation**: `scripts/install.mjs` only copies or symlinks plugin directories into `~/.gemini/config/plugins/` and never hand-edits `~/.gemini/config/config.json`.

---

## Included Plugins

| Plugin | Parity Target | Components | Runtime Overhead |
| :--- | :--- | :--- | :--- |
| **`agy-review`** | `codex review` (`--uncommitted`, `--base`, `--commit`) | `agents/code-reviewer.md`, `skills/agy-review/SKILL.md`, `scripts/collect-diff.mjs` | 0 Hook / 0 MCP / 0 Rule |
| **`agy-doctor`** | `codex doctor --json` + `--strict-config` | `skills/agy-doctor/SKILL.md`, `scripts/doctor.mjs` | 0 Hook / 0 MCP / 0 Rule |

---

## Quick Install

Requires **Node.js >= 20** (no `npm install` needed).

```bash
git clone https://github.com/daylight555/agy-audit.git
cd agy-audit

# Copy plugins into ~/.gemini/config/plugins/ (recommended)
npm run install:plugins

# Or symlink for local development
npm run install:link

# Install a single plugin
node scripts/install.mjs --plugin agy-review
```

Uninstall:

```bash
npm run uninstall:plugins
```

Plugins load automatically on your next Antigravity turn (no restart required) and can be toggled individually in Antigravity's **Customizations / Plugins** view.

---

## Usage

### `agy-review`
Ask Antigravity directly:
- *"Run `agy-review` on my uncommitted changes."*
- *"Use `agy-review` against `main` and fix only P0/P1 findings."*

Or run the collector CLI directly:
```bash
node plugins/agy-review/scripts/collect-diff.mjs --uncommitted
node plugins/agy-review/scripts/collect-diff.mjs --base main --json
node plugins/agy-review/scripts/collect-diff.mjs --commit HEAD
```

### `agy-doctor`
Ask Antigravity directly:
- *"Run `agy-doctor` to audit my global Antigravity config and current workspace."*
- *"Run `agy-doctor` in strict mode and check custom subagents for hang risks."*

Or run the diagnostic CLI directly (CI-friendly exit codes):
```bash
node plugins/agy-doctor/scripts/doctor.mjs --workspace .
node plugins/agy-doctor/scripts/doctor.mjs --workspace . --strict --json
```

---

## Tests

```bash
npm test
```

All tests run against isolated temporary directories and never mutate your `~/.gemini/config/`.

## License

[MIT](./LICENSE)
