// P555 (B29/B43) & P881: scoped uninstall ends only this Host's own Terminal tmux
// servers (including verified retained private-tmux versions and verified adopted
// legacy sockets owned by this configDir), removes its own ~/.otx/hosts/<id> folder
// when no preserved/busy/incompatible sockets remain, and optionally prunes unused
// private-tmux cache copies without disturbing sibling Hosts, user tmux, or active
// rollback dependencies.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmdirSync, rmSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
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

// Reject empty, whitespace-padded/containing, control-char, zero-width, or
// Unicode line/paragraph/space characters BEFORE any normalization.
const MALFORMED_PANE_CMD_RE = /[\s\u0000-\u001f\u007f-\u009f\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]|\p{Cf}|\p{Zl}|\p{Zp}/u;

function hasMalformedPaneCommand(rawCmd) {
  return typeof rawCmd !== "string" || rawCmd.length === 0 || MALFORMED_PANE_CMD_RE.test(rawCmd);
}

function isIdleShellCommand(command) {
  if (hasMalformedPaneCommand(command)) return false;
  const name = basename(command).replace(/^-/, "");
  return Boolean(name) && IDLE_SHELLS.has(name);
}

// P881 fix-r4: require positive, unambiguous proof that every pane row is valid
// (`<0|1>|<command>` for 2-field unit checks or `<0|1>|<pane_pid>|<command>` when
// requirePid is true) with zero leading/trailing whitespace, control chars, or
// Unicode zero-width/separator chars before inferring idle. Any malformed row
// fails closed as `uncertain` so live jobs are preserved AND pruning is deferred.
export function classifyPaneListOutput(stdout, { requirePid = false } = {}) {
  const raw = String(stdout ?? "");
  // Strip at most ONE standard POSIX line terminator (`\n`); preserve any
  // literal `\r` (e.g. `sh\r\n` -> `sh\r`) or internal blank lines so malformed
  // command fields fail closed as `uncertain`.
  const normalized = raw.endsWith("\n") ? raw.slice(0, -1) : raw;
  if (!normalized) return { state: "uncertain", reason: "empty_pane_list", panes: [] };
  const lines = normalized.split("\n");
  if (lines.length === 0) return { state: "uncertain", reason: "empty_pane_list", panes: [] };

  const expectedFields = requirePid ? 3 : 2;
  const panes = [];
  let anyBusy = false;
  for (const line of lines) {
    if (!line) return { state: "uncertain", reason: "empty_pane_row", panes: [] };
    const parts = line.split("|");
    if (parts.length !== expectedFields) {
      return { state: "uncertain", reason: "invalid_pane_field_count", panes: [] };
    }
    const deadFlag = parts[0];
    if (deadFlag !== "0" && deadFlag !== "1") {
      return { state: "uncertain", reason: "invalid_pane_dead_flag", panes: [] };
    }
    let pid = null;
    let rawCmd;
    if (requirePid) {
      const rawPid = parts[1];
      if (!/^[1-9]\d*$/.test(rawPid)) {
        return { state: "uncertain", reason: "invalid_pane_pid", panes: [] };
      }
      pid = Number(rawPid);
      rawCmd = parts[2];
    } else {
      rawCmd = parts[1];
    }
    if (hasMalformedPaneCommand(rawCmd)) {
      return { state: "uncertain", reason: "malformed_pane_command", panes: [] };
    }
    const dead = deadFlag === "1";
    panes.push({ dead, pid, command: rawCmd });
    if (!dead && !isIdleShellCommand(rawCmd)) {
      anyBusy = true;
    }
  }
  return anyBusy
    ? { state: "busy", reason: "active_foreground_command", panes }
    : { state: "idle", reason: "all_panes_idle_or_dead", panes };
}

const TRUSTED_SHELL_DIRS = new Set([
  "/bin",
  "/usr/bin",
  "/usr/local/bin",
  "/opt/homebrew/bin",
  "/run/current-system/sw/bin",
]);
const IDLE_INTERACTIVE_SHELL_FLAGS = new Set([
  "-l",
  "-i",
  "--login",
  "--interactive",
  "--posix",
  "--noprofile",
  "--norc",
  "-f",
  "--no-rcs",
]);

function readRegisteredShellPaths() {
  const registered = new Set();
  try {
    const raw = readFileSync("/etc/shells", "utf8");
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#") || !isAbsolute(trimmed)) continue;
      registered.add(trimmed);
      try {
        registered.add(realpathSync(trimmed));
      } catch {
        // Ignore entries that do not exist on disk.
      }
    }
  } catch {
    // /etc/shells may be absent in minimal containers; fall back to TRUSTED_SHELL_DIRS.
  }
  return registered;
}

function isVerifiedShellBinaryPath(candidatePath, registeredShells) {
  if (typeof candidatePath !== "string" || !isAbsolute(candidatePath) || hasMalformedPaneCommand(candidatePath)) {
    return false;
  }
  let resolvedPath;
  try {
    resolvedPath = realpathSync(candidatePath);
  } catch {
    return false;
  }
  if (hasMalformedPaneCommand(resolvedPath)) return false;
  const resolvedBase = basename(resolvedPath).replace(/^-/, "");
  if (!IDLE_SHELLS.has(resolvedBase)) return false;
  return (
    registeredShells.has(candidatePath) ||
    registeredShells.has(resolvedPath) ||
    TRUSTED_SHELL_DIRS.has(dirname(candidatePath)) ||
    TRUSTED_SHELL_DIRS.has(dirname(resolvedPath))
  );
}

function defaultInspectLivePaneProcesses(livePanes, { platform = process.platform } = {}) {
  const psKernelCol = platform === "darwin" ? "ucomm=" : "comm=";
  const tableRes = spawnSync("/bin/ps", ["-axo", `pid=,ppid=,${psKernelCol}`], {
    encoding: "utf8",
    timeout: 5_000,
  });
  if (tableRes.error || tableRes.status !== 0) {
    return { state: "uncertain", reason: "pane_process_inspection_failed" };
  }
  const byPid = new Map();
  const childrenByPpid = new Map();
  for (const line of String(tableRes.stdout || "").split("\n")) {
    if (!line.trim()) continue;
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    // macOS `ps -o ucomm=` right-pads to 16 chars; untrimmed exact-path/whitespace
    // validation is enforced strictly on `comm=` below.
    const kernelName = match[3].trim();
    byPid.set(pid, { ppid, kernelName });
    if (!childrenByPpid.has(ppid)) childrenByPpid.set(ppid, new Set());
    childrenByPpid.get(ppid).add(pid);
  }
  if (byPid.size === 0) {
    return { state: "uncertain", reason: "pane_process_table_empty" };
  }

  const registeredShells = readRegisteredShellPaths();

  for (const pane of livePanes) {
    const proc = byPid.get(pane.pid);
    if (!proc) {
      return { state: "uncertain", reason: "pane_pid_missing_in_ps" };
    }
    const children = childrenByPpid.get(pane.pid);
    if (children && children.size > 0) {
      return { state: "busy", reason: "pane_shell_has_child_process" };
    }
    // Check OS executable identity before allowing idle classification.
    const detailRes = spawnSync("/bin/ps", ["-p", String(pane.pid), "-o", "comm="], {
      encoding: "utf8",
      timeout: 5_000,
    });
    if (detailRes.error || detailRes.status !== 0) {
      return { state: "uncertain", reason: "pane_process_comm_inspection_failed" };
    }
    const rawCommOut = String(detailRes.stdout || "");
    const rawComm = rawCommOut.endsWith("\n") ? rawCommOut.slice(0, -1) : rawCommOut;
    if (hasMalformedPaneCommand(rawComm)) {
      return { state: "uncertain", reason: "pane_process_comm_malformed" };
    }
    if (isAbsolute(rawComm)) {
      if (!isVerifiedShellBinaryPath(rawComm, registeredShells)) {
        return { state: "uncertain", reason: "pane_process_not_verified_shell_path" };
      }
    } else if (!IDLE_SHELLS.has(rawComm.replace(/^-/, ""))) {
      return { state: "uncertain", reason: "pane_process_comm_not_shell" };
    }

    if (hasMalformedPaneCommand(proc.kernelName)) {
      return { state: "uncertain", reason: "pane_process_kernel_name_malformed" };
    }
    const kernelBase = basename(proc.kernelName).replace(/^-/, "");
    if (!IDLE_SHELLS.has(kernelBase)) {
      return { state: "uncertain", reason: "pane_process_not_verified_shell" };
    }
    if (platform === "linux") {
      try {
        const exePath = readlinkSync(`/proc/${pane.pid}/exe`);
        if (!isVerifiedShellBinaryPath(exePath, registeredShells)) {
          return { state: "uncertain", reason: "pane_process_exe_not_shell" };
        }
      } catch {
        return { state: "uncertain", reason: "pane_process_exe_unreadable" };
      }
    }

    const argsRes = spawnSync("/bin/ps", ["-p", String(pane.pid), "-o", "args="], {
      encoding: "utf8",
      timeout: 5_000,
    });
    if (argsRes.error || argsRes.status !== 0) {
      return { state: "uncertain", reason: "pane_process_args_inspection_failed" };
    }
    const rawArgsOut = String(argsRes.stdout || "");
    const rawArgs = rawArgsOut.endsWith("\n") ? rawArgsOut.slice(0, -1) : rawArgsOut;
    const trimmedArgs = rawArgs.trim();
    if (!trimmedArgs) {
      return { state: "uncertain", reason: "pane_process_args_empty" };
    }
    // Only pure interactive/login shell startup flags are considered idle.
    // Non-interactive flags/scripts (e.g. `-c`, `-e`, script files) are active work.
    const tokens = trimmedArgs.split(/\s+/);
    const argv0Base = basename(tokens[0]).replace(/^-/, "");
    if (!IDLE_SHELLS.has(argv0Base)) {
      return { state: "uncertain", reason: "pane_process_argv0_not_shell" };
    }
    for (const arg of tokens.slice(1)) {
      if (!IDLE_INTERACTIVE_SHELL_FLAGS.has(arg)) {
        return { state: "busy", reason: "pane_shell_running_non_idle_args" };
      }
    }
  }
  return { state: "idle", reason: "all_live_panes_verified_idle_shells" };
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
  inspectLivePaneProcesses,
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
        "#{pane_dead}|#{pane_pid}|#{pane_current_command}",
      ]);
      const paneOutcome = inspectSpawnOutcome(paneCheck);
      if (paneOutcome.ok) {
        let paneState = classifyPaneListOutput(paneCheck.stdout, { requirePid: true });
        if (paneState.state === "idle") {
          const livePanes = paneState.panes.filter((p) => !p.dead);
          if (livePanes.length > 0) {
            try {
              const inspectFn = inspectLivePaneProcesses || defaultInspectLivePaneProcesses;
              const verified = inspectFn(livePanes, { platform });
              if (!verified || (verified.state !== "idle" && verified.state !== "busy")) {
                paneState = { state: "uncertain", reason: verified?.reason || "pane_process_unverified", panes: paneState.panes };
              } else if (verified.state === "busy") {
                paneState = { state: "busy", reason: verified.reason || "pane_process_busy", panes: paneState.panes };
              }
            } catch {
              paneState = { state: "uncertain", reason: "pane_process_inspection_threw", panes: paneState.panes };
            }
          }
        }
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
