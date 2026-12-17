#!/usr/bin/env node
// P455 §6: runs the real beta publish prepare with a fake npm and registry, so its gate
// order, gate environment, failure restore and version check are executed, not text-matched.
// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixture = mkdtempSync(join(tmpdir(), "oysterun-prepare-gates-"));
const repo = join(fixture, "repo");
const bin = join(fixture, "bin");
const log = join(fixture, "steps.jsonl");
const target = { config_dir: join(fixture, "task", "host") };
const targetFile = join(fixture, "artifact-target.json");
const hostPackagePath = join(repo, "host-service", "package.json");
// Odd spacing, so the restore is proved byte for byte rather than by re-serialising.
const originalHostPackage = '{ "name": "oysterun",  "version": "1.6.0-beta.37" }\n';

const recorder = (step) => `import { appendFileSync, readFileSync } from "node:fs";
appendFileSync(process.env.PREPARE_FAKE_LOG, JSON.stringify({
  step: ${JSON.stringify(step)},
  argv: process.argv.slice(2),
  version: JSON.parse(readFileSync(${JSON.stringify(hostPackagePath)}, "utf8")).version,
  oysterun_env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("OYSTERUN_"))),
}) + "\\n");
`;

function setup() {
  rmSync(repo, { recursive: true, force: true });
  rmSync(log, { force: true });
  for (const path of ["prepare_oysterun_beta_publish.mjs", "oysterun_release_receipt_lib.mjs"]) {
    mkdirSync(join(repo, "tool_scripts"), { recursive: true });
    copyFileSync(join(repoRoot, "tool_scripts", path), join(repo, "tool_scripts", path));
  }
  mkdirSync(join(repo, "host-service"), { recursive: true });
  copyFileSync(join(repoRoot, "host-service", "storage-layout.mjs"), join(repo, "host-service", "storage-layout.mjs"));
  writeFileSync(hostPackagePath, originalHostPackage);
  // Target validation has its own test (test_npm_artifact_host_target.mjs); here only its config folder matters.
  writeFileSync(
    join(repo, "tool_scripts", "npm_artifact_host_target.mjs"),
    'import { readFileSync } from "node:fs";\nexport const loadArtifactHostTarget = (env = process.env) => JSON.parse(readFileSync(env.OYSTERUN_NPM_ARTIFACT_TARGET_FILE, "utf8"));\n'
  );
  writeFileSync(join(repo, "tool_scripts", "test_release_workflow_gates.mjs"), recorder("release_workflow_contract"));
  writeFileSync(join(repo, "tool_scripts", "verify_oysterun_package_layout.mjs"), recorder("package_layout"));
  writeFileSync(join(repo, ".gitignore"), "dist/\n");
  const git = (...args) => assert.equal(spawnSync("git", args, { cwd: repo }).status, 0, `git ${args.join(" ")}`);
  git("init", "-q");
  git("-c", "user.email=fixture@example.invalid", "-c", "user.name=fixture", "add", "-A");
  git("-c", "user.email=fixture@example.invalid", "-c", "user.name=fixture", "commit", "-q", "-m", "fixture");
}

mkdirSync(bin, { recursive: true });
writeFileSync(
  join(bin, "npm"),
  `#!${process.execPath}
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
if (args[0] === "view") {
  process.stdout.write(args[2] === "versions" ? process.env.FAKE_VERSIONS : process.env.FAKE_DIST_TAGS);
  process.exit(0);
}
const step = args[0] === "run" ? args[1] : args.join(" ");
const version = JSON.parse(readFileSync(${JSON.stringify(hostPackagePath)}, "utf8")).version;
appendFileSync(process.env.PREPARE_FAKE_LOG, JSON.stringify({
  step,
  version,
  oysterun_env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("OYSTERUN_"))),
}) + "\\n");
if (process.env.FAKE_FAIL === step) process.exit(1);
if (step === "test:npm-artifact") {
  const staging = join(${JSON.stringify(repo)}, "dist", "npm", "oysterun");
  mkdirSync(staging, { recursive: true });
  writeFileSync(join(staging, "package.json"), JSON.stringify({ name: "oysterun", version }));
  writeFileSync(join(staging, \`oysterun-\${version}.tgz\`), "fixture tarball");
}
`
);
chmodSync(join(bin, "npm"), 0o755);
writeFileSync(targetFile, JSON.stringify(target));

function prepare(extra = {}) {
  setup();
  const result = spawnSync(process.execPath, [join(repo, "tool_scripts", "prepare_oysterun_beta_publish.mjs"), "--channel", "beta"], {
    cwd: repo,
    encoding: "utf8",
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: fixture,
      PREPARE_FAKE_LOG: log,
      FAKE_VERSIONS: JSON.stringify(["1.6.0-beta.36", "1.6.0-beta.37"]),
      FAKE_DIST_TAGS: JSON.stringify({ latest: "1.5.9", beta: "1.6.0-beta.37" }),
      // The publisher's own Host values must never reach a gate.
      OYSTERUN_CONFIG_DIR: join(fixture, "publisher-host"),
      OYSTERUN_PORT: "8802",
      OYSTERUN_SESSION_ID: "publisher-session",
      OYSTERUN_NPM_ARTIFACT_TARGET_FILE: targetFile,
      ...extra,
    },
  });
  const steps = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
  return { result, steps };
}

const receiptPath = join(repo, "dist", "npm", "oysterun-release-receipt.json");
try {
  // Success: gates in order, each on the task-only environment, then the publish commands.
  let { result, steps } = prepare();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    steps.map((entry) => entry.step),
    ["release_workflow_contract", "test:p058", "test:npm-artifact", "package_layout", "pack --dry-run"]
  );
  assert.equal(steps[0].version, "1.6.0-beta.37", "the contract check runs before the version changes");
  assert.equal(steps[1].version, "1.6.0-beta.38", "the version is raised before the release gates");
  for (const entry of steps.slice(0, 3)) {
    assert.deepEqual(entry.oysterun_env, {
      OYSTERUN_CONFIG_DIR: target.config_dir,
      OYSTERUN_NPM_ARTIFACT_TARGET_FILE: targetFile,
    }, `${entry.step} must get only the task-only gate environment`);
  }
  assert.ok(!JSON.stringify(steps).includes("previous_release"), "prepare never runs the previous-release check");
  assert.ok(result.stdout.indexOf("Next publish commands:") > result.stdout.indexOf("release receipt:"));
  const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
  assert.equal(receipt.package_version, "1.6.0-beta.38");
  assert.equal(receipt.registry_latest_at_prepare, "1.5.9");

  // A failing gate restores package.json byte for byte and leaves no receipt or publish commands.
  for (const failing of ["test:p058", "test:npm-artifact"]) {
    ({ result, steps } = prepare({ FAKE_FAIL: failing }));
    assert.notEqual(result.status, 0, failing);
    assert.equal(readFileSync(hostPackagePath, "utf8"), originalHostPackage, `${failing} must restore package.json`);
    assert.equal(existsSync(receiptPath), false, `${failing} must leave no release receipt`);
    assert.equal(existsSync(join(repo, "dist", "npm", "oysterun")), false, `${failing} must remove the staging folder`);
    assert.ok(!result.stdout.includes("Next publish commands:"), `${failing} must not print publish commands`);
  }

  // Equal is not newer: registry latest at the computed beta is refused before any gate runs.
  ({ result, steps } = prepare({ FAKE_DIST_TAGS: JSON.stringify({ latest: "1.6.0-beta.38" }) }));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /computed beta version 1\.6\.0-beta\.38 is not newer than registry latest 1\.6\.0-beta\.38/);
  assert.deepEqual(steps, []);
  assert.equal(readFileSync(hostPackagePath, "utf8"), originalHostPackage);

  // A computed beta not newer than registry latest is refused before any gate runs.
  ({ result, steps } = prepare({ FAKE_DIST_TAGS: JSON.stringify({ latest: "1.7.0" }) }));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /not newer than registry latest 1\.7\.0; choose a newer release train with --base <version>/);
  assert.deepEqual(steps, []);
  assert.equal(readFileSync(hostPackagePath, "utf8"), originalHostPackage);
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
console.log("prepare gate order checks passed");
