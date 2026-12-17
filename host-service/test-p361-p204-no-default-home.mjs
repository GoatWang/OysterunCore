// P361 E4: the P204 Grok test file, run without OYSTERUN_CONFIG_DIR, writes
// nothing under the home folder's .oysterun. HOME is a temporary folder.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

test("P204 test file without OYSTERUN_CONFIG_DIR leaves HOME/.oysterun absent", () => {
  const home = mkdtempSync(join(tmpdir(), "oysterun-p361-e4-home-"));
  try {
    const env = { ...process.env, HOME: home };
    for (const key of Object.keys(env)) {
      if (key.startsWith("OYSTERUN_")) delete env[key];
    }
    const run = spawnSync(
      process.execPath,
      [join(here, "test-p204-gate2-grok-acp-adapter.mjs")],
      { cwd: here, env, encoding: "utf8", timeout: 300_000 }
    );
    assert.equal(run.error, undefined);
    assert.match(run.stdout, /^# tests \d+$/m, "the P204 file ran to its summary");
    assert.equal(existsSync(join(home, ".oysterun")), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
