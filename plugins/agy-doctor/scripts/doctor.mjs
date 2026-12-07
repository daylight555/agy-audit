#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const ALLOWED_PLUGIN_FIELDS = new Set([
  "name",
  "displayName",
  "version",
  "description",
  "logo",
  "suggestedPrompts",
  "author",
  "homepage",
  "repository",
  "disabled",
]);

export const VALID_LOGO_EXTS = new Set([".png", ".svg", ".jpg", ".jpeg", ".webp"]);

export const VALID_HOOK_EVENTS = new Set([
  "SessionStart",
  "PreToolUse",
  "PostToolUse",
  "PreInvocation",
  "PostInvocation",
  "Stop",
]);

export const GROUPED_HOOK_EVENTS = new Set(["PreToolUse", "PostToolUse"]);

export const KNOWN_AGY_TOOLS = new Set([
  "read_file",
  "write_file",
  "edit_file",
  "run_command",
  "manage_task",
  "send_message",
  "invoke_subagent",
  "define_subagent",
  "manage_subagents",
  "search_web",
  "call_mcp_tool",
  "list_resources",
  "read_resource",
  "ask_question",
  "schedule",
  "update_focus",
  "update_steps",
  "swarm",
  "run_workflow",
  "list_plugin_accounts",
  "search_marketplace",
]);

export const VALID_AGENT_MODELS = new Set(["inherit", "flash", "flash_lite", "pro"]);
export const VALID_EXEC_POLICIES = new Set(["off", "auto", "eager", "sandbox"]);

const RULE_FILE_CAP_BYTES = 24_000;
const RULE_FILE_WARN_BYTES = 18_000;
const RULES_BUDGET_TOKENS = 20_000;
const RULES_WARN_TOKENS = 14_000;
const EAGER_MCP_WARN_COUNT = 12;

export function stripJsonc(text) {
  let out = "";
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < text.length && text[i] !== "\n") i += 1;
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  // Strip trailing commas outside strings
  let cleaned = "";
  inString = false;
  escaped = false;
  for (let j = 0; j < out.length; j += 1) {
    const ch = out[j];
    if (inString) {
      cleaned += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ",") {
      let k = j + 1;
      while (k < out.length && /\s/.test(out[k])) k += 1;
      if (out[k] === "}" || out[k] === "]") {
        continue;
      }
    }
    cleaned += ch;
  }

  return cleaned;
}

export function parseJsonc(text) {
  return JSON.parse(stripJsonc(text));
}

function unquoteYamlScalar(raw) {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  if (s === "true") return true;
  if (s === "false") return false;
  if (s === "null" || s === "~") return null;
  return s;
}

export function parseFrontmatter(markdown) {
  const normalized = markdown.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { hasFrontmatter: false, data: {}, error: null };
  }
  const endIdx = normalized.indexOf("\n---", 4);
  if (endIdx === -1) {
    return { hasFrontmatter: true, data: {}, error: "Unterminated YAML frontmatter (missing closing ---)" };
  }
  const block = normalized.slice(4, endIdx);
  const lines = block.split("\n");
  const data = {};

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith("#")) {
      i += 1;
      continue;
    }
    const keyMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!keyMatch) {
      i += 1;
      continue;
    }
    const key = keyMatch[1];
    const rest = keyMatch[2].trim();

    if (rest === ">" || rest === ">-" || rest === "|" || rest === "|-") {
      const chunks = [];
      i += 1;
      while (i < lines.length && (/^\s+/.test(lines[i]) || lines[i].trim() === "")) {
        chunks.push(lines[i].trim());
        i += 1;
      }
      data[key] = chunks.filter(Boolean).join(rest.startsWith(">") ? " " : "\n");
      continue;
    }

    if (rest.startsWith("[") && rest.endsWith("]")) {
      const inner = rest.slice(1, -1).trim();
      data[key] = inner
        ? inner.split(",").map((item) => String(unquoteYamlScalar(item)))
        : [];
      i += 1;
      continue;
    }

    if (rest === "") {
      const items = [];
      i += 1;
      while (i < lines.length) {
        const nextLine = lines[i];
        if (!nextLine.trim() || nextLine.trim().startsWith("#")) {
          i += 1;
          continue;
        }
        const listMatch = nextLine.match(/^\s+-\s+(.+)$/);
        if (listMatch) {
          items.push(unquoteYamlScalar(listMatch[1]));
          i += 1;
          continue;
        }
        if (/^\s+/.test(nextLine)) {
          // Nested object or continuation inside list; consume gracefully
          i += 1;
          continue;
        }
        break;
      }
      data[key] = items;
      continue;
    }

    data[key] = unquoteYamlScalar(rest);
    i += 1;
  }

  return { hasFrontmatter: true, data, error: null };
}

export function estimateTokens(text) {
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.ceil(cjk / 1.5 + other / 4);
}

function safeReaddir(dirPath) {
  try {
    return fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }
}

function findWorkspaceRootDirs(workspace) {
  if (!workspace || !fs.existsSync(workspace)) return [];
  const candidates = [".agents", ".agent", "_agents", "_agent"];
  return candidates
    .map((name) => path.join(workspace, name))
    .filter((p) => fs.existsSync(p) && fs.statSync(p).isDirectory());
}

function findGitRoot(startDir) {
  let cur = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(cur, ".git"))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return path.resolve(startDir);
    cur = parent;
  }
}

function parsePermissionRule(raw) {
  if (typeof raw !== "string") return null;
  const match = raw.match(/^([a-z_]+)\((.*)\)$/s);
  if (!match) return null;
  return { action: match[1], target: match[2], raw };
}

function ruleShadows(higher, lower) {
  if (higher.action !== lower.action) return false;
  if (higher.target === "*") return true;
  if (higher.target === lower.target) return true;
  if (
    higher.action === "command" &&
    !higher.target.startsWith("regex:") &&
    !lower.target.startsWith("regex:") &&
    lower.target.startsWith(`${higher.target} `)
  ) {
    return true;
  }
  return false;
}

function hasExactMatchDegradation(commandTarget) {
  if (commandTarget.startsWith("regex:")) return false;
  return /\$\(|`|\$\(\(|<\(|>\(|\{[^},]+,[^}]+\}/.test(commandTarget);
}

function splitTopLevelAlternation(pattern) {
  const parts = [];
  let current = "";
  let parenDepth = 0;
  let inClass = false;
  let escaped = false;

  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      current += ch;
      escaped = true;
      continue;
    }
    if (inClass) {
      current += ch;
      if (ch === "]") inClass = false;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      current += ch;
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
      current += ch;
      continue;
    }
    if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      current += ch;
      continue;
    }
    if (ch === "|" && parenDepth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function compileMatcherRegex(matcher) {
  const m = (matcher || "*").trim();
  if (m === "" || m === "*") return { ok: true, isWildcard: true, regex: null };
  try {
    return { ok: true, isWildcard: m === ".*", regex: new RegExp(`^(?:${m})$`) };
  } catch (err) {
    return { ok: false, isWildcard: false, regex: null, error: err.message };
  }
}

function extractLiteralCandidates(pattern) {
  const tokens = splitTopLevelAlternation(pattern);
  const literals = [];
  for (const tok of tokens) {
    if (/^[A-Za-z0-9_.-]+$/.test(tok)) {
      literals.push(tok);
    }
  }
  return literals;
}

function matchersCanOverlap(a, b) {
  const ca = compileMatcherRegex(a);
  const cb = compileMatcherRegex(b);
  if (!ca.ok || !cb.ok) return false;
  if (ca.isWildcard || cb.isWildcard) return true;

  const ta = splitTopLevelAlternation(a);
  const tb = splitTopLevelAlternation(b);
  for (const x of ta) {
    if (tb.includes(x)) return true;
  }
  for (const lit of extractLiteralCandidates(a)) {
    if (cb.regex.test(lit)) return true;
  }
  for (const lit of extractLiteralCandidates(b)) {
    if (ca.regex.test(lit)) return true;
  }
  for (const knownTool of KNOWN_AGY_TOOLS) {
    if (ca.regex.test(knownTool) && cb.regex.test(knownTool)) return true;
  }
  return false;
}

export function runDoctor({
  workspace = null,
  configDir = path.join(os.homedir(), ".gemini", "config"),
  cliConfigDir = path.join(os.homedir(), ".gemini", "antigravity-cli"),
} = {}) {
  const findings = [];
  const add = (severity, category, code, message, filePath = null, hint = null) => {
    findings.push({ severity, category, code, message, path: filePath, hint });
  };

  const resolvedConfigDir = path.resolve(configDir);
  const resolvedCliDir = path.resolve(cliConfigDir);
  const resolvedWorkspace = workspace ? path.resolve(workspace) : null;
  const workspaceAgentDirs = findWorkspaceRootDirs(resolvedWorkspace);

  // 0. Load config.json (read-only) to know enabled/disabled plugin states
  const configJsonPath = path.join(resolvedConfigDir, "config.json");
  let configJson = null;
  if (fs.existsSync(configJsonPath)) {
    try {
      configJson = JSON.parse(fs.readFileSync(configJsonPath, "utf8"));
      if (process.platform !== "win32") {
        const mode = fs.statSync(configJsonPath).mode & 0o777;
        if ((mode & 0o077) !== 0) {
          add(
            "WARN",
            "config",
            "CONFIG_PERMISSIONS",
            `config.json has mode 0${mode.toString(8)}; recommended mode is 0600.`,
            configJsonPath,
            "Run `chmod 600 ~/.gemini/config/config.json`.",
          );
        }
      }
    } catch (err) {
      add("ERROR", "config", "CONFIG_INVALID_JSON", `Failed to parse config.json: ${err.message}`, configJsonPath);
    }
  }

  // 1. Discover & audit plugins
  const pluginRoots = [
    { dir: path.join(resolvedConfigDir, "plugins"), scope: "global" },
    ...workspaceAgentDirs.map((d) => ({ dir: path.join(d, "plugins"), scope: "workspace" })),
  ];

  const discoveredPlugins = [];
  const pluginNameMap = new Map();

  for (const root of pluginRoots) {
    for (const entry of safeReaddir(root.dir)) {
      const fullPath = path.join(root.dir, entry.name);
      let isDir = entry.isDirectory();
      if (!isDir && entry.isSymbolicLink()) {
        try {
          isDir = fs.statSync(fullPath).isDirectory();
        } catch {
          add("ERROR", "plugins", "BROKEN_PLUGIN_SYMLINK", `Broken plugin symlink: ${entry.name}`, fullPath);
          continue;
        }
      }
      if (!isDir) continue;

      const manifestPath = path.join(fullPath, "plugin.json");
      if (!fs.existsSync(manifestPath)) continue;

      let manifest = null;
      try {
        manifest = parseJsonc(fs.readFileSync(manifestPath, "utf8"));
      } catch (err) {
        add("ERROR", "plugins", "PLUGIN_INVALID_MANIFEST", `Invalid JSONC in plugin.json: ${err.message}`, manifestPath);
        continue;
      }

      const pluginName = manifest.name || entry.name;
      const cfgEntry = configJson?.plugins?.[entry.name];
      const disabled =
        typeof cfgEntry?.enabled === "boolean" ? !cfgEntry.enabled : Boolean(manifest.disabled);

      discoveredPlugins.push({
        dir: entry.name,
        name: pluginName,
        path: fullPath,
        scope: root.scope,
        disabled,
        manifest,
      });

      if (pluginNameMap.has(pluginName)) {
        add(
          "ERROR",
          "plugins",
          "PLUGIN_NAME_COLLISION",
          `Duplicate plugin name "${pluginName}" collides with ${pluginNameMap.get(pluginName)}; Antigravity silently drops the duplicate.`,
          manifestPath,
          "Give each plugin a unique lowercase kebab-case `name`.",
        );
      } else {
        pluginNameMap.set(pluginName, fullPath);
      }

      const unknownKeys = Object.keys(manifest).filter((k) => !ALLOWED_PLUGIN_FIELDS.has(k));
      if (unknownKeys.length > 0) {
        add(
          "WARN",
          "plugins",
          "PLUGIN_UNKNOWN_FIELDS",
          `plugin.json for "${pluginName}" contains unsupported top-level fields (${unknownKeys.join(", ")}) that Antigravity silently discards.`,
          manifestPath,
          "Move metadata like $schema/keywords/license to package.json or keep only documented plugin.json fields.",
        );
      }

      if (manifest.logo !== undefined) {
        if (typeof manifest.logo !== "string" || /^https?:\/\//i.test(manifest.logo) || path.isAbsolute(manifest.logo)) {
          add(
            "WARN",
            "plugins",
            "PLUGIN_INVALID_LOGO_PATH",
            `logo "${manifest.logo}" must be a relative path inside the plugin directory (URLs and absolute paths are silently rejected).`,
            manifestPath,
          );
        } else {
          const ext = path.extname(manifest.logo).toLowerCase();
          const logoAbs = path.resolve(fullPath, manifest.logo);
          const relLogo = path.relative(path.resolve(fullPath), logoAbs);
          if (!relLogo || relLogo.startsWith("..") || path.isAbsolute(relLogo)) {
            add(
              "WARN",
              "plugins",
              "PLUGIN_INVALID_LOGO_PATH",
              `logo "${manifest.logo}" escapes the plugin directory.`,
              manifestPath,
            );
          } else if (!VALID_LOGO_EXTS.has(ext)) {
            add("WARN", "plugins", "PLUGIN_INVALID_LOGO_EXT", `Unsupported logo extension "${ext}".`, manifestPath);
          } else if (!fs.existsSync(logoAbs)) {
            add("ERROR", "plugins", "PLUGIN_MISSING_LOGO", `Logo file does not exist: ${manifest.logo}`, manifestPath);
          }
        }
      }

      if (manifest.suggestedPrompts !== undefined) {
        if (!Array.isArray(manifest.suggestedPrompts)) {
          add("WARN", "plugins", "PLUGIN_INVALID_PROMPTS", "`suggestedPrompts` should be an array of strings.", manifestPath);
        } else {
          if (manifest.suggestedPrompts.length > 3) {
            add(
              "WARN",
              "plugins",
              "PLUGIN_EXTRA_PROMPTS",
              `suggestedPrompts has ${manifest.suggestedPrompts.length} items; prompts beyond 3 are ignored by the UI.`,
              manifestPath,
            );
          }
          if (manifest.suggestedPrompts.some((p) => typeof p !== "string" || !p.trim())) {
            add("WARN", "plugins", "PLUGIN_EMPTY_PROMPT", "suggestedPrompts contains an empty or non-string entry.", manifestPath);
          }
        }
      }

      const rootHooksPath = path.join(fullPath, "hooks.json");
      const nestedHooksPath = path.join(fullPath, "hooks", "hooks.json");
      if (!fs.existsSync(rootHooksPath) && fs.existsSync(nestedHooksPath)) {
        add(
          "ERROR",
          "hooks",
          "HOOKS_MISPLACED_SUBDIR",
          `Native plugin "${pluginName}" places hooks.json inside hooks/ instead of plugin root; Antigravity will silently never load it.`,
          nestedHooksPath,
          "Move hooks/hooks.json to <plugin_root>/hooks.json.",
        );
      }
    }
  }

  // Config drift check for plugins listed in config.json
  if (configJson?.plugins && typeof configJson.plugins === "object") {
    const installedDirs = new Set(discoveredPlugins.map((p) => p.dir));
    for (const dirName of Object.keys(configJson.plugins)) {
      if (!installedDirs.has(dirName)) {
        add(
          "INFO",
          "config",
          "CONFIG_STALE_PLUGIN_ENTRY",
          `config.json references plugin directory "${dirName}", which is not currently installed in ${path.join(resolvedConfigDir, "plugins")}.`,
          configJsonPath,
        );
      }
    }
  }

  // 2. Audit hooks.json files & cross-plugin synchronous stacking
  const hookSources = [];
  if (fs.existsSync(path.join(resolvedConfigDir, "hooks.json"))) {
    hookSources.push({
      label: "global",
      path: path.join(resolvedConfigDir, "hooks.json"),
      disabled: false,
    });
  }
  for (const dir of workspaceAgentDirs) {
    const p = path.join(dir, "hooks.json");
    if (fs.existsSync(p)) {
      hookSources.push({ label: `workspace:${path.basename(dir)}`, path: p, disabled: false });
    }
  }
  for (const plugin of discoveredPlugins) {
    const p = path.join(plugin.path, "hooks.json");
    if (fs.existsSync(p)) {
      hookSources.push({ label: `plugin:${plugin.name}`, path: p, disabled: plugin.disabled });
    }
  }

  const activeHooksByEvent = new Map();
  const activePreToolMatchers = [];

  for (const src of hookSources) {
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(src.path, "utf8"));
    } catch (err) {
      add("ERROR", "hooks", "HOOKS_INVALID_JSON", `Invalid JSON in hooks.json: ${err.message}`, src.path);
      continue;
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      add("ERROR", "hooks", "HOOKS_INVALID_ROOT", "hooks.json root must be a JSON object keyed by hook names.", src.path);
      continue;
    }

    for (const [hookName, spec] of Object.entries(parsed)) {
      if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
        add("ERROR", "hooks", "HOOKS_INVALID_SPEC", `Hook "${hookName}" must map to an object.`, src.path);
        continue;
      }
      const hookEnabled = !src.disabled && spec.enabled !== false;

      for (const [eventName, entries] of Object.entries(spec)) {
        if (eventName === "enabled") continue;
        if (!VALID_HOOK_EVENTS.has(eventName)) {
          add(
            "ERROR",
            "hooks",
            "HOOKS_UNKNOWN_EVENT",
            `Unknown hook event "${eventName}" in "${hookName}". Antigravity only supports: ${[...VALID_HOOK_EVENTS].join(", ")}.`,
            src.path,
            "Remove Codex/Claude-specific events (e.g., PreCompact, SubagentStart, UserPromptSubmit) that never fire in Antigravity.",
          );
          continue;
        }
        if (!Array.isArray(entries)) {
          add("ERROR", "hooks", "HOOKS_EVENT_NOT_ARRAY", `Event "${eventName}" in "${hookName}" must be an array.`, src.path);
          continue;
        }

        const isGrouped = GROUPED_HOOK_EVENTS.has(eventName);
        let handlerCount = 0;

        for (const item of entries) {
          if (!item || typeof item !== "object") {
            add("ERROR", "hooks", "HOOKS_INVALID_ENTRY", `Invalid entry under ${hookName}.${eventName}.`, src.path);
            continue;
          }
          if (isGrouped) {
            if (!Array.isArray(item.hooks)) {
              add(
                "ERROR",
                "hooks",
                "HOOKS_MISSING_GROUP_WRAPPER",
                `${eventName} in "${hookName}" must use grouped { matcher, hooks: [...] } structure.`,
                src.path,
              );
              continue;
            }
            const matcherStr = typeof item.matcher === "string" ? item.matcher : "*";
            const compiled = compileMatcherRegex(matcherStr);
            if (!compiled.ok) {
              add(
                "ERROR",
                "hooks",
                "HOOKS_INVALID_MATCHER_REGEX",
                `Invalid matcher regex "${matcherStr}" in ${hookName}.${eventName}: ${compiled.error}`,
                src.path,
              );
            } else if (hookEnabled && eventName === "PreToolUse") {
              activePreToolMatchers.push({
                source: src.label,
                hookName,
                matcher: matcherStr,
                path: src.path,
              });
            }
            for (const handler of item.hooks) {
              handlerCount += 1;
              if (handler?.type && handler.type !== "command") {
                add(
                  "ERROR",
                  "hooks",
                  "HOOKS_UNSUPPORTED_TYPE",
                  `Unsupported handler type "${handler.type}" in ${hookName}.${eventName}; only "command" is supported.`,
                  src.path,
                );
              }
              if (!handler || typeof handler.command !== "string" || !handler.command.trim()) {
                add("ERROR", "hooks", "HOOKS_MISSING_COMMAND", `Hook handler in ${hookName}.${eventName} is missing a non-empty command.`, src.path);
              }
            }
          } else {
            if (Array.isArray(item.hooks)) {
              add(
                "ERROR",
                "hooks",
                "HOOKS_UNEXPECTED_GROUP_WRAPPER",
                `${eventName} in "${hookName}" uses a flat handler array (do not wrap in { matcher, hooks }).`,
                src.path,
              );
              continue;
            }
            handlerCount += 1;
            if (item.type && item.type !== "command") {
              add(
                "ERROR",
                "hooks",
                "HOOKS_UNSUPPORTED_TYPE",
                `Unsupported handler type "${item.type}" in ${hookName}.${eventName}; only "command" is supported.`,
                src.path,
              );
            }
            if (typeof item.command !== "string" || !item.command.trim()) {
              add("ERROR", "hooks", "HOOKS_MISSING_COMMAND", `Hook handler in ${hookName}.${eventName} is missing a non-empty command.`, src.path);
            }
          }
        }

        if (hookEnabled && handlerCount > 0) {
          const list = activeHooksByEvent.get(eventName) || [];
          list.push({ source: src.label, hookName, count: handlerCount, path: src.path });
          activeHooksByEvent.set(eventName, list);
        }
      }
    }
  }

  // Cross-plugin PreToolUse matcher overlap check
  for (let i = 0; i < activePreToolMatchers.length; i += 1) {
    for (let j = i + 1; j < activePreToolMatchers.length; j += 1) {
      const a = activePreToolMatchers[i];
      const b = activePreToolMatchers[j];
      if (a.source === b.source) continue;
      if (matchersCanOverlap(a.matcher, b.matcher)) {
        add(
          "WARN",
          "hooks",
          "HOOKS_PRETOOL_OVERLAP",
          `Overlapping synchronous PreToolUse hooks between ${a.source} ("${a.matcher}") and ${b.source} ("${b.matcher}").`,
          a.path,
          "Antigravity executes matching hooks synchronously in sequence; overlapping PreToolUse hooks add latency and can overwrite each other's arguments.",
        );
      }
    }
  }

  const stopHooks = activeHooksByEvent.get("Stop") || [];
  const distinctStopSources = new Set(stopHooks.map((h) => h.source));
  if (distinctStopSources.size >= 2) {
    add(
      "WARN",
      "hooks",
      "HOOKS_MULTI_STOP",
      `${distinctStopSources.size} active sources register Stop hooks (${[...distinctStopSources].join(", ")}).`,
      stopHooks[0].path,
      "Ensure each Stop hook checks `continuationActive` so multiple plugins do not trap the turn in a continuation loop.",
    );
  }

  // 3. Custom Subagent anti-hang audit
  const agentFiles = [];
  const collectAgentDir = (dirPath, sourceLabel) => {
    for (const entry of safeReaddir(dirPath)) {
      const full = path.join(dirPath, entry.name);
      let stat;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      if (stat.isFile() && entry.name.endsWith(".md")) {
        agentFiles.push({ path: full, source: sourceLabel });
      } else if (stat.isDirectory()) {
        const nested = path.join(full, "agent.md");
        if (fs.existsSync(nested)) {
          agentFiles.push({ path: nested, source: sourceLabel });
        }
      }
    }
  };

  collectAgentDir(path.join(resolvedConfigDir, "agents"), "global");
  for (const dir of workspaceAgentDirs) {
    collectAgentDir(path.join(dir, "agents"), `workspace:${path.basename(dir)}`);
  }
  for (const plugin of discoveredPlugins) {
    if (!plugin.disabled) {
      collectAgentDir(path.join(plugin.path, "agents"), `plugin:${plugin.name}`);
    }
  }

  const discoveredAgents = [];
  for (const file of agentFiles) {
    const raw = fs.readFileSync(file.path, "utf8");
    const fm = parseFrontmatter(raw);
    if (!fm.hasFrontmatter || fm.error) {
      add("ERROR", "agents", "AGENT_INVALID_FRONTMATTER", fm.error || "Custom agent markdown is missing YAML frontmatter.", file.path);
      continue;
    }

    const { name, description, tools, model, commandExecutionPolicy } = fm.data;
    if (!name || typeof name !== "string") {
      add("ERROR", "agents", "AGENT_MISSING_NAME", "Custom agent frontmatter is missing required `name`.", file.path);
    }
    if (!description || typeof description !== "string") {
      add("ERROR", "agents", "AGENT_MISSING_DESCRIPTION", "Custom agent frontmatter is missing required `description`.", file.path);
    }

    if (Array.isArray(tools)) {
      for (const t of tools) {
        const toolName = String(t).trim();
        if (!toolName) continue;
        if (!KNOWN_AGY_TOOLS.has(toolName) && !toolName.startsWith("mcp_")) {
          add(
            "ERROR",
            "agents",
            "AGENT_UNKNOWN_TOOL_HANG_RISK",
            `Custom agent "${name || path.basename(file.path)}" lists unrecognized tool "${toolName}". Misspelled/unmapped tool names can cause Antigravity subagents to hang indefinitely.`,
            file.path,
            `Use exact verified tool names (e.g., read_file, write_file, edit_file, run_command, send_message).`,
          );
        }
      }
    }

    if (model !== undefined && !VALID_AGENT_MODELS.has(String(model))) {
      add(
        "WARN",
        "agents",
        "AGENT_UNKNOWN_MODEL",
        `Custom agent "${name || path.basename(file.path)}" specifies unknown model "${model}".`,
        file.path,
        `Valid values: ${[...VALID_AGENT_MODELS].join(", ")}.`,
      );
    }

    if (commandExecutionPolicy !== undefined && !VALID_EXEC_POLICIES.has(String(commandExecutionPolicy))) {
      add(
        "WARN",
        "agents",
        "AGENT_UNKNOWN_EXEC_POLICY",
        `Custom agent "${name || path.basename(file.path)}" specifies unknown commandExecutionPolicy "${commandExecutionPolicy}".`,
        file.path,
        `Valid values: ${[...VALID_EXEC_POLICIES].join(", ")}.`,
      );
    }

    discoveredAgents.push({ name: name || path.basename(file.path), source: file.source, path: file.path });
  }

  // 4. Rules 24KB cap & 20k token budget audit
  const seenRuleRealpaths = new Set();
  const discoveredRules = [];
  const addRuleFile = (filePath, source) => {
    if (!fs.existsSync(filePath)) return;
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      return;
    }
    if (!stat.isFile()) return;
    const real = fs.realpathSync(filePath);
    if (seenRuleRealpaths.has(real)) return;
    seenRuleRealpaths.add(real);

    const content = fs.readFileSync(real, "utf8");
    const bytes = Buffer.byteLength(content, "utf8");
    const tokens = estimateTokens(content);
    const fm = parseFrontmatter(content);
    const trigger = fm.hasFrontmatter && !fm.error && fm.data.trigger ? String(fm.data.trigger) : "always_on";
    const alwaysOn = trigger === "always_on";
    discoveredRules.push({ path: filePath, source, bytes, tokens, trigger, alwaysOn });

    if (bytes > RULE_FILE_CAP_BYTES) {
      add(
        "ERROR",
        "rules",
        "RULE_EXCEEDS_24KB_CAP",
        `Rule file is ${bytes} bytes (exceeds Antigravity's 24,000-byte per-file cap and will be truncated).`,
        filePath,
        "Split reference material into on-demand skills instead of always-on rules.",
      );
    } else if (bytes > RULE_FILE_WARN_BYTES) {
      add(
        "WARN",
        "rules",
        "RULE_NEAR_24KB_CAP",
        `Rule file is ${bytes} bytes (>75% of the 24,000-byte per-file cap).`,
        filePath,
      );
    }
  };

  addRuleFile(path.join(resolvedConfigDir, "AGENTS.md"), "global");
  addRuleFile(path.join(resolvedConfigDir, "GEMINI.md"), "global");

  for (const plugin of discoveredPlugins) {
    if (plugin.disabled) continue;
    const rulesDir = path.join(plugin.path, "rules");
    for (const entry of safeReaddir(rulesDir)) {
      if (entry.name.endsWith(".md")) {
        addRuleFile(path.join(rulesDir, entry.name), `plugin:${plugin.name}`);
      }
    }
  }

  if (resolvedWorkspace && fs.existsSync(resolvedWorkspace)) {
    const gitRoot = findGitRoot(resolvedWorkspace);
    let cur = resolvedWorkspace;
    while (true) {
      addRuleFile(path.join(cur, "AGENTS.md"), "workspace");
      addRuleFile(path.join(cur, "GEMINI.md"), "workspace");
      for (const dotDir of findWorkspaceRootDirs(cur)) {
        const rDir = path.join(dotDir, "rules");
        for (const entry of safeReaddir(rDir)) {
          if (entry.name.endsWith(".md")) {
            addRuleFile(path.join(rDir, entry.name), "workspace");
          }
        }
      }
      if (cur === gitRoot) break;
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }

  const alwaysOnRules = discoveredRules.filter((r) => r.alwaysOn);
  const totalRuleTokens = alwaysOnRules.reduce((sum, r) => sum + r.tokens, 0);
  if (totalRuleTokens > RULES_BUDGET_TOKENS) {
    add(
      "ERROR",
      "rules",
      "RULES_BUDGET_EXCEEDED",
      `Estimated always-on rules total ~${totalRuleTokens} tokens, exceeding Antigravity's 20,000-token rules budget (excess rules get demoted to path pointers).`,
      null,
      "Trim always-on rules or convert large guides into progressive-disclosure skills.",
    );
  } else if (totalRuleTokens > RULES_WARN_TOKENS) {
    add(
      "WARN",
      "rules",
      "RULES_BUDGET_HIGH",
      `Estimated always-on rules total ~${totalRuleTokens} tokens (>70% of the 20,000-token budget).`,
      null,
    );
  }

  // 5. Skills inventory & collision audit
  const skillEntries = [];
  const collectSkillsDir = (skillsDir, source) => {
    for (const entry of safeReaddir(skillsDir)) {
      const full = path.join(skillsDir, entry.name);
      let isDir = entry.isDirectory();
      if (!isDir && entry.isSymbolicLink()) {
        try {
          isDir = fs.statSync(full).isDirectory();
        } catch {
          continue;
        }
      }
      if (!isDir) continue;
      const skillMd = path.join(full, "SKILL.md");
      if (!fs.existsSync(skillMd)) continue;
      skillEntries.push({ path: skillMd, dirName: entry.name, source });
    }
  };

  for (const dir of workspaceAgentDirs) {
    collectSkillsDir(path.join(dir, "skills"), `workspace:${path.basename(dir)}`);
  }
  collectSkillsDir(path.join(resolvedConfigDir, "skills"), "global");
  for (const plugin of discoveredPlugins) {
    if (!plugin.disabled) {
      collectSkillsDir(path.join(plugin.path, "skills"), `plugin:${plugin.name}`);
    }
  }

  const skillNameMap = new Map();
  let totalSkillHeaderChars = 0;

  for (const item of skillEntries) {
    const raw = fs.readFileSync(item.path, "utf8");
    const fm = parseFrontmatter(raw);
    if (!fm.hasFrontmatter || fm.error) {
      add("ERROR", "skills", "SKILL_INVALID_FRONTMATTER", fm.error || "SKILL.md is missing YAML frontmatter.", item.path);
      continue;
    }
    const skillName = fm.data.name;
    const desc = fm.data.description;
    if (!skillName || typeof skillName !== "string") {
      add("ERROR", "skills", "SKILL_MISSING_NAME", "SKILL.md frontmatter is missing required `name`.", item.path);
      continue;
    }
    if (!desc || typeof desc !== "string" || !desc.trim()) {
      add("ERROR", "skills", "SKILL_MISSING_DESCRIPTION", `Skill "${skillName}" is missing a non-empty description.`, item.path);
    } else {
      totalSkillHeaderChars += skillName.length + desc.length + item.path.length;
    }

    if (skillNameMap.has(skillName)) {
      add(
        "WARN",
        "skills",
        "SKILL_NAME_COLLISION",
        `Duplicate skill name "${skillName}" (${item.source}) collides with ${skillNameMap.get(skillName)}; higher-priority source shadows the other.`,
        item.path,
      );
    } else {
      skillNameMap.set(skillName, `${item.source} (${item.path})`);
    }
  }

  // 6. MCP namespace & transport audit
  const mcpSources = [];
  const globalMcpPath = path.join(resolvedConfigDir, "mcp_config.json");
  if (fs.existsSync(globalMcpPath)) {
    mcpSources.push({ label: "global", path: globalMcpPath });
  }
  for (const dir of workspaceAgentDirs) {
    const p = path.join(dir, "mcp_config.json");
    if (fs.existsSync(p)) mcpSources.push({ label: `workspace:${path.basename(dir)}`, path: p });
  }
  for (const plugin of discoveredPlugins) {
    if (plugin.disabled) continue;
    const p = path.join(plugin.path, "mcp_config.json");
    if (fs.existsSync(p)) mcpSources.push({ label: `plugin:${plugin.name}`, path: p });
  }

  const mcpServerNames = new Map();
  let totalEagerMcpTools = 0;

  for (const src of mcpSources) {
    const raw = fs.readFileSync(src.path, "utf8").trim();
    if (!raw) continue;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      add("ERROR", "mcp", "MCP_INVALID_JSON", `Invalid JSON in mcp_config.json: ${err.message}`, src.path);
      continue;
    }
    const servers = parsed?.mcpServers;
    if (!servers || typeof servers !== "object") continue;

    for (const [serverName, cfg] of Object.entries(servers)) {
      if (mcpServerNames.has(serverName)) {
        add(
          "ERROR",
          "mcp",
          "MCP_NAME_COLLISION",
          `MCP server name "${serverName}" in ${src.label} collides with ${mcpServerNames.get(serverName)}.`,
          src.path,
          "Prefix plugin MCP server names with the plugin name to avoid global collisions.",
        );
      } else {
        mcpServerNames.set(serverName, `${src.label} (${src.path})`);
      }

      const url = cfg?.url || cfg?.serverUrl;
      if (typeof url === "string" && /\/sse(\?|$)/i.test(url)) {
        add(
          "WARN",
          "mcp",
          "MCP_LEGACY_SSE_URL",
          `MCP server "${serverName}" points to an /sse endpoint (${url}). Antigravity does not support legacy HTTP+SSE transport.`,
          src.path,
          "Switch to a Streamable HTTP endpoint (usually /mcp) or bridge via mcp-remote.",
        );
      }

      if (cfg?.tools && typeof cfg.tools === "object") {
        for (const toolCfg of Object.values(cfg.tools)) {
          if (toolCfg && toolCfg.eager === true) {
            totalEagerMcpTools += 1;
          }
        }
      }
    }
  }

  if (totalEagerMcpTools > EAGER_MCP_WARN_COUNT) {
    add(
      "WARN",
      "mcp",
      "MCP_EAGER_TOOL_BLOAT",
      `${totalEagerMcpTools} MCP tools are marked eager: true across active configs, increasing constant prompt prefix overhead.`,
      null,
    );
  }

  // 7. CLI & Workspace settings / permission rule checks
  const settingsFiles = [
    path.join(resolvedCliDir, "settings.json"),
    ...workspaceAgentDirs.map((d) => path.join(d, "settings.json")),
  ].filter((p) => fs.existsSync(p));

  const permissionContainers = [];
  if (configJson) permissionContainers.push({ path: configJsonPath, obj: configJson });

  for (const sPath of settingsFiles) {
    try {
      const parsed = JSON.parse(fs.readFileSync(sPath, "utf8"));
      permissionContainers.push({ path: sPath, obj: parsed });
    } catch (err) {
      add("ERROR", "permissions", "SETTINGS_INVALID_JSON", `Invalid JSON in settings.json: ${err.message}`, sPath);
    }
  }

  for (const container of permissionContainers) {
    const perms = container.obj?.permissions || container.obj?.permissionRules || container.obj;
    if (!perms || typeof perms !== "object") continue;
    const allow = Array.isArray(perms.allow) ? perms.allow.map(parsePermissionRule).filter(Boolean) : [];
    const ask = Array.isArray(perms.ask) ? perms.ask.map(parsePermissionRule).filter(Boolean) : [];
    const deny = Array.isArray(perms.deny) ? perms.deny.map(parsePermissionRule).filter(Boolean) : [];

    for (const rule of [...allow, ...ask, ...deny]) {
      if (rule.action === "command" && hasExactMatchDegradation(rule.target)) {
        add(
          "WARN",
          "permissions",
          "PERMISSION_EXACT_MATCH_DEGRADATION",
          `Permission rule "${rule.raw}" contains shell expansion/substitution syntax, causing Antigravity to disable prefix matching and silently fall back to character-for-character exact match.`,
          container.path,
          "Simplify to a clean command prefix or switch to an anchored `command(regex:...)` rule.",
        );
      }
    }

    for (const kRule of ask) {
      for (const dRule of deny) {
        if (ruleShadows(dRule, kRule)) {
          add(
            "WARN",
            "permissions",
            "PERMISSION_DENY_SHADOWS_ASK",
            `Deny rule "${dRule.raw}" shadows Ask rule "${kRule.raw}" (precedence is Deny > Ask > Allow).`,
            container.path,
          );
        }
      }
    }

    for (const aRule of allow) {
      for (const dRule of deny) {
        if (ruleShadows(dRule, aRule)) {
          add(
            "WARN",
            "permissions",
            "PERMISSION_DENY_SHADOWS_ALLOW",
            `Deny rule "${dRule.raw}" shadows Allow rule "${aRule.raw}" (precedence is Deny > Ask > Allow).`,
            container.path,
          );
        }
      }
      for (const kRule of ask) {
        if (ruleShadows(kRule, aRule)) {
          add(
            "WARN",
            "permissions",
            "PERMISSION_ASK_SHADOWS_ALLOW",
            `Ask rule "${kRule.raw}" shadows Allow rule "${aRule.raw}" (precedence is Deny > Ask > Allow).`,
            container.path,
          );
        }
      }
    }
  }

  const counts = {
    ERROR: findings.filter((f) => f.severity === "ERROR").length,
    WARN: findings.filter((f) => f.severity === "WARN").length,
    INFO: findings.filter((f) => f.severity === "INFO").length,
  };

  return {
    checkedAt: new Date().toISOString(),
    configDir: resolvedConfigDir,
    cliConfigDir: resolvedCliDir,
    workspace: resolvedWorkspace,
    summary: {
      pluginsTotal: discoveredPlugins.length,
      pluginsEnabled: discoveredPlugins.filter((p) => !p.disabled).length,
      customAgents: discoveredAgents.length,
      rulesFiles: discoveredRules.length,
      alwaysOnRulesFiles: alwaysOnRules.length,
      conditionalRulesFiles: discoveredRules.length - alwaysOnRules.length,
      rulesEstimatedTokens: totalRuleTokens,
      skillsDiscovered: skillNameMap.size,
      skillHeaderChars: totalSkillHeaderChars,
      mcpServers: mcpServerNames.size,
      eagerMcpTools: totalEagerMcpTools,
      activeSyncHooksByEvent: Object.fromEntries(
        [...activeHooksByEvent.entries()].map(([ev, list]) => [
          ev,
          list.reduce((sum, item) => sum + item.count, 0),
        ]),
      ),
      counts,
    },
    findings,
  };
}

export function formatDoctorReport(report) {
  const s = report.summary;
  const lines = [];
  lines.push("# Antigravity Doctor Report");
  lines.push(`- Config Dir: \`${report.configDir}\``);
  if (report.workspace) lines.push(`- Workspace: \`${report.workspace}\``);
  lines.push(
    `- Inventory: ${s.pluginsEnabled}/${s.pluginsTotal} plugins enabled | ${s.customAgents} custom agents | ${s.skillsDiscovered} skills | ${s.alwaysOnRulesFiles} always-on (+${s.conditionalRulesFiles} conditional) rules (~${s.rulesEstimatedTokens} / 20000 tok) | ${s.mcpServers} MCP servers (${s.eagerMcpTools} eager tools)`,
  );

  const hookEntries = Object.entries(s.activeSyncHooksByEvent);
  if (hookEntries.length > 0) {
    lines.push(
      `- Active Sync Hooks: ${hookEntries.map(([ev, cnt]) => `${ev}=${cnt}`).join(", ")}`,
    );
  } else {
    lines.push("- Active Sync Hooks: none");
  }

  lines.push(
    `- Result: **${s.counts.ERROR} ERROR**, **${s.counts.WARN} WARN**, **${s.counts.INFO} INFO**`,
  );

  if (report.findings.length === 0) {
    lines.push("\nAll checks passed with zero issues.");
    return `${lines.join("\n")}\n`;
  }

  for (const severity of ["ERROR", "WARN", "INFO"]) {
    const group = report.findings.filter((f) => f.severity === severity);
    if (group.length === 0) continue;
    lines.push(`\n## ${severity} (${group.length})`);
    for (const f of group) {
      const loc = f.path ? ` (\`${f.path}\`)` : "";
      lines.push(`- **[${f.code}]** ${f.message}${loc}`);
      if (f.hint) {
        lines.push(`  - Fix: ${f.hint}`);
      }
    }
  }

  return `${lines.join("\n")}\n`;
}

export function parseArgs(argv) {
  const opts = {
    workspace: process.cwd(),
    configDir: path.join(os.homedir(), ".gemini", "config"),
    cliConfigDir: path.join(os.homedir(), ".gemini", "antigravity-cli"),
    json: false,
    strict: false,
    help: false,
  };

  const requireVal = (idx, flag) => {
    const val = argv[idx];
    if (val === undefined || val.startsWith("-")) {
      throw new Error(`Option ${flag} requires a value.`);
    }
    return val;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--strict") {
      opts.strict = true;
    } else if (arg === "--no-workspace") {
      opts.workspace = null;
    } else if (arg === "--workspace" || arg === "-w") {
      opts.workspace = path.resolve(requireVal(++i, arg));
    } else if (arg.startsWith("--workspace=")) {
      opts.workspace = path.resolve(arg.slice("--workspace=".length));
    } else if (arg === "--config-dir") {
      opts.configDir = path.resolve(requireVal(++i, "--config-dir"));
    } else if (arg.startsWith("--config-dir=")) {
      opts.configDir = path.resolve(arg.slice("--config-dir=".length));
    } else if (arg === "--cli-config-dir") {
      opts.cliConfigDir = path.resolve(requireVal(++i, "--cli-config-dir"));
    } else if (arg.startsWith("--cli-config-dir=")) {
      opts.cliConfigDir = path.resolve(arg.slice("--cli-config-dir=".length));
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return opts;
}

function printHelp() {
  console.log(`Usage: node doctor.mjs [options]

Options:
  --workspace, -w <path>   Workspace directory to inspect (default: cwd)
  --no-workspace           Inspect only global Antigravity config
  --config-dir <path>      Override global config dir (default: ~/.gemini/config)
  --cli-config-dir <path>  Override CLI config dir (default: ~/.gemini/antigravity-cli)
  --json                   Output structured JSON report
  --strict                 Exit non-zero on WARN as well as ERROR
  -h, --help               Show this help message

Exit codes:
  0  Healthy (no ERROR; and no WARN under --strict)
  1  Issues found (ERROR > 0, or WARN > 0 under --strict)`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const report = runDoctor(opts);
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    process.stdout.write(formatDoctorReport(report));
  }

  const failed =
    report.summary.counts.ERROR > 0 || (opts.strict && report.summary.counts.WARN > 0);
  if (failed) {
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main();
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}
