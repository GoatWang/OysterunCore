// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { spawnSync } from "node:child_process";

// P452 requirement A: the tests that delete or rewrite Host data (P412 fixture,
// P233 and P090 rollback runners, P436 journal tests) touch only their own temp
// roots. Each runs in a child whose inherited config, Matrix and media paths
// point at decoy files in a separate folder; every decoy must survive unchanged.
const FIXED_TESTS = [
  "test-p412-update-rollback-protection.mjs",
  "test-p233-continuity-runner.mjs",
  "test-p090-update-restart-runner.mjs",
  "test-p436-matrix-wal-mode.mjs",
  "test-p436-matrix-wal-recovery.mjs",
];

function snapshot(root) {
  const rows = {};
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const stat = statSync(path);
      if (stat.isDirectory()) walk(path);
      else rows[relative(root, path)] = createHash("sha256").update(readFileSync(path)).digest("hex");
    }
  };
  walk(root);
  return rows;
}

for (const file of FIXED_TESTS) {
  test(`P452 ${file} deletes or changes nothing outside its own temp root`, (t) => {
    const decoy = mkdtempSync(join(tmpdir(), "p452-decoy-"));
    const childTmp = mkdtempSync(join(tmpdir(), "p452-child-tmp-"));
    t.after(() => { rmSync(decoy, { recursive: true, force: true }); rmSync(childTmp, { recursive: true, force: true }); });
    const config = join(decoy, "host");
    const matrix = join(decoy, "matrix");
    for (const dir of [config, join(matrix, "media"), join(decoy, "home")]) mkdirSync(dir, { recursive: true });
    for (const [path, body] of [
      [join(config, "config.json"), "{\"decoy\":true}\n"],
      [join(matrix, "homeserver.db"), "decoy legacy store\n"],
      [join(matrix, "homeserver.sqlite"), "decoy sqlite store\n"],
      [join(matrix, "homeserver.sqlite-wal"), "decoy wal\n"],
      [join(matrix, "media", "decoy.bin"), "decoy media\n"],
    ]) writeFileSync(path, body);
    const before = snapshot(decoy);
    const child = spawnSync(process.execPath, ["--test", file], {
      cwd: import.meta.dirname,
      encoding: "utf8",
      timeout: 360_000,
      env: {
        PATH: process.env.PATH,
        HOME: join(decoy, "home"),
        TMPDIR: childTmp,
        // The isolated runner resolves worktree dependencies through these.
        ...(process.env.NODE_OPTIONS ? { NODE_OPTIONS: process.env.NODE_OPTIONS } : {}),
        ...(process.env.NODE_PATH ? { NODE_PATH: process.env.NODE_PATH } : {}),
        ...(process.env.OYSTERUN_NODE_BIN ? { OYSTERUN_NODE_BIN: process.env.OYSTERUN_NODE_BIN } : {}),
        OYSTERUN_CONFIG_DIR: config,
        OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(matrix, "homeserver.db"),
        OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(matrix, "media"),
      },
    });
    const failures = (child.stdout || "").split("\n# Subtest").filter((block) => /\nnot ok /.test(block)).map((block) => block.slice(0, 1500));
    assert.equal(child.status, 0, `${file} failed in the decoy run:\n${failures.join("\n---\n") || (child.stdout || "").slice(-3000)}\n${(child.stderr || "").slice(-2000)}`);
    assert.deepEqual(snapshot(decoy), before, `${file} deleted or changed a file outside its own temp root`);
  });
}
