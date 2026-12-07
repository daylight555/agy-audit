# agy-doctor

Antigravity 配置静态检查插件，纯 Node.js ESM，不挂后台 hook 也不启 MCP。

用来扫全局 `~/.gemini/config/`、CLI 配置和当前仓库里的配置隐患，包括自定义 subagent 拼错 `tools` 卡死风险、`plugin.json` 重名和未知字段、`hooks.json` 路径/事件/正则及多插件同步叠加、规则 24KB 和 `always_on` 20k token 预算、Skill/MCP 冲突，以及权限覆盖与精确匹配退化。

命令行直接跑：

```bash
node scripts/doctor.mjs --workspace .
node scripts/doctor.mjs --workspace . --strict --json
```
