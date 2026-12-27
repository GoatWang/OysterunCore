#!/usr/bin/env node

import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkProductSkillMirrors } from "./product_skill_mirror_lib.mjs";
import {
  SQLITE_SCHEMA_DECLARATION_FIELD,
  SQLITE_JOURNAL_DECLARATION_FIELD,
  CURRENT_SQLITE_JOURNAL_MODES,
  currentSqliteSchemaVersions,
} from "../host-service/sqlite-schema-compatibility.mjs";
import {
  npmDocsToInclude,
  npmPackageFiles,
  npmRequiredToolScripts,
} from "./oysterun_npm_package_manifest.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");
const stagingRoot = resolve(
  process.env.OYSTERUN_NPM_STAGING_DIR || join(repoRoot, "dist", "npm", "oysterun")
);
// A consumer install does not inherit host-service's top-level overrides.
// Bundle the locked JavaScript closure so npm never resolves the SDK's optional
// native Claude platform packages while installing the generated artifact.
const bundledClaudeBridgePackages = Object.freeze([
  "@agentclientprotocol/claude-agent-acp",
  "@agentclientprotocol/sdk",
  "@anthropic-ai/claude-agent-sdk",
  "diff",
  "zod",
]);
const excludedClaudeNativePackages = Object.freeze([
  "@anthropic-ai/claude-agent-sdk-darwin-arm64",
  "@anthropic-ai/claude-agent-sdk-darwin-x64",
  "@anthropic-ai/claude-agent-sdk-linux-arm64",
  "@anthropic-ai/claude-agent-sdk-linux-arm64-musl",
  "@anthropic-ai/claude-agent-sdk-linux-x64",
  "@anthropic-ai/claude-agent-sdk-linux-x64-musl",
  "@anthropic-ai/claude-agent-sdk-win32-arm64",
  "@anthropic-ai/claude-agent-sdk-win32-x64",
]);

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function ensureFile(path) {
  if (!existsSync(path) || !statSync(path).isFile()) {
    throw new Error(`required file is missing: ${relative(repoRoot, path)}`);
  }
}

function ensureDir(path) {
  if (!existsSync(path) || !statSync(path).isDirectory()) {
    throw new Error(`required directory is missing: ${relative(repoRoot, path)}`);
  }
}

function copyFileRelative(relativePath, targetRelativePath = relativePath) {
  const source = join(repoRoot, relativePath);
  const target = join(stagingRoot, targetRelativePath);
  ensureFile(source);
  mkdirSync(dirname(target), { recursive: true });
  cpSync(source, target, { force: true });
}

function copyDirRelative(relativePath, targetRelativePath = relativePath, filter = null) {
  const source = join(repoRoot, relativePath);
  const target = join(stagingRoot, targetRelativePath);
  ensureDir(source);
  cpSync(source, target, {
    recursive: true,
    force: true,
    filter: filter
      ? (sourcePath) => filter(relative(repoRoot, sourcePath), sourcePath)
      : undefined,
  });
}

function mergeRuntimeDependencies(rootPackage, hostPackage) {
  return {
    ...(hostPackage.dependencies || {}),
    ...(rootPackage.dependencies || {}),
  };
}

function mergeRuntimeOverrides(rootPackage, hostPackage) {
  return {
    ...(hostPackage.overrides || {}),
    ...(rootPackage.overrides || {}),
  };
}

function copyBundledRuntimePackage(packageName, hostPackageLock) {
  const packagePath = packageName.split("/");
  const source = join(repoRoot, "host-service", "node_modules", ...packagePath);
  const target = join(stagingRoot, "node_modules", ...packagePath);
  ensureDir(source);
  const installedPackage = readJson(join(source, "package.json"));
  const lockedPackage =
    hostPackageLock.packages?.[`node_modules/${packageName}`];
  if (!lockedPackage || installedPackage.version !== lockedPackage.version) {
    throw new Error(
      `bundled runtime package differs from Host lock: ${packageName}`
    );
  }
  cpSync(source, target, { recursive: true, force: true });
}

function hostServiceFilter(relativePath, sourcePath) {
  const name = basename(sourcePath);
  if (relativePath.includes("/node_modules")) return false;
  if (relativePath.includes("/.pytest_cache")) return false;
  if (name === "package-lock.json") return false;
  if (/^test-.*\.mjs$/.test(name)) return false;
  if (name === "host-boundary-test-support.mjs") return false;
  return true;
}

function writeTextRelative(relativePath, value, mode = null) {
  const target = join(stagingRoot, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, value);
  if (mode !== null) chmodSync(target, mode);
}

function assertExcludedPaths() {
  const forbidden = [
    "backend",
    "prompts",
    ".secrets",
    "dev/client/phone-app",
    "dev/client/web-chat/ios",
    "dev/client/web-chat/android",
    "dev/client/web-chat/src",
    "dev/client/web-chat/node_modules",
    "host-service/node_modules",
    "credential_copy",
  ];
  for (const path of forbidden) {
    if (existsSync(join(stagingRoot, path))) {
      throw new Error(`forbidden path included in npm staging package: ${path}`);
    }
  }
  for (const packageName of excludedClaudeNativePackages) {
    if (
      existsSync(
        join(stagingRoot, "node_modules", ...packageName.split("/"))
      )
    ) {
      throw new Error(
        `native provider package included in npm staging package: ${packageName}`
      );
    }
  }
}

function main() {
  const rootPackage = readJson(join(repoRoot, "package.json"));
  const hostPackage = readJson(join(repoRoot, "host-service", "package.json"));
  const hostPackageLock = readJson(
    join(repoRoot, "host-service", "package-lock.json")
  );
  const version = process.env.OYSTERUN_NPM_VERSION || hostPackage.version || "0.1.0";
  const runtimeDependencies = mergeRuntimeDependencies(rootPackage, hostPackage);
  const runtimeOverrides = mergeRuntimeOverrides(rootPackage, hostPackage);
  const productSkillMirrorCheck = checkProductSkillMirrors(repoRoot);
  if (!productSkillMirrorCheck.ok) {
    throw new Error(
      `product skill validation failed: ${productSkillMirrorCheck.errors.join(
        "; "
      )}`
    );
  }

  ensureFile(join(repoRoot, "bin", "oysterun.mjs"));
  ensureDir(join(repoRoot, "dev", "client", "connectivity"));
  ensureFile(join(repoRoot, "dev", "client", "web", "index.html"));
  ensureFile(join(repoRoot, "dev", "client", "web", "notification-sw.js"));
  ensureFile(join(repoRoot, "dev", "client", "web-chat", "dist", "index.html"));
  for (const doc of npmDocsToInclude) ensureFile(join(repoRoot, doc));
  ensureDir(
    join(
      repoRoot,
      "host-service",
      "templates",
      "demo-agents",
      "oysterun-github-tracker"
    )
  );
  for (const script of npmRequiredToolScripts) {
    ensureFile(join(repoRoot, "tool_scripts", script));
  }

  rmSync(stagingRoot, { recursive: true, force: true });
  mkdirSync(stagingRoot, { recursive: true });

  const packageJson = {
    name: "oysterun",
    oysterun_storage_layout_version: 2,
    // P412: an updater reads this from the retained source before a rollback.
    [SQLITE_SCHEMA_DECLARATION_FIELD]: currentSqliteSchemaVersions(),
    [SQLITE_JOURNAL_DECLARATION_FIELD]: CURRENT_SQLITE_JOURNAL_MODES,
    version,
    type: "module",
    description: "Oysterun Host installer and local service",
    bin: {
      oysterun: "bin/oysterun.mjs",
    },
    scripts: {
      postinstall:
        "node tool_scripts/verify_oysterun_runtime.mjs --package-install",
      prepublishOnly:
        "node tool_scripts/verify_oysterun_package_layout.mjs && node tool_scripts/verify_oysterun_release_receipt.mjs",
      setup: "node host-service/setup.mjs --release-setup",
      "service:install": "tool_scripts/oysterun_release_service.sh install",
      "service:start": "tool_scripts/oysterun_release_service.sh start",
      "service:stop": "tool_scripts/oysterun_release_service.sh stop",
      "service:restart": "tool_scripts/oysterun_release_service.sh restart",
      "service:update": "tool_scripts/oysterun_release_service.sh update",
      "service:complete-update": "tool_scripts/oysterun_release_service.sh complete-update",
      "service:repair": "tool_scripts/oysterun_release_service.sh repair",
      "service:restore": "tool_scripts/oysterun_release_service.sh restore",
      "service:lifecycle-status": "tool_scripts/oysterun_release_service.sh lifecycle-status",
      "service:status": "tool_scripts/oysterun_release_service.sh status",
      "service:logs": "tool_scripts/oysterun_release_service.sh logs",
      "service:uninstall": "tool_scripts/oysterun_release_service.sh uninstall",
    },
    files: [...npmPackageFiles],
    dependencies: runtimeDependencies,
    overrides: runtimeOverrides,
    bundledDependencies: ["@agentclientprotocol/claude-agent-acp"],
    engines: {
      node: ">=20",
    },
  };

  writeTextRelative("package.json", `${JSON.stringify(packageJson, null, 2)}\n`);
  writeTextRelative(
    ".npmignore",
    [
      "# Generated by tool_scripts/package_oysterun_npm.mjs.",
      "# Keep this file so npm uses this package boundary instead of ancestor repository ignore rules.",
      "",
    ].join("\n")
  );
  copyFileRelative("README.md");
  copyFileRelative("bin/oysterun.mjs");
  chmodSync(join(stagingRoot, "bin", "oysterun.mjs"), 0o755);

  copyDirRelative("host-service", "host-service", hostServiceFilter);
  copyDirRelative("host-service/assets", "host-service/assets");
  // P881: guarantee +x on every bundled private tmux target inside the npm staging tree.
  const privateTmuxManifestPath = join(
    stagingRoot,
    "host-service",
    "assets",
    "private-tmux",
    "manifest.json"
  );
  ensureFile(privateTmuxManifestPath);
  const privateTmuxManifest = readJson(privateTmuxManifestPath);
  for (const [targetKey, targetSpec] of Object.entries(privateTmuxManifest.targets || {})) {
    const targetBin = join(
      stagingRoot,
      "host-service",
      "assets",
      "private-tmux",
      targetSpec.relative_path
    );
    ensureFile(targetBin);
    chmodSync(targetBin, 0o755);
    if (!targetSpec.sha256) {
      throw new Error(`private tmux manifest missing sha256 for ${targetKey}`);
    }
  }
  for (const packageName of bundledClaudeBridgePackages) {
    copyBundledRuntimePackage(packageName, hostPackageLock);
  }

  for (const script of npmRequiredToolScripts) {
    copyFileRelative(join("tool_scripts", script));
    if (script.endsWith(".sh")) {
      chmodSync(join(stagingRoot, "tool_scripts", script), 0o755);
    }
  }

  copyDirRelative("desktop/linux");
  chmodSync(join(stagingRoot, "desktop", "linux", "oysterun-host-launcher.sh"), 0o755);
  chmodSync(join(stagingRoot, "desktop", "linux", "oysterun-host-tray.py"), 0o755);

  copyDirRelative("dev/client/connectivity");
  copyFileRelative("dev/client/web/index.html");
  copyFileRelative("dev/client/web/notification-sw.js");
  writeTextRelative(
    "dev/client/web/oysterun-release-prebuilt.marker",
    "Oysterun npm release package uses this prebuilt dashboard asset.\n"
  );

  copyDirRelative("dev/client/web-chat/dist");
  writeTextRelative(
    "dev/client/web-chat/oysterun-release-prebuilt.marker",
    "Oysterun npm release package uses this prebuilt Route C web-chat dist.\n"
  );

  // Package only Host runtime static assets (favicons, logo, social preview) — never website source/build trees.
  copyDirRelative("static/favicons");
  copyFileRelative("static/oysterun_logo_v5.PNG");
  copyFileRelative("static/oysterun-social-preview.png");
  for (const doc of npmDocsToInclude) copyFileRelative(doc);

  assertExcludedPaths();

  console.log(`Oysterun npm staging package written to ${stagingRoot}`);
  console.log("Next:");
  console.log(`  cd ${stagingRoot}`);
  console.log("  npm pack --dry-run");
}

main();
