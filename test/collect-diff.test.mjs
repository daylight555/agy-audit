import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { collectDiff, formatReviewPacket, parseArgs } from "../plugins/agy-review/scripts/collect-diff.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COLLECT_SCRIPT = path.resolve(__dirname, "..", "plugins", "agy-review", "scripts", "collect-diff.mjs");

function makeTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-review-test-"));
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" });
  return dir;
}

function writeFile(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

test("collectDiff handles unborn HEAD with staged and untracked files", (t) => {
  const repo = makeTempRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  writeFile(repo, "src/app.mjs", "export const x = 1;\n");
  execFileSync("git", ["add", "src/app.mjs"], { cwd: repo });
  // Modify staged file in working tree on unborn HEAD
  writeFile(repo, "src/app.mjs", "export const x = 1;\nexport const x2 = 2;\n");
  writeFile(repo, "src/new.mjs", "export const y = 2;\n");

  const res = collectDiff({ cwd: repo, mode: "uncommitted" });
  assert.equal(res.empty, false);
  assert.equal(res.meta.branch, "(unborn HEAD)");
  assert.deepEqual(
    res.includedFiles.map((f) => f.path),
    ["src/app.mjs", "src/new.mjs"],
  );
  assert.equal(res.includedFiles[0].added, 2);
  assert.match(res.includedFiles[0].patch, /\+export const x2 = 2;/);
  assert.equal(res.includedFiles[1].untracked, true);
  assert.equal(res.includedFiles[1].added, 1);
  assert.match(res.includedFiles[1].patch, /\+export const y = 2;/);
});

test("collectDiff does not double-count staged+unstaged edits or emit reverted phantom files", (t) => {
  const repo = makeTempRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  writeFile(repo, "a.js", "one\n");
  writeFile(repo, "b.js", "keep\n");
  execFileSync("git", ["add", "."], { cwd: repo });
  execFileSync("git", ["commit", "-m", "init"], { cwd: repo, stdio: "ignore" });

  // Stage an edit then revert it in working tree -> net diff vs HEAD must be empty
  writeFile(repo, "b.js", "temp\n");
  execFileSync("git", ["add", "b.js"], { cwd: repo });
  writeFile(repo, "b.js", "keep\n");
  const revertedOnly = collectDiff({ cwd: repo, mode: "uncommitted" });
  assert.equal(revertedOnly.empty, true);

  // Overlapping staged + unstaged edits on a.js -> single net diff vs HEAD (+2/-1, not double-counted)
  writeFile(repo, "a.js", "two\n");
  execFileSync("git", ["add", "a.js"], { cwd: repo });
  writeFile(repo, "a.js", "two\nthree\n");
  const overlap = collectDiff({ cwd: repo, mode: "uncommitted", files: ["**/*.js"] });
  assert.deepEqual(
    overlap.includedFiles.map((f) => f.path),
    ["a.js"],
  );
  assert.equal(overlap.includedFiles[0].added, 2);
  assert.equal(overlap.includedFiles[0].deleted, 1);
});

test("parseArgs handles optional --commit before flags and rejects missing required flag values", () => {
  const parsed = parseArgs(["--commit", "--json"]);
  assert.equal(parsed.mode, "commit");
  assert.equal(parsed.commit, "HEAD");
  assert.equal(parsed.json, true);

  assert.throws(() => parseArgs(["--cwd"]), /requires a value/);
  assert.throws(() => parseArgs(["--cwd", "--json"]), /requires a value/);
});

test("collectDiff skips binary and lockfiles, discovers related tests, and respects --include-lockfiles", (t) => {
  const repo = makeTempRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  writeFile(repo, "src/math.mjs", "export function add(a, b) { return a + b; }\n");
  writeFile(repo, "test/math.test.mjs", "import { add } from '../src/math.mjs';\n");
  writeFile(repo, "package-lock.json", '{"lockfileVersion": 3}\n');
  execFileSync("git", ["add", "."], { cwd: repo });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: repo, stdio: "ignore" });

  // Modify source, lockfile, and add binary file
  writeFile(repo, "src/math.mjs", "export function add(a, b) { return a + b + 0; }\n");
  writeFile(repo, "package-lock.json", '{"lockfileVersion": 3, "name": "demo"}\n');
  writeFile(repo, "assets/icon.bin", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));

  const res = collectDiff({ cwd: repo, mode: "uncommitted" });
  assert.deepEqual(
    res.includedFiles.map((f) => f.path),
    ["src/math.mjs"],
  );
  assert.deepEqual(res.relatedTests, ["test/math.test.mjs"]);

  const skippedByPath = new Map(res.skippedFiles.map((s) => [s.path, s.reason]));
  assert.equal(skippedByPath.get("package-lock.json"), "lockfile-or-generated");
  assert.equal(skippedByPath.get("assets/icon.bin"), "binary");

  const withLock = collectDiff({ cwd: repo, mode: "uncommitted", includeLockfiles: true });
  assert.deepEqual(
    withLock.includedFiles.map((f) => f.path),
    ["package-lock.json", "src/math.mjs"],
  );

  const md = formatReviewPacket(res);
  assert.match(md, /# Review Diff Packet/);
  assert.match(md, /## Related Test Files/);
  assert.match(md, /test\/math\.test\.mjs/);
});

test("collectDiff supports --base, --commit, --files filter, and --max-bytes budget", (t) => {
  const repo = makeTempRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  writeFile(repo, "a.txt", "line1\n");
  execFileSync("git", ["add", "."], { cwd: repo });
  execFileSync("git", ["commit", "-m", "base commit"], { cwd: repo, stdio: "ignore" });

  execFileSync("git", ["checkout", "-b", "feat/demo"], { cwd: repo, stdio: "ignore" });
  writeFile(repo, "a.txt", "line1\nline2\n");
  writeFile(repo, "b.txt", "x".repeat(600) + "\n");
  execFileSync("git", ["add", "."], { cwd: repo });
  execFileSync("git", ["commit", "-m", "feat change"], { cwd: repo, stdio: "ignore" });

  const baseRes = collectDiff({ cwd: repo, mode: "base", base: "main" });
  assert.equal(baseRes.meta.baseRef, "main");
  assert.equal(baseRes.meta.commits.length, 1);
  assert.deepEqual(
    baseRes.includedFiles.map((f) => f.path),
    ["a.txt", "b.txt"],
  );

  const filtered = collectDiff({ cwd: repo, mode: "base", base: "main", files: ["a.txt"] });
  assert.deepEqual(
    filtered.includedFiles.map((f) => f.path),
    ["a.txt"],
  );

  const tinyBudget = collectDiff({ cwd: repo, mode: "commit", commit: "HEAD", maxBytes: 120 });
  assert.equal(tinyBudget.truncated, true);
  assert.ok(
    tinyBudget.includedFiles.some((f) => f.truncated) ||
      tinyBudget.skippedFiles.some((s) => s.reason === "budget-exceeded"),
  );
});

test("CLI exits with code 2 when working tree has no changes", (t) => {
  const repo = makeTempRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  writeFile(repo, "README.md", "hello\n");
  execFileSync("git", ["add", "."], { cwd: repo });
  execFileSync("git", ["commit", "-m", "init"], { cwd: repo, stdio: "ignore" });

  const proc = spawnSync(process.execPath, [COLLECT_SCRIPT, "--cwd", repo, "--uncommitted"], {
    encoding: "utf8",
  });
  assert.equal(proc.status, 2);
  assert.match(proc.stdout, /No changes found/);
});
