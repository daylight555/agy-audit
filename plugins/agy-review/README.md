# agy-review

对标 `codex review` 的 Antigravity 独立对抗式代码审查插件（0 Hook、0 MCP、0 常驻 Rule）。

## 包含组件

* **`agents/code-reviewer.md`**：物理只读的专用审查 Subagent（工具集严格限定为 `read_file`、`run_command`、`send_message`，运行于 `sandbox` 策略，无写文件权限）。
* **`scripts/collect-diff.mjs`**：零依赖 Node.js ESM 采集脚本，支持 `--uncommitted`、`--base <ref|auto>`、`--commit <sha>`、`--files`、`--max-bytes`、`--json`，自动跳过二进制/lockfile/压缩产物并发现关联测试文件。
* **`skills/agy-review/SKILL.md`**：主会话编排规程，禁止主会话自审，支持 `--fix` 仅修 P0/P1 后回传同一审查 Subagent 复审。

## 命令行单独调用

```bash
node scripts/collect-diff.mjs --uncommitted
node scripts/collect-diff.mjs --base main
node scripts/collect-diff.mjs --commit HEAD --json
```
