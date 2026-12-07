# Changelog

All notable changes to **agy-audit** will be documented in this file.

## [0.1.0] - 2026-12-07

### Added
- **`agy-review` plugin**:
  - Dedicated read-only `code-reviewer` subagent (`tools: [read_file, run_command, send_message]`, `sandbox` policy, P0/P1/P2 + `LGTM` rubric).
  - Zero-dependency ESM diff collector (`scripts/collect-diff.mjs`) supporting `--uncommitted`, `--base <ref|auto>`, `--commit [sha]`, `--files`, `--max-bytes`, `--include-lockfiles`, `--json`, binary/lockfile filtering, and related test discovery.
  - Orchestration skill (`skills/agy-review/SKILL.md`) with anti-self-review rule and `--fix` re-verify loop.
- **`agy-doctor` plugin**:
  - Zero-dependency ESM static diagnostic engine (`scripts/doctor.mjs`) covering 7 check suites: plugin manifests & misplaced `hooks/hooks.json`, 6-event hook schema & cross-plugin sync stacking, custom subagent tool-name hang prevention, per-file 24KB & `always_on` 20k-token rules budget, skills metadata & collisions, MCP namespace & `/sse` warnings, and config permissions / `Deny > Ask > Allow` shadowing / exact-match degradation.
  - CLI `--strict` and `--json` flags plus orchestration skill (`skills/agy-doctor/SKILL.md`).
- **Installer & test suite**:
  - Portable `scripts/install.mjs` supporting `--mode copy|link`, `--plugin`, `--uninstall`, `--dry-run` without touching `~/.gemini/config/config.json`.
  - 15 isolated `node:test` unit tests and GitHub Actions CI across Node.js 20 and 22.
