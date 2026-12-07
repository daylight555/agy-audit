# agy-review

Antigravity 的独立代码审查插件，纯 Node.js ESM，不挂后台 hook 也不启 MCP。

里面有三样东西：
- `agents/code-reviewer.md`：只读审查 subagent（工具白名单只有 `read_file`、`run_command`、`send_message`，跑在 `sandbox` 下）。
- `scripts/collect-diff.mjs`：采集 `--uncommitted`、`--base`、`--commit` 的 diff，跳过二进制和 lockfile，顺带列出关联测试。
- `skills/agy-review/SKILL.md`：约束主会话不要自审，支持 `--fix` 修完 P0/P1 后回传同一个 subagent 复审。

单独跑采集脚本：

```bash
node scripts/collect-diff.mjs --uncommitted
node scripts/collect-diff.mjs --base main
node scripts/collect-diff.mjs --commit HEAD --json
```
