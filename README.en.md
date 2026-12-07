# agy-audit

[![CI](https://github.com/daylight555/agy-audit/actions/workflows/ci.yml/badge.svg)](https://github.com/daylight555/agy-audit/actions/workflows/ci.yml)

[简体中文](./README.md)

Two small plugins for Google Antigravity: `agy-review` and `agy-doctor`.

I use Antigravity alongside `agy-cmd` and `agy-dart`, which already attach synchronous hooks to most lifecycle events. Two things kept annoying me: asking the same thread to review code it just wrote rarely catches real bugs, and Antigravity configs fail silently in nasty ways (misplaced `hooks/hooks.json`, unknown manifest fields, or a typo in a custom subagent's `tools` list that hangs the subagent).

Both plugins are plain Node.js ESM with zero npm dependencies and no background hooks or MCP servers. They stay out of the way until you call them.

## Install

Requires Node.js 20+. No `npm install` needed:

```bash
git clone https://github.com/daylight555/agy-audit.git
cd agy-audit

# Copy into ~/.gemini/config/plugins/ (default)
npm run install:plugins

# Or symlink so edits in this repo take effect immediately
npm run install:link
```

Install a single plugin or remove them:

```bash
node scripts/install.mjs --plugin agy-review
npm run uninstall:plugins
```

The installer never edits `~/.gemini/config/config.json`. Antigravity picks up new plugins on the next turn without a restart, and you can toggle them on or off from the Customizations page.

## agy-review

Splits diff collection from code review. A Node script gathers the diff deterministically, then hands it off to a bundled `code-reviewer` subagent in a fresh context.

`code-reviewer` only gets `read_file`, `run_command` (under `sandbox`), and `send_message`, so it cannot edit files. It reports `P0`, `P1`, and at most three `P2` findings with exact file paths and line numbers, or `LGTM` when nothing is actually broken.

In Antigravity chat, ask for something like:

- `Use agy-review on my uncommitted changes`
- `Run agy-review against main and fix only P0 and P1 issues`
- `Review the latest commit with agy-review`

If you ask for a fix pass, the main agent fixes only `P0`/`P1` items, reruns tests, collects a fresh diff, and sends it back to the same `code-reviewer` subagent to verify.

You can also run the collector script directly. It handles `--uncommitted`, `--base`, `--commit`, `--files`, `--max-bytes`, and `--json`, skips binaries and lockfiles, and looks for related test files. It exits with `0` on changes, `2` when there is nothing to review, and `1` on errors:

```bash
node plugins/agy-review/scripts/collect-diff.mjs --uncommitted
node plugins/agy-review/scripts/collect-diff.mjs --base main --json
node plugins/agy-review/scripts/collect-diff.mjs --commit HEAD
```

## agy-doctor

Scans `~/.gemini/config/`, `~/.gemini/antigravity-cli/`, and your workspace (`.agents/`, `AGENTS.md`, `GEMINI.md`) for config issues that Antigravity usually ignores or trips over silently:

- Misspelled or unrecognized tool names in custom subagent frontmatter (a known hang trap), plus invalid `model` or `commandExecutionPolicy` values
- Duplicate plugin names, unsupported top-level keys in `plugin.json`, missing or escaping `logo` paths, and `hooks/hooks.json` placed in a subdirectory where native plugins never load it
- Unknown hook events copied from Codex or Claude Code (like `PreCompact` or `SubagentStart`), wrong grouped/flat hook shapes, bad matcher regexes, and multiple enabled plugins stacking synchronous `PreToolUse` or `Stop` hooks
- Rule files over the 24,000-byte per-file cap and `always_on` rules approaching the 20,000-token budget (conditional rules such as `trigger: model_decision` are excluded from the always-on total)
- Missing skill frontmatter, shadowing skill names, duplicate MCP server names, legacy `/sse` endpoints, and loose permissions on `config.json`
- Permission rules shadowed by higher precedence (`Deny > Ask > Allow`) and shell constructs like `$(...)`, backticks, or `{a,b}` inside `command(...)` rules that silently drop prefix matching down to exact string match

Ask Antigravity to run `agy-doctor`, or run it from the terminal (`--strict` exits non-zero on warnings too):

```bash
node plugins/agy-doctor/scripts/doctor.mjs --workspace .
node plugins/agy-doctor/scripts/doctor.mjs --workspace . --strict --json
```

## Tests and license

```bash
npm test
```

All tests run in isolated temp directories and never touch your real `~/.gemini/config/`.

Released under the [MIT](./LICENSE) license.
