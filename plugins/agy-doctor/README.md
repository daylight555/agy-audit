# agy-doctor

对标 `codex doctor --json` 与 `--strict-config` 的 Antigravity 静态配置体检插件（0 Hook、0 MCP、0 常驻 Rule）。

## 7 大检查项

1. **Plugin 清单与结构**：JSONC 解析、全局 `name` 冲突、未知顶层字段预警、`logo` 相对路径与后缀校验、`suggestedPrompts` 数量限制、原生插件误把 `hooks.json` 放进 `hooks/` 子目录检测。
2. **Hooks 语法与跨插件叠加分析**：校验仅使用 AGY 合法 6 事件、grouped vs flat 结构、`type: "command"` 限制，以及多插件同步 `PreToolUse` 重叠 / 多 `Stop` 钩子风险预警。
3. **自定义 Subagent 防挂死体检**：校验 `agents/*.md` frontmatter 的 `tools` 白名单，防止拼错工具名触发 AGY subagent 挂死 bug。
4. **Rules 体积与总预算**：单文件 24,000 字节硬上限与 20,000 token 常驻预算估算。
5. **Skills 元数据与重名覆盖**：校验 `SKILL.md` frontmatter 必填字段及跨作用域同名覆盖。
6. **MCP 命名空间与传输协议**：全局 server 重名冲突、遗留 `/sse` 地址提示、`eager: true` 工具前缀体量提示。
7. **App / CLI 配置与权限规则**：`config.json` 权限位（`0600`）与过期条目检查、`Deny > Ask > Allow` 覆盖冲突、以及 `command(...)` 中 `$(...)`/反引号/`{a,b}` 静默退化为 exact match 预警。

## 命令行单独调用

```bash
node scripts/doctor.mjs --workspace .
node scripts/doctor.mjs --workspace . --strict --json
```
