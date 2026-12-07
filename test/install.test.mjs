import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  installPlugins,
  listAvailablePlugins,
  uninstallPlugins,
} from "../scripts/install.mjs";

test("listAvailablePlugins discovers agy-doctor and agy-review", () => {
  const list = listAvailablePlugins();
  assert.deepEqual(list, ["agy-doctor", "agy-review"]);
});

test("installPlugins supports copy, link, replacing link with copy, and uninstall", (t) => {
  const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-install-test-"));
  t.after(() => fs.rmSync(targetDir, { recursive: true, force: true }));

  // 1. Link mode
  const linked = installPlugins({ targetDir, mode: "link" });
  assert.equal(linked.length, 2);
  assert.equal(fs.lstatSync(path.join(targetDir, "agy-review")).isSymbolicLink(), true);
  assert.equal(fs.existsSync(path.join(targetDir, "agy-review", "agents", "code-reviewer.md")), true);

  // 2. Replace symlink with copy mode
  const copied = installPlugins({ targetDir, mode: "copy", plugins: ["agy-review"] });
  assert.equal(copied.length, 1);
  assert.equal(fs.lstatSync(path.join(targetDir, "agy-review")).isDirectory(), true);
  assert.equal(fs.lstatSync(path.join(targetDir, "agy-review")).isSymbolicLink(), false);
  assert.equal(fs.existsSync(path.join(targetDir, "agy-review", "scripts", "collect-diff.mjs")), true);

  // 3. Uninstall both
  const removed = uninstallPlugins({ targetDir });
  assert.equal(removed.every((r) => r.removed), true);
  assert.equal(fs.existsSync(path.join(targetDir, "agy-review")), false);
  assert.equal(fs.existsSync(path.join(targetDir, "agy-doctor")), false);
});

test("installPlugins and uninstallPlugins reject unknown or unsafe plugin names", (t) => {
  const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-install-err-"));
  t.after(() => fs.rmSync(targetDir, { recursive: true, force: true }));

  assert.throws(() => installPlugins({ targetDir, plugins: ["../evil"] }), /Unknown plugin/);
  assert.throws(() => uninstallPlugins({ targetDir, plugins: ["../evil"] }), /Invalid plugin name/);

  const sourceDir = path.resolve("plugins");
  assert.throws(
    () => installPlugins({ sourceDir, targetDir: sourceDir, plugins: ["agy-doctor"] }),
    /Refusing to install plugin/,
  );
});
