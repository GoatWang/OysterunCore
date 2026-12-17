#!/usr/bin/env node

// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertReleaseSourceClean,
  inspectPrivateDeploymentConfig,
  inspectReleaseSource,
} from "./release_source_state.mjs";

const fixture = mkdtempSync(path.join(os.tmpdir(), "oysterun-release-source-"));

function git(...args) {
  const result = spawnSync("git", ["-C", fixture, ...args], {
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    result.stderr || result.stdout || `git ${args.join(" ")} failed`
  );
}

try {
  git("init", "-q");
  git("config", "user.email", "release-test@oysterun.local");
  git("config", "user.name", "Oysterun Release Test");
  writeFileSync(path.join(fixture, ".gitignore"), ".secrets/\n");
  writeFileSync(path.join(fixture, "tracked.txt"), "one\n");
  git("add", ".gitignore", "tracked.txt");
  git("commit", "-qm", "fixture");

  const clean = assertReleaseSourceClean(fixture);
  assert.equal(clean.clean, true);
  assert.match(clean.commit, /^[0-9a-f]{40}$/);

  mkdirSync(path.join(fixture, ".secrets"));
  const privateConfigPath = path.join(
    fixture,
    ".secrets",
    "ignored-token"
  );
  writeFileSync(privateConfigPath, "secret\n", { mode: 0o600 });
  assert.equal(assertReleaseSourceClean(fixture).clean, true);
  assert.equal(
    inspectPrivateDeploymentConfig(
      fixture,
      privateConfigPath,
      "Fixture"
    ).mode,
    "600"
  );

  writeFileSync(path.join(fixture, "tracked.txt"), "two\n");
  assert.equal(inspectReleaseSource(fixture).clean, false);
  assert.throws(
    () => assertReleaseSourceClean(fixture),
    /release source is not clean/
  );
  git("checkout", "--", "tracked.txt");

  writeFileSync(path.join(fixture, "untracked.txt"), "untracked\n");
  const untracked = inspectReleaseSource(fixture);
  assert.equal(untracked.clean, false);
  assert.equal(untracked.changes[0].code, "??");
  assert.equal(untracked.changes[0].path, "untracked.txt");

  // Run through a symlinked folder, the command line must still check the source.
  const linkRoot = mkdtempSync(path.join(os.tmpdir(), "oysterun-release-source-link-"));
  try {
    const linkedScripts = path.join(linkRoot, "tool_scripts");
    symlinkSync(path.dirname(fileURLToPath(import.meta.url)), linkedScripts);
    const viaLink = spawnSync(
      process.execPath,
      [path.join(linkedScripts, "release_source_state.mjs"), "--repo-root", fixture, "--require-clean"],
      { encoding: "utf8" }
    );
    assert.notEqual(viaLink.status, 0, "a dirty source passed when the checker ran through a symlink");
    assert.match(viaLink.stderr, /release source is not clean/);
  } finally {
    rmSync(linkRoot, { recursive: true, force: true });
  }

  console.log("Managed Connectivity release source checks passed");
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
