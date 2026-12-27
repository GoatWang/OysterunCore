// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P881 frozen before/after proof:
// On unmodified base (ccd5c6fa), TerminalSessionManager invokes bare "tmux" from PATH:
//   1. Under stripped system PATH (/usr/bin:/bin:/usr/sbin:/sbin), startSession fails with spawn tmux ENOENT.
//   2. Under a PATH containing a conflicting user tmux + hostile ~/.tmux.conf, it resolves the PATH tmux.
// On P881 candidate, both cases strictly execute the private bundled tmux by absolute path,
// ignore ~/.tmux.conf, never invoke PATH tmux, and run real commands inside the Terminal pane.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

function makeShortTemp(t, prefix) {
  const dir = mkdtempSync(join("/tmp", prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runChildScenario({ pathEnv, homePath, configDir, socketRoot, cwd, expectStubUnusedPath = null }) {
  const script = `
import { TerminalSessionManager } from ${JSON.stringify(new URL("./terminal-session-manager.mjs", import.meta.url).href)};
const mgr = new TerminalSessionManager({
  configDir: ${JSON.stringify(configDir)},
  homePath: ${JSON.stringify(homePath)},
  socketRoot: ${JSON.stringify(socketRoot)},
  shellPath: "/bin/sh",
  sleepFn: async () => {},
});
try {
  const started = await mgr.startSession("alice", ${JSON.stringify(cwd)});
  const rec = mgr.getSessionRecord(started.terminal_id, "alice");
  const { stdout } = await mgr.runTmux(rec, ["display-message", "-p", "-t", rec.target, "#{pid}|#{window_index}|#{pane_index}"]);
  const [panePid, winIdx, paneIdx] = String(stdout).trim().split("|");
  const receipt = {
    ok: true,
    terminal_id: started.terminal_id,
    state: started.state,
    tmux_command: mgr.tmuxCommand,
    session_tmux_command: rec.tmuxCommand || mgr.tmuxCommand,
    socket_path: rec.socketPath,
    pane_pid: Number(panePid),
    window_index: Number(winIdx),
    pane_index: Number(paneIdx),
  };
  await mgr.closeSession(started.terminal_id, "alice");
  process.stdout.write("P881_FROZEN_RECEIPT " + JSON.stringify(receipt) + "\\n");
} catch (err) {
  const receipt = {
    ok: false,
    error_code: err?.code || null,
    error_message: String(err?.message || err),
    tmux_command: mgr.tmuxCommand,
  };
  process.stdout.write("P881_FROZEN_RECEIPT " + JSON.stringify(receipt) + "\\n");
  process.exitCode = 1;
}
`;
  const env = { ...process.env };
  delete env.OYSTERUN_TMUX_COMMAND;
  env.PATH = pathEnv;
  env.HOME = homePath;
  const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: REPO_ROOT,
    env,
    encoding: "utf8",
    timeout: 20_000,
  });
  const line = String(res.stdout || "")
    .split(/\r?\n/)
    .find((l) => l.startsWith("P881_FROZEN_RECEIPT "));
  const receipt = line ? JSON.parse(line.slice("P881_FROZEN_RECEIPT ".length)) : null;
  if (expectStubUnusedPath) {
    return { res, receipt, stubTouched: existsSync(expectStubUnusedPath) };
  }
  return { res, receipt };
}

test("P881 frozen before/after 1: stripped system PATH starts Terminal via absolute private bundled tmux (not ENOENT)", (t) => {
  const root = makeShortTemp(t, "p881ba1-");
  const homePath = join(root, "home");
  const configDir = join(root, "cfg");
  const socketRoot = join(root, "otx");
  const cwd = join(root, "work");
  for (const d of [homePath, configDir, socketRoot, cwd]) mkdirSync(d, { recursive: true });

  const { res, receipt } = runChildScenario({
    pathEnv: "/usr/bin:/bin:/usr/sbin:/sbin",
    homePath,
    configDir,
    socketRoot,
    cwd,
  });
  console.log("P881_BEFORE_AFTER_1", JSON.stringify({ exit: res.status, receipt }));
  assert.equal(res.status, 0, `expected exit 0 under stripped PATH; got receipt=${JSON.stringify(receipt)} stderr=${res.stderr}`);
  assert.ok(receipt && receipt.ok === true);
  assert.equal(receipt.state, "running");
  assert.equal(isAbsolute(receipt.session_tmux_command), true, `tmux command must be absolute, got ${receipt.session_tmux_command}`);
  assert.doesNotMatch(receipt.session_tmux_command, /^\/opt\/homebrew\//, "must never use Homebrew tmux");
  assert.ok(Number.isInteger(receipt.pane_pid) && receipt.pane_pid > 1, "real shell pane must start");
});

test("P881 frozen before/after 2: conflicting PATH tmux and hostile ~/.tmux.conf are ignored in favor of private bundled tmux", (t) => {
  const root = makeShortTemp(t, "p881ba2-");
  const homePath = join(root, "home");
  const configDir = join(root, "cfg");
  const socketRoot = join(root, "otx");
  const cwd = join(root, "work");
  const poisonBin = join(root, "poison-bin");
  for (const d of [homePath, configDir, socketRoot, cwd, poisonBin]) mkdirSync(d, { recursive: true });

  const stubMarker = join(root, "path-tmux-was-called.marker");
  const poisonTmux = join(poisonBin, "tmux");
  writeFileSync(
    poisonTmux,
    `#!/bin/sh\necho "POISON_CALLED" > ${JSON.stringify(stubMarker)}\necho "poisoned PATH tmux should never run" >&2\nexit 99\n`
  );
  chmodSync(poisonTmux, 0o755);

  // Hostile user ~/.tmux.conf that would break :0.0 target assumptions if loaded
  writeFileSync(
    join(homePath, ".tmux.conf"),
    "set -g base-index 9\nset -g pane-base-index 9\nset -g prefix C-a\n"
  );

  const { res, receipt, stubTouched } = runChildScenario({
    pathEnv: `${poisonBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
    homePath,
    configDir,
    socketRoot,
    cwd,
    expectStubUnusedPath: stubMarker,
  });
  console.log("P881_BEFORE_AFTER_2", JSON.stringify({ exit: res.status, stubTouched, receipt }));
  assert.equal(stubTouched, false, "PATH tmux must NEVER be executed");
  assert.equal(res.status, 0, `expected exit 0 despite poisoned PATH tmux & ~/.tmux.conf; receipt=${JSON.stringify(receipt)}`);
  assert.ok(receipt && receipt.ok === true);
  assert.equal(receipt.state, "running");
  assert.equal(isAbsolute(receipt.session_tmux_command), true);
  assert.equal(receipt.window_index, 0, "user ~/.tmux.conf base-index 9 must be ignored");
  assert.equal(receipt.pane_index, 0, "user ~/.tmux.conf pane-base-index 9 must be ignored");
});
