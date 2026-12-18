import { writeOysterunSkillInstallRecord } from "./oysterun-skill-fleet.mjs";
import { createOomKillAttributor } from "./oom-kill-evidence.mjs";
import { updateProviderRetryState } from './provider-retry-state.mjs';
import { createHash, randomUUID } from "crypto";
import { EventEmitter } from "events";
import { appendTaskProviderLifecycleDiagnostic } from "./host-runtime-diagnostics.mjs";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  renameSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "fs";
import { dirname, isAbsolute, join, relative, resolve } from "path";
import { fileURLToPath } from "url";
import { ClaudeCodeAdapter } from "./adapters/claude-code-adapter.mjs";
import { CodexAppServerAdapter } from "./adapters/codex-app-server-adapter.mjs";
import { GrokAcpAdapter } from "./adapters/grok-acp-adapter.mjs";
import { AgyAcpAdapter } from "./adapters/agy-acp-adapter.mjs";
import { OpencodeAcpAdapter } from "./adapters/opencode-acp-adapter.mjs";
import { DebugFixtureProviderAdapter } from "./adapters/debug-fixture-provider-adapter.mjs";
import { DebugLargeToolSpilloverProviderAdapter } from "./adapters/debug-large-tool-spillover-provider-adapter.mjs";
import { DebugP135CodexReplayProviderAdapter } from "./adapters/debug-p135-codex-replay-provider-adapter.mjs";
import { DebugRouteCStructuralReplayProviderAdapter } from "./adapters/debug-routec-structural-replay-provider-adapter.mjs";
import {
  getConfigDir,
  getDefaultProviderPermissionPolicy,
  isProviderPermissionDebugModeEnabled,
  readConfig,
} from "./config.mjs";
import {
  DESIRED_OPEN_RESTORE_FAILED_PRUNE_INTERVAL_MS,
  DESIRED_OPEN_RESTORE_FAILED_TTL_MS,
  DesiredOpenSessionStateOwner,
  isDesiredOpenRestoreFailureExpired,
} from "./desired-open-session-state.mjs";
import {
  createProviderUnavailableError,
  requireProvider,
} from "./provider-registry.mjs";
import { buildSessionCommandPath, resolveProviderCommand } from "./provider-command-detection.mjs";
import { createUserLoginShellPathSource } from "./user-login-shell-path.mjs";
import {
  applyModelSwitchAtBoundary,
  cancelModelSwitch,
  currentModelSelection,
  modelSwitchHoldsNextMessage,
  requestModelSwitch,
  serializeModelSwitch,
} from "./session-model-switch.mjs";
import {
  getSessionHistory,
  saveSessionRecord,
  setRetainedSessionIdsProvider,
  updateSessionRecord,
  upsertSessionRecord,
} from "./session-history.mjs";
import { canonicalSessionTags, normalizeSessionTags } from "./session-tags.mjs";
import {
  HOST_SESSION_RESUME_IDENTITY_KIND,
  getAdapterResumeIdentityKind,
  normalizeFixtureResumeGeneration,
  resolveAdapterResumeIdentityFromHistory,
} from "./provider-resume-contract.mjs";
import {
  buildSessionNameConflictMessage,
  buildUniqueDefaultSessionName,
  normalizeSessionName,
} from "./session-name.mjs";
import { getSessionNameCounterStore } from "./session-name-counter-store.mjs";
import {
  buildProviderStartupLifecycleEvent,
  buildProviderStartupRequestEvent,
  logProviderStartupEvent,
} from "./provider-startup-preflight.mjs";
import {
  checkProviderTrustAfterStart,
  getProviderTrustedFolderStatus,
} from "./provider-trust.mjs";
import { normalizeAssetReadablePaths } from "./workspace-policy.mjs";
import {
  blockRouteCHost2IntakeProviderDelivery,
  cancelRouteCHost2IntakeForMatrixEvent,
  claimRouteCHost2IntakeForProviderDelivery,
  getRouteCHost2IntakeProof,
  markRouteCHost2IntakeAgentTurnStarted,
  recordRouteCProviderDeliveryFailure,
} from "./matrix-event-correlator.mjs";
import {
  buildActionableOutboxSnapshot,
  paginateOutboxDiagnostics,
  pruneTerminalOutboxHistory,
} from "./session-lifecycle-snapshot.mjs";
import {
  OYSTERUN_PROVIDER_SKILL_SET_NAME,
  PROVIDER_SKILL_ROOT_SEGMENTS,
} from "./provider-skill-roots.mjs";
import { slashCommandNoOutputText } from "./slash-command-result-text.mjs";

// A Host or runtime restart keeps the existing identity, including legacy duplicate names.
const PRESERVE_EXISTING_SESSION_NAME = Symbol("preserveExistingSessionName");

const OYSTERUN_REAL_CODEX_DELIVERY_MARKER =
  "oysterun_real_codex_host_provider_delivery_no_pass";
const OYSTERUN_REAL_CLAUDE_DELIVERY_MARKER =
  "oysterun_real_claude_host_provider_delivery_no_pass";
const OYSTERUN_REAL_XAI_DELIVERY_MARKER =
  "oysterun_real_xai_host_provider_delivery_no_pass";
const OYSTERUN_REAL_CODEX_SEMANTIC_CONTRACT =
  "real_codex_e2e_semantic_contract";
const OYSTERUN_REAL_CLAUDE_SEMANTIC_CONTRACT =
  "real_claude_e2e_semantic_contract_no_pass";
const OYSTERUN_REAL_XAI_SEMANTIC_CONTRACT =
  "real_xai_e2e_semantic_contract_no_pass";
const OYSTERUN_REAL_AGY_DELIVERY_MARKER =
  "oysterun_real_agy_host_provider_delivery_no_pass";
const OYSTERUN_REAL_AGY_SEMANTIC_CONTRACT =
  "real_agy_e2e_semantic_contract_no_pass";
const OYSTERUN_REAL_OPENCODE_DELIVERY_MARKER =
  "oysterun_real_opencode_host_provider_delivery_no_pass";
const OYSTERUN_REAL_OPENCODE_SEMANTIC_CONTRACT =
  "real_opencode_e2e_semantic_contract_no_pass";
const PROVIDER_TURN_FAILED_NO_OUTPUT_CLASSIFICATION =
  "provider_turn_failed_without_output";
const PROVIDER_SESSION_AUTH_FAILURE_CLASSIFICATION =
  "provider_session_authentication_failed";
const PROVIDER_TURN_FAILED_NO_OUTPUT_MESSAGE =
  "The provider turn failed before producing a response. This session may be stale or the provider runtime may be unavailable. Start a new session or re-authenticate the provider, then try again.";
const providerSessionAuthFailureMessage = (providerId) => [
  `${providerId === "codex" ? "Codex" : "Claude"} login is required before this session can continue.`,
  "",
  "[Open Terminal](/app/terminal) and run:",
  "",
  `- ${providerId === "codex" ? "codex /login" : "claude /login"}`,
  "",
  "Then use Restart session to resume this chat.",
].join("\n");
const GROK_SESSION_AUTH_FAILURE_MESSAGE = [
  "Grok login is required before this session can continue.",
  "",
  "[Open Terminal](/app/terminal) and run:",
  "",
  "- grok login",
  "",
  "Then use Restart session to resume this chat.",
].join("\n");

// P423 item 2: agy has no Oysterun login flow; the user signs in to agy in a
// terminal and Oysterun reuses that login.
const AGY_SESSION_AUTH_FAILURE_MESSAGE = [
  "Provider login is required before this session can continue.",
  "",
  "Sign in to Antigravity in a terminal on this Host, or [Open Terminal](/app/terminal), and run:",
  "",
  "- agy",
  "",
  "Then use Restart session to resume this chat.",
].join("\n");

// P486 Q1: OpenCode has no Oysterun login flow; the user signs in to the
// model's provider with `opencode auth login` in a terminal.
const OPENCODE_SESSION_AUTH_FAILURE_MESSAGE = [
  "Provider login is required before this session can continue.",
  "",
  "Sign in to OpenCode in a terminal on this Host, or [Open Terminal](/app/terminal), and run:",
  "",
  "- opencode auth login",
  "",
  "Then use Restart session to resume this chat.",
].join("\n");

export function buildProviderAuthRequiredPresentation(provider) {
  const providerId = provider === "xai" ? "xai" : provider || null;
  return {
    failureClassification: PROVIDER_SESSION_AUTH_FAILURE_CLASSIFICATION,
    message:
      providerId === "xai"
        ? GROK_SESSION_AUTH_FAILURE_MESSAGE
        : providerId === "agy"
        ? AGY_SESSION_AUTH_FAILURE_MESSAGE
        : providerId === "opencode"
        ? OPENCODE_SESSION_AUTH_FAILURE_MESSAGE
        : providerSessionAuthFailureMessage(providerId),
    errorOrigin: "provider_runtime",
    errorScope: "provider_authentication",
    provider: providerId,
  };
}
const KNOWN_PROVIDER_AUTH_FAILURE_CODES = new Set([
  "auth_required",
  "authentication_required",
  "grok_authentication_required",
  "grok_authentication_failed",
  "agy_authentication_required",
  "opencode_authentication_required",
  "opencode_authentication_failed",
]);

function isKnownProviderAuthFailureOutput(providerId, text) {
  const value = String(text || "").trim();
  if (!value) return false;
  if (providerId === "claude") {
    return /(?:not logged in\.\s*run claude \/login|please run \/login)/iu.test(value);
  }
  if (providerId === "codex") {
    return (
      /codex provider is not logged in\.\s*run codex (?:\/login|login)/iu.test(value) ||
      /\b401\s+unauthorized\b/iu.test(value)
    );
  }
  if (providerId === "xai") {
    return /grok authentication is required\.\s*run grok login/iu.test(value);
  }
  return false;
}
const PRODUCT_SKILL_COPY_CONTRACT =
  "p54_product_skill_source_of_truth_split_v1";
const OYSTERUN_PROVIDER_SKILL_SET_MARKER =
  "<!-- oysterun-skill-set: true -->";
const OYSTERUN_PROVIDER_SKILL_COPY_CONTRACT =
  "p88_provider_skill_installation_controller_v1";
const DEFAULT_CLAUDE_CLAIMED_TURN_NO_OUTPUT_TIMEOUT_MS = 45000;
const PRODUCT_SKILL_NAMES = Object.freeze([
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
const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PRODUCT_SKILL_ROOTS = Object.freeze({
  sourceRoot: resolve(__dirname, "..", "skills"),
  codexMirrorRoot: resolve(__dirname, "..", ".codex", "skills"),
  hostAssetRoot: resolve(__dirname, "assets", "product-skills"),
});

class ProductSkillRequirementError extends Error {
  constructor(message, { statusCode = 409, reason = "product_skill_error" } = {}) {
    super(message);
    this.name = "ProductSkillRequirementError";
    this.code = "PRODUCT_SKILL_REQUIREMENT_ERROR";
    this.statusCode = statusCode;
    this.reason = reason;
  }
}

function normalizeProductSkillRoots(value = {}) {
  return {
    sourceRoot: resolve(value.sourceRoot || DEFAULT_PRODUCT_SKILL_ROOTS.sourceRoot),
    codexMirrorRoot: resolve(
      value.codexMirrorRoot || DEFAULT_PRODUCT_SKILL_ROOTS.codexMirrorRoot
    ),
    hostAssetRoot: resolve(
      value.hostAssetRoot || DEFAULT_PRODUCT_SKILL_ROOTS.hostAssetRoot
    ),
  };
}

function cloneJsonObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return JSON.parse(JSON.stringify(value));
}

function normalizeHostRestartString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function normalizeHostRestartNotificationConfig(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const storageOwner =
    normalizeHostRestartString(value.storageOwner) ||
    normalizeHostRestartString(value.storage_owner) ||
    "agent_config_notifications_enabled";
  const configKey =
    normalizeHostRestartString(value.configKey) ||
    normalizeHostRestartString(value.config_key) ||
    "notifications.enabled";
  return {
    enabled: value.enabled !== false && value.notifications_enabled !== false,
    storageOwner,
    configKey,
    currentSessionOnly:
      value.currentSessionOnly === true || value.current_session_only === true,
  };
}

function serializeHostRestartNotificationConfig(value) {
  const normalized = normalizeHostRestartNotificationConfig(value);
  if (!normalized) return null;
  return {
    enabled: normalized.enabled !== false,
    storage_owner: normalized.storageOwner,
    config_key: normalized.configKey,
    current_session_only: normalized.currentSessionOnly === true,
  };
}

function productSkillError(message, options = {}) {
  return new ProductSkillRequirementError(message, options);
}

function normalizeRequiredProductSkills(value) {
  if (value === undefined) return null;
  if (!Array.isArray(value)) {
    throw productSkillError("required_product_skills must be an array", {
      statusCode: 400,
      reason: "invalid_required_product_skills",
    });
  }
  const seen = new Set();
  const skills = [];
  for (const rawSkill of value) {
    const skillName = typeof rawSkill === "string" ? rawSkill.trim() : "";
    if (!skillName) {
      throw productSkillError(
        "required_product_skills entries must be non-empty strings",
        {
          statusCode: 400,
          reason: "invalid_required_product_skills",
        }
      );
    }
    if (!PRODUCT_SKILL_NAME_SET.has(skillName)) {
      throw productSkillError(`unknown required product skill: ${skillName}`, {
        statusCode: 400,
        reason: "unknown_required_product_skill",
      });
    }
    if (seen.has(skillName)) {
      throw productSkillError(`duplicate required product skill: ${skillName}`, {
        statusCode: 400,
        reason: "duplicate_required_product_skill",
      });
    }
    seen.add(skillName);
    skills.push(skillName);
  }
  return skills;
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function sortedDirEntries(path) {
  return readdirSync(path, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
}

export function buildProductSkillFileManifest(skillRoot) {
  const files = [];
  const stack = [skillRoot];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of sortedDirEntries(current)) {
      const entryPath = join(current, entry.name);
      if (entry.isSymbolicLink()) {
        throw productSkillError(
          `product skill trees must not contain symlinks: ${entryPath}`,
          { statusCode: 409, reason: "product_skill_symlink" }
        );
      }
      if (entry.isDirectory()) {
        stack.push(entryPath);
        continue;
      }
      if (!entry.isFile()) {
        throw productSkillError(
          `product skill trees must contain only files/directories: ${entryPath}`,
          { statusCode: 409, reason: "invalid_product_skill_entry" }
        );
      }
      const stats = statSync(entryPath);
      files.push({
        path: relative(skillRoot, entryPath),
        size: stats.size,
        sha256: sha256File(entryPath),
      });
    }
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

function buildProductSkillManifest(root, skillName) {
  const skillRoot = join(root, skillName);
  if (!existsSync(skillRoot)) {
    return { skillName, root: skillRoot, exists: false, files: [] };
  }
  if (!statSync(skillRoot).isDirectory()) {
    throw productSkillError(`product skill path is not a directory: ${skillRoot}`, {
      statusCode: 409,
      reason: "invalid_product_skill_root",
    });
  }
  return {
    skillName,
    root: skillRoot,
    exists: true,
    files: buildProductSkillFileManifest(skillRoot),
  };
}

function productSkillManifestSignature(manifest) {
  return JSON.stringify(manifest.files);
}

function assertManifestMatches(source, mirror, label) {
  if (!source.exists) {
    throw productSkillError(`missing product skill source: ${source.root}`, {
      statusCode: 409,
      reason: "missing_product_skill_source",
    });
  }
  if (!mirror.exists) {
    throw productSkillError(`missing ${label} product skill asset: ${mirror.root}`, {
      statusCode: 409,
      reason: "missing_product_skill_asset",
    });
  }
  if (productSkillManifestSignature(source) !== productSkillManifestSignature(mirror)) {
    throw productSkillError(
      `stale product skill mirror for ${source.skillName}: ${label}`,
      { statusCode: 409, reason: "product_skill_mirror_drift" }
    );
  }
}

function assertProductSkillMirrorsCurrent(productSkillRoots) {
  for (const skillName of PRODUCT_SKILL_NAMES) {
    const source = buildProductSkillManifest(productSkillRoots.sourceRoot, skillName);
    assertManifestMatches(
      source,
      buildProductSkillManifest(productSkillRoots.codexMirrorRoot, skillName),
      ".codex mirror"
    );
    assertManifestMatches(
      source,
      buildProductSkillManifest(productSkillRoots.hostAssetRoot, skillName),
      "Host packaged"
    );
  }
}

function assertPathInside(parentPath, childPath, label) {
  const relativePath = relative(parentPath, childPath);
  if (
    relativePath === "" ||
    relativePath.startsWith("..") ||
    isAbsolute(relativePath)
  ) {
    throw productSkillError(`${label} must stay inside the agent folder`, {
      statusCode: 400,
      reason: "product_skill_target_escape",
    });
  }
}

function normalizeProviderSkillProvider(providerId) {
  const normalized =
    typeof providerId === "string" && providerId.trim()
      ? providerId.trim().toLowerCase()
      : "claude";
  return Object.prototype.hasOwnProperty.call(
    PROVIDER_SKILL_ROOT_SEGMENTS,
    normalized
  )
    ? normalized
    : null;
}

function providerSkillTargetRootForAgent(agentRoot, providerId) {
  const provider = normalizeProviderSkillProvider(providerId);
  if (!provider) return null;
  return resolve(agentRoot, ...PROVIDER_SKILL_ROOT_SEGMENTS[provider]);
}

function oysterunProviderSkillSourceRoot(productSkillRoots) {
  return join(productSkillRoots.hostAssetRoot, OYSTERUN_PROVIDER_SKILL_SET_NAME);
}

// P610: the packaged skill set every project copy is compared with.
export function getOysterunProviderSkillSourceRoot(productSkillRoots = DEFAULT_PRODUCT_SKILL_ROOTS) {
  const roots = normalizeProductSkillRoots(productSkillRoots);
  assertOysterunProviderSkillPackagedSourceCurrent(roots);
  return oysterunProviderSkillSourceRoot(roots);
}

function assertOysterunProviderSkillPackagedSourceCurrent(productSkillRoots) {
  const aggregateHostAssetRoot = oysterunProviderSkillSourceRoot(
    productSkillRoots
  );
  const skillFile = join(aggregateHostAssetRoot, "SKILL.md");
  if (!existsSync(skillFile) || !statSync(skillFile).isFile()) {
    throw productSkillError("missing packaged Oysterun aggregate skill", {
      statusCode: 409,
      reason: "missing_oysterun_skill_set",
    });
  }
  if (!readFileSync(skillFile, "utf8").includes(OYSTERUN_PROVIDER_SKILL_SET_MARKER)) {
    throw productSkillError("missing packaged Oysterun ownership marker", {
      statusCode: 409,
      reason: "missing_oysterun_skill_set_marker",
    });
  }
  for (const skillName of PRODUCT_SKILL_NAMES) {
    const moduleSkill = join(
      aggregateHostAssetRoot,
      "modules",
      skillName,
      "SKILL.md"
    );
    if (!existsSync(moduleSkill) || !statSync(moduleSkill).isFile()) {
      throw productSkillError(
        `missing packaged Oysterun module skill: ${skillName}`,
        { statusCode: 409, reason: "missing_oysterun_skill_set_module" }
      );
    }
  }
  buildProductSkillFileManifest(aggregateHostAssetRoot);
}

export function getOysterunProviderSkillInstallationStatus({
  cwd,
  provider,
  productSkillRoots = DEFAULT_PRODUCT_SKILL_ROOTS,
}) {
  const roots = normalizeProductSkillRoots(productSkillRoots);
  const agentRoot = resolve(cwd || "");
  if (!existsSync(agentRoot) || !statSync(agentRoot).isDirectory()) {
    throw productSkillError(`agent folder does not exist: ${agentRoot}`, {
      statusCode: 400,
      reason: "missing_agent_folder",
    });
  }
  const normalizedProvider = normalizeProviderSkillProvider(provider);
  const sourceRoot = oysterunProviderSkillSourceRoot(roots);
  if (!normalizedProvider) {
    return {
      contract: OYSTERUN_PROVIDER_SKILL_COPY_CONTRACT,
      provider: typeof provider === "string" ? provider.trim() : "",
      provider_supported: false,
      target_root: null,
      skill_set_target: null,
      source: sourceRoot,
      source_validation: "packaged_host_asset",
      installed: false,
      ownership_marker_valid: false,
      can_install: false,
      default_checked: false,
      disabled: true,
      reason: "unsupported_provider_skill_root",
      marker: OYSTERUN_PROVIDER_SKILL_SET_MARKER,
    };
  }
  assertOysterunProviderSkillPackagedSourceCurrent(roots);
  const targetRoot = providerSkillTargetRootForAgent(agentRoot, normalizedProvider);
  const skillSetTarget = resolve(targetRoot, OYSTERUN_PROVIDER_SKILL_SET_NAME);
  assertPathInside(agentRoot, targetRoot, "provider skill target root");
  assertPathInside(agentRoot, skillSetTarget, "provider skill target");
  if (!existsSync(skillSetTarget)) {
    return {
      contract: OYSTERUN_PROVIDER_SKILL_COPY_CONTRACT,
      provider: normalizedProvider,
      provider_supported: true,
      target_root: targetRoot,
      skill_set_target: skillSetTarget,
      source: sourceRoot,
      source_validation: "packaged_host_asset",
      installed: false,
      ownership_marker_valid: false,
      can_install: true,
      default_checked: true,
      disabled: false,
      reason: "missing_oysterun_skill_set",
      marker: OYSTERUN_PROVIDER_SKILL_SET_MARKER,
    };
  }
  const stats = statSync(skillSetTarget);
  const skillFile = join(skillSetTarget, "SKILL.md");
  const markerValid =
    stats.isDirectory() &&
    existsSync(skillFile) &&
    statSync(skillFile).isFile() &&
    readFileSync(skillFile, "utf8").includes(OYSTERUN_PROVIDER_SKILL_SET_MARKER);
  return {
    contract: OYSTERUN_PROVIDER_SKILL_COPY_CONTRACT,
    provider: normalizedProvider,
    provider_supported: true,
    target_root: targetRoot,
    skill_set_target: skillSetTarget,
    source: sourceRoot,
    source_validation: "packaged_host_asset",
    installed: true,
    ownership_marker_valid: markerValid,
    can_install: markerValid,
    default_checked: false,
    disabled: !markerValid,
    reason: markerValid
      ? "existing_owned_oysterun_skill_set"
      : "existing_unowned_oysterun_skill_set",
    marker: OYSTERUN_PROVIDER_SKILL_SET_MARKER,
  };
}

export function installOysterunProviderSkillSet({
  cwd,
  provider,
  productSkillRoots = DEFAULT_PRODUCT_SKILL_ROOTS,
  overwrite = true,
}) {
  const roots = normalizeProductSkillRoots(productSkillRoots);
  const status = getOysterunProviderSkillInstallationStatus({
    cwd,
    provider,
    productSkillRoots: roots,
  });
  if (!status.can_install) {
    throw productSkillError(
      `Oysterun provider skill set cannot be installed: ${status.reason}`,
      { statusCode: 409, reason: status.reason }
    );
  }
  if (status.installed && status.ownership_marker_valid && overwrite !== true) {
    return {
      ...status,
      installed_now: false,
      skipped: true,
      reason: "existing_owned_oysterun_skill_set_requires_overwrite",
      copied: [],
    };
  }
  // P610: build the new copy beside the target and swap it in, so a failed copy
  // (for example a full disk) keeps the old skill set.
  mkdirSync(dirname(status.skill_set_target), { recursive: true });
  const suffix = `${process.pid}-${Date.now()}`;
  const staged = `${status.skill_set_target}.oysterun-new-${suffix}`;
  const previous = `${status.skill_set_target}.oysterun-old-${suffix}`;
  try {
    copyProductSkillDirectory(status.source, staged);
    writeOysterunSkillInstallRecord(staged, buildProductSkillFileManifest(staged));
  } catch (err) {
    rmSync(staged, { recursive: true, force: true });
    throw err;
  }
  if (existsSync(status.skill_set_target)) renameSync(status.skill_set_target, previous);
  try {
    renameSync(staged, status.skill_set_target);
  } catch (err) {
    if (existsSync(previous)) renameSync(previous, status.skill_set_target);
    rmSync(staged, { recursive: true, force: true });
    throw err;
  }
  rmSync(previous, { recursive: true, force: true });
  const copied = buildProductSkillFileManifest(status.skill_set_target);
  return {
    ...getOysterunProviderSkillInstallationStatus({
      cwd,
      provider,
      productSkillRoots: roots,
    }),
    installed_now: true,
    skipped: false,
    reason: status.installed
      ? "overwrote_owned_oysterun_skill_set"
      : "installed_missing_oysterun_skill_set",
    copied,
  };
}

function formatOysterunProviderSkillInstallOutcomeBody({ state, reason, error }) {
  if (state !== "completed") {
    const detail = error || reason || "unknown_error";
    return `Oysterun skill install/update failed: ${detail}. Provider delivery suppressed.`;
  }
  if (reason === "installed_missing_oysterun_skill_set") {
    return "Oysterun skills installed for this agent folder. Provider delivery suppressed.";
  }
  if (reason === "overwrote_owned_oysterun_skill_set") {
    return "Oysterun skills updated for this agent folder. Provider delivery suppressed.";
  }
  if (reason === "existing_owned_oysterun_skill_set_requires_overwrite") {
    return "Oysterun skills are already installed. Use /update_oysterun_skill to refresh them. Provider delivery suppressed.";
  }
  return "Oysterun skill install/update finished. Provider delivery suppressed.";
}

function copyProductSkillDirectory(sourceDir, targetDir) {
  copyDirectoryContents(sourceDir, targetDir);
}

function copyDirectoryContents(sourceDir, targetDir) {
  mkdirSync(targetDir, { recursive: true });
  for (const entry of sortedDirEntries(sourceDir)) {
    const sourcePath = join(sourceDir, entry.name);
    const targetPath = join(targetDir, entry.name);
    if (entry.isSymbolicLink()) {
      throw productSkillError(`refusing to copy product skill symlink: ${sourcePath}`, {
        statusCode: 409,
        reason: "product_skill_symlink",
      });
    }
    if (entry.isDirectory()) {
      copyDirectoryContents(sourcePath, targetPath);
      continue;
    }
    if (!entry.isFile()) {
      throw productSkillError(
        `refusing to copy non-file product skill entry: ${sourcePath}`,
        { statusCode: 409, reason: "invalid_product_skill_entry" }
      );
    }
    const stats = statSync(sourcePath);
    copyFileSync(sourcePath, targetPath);
    chmodSync(targetPath, stats.mode & 0o777);
  }
}

function copyRequiredProductSkillsToAgent({
  cwd,
  requiredProductSkills,
  productSkillRoots,
}) {
  const skills = normalizeRequiredProductSkills(requiredProductSkills);
  if (skills === null) {
    return {
      provided: false,
      contract: null,
      skills: [],
      copied: [],
    };
  }
  const agentRoot = resolve(cwd);
  if (!existsSync(agentRoot) || !statSync(agentRoot).isDirectory()) {
    throw productSkillError(`agent folder does not exist: ${agentRoot}`, {
      statusCode: 400,
      reason: "missing_agent_folder",
    });
  }
  assertProductSkillMirrorsCurrent(productSkillRoots);
  const targetRoot = resolve(agentRoot, ".claude", "skills");
  assertPathInside(agentRoot, targetRoot, "product skill target root");
  const copied = [];
  for (const skillName of skills) {
    const sourceDir = join(productSkillRoots.hostAssetRoot, skillName);
    const targetDir = resolve(targetRoot, skillName);
    assertPathInside(agentRoot, targetDir, "product skill target");
    rmSync(targetDir, { recursive: true, force: true });
    mkdirSync(dirname(targetDir), { recursive: true });
    copyDirectoryContents(sourceDir, targetDir);
    copied.push({
      skill: skillName,
      source: sourceDir,
      target: targetDir,
      files: buildProductSkillFileManifest(targetDir),
    });
  }
  return {
    provided: true,
    contract: PRODUCT_SKILL_COPY_CONTRACT,
    skills,
    targetRoot,
    copied,
  };
}

function normalizeRuntimeEnv(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const env = {};
  for (const [key, rawValue] of Object.entries(value)) {
    if (typeof key !== "string" || !key.trim()) continue;
    if (rawValue === undefined || rawValue === null) continue;
    env[key] = String(rawValue);
  }
  return env;
}

export function prepareProviderRuntimeWorkspace({
  cwd,
  provider,
  requiredProductSkills,
  productSkillRoots = DEFAULT_PRODUCT_SKILL_ROOTS,
  installOysterunSkills = false,
  runtimeCapabilityEnv,
  sessionPath,
}) {
  // P758: every Session and provider child process runs with the user's terminal
  // PATH (buildSessionCommandPath), never the Host's own PATH.
  if (typeof sessionPath !== "string" || !sessionPath) {
    throw new Error("A Session PATH is required to start a provider");
  }
  const roots = normalizeProductSkillRoots(productSkillRoots);
  const productSkillCopy = copyRequiredProductSkillsToAgent({
    cwd,
    requiredProductSkills,
    productSkillRoots: roots,
  });
  const oysterunProviderSkillInstall =
    installOysterunSkills === true
      ? installOysterunProviderSkillSet({
          cwd,
          provider,
          overwrite: true,
          productSkillRoots: roots,
        })
      : null;
  const normalizedRuntimeEnv = {
    ...normalizeRuntimeEnv(runtimeCapabilityEnv),
    PATH: sessionPath,
  };
  // P760: no provider trust write here; the provider records it (checkProviderTrustAfterStart).
  return {
    normalizedRuntimeEnv,
    productSkillCopy,
    oysterunProviderSkillInstall,
  };
}

function normalizeRedactionValues(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => (typeof entry === "string" ? entry : String(entry || "")))
    .filter((entry) => entry.length > 0);
}

function redactRuntimeCapabilityText(value, tokens) {
  let redacted = String(value);
  for (const token of tokens) {
    redacted = redacted.split(token).join("[redacted]");
  }
  return redacted;
}

function redactRuntimeCapabilityPayload(value, tokens, seen = new WeakSet()) {
  if (!tokens.length) return value;
  if (typeof value === "string") {
    return redactRuntimeCapabilityText(value, tokens);
  }
  if (!value || typeof value !== "object") return value;
  if (seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((entry) =>
      redactRuntimeCapabilityPayload(entry, tokens, seen)
    );
  }
  const next = {};
  for (const [key, entry] of Object.entries(value)) {
    next[key] = redactRuntimeCapabilityPayload(entry, tokens, seen);
  }
  return next;
}

function routeCRealProviderDeliveryMarker(providerId) {
  if (providerId === "codex") return OYSTERUN_REAL_CODEX_DELIVERY_MARKER;
  if (providerId === "claude") return OYSTERUN_REAL_CLAUDE_DELIVERY_MARKER;
  if (providerId === "xai") return OYSTERUN_REAL_XAI_DELIVERY_MARKER;
  if (providerId === "agy") return OYSTERUN_REAL_AGY_DELIVERY_MARKER;
  if (providerId === "opencode") return OYSTERUN_REAL_OPENCODE_DELIVERY_MARKER;
  if (providerId === "debug-fixture")
    return "oysterun_debug_fixture_host_provider_delivery_no_pass";
  if (providerId === "debug-large-tool-spillover")
    return "oysterun_debug_large_tool_spillover_host_provider_delivery_no_pass";
  if (providerId === "debug-p135-codex-replay")
    return "oysterun_debug_p135_codex_replay_host_provider_delivery_no_pass";
  if (providerId === "debug-routec-structural-replay")
    return "oysterun_debug_routec_structural_replay_host_provider_delivery_no_pass";
  return null;
}

function routeCRealProviderSemanticContract(providerId) {
  if (providerId === "codex") return OYSTERUN_REAL_CODEX_SEMANTIC_CONTRACT;
  if (providerId === "claude") return OYSTERUN_REAL_CLAUDE_SEMANTIC_CONTRACT;
  if (providerId === "xai") return OYSTERUN_REAL_XAI_SEMANTIC_CONTRACT;
  if (providerId === "agy") return OYSTERUN_REAL_AGY_SEMANTIC_CONTRACT;
  if (providerId === "opencode") return OYSTERUN_REAL_OPENCODE_SEMANTIC_CONTRACT;
  if (providerId === "debug-fixture")
    return "debug_fixture_semantic_contract";
  if (providerId === "debug-large-tool-spillover")
    return "debug_large_tool_spillover_semantic_contract";
  if (providerId === "debug-p135-codex-replay")
    return "debug_p135_codex_replay_semantic_contract";
  if (providerId === "debug-routec-structural-replay")
    return "debug_routec_structural_replay_semantic_contract";
  return null;
}

function normalizeProviderMetadataId(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function normalizeTimeoutMs(value, fallback, label) {
  if (value === undefined || value === null) return fallback;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) {
    throw new Error(`${label} must be a non-negative finite number`);
  }
  return numeric;
}

/**
 * Manages multiple agent sessions through a pluggable interface adapter.
 * The current default adapter is Claude Code.
 *
 * Adapted from CCSessions/session-manager.mjs for Oysterun host service.
 * Key addition: agent-level session mapping (agent_id → session).
 */
// A restored Session's recorded provider permission values are old data:
// ordinary mode restores it with the fixed product policy, and only the
// dedicated provider_permission Debug switch keeps the recorded value.
export function resolveRestoredProviderPermission(provider, record, providerPermissionDebugModeEnabled) {
  const recorded = {
    permissionMode: record.permission_mode ?? undefined,
    approvalPolicy: record.approval_policy ?? undefined,
    sandboxMode: record.sandbox_mode ?? undefined,
  };
  if (providerPermissionDebugModeEnabled === true) return recorded;
  if (provider === "claude") {
    return { permissionMode: getDefaultProviderPermissionPolicy("claude"), approvalPolicy: undefined, sandboxMode: undefined };
  }
  if (provider === "codex") {
    return { permissionMode: undefined, approvalPolicy: getDefaultProviderPermissionPolicy("codex"), sandboxMode: "danger-full-access" };
  }
  if (provider === "xai") {
    return { permissionMode: undefined, approvalPolicy: getDefaultProviderPermissionPolicy("xai"), sandboxMode: undefined };
  }
  return recorded;
}

// P507/P524: a runtime the Host itself stops, kills or replaces (Stop, delete,
// Restart, Host shutdown) ends with a signal on purpose. Only a signal the Host
// did not send is reported as suspected out of memory, for every provider.
// P773: a Session whose restore already failed, or a sign-in-required shell,
// never becomes ready by itself and runs no turn; a provider update does not
// wait for it. A Session still starting, or replaced by Restart, keeps the wait.
function isSettledNonRunnableSession(session, desiredOpenOutcome) {
  if (session._ready === true || session._hostReplacingRuntime || session.activeTurnId) return false;
  return Boolean(session.providerAuthRequired) ||
    desiredOpenOutcome?.state === "failed" ||
    session.hostRestartRestore?.restore_status === "provider_runtime_restore_failed";
}

function markHostTerminatingRuntime(session) {
  if (session) session._terminatingIntentionally = true;
}

// P647 Q3 B: names from an ACP available_commands_update, without the leading slash.
export function providerDeclaredCommandNames(update) {
  const commands = Array.isArray(update?.availableCommands) ? update.availableCommands : [];
  return [...new Set(commands.map((command) => String(command?.name || "").trim().replace(/^\//, "")).filter(Boolean))];
}

// P647 Q2 C: Codex 0.171.0 terminal-app slash commands (names found in the codex binary as "/<name>", plus
// /new, /mention, /logout, /quit, /exit, /clear, /mcp, /debug-config, /approvals, /plan from its command list).
// /compact is not here: Oysterun maps it to thread/compact/start. A name not on this list is sent to Codex as today.
const CODEX_TERMINAL_ONLY_SLASH_COMMANDS = Object.freeze(new Set([
  "init", "review", "status", "diff", "mention", "model", "permissions", "approvals", "new", "resume", "fork",
  "rename", "logout", "quit", "exit", "mcp", "feedback", "rollout", "ps", "stop", "clear", "statusline", "title",
  "theme", "debug-config", "skills", "apps", "plugins", "experimental", "hooks", "goal", "copy", "export", "usage",
  "subagents", "side", "voice", "archive", "delete", "worktree", "keymap", "plan",
]));

export const SESSION_RESTART_LIVE_SESSION_CONFLICT = "session_restart_live_session_conflict";

export class SessionManager extends EventEmitter {
  constructor(options = {}) {
    super();
    // P517: history retention never evicts a live Session's row, including
    // the restore write that re-saves an idle Session's old last_active_at.
    setRetainedSessionIdsProvider(() =>
      this.sessions ? [...this.sessions.keys()] : []
    );
    this.usageStore = options.usageStore || null;
    this.planLimitService = options.planLimitService || null;
    // P591: confirms a signal exit as out of memory on Linux (cgroup oom_kill); otherwise it stays suspected.
    this.oomAttributor = options.oomAttributor || createOomKillAttributor();
    const getCurrentConfig =
      typeof options.getCurrentConfig === "function"
        ? options.getCurrentConfig
        : readConfig;
    const getResolvedCommand = (providerId) => {
      const resolution = resolveProviderCommand(providerId, {
        config: getCurrentConfig(),
      });
      return resolution.status === "resolved" ? resolution.command : null;
    };
    const defaultAdapter =
      options.adapter ||
      new ClaudeCodeAdapter({
        getConfiguredCommand: () => getResolvedCommand("claude"),
      });
    const codexAdapter =
      options.codexAdapter ||
      new CodexAppServerAdapter({
        getConfiguredCommand: () => getResolvedCommand("codex"),
      });
    const xaiAdapter =
      options.xaiAdapter ||
      new GrokAcpAdapter({
        getConfiguredCommand: () => getResolvedCommand("xai"),
      });
    const agyAdapter =
      options.agyAdapter ||
      new AgyAcpAdapter({
        getConfiguredCommand: () => getResolvedCommand("agy"),
      });
    const opencodeAdapter =
      options.opencodeAdapter ||
      new OpencodeAcpAdapter({
        getConfiguredCommand: () => getResolvedCommand("opencode"),
      });
    const debugFixtureAdapter =
      options.debugFixtureAdapter || new DebugFixtureProviderAdapter();
    const debugLargeToolSpilloverAdapter =
      options.debugLargeToolSpilloverAdapter ||
      new DebugLargeToolSpilloverProviderAdapter();
    const debugP135CodexReplayAdapter =
      options.debugP135CodexReplayAdapter ||
      new DebugP135CodexReplayProviderAdapter();
    const debugRouteCStructuralReplayAdapter =
      options.debugRouteCStructuralReplayAdapter ||
      new DebugRouteCStructuralReplayProviderAdapter();
    this.adapters = new Map([
      [defaultAdapter.providerId, defaultAdapter],
      [codexAdapter.providerId, codexAdapter],
      [xaiAdapter.providerId, xaiAdapter],
      [agyAdapter.providerId, agyAdapter],
      [opencodeAdapter.providerId, opencodeAdapter],
      [debugFixtureAdapter.providerId, debugFixtureAdapter],
      [
        debugLargeToolSpilloverAdapter.providerId,
        debugLargeToolSpilloverAdapter,
      ],
      [debugP135CodexReplayAdapter.providerId, debugP135CodexReplayAdapter],
      [
        debugRouteCStructuralReplayAdapter.providerId,
        debugRouteCStructuralReplayAdapter,
      ],
    ]);
    this.getCurrentConfig = getCurrentConfig;
    this.userLoginShellPath =
      options.userLoginShellPath || createUserLoginShellPathSource();
    // P759: the Host follows each completed read (automatic provider detection).
    this.onUserTerminalPathRead =
      typeof options.onUserTerminalPathRead === "function" ? options.onUserTerminalPathRead : null;
    this.productSkillRoots = normalizeProductSkillRoots(options.productSkillRoots);
    this.providerTrust = {
      getStatus:
        options.providerTrust && typeof options.providerTrust.getStatus === "function"
          ? options.providerTrust.getStatus
          : getProviderTrustedFolderStatus,
    };
    this.claudeClaimedTurnNoOutputTimeoutMs = normalizeTimeoutMs(
      options.claudeClaimedTurnNoOutputTimeoutMs,
      DEFAULT_CLAUDE_CLAIMED_TURN_NO_OUTPUT_TIMEOUT_MS,
      "claudeClaimedTurnNoOutputTimeoutMs"
    );
    const desiredOpenStackName =
      options.desiredOpenStackName ||
      process.env.OYSTERUN_ROUTEC_STACK_NAME ||
      process.env.OYSTERUN_STACK_NAME ||
      process.env.OYSTERUN_STACK ||
      "default";
    this.desiredOpenClock =
      typeof options.desiredOpenClock === "function"
        ? options.desiredOpenClock
        : () => Date.now();
    this.desiredOpenRestoreFailedTtlMs =
      Number.isFinite(options.desiredOpenRestoreFailedTtlMs) &&
      options.desiredOpenRestoreFailedTtlMs > 0
        ? options.desiredOpenRestoreFailedTtlMs
        : DESIRED_OPEN_RESTORE_FAILED_TTL_MS;
    this.desiredOpenStateOwner =
      options.desiredOpenStateOwner ||
      new DesiredOpenSessionStateOwner({
        configDir: options.configDir || getConfigDir(),
        stackName: desiredOpenStackName,
        clock: this.desiredOpenClock,
      });
    this.desiredOpenRestoreOutcomes = new Map();
    // P828: sessions currently protected by an active P450 single auto-reconnect pass.
    this.desiredOpenReattachProtectedCounts = new Map();
    this._desiredOpenRestoreFailurePruneTimer = null;
    // P365: last [provider-startup] lifecycle line per Session, for the
    // restore log's per-Session line.
    this.providerStartupDiagnostics = new Map();
    /** @type {Map<string, import("./adapters/claude-code-adapter.mjs").ClaudeCodeSession>} sessionId → Session */
    this.sessions = new Map();
    this.activeSchedulerProviderRuns = 0;
    /** @type {Map<string, Set<string>>} agentId → sessionIds */
    this.agentSessions = new Map();
  }

  initializeDeliveryState(session) {
    session._deliveryState = session._ready === true ? "ready" : "starting";
    session._outbox = [];
    session._nextOutboxSequence = 1;
    session._activeOutboxMessageId = null;
    session._activeOutboxProgressSeen = false;
    session._activeOutboxProviderVisibleEventSeen = false;
    session._activeOutboxToolProgressSeen = false;
    session._claimedProviderTurnNoOutputTimer = null;
    session._claimedProviderTurnNoOutputMessageId = null;
    session._claimedProviderTurnNoOutputDeadlineAt = null;
    session._claimedProviderTurnNoOutputGeneration = 0;
    session._claimedProviderTurnNoOutputToolProgressSeen = false;
    session._claimedProviderTurnNoOutputFinalEventSeen = false;
    session._interruptResult = null;
  }

  getEffectiveProviderResumeId(session) {
    if (!session) return null;
    if (session.resumeIdentityKind === HOST_SESSION_RESUME_IDENTITY_KIND) {
      return null;
    }
    return session.providerResumeId || session.resumeSessionId || null;
  }

  buildDesiredOpenSessionRecord(sessionId, session) {
    return {
      session_id: sessionId,
      session_name: session.sessionName || sessionId,
      tags: canonicalSessionTags(session),
      agent_id: session.agentId,
      agent_folder: session.cwd,
      provider: session.provider || session.adapterId || "claude",
      model: session.model ?? null,
      fixture_resume_generation:
        session.resumeIdentityKind === HOST_SESSION_RESUME_IDENTITY_KIND
          ? normalizeFixtureResumeGeneration(session.fixtureResumeGeneration)
          : null,
      reasoning_effort: session.reasoningEffort ?? null,
      reasoning_effort_source: session.reasoningEffortSource ?? null,
      permission_mode: session.permissionMode ?? null,
      approval_policy: session.approvalPolicy ?? null,
      sandbox_mode: session.sandboxMode ?? null,
      dangerous_mode: session.dangerousMode === true,
      allow_dangerously_skip_permissions:
        session.allowDangerouslySkipPermissions === true,
      search_enabled: session.searchEnabled === true,
      image_input_enabled: session.imageInputEnabled === true,
      provider_resume_id: this.getEffectiveProviderResumeId(session),
      provider_thread_id: session.threadId || null,
      provider_transport: session.transport || null,
      resume_identity_kind: session.resumeIdentityKind || null,
      // Only switched-off capabilities are saved. Grants always use the full default
      // set, and an older Host rejects capability names it does not know, so saving
      // the whole map would break its Session list after a rollback (P611).
      runtime_capabilities: Object.fromEntries(
        Object.entries(cloneJsonObject(session.runtimeCapabilities) || {}).filter(([, enabled]) => enabled !== true)
      ),
      workspace_policy: cloneJsonObject(session.workspacePolicy),
      asset_readable_paths: Array.isArray(session.assetReadablePaths)
        ? [...session.assetReadablePaths]
        : [],
      started_at: session.historyCreatedAt || session.startedAt || null,
      last_active_at:
        session.lastActiveAt ||
        session.historyCreatedAt ||
        session.startedAt ||
        null,
    };
  }

  syncDesiredOpenSession(session) {
    const state = this.desiredOpenStateOwner.upsert(
      this.buildDesiredOpenSessionRecord(session.id, session)
    );
    const existing = this.desiredOpenRestoreOutcomes.get(session.id);
    if (!existing || existing.state !== "failed") {
      this.desiredOpenRestoreOutcomes.set(session.id, {
        session_id: session.id,
        state:
          session._ready === true ||
          (session.providerAuthRequired && session.chatShellReady === true)
            ? "ready"
            : "restoring",
        reason: null,
      });
    }
    return state;
  }

  beginDesiredOpenReattachProtection(sessionIds = []) {
    for (const sessionId of sessionIds) {
      if (typeof sessionId !== "string" || !sessionId.trim()) continue;
      const id = sessionId.trim();
      this.desiredOpenReattachProtectedCounts.set(
        id,
        (this.desiredOpenReattachProtectedCounts.get(id) || 0) + 1
      );
    }
  }

  endDesiredOpenReattachProtection(sessionIds = []) {
    for (const sessionId of sessionIds) {
      if (typeof sessionId !== "string" || !sessionId.trim()) continue;
      const id = sessionId.trim();
      const next = (this.desiredOpenReattachProtectedCounts.get(id) || 0) - 1;
      if (next > 0) {
        this.desiredOpenReattachProtectedCounts.set(id, next);
      } else {
        this.desiredOpenReattachProtectedCounts.delete(id);
      }
    }
  }

  // P828 (Owner 2026-12-16): single condition A — prune non-live restore
  // failures >= 60 minutes old (and legacy failures with missing/invalid
  // restore_failed_at) without touching pending, live, P450-in-flight, or History.
  pruneExpiredDesiredOpenRestoreFailures({
    now,
    ttlMs = this.desiredOpenRestoreFailedTtlMs,
  } = {}) {
    const resolvedNowMs =
      now === undefined
        ? Number(new Date(this.desiredOpenClock()))
        : typeof now === "number"
          ? now
          : Date.parse(new Date(now).toISOString());
    const nowMs = Number.isFinite(resolvedNowMs) ? resolvedNowMs : Date.now();
    const skipSessionIds = new Set();
    for (const [sessionId, session] of this.sessions.entries()) {
      if (session && session.alive === true) {
        skipSessionIds.add(sessionId);
      }
    }
    for (const sessionId of this.desiredOpenReattachProtectedCounts.keys()) {
      skipSessionIds.add(sessionId);
    }
    const fileResult = this.desiredOpenStateOwner.pruneExpiredRestoreFailures({
      now: nowMs,
      ttlMs,
      skipSessionIds,
    });
    const prunedIds = new Set(fileResult.pruned_session_ids);
    for (const sessionId of fileResult.pruned_session_ids) {
      if (!skipSessionIds.has(sessionId)) {
        this.desiredOpenRestoreOutcomes.delete(sessionId);
      }
    }
    for (const [sessionId, outcome] of [...this.desiredOpenRestoreOutcomes.entries()]) {
      if (skipSessionIds.has(sessionId)) continue;
      if (
        outcome?.state === "failed" &&
        isDesiredOpenRestoreFailureExpired(outcome, { nowMs, ttlMs })
      ) {
        this.desiredOpenRestoreOutcomes.delete(sessionId);
        prunedIds.add(sessionId);
      }
    }
    return {
      valid: fileResult.valid,
      status: fileResult.status,
      pruned_session_ids: [...prunedIds],
      remaining_count: fileResult.remaining_count,
    };
  }

  startDesiredOpenRestoreFailurePruneTimer({
    intervalMs = DESIRED_OPEN_RESTORE_FAILED_PRUNE_INTERVAL_MS,
  } = {}) {
    this.stopDesiredOpenRestoreFailurePruneTimer();
    const resolvedInterval =
      Number.isFinite(intervalMs) && intervalMs > 0
        ? intervalMs
        : DESIRED_OPEN_RESTORE_FAILED_PRUNE_INTERVAL_MS;
    const timer = setInterval(() => {
      try {
        this.pruneExpiredDesiredOpenRestoreFailures();
      } catch (err) {
        console.warn(
          `[p828-desired-open-prune] Periodic prune failed: ${err?.message || err}`
        );
      }
    }, resolvedInterval);
    if (typeof timer.unref === "function") timer.unref();
    this._desiredOpenRestoreFailurePruneTimer = timer;
    return timer;
  }

  stopDesiredOpenRestoreFailurePruneTimer() {
    if (this._desiredOpenRestoreFailurePruneTimer) {
      clearInterval(this._desiredOpenRestoreFailurePruneTimer);
      this._desiredOpenRestoreFailurePruneTimer = null;
    }
  }

  getDesiredOpenRestoreStatus({ now, ttlMs } = {}) {
    this.pruneExpiredDesiredOpenRestoreFailures({ now, ttlMs });
    const desired = this.desiredOpenStateOwner.read();
    if (!desired.valid) {
      return {
        status: desired.status,
        valid: false,
        sessions: [],
      };
    }
    const sessions = desired.state.sessions.map((record) => ({
      session_id: record.session_id,
      session_name: record.session_name,
      agent_id: record.agent_id,
      agent_folder: record.agent_folder,
      provider: record.provider,
      ...(this.desiredOpenRestoreOutcomes.get(record.session_id) || {
        state: record.restore_failed_reason ? "failed" : "pending",
        reason: record.restore_failed_reason || null,
        oom_confirmed: record.restore_failed_oom_confirmed === true,
        ...(record.restore_failed_at
          ? { restore_failed_at: record.restore_failed_at }
          : {}),
      }),
    }));
    const desiredIds = new Set(sessions.map((entry) => entry.session_id));
    for (const outcome of this.desiredOpenRestoreOutcomes.values()) {
      if (
        outcome.state === "failed" &&
        outcome.session_id &&
        !desiredIds.has(outcome.session_id)
      ) {
        sessions.push({ ...outcome });
      }
    }
    return {
      status: "available",
      valid: true,
      sessions,
    };
  }

  // P361 S2: retained restore failures whose AgentFolder no longer exists.
  listMissingFolderDesiredOpenFailures(sessionIds = null) {
    const desired = this.desiredOpenStateOwner.read();
    if (!desired.valid) return [];
    const selectedIds = Array.isArray(sessionIds) ? new Set(sessionIds) : null;
    return desired.state.sessions
      .filter(
        (record) =>
          record.restore_failed_reason &&
          (!selectedIds || selectedIds.has(record.session_id)) &&
          record.agent_folder &&
          !existsSync(record.agent_folder)
      )
      .map((record) => ({
        session_id: record.session_id,
        agent_id: record.agent_id,
        provider: record.provider,
        reason: "agent_folder_missing",
      }));
  }

  logProviderStartupLifecycle(sessionId, lifecycleEvent) {
    if (sessionId) this.providerStartupDiagnostics.set(sessionId, lifecycleEvent);
    logProviderStartupEvent(lifecycleEvent);
  }

  getProviderStartupDiagnostic(sessionId) {
    return this.providerStartupDiagnostics.get(sessionId) || null;
  }

  getDesiredOpenRestoreOutcome(sessionId) {
    return this.desiredOpenRestoreOutcomes.get(sessionId) || null;
  }

  markDesiredOpenRestoreReady(sessionId) {
    if (!this.desiredOpenRestoreOutcomes.has(sessionId)) return null;
    const outcome = {
      session_id: sessionId,
      state: "ready",
      reason: null,
    };
    this.desiredOpenRestoreOutcomes.set(sessionId, outcome);
    return outcome;
  }

  finalizeDesiredOpenRestoreFailure(sessionId, details = {}) {
    const desired = this.desiredOpenStateOwner.read();
    const record = desired.valid
      ? desired.state.sessions.find((entry) => entry.session_id === sessionId)
      : null;
    const existing = this.desiredOpenRestoreOutcomes.get(sessionId) || {};
    // P507: the restore waiter can report its generic process-exit fallback
    // after the exit handler has already captured SIGKILL/SIGTERM. Never
    // replace that stronger diagnosis with the generic reason.
    const reason =
      existing.reason === "provider_runtime_exited_suspected_out_of_memory" &&
      details.reason === "provider_runtime_exited"
        ? existing.reason
        : details.reason || existing.reason || "provider_runtime_restore_failed";
    // The restore coordinator retains this object in its user-facing result.
    // Align it in place with the durable outcome before that result is saved.
    details.reason = reason;
    const explicitFailedAt =
      typeof details.restore_failed_at === "string" &&
      Number.isFinite(Date.parse(details.restore_failed_at))
        ? details.restore_failed_at.trim()
        : null;
    const preservedFailedAt =
      !explicitFailedAt &&
      existing.state !== "restoring" &&
      typeof record?.restore_failed_at === "string" &&
      Number.isFinite(Date.parse(record.restore_failed_at))
        ? record.restore_failed_at.trim()
        : null;
    const failedAt =
      explicitFailedAt ||
      preservedFailedAt ||
      new Date(this.desiredOpenClock()).toISOString();
    const outcome = {
      ...(record || {}),
      ...existing,
      ...details,
      session_id: sessionId,
      state: "failed",
      reason,
      restore_failed_at: failedAt,
    };
    if (record && outcome.reason === "agent_folder_missing") {
      // P361 S2: a Session whose AgentFolder is gone leaves the restore list
      // once; this boot still reports the failure and History keeps its row.
      this.desiredOpenStateOwner.remove(sessionId);
    } else if (record) {
      this.desiredOpenStateOwner.upsert({
        ...record,
        restore_failed_reason: outcome.reason,
        restore_failed_oom_confirmed: outcome.oom_confirmed === true,
        restore_failed_at: failedAt,
      });
    }
    this.desiredOpenRestoreOutcomes.set(sessionId, outcome);
    return outcome;
  }

  // P450: the one automatic re-attach after a restart clears this boot's failed
  // restore outcome first; a new failure records its own outcome again.
  clearDesiredOpenRestoreFailure(sessionId) {
    this.desiredOpenRestoreOutcomes.delete(sessionId);
    const desired = this.desiredOpenStateOwner.read();
    const record = desired.valid
      ? desired.state.sessions.find((entry) => entry.session_id === sessionId)
      : null;
    if (record?.restore_failed_reason || record?.restore_failed_at) {
      const { restore_failed_reason, restore_failed_at, restore_failed_oom_confirmed, ...rest } = record;
      this.desiredOpenStateOwner.upsert(rest);
    }
  }

  markDesiredOpenRestoreFailure(
    sessionId,
    { reason, reconciliationId = null, ...details } = {}
  ) {
    const existing = this.desiredOpenRestoreOutcomes.get(sessionId);
    const historyReason =
      reason === "provider_runtime_exited"
        ? getSessionHistory().find((entry) => entry.session_id === sessionId)
            ?.restore_failed_reason
        : null;
    if (
      existing?.state === "failed" &&
      existing.reason === "restore_timeout" &&
      reason !== "restore_timeout" &&
      !reconciliationId
    ) {
      return existing;
    }
    const resolvedReason =
      reason === "provider_runtime_exited" &&
      (existing?.reason === "provider_runtime_exited_suspected_out_of_memory" ||
        historyReason === "provider_runtime_exited_suspected_out_of_memory")
        ? "provider_runtime_exited_suspected_out_of_memory"
        : reason || "provider_runtime_restore_failed";
    const existingFailedAt =
      typeof details.restore_failed_at === "string" &&
      Number.isFinite(Date.parse(details.restore_failed_at))
        ? details.restore_failed_at.trim()
        : typeof existing?.restore_failed_at === "string" &&
            Number.isFinite(Date.parse(existing.restore_failed_at))
          ? existing.restore_failed_at.trim()
          : new Date(this.desiredOpenClock()).toISOString();
    const outcome = {
      session_id: sessionId,
      ...existing,
      ...details,
      state: "failed",
      reason: resolvedReason,
      restore_failed_at: existingFailedAt,
      reconciliation_id:
        reconciliationId || existing?.reconciliation_id || null,
    };
    this.desiredOpenRestoreOutcomes.set(sessionId, outcome);
    return outcome;
  }

  getProviderTrustedFolderStatus({ cwd, provider, env = process.env }) {
    return this.providerTrust.getStatus({ cwd, provider, env });
  }

  // P760: after the provider is ready, read once whether it recorded the folder trust
  // Oysterun asked for; a missing record is a visible warning, never a write.
  checkProviderTrustAfterStart(session) {
    if (!session.providerTrustRequest || session.providerTrustedFolder) return;
    session.providerTrustedFolder = checkProviderTrustAfterStart({
      provider: session.provider,
      cwd: session.cwd,
      env: { ...process.env, ...(session.runtimeCapabilityEnv || {}) },
      request: session.providerTrustRequest,
      getStatus: (options) => this.getProviderTrustedFolderStatus(options),
    });
    if (!session.providerTrustedFolder.warning) return;
    const warning = `provider_trust.not_recorded: ${session.providerTrustedFolder.warning}`;
    session.bookkeepingWarnings?.push(warning);
    this.emitProviderVisibleNotice(session, {
      subtype: "provider_trust.not_recorded",
      text: session.providerTrustedFolder.warning,
      payload: session.providerTrustedFolder,
      error: warning,
    });
  }

  // P760: a provider warning becomes a chat row of the message being delivered; with no
  // message in delivery (for example a resume at restore) it waits for the next turn start.
  emitProviderVisibleNotice(session, notice) {
    const activeMessage = this.getActiveOutboxMessage(session);
    const delivery = activeMessage?.routeCMatrixDelivery;
    if (!delivery) {
      (session._pendingProviderNotices ||= []).push(notice);
      return;
    }
    const { text, ...fields } = notice;
    this.emit(
      "runtimeEvent",
      session.agentId,
      this.decorateEvent(session, {
        type: "session.notice",
        provider: session.provider,
        ...fields,
        semantic_type: "session_lifecycle",
        semantic_body: text,
        display_text: text,
        body: text,
        routec_matrix_delivery: {
          ...delivery,
          outbox_message_id: activeMessage.id,
          provider_id: delivery.provider_id || session.provider || null,
          provider_runtime_event_index: null,
          semantic_type: "session_lifecycle",
        },
      })
    );
  }

  flushPendingProviderNotices(session) {
    const pending = session._pendingProviderNotices;
    if (!pending?.length || !this.getActiveOutboxMessage(session)?.routeCMatrixDelivery) return;
    session._pendingProviderNotices = [];
    for (const notice of pending) this.emitProviderVisibleNotice(session, notice);
  }

  getOutboxMessage(session, messageId) {
    return (
      (session._outbox || []).find((entry) => entry.id === messageId) || null
    );
  }

  getActiveOutboxMessage(session) {
    if (!session._activeOutboxMessageId) return null;
    return this.getOutboxMessage(session, session._activeOutboxMessageId);
  }

  getNextQueuedOutboxMessage(session) {
    return (
      (session._outbox || [])
        .filter((entry) => entry.state === "queued")
        .sort((left, right) => {
          const leftSequence = Number.isSafeInteger(left.sequence)
            ? left.sequence
            : Number.MAX_SAFE_INTEGER;
          const rightSequence = Number.isSafeInteger(right.sequence)
            ? right.sequence
            : Number.MAX_SAFE_INTEGER;
          if (leftSequence !== rightSequence) {
            return leftSequence - rightSequence;
          }
          return String(left.id || "").localeCompare(String(right.id || ""));
        })[0] || null
    );
  }

  isRetryableOutboxState(state) {
    return state === "ambiguous" || state === "stalled" || state === "failed";
  }

  isSkippableOutboxState(state) {
    return state === "ambiguous" || state === "stalled";
  }

  // P575: Retry and Skip belong to the row that still holds the Session's queue
  // (P098: "the Host outbox retains the actionable failed/ambiguous row and owns Retry
  // or Skip"). A failed message the queue already moved past is not retryable, so it
  // is not advertised as such.
  canRetryOutboxMessage(session, message) {
    return Boolean(
      session && message && message.id === session._activeOutboxMessageId &&
        this.isRetryableOutboxState(message.state)
    );
  }

  canSkipOutboxMessage(session, message) {
    return Boolean(
      session && message && message.id === session._activeOutboxMessageId &&
        this.isSkippableOutboxState(message.state)
    );
  }

  canonicalDeliveryStateForMessageState(state) {
    switch (state) {
      case "queued":
        return "queued";
      case "running":
        return "running";
      case "completed":
        return "committed";
      case "failed":
      case "stalled":
      case "ambiguous":
        return "failed";
      default:
        return "queued";
    }
  }

  routeCProviderDisplayName(providerId) {
    const normalized =
      typeof providerId === "string" && providerId.trim()
        ? providerId.trim()
        : "agent";
    if (normalized === "claude") return "Claude";
    if (normalized === "codex") return "Codex";
    if (normalized === "xai") return "Grok";
    if (normalized === "agy") return "Antigravity";
    if (normalized === "opencode") return "OpenCode";
    if (normalized === "debug-fixture") return "Fake";
    if (normalized === "debug-p135-codex-replay") return "P135 Codex Replay";
    if (normalized === "debug-routec-structural-replay")
      return "Route C Structural Replay";
    return normalized
      .split(/[-_\s]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");
  }

  routeCProviderLifecycleMessage(session) {
    const outbox = session?._outbox || [];
    const activeMessage = this.getActiveOutboxMessage(session);
    if (
      activeMessage &&
      ["queued", "dispatching", "running"].includes(activeMessage.state)
    ) {
      return activeMessage;
    }
    const queuedMessage = outbox.find((message) =>
      ["queued", "dispatching", "running"].includes(message.state)
    );
    if (queuedMessage) return queuedMessage;
    return [...outbox]
      .reverse()
      .find((message) =>
        [
          "completed",
          "failed",
          "interrupted",
          "canceled",
          "ambiguous",
          "stalled",
        ].includes(message.state)
      );
  }

  buildRouteCProviderLifecycle(session, { pendingControlRequests = [] } = {}) {
    const message = this.routeCProviderLifecycleMessage(session);
    const delivery = message?.routeCMatrixDelivery || null;
    const pendingControlRequestCount = Array.isArray(pendingControlRequests)
      ? pendingControlRequests.length
      : 0;
    const activeOutboxState = message
      ? ["queued", "dispatching", "running"].includes(message.state)
      : false;
    const active = activeOutboxState || pendingControlRequestCount > 0;
    const terminal = Boolean(
      !active &&
        message &&
        [
          "completed",
          "failed",
          "interrupted",
          "canceled",
          "ambiguous",
          "stalled",
        ].includes(message.state)
    );
    const state = active
      ? activeOutboxState
        ? message.state
        : "pending_control"
      : terminal
      ? message.state
      : "idle";
    const providerId =
      delivery?.provider_id || session.provider || session.adapterId || "agent";
    const activeRootTurnPresent = Boolean(session.activeTurnId);
    const activeChildCount =
      typeof session.activeChildTurnCount === "function"
        ? session.activeChildTurnCount()
        : 0;
    const outboxWaitReason =
      message?.state === "queued" && activeRootTurnPresent
        ? "active_root_turn"
        : message?.state === "queued"
          ? "provider_dispatch_pending"
          : message?.state === "ambiguous"
            ? "provider_acceptance_ambiguous"
            : null;
    const sourceUserEventId =
      delivery?.source_user_event_id || delivery?.target_user_event_id || null;
    return {
      schema_version: "routec.provider_lifecycle.v1",
      source: "host_session_outbox_pending_control",
      host_owned_provider_lifecycle: true,
      frontend_timeline_source_event_required: false,
      raw_payload_exposed: false,
      session_id: session.id,
      room_id: delivery?.matrix_room_id || null,
      provider_id: providerId,
      display_name: this.routeCProviderDisplayName(providerId),
      retry_suffix: active && message?.id === session._providerRetry?.message_id ? session._providerRetry.suffix : null,
      state,
      active,
      terminal,
      heartbeat_recommended: active,
      related_polling_allowed: active,
      cancelable: message?.state === "queued",
      cancelability_source: "host_outbox_state",
      message_id: message?.id || null,
      active_message_id: session._activeOutboxMessageId || null,
      active_message_state: message?.state || null,
      delivery_state: message
        ? this.canonicalDeliveryStateForMessageState(message.state)
        : null,
      provider_delivery_claimed:
        delivery?.provider_delivery_claimed === true,
      provider_delivery_attempted:
        delivery?.provider_delivery_attempted === true,
      provider_delivery_state: delivery?.provider_delivery_state || null,
      host2_intake_state:
        delivery?.host2_intake_proof?.host2_intake_state || null,
      agent_turn_started:
        delivery?.host2_intake_proof?.agent_turn_started === true,
      source_user_event_id: sourceUserEventId,
      source_user_event_id_hash: delivery?.source_user_event_id_hash || null,
      provider_turn_id:
        delivery?.provider_turn_id || message?.providerTurnId || null,
      root_turn_state: activeRootTurnPresent ? "active" : "idle",
      active_root_turn_present: activeRootTurnPresent,
      active_child_count: activeChildCount,
      outbox_wait_reason: outboxWaitReason,
      interrupt_state:
        session._deliveryState === "interrupting" ? "interrupting" : "idle",
      pending_control_request_count: pendingControlRequestCount,
      updated_at:
        message?.completedAt || message?.canceledAt || message?.createdAt || null,
    };
  }

  routeCStableHash(value) {
    return createHash("sha256")
      .update(String(value || ""))
      .digest("hex");
  }

  routeCHostGeneratedProviderTurnId(session, message, delivery) {
    const hash = this.routeCStableHash(
      JSON.stringify({
        host_session_id: delivery?.host_session_id || session?.id || null,
        matrix_room_id: delivery?.matrix_room_id || null,
        source_user_event_id: delivery?.source_user_event_id || null,
        outbox_message_id: message?.id || null,
        provider_id: delivery?.provider_id || session?.provider || null,
      })
    ).slice(0, 32);
    return `routec_host_provider_turn_${hash}`;
  }

  resolveOutboxProviderTurnId(
    session,
    message,
    delivery,
    { eventProviderTurnId = null, eventProviderTurnIdKind = null } = {}
  ) {
    if (!delivery || !message) {
      return { providerTurnId: null, providerTurnIdKind: null };
    }
    const normalizedEventProviderTurnId =
      typeof eventProviderTurnId === "string" && eventProviderTurnId.trim()
        ? eventProviderTurnId.trim()
        : null;
    const normalizedEventProviderTurnIdKind =
      typeof eventProviderTurnIdKind === "string" &&
      eventProviderTurnIdKind.trim()
        ? eventProviderTurnIdKind.trim()
        : null;
    if (normalizedEventProviderTurnId) {
      delivery.provider_turn_id = normalizedEventProviderTurnId;
      delivery.provider_turn_id_kind =
        normalizedEventProviderTurnIdKind || "provider_reported_turn_id";
      message.providerTurnId = normalizedEventProviderTurnId;
      message.providerTurnIdKind = delivery.provider_turn_id_kind;
      return {
        providerTurnId: delivery.provider_turn_id,
        providerTurnIdKind: delivery.provider_turn_id_kind,
      };
    }
    if (delivery.provider_turn_id) {
      message.providerTurnId = delivery.provider_turn_id;
      message.providerTurnIdKind =
        delivery.provider_turn_id_kind ||
        message.providerTurnIdKind ||
        "provider_reported_turn_id";
      delivery.provider_turn_id_kind = message.providerTurnIdKind;
      return {
        providerTurnId: delivery.provider_turn_id,
        providerTurnIdKind: delivery.provider_turn_id_kind,
      };
    }
    if (message.providerTurnId) {
      delivery.provider_turn_id = message.providerTurnId;
      delivery.provider_turn_id_kind =
        message.providerTurnIdKind || "provider_reported_turn_id";
      return {
        providerTurnId: delivery.provider_turn_id,
        providerTurnIdKind: delivery.provider_turn_id_kind,
      };
    }
    const generatedProviderTurnId = this.routeCHostGeneratedProviderTurnId(
      session,
      message,
      delivery
    );
    delivery.provider_turn_id = generatedProviderTurnId;
    delivery.provider_turn_id_kind = "host_generated_provider_turn_id";
    message.providerTurnId = generatedProviderTurnId;
    message.providerTurnIdKind = delivery.provider_turn_id_kind;
    return {
      providerTurnId: delivery.provider_turn_id,
      providerTurnIdKind: delivery.provider_turn_id_kind,
    };
  }

  routeCProviderRuntimeSemanticTypeForOutboxIndex(event) {
    if (!event || event.delta === true) return null;
    const explicit =
      typeof event.semantic_type === "string" && event.semantic_type.trim()
        ? event.semantic_type.trim()
        : typeof event.semanticType === "string" && event.semanticType.trim()
        ? event.semanticType.trim()
        : null;
    const semanticType =
      explicit ||
      (event.type === "message.assistant"
        ? "message.assistant"
        : event.type === "message.thinking"
        ? "thinking.reasoning"
        : event.type === "tool.call"
        ? "tool.call"
        : event.type === "tool.update"
        ? "tool.update"
        : event.type === "tool.output" || event.type === "stderr"
        ? "tool.output"
        : event.type === "tool.result"
        ? event.is_error === true
          ? "tool.failure"
          : "tool.result"
        : null);
    if (
      semanticType === "message.assistant" ||
      semanticType === "thinking.reasoning" ||
      String(semanticType || "").startsWith("tool.")
    ) {
      return semanticType;
    }
    return null;
  }

  normalizeRouteCMatrixDelivery(delivery) {
    if (!delivery || typeof delivery !== "object") return null;
    const hostSessionId =
      typeof delivery.host_session_id === "string"
        ? delivery.host_session_id.trim()
        : "";
    const matrixRoomId =
      typeof delivery.matrix_room_id === "string"
        ? delivery.matrix_room_id.trim()
        : "";
    const sourceUserEventId =
      typeof delivery.source_user_event_id === "string"
        ? delivery.source_user_event_id.trim()
        : "";
    if (!hostSessionId || !matrixRoomId || !sourceUserEventId) {
      throw new Error(
        "Route C Matrix delivery requires host_session_id, matrix_room_id, and source_user_event_id"
      );
    }
    const providerId =
      typeof delivery.provider_id === "string"
        ? delivery.provider_id.trim()
        : null;
    return {
      marker:
        typeof delivery.marker === "string" && delivery.marker.trim()
          ? delivery.marker.trim()
          : null,
      host_session_id: hostSessionId,
      matrix_room_id: matrixRoomId,
      matrix_user_id:
        typeof delivery.matrix_user_id === "string"
          ? delivery.matrix_user_id.trim()
          : null,
      matrix_txn_id:
        typeof delivery.matrix_txn_id === "string"
          ? delivery.matrix_txn_id.trim()
          : null,
      client_request_id:
        typeof delivery.client_request_id === "string" &&
        delivery.client_request_id.trim()
          ? delivery.client_request_id.trim()
          : null,
      source_user_event_id: sourceUserEventId,
      source_user_event_id_hash:
        typeof delivery.source_user_event_id_hash === "string" &&
        delivery.source_user_event_id_hash.trim()
          ? delivery.source_user_event_id_hash.trim()
          : this.routeCStableHash(sourceUserEventId),
      source_user_event_id_hash_kind: "raw_event_id_sha256",
      target_user_event_id:
        typeof delivery.target_user_event_id === "string" &&
        delivery.target_user_event_id.trim()
          ? delivery.target_user_event_id.trim()
          : null,
      provider_id: providerId,
      provider_delivery_idempotency_key:
        typeof delivery.provider_delivery_idempotency_key === "string" &&
        delivery.provider_delivery_idempotency_key.trim()
          ? delivery.provider_delivery_idempotency_key.trim()
          : null,
      provider_delivery_idempotency_key_kind:
        typeof delivery.provider_delivery_idempotency_key_kind === "string" &&
        delivery.provider_delivery_idempotency_key_kind.trim()
          ? delivery.provider_delivery_idempotency_key_kind.trim()
          : null,
      provider_delivery_claim_id:
        typeof delivery.provider_delivery_claim_id === "string"
          ? delivery.provider_delivery_claim_id.trim()
          : null,
      provider_delivery_claimed: delivery.provider_delivery_claimed === true,
      provider_delivery_permitted:
        delivery.provider_delivery_permitted === true,
      provider_delivery_attempted:
        delivery.provider_delivery_attempted === true,
      provider_delivery_blocked_reason:
        typeof delivery.provider_delivery_blocked_reason === "string" &&
        delivery.provider_delivery_blocked_reason.trim()
          ? delivery.provider_delivery_blocked_reason.trim()
          : null,
      provider_delivery_state:
        typeof delivery.provider_delivery_state === "string" &&
        delivery.provider_delivery_state.trim()
          ? delivery.provider_delivery_state.trim()
          : null,
      host_provider_delivery_path:
        typeof delivery.host_provider_delivery_path === "string" &&
        delivery.host_provider_delivery_path.trim()
          ? delivery.host_provider_delivery_path.trim()
          : null,
      provider_turn_id:
        typeof delivery.provider_turn_id === "string"
          ? delivery.provider_turn_id.trim()
          : null,
      provider_turn_id_kind:
        typeof delivery.provider_turn_id_kind === "string"
          ? delivery.provider_turn_id_kind.trim()
          : null,
      provider_runtime_event_index:
        Number.isSafeInteger(Number(delivery.provider_runtime_event_index)) &&
        Number(delivery.provider_runtime_event_index) > 0
          ? Number(delivery.provider_runtime_event_index)
          : null,
      diagnostic_host_delivery_claim_id:
        typeof delivery.diagnostic_host_delivery_claim_id === "string" &&
        delivery.diagnostic_host_delivery_claim_id.trim()
          ? delivery.diagnostic_host_delivery_claim_id.trim()
          : null,
      diagnostic_host_delivery_claim_id_kind:
        typeof delivery.diagnostic_host_delivery_claim_id_kind === "string" &&
        delivery.diagnostic_host_delivery_claim_id_kind.trim()
          ? delivery.diagnostic_host_delivery_claim_id_kind.trim()
          : null,
      semantic_type:
        typeof delivery.semantic_type === "string" &&
        delivery.semantic_type.trim()
          ? delivery.semantic_type.trim()
          : "message.assistant",
      same_event_both_canceled_and_started:
        delivery.same_event_both_canceled_and_started === true,
      semantic_contract:
        typeof delivery.semantic_contract === "string" &&
        delivery.semantic_contract.trim()
          ? delivery.semantic_contract.trim()
          : null,
      delivery_kind:
        typeof delivery.delivery_kind === "string" &&
        delivery.delivery_kind.trim()
          ? delivery.delivery_kind.trim()
          : null,
      session_correlation:
        delivery.session_correlation &&
        typeof delivery.session_correlation === "object" &&
        !Array.isArray(delivery.session_correlation)
          ? JSON.parse(JSON.stringify(delivery.session_correlation))
          : null,
      real_codex_host_delivery: delivery.real_codex_host_delivery === true,
      real_claude_host_delivery: delivery.real_claude_host_delivery === true,
      real_xai_host_delivery: delivery.real_xai_host_delivery === true,
      real_agy_host_delivery: delivery.real_agy_host_delivery === true,
      real_provider_host_delivery:
        delivery.real_provider_host_delivery === true,
      direct_host_send_used: false,
      direct_matrix_harness_write_used: false,
      storage_seeded: false,
      real_codex_e2e_claimed: false,
      full_provider_parity_claimed: false,
      readiness_claimed: false,
      foundation_pass_claimed: false,
    };
  }

  buildDeliverySummary(session) {
    const queuedCount = (session._outbox || []).filter(
      (entry) => entry.state === "queued"
    ).length;
    const active = this.getActiveOutboxMessage(session);
    return {
      state: session._deliveryState || "starting",
      queued_count: queuedCount,
      active_message_id: active?.id || null,
      active_message_state: active?.state || null,
    };
  }

  getOysterunProviderSkillInstallationStatus({ cwd, provider }) {
    return getOysterunProviderSkillInstallationStatus({
      cwd,
      provider,
      productSkillRoots: this.productSkillRoots,
    });
  }

  installOysterunProviderSkillSet({ cwd, provider, overwrite = true }) {
    return installOysterunProviderSkillSet({
      cwd,
      provider,
      overwrite,
      productSkillRoots: this.productSkillRoots,
    });
  }

  // P758: read the user's terminal PATH again before a provider starts, so a Session
  // follows the node the user selected since the last start (nvm, Volta). The wait
  // for a running provider update stays last, next to the synchronous start.
  async prepareProviderStart() {
    await this.refreshUserLoginShellPath();
    while (this.providerUpdateFinished) await this.providerUpdateFinished;
  }

  async refreshUserLoginShellPath() {
    await this.userLoginShellPath.refresh();
    if (!this.onUserTerminalPathRead) return;
    let read;
    try {
      read = this.userLoginShellPath.current();
    } catch {
      // A failed read has nothing to follow; the provider start that needs the PATH
      // reports the failure (503 with the shell and the reason).
      return;
    }
    this.onUserTerminalPathRead(read.path);
  }

  buildSessionPath() {
    return buildSessionCommandPath({
      userPath: this.userLoginShellPath.current().path,
      config: this.getCurrentConfig(),
    });
  }

  prepareProviderRuntimeWorkspace(options) {
    return prepareProviderRuntimeWorkspace({
      ...options,
      sessionPath: this.buildSessionPath(),
      productSkillRoots: this.productSkillRoots,
    });
  }

  getDeliverySummary(sessionId) {
    const session = this.requireSession(sessionId);
    this.enforceExpiredClaimedClaudeNoOutput(session);
    return this.buildDeliverySummary(session);
  }

  getRouteCProviderLifecycle(sessionId, options = {}) {
    const session = this.requireSession(sessionId);
    this.enforceExpiredClaimedClaudeNoOutput(session);
    return this.buildRouteCProviderLifecycle(session, options);
  }

  getOutboxSnapshot(sessionId) {
    const session = this.requireSession(sessionId);
    this.enforceExpiredClaimedClaudeNoOutput(session);
    return (session._outbox || []).map((message) => ({
      id: message.id,
      message_id: message.id,
      sequence: message.sequence,
      user_id: message.userId,
      nickname: message.nickname,
      text: message.rawText,
      state: message.state,
      delivery_state: this.canonicalDeliveryStateForMessageState(message.state),
      message_type: "message",
      text_entities: [],
      media: [],
      created_at: message.createdAt,
      completed_at: message.completedAt || null,
      canceled_at: message.canceledAt || null,
      can_cancel: message.state === "queued",
      can_retry: this.canRetryOutboxMessage(session, message),
      can_skip: this.canSkipOutboxMessage(session, message),
      ambiguity_reason: message.ambiguityReason || null,
      error: message.error || null,
      routec_matrix_delivery: message.routeCMatrixDelivery || null,
    }));
  }

  getActionableOutboxSnapshot(sessionId) {
    const session = this.requireSession(sessionId);
    this.enforceExpiredClaimedClaudeNoOutput(session);
    pruneTerminalOutboxHistory(session._outbox);
    return buildActionableOutboxSnapshot(session._outbox, {
      canonicalDeliveryState: (state) =>
        this.canonicalDeliveryStateForMessageState(state),
      canRetry: (_state, message) => this.canRetryOutboxMessage(session, message),
      canSkip: (_state, message) => this.canSkipOutboxMessage(session, message),
    });
  }

  getOutboxDiagnostics(
    sessionId,
    { limit = 20, before = null, messageId = null } = {}
  ) {
    const session = this.requireSession(sessionId);
    this.enforceExpiredClaimedClaudeNoOutput(session);
    pruneTerminalOutboxHistory(session._outbox);
    return paginateOutboxDiagnostics(session._outbox, {
      limit,
      before,
      messageId,
      serialize: (message) => ({
        id: message.id,
        message_id: message.id,
        sequence: message.sequence,
        user_id: message.userId,
        nickname: message.nickname,
        text: message.rawText,
        state: message.state,
        delivery_state: this.canonicalDeliveryStateForMessageState(
          message.state
        ),
        created_at: message.createdAt,
        completed_at: message.completedAt || null,
        canceled_at: message.canceledAt || null,
        ambiguity_reason: message.ambiguityReason || null,
        error: message.error || null,
        routec_matrix_delivery: message.routeCMatrixDelivery || null,
      }),
    });
  }

  emitOutboxMessageEvent(session, message) {
    this.emit(
      "runtimeEvent",
      session.agentId,
      this.decorateEvent(session, {
        type: "outbox.message",
        provider: session.provider,
        message_id: message.id,
        sequence: message.sequence,
        user_id: message.userId,
        nickname: message.nickname,
        text: message.rawText,
        state: message.state,
        delivery_state: this.canonicalDeliveryStateForMessageState(
          message.state
        ),
        message_type: "message",
        text_entities: [],
        media: [],
        created_at: message.createdAt,
        can_cancel: message.state === "queued",
        can_retry: this.canRetryOutboxMessage(session, message),
        can_skip: this.canSkipOutboxMessage(session, message),
        ambiguity_reason: message.ambiguityReason || null,
        error: message.error || null,
        routec_matrix_delivery: message.routeCMatrixDelivery || null,
      })
    );
    pruneTerminalOutboxHistory(session._outbox);
  }

  emitDeliveryStateNotice(session) {
    this.emit(
      "runtimeEvent",
      session.agentId,
      this.decorateEvent(session, {
        type: "session.notice",
        provider: session.provider,
        subtype: "delivery.state",
        payload: this.buildDeliverySummary(session),
      })
    );
  }

  clearClaimedProviderTurnNoOutputTimer(
    session,
    messageId = null,
    { resetState = true } = {}
  ) {
    if (!session) return;
    if (
      messageId &&
      session._claimedProviderTurnNoOutputMessageId &&
      session._claimedProviderTurnNoOutputMessageId !== messageId
    ) {
      return;
    }
    if (session._claimedProviderTurnNoOutputTimer) {
      clearTimeout(session._claimedProviderTurnNoOutputTimer);
    }
    const message = messageId ? this.getOutboxMessage(session, messageId) : null;
    // A primary-timer reset on a still-claimed silent prompt keeps the existing
    // failsafe. Terminal/visible completion and re-arm clear both handles.
    const clearFailsafe = resetState || !messageId ||
      message?.claimedClaudeFinalEventSeen === true ||
      ["failed", "canceled", "interrupted", "completed"].includes(message?.state);
    if (clearFailsafe && session._claimedProviderTurnNoOutputFailsafeTimer) {
      clearTimeout(session._claimedProviderTurnNoOutputFailsafeTimer);
    }
    appendTaskProviderLifecycleDiagnostic("claude_no_output_timer_clear", {
      session_id: session.id, message_id: session._claimedProviderTurnNoOutputMessageId,
      state: messageId ? this.getOutboxMessage(session, messageId)?.state : null,
    });
    session._claimedProviderTurnNoOutputTimer = null;
    if (clearFailsafe) session._claimedProviderTurnNoOutputFailsafeTimer = null;
    session._claimedProviderTurnNoOutputMessageId = null;
    session._claimedProviderTurnNoOutputDeadlineAt = null;
    if (message) {
      message.claimedClaudeNoOutputDeadlineAt = null;
    }
    if (resetState) {
      session._claimedProviderTurnNoOutputToolProgressSeen = false;
      session._claimedProviderTurnNoOutputFinalEventSeen = false;
    }
  }

  isClaimedClaudeRouteCOutboxMessage(session, message) {
    if (!session || !message?.routeCMatrixDelivery) return false;
    const delivery = message.routeCMatrixDelivery;
    const providerId =
      delivery.provider_id || session.provider || session.adapterId || null;
    return providerId === "claude" && delivery.provider_delivery_claimed === true;
  }

  claimedClaudeProviderEventSemanticType(event) {
    if (!event || typeof event !== "object") return "";
    const candidates = [
      event.semantic_type,
      event.semanticType,
      event.semantic_category,
      event.semanticCategory,
      event.category,
      event.payload?.semantic_type,
      event.payload?.semanticType,
      event.payload?.semantic_category,
      event.payload?.semanticCategory,
      event.payload?.category,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === "string" && candidate.trim()) {
        return candidate.trim();
      }
    }
    return "";
  }

  normalizeClaimedClaudeProviderCompletionStatus(candidate) {
    if (typeof candidate !== "string" || !candidate.trim()) return "";
    const normalized = candidate.trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (
      normalized === "completed" ||
      normalized === "complete" ||
      normalized === "succeeded" ||
      normalized === "success" ||
      normalized === "turn_completed" ||
      normalized === "provider_turn_completed"
    ) {
      return "completed";
    }
    if (
      normalized === "failed" ||
      normalized === "failure" ||
      normalized === "turn_failed" ||
      normalized === "provider_turn_failed"
    ) {
      return "failed";
    }
    if (normalized === "error" || normalized === "errored") return "error";
    if (
      normalized === "interrupted" ||
      normalized === "canceled" ||
      normalized === "cancelled" ||
      normalized === "turn_interrupted" ||
      normalized === "provider_turn_interrupted"
    ) {
      return "interrupted";
    }
    return normalized;
  }

  claimedClaudeProviderCompletionStatus(event) {
    if (!event || typeof event !== "object") return "";
    const delivery = this.eventRouteCMatrixDelivery(event);
    const candidates = [
      event.status,
      event.state,
      event.lifecycle,
      event.provider_completion_status,
      event.provider_completion_state,
      event.completion_status,
      event.completion_state,
      event.stop_reason === "end_turn" ? "completed" : null,
      event.payload?.status,
      event.payload?.state,
      event.payload?.lifecycle,
      event.payload?.provider_completion_status,
      event.payload?.provider_completion_state,
      event.payload?.completion_status,
      event.payload?.completion_state,
      delivery?.status,
      delivery?.state,
      delivery?.lifecycle,
      delivery?.provider_completion_status,
      delivery?.provider_completion_state,
      delivery?.completion_status,
      delivery?.completion_state,
    ];
    for (const candidate of candidates) {
      const normalized =
        this.normalizeClaimedClaudeProviderCompletionStatus(candidate);
      if (normalized) return normalized;
    }
    return "";
  }

  isClaimedClaudeToolProgressSemanticType(semanticType) {
    return (
      semanticType === "tool.call" ||
      semanticType === "tool.output" ||
      semanticType === "tool.result" ||
      semanticType === "tool.failure" ||
      semanticType.startsWith("tool.")
    );
  }

  isClaimedClaudeProviderCompletionEvent(event) {
    if (!event || typeof event !== "object") return false;
    const eventType = typeof event.type === "string" ? event.type.trim() : "";
    if (eventType === "turn.completed") return true;
    const semanticType = this.claimedClaudeProviderEventSemanticType(event);
    if (
      eventType !== "session.lifecycle" &&
      eventType !== "routec.semantic.event" &&
      semanticType !== "session_lifecycle"
    ) {
      return false;
    }
    const status = this.claimedClaudeProviderCompletionStatus(event);
    return (
      status === "completed" ||
      status === "complete" ||
      status === "succeeded" ||
      status === "success"
    );
  }

  isFailedClaimedClaudeProviderCompletionEvent(event) {
    if (!event || typeof event !== "object") return false;
    if (event.error) return true;
    const status = this.claimedClaudeProviderCompletionStatus(event);
    return status === "failed" || status === "error" || status === "errored";
  }

  isInterruptedClaimedClaudeProviderCompletionEvent(event) {
    if (!event || typeof event !== "object") return false;
    const status = this.claimedClaudeProviderCompletionStatus(event);
    return (
      status === "interrupted" ||
      status === "canceled" ||
      status === "cancelled"
    );
  }

  isClaimedClaudeCompletionSatisfyingEvent(event) {
    if (!event || typeof event !== "object") return false;
    const semanticType = this.claimedClaudeProviderEventSemanticType(event);
    if (
      this.isClaimedClaudeToolProgressSemanticType(semanticType) ||
      semanticType === "thinking.reasoning"
    ) {
      return false;
    }
    const eventType = typeof event.type === "string" ? event.type.trim() : "";
    if (
      eventType === "message.assistant" ||
      eventType === "control.request" ||
      eventType === "control.outcome" ||
      eventType === "runtime.error" ||
      eventType === "session.exit" ||
      eventType === "routec.semantic.absence"
    ) {
      return true;
    }
    return (
      semanticType === "message.assistant" ||
      semanticType === "control.request" ||
      semanticType === "control.outcome" ||
      semanticType === "runtime.error" ||
      semanticType === "session.exit" ||
      semanticType === "routec.semantic.absence"
    );
  }

  isAssistantMessageRuntimeEvent(event) {
    if (!event || typeof event !== "object") return false;
    const semanticType = this.claimedClaudeProviderEventSemanticType(event);
    const assistantEvent =
      event.type === "message.assistant" ||
      semanticType === "message.assistant";
    if (!assistantEvent) return false;
    const textCandidates = [
      event.text,
      event.body,
      event.display_text,
      event.semantic_body,
      event.content,
    ];
    return textCandidates.some(
      (candidate) => typeof candidate === "string" && candidate.trim()
    );
  }

  isToolProgressOutboxEvent(event) {
    if (!event || typeof event !== "object") return false;
    // P348: a background subagent's own tool calls (its child session) are not this turn's progress.
    if (event.claude_subagent_session) return false;
    const semanticType = this.claimedClaudeProviderEventSemanticType(event);
    return (
      event.type === "tool.call" ||
      event.type === "tool.output" ||
      event.type === "tool.result" ||
      event.type === "stderr" ||
      this.isClaimedClaudeToolProgressSemanticType(semanticType)
    );
  }

  eventRouteCMatrixDelivery(event) {
    if (!event || typeof event !== "object") return null;
    const candidates = [
      event.routec_matrix_delivery,
      event.routeCMatrixDelivery,
      event.routecMatrixDelivery,
      event.payload?.routec_matrix_delivery,
      event.payload?.routeCMatrixDelivery,
      event.payload?.routecMatrixDelivery,
      event.delivery,
    ];
    return (
      candidates.find((candidate) => candidate && typeof candidate === "object") ||
      null
    );
  }

  eventProviderMetadataId(event, delivery, keys) {
    for (const key of keys) {
      const value = normalizeProviderMetadataId(event?.[key]);
      if (value) return value;
    }
    for (const key of keys) {
      const value = normalizeProviderMetadataId(delivery?.[key]);
      if (value) return value;
    }
    for (const key of keys) {
      const value = normalizeProviderMetadataId(event?.payload?.[key]);
      if (value) return value;
    }
    return null;
  }

  eventMatchesClaimedClaudeDelivery(session, message, event) {
    if (!this.isClaimedClaudeRouteCOutboxMessage(session, message)) return false;
    const delivery = message.routeCMatrixDelivery || null;
    const eventDelivery = this.eventRouteCMatrixDelivery(event);
    const eventProvider =
      this.eventProviderMetadataId(event, eventDelivery, [
        "provider",
        "provider_id",
        "adapterId",
      ]) || null;
    if (eventProvider && eventProvider !== "claude") return false;

    const eventHostSessionId = this.eventProviderMetadataId(
      event,
      eventDelivery,
      ["host_session_id", "session_id", "sessionId"]
    );
    if (
      eventHostSessionId &&
      eventHostSessionId !== session.id &&
      eventHostSessionId !== delivery?.host_session_id
    ) {
      return false;
    }

    const eventMatrixRoomId = this.eventProviderMetadataId(event, eventDelivery, [
      "matrix_room_id",
      "room_id",
      "roomId",
    ]);
    if (
      eventMatrixRoomId &&
      delivery?.matrix_room_id &&
      eventMatrixRoomId !== delivery.matrix_room_id
    ) {
      return false;
    }

    const matchPairs = [
      [
        this.eventProviderMetadataId(event, eventDelivery, ["outbox_message_id"]),
        message.id,
      ],
      [
        this.eventProviderMetadataId(event, eventDelivery, [
          "host_outbox_id",
          "host_message_id",
          "message_id",
        ]),
        message.id,
      ],
      [
        this.eventProviderMetadataId(event, eventDelivery, [
          "provider_delivery_claim_id",
          "delivery_claim_id",
        ]),
        delivery?.provider_delivery_claim_id || message.id,
      ],
      [
        this.eventProviderMetadataId(event, eventDelivery, [
          "source_user_event_id",
          "server_event_id",
          "event_id",
        ]),
        delivery?.source_user_event_id,
      ],
      [
        this.eventProviderMetadataId(event, eventDelivery, [
          "target_user_event_id",
        ]),
        delivery?.target_user_event_id,
      ],
      [
        this.eventProviderMetadataId(event, eventDelivery, [
          "provider_turn_id",
          "turn_id",
          "turnId",
          "provider_completion_turn_id",
          "target_turn_id",
          "targetTurnId",
        ]),
        delivery?.provider_turn_id || message.providerTurnId,
      ],
    ];

    return matchPairs.some(([eventValue, messageValue]) => {
      const normalizedMessageValue = normalizeProviderMetadataId(messageValue);
      return (
        eventValue &&
        normalizedMessageValue &&
        eventValue === normalizedMessageValue
      );
    });
  }

  findClaimedClaudeOutboxMessageForEvent(session, event, activeMessage = null) {
    if (
      activeMessage &&
      this.isClaimedClaudeRouteCOutboxMessage(session, activeMessage)
    ) {
      return activeMessage;
    }
    return (
      (session?._outbox || []).find((message) => {
        if (message.state === "failed" || message.state === "canceled") {
          return false;
        }
        return this.eventMatchesClaimedClaudeDelivery(session, message, event);
      }) || null
    );
  }

  claimedClaudeCompletionBelongsToSession(session, event) {
    if (!session || !event || typeof event !== "object") return false;
    const eventDelivery = this.eventRouteCMatrixDelivery(event);
    const eventProvider =
      this.eventProviderMetadataId(event, eventDelivery, [
        "provider",
        "provider_id",
        "adapterId",
      ]) || null;
    if (eventProvider && eventProvider !== "claude") return false;
    const eventHostSessionId = this.eventProviderMetadataId(
      event,
      eventDelivery,
      ["host_session_id", "session_id", "sessionId"]
    );
    return !eventHostSessionId || eventHostSessionId === session.id;
  }

  findOnlyUnresolvedClaimedClaudeOutboxMessage(session, event) {
    if (!this.claimedClaudeCompletionBelongsToSession(session, event)) {
      return null;
    }
    const candidates = (session?._outbox || []).filter((message) => {
      if (message.state === "failed" || message.state === "canceled") {
        return false;
      }
      if (!this.isClaimedClaudeRouteCOutboxMessage(session, message)) {
        return false;
      }
      return this.hasClaimedClaudeFinalCompletionEvent(session, message) !== true;
    });
    return candidates.length === 1 ? candidates[0] : null;
  }

  findClaimedClaudeOutboxMessageForCompletionEvent(
    session,
    event,
    activeMessage = null
  ) {
    const matched = this.findClaimedClaudeOutboxMessageForEvent(
      session,
      event,
      activeMessage
    );
    if (matched) return matched;
    if (!this.isClaimedClaudeProviderCompletionEvent(event)) return null;
    const messageId = session?._claimedProviderTurnNoOutputMessageId || null;
    if (messageId) {
      const message = (session?._outbox || []).find(
        (entry) => entry.id === messageId
      );
      if (
        message &&
        message.state !== "failed" &&
        message.state !== "canceled" &&
        this.isClaimedClaudeRouteCOutboxMessage(session, message) &&
        this.hasClaimedClaudeFinalCompletionEvent(session, message) !== true
      ) {
        return message;
      }
    }
    return this.findOnlyUnresolvedClaimedClaudeOutboxMessage(session, event);
  }

  claimedClaudeNoOutputReason(session, message) {
    return message?.claimedClaudeToolProgressSeen === true ||
      session?._activeOutboxToolProgressSeen === true ||
      session?._claimedProviderTurnNoOutputToolProgressSeen === true
      ? "claude_claimed_provider_turn_tool_result_no_assistant_completion"
      : "claude_claimed_provider_turn_no_output";
  }

  claimedClaudeNoOutputDeadlineForMessage(session, message) {
    if (!session || !message) return null;
    if (typeof message.claimedClaudeNoOutputDeadlineAt === "number") {
      return message.claimedClaudeNoOutputDeadlineAt;
    }
    if (
      session._claimedProviderTurnNoOutputMessageId === message.id &&
      typeof session._claimedProviderTurnNoOutputDeadlineAt === "number"
    ) {
      return session._claimedProviderTurnNoOutputDeadlineAt;
    }
    if (
      typeof message.claimedClaudeNoOutputArmedAt === "number" &&
      this.claudeClaimedTurnNoOutputTimeoutMs > 0
    ) {
      return (
        message.claimedClaudeNoOutputArmedAt +
        this.claudeClaimedTurnNoOutputTimeoutMs
      );
    }
    return null;
  }

  isClaimedClaudeNoOutputEnforceable(
    session,
    message,
    { nowMs = Date.now(), force = false } = {}
  ) {
    if (!this.isClaimedClaudeRouteCOutboxMessage(session, message)) return false;
    if (
      message.state === "queued" ||
      message.state === "failed" ||
      message.state === "canceled" ||
      message.state === "interrupted" ||
      message.state === "completed"
    ) {
      return false;
    }
    if (this.hasClaimedClaudeFinalCompletionEvent(session, message) === true) {
      return false;
    }
    if (force === true) return true;
    const deadlineAt = this.claimedClaudeNoOutputDeadlineForMessage(
      session,
      message
    );
    return deadlineAt !== null && deadlineAt <= nowMs;
  }

  findExpiredClaimedClaudeNoOutputMessage(session, nowMs = Date.now()) {
    if (!session) return null;
    const activeMessage = this.getActiveOutboxMessage(session);
    const sessionMessageId = session._claimedProviderTurnNoOutputMessageId || null;
    const candidates = [
      activeMessage,
      sessionMessageId ? this.getOutboxMessage(session, sessionMessageId) : null,
      ...(session._outbox || []),
    ];
    const seen = new Set();
    for (const message of candidates) {
      if (!message || seen.has(message.id)) continue;
      seen.add(message.id);
      if (
        this.isClaimedClaudeNoOutputEnforceable(session, message, {
          nowMs,
        })
      ) {
        return message;
      }
    }
    return null;
  }

  isProviderPromptInFlight(session) {
    if (!session) return false;
    // P392: watchdog liveness follows the Claude turn, not its released RPC slot.
    // Dispatch continues to use hasActivePromptInFlight in the adapter.
    if ((session.provider || session.adapterId) === "claude" &&
        typeof session.hasOpenPromptTurn === "function") {
      return session.hasOpenPromptTurn() === true;
    }
    if (typeof session.hasActivePromptInFlight === "function") {
      try {
        return session.hasActivePromptInFlight() === true;
      } catch {
        return false;
      }
    }
    if (
      session.activePromptState &&
      session.activePromptState.promptSlotReleased !== true &&
      session.activePromptState.completionEmitted !== true
    ) {
      return true;
    }
    return (
      typeof session.activePromptCount === "number" &&
      session.activePromptCount > 0
    );
  }

  emitClaimedClaudeInFlightTimeoutDiagnostic(
    session,
    message,
    {
      reason = "claude_claimed_provider_turn_no_output",
      phase = "claimed_provider_turn_timeout",
    } = {}
  ) {
    if (!this.isClaimedClaudeRouteCOutboxMessage(session, message)) return false;
    const generation = message.claimedClaudeNoOutputGeneration || 0;
    if (
      message.claimedClaudeInFlightTimeoutDiagnosticGeneration === generation
    ) {
      return true;
    }
    message.claimedClaudeInFlightTimeoutDiagnosticGeneration = generation;
    const diagnostic = this.buildClaimedClaudeNoOutputDiagnostic(
      session,
      message,
      reason
    );
    this.emit(
      "runtimeEvent",
      session.agentId,
      this.decorateEvent(session, {
        type: "session.notice",
        provider: "claude",
        subtype: "provider.turn_still_running",
        payload: {
          phase,
          reason,
          diagnostic,
          outbox_message_id: message.id,
          active_prompt_in_flight: true,
        },
        replay_policy: "latest_state_only",
      })
    );
    return true;
  }

  enforceClaimedClaudeNoOutputMessage(
    session,
    message,
    {
      nowMs = Date.now(),
      phase = "claimed_provider_turn_timeout",
      force = false,
    } = {}
  ) {
    if (
      !this.isClaimedClaudeNoOutputEnforceable(session, message, {
        nowMs,
        force,
      })
    ) {
      return false;
    }
    if (
      phase === "claimed_provider_turn_timeout" &&
      this.isProviderPromptInFlight(session)
    ) {
      return this.emitClaimedClaudeInFlightTimeoutDiagnostic(session, message, {
        reason: this.claimedClaudeNoOutputReason(session, message),
        phase,
      });
    }
    return this.emitClaimedClaudeNoOutputDiagnostic(session, message, {
      reason: this.claimedClaudeNoOutputReason(session, message),
      timedOut: true,
      phase,
      allowCompleted: true,
    });
  }

  enforceExpiredClaimedClaudeNoOutput(
    session,
    { nowMs = Date.now(), phase = "claimed_provider_turn_timeout" } = {}
  ) {
    const message = this.findExpiredClaimedClaudeNoOutputMessage(session, nowMs);
    if (!message) return false;
    return this.enforceClaimedClaudeNoOutputMessage(session, message, {
      nowMs,
      phase,
    });
  }

  claimedClaudeCompletedNoFinalReason(session, message) {
    return message?.claimedClaudeToolProgressSeen === true ||
      session?._activeOutboxToolProgressSeen === true ||
      session?._claimedProviderTurnNoOutputToolProgressSeen === true
      ? "claude_claimed_provider_turn_tool_result_no_assistant_completion"
      : "claude_claimed_provider_turn_completed_no_output";
  }

  hasClaimedClaudeFinalCompletionEvent(session, message) {
    if (!message) return false;
    if (message.claimedClaudeFinalEventSeen === true) return true;
    return (
      session?._claimedProviderTurnNoOutputMessageId === message.id &&
      session?._claimedProviderTurnNoOutputFinalEventSeen === true
    );
  }

  buildClaimedClaudeNoOutputDiagnostic(session, message, reason) {
    const delivery = message?.routeCMatrixDelivery || null;
    const toolOnly =
      reason === "claude_claimed_provider_turn_tool_result_no_assistant_completion";
    return {
      code: reason,
      message:
        toolOnly
          ? "Claude provider turn produced tool output but no assistant/control/error/exit completion after Host claimed delivery"
          : "Claude provider turn produced no assistant/tool/control/error/exit output after Host claimed delivery",
      provider: "claude",
      session_id: session?.id || null,
      outbox_message_id: message?.id || null,
      provider_delivery_claim_id:
        delivery?.provider_delivery_claim_id || message?.id || null,
      source_user_event_id: delivery?.source_user_event_id || null,
    };
  }

  providerTerminalFailureErrorText(event) {
    if (!event || typeof event !== "object") return "";
    const candidates = [
      event.error,
      event.error?.message,
      event.error?.code,
      event.error_code,
      event.error_message,
      event.reason,
      event.statusText,
      event.context?.error,
      event.context?.reason,
      event.payload?.error,
      event.payload?.error?.message,
      event.payload?.reason,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === "string" && candidate.trim()) {
        return candidate.trim();
      }
    }
    return "";
  }

  classifyProviderAuthFailure(_session, _message, event) {
    const provider = _session?.provider || _session?.adapterId || null;
    const errorTexts = [
      this.providerTerminalFailureErrorText(event),
      event?.details,
      event?.error?.details,
      event?.error?.data?.details,
      event?.context?.details,
      event?.payload?.details,
    ].filter((value) => typeof value === "string" && value.trim());
    const structuredAuthenticationFailure =
      event?.error_scope === "provider_authentication" ||
      event?.error?.error_scope === "provider_authentication" ||
      event?.authentication_failed === true ||
      event?.error?.authentication_failed === true;
    const explicitCode = [
      event?.code,
      event?.error_code,
      event?.error?.code,
      event?.payload?.code,
    ].find((value) => typeof value === "string" && value.trim());
    if (
      structuredAuthenticationFailure ||
      KNOWN_PROVIDER_AUTH_FAILURE_CODES.has(String(explicitCode || "")) ||
      errorTexts.some((errorText) =>
        isKnownProviderAuthFailureOutput(provider, errorText)
      )
    ) {
      return buildProviderAuthRequiredPresentation(provider);
    }
    return null;
  }

  classifyProviderTerminalNoOutputFailure(_session, _message, event) {
    const authFailure = this.classifyProviderAuthFailure(_session, _message, event);
    if (authFailure) return authFailure;
    const errorText = this.providerTerminalFailureErrorText(event);
    if (errorText) return null;
    return {
      failureClassification: PROVIDER_TURN_FAILED_NO_OUTPUT_CLASSIFICATION,
      message: PROVIDER_TURN_FAILED_NO_OUTPUT_MESSAGE,
      errorOrigin: "provider_runtime",
      errorScope: "provider_turn",
    };
  }

  isProviderTerminalNoOutputFailureCandidate(session, message, event) {
    if (!session || !message?.routeCMatrixDelivery) return false;
    if (this.isFailedClaimedClaudeProviderCompletionEvent(event) !== true) {
      return false;
    }
    if (this.isInterruptedClaimedClaudeProviderCompletionEvent(event) === true) {
      return false;
    }
    if (message.providerTerminalNoOutputFailureEmitted === true) return false;
    if (message.providerAssistantMessageSeen === true) return false;
    if (message.claimedClaudeProviderVisibleEventSeen === true) return false;
    if (session._activeOutboxProviderVisibleEventSeen === true) return false;
    return Boolean(
      this.classifyProviderTerminalNoOutputFailure(session, message, event)
    );
  }

  applyProviderTerminalFailureClassification(
    session,
    message,
    event,
    classification,
    { normalizeToLifecycleEvent = false } = {}
  ) {
    if (!classification || !message?.routeCMatrixDelivery || !event) {
      return null;
    }
    const delivery = message.routeCMatrixDelivery || null;
    const providerId =
      delivery?.provider_id || event.provider || session.provider || "provider";
    const agentTurnStarted =
      delivery?.host2_intake_proof?.agent_turn_started === true ||
      delivery?.agent_turn_started === true ||
      session._activeOutboxProgressSeen === true;
    const lastAgentMessagePresent = message.providerAssistantMessageSeen === true;
    const originalRuntimeEventType = event.type || null;
    const originalRuntimeError =
      typeof event.error === "string"
        ? event.error
        : event.error?.message || event.error_code || event.error_message || null;
    message.providerTerminalNoOutputFailureEmitted = true;
    message.providerTerminalFailureClassification =
      classification.failureClassification;
    message.providerLastAgentMessagePresent = lastAgentMessagePresent;
    if (delivery) {
      delivery.provider_delivery_state = classification.failureClassification;
      delivery.provider_delivery_failure_reason =
        classification.failureClassification;
      delivery.diagnostic_reason = classification.failureClassification;
      delivery.failure_classification = classification.failureClassification;
      delivery.error_origin = classification.errorOrigin;
      delivery.error_scope = classification.errorScope;
      delivery.last_agent_message_present = lastAgentMessagePresent;
      delivery.agent_turn_started = agentTurnStarted;
      delivery.provider_started_for_target_event = agentTurnStarted;
      const proof = recordRouteCProviderDeliveryFailure({
        hostSessionId: delivery.host_session_id,
        matrixRoomId: delivery.matrix_room_id,
        serverEventId: delivery.source_user_event_id,
        providerId,
        error: classification.failureClassification,
      });
      if (proof) {
        delivery.host2_intake_proof = proof;
      }
    }
    Object.assign(event, {
      ...(normalizeToLifecycleEvent
        ? {
            type: "session.lifecycle",
            lifecycle: "failed",
            lifecycle_reason: "provider_authentication_failed",
          }
        : {}),
      status: "failed",
      provider_completion_status: "failed",
      provider_completion_success: false,
      provider_completion_success_required: false,
      failure_classification: classification.failureClassification,
      error_origin: classification.errorOrigin,
      error_scope: classification.errorScope,
      agent_turn_started: agentTurnStarted,
      provider_started_for_target_event: agentTurnStarted,
      last_agent_message_present: lastAgentMessagePresent,
      semantic_type: "session_lifecycle",
      semantic_body: classification.message,
      display_text: classification.message,
      body: classification.message,
      provider_auth_failure_original_runtime_event_type: originalRuntimeEventType,
      provider_auth_failure_original_error: originalRuntimeError,
      error:
        event.error || {
          code: classification.failureClassification,
          message: classification.message,
          provider: providerId,
          session_id: session.id || null,
          outbox_message_id: message.id || null,
          source_user_event_id: delivery?.source_user_event_id || null,
          provider_turn_id:
            delivery?.provider_turn_id || event.provider_turn_id || null,
        },
    });
    event.routec_matrix_delivery = {
      ...(event.routec_matrix_delivery || delivery || {}),
      ...(delivery || {}),
      outbox_message_id: message.id,
      provider_id: providerId,
      semantic_type: "session_lifecycle",
      failure_classification: classification.failureClassification,
      error_origin: classification.errorOrigin,
      error_scope: classification.errorScope,
      agent_turn_started: agentTurnStarted,
      provider_started_for_target_event: agentTurnStarted,
      last_agent_message_present: lastAgentMessagePresent,
      provider_delivery_failure_reason: classification.failureClassification,
    };
    return classification;
  }

  markProviderTerminalNoOutputFailure(session, message, event) {
    if (
      !this.isProviderTerminalNoOutputFailureCandidate(session, message, event)
    ) {
      return null;
    }
    const classification = this.classifyProviderTerminalNoOutputFailure(
      session,
      message,
      event
    );
    if (!classification) return null;
    return this.applyProviderTerminalFailureClassification(
      session,
      message,
      event,
      classification
    );
  }

  markProviderRuntimeAuthFailure(session, message, event) {
    if (!session || !message?.routeCMatrixDelivery || !event) return null;
    if (event.type !== "runtime.error") return null;
    if (message.providerTerminalNoOutputFailureEmitted === true) return null;
    const classification = this.classifyProviderAuthFailure(
      session,
      message,
      event
    );
    if (!classification) return null;
    return this.applyProviderTerminalFailureClassification(
      session,
      message,
      event,
      classification,
      { normalizeToLifecycleEvent: true }
    );
  }

  markProviderAuthRequiredSession(session, event) {
    if (!session || !event) return null;
    const classification = this.classifyProviderAuthFailure(
      session,
      null,
      event
    );
    if (!classification) return null;
    session.providerAuthRequired = {
      ...classification,
      provider: session.provider || session.adapterId || null,
      detectedAt: new Date().toISOString(),
    };
    session.chatShellReady = true;
    session.providerReady = false;
    session._ready = false;
    session._deliveryState = "auth_required";
    return session.providerAuthRequired;
  }

  failOutboxForProviderAuthRequired(session, message) {
    if (!session?.providerAuthRequired || !message?.routeCMatrixDelivery) {
      return null;
    }
    const event = {
      type: "runtime.error",
      provider: session.provider || session.adapterId || null,
      error_scope: "provider_authentication",
      authentication_failed: true,
      error: session.providerAuthRequired.message,
    };
    const classification = this.applyProviderTerminalFailureClassification(
      session,
      message,
      event,
      session.providerAuthRequired,
      { normalizeToLifecycleEvent: true }
    );
    if (!classification) return null;
    message.state = "failed";
    message.error = classification.message;
    message.ambiguityReason = classification.failureClassification;
    message.completedAt = new Date().toISOString();
    this.emitOutboxMessageEvent(session, message);
    this.emit(
      "runtimeEvent",
      session.agentId,
      this.decorateEvent(session, event)
    );
    this.emitDeliveryStateNotice(session);
    return classification;
  }

  emitClaimedClaudeNoOutputDiagnostic(
    session,
    message,
    {
      reason = "claude_claimed_provider_turn_no_output",
      completionEvent = null,
      timedOut = false,
      phase = null,
      allowCompleted = false,
    } = {}
  ) {
    if (!this.isClaimedClaudeRouteCOutboxMessage(session, message)) return false;
    if (
      (message.state === "completed" && allowCompleted !== true) ||
      message.state === "failed" ||
      message.state === "canceled"
    ) {
      this.clearClaimedProviderTurnNoOutputTimer(session, message.id);
      return false;
    }
    this.clearClaimedProviderTurnNoOutputTimer(session, message.id);
    const diagnostic = this.buildClaimedClaudeNoOutputDiagnostic(
      session,
      message,
      reason
    );
    const delivery = message.routeCMatrixDelivery || null;
    if (delivery) {
      delivery.provider_delivery_state = reason;
      delivery.provider_delivery_failure_reason = reason;
      delivery.diagnostic_reason = reason;
      delivery.diagnostic_host_delivery_claim_id =
        delivery.provider_delivery_claim_id || message.id;
      delivery.diagnostic_host_delivery_claim_id_kind = "host_delivery_claim_id";
      const proof = recordRouteCProviderDeliveryFailure({
        hostSessionId: delivery.host_session_id,
        matrixRoomId: delivery.matrix_room_id,
        serverEventId: delivery.source_user_event_id,
        providerId: delivery.provider_id || session.provider || "claude",
        error: reason,
      });
      if (proof) {
        delivery.host2_intake_proof = proof;
      }
    }
    message.state = "failed";
    message.error = diagnostic.message;
    message.ambiguityReason = reason;
    message.completedAt = new Date().toISOString();
    session._activeOutboxMessageId = null;
    session._activeOutboxProgressSeen = false;
    session._activeOutboxProviderVisibleEventSeen = false;
    session._activeOutboxToolProgressSeen = false;
    this.emitOutboxMessageEvent(session, message);
    const runtimeErrorEvent = this.decorateEvent(session, {
      type: "runtime.error",
      provider: "claude",
      error: diagnostic,
      context: {
        phase: phase || (timedOut ? "claimed_provider_turn_timeout" : "turn.completed"),
        reason,
        provider_delivery_claim_id: diagnostic.provider_delivery_claim_id,
        source_user_event_id: diagnostic.source_user_event_id,
      },
      display_text: diagnostic.message,
      routec_matrix_delivery: delivery,
    });
    this.emit("runtimeEvent", session.agentId, runtimeErrorEvent);
    if (completionEvent) {
      completionEvent.status = "failed";
      completionEvent.provider_completion_status = "failed";
      completionEvent.provider_completion_success = false;
      completionEvent.error = diagnostic;
      completionEvent.diagnostic_reason = reason;
      completionEvent.routec_matrix_delivery = delivery;
    }
    this.emitDeliveryStateNotice(session);
    this.drainOutbox(session);
    return true;
  }

  armClaimedClaudeNoOutputTimer(
    session,
    message,
    { preserveProgress = false } = {}
  ) {
    if (!this.isClaimedClaudeRouteCOutboxMessage(session, message)) return;
    if (this.claudeClaimedTurnNoOutputTimeoutMs <= 0) return;
    const sameMessage =
      session._claimedProviderTurnNoOutputMessageId === message.id;
    const toolProgressSeen =
      message.claimedClaudeToolProgressSeen === true ||
      (preserveProgress === true &&
        sameMessage &&
        session._claimedProviderTurnNoOutputToolProgressSeen === true);
    this.clearClaimedProviderTurnNoOutputTimer(session, null, {
      resetState: false,
    });
    const messageId = message.id;
    const armedAt = Date.now();
    const deadlineAt = armedAt + this.claudeClaimedTurnNoOutputTimeoutMs;
    const generation = (session._claimedProviderTurnNoOutputGeneration || 0) + 1;
    session._claimedProviderTurnNoOutputMessageId = messageId;
    session._claimedProviderTurnNoOutputDeadlineAt = deadlineAt;
    session._claimedProviderTurnNoOutputGeneration = generation;
    session._claimedProviderTurnNoOutputToolProgressSeen = toolProgressSeen;
    session._claimedProviderTurnNoOutputFinalEventSeen = false;
    message.claimedClaudeNoOutputArmedAt = armedAt;
    message.claimedClaudeNoOutputDeadlineAt = deadlineAt;
    message.claimedClaudeNoOutputGeneration = generation;
    const enforceTimeout = () => {
      const liveSession = this.sessions.get(session.id);
      if (!liveSession) return;
      const activeMessage = this.getActiveOutboxMessage(liveSession);
      const targetMessage =
        activeMessage?.id === messageId
          ? activeMessage
          : (liveSession._outbox || []).find((entry) => entry.id === messageId);
      if (!targetMessage) return;
      if (
        liveSession._claimedProviderTurnNoOutputGeneration !== generation ||
        targetMessage.claimedClaudeNoOutputGeneration !== generation
      ) {
        return;
      }
      appendTaskProviderLifecycleDiagnostic("claude_no_output_timer_fire", {
        session_id: liveSession.id, message_id: messageId,
        state: targetMessage.state, generation,
      });
      this.enforceClaimedClaudeNoOutputMessage(liveSession, targetMessage, {
        nowMs: Date.now(),
        phase: "claimed_provider_turn_timeout",
        force: true,
      });
    };
    const timer = setTimeout(
      enforceTimeout,
      this.claudeClaimedTurnNoOutputTimeoutMs
    );
    timer.unref?.();
    session._claimedProviderTurnNoOutputTimer = timer;
    const failsafeTimer = setTimeout(
      enforceTimeout,
      this.claudeClaimedTurnNoOutputTimeoutMs +
        Math.min(50, Math.max(1, this.claudeClaimedTurnNoOutputTimeoutMs))
    );
    failsafeTimer.unref?.();
    session._claimedProviderTurnNoOutputFailsafeTimer = failsafeTimer;
    appendTaskProviderLifecycleDiagnostic("claude_no_output_timer_arm", {
      session_id: session.id, message_id: messageId, state: message.state, generation,
    });
  }

  providerControlKindFromPendingRequest(pendingRequest) {
    const subtype =
      typeof pendingRequest?.subtype === "string"
        ? pendingRequest.subtype.trim()
        : "";
    if (!subtype) {
      throw new Error("Provider control request is missing subtype");
    }
    if (subtype === "command" || subtype === "command_execution")
      return "command";
    if (subtype === "patch" || subtype === "file_change") return "patch";
    if (subtype === "permissions" || subtype === "permission")
      return "permissions";
    if (subtype === "user_input") return "user_input";
    if (subtype === "mcp_elicitation") return "mcp_elicitation";
    if (subtype === "exit_plan") return "exit_plan";
    if (subtype === "can_use_tool") {
      const toolName =
        typeof pendingRequest?.payload?.tool_name === "string"
          ? pendingRequest.payload.tool_name.trim()
          : "";
      if (toolName === "Bash") return "command";
      if (
        toolName === "Edit" ||
        toolName === "Write" ||
        toolName === "MultiEdit"
      )
        return "patch";
      if (toolName === "ExitPlanMode") return "exit_plan";
      return "permissions";
    }
    throw new Error(`Unsupported provider control subtype: ${subtype}`);
  }

  providerControlAllowedActions(controlKind) {
    switch (controlKind) {
      case "command":
      case "patch":
      case "permissions":
      case "exit_plan":
        return ["accept", "reject"];
      case "user_input":
      case "mcp_elicitation":
        return ["submit", "reject"];
      default:
        throw new Error(
          `Unsupported provider control kind for actions: ${controlKind}`
        );
    }
  }

  emitProviderControlOutcomeEvent(
    session,
    pendingRequest,
    responsePayload = {}
  ) {
    if (!session?.id || !pendingRequest?.request_id) {
      throw new Error(
        "Provider control outcome requires session and pending request id"
      );
    }
    const controlKind =
      this.providerControlKindFromPendingRequest(pendingRequest);
    const outcome = responsePayload.allow === false ? "rejected" : "accepted";
    const controlOutcomeId = `routec_control_outcome_${this.routeCStableHash(
      JSON.stringify({
        host_session_id: session.id,
        control_request_id: pendingRequest.request_id,
        outcome,
        provider: session.provider || session.adapterId || null,
      })
    ).slice(0, 32)}`;
    const event = {
      type: "control.outcome",
      provider: session.provider || session.adapterId || "claude",
      request_id: pendingRequest.request_id,
      control_request_id: pendingRequest.request_id,
      control_outcome_id: controlOutcomeId,
      control_kind: controlKind,
      control_family: "provider_request",
      control_origin: "user",
      actor: "oysterun-ui",
      outcome,
      control_outcome: outcome,
      target_id: pendingRequest.request_id,
      target_turn_id: session._activeOutboxMessageId || null,
      target_session_id: session.id,
      allowed_actions: this.providerControlAllowedActions(controlKind),
      sensitive: pendingRequest.sensitive === true,
      semantic_body:
        outcome === "accepted"
          ? `Provider control ${controlKind} accepted.`
          : `Provider control ${controlKind} rejected.`,
      source_label: "host_provider_control_response",
      durable: true,
      replay_policy: "always",
    };
    this.handleOutboxRuntimeEvent(session, event);
    this.emit(
      "runtimeEvent",
      session.agentId,
      this.decorateEvent(session, event)
    );
  }

  emitOutboxCancelControlEvent(
    session,
    message,
    { semanticType, outcome = null } = {}
  ) {
    if (!session?.id || !message?.id) {
      throw new Error(
        "Outbox cancel control event requires session and message"
      );
    }
    const delivery = message.routeCMatrixDelivery || null;
    if (!delivery) return;
    const controlRequestId = `routec_control_cancel_${this.routeCStableHash(
      JSON.stringify({
        host_session_id: session.id,
        message_id: message.id,
        created_at: message.createdAt,
      })
    ).slice(0, 32)}`;
    const targetEventId = delivery.source_user_event_id || null;
    const baseEvent = {
      type: semanticType,
      provider: session.provider || session.adapterId || "claude",
      request_id: controlRequestId,
      control_request_id: controlRequestId,
      control_kind: "cancel",
      control_family: "session_control",
      control_origin: "user",
      actor: "oysterun-ui",
      target_id: message.id,
      target_user_event_id: targetEventId,
      target_event_id: targetEventId,
      target_event_id_kind: targetEventId ? "server" : null,
      target_session_id: session.id,
      target_turn_id: message.providerTurnId || null,
      allowed_actions: ["cancel"],
      source_label: "host_outbox_cancel_control",
      durable: true,
      routec_matrix_delivery: {
        ...delivery,
        outbox_message_id: message.id,
        target_user_event_id: targetEventId,
      },
    };
    if (semanticType === "control.request") {
      this.emit(
        "runtimeEvent",
        session.agentId,
        this.decorateEvent(session, {
          ...baseEvent,
          semantic_body: `Cancel requested for queued message ${message.id}.`,
          replay_policy: "latest_state_only",
        })
      );
      return;
    }
    const controlOutcomeId = `routec_control_outcome_${this.routeCStableHash(
      JSON.stringify({
        host_session_id: session.id,
        control_request_id: controlRequestId,
        outcome,
        target_id: message.id,
      })
    ).slice(0, 32)}`;
    this.emit(
      "runtimeEvent",
      session.agentId,
      this.decorateEvent(session, {
        ...baseEvent,
        semantic_body: `Cancel ${outcome} for queued message ${message.id}.`,
        control_outcome_id: controlOutcomeId,
        control_outcome: outcome,
        cancel_outcome: outcome === "accepted" ? "accepted" : outcome,
        outcome,
        replay_policy: "always",
      })
    );
  }

  parseSlashCommand(text) {
    if (typeof text !== "string") return null;
    const trimmed = text.trim();
    if (!trimmed.startsWith("/")) return null;
    const commandName = trimmed.slice(1).split(/\s+/)[0]?.toLowerCase() || "";
    if (!commandName) return null;
    return {
      rawText: trimmed,
      commandName,
    };
  }

  enqueueOutboxMessage(
    session,
    userId,
    nickname,
    text,
    {
      messageId = null,
      routeCMatrixDelivery = null,
      providerTextOverride = null,
    } = {}
  ) {
    const normalizedMessageId =
      typeof messageId === "string" ? messageId.trim() : "";
    const normalizedProviderTextOverride =
      typeof providerTextOverride === "string" ? providerTextOverride : null;
    if (normalizedMessageId) {
      const existing = this.getOutboxMessage(session, normalizedMessageId);
      if (existing) {
        if (
          existing.userId !== userId ||
          existing.nickname !== nickname ||
          existing.rawText !== text
        ) {
          throw new Error(
            `Outbox message ${normalizedMessageId} conflicts with an existing payload`
          );
        }
        if (routeCMatrixDelivery) {
          existing.routeCMatrixDelivery =
            existing.routeCMatrixDelivery ||
            this.normalizeRouteCMatrixDelivery(routeCMatrixDelivery);
        }
        if (
          normalizedProviderTextOverride !== null &&
          existing.providerText !== normalizedProviderTextOverride
        ) {
          throw new Error(
            `Outbox message ${normalizedMessageId} conflicts with an existing provider prompt`
          );
        }
        return existing;
      }
    }
    const slashCommand = this.parseSlashCommand(text);
    if (
      (session.provider || session.adapterId) === "codex" &&
      CODEX_TERMINAL_ONLY_SLASH_COMMANDS.has(String(slashCommand?.commandName || "").toLowerCase())
    ) {
      return this.handleCodexTerminalOnlySlashCommand(session, userId, nickname, text, slashCommand.commandName, {
        messageId: normalizedMessageId,
        routeCMatrixDelivery,
      });
    }
    if (slashCommand?.commandName === "install_oysterun_skill") {
      return this.handleOysterunProviderSkillInstallSlashCommand(
        session,
        userId,
        nickname,
        text,
        {
          messageId: normalizedMessageId,
          routeCMatrixDelivery,
        }
      );
    }
    const message = {
      id: normalizedMessageId || randomUUID(),
      sequence: session._nextOutboxSequence++,
      userId,
      nickname,
      rawText: text,
      isSlashCommand: Boolean(slashCommand),
      slashCommandName: slashCommand?.commandName || null,
      attributedText: `[${nickname}]: ${text}`,
      providerText:
        normalizedProviderTextOverride !== null
          ? normalizedProviderTextOverride
          : slashCommand
          ? slashCommand.rawText
          : `[${nickname}]: ${text}`,
      state: "queued",
      createdAt: new Date().toISOString(),
      completedAt: null,
      canceledAt: null,
      error: null,
      ambiguityReason: null,
      routeCMatrixDelivery:
        this.normalizeRouteCMatrixDelivery(routeCMatrixDelivery),
      providerRuntimeEventIndex: 0,
      providerTurnId: null,
      providerTurnIdKind: null,
      claimedClaudeProviderVisibleEventSeen: false,
      claimedClaudeToolProgressSeen: false,
      claimedClaudeFinalEventSeen: false,
      providerAssistantMessageSeen: false,
      providerTerminalNoOutputFailureEmitted: false,
      providerTerminalFailureClassification: null,
      providerLastAgentMessagePresent: false,
    };
    session._outbox.push(message);
    this.emitOutboxMessageEvent(session, message);
    this.emitDeliveryStateNotice(session);
    if (this.failOutboxForProviderAuthRequired(session, message)) {
      return message;
    }
    this.drainOutbox(session);
    return message;
  }

  async cancelOutboxMessage(sessionId, messageId) {
    const session = this.requireSession(sessionId);
    const message = this.getOutboxMessage(session, messageId);
    if (!message) {
      throw new Error(`Outbox message ${messageId} not found`);
    }
    const delivery = message.routeCMatrixDelivery || null;
    const providerStarted =
      delivery?.host2_intake_proof?.agent_turn_started === true ||
      delivery?.agent_turn_started === true ||
      message.state === "running";
    if (providerStarted || !["queued", "dispatching"].includes(message.state)) {
      throw new Error(`Outbox message ${messageId} is not cancelable`);
    }
    const dispatchAdapter = message.state === "dispatching"
      ? this.getAdapter(session.provider || session.adapterId || "claude")
      : null;
    if (
      message.state === "dispatching" &&
      typeof dispatchAdapter?.cancelPendingMessage !== "function"
    ) {
      throw new Error(
        `Provider ${session.provider || session.adapterId || "unknown"} cannot prove pre-start cancellation`
      );
    }
    const withdrawnFromProvider = message.state === "dispatching";
    if (message.state === "dispatching") {
      const adapterCancellation = await dispatchAdapter.cancelPendingMessage(
        session,
        message.id
      );
      if (adapterCancellation?.status === "provider_turn_started") {
        throw new Error(`Outbox message ${messageId} is too late to cancel`);
      }
      if (adapterCancellation?.status === "provider_acceptance_unknown") {
        const error = new Error(
          `Outbox message ${messageId} provider acceptance is unknown`,
        );
        error.code = "PROVIDER_ACCEPTANCE_UNKNOWN";
        error.providerAcceptance = "unknown";
        throw error;
      }
      if (adapterCancellation?.status !== "pending_message_cancelled") {
        throw new Error(
          `Provider ${session.provider || session.adapterId || "unknown"} did not prove pre-start cancellation`
        );
      }
    }
    if (delivery?.source_user_event_id) {
      const cancellation = cancelRouteCHost2IntakeForMatrixEvent({
        hostSessionId: session.id,
        matrixRoomId: delivery.matrix_room_id,
        serverEventId: delivery.source_user_event_id,
        providerWithdrawConfirmed: withdrawnFromProvider,
      });
      if (cancellation.status !== 200) {
        throw new Error(`Outbox message ${messageId} is too late to cancel`);
      }
      delivery.host2_intake_proof = cancellation.body?.proof || delivery.host2_intake_proof;
    }
    this.emitOutboxCancelControlEvent(session, message, {
      semanticType: "control.request",
    });
    this.markOutboxMessageCanceled(session, message);
    this.emitOutboxCancelControlEvent(session, message, {
      semanticType: "control.outcome",
      outcome: "accepted",
    });
    this.emitDeliveryStateNotice(session);
    this.drainOutbox(session);
    return message;
  }

  // P591 (Verifier 1 re-check F1): one provider process exit is attributed once. A Codex app-server killed before ready
  // reaches both the early runtime-error path and the exit handler; the second reading must not turn a confirmed
  // out-of-memory kill (already claimed by the first) into "suspected".
  attributeSignalExitOnce(session, signal) {
    if (session._oomExitAttributed !== true) {
      session._oomExitAttributed = true;
      session._oomExitConfirmed = this.oomAttributor.confirmSignalExit(signal);
    }
    return session._oomExitConfirmed === true;
  }

  markOutboxMessageCanceled(session, message) {
    if (message.state === "dispatching") {
      session._activeOutboxMessageId = null;
      session._activeOutboxProgressSeen = false;
      session._activeOutboxProviderVisibleEventSeen = false;
      session._activeOutboxToolProgressSeen = false;
    }
    message.state = "canceled";
    message.canceledAt = new Date().toISOString();
    this.emitOutboxMessageEvent(session, message);
  }

  /**
   * P589 (Owner 2026-11-17): the web Cancel of a Matrix user message makes the same decision as the iOS outbox
   * Cancel. Still in the Host queue: canceled. Handed to the provider: canceled only when the provider confirms the
   * withdraw (Codex before turn/start); otherwise the intake answers too late and the answer comes as usual.
   */
  async cancelRouteCMatrixUserEvent(sessionId, { matrixRoomId, serverEventId }) {
    // A Session this Host no longer runs has no outbox; its intake record still answers.
    const session = this.getSession(sessionId);
    const message = session?._outbox.find(
      (entry) =>
        entry.routeCMatrixDelivery?.source_user_event_id === serverEventId &&
        entry.routeCMatrixDelivery?.matrix_room_id === matrixRoomId
    );
    if (message?.state !== "dispatching") {
      return cancelRouteCHost2IntakeForMatrixEvent({
        hostSessionId: sessionId,
        matrixRoomId,
        serverEventId,
      });
    }
    const adapter = this.getAdapter(session.provider || session.adapterId || "claude");
    let withdrawal = null;
    if (typeof adapter?.cancelPendingMessage === "function") {
      try {
        withdrawal = await adapter.cancelPendingMessage(session, message.id);
      } catch {
        // The provider no longer holds it as pending (already sent): not withdrawn.
        withdrawal = null;
      }
    }
    const withdrawn =
      withdrawal?.status === "pending_message_cancelled" && message.state === "dispatching";
    const cancellation = cancelRouteCHost2IntakeForMatrixEvent({
      hostSessionId: session.id,
      matrixRoomId,
      serverEventId,
      providerWithdrawConfirmed: withdrawn,
    });
    if (withdrawn && cancellation.status === 200) {
      message.routeCMatrixDelivery.host2_intake_proof =
        cancellation.body?.proof || message.routeCMatrixDelivery.host2_intake_proof;
      this.markOutboxMessageCanceled(session, message);
      this.emitDeliveryStateNotice(session);
      this.drainOutbox(session);
    }
    return cancellation;
  }

  async reconcileCallbackAcceptance(sessionId, payload) {
    const session = this.requireSession(sessionId);
    if (session._deliveryState !== "ready" || typeof session.reconcileCallbackAcceptance !== "function") {
      return { status: "unknown", reason: "provider_replay_unavailable" };
    }
    return session.reconcileCallbackAcceptance(payload.providerText);
  }

  async reconcileProviderMessageCancellation(sessionId, payload) {
    const session = this.requireSession(sessionId);
    const adapter = this.getAdapter(session.provider || session.adapterId || "claude");
    if (typeof adapter?.reconcilePendingMessageCancellation !== "function") {
      return {
        status: "provider_acceptance_unknown",
        message_id: payload?.messageId || null,
        reason: "provider_cancellation_reconciliation_unsupported",
      };
    }
    return adapter.reconcilePendingMessageCancellation(session, payload);
  }

  // P647 Q2 C (Owner 2026-11-23): Codex's own slash commands exist only in Codex's terminal app; the app-server
  // Oysterun uses has none (only /compact maps to thread/compact/start). Sent to the model they were answered by
  // guesswork (/status: "Ready. No task is currently running."). They are not sent; the Chat says so.
  handleCodexTerminalOnlySlashCommand(
    session,
    userId,
    nickname,
    text,
    commandName,
    { messageId = null, routeCMatrixDelivery = null } = {}
  ) {
    const normalizedText = typeof text === "string" ? text.trim() : "";
    const command = `/${String(commandName).toLowerCase()}`;
    const delivery = this.normalizeRouteCMatrixDelivery(routeCMatrixDelivery);
    const message = {
      id: messageId || randomUUID(),
      sequence: session._nextOutboxSequence++,
      userId,
      nickname,
      rawText: normalizedText,
      isSlashCommand: true,
      slashCommandName: String(commandName).toLowerCase(),
      attributedText: `[${nickname}]: ${normalizedText}`,
      providerText: null,
      state: "completed",
      createdAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      canceledAt: null,
      error: null,
      ambiguityReason: null,
      routeCMatrixDelivery: delivery,
      providerRuntimeEventIndex: 0,
      providerTurnId: null,
      providerTurnIdKind: null,
      localCommand: true,
      providerDeliverySuppressed: true,
    };
    session._outbox.push(message);
    this.emitOutboxMessageEvent(session, message);
    if (delivery) {
      const marker = "p647_codex_terminal_only_slash_command_outcome_v1";
      const outcomeDelivery = {
        ...delivery,
        target_user_event_id: delivery.source_user_event_id,
        semantic_type: "control.outcome",
        semantic_contract: marker,
        provider_delivery_claimed: false,
        provider_delivery_permitted: false,
        provider_delivery_attempted: false,
        provider_delivery_blocked_reason: "codex_terminal_only_slash_command",
        provider_delivery_state: "local_command_intercepted",
      };
      const hash = this.routeCStableHash(`${session.id}:${message.id}:${normalizedText}`).slice(0, 32);
      this.emit(
        "runtimeEvent",
        session.agentId,
        this.decorateEvent(session, {
          type: "control.outcome",
          semantic_type: "control.outcome",
          provider: "codex",
          subtype: "codex_terminal_only_slash_command",
          semantic_body:
            `Codex in Oysterun does not support ${command}: it works only in Codex's own terminal app. ` +
            "It was not sent to Codex.",
          control_kind: "command",
          control_family: "provider_request",
          control_origin: "host",
          control_outcome: "rejected",
          outcome: "rejected",
          actor: "host",
          control_request_id: `routec_local_codex_terminal_command_${hash}`,
          control_outcome_id: `routec_local_codex_terminal_command_outcome_${hash}`,
          target_id: delivery.source_user_event_id || message.id,
          target_event_id: delivery.source_user_event_id,
          target_user_event_id: delivery.source_user_event_id,
          target_session_id: session.id,
          source_id: "oysterun-host",
          source_label: marker,
          semantic_contract: marker,
          durable: true,
          replay_policy: "always",
          provider_delivery_attempted: false,
          normal_message_user_sent: false,
          provider_received_event: false,
          provider_started_event: false,
          provider_started_for_target_event: false,
          routec_matrix_delivery: outcomeDelivery,
          payload: { command_name: message.slashCommandName, local_command: true, provider_delivery_suppressed: true },
        })
      );
    }
    this.emitDeliveryStateNotice(session);
    return message;
  }

  handleOysterunProviderSkillInstallSlashCommand(
    session,
    userId,
    nickname,
    text,
    { messageId = null, routeCMatrixDelivery = null } = {}
  ) {
    const normalizedText = typeof text === "string" ? text.trim() : "";
    const overwrite = /(?:^|\s)(--overwrite|overwrite|--update|update)(?:\s|$)/i.test(
      normalizedText
    );
    const delivery = this.normalizeRouteCMatrixDelivery(routeCMatrixDelivery);
    if (delivery) {
      delivery.provider_delivery_claimed = false;
      delivery.provider_delivery_permitted = false;
      delivery.provider_delivery_attempted = false;
      delivery.provider_delivery_blocked_reason =
        "local_oysterun_skill_install_command";
      delivery.provider_delivery_state = "local_command_intercepted";
    }
    let result;
    let state = "completed";
    let error = null;
    try {
      result = this.installOysterunProviderSkillSet({
        cwd: session.cwd,
        provider: session.provider || session.adapterId || "claude",
        overwrite,
      });
    } catch (err) {
      state = "failed";
      error = err.message || String(err);
      result = {
        contract: OYSTERUN_PROVIDER_SKILL_COPY_CONTRACT,
        provider: session.provider || session.adapterId || "claude",
        installed_now: false,
        skipped: false,
        reason: err.reason || "oysterun_skill_install_failed",
      };
    }
    const message = {
      id: messageId || randomUUID(),
      sequence: session._nextOutboxSequence++,
      userId,
      nickname,
      rawText: normalizedText,
      isSlashCommand: true,
      slashCommandName: "install_oysterun_skill",
      attributedText: `[${nickname}]: ${normalizedText}`,
      providerText: null,
      state,
      createdAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      canceledAt: null,
      error,
      ambiguityReason: null,
      routeCMatrixDelivery: delivery,
      providerRuntimeEventIndex: 0,
      providerTurnId: null,
      providerTurnIdKind: null,
      localCommand: true,
      providerDeliverySuppressed: true,
      oysterunProviderSkillInstall: {
        contract: OYSTERUN_PROVIDER_SKILL_COPY_CONTRACT,
        provider: result.provider,
        target_root: result.target_root || null,
        skill_set_target: result.skill_set_target || null,
        installed_now: result.installed_now === true,
        skipped: result.skipped === true,
        reason: result.reason,
        file_count: Array.isArray(result.copied) ? result.copied.length : 0,
      },
    };
    const outcome = state === "completed" ? "accepted" : "failed";
    const localOutcomeMarker =
      "p181_visible_composer_local_command_provider_suppression_outcome_v1";
    const controlRequestId = `routec_local_oysterun_skill_install_${this.routeCStableHash(
      `${session.id}:${message.id}:${normalizedText}`
    ).slice(0, 32)}`;
    const controlOutcomeId = `routec_local_oysterun_skill_install_outcome_${this.routeCStableHash(
      `${session.id}:${message.id}:${normalizedText}:${outcome}`
    ).slice(0, 32)}`;
    const semanticBody = formatOysterunProviderSkillInstallOutcomeBody({
      state,
      reason: message.oysterunProviderSkillInstall.reason,
      error,
    });
    const localOutcomeDelivery = delivery
      ? {
          ...delivery,
          target_user_event_id: delivery.source_user_event_id,
          semantic_type: "control.outcome",
          semantic_contract: localOutcomeMarker,
          provider_delivery_claimed: false,
          provider_delivery_permitted: false,
          provider_delivery_attempted: false,
          provider_delivery_blocked_reason:
            "local_oysterun_skill_install_command",
          provider_delivery_state: "local_command_intercepted",
        }
      : null;
    session._outbox.push(message);
    this.emitOutboxMessageEvent(session, message);
    if (localOutcomeDelivery) {
      this.emit(
        "runtimeEvent",
        session.agentId,
        this.decorateEvent(session, {
          type: "control.outcome",
          semantic_type: "control.outcome",
          provider: session.provider || session.adapterId || "claude",
          subtype: "local_oysterun_skill_install",
          semantic_body: semanticBody,
          control_kind: "command",
          control_family: "provider_request",
          control_origin: "host",
          control_outcome: outcome,
          outcome,
          actor: "host",
          control_request_id: controlRequestId,
          control_outcome_id: controlOutcomeId,
          target_id: delivery.source_user_event_id || message.id,
          target_event_id: delivery.source_user_event_id,
          target_user_event_id: delivery.source_user_event_id,
          target_session_id: session.id,
          source_id: "oysterun-host",
          source_label: localOutcomeMarker,
          semantic_contract: localOutcomeMarker,
          durable: true,
          replay_policy: "always",
          provider_delivery_attempted: false,
          normal_message_user_sent: false,
          provider_received_event: false,
          provider_started_event: false,
          provider_started_for_target_event: false,
          routec_matrix_delivery: localOutcomeDelivery,
          payload: {
            ...message.oysterunProviderSkillInstall,
            command_name: "install_oysterun_skill",
            local_command: true,
            provider_delivery_suppressed: true,
            provider_delivery_attempted: false,
            normal_message_user_sent: false,
            browser_visible_outcome_marker: localOutcomeMarker,
          },
        })
      );
    }
    this.emit(
      "runtimeEvent",
      session.agentId,
      this.decorateEvent(session, {
        type: "session.notice",
        provider: session.provider || "claude",
        subtype: "provider_skill.install",
        payload: message.oysterunProviderSkillInstall,
        semantic_body: semanticBody,
        replay_policy: "latest_state_only",
      })
    );
    this.emitDeliveryStateNotice(session);
    return message;
  }

  retryOutboxMessage(sessionId, messageId) {
    const session = this.requireSession(sessionId);
    const message = this.getOutboxMessage(session, messageId);
    if (!message) {
      throw Object.assign(new Error(`Outbox message ${messageId} not found`), {
        code: "outbox_message_not_found",
      });
    }
    if (!this.canRetryOutboxMessage(session, message)) {
      throw Object.assign(
        new Error("This message can no longer be retried; send it again as a new message."),
        { code: "outbox_message_not_retryable" }
      );
    }
    this.clearClaimedProviderTurnNoOutputTimer(session, message.id);
    session._activeOutboxMessageId = null;
    session._activeOutboxProgressSeen = false;
    session._activeOutboxProviderVisibleEventSeen = false;
    session._activeOutboxToolProgressSeen = false;
    message.state = "queued";
    message.error = null;
    message.ambiguityReason = null;
    message.completedAt = null;
    this.emitOutboxMessageEvent(session, message);
    this.emitDeliveryStateNotice(session);
    this.drainOutbox(session);
    return message;
  }

  skipOutboxMessage(sessionId, messageId) {
    const session = this.requireSession(sessionId);
    const message = this.getOutboxMessage(session, messageId);
    if (!message) {
      throw Object.assign(new Error(`Outbox message ${messageId} not found`), {
        code: "outbox_message_not_found",
      });
    }
    if (!this.canSkipOutboxMessage(session, message)) {
      throw Object.assign(new Error("This message can no longer be skipped."), {
        code: "outbox_message_not_skippable",
      });
    }
    this.clearClaimedProviderTurnNoOutputTimer(session, message.id);
    session._activeOutboxMessageId = null;
    session._activeOutboxProgressSeen = false;
    session._activeOutboxProviderVisibleEventSeen = false;
    session._activeOutboxToolProgressSeen = false;
    message.state = "canceled";
    message.canceledAt = new Date().toISOString();
    this.emitOutboxMessageEvent(session, message);
    this.emitDeliveryStateNotice(session);
    this.drainOutbox(session);
    return message;
  }

  canDrainOutbox(session) {
    if (session._stopping === true || session._claudeHandoffPending) return false;
    const providerId = session.provider || session.adapterId || "claude";
    const allowFreshClaudeStartupDispatch =
      providerId === "claude" &&
      session._deliveryState === "starting" &&
      !session.providerResumeId;
    const allowClaudeInterruptRespawnDispatch =
      providerId === "claude" &&
      session._deliveryState === "restarting" &&
      session.alive === true;
    return (
      session.alive === true &&
      (session._deliveryState === "ready" ||
        allowFreshClaudeStartupDispatch ||
        allowClaudeInterruptRespawnDispatch) &&
      !session._activeOutboxMessageId &&
      // P516: a requested model switch holds the next message until it settles.
      !modelSwitchHoldsNextMessage(session) &&
      // P388: only an active Claude model cycle holds the next message back.
      !(typeof session.blocksNextMessage === "function" && session.blocksNextMessage() === true)
    );
  }

  claimRouteCMatrixDeliveryForDispatch(session, message) {
    const delivery = message.routeCMatrixDelivery || null;
    if (!delivery) {
      return {
        claimed: true,
        status: "no_routec_matrix_delivery",
        proof: null,
      };
    }
    const providerId =
      delivery.provider_id || session.provider || session.adapterId || null;
    const claim = claimRouteCHost2IntakeForProviderDelivery({
      hostSessionId: delivery.host_session_id,
      matrixRoomId: delivery.matrix_room_id,
      serverEventId: delivery.source_user_event_id,
      providerId,
    });
    delivery.host2_intake_proof = claim.proof || null;
    delivery.provider_id = providerId;
    delivery.provider_delivery_state = claim.status;
    delivery.provider_delivery_claimed = claim.claimed === true;
    delivery.provider_delivery_permitted = claim.claimed === true;
    delivery.provider_delivery_attempted = claim.claimed === true;
    delivery.provider_delivery_claim_id =
      claim.claimed === true ? claim.claim_id : null;
    delivery.provider_delivery_blocked_reason =
      claim.claimed === true ? null : claim.status;
    if (claim.claimed === true) {
      this.resolveOutboxProviderTurnId(session, message, delivery);
    }
    return claim;
  }

  // P516: switch the live Session's model at the next turn boundary.
  requestModelSwitch(sessionId, request = {}) {
    const session = this.requireSession(sessionId);
    return requestModelSwitch(this, session, request, {
      config: readConfig(),
    });
  }

  cancelModelSwitch(sessionId) {
    return cancelModelSwitch(this, this.requireSession(sessionId));
  }

  getModelSwitch(sessionId) {
    return serializeModelSwitch(this.requireSession(sessionId));
  }

  applyModelSwitchAtBoundary(session) {
    return applyModelSwitchAtBoundary(this, session);
  }

  // The notice goes through the Session's own event path, so the history
  // record and every subscribed client follow the confirmed model.
  emitModelSwitchNotice(session, subtype) {
    session.emit("event", {
      type: "session.notice",
      subtype,
      provider: session.provider,
      model_switch: serializeModelSwitch(session),
    });
  }

  async withSchedulerProviderRun(operation) {
    while (this.providerUpdateFinished) await this.providerUpdateFinished;
    this.activeSchedulerProviderRuns++;
    try {
      return await operation();
    } finally {
      this.activeSchedulerProviderRuns--;
    }
  }

  // Acquire synchronously with the idle check. Starts wait at the spawn boundary
  // and existing Sessions retain their normal outbox ordering.
  async withIdleProviderSessions(operation) {
    for (const session of this.sessions.values()) {
      if (session.alive === false) continue;
      if (isSettledNonRunnableSession(session, this.desiredOpenRestoreOutcomes.get(session.id))) continue;
      if (session.alive !== true || !session._ready || session._hostReplacingRuntime ||
          session._claudeHandoffPending || session._deliveryState === "interrupting" ||
          session.modelSwitch?.state === "applying" || session._stopping || session.activeTurnId || session.activeChildTurnCount?.() > 0) return false;
      const controls = typeof session.getPendingControlRequests === "function"
        ? session.getPendingControlRequests()
        : session.capabilities?.permissionResponses === false ? [] : null;
      const work = this.getClaudeBackgroundWork(session.id);
      if (!Array.isArray(controls) || controls.length || work?.replying || work?.still_working ||
          this.buildRouteCProviderLifecycle(session).active) return false;
    }
    if (this.providerUpdateFinished || this.activeSchedulerProviderRuns > 0) return false;
    let release;
    this.providerUpdateFinished = new Promise(resolve => { release = resolve; });
    try { await operation(); }
    finally {
      this.providerUpdateFinished = null;
      release();
      for (const session of this.sessions.values()) this.drainOutbox(session);
    }
    return true;
  }

  drainOutbox(session) {
    if (this.providerUpdateFinished) return;
    if (session._claudeHandoffPending) return;
    if (this.applyModelSwitchAtBoundary(session)) return;
    // P388: commit and start completion fan-out, with a 5s local hand-off ceiling.
    if (
      typeof session.canHandOffForNextMessage === "function" &&
      session.canHandOffForNextMessage() === true &&
      this.getNextQueuedOutboxMessage(session)
    ) {
      const handoff = { effects: [] };
      session._claudeHandoffPending = handoff;
      let timer;
      const deadline = new Promise(resolve => { timer = setTimeout(resolve, 5000); });
      session.handOffForNextMessage();
      const completion = Promise.resolve().then(() => this.completeClaudeHandOff?.(session, handoff))
        .catch((error) => console.warn(`[p388] hand-off completion failed: ${error.message || error}`));
      // A timeout releases only the prompt; delivery continues in the background.
      Promise.race([completion, deadline])
        .finally(() => {
          clearTimeout(timer);
          if (session._claudeHandoffPending === handoff) session._claudeHandoffPending = null;
          this.drainOutbox(session);
        });
      return;
    }
    if (!this.canDrainOutbox(session)) return;
    const message = this.getNextQueuedOutboxMessage(session);
    if (!message) return;

    const adapter = this.getAdapter(
      session.provider || session.adapterId || "claude"
    );
    message.state = "dispatching";
    message.error = null;
    message.ambiguityReason = null;
    message.providerRuntimeEventIndex = 0;
    message.claimedClaudeProviderVisibleEventSeen = false;
    message.claimedClaudeToolProgressSeen = false;
    message.claimedClaudeFinalEventSeen = false;
    message.providerAssistantMessageSeen = false;
    message.providerTerminalNoOutputFailureEmitted = false;
    message.providerTerminalFailureClassification = null;
    message.providerLastAgentMessagePresent = false;
    session._activeOutboxMessageId = message.id;
    session._activeOutboxProgressSeen = false;
    session._activeOutboxProviderVisibleEventSeen = false;
    session._activeOutboxToolProgressSeen = false;
    this.emitOutboxMessageEvent(session, message);
    this.emitDeliveryStateNotice(session);

    try {
      const routeCClaim = this.claimRouteCMatrixDeliveryForDispatch(
        session,
        message
      );
      if (!routeCClaim.claimed) {
        session._activeOutboxMessageId = null;
        session._activeOutboxProgressSeen = false;
        session._activeOutboxProviderVisibleEventSeen = false;
        session._activeOutboxToolProgressSeen = false;
        if (
          routeCClaim.status ===
          "host2_queued_canceled_before_provider_delivery"
        ) {
          message.state = "canceled";
          message.canceledAt = new Date().toISOString();
          message.error = null;
        } else {
          message.state = "failed";
          message.error =
            routeCClaim.status ||
            "Route C Matrix provider delivery claim failed";
        }
        this.emitOutboxMessageEvent(session, message);
        this.emitDeliveryStateNotice(session);
        this.drainOutbox(session);
        return;
      }
      this.armClaimedClaudeNoOutputTimer(session, message);
      adapter.sendMessage(session, {
        messageId: message.id,
        userId: message.userId,
        nickname: message.nickname,
        text: message.providerText,
        rawText: message.rawText,
        isSlashCommand: message.isSlashCommand,
        slashCommandName: message.slashCommandName,
        reconcileProviderAcceptance:
          message.routeCMatrixDelivery?.delivery_kind === "callback_result" &&
          message.routeCMatrixDelivery?.session_correlation?.reconcile_provider_acceptance === true,
        providerTurnId: message.providerTurnId,
      });
      this.emit(
        "runtimeEvent",
        session.agentId,
        this.decorateEvent(session, {
          type: "message.user",
          provider: null,
          user_id: message.userId,
          nickname: message.nickname,
          text: message.rawText,
          message_id: message.id,
          created_at: message.createdAt,
          message_type: "message",
          text_entities: [],
          media: [],
          delivery_state: this.canonicalDeliveryStateForMessageState(
            message.state
          ),
        })
      );
    } catch (err) {
      this.clearClaimedProviderTurnNoOutputTimer(session, message.id);
      session._activeOutboxMessageId = null;
      session._activeOutboxProgressSeen = false;
      session._activeOutboxProviderVisibleEventSeen = false;
      session._activeOutboxToolProgressSeen = false;
      message.state = "failed";
      message.error = err.message || String(err);
      message.completedAt = new Date().toISOString();
      if (message.routeCMatrixDelivery) {
        const delivery = message.routeCMatrixDelivery;
        delivery.provider_delivery_state = "provider_delivery_failed_before_start";
        delivery.provider_delivery_failure_reason =
          "provider_delivery_failed_before_start";
        delivery.provider_delivery_blocked_reason =
          "provider_delivery_failed_before_start";
        delivery.provider_delivery_permitted = false;
        delivery.provider_started_for_target_event = false;
        const proof = recordRouteCProviderDeliveryFailure({
          hostSessionId: delivery.host_session_id,
          matrixRoomId: delivery.matrix_room_id,
          serverEventId: delivery.source_user_event_id,
          providerId:
            delivery.provider_id || session.provider || session.adapterId || null,
          error: message.error,
        });
        if (proof) delivery.host2_intake_proof = proof;
      }
      this.emitOutboxMessageEvent(session, message);
      this.emit(
        "runtimeEvent",
        session.agentId,
        this.decorateEvent(session, {
          type: "runtime.error",
          provider: session.provider,
          error: message.error,
        })
      );
      this.emitDeliveryStateNotice(session);
      this.drainOutbox(session);
    }
  }

  noteOutboxProgress(session, event) {
    if (event?.provider_thread_scope === "child") return;
    const activeMessage = this.getActiveOutboxMessage(session);
    const claimedClaudeMessage = this.findClaimedClaudeOutboxMessageForEvent(
      session,
      event,
      activeMessage
    );
    if (!activeMessage && !claimedClaudeMessage) return;

    if (this.isClaimedClaudeCompletionSatisfyingEvent(event)) {
      if (activeMessage) {
        session._activeOutboxProviderVisibleEventSeen = true;
        if (this.isAssistantMessageRuntimeEvent(event)) {
          activeMessage.providerAssistantMessageSeen = true;
          activeMessage.providerLastAgentMessagePresent = true;
        }
      }
      if (claimedClaudeMessage) {
        claimedClaudeMessage.claimedClaudeProviderVisibleEventSeen = true;
        if (this.isAssistantMessageRuntimeEvent(event)) {
          claimedClaudeMessage.providerAssistantMessageSeen = true;
          claimedClaudeMessage.providerLastAgentMessagePresent = true;
        }
        claimedClaudeMessage.claimedClaudeFinalEventSeen = true;
        session._claimedProviderTurnNoOutputFinalEventSeen = true;
        this.clearClaimedProviderTurnNoOutputTimer(
          session,
          claimedClaudeMessage.id,
          {
            resetState: false,
          }
        );
      }
    }
    if (this.isToolProgressOutboxEvent(event)) {
      if (activeMessage) {
        session._activeOutboxToolProgressSeen = true;
      }
      if (claimedClaudeMessage) {
        claimedClaudeMessage.claimedClaudeToolProgressSeen = true;
        claimedClaudeMessage.claimedClaudeFinalEventSeen = false;
        session._claimedProviderTurnNoOutputToolProgressSeen = true;
        session._claimedProviderTurnNoOutputFinalEventSeen = false;
        if (
          session._claimedProviderTurnNoOutputMessageId !==
            claimedClaudeMessage.id ||
          !session._claimedProviderTurnNoOutputTimer
        ) {
          this.armClaimedClaudeNoOutputTimer(session, claimedClaudeMessage, {
            preserveProgress: true,
          });
        }
      }
    }

    if (!activeMessage) return;

    if (event.type === "session.notice" && event.subtype === "turn.started") {
      activeMessage.state = "running";
      if (activeMessage.routeCMatrixDelivery) {
        const delivery = activeMessage.routeCMatrixDelivery;
        const eventProviderTurnId =
          typeof event.payload?.turn?.id === "string" &&
          event.payload.turn.id.trim()
            ? event.payload.turn.id.trim()
            : null;
        const eventProviderTurnIdKind = eventProviderTurnId
          ? "provider_reported_turn_id"
          : null;
        const existingProviderTurnIdKind =
          delivery.provider_turn_id_kind ||
          activeMessage.providerTurnIdKind ||
          null;
        const canonicalProviderTurnId =
          existingProviderTurnIdKind === "host_generated_provider_turn_id"
            ? null
            : delivery.provider_turn_id || activeMessage.providerTurnId || null;
        const providerTurnResolution =
          eventProviderTurnId &&
          canonicalProviderTurnId &&
          eventProviderTurnId !== canonicalProviderTurnId
            ? {
                providerTurnId: eventProviderTurnId,
                providerTurnIdKind:
                  eventProviderTurnIdKind || "provider_reported_turn_id",
              }
            : this.resolveOutboxProviderTurnId(
                session,
                activeMessage,
                delivery,
                {
                  eventProviderTurnId,
                  eventProviderTurnIdKind,
                }
              );
        const { providerTurnId, providerTurnIdKind } = providerTurnResolution;
        const providerId = delivery.provider_id || session.provider || null;
        const hostDeliveryClaimId =
          delivery.provider_delivery_claim_id || activeMessage.id;
        if (providerTurnId) {
          try {
            delivery.host2_intake_proof =
              markRouteCHost2IntakeAgentTurnStarted({
                hostSessionId: delivery.host_session_id,
                matrixRoomId: delivery.matrix_room_id,
                serverEventId: delivery.source_user_event_id,
                providerId,
                providerTurnId,
                providerTurnIdKind,
              });
          } catch (err) {
            const errorCode =
              typeof err?.code === "string" && err.code
                ? err.code
                : "routec_host2_turn_started_correlation_failed";
            const errorMessage = err?.message || String(err);
            delivery.provider_delivery_state =
              "routec_host2_turn_started_correlation_failed";
            delivery.provider_delivery_blocked_reason = errorCode;
            delivery.provider_delivery_error = errorMessage;
            activeMessage.state = "ambiguous";
            activeMessage.error = errorMessage;
            activeMessage.ambiguityReason = errorCode;
            this.emitOutboxMessageEvent(session, activeMessage);
            this.emitDeliveryStateNotice(session);
            this.emit(
              "runtimeEvent",
              session.agentId,
              this.decorateEvent(session, {
                type: "runtime.error",
                provider: session.provider,
                error: {
                  code: errorCode,
                  message: errorMessage,
                },
                context: {
                  phase: "routec_host2_turn_started_correlation",
                  source_user_event_id: delivery.source_user_event_id,
                  provider_delivery_claim_id: hostDeliveryClaimId,
                  owning_message_remains_blocking: true,
                  host_process_continues: true,
                },
                routec_matrix_delivery: delivery,
              })
            );
            return;
          }
        } else {
          delivery.diagnostic_host_delivery_claim_id = hostDeliveryClaimId;
          delivery.diagnostic_host_delivery_claim_id_kind =
            "host_delivery_claim_id";
          delivery.provider_turn_id = null;
          delivery.provider_turn_id_kind = null;
          delivery.host2_intake_start_blocked_reason =
            "provider_reported_turn_id_missing";
        }
        event.routec_matrix_delivery = {
          ...delivery,
          outbox_message_id: activeMessage.id,
          provider_id: providerId,
          provider_turn_id: providerTurnId,
          provider_turn_id_kind: providerTurnId
            ? providerTurnIdKind
            : null,
          semantic_type: "session_lifecycle",
        };
        if (providerTurnId) {
          event.provider_turn_id = providerTurnId;
          event.provider_turn_id_kind = providerTurnIdKind;
        }
      }
      session._activeOutboxProgressSeen = true;
      this.emitOutboxMessageEvent(session, activeMessage);
      this.emitDeliveryStateNotice(session);
      return;
    }

    if (
      this.isClaimedClaudeProviderCompletionEvent(event) &&
      activeMessage.routeCMatrixDelivery
    ) {
      const delivery = activeMessage.routeCMatrixDelivery;
      const providerId = delivery.provider_id || session.provider || null;
      const hostDeliveryClaimId =
        delivery.provider_delivery_claim_id || activeMessage.id;
      const eventProviderTurnId =
        typeof event.provider_turn_id === "string" &&
        event.provider_turn_id.trim()
          ? event.provider_turn_id.trim()
          : typeof event.turn_id === "string" && event.turn_id.trim()
          ? event.turn_id.trim()
          : typeof event.turnId === "string" && event.turnId.trim()
          ? event.turnId.trim()
          : typeof event.provider_completion_turn_id === "string" &&
            event.provider_completion_turn_id.trim()
          ? event.provider_completion_turn_id.trim()
          : typeof event.target_turn_id === "string" &&
            event.target_turn_id.trim()
          ? event.target_turn_id.trim()
          : null;
      const providerTurnId =
        this.resolveOutboxProviderTurnId(session, activeMessage, delivery, {
          eventProviderTurnId,
          eventProviderTurnIdKind: event.provider_turn_id_kind,
        }).providerTurnId;
      if (!providerTurnId) {
        delivery.diagnostic_host_delivery_claim_id = hostDeliveryClaimId;
        delivery.diagnostic_host_delivery_claim_id_kind =
          "host_delivery_claim_id";
      }
      event.routec_matrix_delivery = {
        ...delivery,
        outbox_message_id: activeMessage.id,
        provider_id: providerId,
        provider_turn_id: providerTurnId,
        provider_turn_id_kind: providerTurnId
          ? delivery.provider_turn_id_kind
          : null,
        provider_runtime_event_index: null,
        semantic_type: "session_lifecycle",
      };
      if (providerTurnId) {
        event.provider_turn_id = event.provider_turn_id || providerTurnId;
        event.provider_turn_id_kind =
          event.provider_turn_id_kind || delivery.provider_turn_id_kind;
      }
      return;
    }

    if (
      event.type === "message.assistant" ||
      event.type === "message.thinking" ||
      event.type === "tool.call" ||
      event.type === "tool.output" ||
      event.type === "tool.result" ||
      event.type === "control.request" ||
      event.type === "control.outcome" ||
      event.type === "runtime.error" ||
      event.type === "session.lifecycle" ||
      event.type === "session.ready" ||
      event.type === "session.exit" ||
      event.type === "routec.semantic.absence" ||
      event.type === "stderr" ||
      (typeof event.semantic_type === "string" && event.semantic_type.trim())
    ) {
      // P576: a provider that refused to start the turn reports why; the row belongs to this message's Chat, but it is
      // not turn progress (the message did not run), so P238/P098 accounting is unchanged.
      const providerStartRefused =
        event.type === "runtime.error" && event.provider_start_refused === true;
      if (activeMessage.state !== "running" && !providerStartRefused) {
        activeMessage.state = "running";
        this.emitOutboxMessageEvent(session, activeMessage);
        this.emitDeliveryStateNotice(session);
      }
      if (activeMessage.routeCMatrixDelivery) {
        const delivery = activeMessage.routeCMatrixDelivery;
        const providerId = delivery.provider_id || session.provider || null;
        const providerRuntimeSemanticType =
          this.routeCProviderRuntimeSemanticTypeForOutboxIndex(event);
        const providerRuntimeEventIndex = providerRuntimeSemanticType
          ? (activeMessage.providerRuntimeEventIndex || 0) + 1
          : null;
        if (providerRuntimeEventIndex !== null) {
          activeMessage.providerRuntimeEventIndex = providerRuntimeEventIndex;
        }
        const hostDeliveryClaimId =
          delivery.provider_delivery_claim_id || activeMessage.id;
        const eventProviderTurnId =
          typeof event.provider_turn_id === "string" &&
          event.provider_turn_id.trim()
            ? event.provider_turn_id.trim()
            : typeof event.turn_id === "string" && event.turn_id.trim()
            ? event.turn_id.trim()
            : typeof event.turnId === "string" && event.turnId.trim()
            ? event.turnId.trim()
            : typeof event.provider_completion_turn_id === "string" &&
              event.provider_completion_turn_id.trim()
            ? event.provider_completion_turn_id.trim()
            : typeof event.target_turn_id === "string" &&
              event.target_turn_id.trim()
            ? event.target_turn_id.trim()
            : null;
        const providerTurnId =
          this.resolveOutboxProviderTurnId(session, activeMessage, delivery, {
            eventProviderTurnId,
            eventProviderTurnIdKind: event.provider_turn_id_kind,
          }).providerTurnId;
        if (!providerTurnId) {
          delivery.diagnostic_host_delivery_claim_id = hostDeliveryClaimId;
          delivery.diagnostic_host_delivery_claim_id_kind =
            "host_delivery_claim_id";
        }
        event.routec_matrix_delivery = {
          ...delivery,
          outbox_message_id: activeMessage.id,
          provider_id: providerId,
          provider_turn_id: providerTurnId,
          provider_turn_id_kind: providerTurnId
            ? delivery.provider_turn_id_kind
            : null,
          provider_runtime_event_index: providerRuntimeEventIndex,
          semantic_type: providerRuntimeSemanticType || delivery.semantic_type,
        };
        if (providerTurnId) {
          event.provider_turn_id = event.provider_turn_id || providerTurnId;
          event.provider_turn_id_kind =
            event.provider_turn_id_kind || delivery.provider_turn_id_kind;
        }
        if (providerRuntimeEventIndex !== null) {
          event.provider_runtime_event_index =
            event.provider_runtime_event_index || providerRuntimeEventIndex;
        }
      }
      if (!providerStartRefused) session._activeOutboxProgressSeen = true;
    }
  }

  setActiveOutboxMessageState(session, nextState, extra = {}) {
    const activeMessage = this.getActiveOutboxMessage(session);
    if (!activeMessage) return;
    if (
      nextState === "completed" &&
      this.isClaimedClaudeRouteCOutboxMessage(session, activeMessage) &&
      this.hasClaimedClaudeFinalCompletionEvent(session, activeMessage) !== true
    ) {
      this.emitClaimedClaudeNoOutputDiagnostic(session, activeMessage, {
        reason: this.claimedClaudeCompletedNoFinalReason(session, activeMessage),
      });
      return;
    }
    activeMessage.state = nextState;
    activeMessage.error = extra.error || null;
    activeMessage.ambiguityReason = extra.ambiguityReason || null;
    if (
      nextState === "completed" ||
      nextState === "failed" ||
      nextState === "interrupted"
    ) {
      activeMessage.completedAt = new Date().toISOString();
    }
    if (nextState === "canceled") {
      activeMessage.canceledAt = new Date().toISOString();
    }
    const keepBlockingActive =
      nextState === "ambiguous" || nextState === "stalled";
    if (!keepBlockingActive) {
      session._activeOutboxMessageId = null;
      session._activeOutboxProgressSeen = false;
      session._activeOutboxProviderVisibleEventSeen = false;
      session._activeOutboxToolProgressSeen = false;
      this.clearClaimedProviderTurnNoOutputTimer(session, activeMessage.id);
    }
    this.emitOutboxMessageEvent(session, activeMessage);
    this.emitDeliveryStateNotice(session);
    if (!keepBlockingActive) {
      this.drainOutbox(session);
    }
  }

  handleOutboxRuntimeEvent(session, event) {
    if (event.type === "session.ready") {
      session._deliveryState = "ready";
      this.emitDeliveryStateNotice(session);
      this.drainOutbox(session);
      return;
    }

    // P360 R2 (hand-off): a background task's report folded into a held prompt's turn names the prompts that
    // started the reported tasks (durable Matrix tool rows), so Telegram routes the report by them.
    if (event?.claude_background_continuation === true && Array.isArray(event.claude_task_tool_use_ids) &&
        event.claude_task_tool_use_ids.length && typeof this.resolveClaudeTaskSources === "function") {
      const sources = this.resolveClaudeTaskSources(session, event.claude_task_tool_use_ids);
      if (sources.length) event.claude_task_source_user_event_ids = sources;
    }

    // P348 R2: a turn Claude started by itself never touches the outbox; it is written to the same Chat.
    if (event?.claude_initiated === true) {
      this.attachClaudeInitiatedDelivery(session, event);
      if (event.type === "turn.completed") {
        // P348 R4.1: a Stop accepted for Claude's own turn leaves delivery "interrupting"; no user turn
        // completion will release it.
        if (session._deliveryState === "interrupting" && !this.getActiveOutboxMessage(session)) {
          session._deliveryState = "ready";
          this.emitDeliveryStateNotice(session);
        }
        this.drainOutbox(session);
      }
      return;
    }
    // P348 R3.4: the background task list decides whether the next message may go out.
    if (event.type === "session.notice" && event.subtype === "claude.background_work") {
      this.drainOutbox(session);
      return;
    }

    if (
      event.type === "session.notice" &&
      event.subtype === "interrupt.requested"
    ) {
      session._deliveryState = "interrupting";
      this.emitDeliveryStateNotice(session);
      return;
    }

    if (
      event.type === "session.notice" &&
      event.subtype === "interrupt.resuming"
    ) {
      session._deliveryState = "restarting";
      this.emitDeliveryStateNotice(session);
      return;
    }

    if (
      event.type === "session.notice" &&
      event.subtype === "interrupt.respawned"
    ) {
      this.emitDeliveryStateNotice(session);
      this.drainOutbox(session);
      return;
    }

    if (event.type === "runtime.error") {
      const activeMessage = this.getActiveOutboxMessage(session);
      const authFailure = this.markProviderRuntimeAuthFailure(
        session,
        activeMessage,
        event
      );
      if (authFailure) {
        this.clearClaimedProviderTurnNoOutputTimer(session, activeMessage.id);
        this.setActiveOutboxMessageState(session, "failed", {
          error: authFailure.message,
          ambiguityReason: authFailure.failureClassification,
        });
        return;
      }
    }

    this.noteOutboxProgress(session, event);

    if (this.isClaimedClaudeProviderCompletionEvent(event)) {
      const activeMessage = this.getActiveOutboxMessage(session);
      const claimedClaudeMessage =
        this.findClaimedClaudeOutboxMessageForCompletionEvent(
          session,
          event,
          activeMessage
        );
      // P647 item 2: Claude ending a provider slash command's turn successfully (for example `/compact`, which
      // sends only a tool card) completes it; only a turn without that completion stays under the no-output guard.
      if (
        claimedClaudeMessage?.isSlashCommand === true &&
        event.type === "turn.completed" &&
        this.isFailedClaimedClaudeProviderCompletionEvent(event) !== true &&
        this.isInterruptedClaimedClaudeProviderCompletionEvent(event) !== true
      ) {
        claimedClaudeMessage.claimedClaudeFinalEventSeen = true;
        if (session._claimedProviderTurnNoOutputMessageId === claimedClaudeMessage.id) {
          session._claimedProviderTurnNoOutputFinalEventSeen = true;
        }
      }
      if (
        claimedClaudeMessage &&
        this.hasClaimedClaudeFinalCompletionEvent(
          session,
          claimedClaudeMessage
        ) !== true &&
        this.isFailedClaimedClaudeProviderCompletionEvent(event) !== true &&
        this.isInterruptedClaimedClaudeProviderCompletionEvent(event) !== true
      ) {
        const reason =
          this.claimedClaudeCompletedNoFinalReason(session, claimedClaudeMessage);
        this.emitClaimedClaudeNoOutputDiagnostic(session, claimedClaudeMessage, {
          reason,
          completionEvent: event,
          allowCompleted: true,
        });
        return;
      }
      const resumeDeliveryBeforeTerminalDrain =
        (session._deliveryState === "interrupting" ||
          session._deliveryState === "restarting") &&
        session.resuming !== true;
      if (resumeDeliveryBeforeTerminalDrain) {
        session._deliveryState = "ready";
      }
      if (this.isInterruptedClaimedClaudeProviderCompletionEvent(event)) {
        this.setActiveOutboxMessageState(
          session,
          session._activeOutboxProgressSeen ? "interrupted" : "canceled"
        );
      } else if (this.isFailedClaimedClaudeProviderCompletionEvent(event)) {
        const recordedFailureReason = this.providerTerminalFailureErrorText(event);
        const diagnosticReason =
          typeof event.diagnostic_reason === "string"
            ? event.diagnostic_reason.trim()
            : "";
        if (diagnosticReason && /claude_claimed_provider_turn|tim(?:e|ing)|timeout/i.test(diagnosticReason)) {
          event.failure_classification ||= diagnosticReason;
          event.error_origin ||= "oysterun_timing";
        } else if (
          recordedFailureReason &&
          /provider[_ -]?(?:process|runtime)?[_ -]?(?:exit|exited|closed)|process[_ -]exit/i.test(recordedFailureReason)
        ) {
          event.failure_classification ||= "provider_process_exited";
          event.error_origin ||= "provider_exit";
        } else if (recordedFailureReason) {
          event.failure_classification ||= "provider_reported_error";
          event.error_origin ||= "provider_error";
        }
        if (recordedFailureReason && !event.semantic_body && !event.body && !event.display_text) {
          // P435: keep the provider's recorded reason on the durable terminal
          // event so callback recovery can report the same failure after a
          // Host restart. The requester projection redacts and bounds it.
          event.semantic_body = recordedFailureReason;
        }
        const noOutputFailure = this.markProviderTerminalNoOutputFailure(
          session,
          activeMessage,
          event
        );
        this.setActiveOutboxMessageState(session, "failed", {
          error: noOutputFailure?.message || event.error || "Turn failed",
          ambiguityReason: noOutputFailure?.failureClassification || null,
        });
      } else {
        this.emitSlashCommandNoOutputNotice(session, activeMessage, event);
        this.setActiveOutboxMessageState(session, "completed");
      }
      if (resumeDeliveryBeforeTerminalDrain) {
        this.emitDeliveryStateNotice(session);
        this.drainOutbox(session);
      }
    }
  }

  // P647 item 1 (Owner: a provider's own slash command must not look different per provider): a slash command
  // the provider completed without any text, tool card or error gets one status row naming the command and the
  // provider, before "Provider turn completed.". A command with output, and every ordinary message, is unchanged.
  emitSlashCommandNoOutputNotice(session, message, completionEvent = null) {
    if (message?.isSlashCommand !== true) return;
    if (
      session._activeOutboxProviderVisibleEventSeen === true ||
      session._activeOutboxToolProgressSeen === true ||
      message.claimedClaudeToolProgressSeen === true ||
      message.claimedClaudeProviderVisibleEventSeen === true
    ) {
      return;
    }
    const command = `/${String(message.slashCommandName || "").replace(/^\/+/, "")}`;
    this.emit(
      "runtimeEvent",
      session.agentId,
      this.decorateEvent(session, {
        type: "session.lifecycle",
        provider: session.provider,
        subtype: "slash_command.no_output",
        lifecycle: "slash_command_no_output",
        slash_command: command,
        target_turn_id: message.id,
        // The Chat writes a Host row only with the turn's delivery (server.mjs runtimeEvent bridge).
        routec_matrix_delivery: message.routeCMatrixDelivery
          ? {
              ...message.routeCMatrixDelivery,
              outbox_message_id: message.id,
              provider_id: session.provider,
            }
          : null,
        semantic_body: slashCommandNoOutputText({
          command,
          provider: session.provider,
          opencodeResultNotStreamed: completionEvent?.opencode_command_result_not_streamed === true,
        }),
        durable: true,
        replay_policy: "always",
      })
    );
  }

  // P348 R2.2/R2.5: Claude's own turn is bound to the Session's Matrix room through the Host's resolver (the
  // room binding and the latest user message in the durable Matrix store), never through the runtime outbox, so
  // a turn after a Host restart and before any new message is saved too. Each turn gets its own Host-generated
  // turn id, so its completion never satisfies another turn's callback.
  attachClaudeInitiatedDelivery(session, event) {
    const turnId =
      typeof event.claude_initiated_turn_id === "string" ? event.claude_initiated_turn_id.trim() : "";
    if (!turnId) throw new Error("Claude-initiated event requires claude_initiated_turn_id");
    // P360: the completion of Claude's own turn names the prompts that started the tasks it reported, resolved
    // by the Host from the durable Matrix tool rows (Telegram routes by them; none for an unknown task).
    if (event.type === "turn.completed" && Array.isArray(event.claude_task_tool_use_ids) &&
        event.claude_task_tool_use_ids.length && typeof this.resolveClaudeTaskSources === "function") {
      const sources = this.resolveClaudeTaskSources(session, event.claude_task_tool_use_ids);
      if (sources.length) event.claude_task_source_user_event_ids = sources;
    }
    const lanes = (session._claudeInitiatedLanes ||= new Map());
    let lane = lanes.get(turnId);
    if (!lane) {
      const base =
        typeof this.resolveClaudeInitiatedMatrixDelivery === "function"
          ? this.resolveClaudeInitiatedMatrixDelivery(session)
          : null;
      lane = { base: base ? this.normalizeRouteCMatrixDelivery(base) : null, index: 0 };
      lanes.set(turnId, lane);
    }
    if (event.type === "turn.completed") lanes.delete(turnId);
    if (!lane.base) {
      event.claude_initiated_unsaved_reason = "no_matrix_room_or_user_message";
      // P423: an own turn that cannot be stored is never dropped silently.
      if (event.type === "turn.completed") {
        console.warn(`[oysterun-host] provider own turn not saved: session=${session.id} provider=${session.provider} turn=${turnId} reason=no_matrix_room_or_user_message`);
      }
      return;
    }
    const semanticType = this.routeCProviderRuntimeSemanticTypeForOutboxIndex(event);
    if (semanticType) lane.index += 1;
    event.routec_matrix_delivery = {
      ...lane.base,
      provider_id: session.provider || "claude",
      provider_turn_id: turnId,
      provider_turn_id_kind: "host_generated_provider_turn_id",
      provider_runtime_event_index: semanticType ? lane.index : null,
      semantic_type: event.type === "turn.completed" ? "session_lifecycle" : semanticType || null,
      outbox_message_id: null,
      claude_initiated: true,
    };
    event.provider_turn_id = turnId;
    event.provider_turn_id_kind = "host_generated_provider_turn_id";
    if (semanticType) event.provider_runtime_event_index = lane.index;
  }

  handleOutboxRuntimeError(session, err) {
    const activeMessage = this.getActiveOutboxMessage(session);
    if (!activeMessage) return;
    this.clearClaimedProviderTurnNoOutputTimer(session, activeMessage.id);
    const nextState = session._activeOutboxProgressSeen
      ? "ambiguous"
      : "failed";
    this.setActiveOutboxMessageState(session, nextState, {
      error: err.message || String(err),
      ambiguityReason: session._activeOutboxProgressSeen
        ? "provider_error_after_progress"
        : null,
    });
  }

  shouldSuppressExitDerivedRuntimeError(session, err) {
    const message = err?.message || String(err || "");
    return (
      session?.provider === "codex" &&
      session?.alive !== true &&
      /exited before response \(code=0, signal=none\)/.test(message)
    );
  }

  handleOutboxExit(session) {
    const activeMessage = this.getActiveOutboxMessage(session);
    if (!activeMessage) return;
    const reason = this.claimedClaudeNoOutputReason(session, activeMessage);
    if (
      this.isClaimedClaudeRouteCOutboxMessage(session, activeMessage) &&
      this.hasClaimedClaudeFinalCompletionEvent(session, activeMessage) !== true
    ) {
      this.emitClaimedClaudeNoOutputDiagnostic(session, activeMessage, {
        reason,
        phase: "provider_exit",
      });
      return;
    }
    this.clearClaimedProviderTurnNoOutputTimer(session, activeMessage.id);
    this.setActiveOutboxMessageState(session, "ambiguous", {
      ambiguityReason: "session_exited_before_turn_completed",
    });
  }

  syncSessionRuntimeState(session, event) {
    const nextProviderResumeId = normalizeProviderMetadataId(
      event.provider_resume_id
    );
    if (nextProviderResumeId) {
      session.providerResumeId = nextProviderResumeId;
    }
    const nextProviderThreadId = normalizeProviderMetadataId(
      event.provider_thread_id || event.thread_id
    );
    if (nextProviderThreadId) {
      session.threadId = nextProviderThreadId;
      if (
        !session.providerResumeId &&
        (session.provider || session.adapterId) === "codex"
      ) {
        session.providerResumeId = nextProviderThreadId;
      }
    }

    if (event.type === "session.ready") {
      if (event.provider_conversation_started_fresh) {
        session.providerConversationStartedFresh = {
          ...event.provider_conversation_started_fresh,
        };
      }
      session._ready = true;
      session.chatShellReady = true;
      session.providerReady = true;
      if (typeof event.model === "string" && event.model.trim()) {
        session.model = event.model.trim();
      }
      if (
        typeof event.reasoning_effort === "string" &&
        event.reasoning_effort.trim()
      ) {
        session.reasoningEffort = event.reasoning_effort.trim();
      }
      if (
        event.provider_applied_config &&
        typeof event.provider_applied_config === "object" &&
        !Array.isArray(event.provider_applied_config)
      ) {
        session.providerAppliedConfig = cloneJsonObject(
          event.provider_applied_config
        );
      }
      if (
        typeof event.permissionMode === "string" &&
        event.permissionMode.trim()
      ) {
        session.permissionMode = event.permissionMode.trim();
      }
      if (typeof event.cwd === "string" && event.cwd.trim()) {
        session.cwd = event.cwd.trim();
      }
      if (Number.isInteger(event.toolsCount) && event.toolsCount >= 0) {
        session.toolsCount = event.toolsCount;
      }
      return;
    }

    if (
      event.type === "session.notice" &&
      event.subtype === "permission_mode.updated" &&
      typeof event.payload?.permissionMode === "string" &&
      event.payload.permissionMode.trim()
    ) {
      session.permissionMode = event.payload.permissionMode.trim();
    }
  }

  getAdapter(providerId = "claude") {
    const provider = requireProvider(providerId, {
      config: this.getCurrentConfig(),
    });
    const adapter = this.adapters.get(provider.id) || null;
    if (!adapter) {
      throw new Error(
        `Provider "${provider.id}" is configured but runtime is not implemented yet`
      );
    }
    return adapter;
  }

  assertConfiguredProviderCommandAvailable(providerId, adapter) {
    const provider = requireProvider(providerId, {
      config: this.getCurrentConfig(),
    });
    if (provider.commandRequired === false) {
      return;
    }
    const resolution = resolveProviderCommand(providerId, {
      config: this.getCurrentConfig(),
    });
    if (resolution.status === "resolved") {
      return;
    }
    throw createProviderUnavailableError(providerId, {
      config: this.getCurrentConfig(),
      command: resolution.command,
    });
  }

  /**
   * Start a new interactive session for an agent.
   * @param {object} opts
   * @param {string} opts.agentId - Agent identifier
   * @param {string} opts.cwd - Working directory for the session
   * @param {string} [opts.sessionId] - Reuse a specific session ID (for resume)
   * @param {string} [opts.model] - Model override (e.g. "sonnet", "opus")
   * @param {boolean} [opts.resume] - Resume an existing session by sessionId
   * @param {string} [opts.permissionMode] - Permission mode (e.g. "default")
   * @param {boolean} [opts.allowDangerouslySkipPermissions]
   * @returns {Session}
   */
  start({
    [PRESERVE_EXISTING_SESSION_NAME]: preserveExistingName = false,
    agentId,
    cwd,
    provider = "claude",
    sessionId,
    sessionName,
    tags = [],
    deferTagsPersistence = false,
    parentSessionId = null,
    initialLastActiveAt,
    initialStartedAt,
    resumeSessionId,
    model,
    reasoningEffort,
    reasoningEffortSource,
    resume = false,
    permissionMode,
    approvalPolicy,
    sandboxMode,
    dangerousMode,
    allowDangerouslySkipPermissions,
    searchEnabled,
    imageInputEnabled,
    native,
    workspacePolicy,
    assetReadablePaths,
    runtimeCapabilities,
    runtimeCapabilityEnv,
    runtimeCapabilityGrant,
    runtimeCapabilityRedactionValues,
    requiredProductSkills,
    installOysterunSkills = false,
    providerStartupAttemptId = null,
    providerStartupRestore = null,
    providerStartupConfiguredCommand = null,
    providerStartupResolvedCommand = null,
    fixtureResumeGeneration,
    startFreshIfProviderConversationMissing = false,
  }) {
    const id = sessionId || randomUUID();
    if (this.sessions.has(id)) {
      throw new Error(`Session ${id} already exists`);
    }
    const resolvedSessionName =
      normalizeSessionName(sessionName) ||
      buildUniqueDefaultSessionName(
        agentId,
        this.occupiedSessionNames({ excludeSessionId: id }),
        () => getSessionNameCounterStore().nextAgentSessionCounter(agentId)
      );
    if (!preserveExistingName && this.hasSessionName(resolvedSessionName, { excludeSessionId: id })) {
      throw new Error(buildSessionNameConflictMessage(resolvedSessionName));
    }
    const adapter = this.getAdapter(provider);
    this.assertConfiguredProviderCommandAvailable(provider, adapter);
    const resumeIdentityKind = getAdapterResumeIdentityKind(adapter);
    if (
      resume === true &&
      typeof adapter.supportsResume === "function" &&
      adapter.supportsResume() === true &&
      !resumeIdentityKind
    ) {
      throw new Error(
        `Provider "${provider}" supports Resume but has no valid resume identity kind`
      );
    }
    const normalizedFixtureResumeGeneration =
      resumeIdentityKind === HOST_SESSION_RESUME_IDENTITY_KIND
        ? normalizeFixtureResumeGeneration(fixtureResumeGeneration)
        : null;
    if (
      resumeIdentityKind !== HOST_SESSION_RESUME_IDENTITY_KIND &&
      fixtureResumeGeneration !== undefined &&
      fixtureResumeGeneration !== null
    ) {
      throw new Error(
        `Provider "${provider}" cannot accept a fixture resume generation`
      );
    }
    const preparedRuntimeWorkspace = this.prepareProviderRuntimeWorkspace({
      cwd,
      provider,
      requiredProductSkills,
      installOysterunSkills,
      runtimeCapabilityEnv,
    });
    const {
      normalizedRuntimeEnv,
      productSkillCopy,
      oysterunProviderSkillInstall,
    } = preparedRuntimeWorkspace;
    const spawnStartedAt = performance.now();
    const session = adapter.startSession({
      sessionId: id,
      cwd,
      agentId,
      resumeSessionId:
        resume === true ? resumeSessionId || sessionId : undefined,
      model,
      reasoningEffort,
      reasoningEffortSource,
      permissionMode,
      approvalPolicy,
      sandboxMode,
      dangerousMode,
      allowDangerouslySkipPermissions,
      searchEnabled,
      imageInputEnabled,
      native,
      workspacePolicy,
      assetReadablePaths,
      runtimeEnv: normalizedRuntimeEnv,
      fixtureResumeGeneration: normalizedFixtureResumeGeneration,
      ...(resume === true && startFreshIfProviderConversationMissing === true
        ? { startFreshIfProviderConversationMissing: true }
        : {}),
    });
    // P365: process start, measured once here for every provider.
    session.providerStartupSpawn = {
      success: true,
      duration_ms: Math.max(0, Math.round(performance.now() - spawnStartedAt)),
    };
    session.adapterId = adapter.providerId;
    session.resumeIdentityKind = resumeIdentityKind;
    session.fixtureResumeGeneration = normalizedFixtureResumeGeneration;
    session.workspacePolicy = workspacePolicy ?? null;
    session.assetReadablePaths = normalizeAssetReadablePaths(
      assetReadablePaths || session.assetReadablePaths || []
    );
    session.runtimeCapabilities =
      runtimeCapabilities && typeof runtimeCapabilities === "object"
        ? JSON.parse(JSON.stringify(runtimeCapabilities))
        : {};
    session.runtimeCapabilityEnv = normalizedRuntimeEnv;
    session.runtimeCapabilityGrant =
      runtimeCapabilityGrant && typeof runtimeCapabilityGrant === "object"
        ? JSON.parse(JSON.stringify(runtimeCapabilityGrant))
        : null;
    session.runtimeCapabilityRedactionValues = normalizeRedactionValues(
      runtimeCapabilityRedactionValues
    );
    session.requiredProductSkills = productSkillCopy.skills;
    session.productSkillCopyContract = productSkillCopy.contract;
    session.productSkillCopyResult = productSkillCopy.provided
      ? {
          contract: productSkillCopy.contract,
          skills: productSkillCopy.skills,
          copied: productSkillCopy.copied.map((entry) => ({
            skill: entry.skill,
            file_count: entry.files.length,
          })),
        }
      : null;
    session.oysterunProviderSkillInstall =
      oysterunProviderSkillInstall && {
        contract: oysterunProviderSkillInstall.contract,
        provider: oysterunProviderSkillInstall.provider,
        target_root: oysterunProviderSkillInstall.target_root,
        skill_set_target: oysterunProviderSkillInstall.skill_set_target,
        source_validation: oysterunProviderSkillInstall.source_validation,
        installed_now: oysterunProviderSkillInstall.installed_now === true,
        reason: oysterunProviderSkillInstall.reason,
        file_count: Array.isArray(oysterunProviderSkillInstall.copied)
          ? oysterunProviderSkillInstall.copied.length
          : 0,
      };
    session.providerTrustedFolder = null;
    session.allowDangerouslySkipPermissions =
      allowDangerouslySkipPermissions === true;
    session.searchEnabled = searchEnabled === true;
    session.imageInputEnabled = imageInputEnabled === true;
    session.native = native ||
      session.native || { args: [], configOverrides: {}, profile: null };
    session.provider = session.provider || adapter.providerId;
    if (!session.provider) {
      throw new Error("Session provider is missing after adapter start");
    }
    session.transport =
      session.transport || (session.provider === "codex" ? "app-server" : null);
    session.resumeSessionId =
      resume === true
        ? resumeSessionId || session.resumeSessionId || sessionId || null
        : session.resumeSessionId || null;
    session.capabilities = session.capabilities || adapter.capabilities || {};
    session.model = session.model ?? model ?? null;
    session.reasoningEffort =
      session.reasoningEffort ?? reasoningEffort ?? null;
    session.reasoningEffortSource =
      session.reasoningEffortSource ?? reasoningEffortSource ?? null;
    session.permissionMode = session.permissionMode ?? permissionMode ?? null;
    session.toolsCount = Number.isInteger(session.toolsCount)
      ? session.toolsCount
      : null;
    session.providerReadinessDeferred =
      typeof session.waitUntilReady === "function";
    session.chatShellReady =
      session.providerReadinessDeferred !== true && session.alive === true;
    session.providerReady = session._ready === true;
    session.approvalPolicy = session.approvalPolicy ?? approvalPolicy ?? null;
    session.sandboxMode = session.sandboxMode ?? sandboxMode ?? null;
    session.dangerousMode = dangerousMode === true;
    session.sessionName = resolvedSessionName;
    session.tags = normalizeSessionTags(tags);
    session.tagsPersistenceDeferred = deferTagsPersistence === true;
    session.startRequestedAt = new Date().toISOString();
    session.historyCreatedAt = initialStartedAt || (
      session.providerReadinessDeferred === true ? null : session.startRequestedAt
    );
    session.historyRecordId = null;
    session.historyCommitted = false;
    session.sessionStartedEventEmitted = false;
    session.parentSessionId = parentSessionId || null;
    session.bookkeepingWarnings = [];
    session.providerStartupAttemptId = providerStartupAttemptId || null;
    session.providerStartupRestore = providerStartupRestore || null;
    session.providerStartupConfiguredCommand =
      providerStartupConfiguredCommand || null;
    session.providerStartupResolvedCommand =
      providerStartupResolvedCommand || null;
    session.providerStartupReadyAt = null;

    const recordBookkeepingWarning = (subtype, err) => {
      const warning = `${subtype}: ${err.message}`;
      session.bookkeepingWarnings.push(warning);
      console.error(`[session-manager] ${agentId} ${warning}`);
      this.emit(
        "runtimeEvent",
        agentId,
        this.decorateEvent(session, {
          type: "session.notice",
          provider: session.provider,
          subtype,
          error: err.message,
        })
      );
    };
    const buildHistoryRecord = (lastActiveAt = session.lastActiveAt) => ({
      session_id: session.id,
      session_name: session.sessionName,
      parent_session_id: session.parentSessionId,
      ...(session.tagsPersistenceDeferred ? {} : { tags: session.tags }),
      agent_id: agentId,
      agent_folder: cwd,
      runtime: session.provider,
      model: session.model,
      reasoning_effort: session.reasoningEffort,
      reasoning_effort_source: session.reasoningEffortSource,
      permission_mode: session.permissionMode,
      approval_policy: session.approvalPolicy,
      sandbox_mode: session.sandboxMode,
      provider_applied_config:
        cloneJsonObject(session.providerAppliedConfig) || null,
      provider_resume_id: this.getEffectiveProviderResumeId(session),
      provider_thread_id: session.threadId || null,
      provider_transport: session.transport || null,
      resume_identity_kind: session.resumeIdentityKind || null,
      fixture_resume_generation: session.fixtureResumeGeneration,
      created_at: session.historyCreatedAt,
      last_active_at: lastActiveAt,
      restore_failed_reason: session.restoreFailedReason || null,
      restore_failed_oom_confirmed: session.restoreFailedOomConfirmed === true,
      restore_failed_at: session.restoreFailedAt || null,
    });

    const buildHistoryMetadataSnapshot = () =>
      JSON.stringify({
        runtime: session.provider,
        model: session.model,
        reasoning_effort: session.reasoningEffort,
        reasoning_effort_source: session.reasoningEffortSource,
        permission_mode: session.permissionMode,
        approval_policy: session.approvalPolicy,
        sandbox_mode: session.sandboxMode,
        provider_applied_config:
          cloneJsonObject(session.providerAppliedConfig) || null,
        provider_resume_id: this.getEffectiveProviderResumeId(session),
        provider_thread_id: session.threadId || null,
        provider_transport: session.transport || null,
        resume_identity_kind: session.resumeIdentityKind || null,
        fixture_resume_generation: session.fixtureResumeGeneration,
      });

    session.buildHistoryRecord = buildHistoryRecord;
    session.historyMetadataSnapshot = null;
    session.lastActiveAt = initialLastActiveAt || session.historyCreatedAt || session.startRequestedAt;
    this.initializeDeliveryState(session);

    const commitHistoryRecord = () => {
      if (session.historyCommitted) return true;
      session.historyCreatedAt ||= new Date().toISOString();
      session.lastActiveAt ||= session.historyCreatedAt;
      saveSessionRecord(buildHistoryRecord());
      this.syncDesiredOpenSession(session);
      session.historyRecordId = session.id;
      session.historyCommitted = true;
      session.historyMetadataSnapshot = buildHistoryMetadataSnapshot();
      return true;
    };

    const emitSessionStarted = () => {
      if (session.sessionStartedEventEmitted) return;
      session.sessionStartedEventEmitted = true;
      this.emit(
        "runtimeEvent",
        agentId,
        this.decorateEvent(session, {
          type: "session.started",
          provider: session.provider,
        })
      );
    };

    const retainProviderAuthRequiredShell = (runtimeErrorEvent) => {
      if (session.providerAuthRequired && session.historyCommitted === true) {
        return true;
      }
      const startupAuthRequired =
        session.providerReady !== true
          ? this.markProviderAuthRequiredSession(session, runtimeErrorEvent)
          : null;
      if (!startupAuthRequired) return false;
      try {
        commitHistoryRecord();
        emitSessionStarted();
      } catch (historyError) {
        recordBookkeepingWarning(
          "history.provider_auth_required_sync_failed",
          historyError
        );
      }
      this.emit(
        "runtimeEvent",
        agentId,
        this.decorateEvent(session, {
          ...runtimeErrorEvent,
          failure_classification: startupAuthRequired.failureClassification,
          error_origin: startupAuthRequired.errorOrigin,
          error_scope: startupAuthRequired.errorScope,
          semantic_type: "session_lifecycle",
          semantic_body: startupAuthRequired.message,
          display_text: startupAuthRequired.message,
          body: startupAuthRequired.message,
          lifecycle: "failed",
          lifecycle_reason: "provider_authentication_failed",
        })
      );
      return true;
    };

    // Relay events with agentId context
    session.on("event", (event) => {
      if (event.type === "usage.plan_limit") {
        this.planLimitService?.observeCodexUpdate(event.limits);
        return;
      }
      if (event.type === "usage.record") {
        const message = event.source === 'background' ? null : event.message_id ? this.getOutboxMessage(session, event.message_id)
          : (session._outbox || []).find((entry) => entry.providerTurnId === event.provider_turn_id)
            || this.getActiveOutboxMessage(session);
        const delivery = message?.routeCMatrixDelivery;
        try {
          this.usageStore?.record(event, {
            session_id: session.id, session_title: session.sessionName, model: session.model,
            agent_folder: session.cwd,
            source: ['callback_result', 'cross_session'].includes(delivery?.delivery_kind) ? 'callback' : message ? 'chat' : 'background',
            origin_session_id: delivery?.session_correlation?.source_session_id || null,
          });
        } catch (error) { console.warn('[usage] accounting failed:', error.message); }
        return;
      }
      // P647 Q3 B: the provider's own command names; the composer sends a same-named command to the provider.
      if (event.type === "session.notice" && event.subtype === "available_commands_update") {
        session.providerDeclaredCommandNames = providerDeclaredCommandNames(event.data);
      }
      const retryChanged = updateProviderRetryState(session, event, this.getActiveOutboxMessage(session));
      if (retryChanged) this.emitDeliveryStateNotice(session);
      // Retry status is transient lifecycle state, never a timeline message/notification.
      if (event.type === 'provider.retry') return;
      if (event.type === "runtime.error" && session.providerReady !== true) {
        const providerStartupLifecycleEvent = buildProviderStartupLifecycleEvent({
          session,
          event,
        });
        if (providerStartupLifecycleEvent) {
          this.logProviderStartupLifecycle(
            session.id,
            providerStartupLifecycleEvent
          );
        }
        if (retainProviderAuthRequiredShell(event)) return;
      }
      if (event.type === "session.exit") {
        session._lastProviderExitEvent = event;
      }
      if (event.type === "session.notice" && event.subtype === "provider.config_warning") {
        this.emitProviderVisibleNotice(session, {
          subtype: event.subtype,
          text: event.text,
          payload: event.payload,
        });
        return;
      }
      this.handleOutboxRuntimeEvent(session, event);
      if (event.type === "session.notice" && event.subtype === "turn.started") {
        this.flushPendingProviderNotices(session);
      }
      this.syncSessionRuntimeState(session, event);
      if (
        event.type === "session.ready" &&
        this.desiredOpenRestoreOutcomes.get(session.id)?.state !== "failed"
      ) {
        this.desiredOpenRestoreOutcomes.set(session.id, {
          session_id: session.id,
          state: "ready",
          reason: null,
        });
      }
      // P760: Codex records trust when its thread starts (first message or resume); its
      // first ready (after initialize) has no thread yet, so the check waits for a thread.
      if (event.type === "session.ready" && (session.provider !== "codex" || event.thread_id)) {
        this.checkProviderTrustAfterStart(session);
      }
      if (event.type === "session.ready" && !session.historyCommitted) {
        try {
          commitHistoryRecord();
        } catch (err) {
          recordBookkeepingWarning("history.ready_sync_failed", err);
        }
      }
      const providerStartupLifecycleEvent = buildProviderStartupLifecycleEvent({
        session,
        event,
      });
      if (providerStartupLifecycleEvent) {
        this.logProviderStartupLifecycle(session.id, providerStartupLifecycleEvent);
      }
      // Provider load replay is history, not activity in the restored runtime.
      const realActivity = event.history_replay !== true && (
        event.type === "message.user" ||
        event.type === "message.assistant" ||
        event.type === "turn.completed"
      );
      if (realActivity) {
        session.lastActiveAt = new Date().toISOString();
      }
      // P691: an assistant message updates lastActiveAt in memory only; the
      // history and desired-open files are rewritten (with fsync) on the user
      // message, turn end, ready, exit and Session data changes.
      const persistActivity = realActivity && event.type !== "message.assistant";
      const nextHistoryMetadata = buildHistoryMetadataSnapshot();
      if (
        session.historyCommitted &&
        (persistActivity || event.type === "session.ready" ||
          event.type === "session.exit" ||
          nextHistoryMetadata !== session.historyMetadataSnapshot)
      ) {
        try {
          const historyRecord = buildHistoryRecord();
          upsertSessionRecord(
            session.historyRecordId || session.id,
            historyRecord,
            () => historyRecord
          );
          session.historyMetadataSnapshot = nextHistoryMetadata;
          this.syncDesiredOpenSession(session);
        } catch (err) {
          recordBookkeepingWarning("history.runtime_sync_failed", err);
        }
      }
      this.emit("runtimeEvent", agentId, this.decorateEvent(session, event));
      if (event.type === "session.ready" && session.historyCommitted) {
        emitSessionStarted();
      }
    });
    session.on("error", (err) => {
      if (this.desiredOpenRestoreOutcomes.has(session.id) &&
          session._hostReplacingRuntime !== true &&
          err.codexRequestOutcome !== "pre_acceptance_rejected") {
        const authFailure = this.classifyProviderAuthFailure(session, null, {
          type: "runtime.error",
          error: err.message || String(err),
          ...(typeof err?.code === "string" ? { code: err.code } : {}),
          ...(typeof err?.details === "string" ? { details: err.details } : {}),
          ...(typeof err?.error_scope === "string"
            ? { error_scope: err.error_scope }
            : {}),
          ...(err?.authentication_failed === true
            ? { authentication_failed: true }
            : {}),
        });
        // P424: an authentication failure keeps a live Chat shell whose normal
        // recovery action is Restart. It is not a failed desired-open restore.
        if (!authFailure && !session.providerAuthRequired) {
          const errorText = err.message || String(err);
          // P507: Codex rejects its pending startup request before emitting the
          // adapter's exit event when the app-server is killed before ready.
          // Preserve that early signal with the same diagnosis as the normal
          // started-runtime exit path; intentional Host replacement/stop is
          // already excluded above and by the terminating flag.
          const earlyExitSignal =
            session._terminatingIntentionally !== true
              ? (typeof err?.exit_signal === "string" && err.exit_signal) ||
                (typeof err?.signal === "string" && err.signal) ||
                errorText.match(/exited before response \(code=[^,]*, signal=([^)]+)\)/)?.[1] ||
                null
              : null;
          const signal = earlyExitSignal && earlyExitSignal !== "none"
            ? earlyExitSignal
            : null;
          if (signal) {
            session.restoreFailedReason =
              "provider_runtime_exited_suspected_out_of_memory";
            session.restoreFailedOomConfirmed = this.attributeSignalExitOnce(session, signal);
            session.restoreFailedAt = new Date().toISOString();
            this.finalizeDesiredOpenRestoreFailure(session.id, {
              reason: session.restoreFailedReason,
              oom_confirmed: session.restoreFailedOomConfirmed,
              error: errorText,
              exit_signal: signal,
            });
          } else {
            this.markDesiredOpenRestoreFailure(session.id, {
              reason: "provider_runtime_restore_failed",
              error: errorText,
            });
          }
        }
      }
      if (this.shouldSuppressExitDerivedRuntimeError(session, err)) {
        return;
      }
      const runtimeErrorEvent = {
        type: "runtime.error",
        provider: session.provider,
        error: err.message || String(err),
        ...(typeof err?.details === "string"
          ? { details: err.details }
          : typeof err?.data?.details === "string"
            ? { details: err.data.details }
            : {}),
        ...(typeof err?.error_scope === "string"
          ? { error_scope: err.error_scope }
          : {}),
        ...(err?.authentication_failed === true
          ? { authentication_failed: true }
          : {}),
        // P365: stages finished before a startup failure.
        ...(err?.readiness_stage_timings
          ? {
              context: {
                readiness_stage_timings: err.readiness_stage_timings,
                readiness_total_ms: err.readiness_total_ms ?? null,
              },
            }
          : {}),
      };
      const providerStartupLifecycleEvent = buildProviderStartupLifecycleEvent({
        session,
        event: runtimeErrorEvent,
      });
      if (providerStartupLifecycleEvent) {
        this.logProviderStartupLifecycle(session.id, providerStartupLifecycleEvent);
      }
      if (retainProviderAuthRequiredShell(runtimeErrorEvent)) return;
      const activeMessage = this.getActiveOutboxMessage(session);
      const authFailure = this.markProviderRuntimeAuthFailure(
        session,
        activeMessage,
        runtimeErrorEvent
      );
      if (authFailure) {
        this.clearClaimedProviderTurnNoOutputTimer(session, activeMessage.id);
        this.setActiveOutboxMessageState(session, "failed", {
          error: authFailure.message,
          ambiguityReason: authFailure.failureClassification,
        });
        this.emit(
          "runtimeEvent",
          agentId,
          this.decorateEvent(session, runtimeErrorEvent)
        );
        return;
      }
      this.handleOutboxRuntimeError(session, err);
      this.emit(
        "runtimeEvent",
        agentId,
        this.decorateEvent(session, runtimeErrorEvent)
      );
    });
    session.on("exit", (code, signal) => {
      this.handleOutboxExit(session);
      const retainProviderAuthShell =
        session.providerAuthRequired && session._hostReplacingRuntime !== true;
      if (!retainProviderAuthShell) {
        this.sessions.delete(id);
        this.removeAgentSession(agentId, id);
      }
      // P319: a runtime the Host stops to replace under the same Session id
      // (restartSession) exits on purpose; only its replacement decides.
      const restoreOutcome = this.desiredOpenRestoreOutcomes.get(id);
      const suspectedOutOfMemory =
        Boolean(signal) && session._terminatingIntentionally !== true;
      const exitReason = suspectedOutOfMemory
        ? "provider_runtime_exited_suspected_out_of_memory"
        : "provider_runtime_exited";
      // P507: an unexpected signal is a Session-stop diagnosis even after a
      // normally running Session exits. It becomes a restore failure only
      // when that process was still restoring (P524).
      if (suspectedOutOfMemory) {
        session.restoreFailedReason = exitReason;
        session.restoreFailedOomConfirmed = this.attributeSignalExitOnce(session, signal);
        session.restoreFailedAt = new Date().toISOString();
      }
      if (
        restoreOutcome &&
        session._hostReplacingRuntime !== true &&
        !session.providerAuthRequired &&
        restoreOutcome.state === "restoring"
      ) {
        const details = {
          reason: exitReason,
          ...(suspectedOutOfMemory ? { oom_confirmed: session.restoreFailedOomConfirmed } : {}),
          exit_code: code ?? null,
          exit_signal: signal || null,
        };
        if (suspectedOutOfMemory) {
          this.finalizeDesiredOpenRestoreFailure(id, details);
        } else {
          this.markDesiredOpenRestoreFailure(id, details);
        }
      }
      const providerExitEvent = session._lastProviderExitEvent || null;
      try {
        if (session.historyCommitted) {
          const historyRecord = buildHistoryRecord();
          upsertSessionRecord(
            session.historyRecordId,
            historyRecord,
            () => historyRecord
          );
        }
      } catch (err) {
        this.emit(
          "runtimeEvent",
          agentId,
          this.decorateEvent(session, {
            type: "session.notice",
            provider: session.provider,
            subtype: "history.update_failed",
            error: err.message,
          })
        );
      }
      // P506 G5: the Session is gone from the running list; the Host publishes
      // that change (a runtime replaced under the same id is still running).
      if (!retainProviderAuthShell && session._hostReplacingRuntime !== true) {
        this.emit("sessionRuntimeExited", { sessionId: id, agentId, code: code ?? null });
      }
      if (!providerExitEvent) {
        const providerStartupLifecycleEvent = buildProviderStartupLifecycleEvent({
          session,
          event: {
            type: "session.exit",
            provider: session.provider,
            code,
            signal: signal || null,
          },
        });
        if (providerStartupLifecycleEvent) {
          this.logProviderStartupLifecycle(session.id, providerStartupLifecycleEvent);
        }
        this.emit(
          "runtimeEvent",
          agentId,
          this.decorateEvent(session, {
            type: "session.exit",
            provider: session.provider,
            code,
            signal: signal || null,
          })
        );
      }
    });

    this.sessions.set(id, session);
    this.addAgentSession(agentId, id);
    if (!session.providerReadinessDeferred) {
      try {
        commitHistoryRecord();
      } catch (err) {
        recordBookkeepingWarning("history.start_write_failed", err);
      }
      emitSessionStarted();
    } else {
      void session.waitUntilReady().then(
        (readyEvent) => {
          if (session.historyCommitted) return;
          if (readyEvent?.type === "session.ready") {
            this.syncSessionRuntimeState(session, readyEvent);
          }
          try {
            commitHistoryRecord();
            emitSessionStarted();
          } catch (err) {
            recordBookkeepingWarning("history.readiness_reconcile_failed", err);
          }
        },
        () => {
          // The adapter emits the durable startup failure and process exit.
        }
      );
    }

    return session;
  }

  addAgentSession(agentId, sessionId) {
    if (!this.agentSessions.has(agentId)) {
      this.agentSessions.set(agentId, new Set());
    }
    this.agentSessions.get(agentId).add(sessionId);
  }

  removeAgentSession(agentId, sessionId) {
    const sessionIds = this.agentSessions.get(agentId);
    if (!sessionIds) return;
    sessionIds.delete(sessionId);
    if (sessionIds.size === 0) {
      this.agentSessions.delete(agentId);
    }
  }

  getAgentSessionId(agentId) {
    const sessionIds = this.agentSessions.get(agentId);
    if (!sessionIds || sessionIds.size === 0) return null;
    let latestSessionId = null;
    for (const candidateId of sessionIds) {
      if (this.sessions.has(candidateId)) {
        latestSessionId = candidateId;
      }
    }
    return latestSessionId;
  }

  requireSession(sessionId) {
    if (!sessionId) throw new Error("sessionId required");
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Session ${sessionId} not found`);
    return session;
  }

  /**
   * Send a user message to an agent's session.
   * Includes user attribution for shared chat.
   */
  sendToAgent(agentId, userId, nickname, text) {
    const session = this.getAgentSession(agentId);
    if (!session) throw new Error(`No active session for agent ${agentId}`);
    this.sendToSession(session.id, userId, nickname, text);
  }

  sendToSession(sessionId, userId, nickname, text, opts = {}) {
    const session = this.requireSession(sessionId);
    return this.enqueueOutboxMessage(session, userId, nickname, text, opts);
  }

  deliverRouteCMatrixUserEventToProvider({
    sessionId,
    matrixUserId = null,
    matrixRoomId,
    serverEventId,
    txnId = null,
    text,
    providerText = null,
    nickname = "Host Owner",
    deliveryKind = null,
    sessionCorrelation = null,
  }) {
    const session = this.requireSession(sessionId);
    const providerId = session.provider || session.adapterId || "unknown";
    const realProviderDeliveryMarker =
      routeCRealProviderDeliveryMarker(providerId);
    const providerDeliveryIdempotencyKey =
      normalizeProviderMetadataId(txnId) || serverEventId;
    if (!realProviderDeliveryMarker) {
      const proof = blockRouteCHost2IntakeProviderDelivery({
        hostSessionId: session.id,
        matrixRoomId,
        serverEventId,
        providerId,
        reason:
          "provider_delivery_unsupported_provider_for_routec_host_delivery",
      });
      return {
        status: "provider_delivery_blocked_unsupported_provider",
        delivered: false,
        proof,
      };
    }
    const delivery = {
      marker: realProviderDeliveryMarker,
      host_session_id: session.id,
      matrix_room_id: matrixRoomId,
      matrix_user_id: matrixUserId,
      matrix_txn_id: txnId,
      client_request_id: providerDeliveryIdempotencyKey,
      source_user_event_id: serverEventId,
      source_user_event_id_hash: this.routeCStableHash(serverEventId),
      provider_delivery_idempotency_key: providerDeliveryIdempotencyKey,
      provider_delivery_idempotency_key_kind:
        normalizeProviderMetadataId(txnId)
          ? "matrix_txn_or_client_request_id"
          : "matrix_server_event_id",
      provider_id: providerId,
      provider_delivery_claim_id: null,
      provider_delivery_claimed: false,
      provider_delivery_permitted: false,
      provider_delivery_attempted: false,
      provider_delivery_blocked_reason: null,
      provider_delivery_state: "provider_delivery_queued",
      host_provider_delivery_path: `host_session_outbox_${providerId}_adapter_real_provider`,
      semantic_type: "message.assistant",
      semantic_contract: routeCRealProviderSemanticContract(providerId),
      real_codex_host_delivery: providerId === "codex",
      real_claude_host_delivery: providerId === "claude",
      real_xai_host_delivery: providerId === "xai",
      real_agy_host_delivery: providerId === "agy",
      real_opencode_host_delivery: providerId === "opencode",
      real_provider_host_delivery:
        providerId === "codex" ||
        providerId === "claude" ||
        providerId === "xai" ||
        providerId === "agy" ||
        providerId === "opencode",
      debug_fixture_host_delivery: providerId === "debug-fixture",
      debug_large_tool_spillover_host_delivery:
        providerId === "debug-large-tool-spillover",
      debug_p135_codex_replay_host_delivery:
        providerId === "debug-p135-codex-replay",
      debug_routec_structural_replay_host_delivery:
        providerId === "debug-routec-structural-replay",
      direct_matrix_harness_write_used: false,
      direct_host_send_used: false,
      real_codex_acceptance_claimed: false,
      real_codex_e2e_claimed: false,
      full_provider_parity_claimed: false,
      delivery_kind: deliveryKind,
      session_correlation:
        sessionCorrelation && typeof sessionCorrelation === "object"
          ? JSON.parse(JSON.stringify(sessionCorrelation))
          : null,
    };
    const deterministicMessageId = deliveryKind && normalizeProviderMetadataId(txnId)
      ? normalizeProviderMetadataId(txnId)
      : `routec_host2_${this.routeCStableHash(
          `${session.id}:${matrixRoomId}:${providerDeliveryIdempotencyKey}`
        ).slice(0, 32)}`;
    try {
      const duplicateMessage = this.getOutboxMessage(
        session,
        deterministicMessageId
      );
      const queuedMessage = this.sendToSession(
        session.id,
        matrixUserId || "routec-matrix-user",
        nickname,
        text,
        {
          messageId: deterministicMessageId,
          routeCMatrixDelivery: delivery,
          providerTextOverride: providerText,
        }
      );
      const providerDeliveryDuplicatePrevented = duplicateMessage !== null;
      if (queuedMessage.localCommand === true) {
        return {
          status:
            queuedMessage.state === "failed"
              ? "local_oysterun_skill_command_failed"
              : "local_oysterun_skill_command_completed",
          delivered: false,
          provider_delivery_claimed: false,
          provider_delivery_permitted: false,
          provider_delivery_attempted: false,
          provider_delivery_duplicate_prevented:
            providerDeliveryDuplicatePrevented,
          provider_delivery_idempotency_key: providerDeliveryIdempotencyKey,
          provider_delivery_blocked_reason:
            queuedMessage.routeCMatrixDelivery
              ?.provider_delivery_blocked_reason ||
            "local_oysterun_skill_install_command",
          provider_id: providerId,
          message_id: queuedMessage.id,
          proof:
            queuedMessage.routeCMatrixDelivery?.host2_intake_proof ||
            getRouteCHost2IntakeProof({
              hostSessionId: session.id,
              matrixRoomId,
              serverEventId,
            }),
        };
      }
      return {
        status:
          queuedMessage.state === "failed"
            ? "provider_delivery_failed_before_start"
            : providerId === "codex"
            ? "real_codex_provider_delivery_queued"
            : providerId === "claude"
            ? "real_claude_provider_delivery_queued"
            : providerId === "xai"
            ? "real_xai_provider_delivery_queued"
            : providerId === "agy"
            ? "real_agy_provider_delivery_queued"
            : providerId === "opencode"
            ? "real_opencode_provider_delivery_queued"
            : "provider_delivery_queued",
        delivered: queuedMessage.state !== "failed",
        provider_delivery_claimed:
          queuedMessage.routeCMatrixDelivery?.provider_delivery_claimed ===
          true,
        provider_delivery_permitted:
          queuedMessage.routeCMatrixDelivery?.provider_delivery_permitted ===
          true,
        provider_delivery_attempted:
          queuedMessage.routeCMatrixDelivery?.provider_delivery_attempted ===
          true,
        provider_delivery_duplicate_prevented:
          providerDeliveryDuplicatePrevented,
        provider_delivery_idempotency_key: providerDeliveryIdempotencyKey,
        provider_delivery_blocked_reason:
          queuedMessage.routeCMatrixDelivery
            ?.provider_delivery_blocked_reason || null,
        provider_id: providerId,
        message_id: queuedMessage.id,
        proof:
          queuedMessage.routeCMatrixDelivery?.host2_intake_proof ||
          getRouteCHost2IntakeProof({
            hostSessionId: session.id,
            matrixRoomId,
            serverEventId,
          }),
      };
    } catch (err) {
      const proof = recordRouteCProviderDeliveryFailure({
        hostSessionId: session.id,
        matrixRoomId,
        serverEventId,
        providerId,
        error: err.message || String(err),
      });
      throw new Error(
        `Route C provider delivery failed for Matrix event ${serverEventId}: ${
          err.message || err
        }`,
        {
          cause: err,
        }
      );
    }
  }

  /**
   * Get newest live session for an agent.
   */
  getAgentSession(agentId) {
    const sessionId = this.getAgentSessionId(agentId);
    if (!sessionId) return null;
    return this.sessions.get(sessionId) || null;
  }

  getSession(sessionId) {
    if (!sessionId) return null;
    return this.sessions.get(sessionId) || null;
  }

  updateRuntimeCapabilities(sessionId, runtimeCapabilities = {}) {
    const session = this.requireSession(sessionId);
    if (
      !runtimeCapabilities ||
      typeof runtimeCapabilities !== "object" ||
      Array.isArray(runtimeCapabilities)
    ) {
      throw new Error("runtimeCapabilities must be an object");
    }
    session.runtimeCapabilities = JSON.parse(
      JSON.stringify(runtimeCapabilities)
    );
    this.syncDesiredOpenSession(session);
    this.emit(
      "runtimeEvent",
      session.agentId,
      this.decorateEvent(session, {
        type: "session.notice",
        provider: session.provider || "claude",
        subtype: "runtime.capabilities.updated",
        payload: {
          session_id: session.id,
          current_session_only: true,
          config_mutated: false,
          runtime_capabilities: session.runtimeCapabilities,
        },
      })
    );
    return session.runtimeCapabilities;
  }

  updateWorkspacePolicy(sessionId, workspacePolicy) {
    const session = this.requireSession(sessionId);
    session.workspacePolicy = cloneJsonObject(workspacePolicy);
    this.syncDesiredOpenSession(session);
    return session.workspacePolicy;
  }

  // P517: a live write recreates a missing history row from live data.
  upsertLiveSessionHistoryRecord(session, updates) {
    const recordId = session.historyRecordId || session.id;
    if (
      session.historyCommitted !== true ||
      typeof session.buildHistoryRecord !== "function"
    ) {
      return updateSessionRecord(recordId, updates);
    }
    return upsertSessionRecord(recordId, updates, session.buildHistoryRecord);
  }

  renameSession(sessionId, sessionName) {
    const session = this.requireSession(sessionId);
    const resolvedSessionName = normalizeSessionName(sessionName);
    if (!resolvedSessionName) {
      throw new Error("session_name required");
    }
    const currentSessionName = normalizeSessionName(session.sessionName);
    if (currentSessionName === resolvedSessionName) {
      return { session, changed: false };
    }
    if (
      this.hasSessionName(resolvedSessionName, {
        excludeSessionId: sessionId,
      })
    ) {
      throw new Error(buildSessionNameConflictMessage(resolvedSessionName));
    }

    this.upsertLiveSessionHistoryRecord(session, {
      session_name: resolvedSessionName,
      last_active_at: session.lastActiveAt,
    });
    session.sessionName = resolvedSessionName;
    this.syncDesiredOpenSession(session);
    this.emit(
      "runtimeEvent",
      session.agentId,
      this.decorateEvent(session, {
        type: "session.notice",
        subtype: "session_name.updated",
        session_name: resolvedSessionName,
        payload: {
          sessionName: resolvedSessionName,
        },
      })
    );
    return { session, changed: true };
  }

  registerSessionAssetReadablePaths(sessionId, assetReadablePaths = []) {
    const session = this.requireSession(sessionId);
    session.assetReadablePaths = normalizeAssetReadablePaths([
      ...(Array.isArray(session.assetReadablePaths)
        ? session.assetReadablePaths
        : []),
      ...assetReadablePaths,
    ]);
    return session.assetReadablePaths;
  }

  getAgentSessions(agentId) {
    const sessionIds = this.agentSessions.get(agentId);
    if (!sessionIds || sessionIds.size === 0) return [];
    return [...sessionIds]
      .map((sessionId) => this.sessions.get(sessionId) || null)
      .filter(Boolean);
  }

  async interruptAgent(agentId) {
    const session = this.getAgentSession(agentId);
    if (!session) throw new Error(`No active session for agent ${agentId}`);
    return this.interruptSession(session.id);
  }

  buildSessionInterruptResult(session, result = {}) {
    const provider = session.provider || session.adapterId || "claude";
    const accepted = result.accepted === true || result.status === "accepted";
    const status =
      typeof result.status === "string" && result.status.trim()
        ? result.status.trim()
        : accepted
        ? "accepted"
        : "unknown";
    return {
      schema_version: "routec.session_interrupt_result.v1",
      status,
      accepted,
      idempotent: result.idempotent === true,
      provider,
      provider_interrupt_attempted:
        result.provider_interrupt_attempted === true ||
        result.providerInterruptAttempted === true,
      provider_interrupt_method:
        typeof result.provider_interrupt_method === "string"
          ? result.provider_interrupt_method
          : typeof result.providerInterruptMethod === "string"
          ? result.providerInterruptMethod
          : null,
      reason:
        typeof result.reason === "string" && result.reason.trim()
          ? result.reason.trim()
          : null,
      raw_provider_response_exposed: false,
      provider_session_id_present: result.provider_session_id_present === true,
      provider_thread_id_present: result.provider_thread_id_present === true,
      provider_turn_id_present: result.provider_turn_id_present === true,
    };
  }

  async interruptSession(sessionId) {
    const session = this.requireSession(sessionId);
    const adapter = this.getAdapter(
      session.provider || session.adapterId || "claude"
    );
    if (typeof adapter.interruptSession !== "function") {
      throw new Error(
        `Provider "${
          session.provider || session.adapterId || "claude"
        }" does not support interrupt`
      );
    }
    if (session._deliveryState === "interrupting") {
      const result = this.buildSessionInterruptResult(session, {
        status: "already_interrupting",
        accepted: false,
        idempotent: true,
        provider_interrupt_attempted: false,
        reason: "interrupt_already_in_flight",
      });
      session._interruptResult = result;
      this.emitDeliveryStateNotice(session);
      return result;
    }
    session._deliveryState = "interrupting";
    this.emitDeliveryStateNotice(session);
    let providerResult;
    try {
      providerResult = await adapter.interruptSession(session);
    } catch (err) {
      providerResult = {
        status: "failed",
        accepted: false,
        provider_interrupt_attempted: true,
        reason: "provider_interrupt_failed",
      };
    }
    const result = this.buildSessionInterruptResult(
      session,
      providerResult || {
        status: "failed",
        accepted: false,
        provider_interrupt_attempted: true,
        reason: "provider_interrupt_result_missing",
      }
    );
    session._interruptResult = result;
    // P348 R4.1: Stop with only Claude's background work left completes no turn; the Session is free again.
    const releaseDelivery =
      result.accepted === true &&
      providerResult?.release_delivery_state === true &&
      !this.getActiveOutboxMessage(session);
    if (result.accepted !== true || releaseDelivery) {
      session._deliveryState = "ready";
      this.emitDeliveryStateNotice(session);
      this.drainOutbox(session);
    }
    return result;
  }

  // P348 R4: the background work panel (Claude Sessions only).
  getClaudeBackgroundWork(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session || typeof session.getClaudeBackgroundWork !== "function") return null;
    return session.getClaudeBackgroundWork();
  }

  stopClaudeBackgroundTask(sessionId, taskId) {
    const session = this.requireSession(sessionId);
    if (typeof session.stopBackgroundTask !== "function") {
      const error = new Error("Background task stop is available for Claude Sessions only");
      error.statusCode = 400;
      throw error;
    }
    return session.stopBackgroundTask(taskId);
  }

  waitForSessionExit(session, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      if (!session.alive) {
        resolve();
        return;
      }

      const timer = setTimeout(() => {
        cleanup();
        reject(
          new Error(`Timed out waiting for session ${session.id} to exit`)
        );
      }, timeoutMs);

      const onExit = () => {
        cleanup();
        resolve();
      };

      const cleanup = () => {
        clearTimeout(timer);
        session.off("exit", onExit);
      };

      session.on("exit", onExit);
    });
  }

  /**
   * Gracefully stop an agent's session.
   */
  async stopAgent(agentId) {
    const session = this.getAgentSession(agentId);
    if (!session) throw new Error(`No active session for agent ${agentId}`);
    await this.stopSession(session.id);
  }

  async stopSession(sessionId) {
    const session = this.requireSession(sessionId);
    // Stop must leave a durable visible cancellation for never-started user
    // prompts, while callback results retain their own recovery contract.
    session._stopping = true;
    const discarded = [];
    for (const message of session._outbox || []) {
      if (message.state !== "queued" ||
          message.routeCMatrixDelivery?.delivery_kind === "callback_result") continue;
      await this.cancelOutboxMessage(session.id, message.id);
      discarded.push(message.id);
    }
    appendTaskProviderLifecycleDiagnostic("session_stop_queued_prompts", {
      session_id: session.id, discarded_message_ids: discarded,
    });
    const agentId = session.agentId;
    const adapter = this.getAdapter(
      session.provider || session.adapterId || "claude"
    );
    const retainedProviderAuthShell =
      Boolean(session.providerAuthRequired) && session.alive !== true;
    if (retainedProviderAuthShell) {
      this.sessions.delete(session.id);
      this.removeAgentSession(agentId, session.id);
      this.desiredOpenStateOwner.remove(sessionId);
      this.desiredOpenRestoreOutcomes.delete(sessionId);
      return;
    }
    markHostTerminatingRuntime(session);
    adapter.stopSession(session);
    try {
      await this.waitForSessionExit(session);
    } catch (err) {
      this.emit(
        "runtimeEvent",
        agentId,
        this.decorateEvent(session, {
          type: "session.notice",
          provider: session.provider,
          subtype: "stop.timeout",
          error: err.message,
        })
      );
      adapter.killSession(session);
      await this.waitForSessionExit(session, 5000);
    }
    this.desiredOpenStateOwner.remove(sessionId);
    this.desiredOpenRestoreOutcomes.delete(sessionId);
  }

  // P591: the Sessions the Host is still asked to keep open; null when the
  // desired-open list cannot be read.
  listDesiredOpenSessionIds() {
    const desired = this.desiredOpenStateOwner.read();
    if (!desired.valid) return null;
    return new Set(desired.state.sessions.map((record) => record.session_id));
  }

  removeDesiredOpenSession(sessionId) {
    const state = this.desiredOpenStateOwner.remove(sessionId);
    this.desiredOpenRestoreOutcomes.delete(sessionId);
    return state;
  }

  /**
   * Force kill an agent's session.
   */
  async killAgent(agentId) {
    const session = this.getAgentSession(agentId);
    if (!session) throw new Error(`No active session for agent ${agentId}`);
    await this.killSession(session.id);
  }

  async killSession(sessionId) {
    const session = this.requireSession(sessionId);
    const adapter = this.getAdapter(
      session.provider || session.adapterId || "claude"
    );
    if (session.providerAuthRequired && session.alive !== true) {
      this.sessions.delete(session.id);
      this.removeAgentSession(session.agentId, session.id);
      return;
    }
    markHostTerminatingRuntime(session);
    adapter.killSession(session);
    await this.waitForSessionExit(session, 5000);
  }

  /**
   * Restart an agent's session with adapter-level resume support.
   * @param {string} agentId
   * @param {object} [overrides] - Optional overrides for model, permissionMode, allowDangerouslySkipPermissions, workspacePolicy
   */
  async restartAgent(agentId, overrides = {}, options = {}) {
    const session = this.getAgentSession(agentId);
    if (!session) throw new Error(`No active session for agent ${agentId}`);
    return this.restartSession(session.id, overrides, options);
  }

  async restartSession(sessionId, overrides = {}, { providerConversationEvidence = null } = {}) {
    const session = this.requireSession(sessionId);

    const cwd = session.cwd;
    const agentId = session.agentId;
    const currentProvider = session.provider || session.adapterId || "claude";
    const nextProvider = overrides.provider || currentProvider;
    const adapter = this.getAdapter(currentProvider);
    const resumeIdentityKind = getAdapterResumeIdentityKind(adapter);
    const providerAuthRequiredConversationNeverStarted =
      nextProvider === currentProvider && Boolean(session.providerAuthRequired);
    // P326 extension 2: same rule as the Host restore. A real-provider Session with no provider
    // conversation yet that no user message ever reached restarts unresumed.
    const unstartedProviderConversation =
      nextProvider === currentProvider &&
      resumeIdentityKind !== HOST_SESSION_RESUME_IDENTITY_KIND &&
      !this.getEffectiveProviderResumeId(session) &&
      (providerAuthRequiredConversationNeverStarted ||
        (typeof providerConversationEvidence === "function" &&
          providerConversationEvidence({
            session_id: session.id,
            agent_id: agentId,
          }) === "none"));
    const providerResumeId =
      nextProvider === currentProvider && !unstartedProviderConversation
        ? resumeIdentityKind === HOST_SESSION_RESUME_IDENTITY_KIND
          ? session.id
          : this.getEffectiveProviderResumeId(session) || session.id
        : undefined;
    const fixtureResumeGeneration =
      nextProvider === currentProvider &&
      resumeIdentityKind === HOST_SESSION_RESUME_IDENTITY_KIND
        ? normalizeFixtureResumeGeneration(session.fixtureResumeGeneration) + 1
        : undefined;
    const nextSessionId = session.id;
    // P326 (A1): same evidence rule as the Host restore. A Claude Session whose transcript holds no
    // user message may start a fresh conversation if Claude also confirms none exists for its id.
    const providerConversation =
      providerAuthRequiredConversationNeverStarted
        ? "none"
        : nextProvider === currentProvider &&
            currentProvider === "claude" &&
            resumeIdentityKind !== HOST_SESSION_RESUME_IDENTITY_KIND &&
            typeof providerConversationEvidence === "function"
          ? providerConversationEvidence({
              session_id: session.id,
              agent_id: agentId,
            })
        : null;
    const workspacePolicy =
      overrides.workspacePolicy ?? session.workspacePolicy;
    const assetReadablePaths =
      overrides.assetReadablePaths ?? session.assetReadablePaths ?? [];

    // Stop the session gracefully
    if (
      typeof adapter.supportsResume === "function" &&
      adapter.supportsResume() !== true
    ) {
      throw new Error(
        `Provider "${
          session.provider || session.adapterId || "claude"
        }" does not support restart/resume yet`
      );
    }
    session._hostReplacingRuntime = true;
    markHostTerminatingRuntime(session);
    if (session.providerAuthRequired && session.alive !== true) {
      this.sessions.delete(session.id);
      this.removeAgentSession(agentId, session.id);
    } else {
      adapter.stopSession(session);

      // Wait for exit
      await new Promise((resolve) => {
        if (!session.alive) return resolve();
        session.once("exit", resolve);
      });
    }

    // Start the replacement runtime and retain that same process after readiness.
    let restartedSession;
    try {
      await this.prepareProviderStart();
      // P758: the old runtime has left the Session map, and the await above lets a Resume of this Session start it
      // first. That Session stays; the restart answers a live-Session conflict instead of failing in start().
      if (this.sessions.has(nextSessionId)) {
        throw Object.assign(
          new Error(
            `Session ${nextSessionId} is already live: it was started again while this restart was preparing`
          ),
          { code: SESSION_RESTART_LIVE_SESSION_CONFLICT, statusCode: 409 }
        );
      }
      restartedSession = this.start({
        [PRESERVE_EXISTING_SESSION_NAME]:
          overrides.sessionName == null || overrides.sessionName === session.sessionName,
        agentId,
        cwd,
        provider: nextProvider,
        sessionId: nextSessionId,
        sessionName: overrides.sessionName ?? session.sessionName,
        initialLastActiveAt: session.lastActiveAt,
        initialStartedAt: session.historyCreatedAt,
        tags: overrides.tags ?? session.tags,
        resumeSessionId: providerResumeId,
        resume: providerResumeId !== undefined,
        // P333: a same-provider restart keeps the Session's model, like the
        // Host restart restore (`record.model`).
        model:
          overrides.model ??
          (nextProvider === currentProvider
            ? session.model ?? undefined
            : undefined),
        reasoningEffort: overrides.reasoningEffort ?? session.reasoningEffort,
        reasoningEffortSource:
          overrides.reasoningEffortSource ?? session.reasoningEffortSource,
        permissionMode: overrides.permissionMode,
        approvalPolicy: overrides.approvalPolicy,
        sandboxMode: overrides.sandboxMode,
        dangerousMode: overrides.dangerousMode,
        allowDangerouslySkipPermissions:
          overrides.allowDangerouslySkipPermissions ??
          session.allowDangerouslySkipPermissions,
        searchEnabled: overrides.searchEnabled ?? session.searchEnabled,
        imageInputEnabled:
          overrides.imageInputEnabled ?? session.imageInputEnabled,
        native: overrides.native ?? session.native,
        workspacePolicy,
        assetReadablePaths,
        fixtureResumeGeneration,
        startFreshIfProviderConversationMissing: providerConversation === "none",
        runtimeCapabilities:
          overrides.runtimeCapabilities ?? session.runtimeCapabilities,
        runtimeCapabilityEnv:
          overrides.runtimeCapabilityEnv ?? session.runtimeCapabilityEnv,
        runtimeCapabilityGrant:
          overrides.runtimeCapabilityGrant ?? session.runtimeCapabilityGrant,
        runtimeCapabilityRedactionValues:
          overrides.runtimeCapabilityRedactionValues ??
          session.runtimeCapabilityRedactionValues,
      });
      if (typeof restartedSession.waitUntilReady === "function") {
        await restartedSession.waitUntilReady();
      }
    } catch (err) {
      // The live Session belongs to the Resume that started it; nothing of the restart is recorded on it.
      if (err?.code === SESSION_RESTART_LIVE_SESSION_CONFLICT) throw err;
      if (
        restartedSession?.providerAuthRequired &&
        restartedSession.historyCommitted === true
      ) {
        return restartedSession;
      }
      // A replacement that cannot start or become ready is a genuine failure;
      // keep a more specific reason its own listeners already recorded.
      const outcome = this.desiredOpenRestoreOutcomes.get(nextSessionId);
      if (outcome && outcome.state !== "failed") {
        this.markDesiredOpenRestoreFailure(nextSessionId, {
          reason: "provider_runtime_restore_failed",
          error: err?.message || String(err),
        });
      }
      throw err;
    }
    return restartedSession;
  }

  snapshotHostRestartState() {
    return [...this.sessions.entries()].map(([sessionId, session]) => ({
      ...this.buildDesiredOpenSessionRecord(sessionId, session),
      runtime_capability_grant: cloneJsonObject(session.runtimeCapabilityGrant),
      native: cloneJsonObject(session.native) || session.native || null,
      notification_config: serializeHostRestartNotificationConfig(
        session.notificationConfig
      ),
      notification_config_updated_at: normalizeHostRestartString(
        session.notificationConfigUpdatedAt
      ),
      alive_before_restart: session.alive === true,
      ready_before_restart: session._ready === true,
      restore_policy: "provider_runtime_resume_on_boot",
      prompt_replay: false,
      provider_conversation_started_fresh: session.providerConversationStartedFresh
        ? { ...session.providerConversationStartedFresh }
        : null,
    }));
  }

  restoreDesiredOpenSessions({
    buildRuntimeCapabilityGrant = null,
    providerConversationEvidence = null,
    reconciliationId = null,
    sessionIds = null,
    trigger = null,
  } = {}) {
    this.pruneExpiredDesiredOpenRestoreFailures();
    const desired = this.desiredOpenStateOwner.read();
    if (!desired.valid) {
      return {
        restored: [],
        skipped: [],
        failed: [{ session_id: null, reason: desired.status }],
      };
    }
    const selectedIds = Array.isArray(sessionIds) ? new Set(sessionIds) : null;
    const eligible = [];
    const failed = [];
    for (const record of desired.state.sessions) {
      if (selectedIds && !selectedIds.has(record.session_id)) continue;
      if (record.restore_failed_reason) {
        this.desiredOpenRestoreOutcomes.set(record.session_id, {
          ...record,
          session_id: record.session_id,
          state: "failed",
          reason: record.restore_failed_reason,
          oom_confirmed: record.restore_failed_oom_confirmed === true,
        });
        continue;
      }
      this.desiredOpenRestoreOutcomes.set(record.session_id, {
        session_id: record.session_id,
        state: "restoring",
        reason: null,
        reconciliation_id: reconciliationId,
      });
      if (!existsSync(record.agent_folder)) {
        const failure = {
          session_id: record.session_id,
          agent_id: record.agent_id,
          reason: "agent_folder_missing",
        };
        failed.push(failure);
        this.desiredOpenRestoreOutcomes.set(record.session_id, {
          ...record,
          ...failure,
          state: "failed",
          reconciliation_id: reconciliationId,
        });
        continue;
      }
      eligible.push({
        ...record,
        alive_before_restart: true,
        ready_before_restart: true,
        prompt_replay: false,
      });
    }
    const result = this.restoreHostRestartState(eligible, {
      restartId: reconciliationId || `desired-open-${randomUUID()}`,
      buildRuntimeCapabilityGrant,
      providerConversationEvidence,
      trigger,
    });
    for (const entry of result.restored) {
      const session = this.getSession(entry.session_id);
      this.desiredOpenRestoreOutcomes.set(entry.session_id, {
        ...desired.state.sessions.find(
          (record) => record.session_id === entry.session_id
        ),
        session_id: entry.session_id,
        state: session?._ready === true ? "ready" : "restoring",
        reason: null,
        reconciliation_id: reconciliationId,
      });
    }
    for (const entry of result.skipped) {
      const session = this.getSession(entry.session_id);
      this.desiredOpenRestoreOutcomes.set(entry.session_id, {
        ...desired.state.sessions.find(
          (record) => record.session_id === entry.session_id
        ),
        ...entry,
        state:
          entry.reason === "already_live" && session?._ready !== true
            ? "restoring"
            : "ready",
        reconciliation_id: reconciliationId,
      });
    }
    for (const entry of result.failed) {
      this.desiredOpenRestoreOutcomes.set(entry.session_id, {
        ...desired.state.sessions.find(
          (record) => record.session_id === entry.session_id
        ),
        ...entry,
        state: "failed",
        reconciliation_id: reconciliationId,
      });
    }
    return { ...result, failed: [...failed, ...result.failed] };
  }

  restoreHostRestartState(
    sessions = [],
    {
      restartId,
      restoredAt,
      buildRuntimeCapabilityGrant = null,
      providerConversationEvidence = null,
      trigger = null,
      onSessionSettled = null,
    } = {}
  ) {
    const restored = [];
    const skipped = [];
    const failed = [];
    const timestamp = restoredAt || new Date().toISOString();
    for (const record of Array.isArray(sessions) ? sessions : []) {
      const id = typeof record?.session_id === "string" ? record.session_id : "";
      const agentId = typeof record?.agent_id === "string" ? record.agent_id : "";
      if (!id || !agentId) {
        skipped.push({ session_id: id || null, reason: "missing_session_or_agent_id" });
        continue;
      }
      if (this.sessions.has(id)) {
        skipped.push({ session_id: id, reason: "already_live" });
        continue;
      }
      const agentFolder =
        typeof record?.agent_folder === "string" ? record.agent_folder : "";
      if (!agentFolder) {
        failed.push({
          session_id: id,
          agent_id: agentId,
          reason: "missing_agent_folder",
        });
        continue;
      }
      if (!existsSync(agentFolder)) {
        failed.push({
          session_id: id,
          agent_id: agentId,
          reason: "agent_folder_missing",
        });
        continue;
      }
      const wasLiveOrReady =
        record.alive_before_restart === true ||
        record.ready_before_restart === true;
      if (!wasLiveOrReady) {
        skipped.push({
          session_id: id,
          agent_id: agentId,
          reason: "not_live_or_ready_before_restart",
        });
        continue;
      }
      const provider = record.provider || "claude";
      let adapter;
      try {
        adapter = this.getAdapter(provider);
      } catch (err) {
        failed.push({
          session_id: id,
          agent_id: agentId,
          provider,
          reason: "provider_adapter_unavailable",
          error: err.message || String(err),
        });
        continue;
      }
      if (
        typeof adapter.supportsResume !== "function" ||
        adapter.supportsResume() !== true
      ) {
        failed.push({
          session_id: id,
          agent_id: agentId,
          provider,
          reason: "provider_resume_unsupported",
        });
        continue;
      }
      const resumeIdentityKind = getAdapterResumeIdentityKind(adapter);
      const providerResumeId =
        resumeIdentityKind === HOST_SESSION_RESUME_IDENTITY_KIND
          ? resolveAdapterResumeIdentityFromHistory(adapter, record)
          : provider === "codex"
            ? normalizeProviderMetadataId(record.provider_thread_id) ||
              normalizeProviderMetadataId(record.provider_resume_id)
            : normalizeProviderMetadataId(record.provider_resume_id);
      // P326 extension 2: a real-provider Session that no user message ever reached has no provider
      // conversation to resume (Codex creates its thread on the first message); start it unresumed.
      const unstartedProviderConversation =
        !providerResumeId &&
        resumeIdentityKind !== HOST_SESSION_RESUME_IDENTITY_KIND &&
        typeof providerConversationEvidence === "function" &&
        providerConversationEvidence({ session_id: id, agent_id: agentId, record }) === "none";
      if (!providerResumeId && !unstartedProviderConversation) {
        failed.push({
          session_id: id,
          agent_id: agentId,
          provider,
          reason: "provider_resume_metadata_missing",
        });
        continue;
      }
      // P326: a Claude Session whose transcript holds no user message never started a Claude
      // conversation; its restore may start one fresh if Claude also confirms none exists.
      const providerConversation =
        provider === "claude" &&
        resumeIdentityKind !== HOST_SESSION_RESUME_IDENTITY_KIND &&
        typeof providerConversationEvidence === "function"
          ? providerConversationEvidence({ session_id: id, agent_id: agentId, record })
          : null;
      const runtimeCapabilities =
        record.runtime_capabilities && typeof record.runtime_capabilities === "object"
          ? JSON.parse(JSON.stringify(record.runtime_capabilities))
          : {};
      let runtimeGrant = { env: {}, metadata: null, redactionValues: [] };
      if (typeof buildRuntimeCapabilityGrant === "function") {
        try {
          runtimeGrant = buildRuntimeCapabilityGrant({
            sessionId: id,
            agentId,
            capabilities: runtimeCapabilities,
            record,
          }) || runtimeGrant;
        } catch (err) {
          failed.push({
            session_id: id,
            agent_id: agentId,
            provider,
            reason: "runtime_capability_grant_failed",
            error: err.message || String(err),
          });
          continue;
        }
      }
      const restoredNotificationConfig = normalizeHostRestartNotificationConfig(
        record.notification_config || record.notificationConfig
      );
      const restoredNotificationConfigUpdatedAt =
        normalizeHostRestartString(record.notification_config_updated_at) ||
        normalizeHostRestartString(record.notificationConfigUpdatedAt);
      // P365: one start line per restore attempt, joined to its later lines
      // by attempt_id and to its restore pass by restore_id.
      const providerStartupAttemptId = randomUUID();
      const providerStartupRestore = {
        restore_id: restartId || null,
        trigger: trigger || null,
      };
      logProviderStartupEvent(
        buildProviderStartupRequestEvent({
          attemptId: providerStartupAttemptId,
          provider,
          agentId,
          cwd: agentFolder,
          sessionId: id,
          phase: "restore",
          restore: providerStartupRestore,
        })
      );
      let session;
      try {
        session = this.start({
          [PRESERVE_EXISTING_SESSION_NAME]: true,
          agentId,
          cwd: agentFolder,
          provider,
          sessionId: id,
          sessionName: record.session_name || id,
          initialLastActiveAt: record.last_active_at,
          initialStartedAt: record.started_at,
          tags: canonicalSessionTags(record),
          providerStartupAttemptId,
          providerStartupRestore,
          resumeSessionId: unstartedProviderConversation ? undefined : providerResumeId,
          resume: !unstartedProviderConversation,
          fixtureResumeGeneration:
            resumeIdentityKind === HOST_SESSION_RESUME_IDENTITY_KIND
              ? normalizeFixtureResumeGeneration(
                  record.fixture_resume_generation
                ) + 1
              : undefined,
          model: record.model ?? undefined,
          reasoningEffort: record.reasoning_effort ?? undefined,
          reasoningEffortSource:
            record.reasoning_effort_source ?? undefined,
          ...resolveRestoredProviderPermission(
            provider,
            record,
            isProviderPermissionDebugModeEnabled(readConfig())
          ),
          dangerousMode: record.dangerous_mode === true,
          allowDangerouslySkipPermissions:
            record.allow_dangerously_skip_permissions === true,
          searchEnabled: record.search_enabled === true,
          imageInputEnabled: record.image_input_enabled === true,
          native: record.native || undefined,
          workspacePolicy: record.workspace_policy ?? undefined,
          assetReadablePaths: Array.isArray(record.asset_readable_paths)
            ? record.asset_readable_paths
            : [],
          runtimeCapabilities,
          runtimeCapabilityEnv: runtimeGrant.env || {},
          runtimeCapabilityGrant: runtimeGrant.metadata || null,
          runtimeCapabilityRedactionValues: runtimeGrant.redactionValues || [],
          startFreshIfProviderConversationMissing: providerConversation === "none",
        });
      } catch (err) {
        failed.push({
          session_id: id,
          agent_id: agentId,
          provider,
          provider_resume_id: providerResumeId,
          reason: "provider_runtime_resume_start_failed",
          error: err.message || String(err),
        });
        continue;
      }
      if (restoredNotificationConfig) {
        session.notificationConfig = restoredNotificationConfig;
      }
      if (restoredNotificationConfigUpdatedAt) {
        session.notificationConfigUpdatedAt =
          restoredNotificationConfigUpdatedAt;
      }
      session.hostRestartRestore = {
        restart_id: restartId || null,
        restored_at: timestamp,
        restore_policy: "provider_runtime_resume_on_boot",
        restore_status:
          session._ready === true ? "provider_runtime_ready" : "provider_runtime_starting",
        prompt_replay: false,
        provider_transport_restore_attempted: true,
        provider_transport_restored: session._ready === true,
      };
      session.bookkeepingWarnings = [
        ...(session.bookkeepingWarnings || []),
        "host_restart_restore: provider runtime resume attempted on boot",
      ];

      let settledReported = false;
      const reportSettled = (outcome, reason = null) => {
        if (settledReported || typeof onSessionSettled !== "function") return;
        settledReported = true;
        onSessionSettled({ session_id: id, agent_id: agentId, provider, outcome, reason });
      };
      const markProviderRuntimeRestored = () => {
        if (!session.hostRestartRestore) return;
        session.hostRestartRestore.restore_status = "provider_runtime_ready";
        session.hostRestartRestore.provider_transport_restored = true;
        reportSettled("ready");
      };
      const markProviderRuntimeFailed = (err) => {
        if (!session.hostRestartRestore) return;
        if (session.hostRestartRestore.provider_transport_restored === true) {
          return;
        }
        const stages = this.getProviderStartupDiagnostic(id)?.readiness_stage_timings || {};
        const failedStage = Object.values(stages).find(stage => stage?.error_code);
        const reason = err?.code || failedStage?.error_code || err?.message || String(err || "provider runtime restore failed");
        reportSettled("failed", reason);
        session.hostRestartRestore.restore_status =
          "provider_runtime_restore_failed";
        session.hostRestartRestore.provider_transport_restored = false;
        session.hostRestartRestore.restore_error = reason;
      };
      if (session._ready === true) {
        markProviderRuntimeRestored();
      }
      session.on("event", (event) => {
        if (event?.type === "session.ready") {
          markProviderRuntimeRestored();
        }
      });
      session.on("error", (err) => {
        markProviderRuntimeFailed(err);
        // P773: a failed restore must not leave a provider process that stays
        // alive but never ready (the adapter normally ends it itself).
        if (session._ready !== true && session.alive === true &&
            session._terminatingIntentionally !== true && this.sessions.get(id) === session) {
          this.killSession(id).catch((killError) => {
            console.warn(`[host-restart-restore] Could not stop failed runtime ${id}: ${killError.message}`);
          });
        }
      });
      session.on("exit", () => {
        markProviderRuntimeFailed("provider runtime exited before restore ready");
      });

      try {
        updateSessionRecord(id, {
          session_id: id,
          session_name: session.sessionName,
          parent_session_id: session.parentSessionId || null,
          tags: canonicalSessionTags(session),
          agent_id: agentId,
          agent_folder: session.cwd,
          runtime: session.provider,
          model: session.model,
          provider_resume_id: this.getEffectiveProviderResumeId(session),
          provider_thread_id: session.threadId || providerResumeId || null,
          provider_transport: session.transport || null,
          created_at: session.historyCreatedAt,
          last_active_at: session.lastActiveAt,
        });
      } catch {
        // The normal start path already wrote the record when possible.
      }
      restored.push({
        session_id: id,
        agent_id: agentId,
        provider,
        provider_resume_id: this.getEffectiveProviderResumeId(session),
        provider_thread_id: session.threadId || providerResumeId || null,
        restore_policy: "provider_runtime_resume_on_boot",
        restored_as_runtime: true,
        provider_transport_restore_attempted: true,
        provider_transport_restored: session._ready === true,
        prompt_replay: false,
      });
    }
    for (const failure of failed) {
      if (!failure.session_id) continue;
      const record = sessions.find(
        (entry) => entry?.session_id === failure.session_id
      );
      const outcome = this.finalizeDesiredOpenRestoreFailure(failure.session_id, {
        ...(record || {}),
        ...failure,
        reason: failure.reason,
        reconciliation_id: restartId || null,
      });
      // Keep the reconciliation result used by Host Preferences aligned with
      // the durable restore record when the exit handler captured a stronger
      // signal diagnosis before the restore waiter returned its fallback.
      if (outcome?.reason) failure.reason = outcome.reason;
    }
    return { restored, skipped, failed };
  }

  /**
   * Stop all sessions.
   */
  async stopAll() {
    this.stopDesiredOpenRestoreFailurePruneTimer();
    const adapterShutdowns = new Map();
    for (const session of [...this.sessions.values()]) {
      markHostTerminatingRuntime(session);
      const adapter = this.getAdapter(
        session.provider || session.adapterId || "claude"
      );
      if (typeof adapter.shutdown === "function") {
        if (!adapterShutdowns.has(adapter)) {
          adapterShutdowns.set(adapter, adapter.shutdown());
        }
      } else {
        adapter.stopSession(session);
      }
    }
    await Promise.all(adapterShutdowns.values());
  }

  /**
   * List active sessions with agent mapping.
   */
  list() {
    return [...this.sessions.entries()].map(([id, s]) => ({
      sessionId: id,
      sessionName: s.sessionName || null,
      tags: canonicalSessionTags(s),
      agentId: s.agentId,
      provider: s.provider || "claude",
      cwd: s.cwd,
      model: currentModelSelection(s).model,
      reasoningEffort: currentModelSelection(s).reasoning_effort,
      permissionMode: s.permissionMode ?? null,
      approvalPolicy: s.approvalPolicy ?? null,
      sandboxMode: s.sandboxMode ?? null,
      dangerousMode: s.dangerousMode === true,
      alive: s.alive,
      ready: s._ready,
      chatShellReady: s.chatShellReady === true,
      providerReady: s.providerReady === true,
      providerAuthRequired: s.providerAuthRequired || null,
      capabilities: s.capabilities || {},
      runtimeCapabilities: s.runtimeCapabilities || {},
      runtimeCapabilityGrant: s.runtimeCapabilityGrant || null,
      allowDangerouslySkipPermissions:
        s.allowDangerouslySkipPermissions === true,
      searchEnabled: s.searchEnabled === true,
      imageInputEnabled: s.imageInputEnabled === true,
      native: s.native || {
        args: [],
        configOverrides: {},
        commands: [],
        profile: null,
      },
      workspacePolicy: s.workspacePolicy,
      providerResumeId: this.getEffectiveProviderResumeId(s),
      providerThreadId: s.threadId || null,
      transport: s.transport || null,
      toolsCount: Number.isInteger(s.toolsCount) ? s.toolsCount : null,
      startedAt: s.historyCreatedAt || null,
      lastActiveAt: s.lastActiveAt || s.historyCreatedAt || null,
      hostRestartRestore: s.hostRestartRestore || null,
      modelSwitch: serializeModelSwitch(s),
    }));
  }

  occupiedSessionNames({ excludeSessionId } = {}) {
    const names = new Set();
    const add = (id, value) => {
      const name = normalizeSessionName(value);
      if (name && id !== excludeSessionId) names.add(name.toLowerCase());
    };
    for (const [id, session] of this.sessions) add(id, session.sessionName);
    for (const row of getSessionHistory()) add(row.session_id, row.session_name);
    return names;
  }

  hasSessionName(name, options) {
    return this.occupiedSessionNames(options).has(name.toLowerCase());
  }

  decorateEvent(session, event) {
    const decorated = {
      agentId: session.agentId,
      sessionId: session.id,
      provider: session.provider || "claude",
      reasoning_effort: session.reasoningEffort ?? null,
      created_at: event.created_at || new Date().toISOString(),
      ...event,
    };
    return redactRuntimeCapabilityPayload(
      decorated,
      normalizeRedactionValues(session.runtimeCapabilityRedactionValues)
    );
  }
}
