#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_MAX_BYTES = 48_000;
const LOCKFILE_NAMES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "Cargo.lock",
  "poetry.lock",
  "Pipfile.lock",
  "Gemfile.lock",
  "composer.lock",
  "go.sum",
  "flake.lock",
  "pubspec.lock",
  "Podfile.lock",
]);

function isLockOrGenerated(filePath) {
  const base = path.basename(filePath);
  if (LOCKFILE_NAMES.has(base)) return true;
  if (/\.min\.(js|mjs|cjs|css)$/i.test(base)) return true;
  if (/\.(map|snap)$/i.test(base)) return true;
  return false;
}

function globToRegExp(pattern) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\//g, "__DOUBLE_STAR_SLASH__")
    .replace(/\*\*/g, "__DOUBLE_STAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/__DOUBLE_STAR_SLASH__/g, "(?:.*/)?")
    .replace(/__DOUBLE_STAR__/g, ".*");
  return new RegExp(`^${escaped}$`);
}

function matchesFileFilter(filePath, patterns) {
  if (!patterns || patterns.length === 0) return true;
  return patterns.some((pattern) => {
    if (pattern.includes("*")) {
      return globToRegExp(pattern).test(filePath);
    }
    return filePath === pattern || filePath.startsWith(`${pattern.replace(/\/$/, "")}/`) || filePath.includes(pattern);
  });
}

function runGit(args, cwd, { allowFailure = false } = {}) {
  try {
    return {
      ok: true,
      stdout: execFileSync("git", ["-c", "core.quotepath=false", ...args], {
        cwd,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      }),
      stderr: "",
    };
  } catch (err) {
    if (allowFailure) {
      return {
        ok: false,
        stdout: err.stdout ? String(err.stdout) : "",
        stderr: err.stderr ? String(err.stderr) : err.message,
      };
    }
    const detail = (err.stderr ? String(err.stderr).trim() : "") || err.message;
    throw new Error(`git ${args.join(" ")} failed: ${detail}`);
  }
}

function resolveRepoRoot(cwd) {
  const res = runGit(["rev-parse", "--show-toplevel"], cwd, { allowFailure: true });
  if (!res.ok) {
    throw new Error(`Not inside a git repository: ${cwd}`);
  }
  return res.stdout.trim();
}

function hasCommits(repoRoot) {
  return runGit(["rev-parse", "--verify", "HEAD"], repoRoot, { allowFailure: true }).ok;
}

function detectBaseRef(repoRoot, requestedBase) {
  if (requestedBase && requestedBase !== "auto") {
    const check = runGit(["rev-parse", "--verify", requestedBase], repoRoot, { allowFailure: true });
    if (!check.ok) {
      throw new Error(`Base ref "${requestedBase}" does not exist.`);
    }
    return requestedBase;
  }

  const symRef = runGit(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], repoRoot, { allowFailure: true });
  if (symRef.ok && symRef.stdout.trim()) {
    return symRef.stdout.trim();
  }
  for (const candidate of ["main", "master", "origin/main", "origin/master"]) {
    if (runGit(["rev-parse", "--verify", candidate], repoRoot, { allowFailure: true }).ok) {
      return candidate;
    }
  }
  throw new Error('Could not auto-detect base branch. Pass "--base <ref>" explicitly.');
}

function parseNumstatZ(output) {
  const entries = [];
  if (!output) return entries;
  const tokens = output.split("\0");
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (!token) {
      i += 1;
      continue;
    }
    const parts = token.split("\t");
    if (parts.length < 3) {
      i += 1;
      continue;
    }
    const [addedRaw, deletedRaw, pathField] = parts;
    let filePath = pathField;
    let renamedFrom = null;
    if (pathField === "") {
      // Rename entry under -z: "<add>\t<del>\t\0<old>\0<new>\0"
      renamedFrom = tokens[i + 1] || null;
      filePath = tokens[i + 2] || "";
      i += 3;
    } else {
      i += 1;
    }
    if (!filePath) continue;
    const isBinary = addedRaw === "-" || deletedRaw === "-";
    entries.push({
      path: filePath,
      renamedFrom,
      isBinary,
      added: isBinary ? null : Number(addedRaw),
      deleted: isBinary ? null : Number(deletedRaw),
    });
  }
  return entries;
}

function isProbablyBinaryBuffer(buf) {
  const len = Math.min(buf.length, 8192);
  for (let i = 0; i < len; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function formatUntrackedAsDiff(relPath, content) {
  const normalized = content.replace(/\r\n/g, "\n");
  const rawLines = normalized.split("\n");
  const hadTrailingNewline = normalized.endsWith("\n");
  const lines = hadTrailingNewline ? rawLines.slice(0, -1) : rawLines;
  const header = [
    `diff --git a/${relPath} b/${relPath}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${relPath}`,
    `@@ -0,0 +1,${lines.length} @@`,
  ];
  const body = lines.map((line) => `+${line}`);
  if (!hadTrailingNewline && lines.length > 0) {
    body.push("\\ No newline at end of file");
  }
  return `${header.join("\n")}\n${body.join("\n")}\n`;
}

function discoverRelatedTests(repoRoot, changedPaths) {
  const testSet = new Set();
  const changedSet = new Set(changedPaths);
  const testExts = [".test", ".spec"];

  for (const rel of changedPaths) {
    const ext = path.extname(rel);
    const dir = path.dirname(rel);
    const base = path.basename(rel, ext);

    if (
      /(^|\/)(test|tests|__tests__)\//.test(rel) ||
      /\.(test|spec)\.[^.]+$/.test(rel) ||
      /^test_/.test(base) ||
      /_test$/.test(base)
    ) {
      if (fs.existsSync(path.join(repoRoot, rel))) {
        testSet.add(rel);
      }
      continue;
    }

    const candidates = [];
    for (const suffix of testExts) {
      candidates.push(path.join(dir, `${base}${suffix}${ext}`));
      candidates.push(path.join(dir, "__tests__", `${base}${suffix}${ext}`));
      candidates.push(path.join("test", `${base}${suffix}${ext}`));
      candidates.push(path.join("tests", `${base}${suffix}${ext}`));
    }
    if (ext === ".py") {
      candidates.push(path.join(dir, `test_${base}.py`));
      candidates.push(path.join("tests", `test_${base}.py`));
      candidates.push(path.join("test", `test_${base}.py`));
    } else if (ext === ".go") {
      candidates.push(path.join(dir, `${base}_test.go`));
    }

    for (const candidate of candidates) {
      const normalized = candidate.split(path.sep).join("/");
      if (changedSet.has(normalized)) continue;
      if (fs.existsSync(path.join(repoRoot, candidate))) {
        testSet.add(normalized);
      }
    }
  }

  return [...testSet].sort();
}

function truncateUtf8(str, maxBytes) {
  if (Buffer.byteLength(str, "utf8") <= maxBytes) {
    return { text: str, truncated: false };
  }
  const lines = str.split("\n");
  const kept = [];
  let used = 0;
  for (const line of lines) {
    const lineBytes = Buffer.byteLength(line, "utf8") + 1;
    if (used + lineBytes > maxBytes) break;
    kept.push(line);
    used += lineBytes;
  }
  return {
    text: `${kept.join("\n")}\n... [TRUNCATED: exceeded remaining diff budget of ${maxBytes} bytes; inspect full file or re-run with --files <path>]`,
    truncated: true,
  };
}

export function collectDiff({
  cwd = process.cwd(),
  mode = "uncommitted",
  base = "auto",
  commit = null,
  files = [],
  maxBytes = DEFAULT_MAX_BYTES,
  includeLockfiles = false,
} = {}) {
  if (!["uncommitted", "base", "commit"].includes(mode)) {
    throw new Error(`Invalid mode "${mode}". Use "uncommitted", "base", or "commit".`);
  }

  const repoRoot = resolveRepoRoot(cwd);
  const headExists = hasCommits(repoRoot);
  const meta = {
    mode,
    repoRoot,
    branch: headExists
      ? runGit(["rev-parse", "--abbrev-ref", "HEAD"], repoRoot, { allowFailure: true }).stdout.trim()
      : "(unborn HEAD)",
    baseRef: null,
    mergeBase: null,
    commit: null,
    commits: [],
  };

  const fileEntries = new Map();
  const upsertEntry = (entry) => {
    const existing = fileEntries.get(entry.path);
    if (!existing) {
      fileEntries.set(entry.path, { ...entry });
      return;
    }
    existing.isBinary = existing.isBinary || entry.isBinary;
    existing.untracked = existing.untracked || entry.untracked;
    if (!existing.isBinary) {
      existing.added = (existing.added || 0) + (entry.added || 0);
      existing.deleted = (existing.deleted || 0) + (entry.deleted || 0);
    } else {
      existing.added = null;
      existing.deleted = null;
    }
  };

  let getPatchForFile;

  if (mode === "uncommitted") {
    if (headExists) {
      const stats = parseNumstatZ(runGit(["diff", "HEAD", "--numstat", "-z"], repoRoot).stdout);
      for (const e of stats) upsertEntry({ ...e, untracked: false });
      getPatchForFile = (entry) => {
        if (entry.untracked) return null;
        return runGit(["diff", "HEAD", "--", entry.path], repoRoot).stdout;
      };
    } else {
      const staged = parseNumstatZ(runGit(["diff", "--cached", "--numstat", "-z"], repoRoot).stdout);
      const unstaged = parseNumstatZ(runGit(["diff", "--numstat", "-z"], repoRoot).stdout);
      const unstagedPaths = new Set(unstaged.map((e) => e.path));
      for (const e of staged) {
        if (unstagedPaths.has(e.path)) {
          const absPath = path.join(repoRoot, e.path);
          if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
            const buf = fs.readFileSync(absPath);
            const isBinary = isProbablyBinaryBuffer(buf);
            let lineCount = null;
            if (!isBinary) {
              const text = buf.toString("utf8").replace(/\r\n/g, "\n");
              if (text.length === 0) lineCount = 0;
              else {
                const parts = text.split("\n");
                lineCount = text.endsWith("\n") ? parts.length - 1 : parts.length;
              }
            }
            upsertEntry({
              path: e.path,
              renamedFrom: null,
              isBinary,
              added: lineCount,
              deleted: 0,
              untracked: false,
              useWorkingTreeAsNew: true,
            });
          } else {
            // Staged new file subsequently removed from working tree: no net diff
            continue;
          }
        } else {
          upsertEntry({ ...e, untracked: false, useWorkingTreeAsNew: false });
        }
      }
      getPatchForFile = (entry) => {
        if (entry.untracked) return null;
        if (entry.useWorkingTreeAsNew) {
          const text = fs.readFileSync(path.join(repoRoot, entry.path), "utf8");
          return formatUntrackedAsDiff(entry.path, text);
        }
        return runGit(["diff", "--cached", "--", entry.path], repoRoot).stdout;
      };
    }

    const untrackedRaw = runGit(["ls-files", "--others", "--exclude-standard", "-z"], repoRoot).stdout;
    for (const relPath of untrackedRaw.split("\0").filter(Boolean)) {
      const absPath = path.join(repoRoot, relPath);
      if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) continue;
      const buf = fs.readFileSync(absPath);
      const isBinary = isProbablyBinaryBuffer(buf);
      let lineCount = null;
      if (!isBinary) {
        const text = buf.toString("utf8").replace(/\r\n/g, "\n");
        if (text.length === 0) {
          lineCount = 0;
        } else {
          const parts = text.split("\n");
          lineCount = text.endsWith("\n") ? parts.length - 1 : parts.length;
        }
      }
      upsertEntry({
        path: relPath,
        renamedFrom: null,
        isBinary,
        added: lineCount,
        deleted: 0,
        untracked: true,
      });
    }
  } else if (mode === "base") {
    if (!headExists) {
      throw new Error("Repository has no commits yet; cannot diff against a base branch.");
    }
    const baseRef = detectBaseRef(repoRoot, base);
    const mergeBase = runGit(["merge-base", baseRef, "HEAD"], repoRoot).stdout.trim();
    meta.baseRef = baseRef;
    meta.mergeBase = mergeBase;
    const logOut = runGit(["log", "--oneline", `${mergeBase}..HEAD`], repoRoot).stdout.trim();
    meta.commits = logOut ? logOut.split("\n") : [];

    const stats = parseNumstatZ(runGit(["diff", "--numstat", "-z", `${mergeBase}...HEAD`], repoRoot).stdout);
    for (const e of stats) upsertEntry({ ...e, untracked: false });
    getPatchForFile = (entry) => runGit(["diff", `${mergeBase}...HEAD`, "--", entry.path], repoRoot).stdout;
  } else if (mode === "commit") {
    const targetCommit = commit || "HEAD";
    const resolvedSha = runGit(["rev-parse", "--verify", `${targetCommit}^{commit}`], repoRoot).stdout.trim();
    meta.commit = resolvedSha;
    const subject = runGit(["show", "-s", "--format=%h %s (%an, %ad)", "--date=short", resolvedSha], repoRoot).stdout.trim();
    meta.commits = [subject];

    const stats = parseNumstatZ(
      runGit(["diff-tree", "--no-commit-id", "--root", "-r", "-m", "--first-parent", "--numstat", "-z", resolvedSha], repoRoot).stdout,
    );
    for (const e of stats) upsertEntry({ ...e, untracked: false });
    getPatchForFile = (entry) =>
      runGit(["show", "--first-parent", "-m", "--format=", "--patch", resolvedSha, "--", entry.path], repoRoot).stdout;
  }

  const allEntries = [...fileEntries.values()]
    .filter((entry) => matchesFileFilter(entry.path, files))
    .sort((a, b) => a.path.localeCompare(b.path));

  const includedFiles = [];
  const skippedFiles = [];
  let remainingBytes = maxBytes;
  let truncated = false;

  for (const entry of allEntries) {
    if (entry.isBinary) {
      skippedFiles.push({ path: entry.path, reason: "binary", added: null, deleted: null });
      continue;
    }
    if (!includeLockfiles && isLockOrGenerated(entry.path)) {
      skippedFiles.push({
        path: entry.path,
        reason: "lockfile-or-generated",
        added: entry.added,
        deleted: entry.deleted,
      });
      continue;
    }

    let patch = "";
    if (entry.untracked) {
      const text = fs.readFileSync(path.join(repoRoot, entry.path), "utf8");
      patch = formatUntrackedAsDiff(entry.path, text);
    } else {
      patch = getPatchForFile(entry) || "";
    }

    if (remainingBytes <= 0) {
      truncated = true;
      skippedFiles.push({
        path: entry.path,
        reason: "budget-exceeded",
        added: entry.added,
        deleted: entry.deleted,
      });
      continue;
    }

    const clipped = truncateUtf8(patch, remainingBytes);
    remainingBytes -= Buffer.byteLength(clipped.text, "utf8");
    if (clipped.truncated) {
      truncated = true;
    }

    includedFiles.push({
      path: entry.path,
      renamedFrom: entry.renamedFrom || null,
      untracked: Boolean(entry.untracked),
      added: entry.added,
      deleted: entry.deleted,
      truncated: clipped.truncated,
      patch: clipped.text,
    });
  }

  const changedPaths = allEntries.map((e) => e.path);
  const relatedTests = discoverRelatedTests(repoRoot, changedPaths);

  return {
    meta,
    empty: allEntries.length === 0,
    totalFiles: allEntries.length,
    includedFiles,
    skippedFiles,
    relatedTests,
    truncated,
    maxBytes,
  };
}

export function formatReviewPacket(result) {
  const lines = [];
  lines.push("# Review Diff Packet");
  lines.push(`- Mode: \`${result.meta.mode}\``);
  lines.push(`- Repo: \`${result.meta.repoRoot}\``);
  lines.push(`- Branch: \`${result.meta.branch}\``);
  if (result.meta.baseRef) {
    lines.push(`- Base: \`${result.meta.baseRef}\` (merge-base \`${result.meta.mergeBase.slice(0, 12)}\`)`);
  }
  if (result.meta.commit) {
    lines.push(`- Commit: \`${result.meta.commit.slice(0, 12)}\``);
  }
  lines.push(
    `- Files: ${result.totalFiles} total (${result.includedFiles.length} included, ${result.skippedFiles.length} skipped)${result.truncated ? " [TRUNCATED]" : ""}`,
  );

  if (result.meta.commits.length > 0) {
    lines.push("\n## Commits");
    for (const c of result.meta.commits) {
      lines.push(`- ${c}`);
    }
  }

  lines.push("\n## Changed Files");
  for (const f of result.includedFiles) {
    const tag = f.untracked ? " [untracked]" : f.renamedFrom ? ` [renamed from ${f.renamedFrom}]` : "";
    const truncTag = f.truncated ? " [truncated]" : "";
    lines.push(`- \`${f.path}\` (+${f.added ?? 0}/-${f.deleted ?? 0})${tag}${truncTag}`);
  }

  if (result.skippedFiles.length > 0) {
    lines.push("\n## Skipped Files");
    for (const f of result.skippedFiles) {
      const stat = f.added === null ? "binary" : `+${f.added}/-${f.deleted}`;
      lines.push(`- \`${f.path}\` (${stat}, reason: \`${f.reason}\`)`);
    }
  }

  if (result.relatedTests.length > 0) {
    lines.push("\n## Related Test Files");
    for (const t of result.relatedTests) {
      lines.push(`- \`${t}\``);
    }
  }

  lines.push("\n## Unified Diff");
  for (const f of result.includedFiles) {
    lines.push(`\n### ${f.path}`);
    lines.push("```diff");
    lines.push(f.patch.trimEnd());
    lines.push("```");
  }

  return `${lines.join("\n")}\n`;
}

export function parseArgs(argv) {
  const opts = {
    cwd: process.cwd(),
    mode: "uncommitted",
    base: "auto",
    commit: null,
    files: [],
    maxBytes: DEFAULT_MAX_BYTES,
    includeLockfiles: false,
    json: false,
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
    } else if (arg === "--uncommitted") {
      opts.mode = "uncommitted";
    } else if (arg === "--base") {
      opts.mode = "base";
      const next = argv[i + 1];
      if (next && !next.startsWith("-")) {
        opts.base = argv[++i];
      } else {
        opts.base = "auto";
      }
    } else if (arg.startsWith("--base=")) {
      opts.mode = "base";
      opts.base = arg.slice("--base=".length) || "auto";
    } else if (arg === "--commit") {
      opts.mode = "commit";
      const next = argv[i + 1];
      if (next && !next.startsWith("-")) {
        opts.commit = argv[++i];
      } else {
        opts.commit = "HEAD";
      }
    } else if (arg.startsWith("--commit=")) {
      opts.mode = "commit";
      opts.commit = arg.slice("--commit=".length) || "HEAD";
    } else if (arg === "--cwd") {
      opts.cwd = path.resolve(requireVal(++i, "--cwd"));
    } else if (arg.startsWith("--cwd=")) {
      opts.cwd = path.resolve(arg.slice("--cwd=".length));
    } else if (arg === "--files") {
      const val = requireVal(++i, "--files");
      for (const item of val.split(",").map((s) => s.trim()).filter(Boolean)) {
        opts.files.push(item);
      }
    } else if (arg.startsWith("--files=")) {
      const val = arg.slice("--files=".length);
      for (const item of val.split(",").map((s) => s.trim()).filter(Boolean)) {
        opts.files.push(item);
      }
    } else if (arg === "--max-bytes") {
      opts.maxBytes = Number(requireVal(++i, "--max-bytes"));
    } else if (arg.startsWith("--max-bytes=")) {
      opts.maxBytes = Number(arg.slice("--max-bytes=".length));
    } else if (arg === "--include-lockfiles") {
      opts.includeLockfiles = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!Number.isFinite(opts.maxBytes) || opts.maxBytes <= 0) {
    throw new Error("--max-bytes must be a positive number.");
  }

  return opts;
}

function printHelp() {
  console.log(`Usage: node collect-diff.mjs [options]

Modes:
  --uncommitted          Review staged, unstaged, and untracked changes (default)
  --base [ref]           Review merge-base(<ref>, HEAD)...HEAD (defaults to auto-detecting main/master)
  --commit [sha]         Review a single commit (defaults to HEAD)

Options:
  --cwd <path>           Target git repository path (default: current directory)
  --files <p1,p2>        Filter changed files by path substring or glob
  --max-bytes <n>        Max UTF-8 diff budget in bytes (default: 48000)
  --include-lockfiles    Include lockfiles and minified assets
  --json                 Output structured JSON instead of Markdown packet
  -h, --help             Show this help message

Exit codes:
  0  Diff collected
  2  No changes to review
  1  Error (not a git repo, invalid ref, or bad arguments)`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const result = collectDiff(opts);
  if (result.empty) {
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log("No changes found to review.");
    }
    process.exit(2);
  }

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    process.stdout.write(formatReviewPacket(result));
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
