// P758 (Owner Q2 = A, 2026-12-05): the PATH the user's own terminal sees. Sessions
// and provider child processes start from it, and P759's automatic provider
// detection searches it, so both follow the same "copy the user actually runs".
//
// It is read like opening a terminal window: the account's login shell runs as an
// interactive login shell (-i -l). Both flags are required: nvm and similar tools
// are loaded from ~/.zshrc / ~/.bashrc, which a non-interactive login shell does
// not read. The shell gets only HOME, USER, SHELL and TERM, nothing from the Host
// service environment. A read that fails or times out is an error the caller
// shows; it never falls back to Oysterun's own Node.
import { spawn } from "child_process";
import { isAbsolute } from "path";
import { userInfo } from "os";

export const USER_LOGIN_SHELL_PATH_TIMEOUT_MS = 10_000;
const MARKER = "__OYSTERUN_USER_PATH__";
const MARKER_PATTERN = new RegExp(`${MARKER}(.*?)${MARKER}`, "su");

export class UserLoginShellPathError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "UserLoginShellPathError";
    this.code = "user_login_shell_path_unavailable";
    Object.assign(this, details);
  }
}

// The login shell comes from the account database, like a terminal login; HOME is
// the Host's own HOME, the home every other Host path already uses.
export function resolveUserLoginShellIdentity({ env = process.env, accountInfo = userInfo } = {}) {
  const account = accountInfo();
  const shell = account?.shell;
  if (typeof shell !== "string" || !isAbsolute(shell)) {
    throw new UserLoginShellPathError(
      "Could not read your terminal PATH: the account has no login shell",
      { shell: shell ?? null }
    );
  }
  const homeDir = env?.HOME;
  if (typeof homeDir !== "string" || !isAbsolute(homeDir)) {
    throw new UserLoginShellPathError(
      `Could not read your terminal PATH from ${shell}: HOME is not set`,
      { shell }
    );
  }
  return { shell, homeDir, userName: account.username };
}

function loginShellInvocation({ shell, homeDir, userName }) {
  return {
    command: shell,
    args: ["-i", "-l", "-c", `printf '${MARKER}%s${MARKER}' "$PATH"`],
    env: { HOME: homeDir, USER: userName, SHELL: shell, TERM: "dumb" },
  };
}

// Keeps only absolute folders, once each, in the shell's order.
function parseLoginShellPath(stdout) {
  const match = MARKER_PATTERN.exec(String(stdout || ""));
  if (!match) return null;
  const seen = new Set();
  const directories = [];
  for (const directory of match[1].split(":")) {
    if (!isAbsolute(directory) || /[\0\r\n]/u.test(directory) || seen.has(directory)) continue;
    seen.add(directory);
    directories.push(directory);
  }
  return directories.length ? directories.join(":") : null;
}

function readFailure(shell, reason, durationMs) {
  return new UserLoginShellPathError(
    `Could not read your terminal PATH from ${shell}: ${reason}`,
    { shell, duration_ms: durationMs }
  );
}

export function readUserLoginShellPath({
  identity = resolveUserLoginShellIdentity(),
  timeoutMs = USER_LOGIN_SHELL_PATH_TIMEOUT_MS,
  spawnFn = spawn,
  nowFn = Date.now,
} = {}) {
  const { command, args, env } = loginShellInvocation(identity);
  const startedAt = nowFn();
  return new Promise((resolvePath, rejectPath) => {
    let settled = false;
    let stdout = "";
    let child;
    const settle = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) rejectPath(error);
      else resolvePath(value);
    };
    // The shell runs in its own process group so a timeout also stops whatever
    // its startup files started.
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // The group already exited.
      }
      settle(readFailure(command, `timed out after ${timeoutMs} ms`, nowFn() - startedAt));
    }, timeoutMs);
    try {
      child = spawnFn(command, args, { env, stdio: ["ignore", "pipe", "ignore"], detached: true });
    } catch (error) {
      settle(readFailure(command, error.message, nowFn() - startedAt));
      return;
    }
    child.stdout.setEncoding("utf8");
    // The PATH is printed by the last command; a process the startup files left
    // running may keep stdout open, so the result does not wait for it to close.
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      const path = parseLoginShellPath(stdout);
      if (path) settle(null, { path, shell: command, duration_ms: nowFn() - startedAt });
    });
    child.on("error", (error) => settle(readFailure(command, error.message, nowFn() - startedAt)));
    child.on("close", (code, signal) => {
      settle(readFailure(
        command,
        `the shell printed no PATH (exit ${signal ? `signal ${signal}` : code})`,
        nowFn() - startedAt
      ));
    });
  });
}

// One Host-wide source. Every path that builds a Session or provider PATH awaits
// `refresh()` first (Session starts, restarts, restores, Scheduler runs; concurrent
// starts share one read), so the shell never runs synchronously on the Host's main
// thread. `current()` returns the latest completed read or throws its failure so the
// start shows it; with no completed read it throws: a caller skipped the refresh.
export function createUserLoginShellPathSource({
  readFn = () => readUserLoginShellPath(),
} = {}) {
  let latest = null;
  let pending = null;
  return {
    refresh() {
      if (!pending) {
        pending = Promise.resolve()
          .then(readFn)
          .then(
            (value) => {
              latest = { value };
            },
            (error) => {
              latest = { error };
            }
          )
          .finally(() => {
            pending = null;
          });
      }
      return pending;
    },
    current() {
      if (!latest) {
        const error = new Error(
          "The user's terminal PATH was not read before this provider start; await refresh() first"
        );
        error.code = "user_login_shell_path_not_read";
        throw error;
      }
      if (latest.error) throw latest.error;
      return latest.value;
    },
  };
}
