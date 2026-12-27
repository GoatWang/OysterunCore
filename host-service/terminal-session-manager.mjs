import { execFile, execFileSync, spawn } from "child_process";
import { createHash, randomUUID } from "crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "fs";
import { homedir } from "os";
import { basename, isAbsolute, join, resolve } from "path";
import { fileURLToPath } from "url";
import {
  PRIVATE_TMUX_ORIGIN,
  buildPrivateTmuxEnv,
  buildPrivateTmuxError,
  classifyTmuxError,
  ensureRetainedPrivateTmux,
  isTmuxControlFailure,
  isTmuxServerConfirmedGone,
  privateTmuxTargetKey,
  resolveBundledPrivateTmux,
  resolveRetainedPrivateTmux,
} from "./private-tmux-runtime.mjs";

export const BASH_INIT_SCRIPT_PATH = fileURLToPath(new URL("./terminal-bash-init.sh", import.meta.url));
const TERMINAL_STATE_RUNNING = "running";
const TERMINAL_STATE_EXITED = "exited";
const TERMINAL_STATE_CLOSED = "closed";
const TERMINAL_STATE_FAILED = "failed";
const DEFAULT_STARTUP_WAIT_MS = 120;
const HISTORY_LIMIT = "5000";
const SEED_HISTORY_LINES = 2000;
// Bytes per `send-keys -H` command; keeps each control-mode command line short.
const INPUT_CHUNK_BYTES = 256;
// A size change makes the program redraw; re-seed the other devices after it settles.
const RESEED_DELAY_MS = 150;
const MIN_COLS = 10;
const MAX_COLS = 500;
const MIN_ROWS = 3;
const MAX_ROWS = 300;
const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;
const COMMAND_END_PATTERN = /^%(end|error) \d+ \d+ \d+$/;
const DEAD_SUBSCRIPTION = "oysterun-pane-dead";
const IDLE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const REGISTRY_SUFFIX = ".terminal.json";
const LEGACY_MIGRATION_MARKER = ".p451-legacy-adoption.json";
export const MAX_TERMINALS_PER_OWNER = 5;

function runExecFile(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, options, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function serializeTerminalSession(session) {
  if (!session) return null;
  return {
    terminal_id: session.id,
    state: session.state,
    owner_id: session.ownerId,
    cwd: session.cwd,
    started_at: session.startedAt,
    updated_at: session.updatedAt,
    finished_at: session.finishedAt,
    exit_code: session.exitCode,
    error: session.error || "",
    name: session.processRunning && session.processName
      ? session.processName
      : `Shell ${session.slot || 1}`,
    slot: session.slot || 1,
    last_activity_at: session.lastActivityAt || session.updatedAt,
    process_running: session.processRunning === true,
    process_name: session.processName || "",
    device_count: session.clients?.size || 0,
  };
}

export function hostSocketKey(configDir) {
  return createHash("sha256").update(resolve(configDir)).digest("hex").slice(0, 20);
}

function parseTmuxEnvironment(output) {
  const values = {};
  for (const line of String(output || "").split(/\r?\n/)) {
    if (!line || line.startsWith("-")) continue;
    const at = line.indexOf("=");
    if (at > 0) values[line.slice(0, at)] = line.slice(at + 1);
  }
  return values;
}

function shellIsIdle(command, shellPath) {
  const value = basename(String(command || "")).replace(/^-/, "");
  const shell = basename(shellPath).replace(/^-/, "");
  return !value || value === shell || ["sh", "bash", "zsh", "fish", "dash"].includes(value);
}

export function isBashShellPath(shellPath) {
  return basename(String(shellPath || "")).replace(/^-/, "") === "bash";
}

const bashPosixEnvSupportCache = new Map();

// Bash 4.4+ supports `${var@P}` prompt expansion AND runs `$ENV` on
// `bash --posix -l` without altering `$HOME`, letting terminal-bash-init.sh
// immediately disable POSIX mode and source `/etc/profile` plus user login
// profiles with the real `$HOME` while preserving genuine login-shell state.
export function supportsBashPosixEnvLogin(shellPath) {
  if (!isBashShellPath(shellPath)) return false;
  if (bashPosixEnvSupportCache.has(shellPath)) {
    return bashPosixEnvSupportCache.get(shellPath);
  }
  let supported = false;
  try {
    // `--version` exits before Bash reads any startup files (`BASH_ENV`, `ENV`,
    // profiles), and a minimal sanitized env prevents inherited hooks or locale
    // output from ever running or perturbing version parsing.
    const out = execFileSync(shellPath, ["--version"], {
      env: { LC_ALL: "C", PATH: process.env.PATH || "/usr/bin:/bin" },
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const match = /\bversion\s+(\d+)\.(\d+)\b/i.exec(out.split(/\r?\n/, 1)[0] || "");
    if (match) {
      const major = Number.parseInt(match[1], 10);
      const minor = Number.parseInt(match[2], 10);
      supported = Number.isFinite(major) && Number.isFinite(minor) && (major > 4 || (major === 4 && minor >= 4));
    }
  } catch {
    supported = false;
  }
  bashPosixEnvSupportCache.set(shellPath, supported);
  return supported;
}

export function buildTerminalShellLaunch(
  shellPath,
  { initFilePath = BASH_INIT_SCRIPT_PATH, baseEnv = process.env, bashVersionSupported = null } = {}
) {
  // When the inherited environment already requests POSIX mode (matching Bash's
  // `getenv("POSIXLY_CORRECT") || getenv("POSIX_PEDANTIC")` check), let Bash
  // own its native POSIX startup (including `$ENV` expansion) unchanged.
  const hasInheritedPosixMode = Boolean(
    baseEnv &&
      ((Object.prototype.hasOwnProperty.call(baseEnv, "POSIXLY_CORRECT") && baseEnv.POSIXLY_CORRECT !== undefined) ||
        (Object.prototype.hasOwnProperty.call(baseEnv, "POSIX_PEDANTIC") && baseEnv.POSIX_PEDANTIC !== undefined))
  );
  const canUsePosixEnv =
    !hasInheritedPosixMode &&
    isBashShellPath(shellPath) &&
    Boolean(initFilePath && existsSync(initFilePath)) &&
    (typeof bashVersionSupported === "boolean" ? bashVersionSupported : supportsBashPosixEnvLogin(shellPath));

  if (canUsePosixEnv) {
    const env = [["ENV", initFilePath]];
    if (baseEnv && Object.prototype.hasOwnProperty.call(baseEnv, "ENV") && baseEnv.ENV !== undefined) {
      env.push(["__OYSTERUN_HAS_ORIG_ENV", "1"]);
      env.push(["__OYSTERUN_ORIG_ENV", String(baseEnv.ENV)]);
    }
    return {
      env,
      command: [shellPath, "--posix", "-l"],
    };
  }
  return { env: [], command: [shellPath, "-l"] };
}

function ensurePrivateDir(dirPath) {
  mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  try {
    const mode = statSync(dirPath).mode & 0o777;
    if ((mode & 0o077) !== 0) chmodSync(dirPath, 0o700);
  } catch {
    // Ignore chmod failure on restricted test roots.
  }
}

function buildSocketPath(id, socketRoot) {
  ensurePrivateDir(socketRoot);
  return join(socketRoot, `${id.slice(0, 8)}.sock`);
}

export function clampTerminalSize(cols, rows) {
  const c = Number.isInteger(cols) ? cols : DEFAULT_COLS;
  const r = Number.isInteger(rows) ? rows : DEFAULT_ROWS;
  return {
    cols: Math.min(MAX_COLS, Math.max(MIN_COLS, c)),
    rows: Math.min(MAX_ROWS, Math.max(MIN_ROWS, r)),
  };
}

// tmux control mode writes pane output as `%output %<pane> <data>` where bytes
// below 0x20 and the backslash are written as `\ooo`. The line is read as
// latin1, so every other character is exactly one byte.
export function decodeControlModeOutput(escaped) {
  const bytes = [];
  for (let index = 0; index < escaped.length; index += 1) {
    if (escaped[index] === "\\" && /^[0-7]{3}$/.test(escaped.slice(index + 1, index + 4))) {
      bytes.push(parseInt(escaped.slice(index + 1, index + 4), 8));
      index += 3;
    } else {
      bytes.push(escaped.charCodeAt(index) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

// Input bytes become `send-keys -H` commands, which write them to the pane
// unchanged (UTF-8, escape sequences and bracketed paste included).
export function encodeSendKeysCommands(target, input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(String(input), "utf8");
  const commands = [];
  for (let offset = 0; offset < bytes.length; offset += INPUT_CHUNK_BYTES) {
    const hex = [...bytes.subarray(offset, offset + INPUT_CHUNK_BYTES)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join(" ");
    commands.push(`send-keys -t ${target} -H ${hex}`);
  }
  return commands;
}

// The current screen as one string for xterm.js: the normal screen with its
// scrollback, then the alternate screen when a full-screen program is active,
// the scroll region, cursor-key and cursor-visibility modes, and the cursor.
export function buildTerminalSeed({ state, normalLines, alternateLines }) {
  const parts = [normalLines.join("\r\n")];
  if (state.alternate) {
    parts.push("\x1b[0m\x1b[?1049h\x1b[H\x1b[2J", alternateLines.join("\r\n"));
  }
  parts.push("\x1b[0m");
  if (state.scrollUpper !== 0 || state.scrollLower !== state.paneHeight - 1) {
    parts.push(`\x1b[${state.scrollUpper + 1};${state.scrollLower + 1}r`);
  }
  if (state.applicationCursorKeys) parts.push("\x1b[?1h");
  parts.push(`\x1b[${state.cursorY + 1};${state.cursorX + 1}H`);
  if (!state.cursorVisible) parts.push("\x1b[?25l");
  return parts.join("");
}

const SEED_STATE_FORMAT =
  "#{alternate_on} #{cursor_x} #{cursor_y} #{cursor_flag} #{keypad_cursor_flag} " +
  "#{scroll_region_upper} #{scroll_region_lower} #{pane_height}";

function parseSeedState(line) {
  const [alternate, cursorX, cursorY, cursorVisible, applicationCursorKeys, scrollUpper, scrollLower, paneHeight] =
    String(line || "").trim().split(/\s+/).map(Number);
  if (![alternate, cursorX, cursorY, paneHeight].every(Number.isInteger)) {
    throw new Error(`Unexpected tmux pane state: ${line}`);
  }
  return {
    alternate: alternate === 1,
    cursorX,
    cursorY,
    cursorVisible: cursorVisible !== 0,
    applicationCursorKeys: applicationCursorKeys === 1,
    scrollUpper,
    scrollLower,
    paneHeight,
  };
}

const latin1Utf8 = (line) => Buffer.from(line, "latin1").toString("utf8");

/** One connected device: a tmux control-mode client streaming one pane. */
class TerminalStreamClient {
  constructor(manager, session, { cols, rows, sink, claimSize = true }) {
    this.manager = manager;
    this.session = session;
    this.sink = sink;
    this.claimOnAttach = claimSize;
    Object.assign(this, clampTerminalSize(cols, rows));
    this.pending = [];
    this.block = null;
    this.lineBuffer = "";
    this.seedPending = 0;
    this.outputChunks = [];
    this.flushScheduled = false;
    this.closed = false;
    this.ready = this.start();
    // Input and resize run one at a time, in arrival order.
    this.queue = this.ready.catch(() => {});
  }

  start() {
    const { session } = this;
    const clientRuntime = this.manager.resolveSessionTmuxClient(session);
    this.process = this.manager.spawnFn(
      clientRuntime.command,
      ["-f", "/dev/null", "-S", session.socketPath, "-C", "attach-session", "-t", session.sessionName],
      { stdio: ["pipe", "pipe", "pipe"], env: clientRuntime.env }
    );
    this.process.stdout.setEncoding("latin1");
    this.process.stdout.on("data", (chunk) => this.receive(chunk));
    this.process.stderr.on("data", () => {});
    this.process.on("error", (error) => this.close(`tmux control client failed: ${error.message}`));
    this.process.on("exit", () => this.close("tmux control client exited"));
    this.process.stdin.on("error", () => {});
    // The attach itself answers with one %begin/%end block.
    const attached = new Promise((resolve) => this.pending.push(resolve));
    return attached.then(async () => {
      await this.command(`refresh-client -B '${DEAD_SUBSCRIPTION}::#{pane_dead} #{pane_dead_status}'`);
      // Opening the page takes the size; an automatic reconnect joins as a follower, so a
      // background device does not change the width under someone typing elsewhere.
      if (this.claimOnAttach || !this.session.sizeOwner) {
        await this.manager.claimSize(this);
      } else {
        const { cols, rows } = this.session.size;
        this.sink.message({ type: "size", cols, rows, owner: false });
      }
      await this.seed();
    });
  }

  command(line) {
    if (this.closed) return Promise.resolve({ ok: false, lines: [] });
    return new Promise((resolve) => {
      this.pending.push(resolve);
      this.process.stdin.write(`${line}\n`);
    });
  }

  receive(chunk) {
    this.lineBuffer += chunk;
    let newline;
    while ((newline = this.lineBuffer.indexOf("\n")) >= 0) {
      const line = this.lineBuffer.slice(0, newline);
      this.lineBuffer = this.lineBuffer.slice(newline + 1);
      this.receiveLine(line);
    }
  }

  receiveLine(line) {
    if (this.block) {
      const end = line.match(COMMAND_END_PATTERN);
      if (end) {
        const resolve = this.pending.shift();
        const lines = this.block;
        this.block = null;
        if (resolve) resolve({ ok: end[1] === "end", lines });
      } else {
        this.block.push(line);
      }
      return;
    }
    if (line.startsWith("%begin ")) {
      this.block = [];
      return;
    }
    if (line.startsWith("%output ")) {
      // Output already in the grid when a seed was requested is part of that seed.
      if (this.seedPending > 0) return;
      const separator = line.indexOf(" ", "%output ".length);
      this.outputChunks.push(decodeControlModeOutput(line.slice(separator + 1)));
      this.scheduleFlush();
      return;
    }
    if (line.startsWith(`%subscription-changed ${DEAD_SUBSCRIPTION} `)) {
      const value = line.slice(line.indexOf(" : ") + 3).trim();
      const [dead, status] = value.split(/\s+/);
      if (dead === "1") void this.manager.handlePaneExited(this.session, Number(status));
      return;
    }
    if (line.startsWith("%exit")) {
      this.close("tmux session ended");
    }
  }

  scheduleFlush() {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    setImmediate(() => {
      this.flushScheduled = false;
      if (this.closed || !this.outputChunks.length) return;
      const data = Buffer.concat(this.outputChunks);
      this.outputChunks = [];
      this.sink.output(data);
    });
  }

  async seed() {
    this.seedPending += 1;
    this.outputChunks = [];
    try {
      const target = this.session.target;
      const stateReply = await this.command(`display-message -p -t ${target} '${SEED_STATE_FORMAT}'`);
      const state = parseSeedState(stateReply.lines[0]);
      // With a full-screen program active, -a reads the saved normal screen.
      const normalReply = await this.command(
        state.alternate
          ? `capture-pane -p -e -J -a -t ${target}`
          : `capture-pane -p -e -J -t ${target} -S -${SEED_HISTORY_LINES}`
      );
      const alternateReply = state.alternate
        ? await this.command(`capture-pane -p -e -J -t ${target}`)
        : { lines: [] };
      if (this.closed) return;
      this.sink.message({
        type: "seed",
        data: buildTerminalSeed({
          state,
          normalLines: (normalReply.ok ? normalReply.lines : []).map(latin1Utf8),
          alternateLines: alternateReply.lines.map(latin1Utf8),
        }),
      });
    } finally {
      this.seedPending -= 1;
    }
  }

  enqueue(task) {
    const run = this.queue.then(task);
    this.queue = run.catch(() => {});
    return run;
  }

  input(bytes) {
    return this.enqueue(async () => {
      if (this.closed || this.session.state !== TERMINAL_STATE_RUNNING || !bytes.length) return;
      await this.manager.claimSize(this);
      for (const line of encodeSendKeysCommands(this.session.target, bytes)) {
        await this.command(line);
      }
      this.manager.scheduleRefresh(this.session);
    });
  }

  resize(cols, rows) {
    return this.enqueue(async () => {
      Object.assign(this, clampTerminalSize(cols, rows));
      if (this.session.sizeOwner === this) await this.manager.claimSize(this, { force: true });
    });
  }

  close(reason = "") {
    if (this.closed) return;
    this.closed = true;
    for (const resolve of this.pending.splice(0)) resolve({ ok: false, lines: [] });
    this.session.clients.delete(this);
    this.manager.scheduleRefresh(this.session);
    if (this.session.sizeOwner === this) this.session.sizeOwner = null;
    try {
      this.process.stdin.end();
      this.process.kill();
    } catch {
      // The control client may already be gone.
    }
    this.sink.closed(reason);
  }
}

export class TerminalSessionManager {
  constructor(options = {}) {
    this.execFileFn = typeof options.execFileFn === "function" ? options.execFileFn : runExecFile;
    this.spawnFn = typeof options.spawnFn === "function" ? options.spawnFn : spawn;
    this.sleepFn = typeof options.sleepFn === "function" ? options.sleepFn : sleep;
    this.packageRoot = options.packageRoot || null;
    this.platform = options.platform || process.platform;
    this.arch = options.arch || process.arch;
    this.verifyBundledSha256 = options.verifyBundledSha256 !== false;
    this.retainPrivateTmux = options.retainPrivateTmux !== false;
    this.explicitTmuxCommand =
      typeof options.tmuxCommand === "string" && options.tmuxCommand.trim()
        ? options.tmuxCommand.trim()
        : typeof process.env.OYSTERUN_TMUX_COMMAND === "string" && process.env.OYSTERUN_TMUX_COMMAND.trim()
          ? process.env.OYSTERUN_TMUX_COMMAND.trim()
          : null;
    this.bundledTmux = null;
    this.retainedTmux = null;
    this.tmuxResolutionError = null;
    this.terminfoDir = null;
    if (this.explicitTmuxCommand) {
      this.tmuxCommand = this.explicitTmuxCommand;
    } else {
      try {
        this.bundledTmux = resolveBundledPrivateTmux({
          packageRoot: this.packageRoot || undefined,
          platform: this.platform,
          arch: this.arch,
          verifySha256: this.verifyBundledSha256,
        });
        this.tmuxCommand = this.bundledTmux.binaryPath;
        this.terminfoDir = this.bundledTmux.terminfoDir;
      } catch (error) {
        this.tmuxResolutionError = error;
        this.tmuxCommand = null;
      }
    }
    this.shellPath =
      options.shellPath ||
      process.env.SHELL ||
      (process.platform === "darwin" ? "/bin/zsh" : "/bin/bash");
    this.homePath = options.homePath || homedir();
    this.configDir = resolve(options.configDir || process.env.OYSTERUN_CONFIG_DIR || join(this.homePath, ".oysterun"));
    this.sharedSocketRoot = options.socketRoot || join(this.homePath, ".otx");
    this.socketRoot = join(this.sharedSocketRoot, "hosts", hostSocketKey(this.configDir));
    this.defaultConfigDir = resolve(join(this.homePath, ".oysterun"));
    this.nowFn = typeof options.nowFn === "function" ? options.nowFn : () => new Date();
    this.logFn = typeof options.logFn === "function" ? options.logFn : (message) => console.warn(message);
    this.onCollectionChange = typeof options.onCollectionChange === "function" ? options.onCollectionChange : () => {};
    this.reseedDelayMs = Number.isInteger(options.reseedDelayMs) ? options.reseedDelayMs : RESEED_DELAY_MS;
    this.sessions = new Map();
    this.activeSessionIdsByOwner = new Map();
    this.initialized = false;
    this.initializePromise = null;
    this.pendingCreatesByOwner = new Map();
    this.reservedSlotsByOwner = new Map();
    this.refreshTimers = new Map();
  }

  ensureActiveTmuxClient() {
    if (this.explicitTmuxCommand) {
      return {
        command: this.explicitTmuxCommand,
        env: buildPrivateTmuxEnv({ baseEnv: process.env, terminfoDir: this.terminfoDir }),
        origin: PRIVATE_TMUX_ORIGIN.EXPLICIT_OVERRIDE,
        runtimeKey: null,
        targetKey: privateTmuxTargetKey(this.platform, this.arch),
        version: null,
        protocolVersion: null,
        terminfoDir: this.terminfoDir,
      };
    }
    if (this.tmuxResolutionError) throw this.tmuxResolutionError;
    if (!this.bundledTmux) {
      throw buildPrivateTmuxError("missing_binary", "Bundled private tmux is unavailable.");
    }
    if (this.retainPrivateTmux) {
      if (!this.retainedTmux || !existsSync(this.retainedTmux.binaryPath)) {
        this.retainedTmux = ensureRetainedPrivateTmux({
          bundled: this.bundledTmux,
          sharedSocketRoot: this.sharedSocketRoot,
        });
        this.tmuxCommand = this.retainedTmux.binaryPath;
        this.terminfoDir = this.retainedTmux.terminfoDir;
      }
      return {
        command: this.retainedTmux.binaryPath,
        env: buildPrivateTmuxEnv({ baseEnv: process.env, terminfoDir: this.retainedTmux.terminfoDir }),
        origin: PRIVATE_TMUX_ORIGIN.PRIVATE_BUNDLED,
        runtimeKey: this.retainedTmux.runtimeKey,
        targetKey: this.retainedTmux.targetKey,
        version: this.retainedTmux.version,
        protocolVersion: this.retainedTmux.protocolVersion,
        terminfoDir: this.retainedTmux.terminfoDir,
      };
    }
    return {
      command: this.bundledTmux.binaryPath,
      env: buildPrivateTmuxEnv({ baseEnv: process.env, terminfoDir: this.bundledTmux.terminfoDir }),
      origin: PRIVATE_TMUX_ORIGIN.PRIVATE_BUNDLED,
      runtimeKey: this.bundledTmux.runtimeKey,
      targetKey: this.bundledTmux.targetKey,
      version: this.bundledTmux.version,
      protocolVersion: this.bundledTmux.protocolVersion,
      terminfoDir: this.bundledTmux.terminfoDir,
    };
  }

  // Pick a compatible verified client for a specific terminal session:
  // - Private-bundled sessions prefer their exact retained runtimeKey in ~/.otx/private-tmux/
  //   so package replacement, updates, and failed rollbacks keep live shells controllable.
  // - Legacy external sessions use the active private bundled tmux first (protocol-compatible
  //   with tmux 3.5a+ protocol 8), and only use a recorded absolute legacyTmuxCommand if
  //   protocol_mismatch occurs.
  // - Never silently falls back to bare PATH "tmux".
  resolveSessionTmuxClient(session) {
    if (this.explicitTmuxCommand) {
      return this.ensureActiveTmuxClient();
    }
    if (session?.resolvedLegacyCommand && isAbsolute(session.resolvedLegacyCommand) && existsSync(session.resolvedLegacyCommand)) {
      return {
        command: session.resolvedLegacyCommand,
        env: buildPrivateTmuxEnv({ baseEnv: process.env, terminfoDir: session.tmuxTerminfoDir || this.terminfoDir }),
        origin: PRIVATE_TMUX_ORIGIN.LEGACY_EXTERNAL,
        runtimeKey: null,
        targetKey: session.tmuxTargetKey || privateTmuxTargetKey(this.platform, this.arch),
        version: session.tmuxVersion || null,
        protocolVersion: session.tmuxProtocolVersion ?? null,
        terminfoDir: session.tmuxTerminfoDir || this.terminfoDir,
      };
    }
    if (session?.tmuxOrigin === PRIVATE_TMUX_ORIGIN.PRIVATE_BUNDLED && session.tmuxRuntimeKey) {
      const targetKey = session.tmuxTargetKey || privateTmuxTargetKey(this.platform, this.arch);
      const retained = resolveRetainedPrivateTmux({
        sharedSocketRoot: this.sharedSocketRoot,
        targetKey,
        runtimeKey: session.tmuxRuntimeKey,
        verifySha256: this.verifyBundledSha256,
      });
      if (retained) {
        return {
          command: retained.binaryPath,
          env: buildPrivateTmuxEnv({ baseEnv: process.env, terminfoDir: retained.terminfoDir }),
          origin: PRIVATE_TMUX_ORIGIN.PRIVATE_BUNDLED,
          runtimeKey: retained.runtimeKey,
          targetKey: retained.targetKey,
          version: retained.version,
          protocolVersion: retained.protocolVersion,
          terminfoDir: retained.terminfoDir,
        };
      }
      // Retained copy absent: only use active bundled runtime if protocol version matches.
      const active = this.ensureActiveTmuxClient();
      if (
        Number.isInteger(session.tmuxProtocolVersion) &&
        Number.isInteger(active.protocolVersion) &&
        session.tmuxProtocolVersion !== active.protocolVersion
      ) {
        throw buildPrivateTmuxError(
          "protocol_mismatch",
          `Terminal ${session.id} requires private tmux protocol ${session.tmuxProtocolVersion} (${session.tmuxRuntimeKey}), which is incompatible with active protocol ${active.protocolVersion}.`
        );
      }
      return active;
    }
    return this.ensureActiveTmuxClient();
  }

  nowIso() { return this.nowFn().toISOString(); }
  registryPath(session) { return join(this.socketRoot, `${session.id}${REGISTRY_SUFFIX}`); }

  persistSession(session) {
    ensurePrivateDir(this.sharedSocketRoot);
    ensurePrivateDir(join(this.sharedSocketRoot, "hosts"));
    ensurePrivateDir(this.socketRoot);
    const target = this.registryPath(session);
    const temporary = `${target}.${process.pid}.tmp`;
    const record = {
      version: 1,
      host_config_dir: this.configDir,
      terminal_id: session.id,
      owner_id: session.ownerId,
      cwd: session.cwd,
      slot: session.slot || 1,
      socket_path: session.socketPath,
      session_name: session.sessionName,
      started_at: session.startedAt,
      ...(session.tmuxOrigin ? { tmux_origin: session.tmuxOrigin } : {}),
      ...(session.tmuxRuntimeKey ? { tmux_runtime_key: session.tmuxRuntimeKey } : {}),
      ...(session.tmuxTargetKey ? { tmux_target_key: session.tmuxTargetKey } : {}),
      ...(session.tmuxVersion ? { tmux_version: session.tmuxVersion } : {}),
      ...(Number.isInteger(session.tmuxProtocolVersion) ? { tmux_protocol_version: session.tmuxProtocolVersion } : {}),
      ...(session.tmuxCommandPath ? { tmux_command_path: session.tmuxCommandPath } : {}),
      ...(session.tmuxTerminfoDir ? { tmux_terminfo_dir: session.tmuxTerminfoDir } : {}),
      ...(session.legacyTmuxCommand ? { legacy_tmux_command: session.legacyTmuxCommand } : {}),
    };
    writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, target);
  }

  recordFromMetadata(metadata, slot = null) {
    if (!metadata || metadata.host_config_dir !== this.configDir || !metadata.terminal_id || !metadata.owner_id) return null;
    const tmuxOrigin =
      metadata.tmux_origin ||
      (metadata.tmux_runtime_key ? PRIVATE_TMUX_ORIGIN.PRIVATE_BUNDLED : PRIVATE_TMUX_ORIGIN.LEGACY_EXTERNAL);
    return {
      id: metadata.terminal_id,
      ownerId: metadata.owner_id,
      cwd: metadata.cwd || this.homePath,
      slot: Number.isInteger(slot) ? slot : (Number.isInteger(metadata.slot) ? metadata.slot : null),
      socketPath: metadata.socket_path,
      sessionName: metadata.session_name,
      target: `${metadata.session_name}:0.0`,
      state: TERMINAL_STATE_RUNNING,
      startedAt: metadata.started_at || this.nowIso(),
      updatedAt: this.nowIso(),
      finishedAt: null,
      exitCode: null,
      error: "",
      controlErrorKind: null,
      lastActivityAt: metadata.started_at || this.nowIso(),
      processRunning: false,
      processName: "",
      clients: new Set(),
      sizeOwner: null,
      size: { cols: DEFAULT_COLS, rows: DEFAULT_ROWS },
      tmuxOrigin,
      tmuxRuntimeKey: typeof metadata.tmux_runtime_key === "string" ? metadata.tmux_runtime_key : null,
      tmuxTargetKey: typeof metadata.tmux_target_key === "string" ? metadata.tmux_target_key : null,
      tmuxVersion: typeof metadata.tmux_version === "string" ? metadata.tmux_version : null,
      tmuxProtocolVersion: Number.isInteger(metadata.tmux_protocol_version) ? metadata.tmux_protocol_version : null,
      tmuxCommandPath: typeof metadata.tmux_command_path === "string" ? metadata.tmux_command_path : null,
      tmuxTerminfoDir: typeof metadata.tmux_terminfo_dir === "string" ? metadata.tmux_terminfo_dir : null,
      legacyTmuxCommand: typeof metadata.legacy_tmux_command === "string" ? metadata.legacy_tmux_command : null,
      resolvedLegacyCommand: null,
      tmuxCommand: typeof metadata.tmux_command_path === "string" ? metadata.tmux_command_path : null,
    };
  }

  async initialize() {
    if (this.initialized) return;
    if (this.initializePromise) return this.initializePromise;
    this.initializePromise = (async () => {
      ensurePrivateDir(this.sharedSocketRoot);
      ensurePrivateDir(join(this.sharedSocketRoot, "hosts"));
      ensurePrivateDir(this.socketRoot);
      const usedSlots = new Map();
      for (const name of readdirSync(this.socketRoot).filter((entry) => entry.endsWith(REGISTRY_SUFFIX)).sort()) {
        let session = null;
        let metadata = null;
        let slot = null;
        try {
          metadata = JSON.parse(readFileSync(join(this.socketRoot, name), "utf8"));
          const used = usedSlots.get(metadata.owner_id) || new Set();
          slot = Number.isInteger(metadata.slot) && metadata.slot > 0 && !used.has(metadata.slot) ? metadata.slot : 1;
          while (used.has(slot)) slot += 1;
          session = this.recordFromMetadata(metadata, slot);
          if (!session || !existsSync(session.socketPath)) continue;
          await this.runTmux(session, ["has-session", "-t", session.sessionName]);
          this.sessions.set(session.id, session);
          used.add(slot);
          usedSlots.set(session.ownerId, used);
          if (metadata.slot !== slot) this.persistSession(session);
          this.activeSessionIdsByOwner.set(session.ownerId, session.id);
          await this.refreshSession(session.id, session.ownerId);
          this.scheduleRefresh(session, 1_000);
        } catch (error) {
          // Never treat missing-binary / wrong-arch / missing-lib / protocol-mismatch /
          // permission-denied / transient connection-loss as confirmed process exit:
          // preserve the live session record intact on disk unless server_gone is proven.
          if (session && !isTmuxServerConfirmedGone(error)) {
            const classified = classifyTmuxError(error);
            session.controlErrorKind = classified.kind;
            session.error = String(error?.message || classified.detail || "tmux control unavailable").trim();
            this.sessions.set(session.id, session);
            const used = usedSlots.get(session.ownerId) || new Set();
            used.add(slot);
            usedSlots.set(session.ownerId, used);
            this.logFn(
              `[terminal] preserved terminal ${session.id} (${classified.kind}): ${session.error}`
            );
          }
          /* confirmed stale or foreign metadata never grants access */
        }
      }
      await this.adoptProvableLegacySessions();
      this.initialized = true;
    })();
    return this.initializePromise;
  }

  async adoptProvableLegacySessions() {
    if (this.configDir !== this.defaultConfigDir) return;
    const marker = join(this.socketRoot, LEGACY_MIGRATION_MARKER);
    if (existsSync(marker)) return;
    let activeClient;
    try {
      activeClient = this.ensureActiveTmuxClient();
    } catch (error) {
      this.logFn(`[terminal] deferred legacy socket adoption: ${error.message}`);
      return;
    }
    let adopted = 0;
    let deferredControlError = false;
    for (const entry of readdirSync(this.sharedSocketRoot, { withFileTypes: true })) {
      if (!/^[0-9a-f]{8}\.sock$/i.test(entry.name)) continue;
      const socketPath = join(this.sharedSocketRoot, entry.name);
      try {
        const { stdout: sessions } = await this.execFileFn(
          activeClient.command,
          ["-f", "/dev/null", "-S", socketPath, "list-sessions", "-F", "#{session_name}"],
          { env: activeClient.env }
        );
        const sessionName = String(sessions).trim().split(/\r?\n/).find((value) => /^oysterm-[0-9a-f]{8}$/i.test(value));
        if (!sessionName) throw new Error("not Oysterun");
        const { stdout: envText } = await this.execFileFn(
          activeClient.command,
          ["-f", "/dev/null", "-S", socketPath, "show-environment", "-g"],
          { env: activeClient.env }
        );
        const environment = parseTmuxEnvironment(envText);
        if (!environment.OYSTERUN_CONFIG_DIR || resolve(environment.OYSTERUN_CONFIG_DIR) !== this.configDir) throw new Error("Host unproven");
        const id = environment.OYSTERUN_TERMINAL_ID || `${sessionName.slice("oysterm-".length)}-0000-4000-8000-000000000000`;
        const ownerId = environment.OYSTERUN_TERMINAL_OWNER_ID || "dashboard-admin";
        const { stdout: pane } = await this.execFileFn(
          activeClient.command,
          ["-f", "/dev/null", "-S", socketPath, "display-message", "-p", "-t", `${sessionName}:0.0`, "#{pane_current_path}|#{session_created}"],
          { env: activeClient.env }
        );
        const [cwd, created] = String(pane).trim().split("|");
        const occupied = [...this.sessions.values()].filter((item) => item.ownerId === ownerId).map((item) => item.slot || 0);
        let slot = 1;
        while (occupied.includes(slot)) slot += 1;
        const session = this.recordFromMetadata({
          host_config_dir: this.configDir,
          terminal_id: id,
          owner_id: ownerId,
          slot,
          cwd,
          socket_path: socketPath,
          session_name: sessionName,
          started_at: new Date(Number(created) * 1000).toISOString(),
          tmux_origin: PRIVATE_TMUX_ORIGIN.LEGACY_EXTERNAL,
        });
        this.sessions.set(session.id, session);
        this.activeSessionIdsByOwner.set(session.ownerId, session.id);
        this.persistSession(session);
        adopted += 1;
      } catch (error) {
        if (isTmuxControlFailure(error)) {
          deferredControlError = true;
          this.logFn(
            `[terminal] legacy socket ${entry.name} could not be probed (${classifyTmuxError(error).kind}); leaving untouched`
          );
        } else {
          this.logFn(`[terminal] legacy socket ${entry.name} was not adopted: exact Host identity could not be proven`);
        }
      }
    }
    if (!deferredControlError) {
      writeFileSync(marker, `${JSON.stringify({ attempted_at: this.nowIso(), adopted })}\n`, { mode: 0o600 });
    }
  }

  snapshotHostRestartState() {
    return {
      replay_policy: "never_replay_terminal_commands",
      sessions: [...this.sessions.values()]
        .filter((session) => session.state === TERMINAL_STATE_RUNNING)
        .map((session) => ({
          ...serializeTerminalSession(session),
          restart_restore_policy: "reattach_same_tmux_session",
          command_replay: false,
        })),
    };
  }

  markHostRestartInterrupted({ restartId = null, interruptedAt = null } = {}) {
    const timestamp = interruptedAt || this.nowIso();
    const restored = [...this.sessions.values()].filter((session) => session.state === TERMINAL_STATE_RUNNING)
      .map((session) => ({ terminal_id: session.id, owner_id: session.ownerId, restart_id: restartId,
        same_tmux_session: true, command_replay: false }));
    return { interrupted: [], restored, restored_at: timestamp };
  }

  async runTmux(session, args) {
    // `-f /dev/null` tells tmux to ignore the user's ~/.tmux.conf when it
    // spawns the server. Oysterun's tmux server is already isolated by
    // socket (`-S session.socketPath`), but without `-f` the user's
    // config (e.g. `set -g base-index 1`) still applied and collided
    // with hardcoded target assumptions further down (`${name}:0.0`).
    // Passing `-f /dev/null` on every call is harmless for attach-side
    // client commands; it only matters at server-spawn time.
    const client = this.resolveSessionTmuxClient(session);
    try {
      return await this.execFileFn(
        client.command,
        ["-f", "/dev/null", "-S", session.socketPath, ...args],
        { env: client.env }
      );
    } catch (error) {
      const classified = classifyTmuxError(error);
      // For pre-existing legacy external tmux sessions ONLY: if the bundled private
      // tmux encounters protocol_mismatch and the session recorded a verified absolute
      // legacy client path, retry with that exact recorded legacy client.
      if (
        classified.kind === "protocol_mismatch" &&
        session?.tmuxOrigin === PRIVATE_TMUX_ORIGIN.LEGACY_EXTERNAL &&
        !session.resolvedLegacyCommand &&
        session.legacyTmuxCommand &&
        isAbsolute(session.legacyTmuxCommand) &&
        existsSync(session.legacyTmuxCommand)
      ) {
        session.resolvedLegacyCommand = session.legacyTmuxCommand;
        return this.execFileFn(
          session.legacyTmuxCommand,
          ["-f", "/dev/null", "-S", session.socketPath, ...args],
          { env: client.env }
        );
      }
      throw error;
    }
  }

  nextSlot(ownerId) {
    const used = new Set([...this.sessions.values()]
      .filter((session) => session.ownerId === ownerId && ![TERMINAL_STATE_CLOSED, TERMINAL_STATE_FAILED].includes(session.state))
      .map((session) => session.slot));
    for (const slot of this.reservedSlotsByOwner.get(ownerId) || []) used.add(slot);
    for (let slot = 1; slot <= MAX_TERMINALS_PER_OWNER; slot += 1) if (!used.has(slot)) return slot;
    return null;
  }

  async createSession(ownerId, cwd, options = {}) {
    const pending = this.pendingCreatesByOwner.get(ownerId) || 0;
    const active = [...this.sessions.values()].filter((session) =>
      session.ownerId === ownerId && ![TERMINAL_STATE_CLOSED, TERMINAL_STATE_FAILED].includes(session.state)
    ).length;
    if (active + pending >= MAX_TERMINALS_PER_OWNER) {
      throw new Error(`You can have ${MAX_TERMINALS_PER_OWNER} terminals. Close one to open a new one.`);
    }
    this.pendingCreatesByOwner.set(ownerId, pending + 1);
    let reservedSlot = null;
    try {
      const slot = this.nextSlot(ownerId);
      if (!slot) throw new Error(`You can have ${MAX_TERMINALS_PER_OWNER} terminals. Close one to open a new one.`);
      const reservedSlots = this.reservedSlotsByOwner.get(ownerId) || new Set();
      reservedSlots.add(slot);
      this.reservedSlotsByOwner.set(ownerId, reservedSlots);
      reservedSlot = slot;
      const runtime = this.ensureActiveTmuxClient();
      const id = randomUUID();
      const initialSize = clampTerminalSize(options.cols, options.rows);
      const session = {
      id,
      ownerId,
      slot,
      cwd,
      socketPath: buildSocketPath(id, this.socketRoot),
      sessionName: `oysterm-${id.slice(0, 8)}`,
      target: null,
      state: TERMINAL_STATE_RUNNING,
      startedAt: this.nowIso(),
      updatedAt: this.nowIso(),
      finishedAt: null,
      exitCode: null,
      error: "",
      controlErrorKind: null,
      lastActivityAt: this.nowIso(), processRunning: false, processName: "",
      clients: new Set(),
      sizeOwner: null,
      size: { cols: initialSize.cols, rows: initialSize.rows },
      tmuxOrigin: runtime.origin,
      tmuxRuntimeKey: runtime.runtimeKey,
      tmuxTargetKey: runtime.targetKey,
      tmuxVersion: runtime.version,
      tmuxProtocolVersion: runtime.protocolVersion,
      tmuxCommandPath: runtime.command,
      tmuxTerminfoDir: runtime.terminfoDir,
      legacyTmuxCommand: null,
      resolvedLegacyCommand: null,
      tmuxCommand: runtime.command,
      };
      session.target = `${session.sessionName}:0.0`;
      const shellLaunch = buildTerminalShellLaunch(this.shellPath);
      const shellEnvArgs = shellLaunch.env.flatMap(([key, value]) => ["-e", `${key}=${value}`]);
      await this.runTmux(session, [
      "new-session",
      "-d",
      "-s",
      session.sessionName,
      "-x",
      String(initialSize.cols),
      "-y",
      String(initialSize.rows),
      // Programs that support OSC 8 hyperlinks print them inside tmux only when forced.
      "-e",
      "FORCE_HYPERLINK=1",
      "-e", `OYSTERUN_CONFIG_DIR=${this.configDir}`,
      "-e", `OYSTERUN_TERMINAL_ID=${id}`,
      "-e", `OYSTERUN_TERMINAL_OWNER_ID=${ownerId}`,
      ...shellEnvArgs,
      "-c",
      session.cwd,
      ...shellLaunch.command,
      ]);
      await this.runTmux(session, ["set-option", "-t", session.sessionName, "remain-on-exit", "on"]);
      await this.runTmux(session, ["set-option", "-t", session.sessionName, "history-limit", HISTORY_LIMIT]);
    // The Host decides the size (the device that opened or typed last); tmux's own
    // `latest` does not count input from control-mode clients.
      await this.runTmux(session, ["set-option", "-t", session.sessionName, "window-size", "manual"]);
      await this.runTmux(session, ["set-option", "-t", session.sessionName, "status", "off"]);
      await this.sleepFn(DEFAULT_STARTUP_WAIT_MS);
      this.persistSession(session);
      return session;
    } finally {
      const remaining = (this.pendingCreatesByOwner.get(ownerId) || 1) - 1;
      if (remaining) this.pendingCreatesByOwner.set(ownerId, remaining);
      else this.pendingCreatesByOwner.delete(ownerId);
      const slots = this.reservedSlotsByOwner.get(ownerId);
      if (slots && reservedSlot !== null) {
        slots.delete(reservedSlot);
        if (!slots.size) this.reservedSlotsByOwner.delete(ownerId);
      }
    }
  }

  async startSession(ownerId, cwd, options = {}) {
    await this.initialize();
    if (!ownerId) {
      throw new Error("ownerId required");
    }
    const restart = options.restart === true;
    const createNew = options.createNew === true;
    const activeId = this.activeSessionIdsByOwner.get(ownerId);
    if (activeId) {
      const activeSession = this.sessions.get(activeId);
      if (activeSession && activeSession.state !== TERMINAL_STATE_CLOSED && activeSession.state !== TERMINAL_STATE_FAILED) {
        if (restart) {
          await this.closeSession(activeSession.id, ownerId);
        } else if (!createNew) {
          return this.refreshSession(activeSession.id, ownerId);
        }
      }
    }

    const session = await this.createSession(ownerId, cwd, { cols: options.cols, rows: options.rows });
    this.sessions.set(session.id, session);
    this.activeSessionIdsByOwner.set(ownerId, session.id);
    const result = await this.refreshSession(session.id, ownerId);
    this.onCollectionChange();
    return result;
  }

  getSessionRecord(sessionId, ownerId) {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    if (ownerId && session.ownerId !== ownerId) {
      throw new Error("Terminal session does not belong to this user");
    }
    return session;
  }

  async refreshSession(sessionId, ownerId) {
    const session = this.getSessionRecord(sessionId, ownerId);
    if (!session) return null;
    if (session.state === TERMINAL_STATE_CLOSED || session.state === TERMINAL_STATE_FAILED) {
      return serializeTerminalSession(session);
    }
    try {
      const { stdout: paneState } = await this.runTmux(session, [
        "list-panes",
        "-t",
        session.target,
        "-F",
        "#{pane_dead}|#{pane_dead_status}|#{pane_current_command}|#{pane_current_path}|#{session_activity}",
      ]);
      const [paneDeadFlag, paneStatus, command, , activity] = String(paneState || "").trim().split("|");
      const previous = `${session.state}|${session.processName}|${session.processRunning}`;
      session.controlErrorKind = null;
      session.error = "";
      session.processName = command || "";
      session.processRunning = !shellIsIdle(command, this.shellPath) && paneDeadFlag !== "1";
      if (Number.isFinite(Number(activity)) && Number(activity) > 0) session.lastActivityAt = new Date(Number(activity) * 1000).toISOString();
      if (paneDeadFlag === "1") {
        this.markPaneExited(session, Number(paneStatus));
        await this.closeSession(session.id, ownerId);
        return null;
      }
      if (previous !== `${session.state}|${session.processName}|${session.processRunning}`) this.onCollectionChange();
      return serializeTerminalSession(session);
    } catch (error) {
      if (!isTmuxServerConfirmedGone(error)) {
        // Control/protocol/binary/permission/connection-loss failure does NOT prove the
        // shell exited. Preserve the live session record and socket on disk intact.
        const classified = classifyTmuxError(error);
        session.controlErrorKind = classified.kind;
        session.error = String(error?.stderr || error?.stdout || error?.message || "tmux control unavailable").trim();
        session.updatedAt = new Date().toISOString();
        this.notifyState(session);
        return serializeTerminalSession(session);
      }
      session.state = TERMINAL_STATE_FAILED;
      session.error = String(error?.stderr || error?.stdout || error?.message || "tmux command failed").trim();
      session.finishedAt = session.finishedAt || new Date().toISOString();
      session.updatedAt = new Date().toISOString();
      if (this.activeSessionIdsByOwner.get(session.ownerId) === session.id) {
        this.activeSessionIdsByOwner.delete(session.ownerId);
      }
      this.notifyState(session);
      this.onCollectionChange();
      return serializeTerminalSession(session);
    }
  }

  markPaneExited(session, status) {
    if (session.state !== TERMINAL_STATE_RUNNING) return;
    session.state = TERMINAL_STATE_EXITED;
    session.exitCode = Number.isInteger(status) ? status : null;
    session.finishedAt = new Date().toISOString();
    session.updatedAt = session.finishedAt;
    this.notifyState(session);
  }

  async handlePaneExited(session, status) {
    this.markPaneExited(session, status);
    await this.closeSession(session.id, session.ownerId).catch((error) => {
      this.logFn(`[terminal] failed to close exited pane ${session.id}: ${error?.message || error}`);
      this.onCollectionChange();
    });
  }

  scheduleRefresh(session, delayMs = 120) {
    clearTimeout(this.refreshTimers.get(session.id));
    const timer = setTimeout(() => {
      this.refreshTimers.delete(session.id);
      void this.refreshSession(session.id, session.ownerId)
        .then(() => {
          if (session.state === TERMINAL_STATE_RUNNING) this.scheduleRefresh(session, 1_000);
        })
        .catch(() => {});
    }, delayMs);
    timer.unref?.();
    this.refreshTimers.set(session.id, timer);
  }

  notifyState(session) {
    for (const client of session.clients) {
      client.sink.message({ type: "state", terminal: serializeTerminalSession(session) });
    }
  }

  /**
   * Connects one device to the user's terminal. `sink` receives
   * `output(Buffer)`, `message(object)` and `closed(reason)`; the returned
   * client accepts `input(bytes)`, `resize(cols, rows)` and `close()`.
   */
  async attachClient(sessionId, ownerId, { cols, rows, sink, claimSize = true }) {
    await this.initialize();
    const session = this.getSessionRecord(sessionId, ownerId);
    if (!session) {
      throw new Error("Terminal session not found");
    }
    if (session.state !== TERMINAL_STATE_RUNNING && session.state !== TERMINAL_STATE_EXITED) {
      throw new Error("Terminal session is not running");
    }
    sink.message({ type: "state", terminal: serializeTerminalSession(session) });
    const client = new TerminalStreamClient(this, session, { cols, rows, sink, claimSize });
    session.clients.add(client);
    await client.ready;
    this.activeSessionIdsByOwner.set(ownerId, sessionId);
    return client;
  }

  // The device that opened or typed last decides the size; every device is told
  // the size and whether it owns it, and the others are redrawn from tmux.
  async claimSize(client, { force = false } = {}) {
    const { session } = client;
    const sameOwner = session.sizeOwner === client;
    const sameSize = session.size.cols === client.cols && session.size.rows === client.rows;
    if (!force && sameOwner && sameSize) return;
    session.sizeOwner = client;
    if (!sameSize) {
      session.size = { cols: client.cols, rows: client.rows };
      await client.command(`resize-window -t ${session.sessionName} -x ${client.cols} -y ${client.rows}`);
    }
    for (const other of session.clients) {
      other.sink.message({
        type: "size",
        cols: session.size.cols,
        rows: session.size.rows,
        owner: other === client,
      });
    }
    if (sameSize) return;
    const followers = [...session.clients].filter((other) => other !== client && other.seedPending === 0);
    if (!followers.length) return;
    // Redraw the other devices once the program has redrawn; typing does not wait for it.
    void this.sleepFn(this.reseedDelayMs)
      .then(async () => {
        for (const other of followers) {
          if (!other.closed) await other.seed();
        }
      })
      .catch(() => {});
  }

  async closeSession(sessionId, ownerId) {
    await this.initialize();
    const session = this.getSessionRecord(sessionId, ownerId);
    if (!session) return null;
    const wasClosed = session.state === TERMINAL_STATE_CLOSED;
    const prevState = session.state;
    const prevFinishedAt = session.finishedAt;
    const prevUpdatedAt = session.updatedAt;
    const prevActiveId = this.activeSessionIdsByOwner.get(session.ownerId);
    // Validate that a compatible tmux client can be resolved before changing state or disconnecting devices.
    if (!wasClosed) {
      this.resolveSessionTmuxClient(session);
    }
    clearTimeout(this.refreshTimers.get(session.id));
    this.refreshTimers.delete(session.id);
    session.state = TERMINAL_STATE_CLOSED;
    session.finishedAt = session.finishedAt || new Date().toISOString();
    session.updatedAt = new Date().toISOString();
    if (prevActiveId === session.id) {
      const replacement = [...this.sessions.values()]
        .filter((candidate) =>
          candidate.id !== session.id &&
          candidate.ownerId === session.ownerId &&
          ![TERMINAL_STATE_CLOSED, TERMINAL_STATE_FAILED].includes(candidate.state)
        )
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt) || a.id.localeCompare(b.id))[0];
      if (replacement) this.activeSessionIdsByOwner.set(session.ownerId, replacement.id);
      else this.activeSessionIdsByOwner.delete(session.ownerId);
    }
    // Devices learn the terminal was closed before tmux goes away under them.
    this.notifyState(session);
    for (const client of [...session.clients]) client.close("terminal closed");
    if (!wasClosed) {
      try {
        await this.runTmux(session, ["kill-session", "-t", session.sessionName]);
      } catch (error) {
        if (!isTmuxServerConfirmedGone(error)) {
          // Do NOT unlink a live socket, delete recovery metadata, or report closed
          // without positive server_gone proof (covers control failures, permission
          // denied, connection loss, protocol mismatch, and unrecognized errors).
          const classified = classifyTmuxError(error);
          session.state = prevState;
          session.finishedAt = prevFinishedAt;
          session.updatedAt = prevUpdatedAt;
          session.controlErrorKind = classified.kind;
          session.error = String(error?.stderr || error?.stdout || error?.message || "tmux kill-session failed").trim();
          if (prevActiveId === session.id) this.activeSessionIdsByOwner.set(session.ownerId, session.id);
          this.notifyState(session);
          this.onCollectionChange();
          throw error;
        }
      }
    }
    rmSync(session.socketPath, { force: true });
    rmSync(this.registryPath(session), { force: true });
    this.onCollectionChange();
    return serializeTerminalSession(session);
  }

  async listSessions(ownerId) {
    await this.initialize();
    const result = [];
    for (const session of this.sessions.values()) {
      if (session.ownerId !== ownerId) continue;
      const refreshed = await this.refreshSession(session.id, ownerId);
      if (refreshed && ![TERMINAL_STATE_CLOSED, TERMINAL_STATE_FAILED].includes(refreshed.state)) result.push(refreshed);
    }
    return result.sort((a, b) => a.slot - b.slot || a.started_at.localeCompare(b.started_at) || a.terminal_id.localeCompare(b.terminal_id));
  }

  async cleanupIdleSessions({ idleMs = IDLE_RETENTION_MS } = {}) {
    await this.initialize();
    const cutoff = this.nowFn().getTime() - idleMs;
    const closed = [];
    for (const session of [...this.sessions.values()]) {
      await this.refreshSession(session.id, session.ownerId);
      if (session.clients.size || session.processRunning || Date.parse(session.lastActivityAt) > cutoff) continue;
      const terminal = await this.closeSession(session.id, session.ownerId);
      if (terminal) closed.push(terminal.terminal_id);
    }
    return { closed };
  }
}
