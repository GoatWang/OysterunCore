import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateProductSkillFile } from "./product_skill_schema_lib.mjs";

export const PRODUCT_SKILL_NAMES = Object.freeze([
  "oysterun-sessions",
  "oysterun-session-chat",
  "oysterun-scheduler",
  "oysterun-mail",
  "oysterun-notifications",
  "oysterun-website",
  "oysterun-telegram",
  "oysterun-usage",
  "oysterun-bug-report",
]);

const PRODUCT_SKILL_NAME_SET = new Set(PRODUCT_SKILL_NAMES);
const AGGREGATE_SKILL_NAME = "oysterun";
const AGGREGATE_OWNERSHIP_MARKER = "<!-- oysterun-skill-set: true -->";

export function getRepoRoot() {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

export function getProductSkillRoots(repoRoot = getRepoRoot()) {
  return {
    sourceRoot: join(repoRoot, "skills"),
    aggregateSourcePath: join(repoRoot, "skills", "Oysterun", "SKILL.md"),
    aggregateSourceModuleMirrorRoot: join(
      repoRoot,
      "skills",
      "Oysterun",
      "modules"
    ),
    aggregateHostAssetPath: join(
      repoRoot,
      "host-service",
      "assets",
      "product-skills",
      "Oysterun",
      "SKILL.md"
    ),
    hostAssetRoot: join(repoRoot, "host-service", "assets", "product-skills"),
    providerHostAssetRoot: join(
      repoRoot,
      "host-service",
      "assets",
      "product-skills",
      "Oysterun",
      "modules"
    ),
  };
}

function fail(message) {
  throw new Error(message);
}

function assertProductSkillName(skillName) {
  if (!PRODUCT_SKILL_NAME_SET.has(skillName)) {
    fail(`unknown product skill: ${skillName}`);
  }
}

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function validateSkillPath(
  filePath,
  { expectedName, aggregate = false } = {}
) {
  try {
    const schema = validateProductSkillFile(filePath, { expectedName });
    const source = readFileSync(filePath, "utf8");
    if (aggregate && !source.includes(AGGREGATE_OWNERSHIP_MARKER)) {
      fail(`${filePath}: missing ${AGGREGATE_OWNERSHIP_MARKER}`);
    }
    if (aggregate) {
      for (const skillName of PRODUCT_SKILL_NAMES) {
        if (!source.includes(`modules/${skillName}/SKILL.md`)) {
          fail(`${filePath}: missing aggregate route for ${skillName}`);
        }
      }
    }
    return {
      ...schema,
      ownership_marker_present:
        !aggregate || source.includes(AGGREGATE_OWNERSHIP_MARKER),
      module_routes_complete:
        !aggregate ||
        PRODUCT_SKILL_NAMES.every((skillName) =>
          source.includes(`modules/${skillName}/SKILL.md`)
        ),
    };
  } catch (err) {
    return {
      ok: false,
      path: filePath,
      error: err.message,
    };
  }
}

function assertValidSkillPath(filePath, options = {}) {
  const validation = validateSkillPath(filePath, options);
  if (!validation.ok) fail(validation.error);
  return validation;
}

function compareFilePair(sourcePath, mirrorPath, label) {
  if (!existsSync(sourcePath)) {
    return { ok: false, reason: `missing source ${label}: ${sourcePath}` };
  }
  if (!existsSync(mirrorPath)) {
    return { ok: false, reason: `missing mirror ${label}: ${mirrorPath}` };
  }
  if (sha256File(sourcePath) !== sha256File(mirrorPath)) {
    return { ok: false, reason: `mirror drift for ${label}` };
  }
  return { ok: true, reason: null };
}

function sortedDirEntries(dirPath) {
  return readdirSync(dirPath, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
}

export function walkSkillFiles(skillRoot) {
  const files = [];
  const stack = [skillRoot];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of sortedDirEntries(current)) {
      const entryPath = join(current, entry.name);
      if (entry.isSymbolicLink()) {
        fail(`product skill trees must not contain symlinks: ${entryPath}`);
      }
      if (entry.isDirectory()) {
        stack.push(entryPath);
        continue;
      }
      if (!entry.isFile()) {
        fail(`product skill trees must contain only files/directories: ${entryPath}`);
      }
      const stats = statSync(entryPath);
      files.push({
        path: relative(skillRoot, entryPath),
        size: stats.size,
        mode: stats.mode & 0o777,
        sha256: sha256File(entryPath),
      });
    }
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

export function buildSkillTreeManifest(rootDir, skillName) {
  assertProductSkillName(skillName);
  const skillRoot = join(rootDir, skillName);
  if (!existsSync(skillRoot)) {
    return {
      skill: skillName,
      root: skillRoot,
      exists: false,
      files: [],
    };
  }
  const stats = statSync(skillRoot);
  if (!stats.isDirectory()) {
    fail(`product skill path is not a directory: ${skillRoot}`);
  }
  return {
    skill: skillName,
    root: skillRoot,
    exists: true,
    files: walkSkillFiles(skillRoot),
  };
}

function manifestSignature(manifest) {
  return JSON.stringify(
    manifest.files.map((file) => ({
      path: file.path,
      size: file.size,
      sha256: file.sha256,
    }))
  );
}

function compareManifestPair(source, mirror) {
  if (!source.exists) {
    return {
      ok: false,
      reason: `missing source product skill ${source.skill}`,
    };
  }
  if (!mirror.exists) {
    return {
      ok: false,
      reason: `missing mirror product skill ${mirror.skill}`,
    };
  }
  if (manifestSignature(source) !== manifestSignature(mirror)) {
    return {
      ok: false,
      reason: `mirror drift for ${source.skill}`,
    };
  }
  return { ok: true, reason: null };
}

export function checkProductSkillMirrors(repoRoot = getRepoRoot()) {
  const roots = getProductSkillRoots(repoRoot);
  const skills = [];
  const errors = [];
  // P801/P840 R4: single-source skills/ only; reject git-tracked .codex/skills/ files or
  // retired Oysterun product skill mirror paths under .codex/skills/ without blocking
  // unrelated untracked developer skills on a local machine.
  const retiredCodexMirrorDir = join(repoRoot, ".codex", "skills");
  if (existsSync(retiredCodexMirrorDir)) {
    const reservedCodexSkillPaths = ["Oysterun", ...PRODUCT_SKILL_NAMES];
    for (const reservedName of reservedCodexSkillPaths) {
      const reservedPath = join(retiredCodexMirrorDir, reservedName);
      if (existsSync(reservedPath)) {
        errors.push(`retired Oysterun product skill mirror must not exist: ${reservedPath}`);
      }
    }
    try {
      const trackedCodexSkills = execFileSync(
        "git",
        ["-C", repoRoot, "ls-files", "--", ".codex/skills"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
      )
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter(Boolean);
      if (trackedCodexSkills.length > 0) {
        errors.push(
          `retired .codex/skills/ must not contain git-tracked files: ${trackedCodexSkills.join(", ")}`
        );
      }
    } catch {
      // Non-git fixture directories still enforce the reserved Oysterun product skill paths above.
    }
  }
  const aggregateSourceSchema = validateSkillPath(
    roots.aggregateSourcePath,
    {
      expectedName: AGGREGATE_SKILL_NAME,
      aggregate: true,
    }
  );
  const aggregateHostAssetSchema = validateSkillPath(
    roots.aggregateHostAssetPath,
    {
      expectedName: AGGREGATE_SKILL_NAME,
      aggregate: true,
    }
  );
  for (const validation of [
    aggregateSourceSchema,
    aggregateHostAssetSchema,
  ]) {
    if (!validation.ok) errors.push(validation.error);
  }
  const aggregateHostAssetCheck = compareFilePair(
    roots.aggregateSourcePath,
    roots.aggregateHostAssetPath,
    "aggregate Host packaged skill"
  );
  if (!aggregateHostAssetCheck.ok) {
    errors.push(aggregateHostAssetCheck.reason);
  }

  for (const skillName of PRODUCT_SKILL_NAMES) {
    const source = buildSkillTreeManifest(roots.sourceRoot, skillName);
    const aggregateSourceModuleMirror = buildSkillTreeManifest(
      roots.aggregateSourceModuleMirrorRoot,
      skillName
    );
    const hostAsset = buildSkillTreeManifest(roots.hostAssetRoot, skillName);
    const providerHostAsset = buildSkillTreeManifest(
      roots.providerHostAssetRoot,
      skillName
    );
    const sourceSchema = validateSkillPath(
      join(roots.sourceRoot, skillName, "SKILL.md"),
      { expectedName: skillName }
    );
    const aggregateSourceModuleSchema = validateSkillPath(
      join(roots.aggregateSourceModuleMirrorRoot, skillName, "SKILL.md"),
      { expectedName: skillName }
    );
    const hostAssetSchema = validateSkillPath(
      join(roots.hostAssetRoot, skillName, "SKILL.md"),
      { expectedName: skillName }
    );
    const providerHostAssetSchema = validateSkillPath(
      join(roots.providerHostAssetRoot, skillName, "SKILL.md"),
      { expectedName: skillName }
    );
    for (const validation of [
      sourceSchema,
      aggregateSourceModuleSchema,
      hostAssetSchema,
      providerHostAssetSchema,
    ]) {
      if (!validation.ok) errors.push(validation.error);
    }
    const aggregateSourceModuleCheck = compareManifestPair(
      source,
      aggregateSourceModuleMirror
    );
    const hostAssetCheck = compareManifestPair(source, hostAsset);
    const providerHostAssetCheck = compareManifestPair(source, providerHostAsset);
    if (!aggregateSourceModuleCheck.ok) {
      errors.push(aggregateSourceModuleCheck.reason);
    }
    if (!hostAssetCheck.ok) errors.push(hostAssetCheck.reason);
    if (!providerHostAssetCheck.ok) errors.push(providerHostAssetCheck.reason);
    skills.push({
      name: skillName,
      source,
      aggregate_source_module_mirror: aggregateSourceModuleMirror,
      host_asset: hostAsset,
      provider_host_asset: providerHostAsset,
      source_schema: sourceSchema,
      aggregate_source_module_schema: aggregateSourceModuleSchema,
      host_asset_schema: hostAssetSchema,
      provider_host_asset_schema: providerHostAssetSchema,
      aggregate_source_module_matches_source:
        aggregateSourceModuleCheck.ok,
      host_asset_matches_source: hostAssetCheck.ok,
      provider_host_asset_matches_source: providerHostAssetCheck.ok,
    });
  }
  return {
    ok: errors.length === 0,
    repo_root: repoRoot,
    source_root: roots.sourceRoot,
    host_asset_root: roots.hostAssetRoot,
    provider_host_asset_root: roots.providerHostAssetRoot,
    aggregate: {
      name: AGGREGATE_SKILL_NAME,
      ownership_marker: AGGREGATE_OWNERSHIP_MARKER,
      canonical_path: roots.aggregateSourcePath,
      host_asset_path: roots.aggregateHostAssetPath,
      canonical_schema: aggregateSourceSchema,
      host_asset_schema: aggregateHostAssetSchema,
      host_asset_matches_source: aggregateHostAssetCheck.ok,
    },
    product_skills: PRODUCT_SKILL_NAMES,
    skills,
    errors,
  };
}

function copyDirectoryContents(sourceDir, targetDir) {
  mkdirSync(targetDir, { recursive: true });
  for (const entry of sortedDirEntries(sourceDir)) {
    const sourcePath = join(sourceDir, entry.name);
    const targetPath = join(targetDir, entry.name);
    if (entry.isSymbolicLink()) {
      fail(`refusing to mirror product skill symlink: ${sourcePath}`);
    }
    if (entry.isDirectory()) {
      copyDirectoryContents(sourcePath, targetPath);
      continue;
    }
    if (!entry.isFile()) {
      fail(`refusing to mirror non-file product skill entry: ${sourcePath}`);
    }
    const stats = statSync(sourcePath);
    copyFileSync(sourcePath, targetPath);
    chmodSync(targetPath, stats.mode & 0o777);
  }
}

export function copyProductSkillDirectory(sourceDir, targetDir) {
  if (!existsSync(sourceDir) || !statSync(sourceDir).isDirectory()) {
    fail(`missing source product skill directory: ${sourceDir}`);
  }
  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(dirname(targetDir), { recursive: true });
  copyDirectoryContents(sourceDir, targetDir);
}

function copyProductSkillFile(sourcePath, targetPath) {
  if (!existsSync(sourcePath) || !statSync(sourcePath).isFile()) {
    fail(`missing source product skill file: ${sourcePath}`);
  }
  mkdirSync(dirname(targetPath), { recursive: true });
  const stats = statSync(sourcePath);
  copyFileSync(sourcePath, targetPath);
  chmodSync(targetPath, stats.mode & 0o777);
}

export function syncProductSkillMirrors(repoRoot = getRepoRoot()) {
  const roots = getProductSkillRoots(repoRoot);
  const copied = [];
  assertValidSkillPath(roots.aggregateSourcePath, {
    expectedName: AGGREGATE_SKILL_NAME,
    aggregate: true,
  });
  for (const skillName of PRODUCT_SKILL_NAMES) {
    assertValidSkillPath(
      join(roots.sourceRoot, skillName, "SKILL.md"),
      { expectedName: skillName }
    );
  }

  copyProductSkillFile(
    roots.aggregateSourcePath,
    roots.aggregateHostAssetPath
  );
  copied.push({
    skill: AGGREGATE_SKILL_NAME,
    source: roots.aggregateSourcePath,
    host_asset: roots.aggregateHostAssetPath,
  });

  for (const skillName of PRODUCT_SKILL_NAMES) {
    const sourceDir = join(roots.sourceRoot, skillName);
    const aggregateSourceModuleTargetDir = join(
      roots.aggregateSourceModuleMirrorRoot,
      skillName
    );
    const hostAssetTargetDir = join(roots.hostAssetRoot, skillName);
    const providerHostAssetTargetDir = join(roots.providerHostAssetRoot, skillName);
    copyProductSkillDirectory(sourceDir, aggregateSourceModuleTargetDir);
    copyProductSkillDirectory(sourceDir, hostAssetTargetDir);
    copyProductSkillDirectory(sourceDir, providerHostAssetTargetDir);
    copied.push({
      skill: skillName,
      source: sourceDir,
      aggregate_source_module_mirror: aggregateSourceModuleTargetDir,
      host_asset: hostAssetTargetDir,
      provider_host_asset: providerHostAssetTargetDir,
    });
  }
  const check = checkProductSkillMirrors(repoRoot);
  return {
    ok: check.ok,
    repo_root: repoRoot,
    copied,
    check,
  };
}
