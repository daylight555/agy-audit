import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  estimateTokens,
  parseFrontmatter,
  parseJsonc,
  runDoctor,
} from "../plugins/agy-doctor/scripts/doctor.mjs";
import { installPlugins } from "../scripts/install.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const DOCTOR_SCRIPT = path.resolve(REPO_ROOT, "plugins", "agy-doctor", "scripts", "doctor.mjs");

function makeSandbox() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "agy-doctor-test-"));
  const configDir = path.join(base, "config");
  const cliConfigDir = path.join(base, "cli");
  const workspace = path.join(base, "workspace");
  fs.mkdirSync(path.join(configDir, "plugins"), { recursive: true });
  fs.mkdirSync(cliConfigDir, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  return { base, configDir, cliConfigDir, workspace };
}

function writeJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(obj, null, 2));
}

test("parseJsonc handles comments, URLs inside strings, and trailing commas", () => {
  const parsed = parseJsonc(`{
    // comment
    "name": "demo",
    "homepage": "https://example.com//keep", /* block comment */
    "suggestedPrompts": ["one", "two",],
  }`);
  assert.equal(parsed.name, "demo");
  assert.equal(parsed.homepage, "https://example.com//keep");
  assert.deepEqual(parsed.suggestedPrompts, ["one", "two"]);
});

test("parseFrontmatter parses folded descriptions and YAML tool lists", () => {
  const fm = parseFrontmatter(`---
name: sample-agent
description: >-
  First line
  second line
tools:
  - read_file
  - run_command
subagent: true
---
# Body
`);
  assert.equal(fm.error, null);
  assert.equal(fm.data.name, "sample-agent");
  assert.equal(fm.data.description, "First line second line");
  assert.deepEqual(fm.data.tools, ["read_file", "run_command"]);
  assert.equal(fm.data.subagent, true);
  assert.ok(estimateTokens("你好世界 hello world") > 0);
});

test("our own agy-review and agy-doctor plugins pass runDoctor with 0 ERROR and 0 WARN", (t) => {
  const env = makeSandbox();
  t.after(() => fs.rmSync(env.base, { recursive: true, force: true }));

  installPlugins({ targetDir: path.join(env.configDir, "plugins"), mode: "copy" });
  const cfgPath = path.join(env.configDir, "config.json");
  writeJson(cfgPath, { plugins: { "agy-review": { enabled: true }, "agy-doctor": { enabled: true } } });
  fs.chmodSync(cfgPath, 0o600);

  const report = runDoctor({
    configDir: env.configDir,
    cliConfigDir: env.cliConfigDir,
    workspace: env.workspace,
  });

  assert.equal(report.summary.pluginsTotal, 2);
  assert.equal(report.summary.customAgents, 1);
  assert.equal(report.summary.skillsDiscovered, 2);
  assert.equal(report.summary.counts.ERROR, 0, JSON.stringify(report.findings, null, 2));
  assert.equal(report.summary.counts.WARN, 0, JSON.stringify(report.findings, null, 2));
});

test("runDoctor catches all 7 Antigravity trap categories", (t) => {
  const env = makeSandbox();
  t.after(() => fs.rmSync(env.base, { recursive: true, force: true }));

  // Plugin A: unknown field, missing logo, misplaced hooks/hooks.json, bad subagent tool (hang risk), MCP collision
  const plugA = path.join(env.configDir, "plugins", "alpha");
  writeJson(path.join(plugA, "plugin.json"), {
    name: "dup-name",
    description: "Plugin A",
    logo: "assets/missing.svg",
    keywords: ["extra-field"],
    suggestedPrompts: ["1", "2", "3", "4"],
  });
  writeJson(path.join(plugA, "hooks", "hooks.json"), {
    bad: { SessionStart: [{ type: "command", command: "echo hi" }] },
  });
  fs.mkdirSync(path.join(plugA, "agents"), { recursive: true });
  fs.writeFileSync(
    path.join(plugA, "agents", "broken.md"),
    `---
name: broken-agent
description: Has misspelled tool
tools:
  - read_file
  - bash
model: ultra-fake
---
# Prompt
`,
  );
  writeJson(path.join(plugA, "mcp_config.json"), {
    mcpServers: {
      shared: { url: "https://example.com/sse" },
    },
  });

  // Plugin B: colliding name, invalid hook event, ungrouped PreToolUse, grouped Stop, overlapping PreToolUse + Stop, MCP collision
  const plugB = path.join(env.configDir, "plugins", "beta");
  writeJson(path.join(plugB, "plugin.json"), {
    name: "dup-name",
    description: "Plugin B",
    logo: "../../escape.svg",
  });
  writeJson(path.join(plugB, "hooks.json"), {
    betaHook: {
      PreCompact: [{ type: "command", command: "echo nope" }],
      PreToolUse: [
        { type: "command", command: "echo ungrouped-bug" },
        { matcher: "(run_command|edit_file).*", hooks: [{ type: "command", command: "echo b" }] },
        { matcher: "[unclosed", hooks: [{ type: "command", command: "echo bad-regex" }] },
      ],
      Stop: [
        { type: "command", command: "echo stop-b" },
        { matcher: "*", hooks: [{ type: "command", command: "echo wrong-group" }] },
      ],
    },
  });
  writeJson(path.join(plugB, "mcp_config.json"), {
    mcpServers: {
      shared: { command: "node", args: ["server.mjs"] },
    },
  });

  // Workspace hooks overlapping PreToolUse + Stop, oversized rule (>24KB), shadowed & degraded permission rules
  writeJson(path.join(env.workspace, ".agents", "hooks.json"), {
    wsHook: {
      PreToolUse: [
        { matcher: "run_command|edit_file", hooks: [{ type: "http", command: "echo ws" }] },
      ],
      Stop: [{ type: "command", command: "echo stop-ws" }],
    },
  });
  fs.writeFileSync(path.join(env.workspace, "AGENTS.md"), "a".repeat(25_000));
  writeJson(path.join(env.cliConfigDir, "settings.json"), {
    permissions: {
      allow: ["command(git status)", "command(echo $(whoami))"],
      ask: ["command(*)"],
      deny: ["command(git)"],
    },
  });

  const report = runDoctor({
    configDir: env.configDir,
    cliConfigDir: env.cliConfigDir,
    workspace: env.workspace,
  });

  const codes = new Set(report.findings.map((f) => f.code));
  for (const expected of [
    "PLUGIN_NAME_COLLISION",
    "PLUGIN_UNKNOWN_FIELDS",
    "PLUGIN_INVALID_LOGO_PATH",
    "PLUGIN_MISSING_LOGO",
    "PLUGIN_EXTRA_PROMPTS",
    "HOOKS_MISPLACED_SUBDIR",
    "HOOKS_UNKNOWN_EVENT",
    "HOOKS_MISSING_GROUP_WRAPPER",
    "HOOKS_UNEXPECTED_GROUP_WRAPPER",
    "HOOKS_INVALID_MATCHER_REGEX",
    "HOOKS_UNSUPPORTED_TYPE",
    "HOOKS_PRETOOL_OVERLAP",
    "HOOKS_MULTI_STOP",
    "AGENT_UNKNOWN_TOOL_HANG_RISK",
    "AGENT_UNKNOWN_MODEL",
    "RULE_EXCEEDS_24KB_CAP",
    "MCP_NAME_COLLISION",
    "MCP_LEGACY_SSE_URL",
    "PERMISSION_DENY_SHADOWS_ALLOW",
    "PERMISSION_ASK_SHADOWS_ALLOW",
    "PERMISSION_EXACT_MATCH_DEGRADATION",
  ]) {
    assert.ok(codes.has(expected), `Expected finding code ${expected}; got: ${[...codes].join(", ")}`);
  }
});

test("conditional rules (trigger: model_decision) are excluded from always_on token budget", (t) => {
  const env = makeSandbox();
  t.after(() => fs.rmSync(env.base, { recursive: true, force: true }));

  const plug = path.join(env.configDir, "plugins", "cond");
  writeJson(path.join(plug, "plugin.json"), { name: "cond", description: "Conditional rule test" });
  fs.mkdirSync(path.join(plug, "rules"), { recursive: true });
  fs.writeFileSync(
    path.join(plug, "rules", "conditional.md"),
    `---\ntrigger: model_decision\ndescription: Only loaded on demand\n---\n${"word ".repeat(2000)}\n`,
  );
  fs.writeFileSync(path.join(env.configDir, "AGENTS.md"), "Always on short rule.\n");

  const report = runDoctor({
    configDir: env.configDir,
    cliConfigDir: env.cliConfigDir,
    workspace: env.workspace,
  });

  assert.equal(report.summary.alwaysOnRulesFiles, 1);
  assert.equal(report.summary.conditionalRulesFiles, 1);
  assert.ok(report.summary.rulesEstimatedTokens < 50, `Expected small always-on budget, got ${report.summary.rulesEstimatedTokens}`);
});

test("CLI --strict fails on warnings while non-strict succeeds when there are no errors", (t) => {
  const env = makeSandbox();
  t.after(() => fs.rmSync(env.base, { recursive: true, force: true }));

  const plug = path.join(env.configDir, "plugins", "warn-only");
  writeJson(path.join(plug, "plugin.json"), {
    name: "warn-only",
    description: "Triggers only a warning",
    keywords: ["warn"],
  });

  const normal = spawnSync(
    process.execPath,
    [DOCTOR_SCRIPT, "--config-dir", env.configDir, "--cli-config-dir", env.cliConfigDir, "--workspace", env.workspace],
    { encoding: "utf8" },
  );
  assert.equal(normal.status, 0);

  const strict = spawnSync(
    process.execPath,
    [
      DOCTOR_SCRIPT,
      "--config-dir",
      env.configDir,
      "--cli-config-dir",
      env.cliConfigDir,
      "--workspace",
      env.workspace,
      "--strict",
      "--json",
    ],
    { encoding: "utf8" },
  );
  assert.equal(strict.status, 1);
  const parsed = JSON.parse(strict.stdout);
  assert.equal(parsed.summary.counts.ERROR, 0);
  assert.equal(parsed.summary.counts.WARN, 1);
});
