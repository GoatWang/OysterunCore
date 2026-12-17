#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { computePackageTreeSha256 } from "./oysterun_release_receipt_lib.mjs";

import { loadArtifactHostTarget } from "./npm_artifact_host_target.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");
const hostPackagePath = join(repoRoot, "host-service", "package.json");
const stagingRoot = join(repoRoot, "dist", "npm", "oysterun");
const releaseReceiptPath = join(
  repoRoot,
  "dist",
  "npm",
  "oysterun-release-receipt.json"
);

function parseArgs(argv) {
  const opts = {
    packageName: "oysterun",
    channel: "beta",
    base: null,
    dryRun: false,
    packageStaging: true,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--package" && argv[i + 1]) {
      opts.packageName = argv[++i];
    } else if (arg === "--channel" && argv[i + 1]) {
      opts.channel = argv[++i];
    } else if (arg === "--base" && argv[i + 1]) {
      opts.base = argv[++i];
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--no-package") {
      opts.packageStaging = false;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return opts;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function execGit(args, options = {}) {
  return execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
}

function captureSourceState() {
  const commit = execGit(["rev-parse", "HEAD"]).trim();
  const status = execGit([
    "status",
    "--porcelain=v1",
    "--untracked-files=all",
  ]);
  const diff = execGit(["diff", "--binary", "HEAD"]);
  const untracked = execGit([
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ])
    .split("\0")
    .filter(Boolean)
    .sort();
  const hash = createHash("sha256");
  hash.update(commit);
  hash.update("\0");
  hash.update(status);
  hash.update("\0");
  hash.update(diff);
  for (const path of untracked) {
    hash.update(path);
    hash.update("\0");
    hash.update(readFileSync(join(repoRoot, path)));
    hash.update("\0");
  }
  return {
    commit,
    worktree_dirty: status.trim().length > 0,
    changed_entry_count: status.trim() ? status.trimEnd().split("\n").length : 0,
    state_sha256: hash.digest("hex"),
  };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function deriveBaseVersion(version) {
  const match = String(version).match(/^(\d+\.\d+\.\d+)(?:-.+)?$/);
  if (!match) {
    throw new Error(`host-service/package.json version is not semver-like: ${version}`);
  }
  return match[1];
}

function fetchPublishedVersions(packageName) {
  const raw = execFileSync("npm", ["view", packageName, "versions", "--json"], {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  if (Array.isArray(parsed)) return parsed.map(String);
  if (typeof parsed === "string") return [parsed];
  throw new Error(`unexpected npm versions payload for ${packageName}`);
}

function fetchPublishedDistTags(packageName) {
  const raw = execFileSync("npm", ["view", packageName, "dist-tags", "--json"], {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") {
    throw new Error(`unexpected npm dist-tags payload for ${packageName}`);
  }
  return parsed;
}

function parseSemver(version) {
  const match = String(version).match(
    /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/
  );
  if (!match) {
    throw new Error(`cannot compare non-semver version: ${version}`);
  }
  return {
    core: match.slice(1, 4).map((part) => Number.parseInt(part, 10)),
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

function compareSemver(leftVersion, rightVersion) {
  const left = parseSemver(leftVersion);
  const right = parseSemver(rightVersion);
  for (let index = 0; index < left.core.length; index += 1) {
    if (left.core[index] !== right.core[index]) {
      return left.core[index] < right.core[index] ? -1 : 1;
    }
  }
  if (left.prerelease.length === 0 || right.prerelease.length === 0) {
    if (left.prerelease.length === right.prerelease.length) return 0;
    return left.prerelease.length === 0 ? 1 : -1;
  }
  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = left.prerelease[index];
    const rightPart = right.prerelease[index];
    if (leftPart === undefined || rightPart === undefined) {
      return leftPart === rightPart ? 0 : leftPart === undefined ? -1 : 1;
    }
    if (leftPart === rightPart) continue;
    const leftNumeric = /^\d+$/.test(leftPart);
    const rightNumeric = /^\d+$/.test(rightPart);
    if (leftNumeric && rightNumeric) {
      return Number(leftPart) < Number(rightPart) ? -1 : 1;
    }
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    return leftPart < rightPart ? -1 : 1;
  }
  return 0;
}

function computeNextPrerelease({ versions, base, channel }) {
  const re = new RegExp(`^${escapeRegExp(base)}-${escapeRegExp(channel)}\\.(\\d+)$`);
  let max = -1;
  for (const version of versions) {
    const match = version.match(re);
    if (!match) continue;
    const n = Number.parseInt(match[1], 10);
    if (Number.isSafeInteger(n) && n > max) max = n;
  }
  return {
    maxExisting: max,
    nextVersion: `${base}-${channel}.${max + 1}`,
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!["beta", "latest"].includes(opts.channel)) {
    throw new Error("--channel must be beta or latest");
  }

  if (!opts.packageStaging && !opts.dryRun) {
    throw new Error(
      "--no-package is diagnostic-only and cannot produce publish commands; use --dry-run for version inspection"
    );
  }

  const originalHostPackageText = readFileSync(hostPackagePath, "utf8");
  const hostPackage = JSON.parse(originalHostPackageText);
  const base = opts.base || deriveBaseVersion(hostPackage.version);
  const versions = fetchPublishedVersions(opts.packageName);
  const distTags = fetchPublishedDistTags(opts.packageName);
  const { maxExisting, nextVersion } =
    opts.channel === "beta"
      ? computeNextPrerelease({ versions, base, channel: opts.channel })
      : { maxExisting: null, nextVersion: base };

  if (versions.includes(nextVersion)) {
    throw new Error(`computed version already exists on npm: ${nextVersion}`);
  }
  const registryLatest = distTags.latest ? String(distTags.latest) : null;
  if (
    opts.channel === "beta" &&
    registryLatest &&
    compareSemver(nextVersion, registryLatest) <= 0
  ) {
    throw new Error(
      `computed beta version ${nextVersion} is not newer than registry latest ${registryLatest}; choose a newer release train with --base <version>`
    );
  }

  console.log(`package: ${opts.packageName}`);
  console.log(`base: ${base}`);
  console.log(`current host-service version: ${hostPackage.version}`);
  console.log(`registry latest version: ${registryLatest || "none"}`);
  if (opts.channel === "beta") {
    console.log(
      maxExisting >= 0
        ? `highest published ${opts.channel}: ${base}-${opts.channel}.${maxExisting}`
        : `highest published ${opts.channel}: none`
    );
  }
  console.log(`next ${opts.channel} version: ${nextVersion}`);

  if (opts.dryRun) {
    console.log("dry run: host-service/package.json not modified");
    return;
  }

  // Fail before version mutation if the later Host gate has no exact task binding.
  const artifactTarget = loadArtifactHostTarget();
  // P452: every release gate runs with a task-only env. Inherited OYSTERUN_*
  // values never reach a gate; only the task bindings the gates read are kept,
  // and the Host config dir is the exact artifact target's (inside its task root).
  const gateEnv = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("OYSTERUN_"))),
    ...Object.fromEntries(["OYSTERUN_NPM_ARTIFACT_TARGET_FILE", "OYSTERUN_NPM_STAGING_DIR", "OYSTERUN_NPM_VERSION"]
      .filter((key) => typeof process.env[key] === "string").map((key) => [key, process.env[key]])),
    OYSTERUN_CONFIG_DIR: artifactTarget.config_dir,
  };

  try {
    console.log("running release workflow contract check");
    execFileSync(
      process.execPath,
      [join(repoRoot, "tool_scripts", "test_release_workflow_gates.mjs")],
      {
        cwd: repoRoot,
        env: gateEnv,
        stdio: "inherit",
      }
    );
    hostPackage.version = nextVersion;
    writeJson(hostPackagePath, hostPackage);
    console.log("updated: host-service/package.json");

    console.log("running release gate: npm run test:p058");
    execFileSync("npm", ["run", "test:p058"], {
      cwd: repoRoot,
      env: gateEnv,
      stdio: "inherit",
    });
    console.log("running release gate: npm run test:npm-artifact");
    execFileSync("npm", ["run", "test:npm-artifact"], {
      cwd: repoRoot,
      env: gateEnv,
      stdio: "inherit",
    });
    execFileSync(
      process.execPath,
      [
        join(repoRoot, "tool_scripts", "verify_oysterun_package_layout.mjs"),
        "--package-root",
        stagingRoot,
      ],
      {
        cwd: repoRoot,
        stdio: "inherit",
      }
    );
    execFileSync("npm", ["pack", "--dry-run"], {
      cwd: stagingRoot,
      stdio: "inherit",
    });

    const packageJson = readJson(join(stagingRoot, "package.json"));
    if (packageJson.version !== nextVersion) {
      throw new Error(
        `staging version mismatch: expected ${nextVersion}, got ${packageJson.version}`
      );
    }
    const tarballPath = join(stagingRoot, `oysterun-${nextVersion}.tgz`);
    if (!existsSync(tarballPath)) {
      throw new Error(`artifact test did not retain expected tarball: ${tarballPath}`);
    }
    const sourceState = captureSourceState();
    const packageTree = computePackageTreeSha256(stagingRoot);
    writeJson(releaseReceiptPath, {
      schema: "oysterun.npm_release_receipt.v1",
      package_name: opts.packageName,
      package_version: nextVersion,
      channel: opts.channel,
      registry_latest_at_prepare: registryLatest,
      source_commit: sourceState.commit,
      source_worktree_dirty: sourceState.worktree_dirty,
      source_changed_entry_count: sourceState.changed_entry_count,
      source_state_sha256: sourceState.state_sha256,
      package_tree_sha256: packageTree.sha256,
      package_tree_file_count: packageTree.file_count,
      tarball_path: tarballPath,
      tarball_sha256: sha256File(tarballPath),
      verified_at: new Date().toISOString(),
      gates: {
        release_workflow_contract: "passed",
        package_layout: "passed",
        native_runtime: "passed",
        fresh_install: "passed",
        fresh_install_host_cold_start: "passed",
        health: "passed",
        pack_dry_run: "passed",
      },
    });
    console.log(`release receipt: ${releaseReceiptPath}`);
  } catch (error) {
    writeFileSync(hostPackagePath, originalHostPackageText);
    rmSync(stagingRoot, { recursive: true, force: true });
    rmSync(releaseReceiptPath, { force: true });
    throw error;
  }

  console.log("");
  console.log("Next publish commands:");
  console.log("  cd dist/npm/oysterun");
  console.log("  npm pkg get version");
  console.log("  npm pack --dry-run");
  console.log(`  interactive TTY: npm publish --tag ${opts.channel}`);
  console.log("  keep the same publish process alive through npm write-auth");
}

main();
