#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_PLUGINS_SOURCE = path.resolve(__dirname, "..", "plugins");
const DEFAULT_TARGET_DIR = path.join(os.homedir(), ".gemini", "config", "plugins");

const PLUGIN_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function listAvailablePlugins(sourceDir = DEFAULT_PLUGINS_SOURCE) {
  if (!fs.existsSync(sourceDir)) {
    return [];
  }
  const entries = fs.readdirSync(sourceDir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory() && PLUGIN_NAME_RE.test(entry.name))
    .filter((entry) => fs.existsSync(path.join(sourceDir, entry.name, "plugin.json")))
    .map((entry) => entry.name)
    .sort();
}

function assertSafeChildPath(parentDir, childName) {
  if (!PLUGIN_NAME_RE.test(childName)) {
    throw new Error(`Invalid plugin name: "${childName}"`);
  }
  const resolvedParent = path.resolve(parentDir);
  const resolvedChild = path.resolve(resolvedParent, childName);
  const rel = path.relative(resolvedParent, resolvedChild);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Refusing to operate outside target directory: ${resolvedChild}`);
  }
  return resolvedChild;
}

function removeExistingTarget(destPath) {
  let stat;
  try {
    stat = fs.lstatSync(destPath);
  } catch (err) {
    if (err && err.code === "ENOENT") return false;
    throw err;
  }
  if (stat.isSymbolicLink() || stat.isFile()) {
    fs.unlinkSync(destPath);
    return true;
  }
  fs.rmSync(destPath, { recursive: true, force: true });
  return true;
}

export function installPlugins({
  sourceDir = DEFAULT_PLUGINS_SOURCE,
  targetDir = DEFAULT_TARGET_DIR,
  plugins = null,
  mode = "copy",
  dryRun = false,
} = {}) {
  if (mode !== "copy" && mode !== "link") {
    throw new Error(`Unsupported install mode "${mode}". Use "copy" or "link".`);
  }

  const available = listAvailablePlugins(sourceDir);
  if (available.length === 0) {
    throw new Error(`No plugins found in ${sourceDir}`);
  }

  const requested = plugins && plugins.length > 0 ? plugins : available;
  for (const name of requested) {
    if (!available.includes(name)) {
      throw new Error(`Unknown plugin "${name}". Available: ${available.join(", ")}`);
    }
  }

  if (!dryRun) {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  const results = [];
  for (const name of requested) {
    const srcPath = path.resolve(sourceDir, name);
    const destPath = assertSafeChildPath(targetDir, name);
    if (srcPath === destPath) {
      throw new Error(`Refusing to install plugin "${name}" over its own source directory: ${srcPath}`);
    }

    if (!dryRun) {
      removeExistingTarget(destPath);
      if (mode === "link") {
        fs.symlinkSync(srcPath, destPath, process.platform === "win32" ? "junction" : "dir");
      } else {
        fs.cpSync(srcPath, destPath, {
          recursive: true,
          filter: (src) => path.basename(src) !== ".DS_Store",
        });
      }
    }

    results.push({
      name,
      mode,
      source: srcPath,
      destination: destPath,
      dryRun,
    });
  }

  return results;
}

export function uninstallPlugins({
  sourceDir = DEFAULT_PLUGINS_SOURCE,
  targetDir = DEFAULT_TARGET_DIR,
  plugins = null,
  dryRun = false,
} = {}) {
  const available = listAvailablePlugins(sourceDir);
  const requested = plugins && plugins.length > 0 ? plugins : available;

  const results = [];
  for (const name of requested) {
    const destPath = assertSafeChildPath(targetDir, name);
    const existed = fs.existsSync(destPath) || (() => {
      try {
        fs.lstatSync(destPath);
        return true;
      } catch {
        return false;
      }
    })();

    if (existed && !dryRun) {
      removeExistingTarget(destPath);
    }

    results.push({
      name,
      destination: destPath,
      removed: existed,
      dryRun,
    });
  }
  return results;
}

export function parseArgs(argv) {
  const opts = {
    mode: "copy",
    plugins: [],
    targetDir: DEFAULT_TARGET_DIR,
    uninstall: false,
    dryRun: false,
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
    } else if (arg === "--uninstall") {
      opts.uninstall = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--mode") {
      opts.mode = requireVal(++i, "--mode");
    } else if (arg.startsWith("--mode=")) {
      opts.mode = arg.slice("--mode=".length);
    } else if (arg === "--target") {
      opts.targetDir = path.resolve(requireVal(++i, "--target"));
    } else if (arg.startsWith("--target=")) {
      opts.targetDir = path.resolve(arg.slice("--target=".length));
    } else if (arg === "--plugin" || arg === "-p") {
      const val = requireVal(++i, arg);
      for (const item of val.split(",").map((s) => s.trim()).filter(Boolean)) {
        opts.plugins.push(item);
      }
    } else if (arg.startsWith("--plugin=")) {
      const val = arg.slice("--plugin=".length);
      for (const item of val.split(",").map((s) => s.trim()).filter(Boolean)) {
        opts.plugins.push(item);
      }
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function printHelp() {
  console.log(`Usage: node scripts/install.mjs [options]

Options:
  --mode <copy|link>    Install mode: copy files (default) or create symlinks for local dev
  --plugin <name>       Install/uninstall specific plugin(s), comma-separated or repeatable
  --target <dir>        Override target plugins directory (default: ~/.gemini/config/plugins)
  --uninstall           Remove installed plugin directories/symlinks
  --dry-run             Preview actions without writing to disk
  -h, --help            Show this help message

Note: This script never edits ~/.gemini/config/config.json. Toggle plugins from the Antigravity UI.`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  if (opts.uninstall) {
    const results = uninstallPlugins({
      targetDir: opts.targetDir,
      plugins: opts.plugins,
      dryRun: opts.dryRun,
    });
    for (const item of results) {
      const prefix = item.dryRun ? "[dry-run] " : "";
      const status = item.removed ? "removed" : "not installed";
      console.log(`${prefix}${item.name}: ${status} (${item.destination})`);
    }
    return;
  }

  const results = installPlugins({
    targetDir: opts.targetDir,
    plugins: opts.plugins,
    mode: opts.mode,
    dryRun: opts.dryRun,
  });

  for (const item of results) {
    const prefix = item.dryRun ? "[dry-run] " : "";
    console.log(`${prefix}Installed ${item.name} [${item.mode}] -> ${item.destination}`);
  }
  if (!opts.dryRun) {
    console.log("\nPlugins load automatically on the next turn in Antigravity (no restart required).");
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
