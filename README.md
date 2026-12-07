# agy-audit

[![CI](https://github.com/daylight555/agy-audit/actions/workflows/ci.yml/badge.svg)](https://github.com/daylight555/agy-audit/actions/workflows/ci.yml)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

[English](./README.en.md) | 简体中文

**agy-audit** 是一组面向 **Google Antigravity (App / CLI / IDE)** 的零依赖 Node.js ESM 插件套件，包含 **`agy-review`** 与 **`agy-doctor`**，精准补齐 Antigravity 相对 Codex CLI 在**独立对抗式代码审查**与**配置静态体检**上的工程短板。

---

## 核心设计原则

1. **零 Hook 延迟税**：两个插件均为 **0 Hook、0 MCP、0 常驻 `rules/AGENTS.md`**，不会与 `agy-cmd`、`agy-dart` 等已有插件叠加同步阻塞钩子延迟，也不会消耗常驻 Rules 预算。
2. **确定性脚本 + 受限 Subagent**：将 `git diff` 采集、配置 Schema 与陷阱扫描下沉到零依赖 Node.js ESM 脚本；审查由物理只读的独立 Subagent 在干净上下文里完成，消除主会话自审偏误。
3. **安全安装不碰 `config.json`**：安装脚本仅复制或软链插件目录到 `~/.gemini/config/plugins/`，绝不手改 `~/.gemini/config/config.json`，避免覆盖并发权限或用户设置。

---

## 插件一览

| 插件 | 对标能力 | 组件构成 | 运行时开销 |
| :--- | :--- | :--- | :--- |
| **`agy-review`** | `codex review`（`--uncommitted` / `--base` / `--commit`） | `agents/code-reviewer.md`<br>`skills/agy-review/SKILL.md`<br>`scripts/collect-diff.mjs` | 0 Hook / 0 MCP / 0 Rule |
| **`agy-doctor`** | `codex doctor --json` + `--strict-config` | `skills/agy-doctor/SKILL.md`<br>`scripts/doctor.mjs` | 0 Hook / 0 MCP / 0 Rule |

---

## 快速安装

环境要求：**Node.js >= 20**（零第三方依赖，无需 `npm install`）。

```bash
# 1. 克隆仓库
git clone https://github.com/daylight555/agy-audit.git
cd agy-audit

# 2. 复制安装到 ~/.gemini/config/plugins/（推荐，独立副本）
npm run install:plugins

# 或：开发态软链安装（修改本仓库代码即时生效）
npm run install:link

# 仅安装单个插件
node scripts/install.mjs --plugin agy-review
node scripts/install.mjs --plugin agy-doctor
```

卸载：

```bash
npm run uninstall:plugins
```

安装完成后无需重启 Antigravity，下一轮对话自动加载；可在 Antigravity 的 **Customizations / Plugins** 页面独立启停。

---

## agy-review

解决主会话“自己写完自己审”的确认偏误问题：

* **独立只读 Subagent（`code-reviewer`）**：工具集严格白名单为 `read_file`、`run_command`、`send_message`（无写文件工具，`commandExecutionPolicy: sandbox`），按 `P0` / `P1` / `P2` 严格分级，每条必带 `file:line` 与触发路径；无真 bug 直接输出 `LGTM`，禁止凑数。
* **确定性 Diff 采集器（`collect-diff.mjs`）**：
  * 支持 `--uncommitted`（含未提交 / 未跟踪 / unborn HEAD）、`--base <ref|auto>`、`--commit [sha]`（含 merge commit）、`--files` 过滤、`--max-bytes` 字节预算与 `--json` 输出。
  * 自动跳过二进制文件、lockfile 与压缩产物，按命名约定自动发现变更代码关联的测试文件。
  * 退出码语义明确：`0` 有改动、`2` 无可审改动、`1` 参数或 Git 错误。
* **修复复审闭环**：支持 `--fix` 仅修 `P0`/`P1`，重跑测试后把最新 diff 发回**同一个** `code-reviewer` subagent 复审。

### 使用方式

在 Antigravity 对话中直接说：
* `用 agy-review 审查当前未提交的代码改动`
* `用 agy-review 对比 main 分支做一次严格审查，只修 P0 和 P1 问题`
* `用 agy-review 审查最近一次 commit 的 diff`

或直接命令行调用：

```bash
node plugins/agy-review/scripts/collect-diff.mjs --uncommitted
node plugins/agy-review/scripts/collect-diff.mjs --base main --json
node plugins/agy-review/scripts/collect-diff.mjs --commit HEAD
```

---

## agy-doctor

面向 Antigravity 全局配置（`~/.gemini/config/`、`~/.gemini/antigravity-cli/`）与当前仓库（`.agents/`、`AGENTS.md`、`GEMINI.md`）的 7 大类静态体检引擎：

1. **Plugin 清单与结构**：JSONC 解析、全局 `name` 冲突（静默丢弃）、未知顶层字段预警、`logo` 相对路径与越界校验、`suggestedPrompts` 数量校验、原生插件误放 `hooks/hooks.json` 导致静默不加载检测。
2. **Hooks 语法与跨插件叠加分析**：校验仅使用 AGY 合法 6 事件（捕获误抄 `PreCompact`/`SubagentStart` 等）、grouped vs flat 结构、matcher 正则合法性、仅支持 `type: "command"`，以及多插件同步 `PreToolUse` 重叠与多 `Stop` 钩子风险预警。
3. **自定义 Subagent 防挂死体检**：校验 `agents/*.md` 的 `tools` 白名单（直接拦截 AGY 拼错工具名导致 subagent 挂死 bug）、`model` 与 `commandExecutionPolicy` 枚举值。
4. **Rules 体积与常驻预算**：校验单文件 24,000 字节硬上限；按 frontmatter `trigger` 精确区分 `always_on` 与条件规则（如 `model_decision`），仅将 `always_on` 计入 20,000 token 常驻预算。
5. **Skills 元数据与重名覆盖**：校验 `SKILL.md` 必填 `name`/`description` 与跨作用域同名阴影覆盖。
6. **MCP 命名空间与传输协议**：全局 server 重名冲突、遗留 `/sse` 地址提示、`eager: true` 工具前缀体量预警。
7. **App / CLI 配置与权限规则**：`config.json` `0600` 权限位与失效条目检查、`Deny > Ask > Allow` 覆盖阴影冲突、`command(...)` 含 `$(...)`/反引号/`{a,b}` 静默退化为 exact match 预警。

### 使用方式

在 Antigravity 对话中直接说：
* `运行 agy-doctor 全面体检我的 Antigravity 全局配置和当前仓库`
* `用 agy-doctor 严格模式检查已装插件、hooks 和自定义 subagent 有没有隐患`

或直接命令行调用（适合接入 CI）：

```bash
node plugins/agy-doctor/scripts/doctor.mjs --workspace .
node plugins/agy-doctor/scripts/doctor.mjs --workspace . --strict --json
```

---

## 仓库结构与本地测试

```text
agy-audit/
├── .github/workflows/ci.yml
├── scripts/install.mjs
├── plugins/
│   ├── agy-review/
│   └── agy-doctor/
└── test/
    ├── collect-diff.test.mjs
    ├── doctor.test.mjs
    └── install.test.mjs
```

运行全部单元测试（均在隔离临时目录执行，不触碰本机配置）：

```bash
npm test
```

---

## 路线图

* **`agy-guard`**（规划中）：可测试策略规则（对标 Codex `.rules` 的 `match`/`not_match` 单测）+ 仓库 `.agents/hooks.json` SHA-256 信任门禁 + 轻量 `PreToolUse` 环境变量隔离。
* **`agy-worktree`**（规划中）：面向 `agy` CLI 的隔离 Git Worktree 生命周期与 `git apply --check` 预检合回。

## License

[MIT](./LICENSE)
