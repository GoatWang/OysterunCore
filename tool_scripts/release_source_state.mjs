#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

function runGit(repoRoot, args) {
  const result = spawnSync("git", ["-C", repoRoot, ...args], {
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.status !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || "git failed";
    throw new Error(detail);
  }
  return result.stdout;
}

function parseStatus(output) {
  return output
    .split("\0")
    .filter(Boolean)
    .map((record) => ({
      code: record.slice(0, 2),
      path: record.slice(3),
    }));
}

export function inspectReleaseSource(repoRoot) {
  const requestedRoot = realpathSync(repoRoot);
  const topLevel = realpathSync(
    runGit(requestedRoot, ["rev-parse", "--show-toplevel"]).trim()
  );
  if (topLevel !== requestedRoot) {
    throw new Error(
      `release source must be the Git top level: ${requestedRoot} != ${topLevel}`
    );
  }

  const commit = runGit(topLevel, ["rev-parse", "HEAD"]).trim();
  const branchName = runGit(topLevel, [
    "rev-parse",
    "--abbrev-ref",
    "HEAD",
  ]).trim();
  const branch = branchName === "HEAD" ? "detached" : branchName;
  const entries = parseStatus(
    runGit(topLevel, [
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
    ])
  );
  const conflictedPaths = runGit(topLevel, [
    "diff",
    "--name-only",
    "--diff-filter=U",
  ])
    .split("\n")
    .filter(Boolean);

  return {
    schema: "oysterun.release_source_state.v1",
    repo_root: topLevel,
    commit,
    branch,
    clean: entries.length === 0 && conflictedPaths.length === 0,
    changes: entries,
    conflicted_paths: conflictedPaths,
  };
}

export function assertReleaseSourceClean(repoRoot) {
  const state = inspectReleaseSource(repoRoot);
  if (!state.clean) {
    const paths = [
      ...state.changes.map((entry) => `${entry.code} ${entry.path}`),
      ...state.conflicted_paths.map((entry) => `UU ${entry}`),
    ];
    throw new Error(
      `release source is not clean (${paths.length} path(s)): ${paths.join(", ")}`
    );
  }
  return state;
}

export function inspectPrivateDeploymentConfig(repoRoot, filePath, label) {
  if (!existsSync(filePath)) {
    throw new Error(`${label} deployment config is missing: ${filePath}`);
  }
  const resolvedRepoRoot = realpathSync(repoRoot);
  const resolvedPath = realpathSync(filePath);
  const stats = statSync(resolvedPath);
  if (!stats.isFile() || stats.size < 1) {
    throw new Error(
      `${label} deployment config must be a non-empty regular file`
    );
  }
  if ((stats.mode & 0o077) !== 0) {
    throw new Error(
      `${label} deployment config must not grant group or other permissions`
    );
  }
  const relativePath = path.relative(resolvedRepoRoot, resolvedPath);
  if (!relativePath.startsWith("..") && !path.isAbsolute(relativePath)) {
    const tracked = spawnSync(
      "git",
      [
        "-C",
        resolvedRepoRoot,
        "ls-files",
        "--error-unmatch",
        "--",
        relativePath,
      ],
      { encoding: "utf8" }
    );
    if (tracked.status === 0) {
      throw new Error(`${label} deployment config must remain untracked by Git`);
    }
  }
  return {
    path: resolvedPath,
    mode: (stats.mode & 0o777).toString(8).padStart(3, "0"),
    sha256: createHash("sha256")
      .update(readFileSync(resolvedPath))
      .digest("hex"),
  };
}

function parseArgs(argv) {
  const options = {
    repoRoot: path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      ".."
    ),
    requireClean: false,
    json: false,
    privateConfigs: [],
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--repo-root") {
      options.repoRoot = path.resolve(argv[index + 1] || "");
      index += 1;
    } else if (argument === "--require-clean") {
      options.requireClean = true;
    } else if (argument === "--json") {
      options.json = true;
    } else if (argument === "--private-config") {
      const value = argv[index + 1] || "";
      const separator = value.indexOf("=");
      if (separator < 1 || separator === value.length - 1) {
        throw new Error("--private-config requires LABEL=PATH");
      }
      options.privateConfigs.push({
        label: value.slice(0, separator),
        path: path.resolve(value.slice(separator + 1)),
      });
      index += 1;
    } else {
      throw new Error(`unknown argument: ${argument}`);
    }
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const state = options.requireClean
    ? assertReleaseSourceClean(options.repoRoot)
    : inspectReleaseSource(options.repoRoot);
  const privateConfigs = Object.fromEntries(
    options.privateConfigs.map((entry) => [
      entry.label,
      inspectPrivateDeploymentConfig(
        options.repoRoot,
        entry.path,
        entry.label
      ),
    ])
  );
  const output = {
    ...state,
    private_configs: privateConfigs,
  };
  if (options.json) {
    process.stdout.write(`${JSON.stringify(output)}\n`);
    return;
  }
  process.stdout.write(`[release-source] commit=${state.commit}\n`);
  process.stdout.write(`[release-source] branch=${state.branch}\n`);
  process.stdout.write(`[release-source] clean=${state.clean}\n`);
  if (!state.clean) {
    for (const entry of state.changes) {
      process.stdout.write(
        `[release-source] change=${entry.code} ${entry.path}\n`
      );
    }
    for (const conflictedPath of state.conflicted_paths) {
      process.stdout.write(
        `[release-source] conflict=${conflictedPath}\n`
      );
    }
  }
  for (const [label, config] of Object.entries(privateConfigs)) {
    process.stdout.write(
      `[release-source] private_config=${label} path=${config.path} mode=${config.mode} sha256=${config.sha256}\n`
    );
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    process.stderr.write(`[release-source] error: ${error.message}\n`);
    process.exitCode = 1;
  });
}
