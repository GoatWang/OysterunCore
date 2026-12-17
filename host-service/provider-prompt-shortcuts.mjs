import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
} from "fs";
import { extname, join, relative, resolve, sep } from "path";
import { requireProvider } from "./provider-registry.mjs";

function toPosixPath(value) {
  return value.split(sep).join("/");
}

function normalizeShortcutName(value) {
  return value.trim().replace(/^\/+/, "").toLowerCase();
}

function compareStableText(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function readPromptTitle(filePath, fallback) {
  const content = readFileSync(filePath, "utf-8");
  const firstLine = content.split(/\r?\n/).find((line) => line.trim());
  if (!firstLine) return fallback;
  return firstLine.replace(/^#+\s*/, "").trim() || fallback;
}

function assertPromptRootInsideAgentFolder(agentRoot, promptRoot) {
  if (
    promptRoot !== agentRoot &&
    !promptRoot.startsWith(`${agentRoot}${sep}`)
  ) {
    throw new Error("Provider prompt shortcut root escapes the agent folder");
  }
}

function hasSymlinkPathComponent(agentRoot, promptRoot) {
  const relativeRoot = relative(agentRoot, promptRoot);
  let currentPath = agentRoot;
  for (const component of relativeRoot.split(sep).filter(Boolean)) {
    currentPath = join(currentPath, component);
    if (lstatSync(currentPath).isSymbolicLink()) return true;
  }
  return false;
}

export function resolvePromptShortcutConflicts(candidates) {
  const shortcuts = [];
  const conflicts = [];
  const seenNames = new Map();
  const sortedCandidates = [...candidates].sort((left, right) =>
    compareStableText(left.relative_path, right.relative_path)
  );
  for (const candidate of sortedCandidates) {
    const normalizedName = normalizeShortcutName(candidate.name);
    const existing = seenNames.get(normalizedName);
    if (existing) {
      conflicts.push({
        name: normalizedName,
        kept_relative_path: existing.relative_path,
        omitted_relative_path: candidate.relative_path,
        reason: "case_insensitive_name_conflict",
      });
      continue;
    }
    seenNames.set(normalizedName, candidate);
    shortcuts.push(candidate);
  }
  return { shortcuts, conflicts };
}

export function scanProviderPromptShortcuts({ agentFolder, provider } = {}) {
  if (typeof agentFolder !== "string" || !agentFolder.trim()) {
    throw new Error("agentFolder required");
  }
  const providerInfo = requireProvider(provider);
  const config = providerInfo.promptShortcuts;
  if (!config) {
    return {
      provider: providerInfo.id,
      providerSupported: false,
      promptRoot: null,
      shortcuts: [],
      conflicts: [],
      skipped: [],
    };
  }

  const agentRoot = realpathSync(agentFolder);
  const configuredPromptRoot = resolve(agentRoot, config.directory);
  assertPromptRootInsideAgentFolder(agentRoot, configuredPromptRoot);
  if (!existsSync(configuredPromptRoot)) {
    return {
      provider: providerInfo.id,
      providerSupported: true,
      promptRoot: config.directory,
      shortcuts: [],
      conflicts: [],
      skipped: [],
    };
  }

  const resolvedPromptRoot = realpathSync(configuredPromptRoot);
  assertPromptRootInsideAgentFolder(agentRoot, resolvedPromptRoot);
  if (hasSymlinkPathComponent(agentRoot, configuredPromptRoot)) {
    return {
      provider: providerInfo.id,
      providerSupported: true,
      promptRoot: config.directory,
      shortcuts: [],
      conflicts: [],
      skipped: [{ relative_path: ".", reason: "symlink" }],
    };
  }

  const rootStats = lstatSync(configuredPromptRoot);
  if (!rootStats.isDirectory()) {
    throw new Error(
      `Provider prompt shortcut root is not a directory: ${config.directory}`
    );
  }

  const candidates = [];
  const skipped = [];
  const walk = (directoryPath) => {
    const entries = readdirSync(directoryPath, { withFileTypes: true }).sort(
      (left, right) => compareStableText(left.name, right.name)
    );
    for (const entry of entries) {
      const entryPath = join(directoryPath, entry.name);
      const relativePath = toPosixPath(
        relative(configuredPromptRoot, entryPath)
      );
      if (entry.isSymbolicLink()) {
        skipped.push({ relative_path: relativePath, reason: "symlink" });
        continue;
      }
      if (entry.isDirectory()) {
        if (config.recursive === true) walk(entryPath);
        continue;
      }
      if (
        !entry.isFile() ||
        extname(entry.name).toLowerCase() !== config.extension
      ) {
        continue;
      }
      const name = relativePath.slice(0, -config.extension.length);
      candidates.push({
        name,
        title: readPromptTitle(entryPath, name),
        provider: providerInfo.id,
        relative_path: relativePath,
        insert_path: `@${config.directory}/${relativePath}`,
        source: "provider_prompt_file",
      });
    }
  };
  walk(configuredPromptRoot);

  const { shortcuts, conflicts } = resolvePromptShortcutConflicts(candidates);

  return {
    provider: providerInfo.id,
    providerSupported: true,
    promptRoot: config.directory,
    shortcuts,
    conflicts,
    skipped,
  };
}
