// P555 (B29/B43) & P881: scoped uninstall ends only this Host's own Terminal tmux
// servers (including verified retained private-tmux versions and verified adopted
// legacy sockets owned by this configDir), removes its own ~/.otx/hosts/<id> folder
// when no preserved/busy/incompatible sockets remain, and optionally prunes unused
// private-tmux cache copies without disturbing sibling Hosts, user tmux, or active
// rollback dependencies.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { hostSocketKey } from "./terminal-session-manager.mjs";
import {
  buildPrivateTmuxEnv,
  classifyTmuxError,
  isTmuxControlFailure,
  isTmuxServerConfirmedGone,
  privateTmuxTargetKey,
  pruneUnusedPrivateTmuxRuntimes,
  resolveBundledPrivateTmux,
  resolveRetainedPrivateTmux,
} from "./private-tmux-runtime.mjs";

const REGISTRY_SUFFIX = ".terminal.json";
const IDLE_SHELLS = new Set(["sh", "bash", "zsh", "fish", "dash"]);

function removeIfEmpty(path) {
  try {
    rmdirSync(path);
    return true;
  } catch (error) {
    if (["ENOTEMPTY", "EEXIST", "ENOENT"].includes(error.code)) return false;
    throw error;
  }
}

function parseTmuxEnv(output) {
  const values = {};
  for (const line of String(output || "").split(/\r?\n/)) {
    if (!line || line.startsWith("-")) continue;
    const at = line.indexOf("=");
    if (at > 0) values[line.slice(0, at)] = line.slice(at + 1);
  }
  return values;
}

function isIdleShellCommand(command) {
  const trimmed = String(command ?? "").trim();
  if (!trimmed) return false;
  const name = basename(trimmed).replace(/^-/, "");
  return Boolean(name) && IDLE_SHELLS.has(name);
}

// P881 fix-r3: require positive, unambiguous proof that every pane row is valid
// (`<0|1>|<non-empty-command>` with exact field count === 2) before inferring idle.
// Any empty, blank-mixed, missing-field, extra-delimiter, invalid-flag, or empty-command
// row fails closed as `uncertain` so live jobs are never terminated on ambiguous output.
export function classifyPaneListOutput(stdout) {
  const raw = String(stdout ?? "");
  const normalized = raw.replace(/\r?\n$/, "");
  if (!normalized) return { state: "uncertain", reason: "empty_pane_list" };
  const lines = normalized.split(/\r?\n/);
  if (lines.length === 0) return { state: "uncertain", reason: "empty_pane_list" };

  let anyBusy = false;
  for (const line of lines) {
    if (!line) return { state: "uncertain", reason: "empty_pane_row" };
    const parts = line.split("|");
    if (parts.length !== 2) return { state: "uncertain", reason: "invalid_pane_field_count" };
    const [deadFlag, rawCmd] = parts;
    if (deadFlag !== "0" && deadFlag !== "1") {
      return { state: "uncertain", reason: "invalid_pane_dead_flag" };
    }
    const trimmedCmd = rawCmd.trim();
    if (!trimmedCmd) {
      return { state: "uncertain", reason: "empty_pane_command" };
    }
    if (deadFlag === "0" && !isIdleShellCommand(trimmedCmd)) {
      anyBusy = true;
    }
  }
  return anyBusy
    ? { state: "busy", reason: "active_foreground_command" }
    : { state: "idle", reason: "all_panes_idle_or_dead" };
}

function resolveDefaultCleanupClient({ packageRoot, tmuxCommand, platform, arch }) {
  // Explicit tmuxCommand string (including "" in P555/P571 tests) takes precedence
  // when packageRoot is not supplied. Never search PATH.
  if (typeof tmuxCommand === "string" && tmuxCommand.trim()) {
    return { command: tmuxCommand.trim(), env: process.env, error: null };
  }
  if (packageRoot) {
    try {
      const bundled = resolveBundledPrivateTmux({
        packageRoot,
        platform: platform || process.platform,
        arch: arch || process.arch,
      });
      return {
        command: bundled.binaryPath,
        env: buildPrivateTmuxEnv({ terminfoDir: bundled.terminfoDir }),
        error: null,
      };
    } catch (error) {
      return { command: "", env: process.env, error };
    }
  }
  return { command: "", env: process.env, error: null };
}

function resolveClientForSocket({
  metadata,
  defaultClient,
  sharedRoot,
  platform,
  arch,
}) {
  if (metadata?.tmux_runtime_key) {
    try {
      const retained = resolveRetainedPrivateTmux({
        sharedSocketRoot: sharedRoot,
        targetKey: metadata.tmux_target_key || privateTmuxTargetKey(platform, arch),
        runtimeKey: metadata.tmux_runtime_key,
      });
      if (retained) {
        return {
          command: retained.binaryPath,
          env: buildPrivateTmuxEnv({ terminfoDir: retained.terminfoDir }),
          legacyFallback: metadata.legacy_tmux_command || null,
        };
      }
    } catch (error) {
      return { command: "", env: process.env, error, legacyFallback: null };
    }
  }
  if (defaultClient.command) {
    return {
      command: defaultClient.command,
      env: defaultClient.env,
      legacyFallback: metadata?.legacy_tmux_command || null,
    };
  }
  if (
    metadata?.legacy_tmux_command &&
    isAbsolute(metadata.legacy_tmux_command) &&
    existsSync(metadata.legacy_tmux_command)
  ) {
    return {
      command: metadata.legacy_tmux_command,
      env: process.env,
      legacyFallback: null,
    };
  }
  return {
    command: "",
    env: process.env,
    error: defaultClient.error || null,
    legacyFallback: null,
  };
}

function runTmuxSync(spawn, client, socket, args) {
  const result = spawn(client.command, ["-f", "/dev/null", "-S", socket, ...args], {
    encoding: "utf8",
    env: client.env,
  });
  const errObj = result.error || (result.status !== 0 ? {
    message: String(result.stderr || result.stdout || `exit ${result.status}`).trim(),
    stderr: String(result.stderr || ""),
    stdout: String(result.stdout || ""),
  } : null);
  if (
    errObj &&
    classifyTmuxError(errObj).kind === "protocol_mismatch" &&
    client.legacyFallback &&
    isAbsolute(client.legacyFallback) &&
    existsSync(client.legacyFallback)
  ) {
    return spawn(client.legacyFallback, ["-f", "/dev/null", "-S", socket, ...args], {
      encoding: "utf8",
      env: client.env,
    });
  }
  return result;
}

function inspectSpawnOutcome(result) {
  if (result.error) {
    return { ok: false, errorObj: result.error, classified: classifyTmuxError(result.error) };
  }
  if (result.status === 0) {
    return { ok: true, errorObj: null, classified: { kind: "none", detail: "" } };
  }
  const errorObj = {
    message: String(result.stderr || result.stdout || `exit ${result.status}`).trim(),
    stderr: String(result.stderr || ""),
    stdout: String(result.stdout || ""),
  };
  return { ok: false, errorObj, classified: classifyTmuxError(errorObj) };
}

export function removeHostTerminals({
  configDir,
  homePath,
  tmuxCommand,
  packageRoot = null,
  preserveBusy = false,
  prunePrivateTmux = false,
  protectedRuntimeKeys = [],
  listRunningCommandLines,
  platform = process.platform,
  arch = process.arch,
  spawn = spawnSync,
} = {}) {
  if (!configDir || !homePath) {
    throw new Error("Host terminal cleanup requires the config folder and home folder.");
  }
  const resolvedConfigDir = resolve(configDir);
  const shared = join(homePath, ".otx");
  const hostRoot = join(shared, "hosts", hostSocketKey(resolvedConfigDir));
  const includeExtendedFields = Boolean(preserveBusy || prunePrivateTmux);

  if (!existsSync(hostRoot)) {
    // When the target Host itself is absent, do NOT trigger unsafe pruning if
    // process or sibling ownership inspection is inconclusive (pruneUnusedPrivateTmuxRuntimes
    // fails closed with pruningDeferred: true).
    const pruned = prunePrivateTmux
      ? pruneUnusedPrivateTmuxRuntimes({
          sharedSocketRoot: shared,
          protectedRuntimeKeys,
          listRunningCommandLines,
        })
      : null;
    const base = { host_root: hostRoot, removed: false, ended_servers: 0, already_ended: 0 };
    return includeExtendedFields
      ? {
          ...base,
          preserved_busy: 0,
          preserved_uncertain: 0,
          ...(pruned ? { pruned_private_tmux: pruned, pruning_deferred: Boolean(pruned.pruningDeferred) } : {}),
        }
      : base;
  }

  const defaultClient = resolveDefaultCleanupClient({ packageRoot, tmuxCommand, platform, arch });

  // Index registry metadata inside hostRoot (including any P451 adopted legacy sockets
  // whose socket_path lives in shared root ~/.otx/<8hex>.sock and explicitly belongs to this configDir).
  const metadataBySocket = new Map();
  const registryPathBySocket = new Map();
  const ownedLegacySockets = [];
  for (const name of readdirSync(hostRoot)) {
    if (!name.endsWith(REGISTRY_SUFFIX)) continue;
    const regPath = join(hostRoot, name);
    try {
      const meta = JSON.parse(readFileSync(regPath, "utf8"));
      if (meta && typeof meta.socket_path === "string" && meta.socket_path) {
        const normalizedSock = resolve(meta.socket_path);
        metadataBySocket.set(normalizedSock, meta);
        registryPathBySocket.set(normalizedSock, regPath);
        if (
          meta.host_config_dir &&
          resolve(meta.host_config_dir) === resolvedConfigDir &&
          !normalizedSock.startsWith(`${resolve(hostRoot)}/`) &&
          existsSync(normalizedSock) &&
          lstatSync(normalizedSock).isSocket()
        ) {
          ownedLegacySockets.push(normalizedSock);
        }
      }
    } catch {
      // Malformed metadata will still be cleaned if hostRoot is removed after all sockets are handled.
    }
  }

  const directSockets = readdirSync(hostRoot)
    .map((name) => resolve(join(hostRoot, name)))
    .filter((path) => {
      try {
        return lstatSync(path).isSocket();
      } catch {
        return false;
      }
    });

  const allTargets = [
    ...directSockets.map((socket) => ({ socket, isLegacyShared: false })),
    ...ownedLegacySockets.map((socket) => ({ socket, isLegacyShared: true })),
  ];

  let ended = 0;
  let gone = 0;
  let preservedBusy = 0;
  let preservedUncertain = 0;
  const keptSockets = new Set();
  const keptRuntimeKeys = new Set(
    (protectedRuntimeKeys || []).filter((key) => typeof key === "string" && key.trim())
  );

  for (const target of allTargets) {
    const { socket, isLegacyShared } = target;
    const metadata = metadataBySocket.get(socket) || null;
    const client = resolveClientForSocket({
      metadata,
      defaultClient,
      sharedRoot: shared,
      platform,
      arch,
    });

    if (!client.command) {
      if (preserveBusy) {
        // Cannot positively prove server is idle -> preserve socket, metadata & runtime.
        preservedBusy += 1;
        preservedUncertain += 1;
        keptSockets.add(socket);
        if (metadata?.tmux_runtime_key) keptRuntimeKeys.add(metadata.tmux_runtime_key);
        continue;
      }
      if (client.error) {
        throw new Error(
          `tmux was not found or is invalid (${classifyTmuxError(client.error).kind}), so this Host's Terminal sessions in ${hostRoot} cannot be ended: ${client.error.message}`
        );
      }
      throw new Error(`tmux was not found, so this Host's Terminal sessions in ${hostRoot} cannot be ended.`);
    }

    // For adopted legacy sockets living outside hostRoot (in shared ~/.otx/),
    // verify the live server's OYSTERUN_CONFIG_DIR still proves ownership before killing.
    if (isLegacyShared) {
      const envCheck = runTmuxSync(spawn, client, socket, ["show-environment", "-g"]);
      const envOutcome = inspectSpawnOutcome(envCheck);
      if (!envOutcome.ok) {
        if (isTmuxServerConfirmedGone(envOutcome.errorObj)) {
          rmSync(socket, { force: true });
          const regPath = registryPathBySocket.get(socket);
          if (regPath) rmSync(regPath, { force: true });
          gone += 1;
          continue;
        }
        throw new Error(
          `Cannot verify ownership of adopted legacy socket ${socket} (${envOutcome.classified.kind}): ${envOutcome.classified.detail}`
        );
      }
      const envMap = parseTmuxEnv(envCheck.stdout);
      if (!envMap.OYSTERUN_CONFIG_DIR || resolve(envMap.OYSTERUN_CONFIG_DIR) !== resolvedConfigDir) {
        // Ownership unproven -> do NOT kill or unlink the shared-root socket.
        continue;
      }
    }

    if (preserveBusy) {
      const paneCheck = runTmuxSync(spawn, client, socket, [
        "list-panes",
        "-a",
        "-F",
        "#{pane_dead}|#{pane_current_command}",
      ]);
      const paneOutcome = inspectSpawnOutcome(paneCheck);
      if (paneOutcome.ok) {
        const paneState = classifyPaneListOutput(paneCheck.stdout);
        if (paneState.state === "uncertain" || paneState.state === "busy") {
          preservedBusy += 1;
          if (paneState.state === "uncertain") preservedUncertain += 1;
          keptSockets.add(socket);
          if (metadata?.tmux_runtime_key) keptRuntimeKeys.add(metadata.tmux_runtime_key);
          continue;
        }
      } else if (isTmuxServerConfirmedGone(paneOutcome.errorObj)) {
        gone += 1;
        rmSync(socket, { force: true });
        const regPath = registryPathBySocket.get(socket);
        if (regPath) rmSync(regPath, { force: true });
        continue;
      } else {
        // Pane/process query failed (permission denied, connection loss, protocol mismatch,
        // or command error): busy/idle state is unproven -> preserve job, socket, and metadata!
        preservedBusy += 1;
        preservedUncertain += 1;
        keptSockets.add(socket);
        if (metadata?.tmux_runtime_key) keptRuntimeKeys.add(metadata.tmux_runtime_key);
        continue;
      }
    }

    const result = runTmuxSync(spawn, client, socket, ["kill-server"]);
    const outcome = inspectSpawnOutcome(result);
    if (outcome.ok) {
      ended += 1;
      if (isLegacyShared) rmSync(socket, { force: true });
    } else if (isTmuxServerConfirmedGone(outcome.errorObj)) {
      gone += 1;
      if (isLegacyShared) rmSync(socket, { force: true });
    } else {
      // Never unlink socket, delete metadata, or report closed on ambiguous/permission/control errors.
      throw new Error(
        `tmux kill-server failed for ${socket} (${outcome.classified.kind}): ${outcome.classified.detail || `exit ${result.status}`}`
      );
    }

    if (preserveBusy) {
      rmSync(socket, { force: true });
      const regPath = registryPathBySocket.get(socket);
      if (regPath) rmSync(regPath, { force: true });
    }
  }

  let removedHostRoot = false;
  if (keptSockets.size === 0) {
    rmSync(hostRoot, { recursive: true, force: true });
    if (existsSync(hostRoot)) throw new Error(`Host terminal folder remains: ${hostRoot}`);
    removedHostRoot = true;
    removeIfEmpty(join(shared, "hosts"));
  }

  const pruned = prunePrivateTmux
    ? pruneUnusedPrivateTmuxRuntimes({
        sharedSocketRoot: shared,
        protectedRuntimeKeys: [...keptRuntimeKeys],
        listRunningCommandLines,
        deferReason: preservedUncertain > 0 ? "uncertain_target_terminal_state" : null,
      })
    : null;

  if (removedHostRoot) {
    removeIfEmpty(shared);
  }

  const base = {
    host_root: hostRoot,
    removed: removedHostRoot,
    ended_servers: ended,
    already_ended: gone,
  };
  return includeExtendedFields
    ? {
        ...base,
        preserved_busy: preservedBusy,
        preserved_uncertain: preservedUncertain,
        ...(pruned ? { pruned_private_tmux: pruned, pruning_deferred: Boolean(pruned.pruningDeferred) } : {}),
      }
    : base;
}
