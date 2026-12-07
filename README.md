# agy-audit

[![CI](https://github.com/daylight555/agy-audit/actions/workflows/ci.yml/badge.svg)](https://github.com/daylight555/agy-audit/actions/workflows/ci.yml)

[English](./README.en.md)

两个给 Antigravity 用的小插件：`agy-review` 和 `agy-doctor`。

我平时用 Antigravity App，机器上已经装了 `agy-cmd` 和 `agy-dart`，同步 hook 基本已经挂满了。用下来最烦的两件事，一是让当前对话自己审刚写完的代码，经常顺着原来的思路蒙混过去；二是 Antigravity 的配置很容易静默失效，比如原生插件把 `hooks.json` 放进子目录不会报错但不加载，自定义 subagent 的 `tools` 拼错一个字母甚至会直接卡死。

所以写了这两个纯 Node.js ESM 插件，没有第三方依赖，也没挂任何 hook 或 MCP，平时不占延迟和常驻规则额度，要用的时候再叫出来。

## 安装

需要 Node.js 20 或更高版本，不用跑 `npm install`：

```bash
git clone https://github.com/daylight555/agy-audit.git
cd agy-audit

# 复制到 ~/.gemini/config/plugins/（默认）
npm run install:plugins

# 或者建软链，改完仓库代码直接生效
npm run install:link
```

只装其中一个，或者卸载：

```bash
node scripts/install.mjs --plugin agy-review
npm run uninstall:plugins
```

脚本不会动 `~/.gemini/config/config.json`。装完不用重启 Antigravity，下一轮对话就能识别，启停去软件的 Customizations 页面点开关就行。

## agy-review

把“采 diff”和“审代码”拆开。脚本负责稳定导出改动，审查交给插件自带的 `code-reviewer` subagent 在干净上下文里做。

这个 subagent 的工具列表只给了 `read_file`、`run_command` 和 `send_message`，跑在 `sandbox` 下，本身没有写文件权限。审查结果只报 `P0`、`P1` 和最多 3 条 `P2`，每条都要指到具体文件和行号；没查出真毛病就直接回 `LGTM`，不凑字数。

在对话里直接叫它就行，比如：

- `用 agy-review 审查当前未提交的改动`
- `用 agy-review 对比 main 分支审一遍，只修 P0 和 P1`
- `用 agy-review 看一下最近一次 commit`

如果你让它修问题，主会话只改 `P0`/`P1`，跑完测试再把新 diff 发回同一个 `code-reviewer` 复审。

采集脚本也可以单独跑，支持 `--uncommitted`、`--base`、`--commit`、`--files`、`--max-bytes` 和 `--json`，默认跳过二进制文件、lockfile 和压缩产物，顺手找一下可能相关的测试文件。没有改动时退出码是 `2`，正常是 `0`，出错是 `1`：

```bash
node plugins/agy-review/scripts/collect-diff.mjs --uncommitted
node plugins/agy-review/scripts/collect-diff.mjs --base main --json
node plugins/agy-review/scripts/collect-diff.mjs --commit HEAD
```

## agy-doctor

静态扫一遍 `~/.gemini/config/`、`~/.gemini/antigravity-cli/` 和当前工作区的 `.agents/`、`AGENTS.md`、`GEMINI.md`，专门抓 Antigravity 那些容易踩但平时不报错的坑：

- 自定义 subagent 的 `tools` 里写了不认识的工具名（容易导致 subagent 一直 hang 住），或者 `model` / `commandExecutionPolicy` 填错了值
- `plugin.json` 重名被静默丢弃、写了不会被读取的顶层字段、`logo` 路径越界或缺失，以及原生插件把 `hooks.json` 误放进 `hooks/` 子目录
- `hooks.json` 抄进了 Antigravity 不支持的事件（比如 `PreCompact`、`SubagentStart`）、分组格式写反、matcher 正则非法，或者多个启用插件同时挂了 `PreToolUse` / `Stop` 导致同步串行叠延迟
- 规则文件超过 24,000 字节被截断，或者 `always_on` 规则合计逼近 20,000 token 上限（带 `trigger: model_decision` 的条件规则不会误算进来）
- Skill 缺 frontmatter 或跨作用域重名、MCP server 全局重名或还在用不支持的 `/sse` 地址、`config.json` 权限位不是 `0600`
- 权限规则里高优先级把低优先级盖掉了（`Deny > Ask > Allow`），或者 `command(...)` 里混了 `$(...)`、反引号、`{a,b}` 导致前缀匹配静默退化成整行精确匹配

对话里直接说 `运行 agy-doctor 体检我的配置` 就行，也可以直接跑命令行（加 `--strict` 后只要有 warning 就会返回非零退出码，方便放进 CI）：

```bash
node plugins/agy-doctor/scripts/doctor.mjs --workspace .
node plugins/agy-doctor/scripts/doctor.mjs --workspace . --strict --json
```

## 测试与协议

```bash
npm test
```

测试都在临时目录里跑，不会碰你本机的 `~/.gemini/config/`。后面如果继续补，可能会再做个专门管策略单测和 hook 信任的 `agy-guard`，看实际用下来的需要再定。

代码按 [MIT](./LICENSE) 协议开源。
