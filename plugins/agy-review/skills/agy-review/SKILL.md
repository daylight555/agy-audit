---
name: agy-review
description: >-
  Run an independent, Codex-style adversarial code review (--uncommitted, --base,
  or --commit) using a deterministic diff collector and a dedicated read-only
  code-reviewer subagent, with optional P0/P1 fix-and-reverify loop.
---

# agy-review

Perform high-signal, bias-free code review by separating **change collection** (deterministic Node.js script) from **adversarial inspection** (isolated read-only `code-reviewer` subagent).

## Core Rule: Never Self-Review

Do **not** review code you just wrote inside the main conversation context. Always delegate inspection to the bundled `code-reviewer` subagent so it starts with a clean slate and zero confirmation bias.

## Workflow

### 1. Determine review scope
Map the user's request to one mode:
- Default / working tree changes -> `--uncommitted`
- Branch / PR diff against base -> `--base <ref>` (or `--base auto`)
- Specific commit -> `--commit <sha>` (or `--commit HEAD`)

### 2. Collect deterministic diff packet
Run the bundled script (prefer the installed plugin path, falling back to `<this-skill-dir>/../../scripts/collect-diff.mjs`):

```bash
node ~/.gemini/config/plugins/agy-review/scripts/collect-diff.mjs --cwd "<workspace>" <mode-args>
```

- If exit code is **`2`** (empty diff): report cleanly that there are no changes in scope and stop.
- If the output contains `[TRUNCATED]` or `budget-exceeded` files: pass the list of skipped/truncated files to the reviewer so it can inspect them directly via `read_file` or request a scoped `--files` re-run.

### 3. Delegate to the isolated `code-reviewer` subagent
Call `invoke_subagent`:
- `TypeName`: `"code-reviewer"`
- `Role`: `"Adversarial Code Reviewer"`
- `Workspace`: `"inherit"`
- `Prompt`: Include **only**:
  1. Target repository path and review scope (`--uncommitted` / `--base` / `--commit`).
  2. Any explicit user requirements or acceptance criteria (verbatim — **no** main-session excuses, justifications, or reasoning traces).
  3. The full diff packet produced by `collect-diff.mjs` (or its saved file path if oversized).

Stop calling tools and wait for the subagent's report.

### 4. Present findings or run `--fix` loop
- **Review-only request**: Present the reviewer's `Verdict` and findings concisely with clickable `file://` links to exact lines. Do not soften `P0`/`P1` findings.
- **Fix loop (`--fix` / "修完再复审")**:
  1. Fix **only** `P0` and `P1` findings in the main session (skip `P2` unless explicitly requested).
  2. Run the project's relevant tests/checks.
  3. Re-run `collect-diff.mjs` with the same scope.
  4. Send the refreshed diff + raw test results back to the **same** `code-reviewer` subagent using `send_message` (keep max 2 fix rounds before escalating remaining disagreements to the user).
