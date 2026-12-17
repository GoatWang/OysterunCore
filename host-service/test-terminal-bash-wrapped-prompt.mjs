// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BASH_INIT_SCRIPT_PATH,
  TerminalSessionManager,
  buildTerminalShellLaunch,
  isBashShellPath,
} from "./terminal-session-manager.mjs";

let checks = 0;
const check = async (name, fn) => {
  await fn();
  checks += 1;
  console.log(`ok - ${name}`);
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(what, predicate, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(30);
  }
  assert.fail(`timed out waiting for ${what}`);
}

function bashMajorMinor(bashPath) {
  const res = spawnSync(bashPath, ["-c", 'printf "%s.%s" "${BASH_VERSINFO[0]}" "${BASH_VERSINFO[1]}"'], {
    encoding: "utf8",
  });
  if (res.status !== 0) return null;
  const [major, minor] = String(res.stdout || "").trim().split(".").map(Number);
  if (!Number.isInteger(major) || !Number.isInteger(minor)) return null;
  return { major, minor };
}

const UTF8_LANG = process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8";

function makeTmuxEnvExec(envOverrides) {
  const env = { ...process.env, ...envOverrides };
  if (!("LC_ALL" in envOverrides)) delete env.LC_ALL;
  return {
    execFileFn: (command, args, options = {}) =>
      new Promise((resolve, reject) => {
        execFile(command, args, { ...options, env }, (error, stdout, stderr) => {
          if (error) {
            error.stdout = stdout;
            error.stderr = stderr;
            reject(error);
            return;
          }
          resolve({ stdout, stderr });
        });
      }),
    spawnFn: (command, args, options = {}) => spawn(command, args, { ...options, env }),
  };
}

function capturePaneState(tmux, socketPath, target, { escape = false } = {}) {
  const cursor = spawnSync(
    tmux,
    ["-f", "/dev/null", "-S", socketPath, "display-message", "-p", "-t", target, "#{cursor_x} #{cursor_y} #{window_width} #{window_height}"],
    { encoding: "utf8" }
  );
  assert.equal(cursor.status, 0, cursor.stderr);
  const [cursorX, cursorY, width, height] = cursor.stdout.trim().split(/\s+/).map(Number);
  const captureArgs = ["-f", "/dev/null", "-S", socketPath, "capture-pane", "-p", "-t", target];
  if (escape) captureArgs.splice(5, 0, "-e");
  const pane = spawnSync(tmux, captureArgs, { encoding: "utf8" });
  assert.equal(pane.status, 0, pane.stderr);
  const lines = pane.stdout.split("\n");
  return { cursorX, cursorY, width, height, lines, row: lines[cursorY] ?? "" };
}

await check("buildTerminalShellLaunch uses HOME-preserving --posix -l ENV bootstrap only for Bash 4.4+", () => {
  assert.equal(existsSync(BASH_INIT_SCRIPT_PATH), true, "terminal-bash-init.sh exists");
  assert.equal(isBashShellPath("/bin/bash"), true);
  assert.equal(isBashShellPath("/usr/local/bin/bash"), true);
  assert.equal(isBashShellPath("-bash"), true);
  assert.equal(isBashShellPath("/bin/zsh"), false);
  assert.equal(isBashShellPath("/bin/sh"), false);
  assert.equal(isBashShellPath("/usr/bin/fish"), false);

  const bashLaunch = buildTerminalShellLaunch("/bin/bash", {
    baseEnv: {},
    bashVersionSupported: true,
  });
  assert.deepEqual(bashLaunch.command, ["/bin/bash", "--posix", "-l"]);
  assert.deepEqual(bashLaunch.env, [["ENV", BASH_INIT_SCRIPT_PATH]]);
  assert.equal(bashLaunch.env.some(([k]) => k === "HOME"), false, "never overrides HOME");

  const bashWithOrigEnv = buildTerminalShellLaunch("/bin/bash", {
    baseEnv: { ENV: "$HOME/user-env" },
    bashVersionSupported: true,
  });
  assert.deepEqual(bashWithOrigEnv.command, ["/bin/bash", "--posix", "-l"]);
  assert.deepEqual(bashWithOrigEnv.env, [
    ["ENV", BASH_INIT_SCRIPT_PATH],
    ["__OYSTERUN_HAS_ORIG_ENV", "1"],
    ["__OYSTERUN_ORIG_ENV", "$HOME/user-env"],
  ]);

  // Inherited POSIX mode (POSIXLY_CORRECT / POSIX_PEDANTIC): let Bash own its
  // native POSIX startup (including `$ENV` expansion) unchanged.
  assert.deepEqual(
    buildTerminalShellLaunch("/bin/bash", {
      baseEnv: { POSIXLY_CORRECT: "1", ENV: "$HOME/posix-hook.sh" },
      bashVersionSupported: true,
    }),
    { env: [], command: ["/bin/bash", "-l"] }
  );
  assert.deepEqual(
    buildTerminalShellLaunch("/bin/bash", {
      baseEnv: { POSIXLY_CORRECT: "", ENV: "$HOME/posix-hook.sh" },
      bashVersionSupported: true,
    }),
    { env: [], command: ["/bin/bash", "-l"] }
  );
  assert.deepEqual(
    buildTerminalShellLaunch("/bin/bash", {
      baseEnv: { POSIX_PEDANTIC: "1", ENV: "$HOME/posix-hook.sh" },
      bashVersionSupported: true,
    }),
    { env: [], command: ["/bin/bash", "-l"] }
  );

  // Older Bash (< 4.4, e.g. macOS /bin/bash 3.2) falls back to plain `bash -l`.
  assert.deepEqual(
    buildTerminalShellLaunch("/bin/bash", { baseEnv: {}, bashVersionSupported: false }),
    { env: [], command: ["/bin/bash", "-l"] }
  );

  assert.deepEqual(buildTerminalShellLaunch("/bin/zsh", { baseEnv: {}, bashVersionSupported: true }), {
    env: [],
    command: ["/bin/zsh", "-l"],
  });
  assert.deepEqual(buildTerminalShellLaunch("/bin/sh", { baseEnv: {}, bashVersionSupported: true }), {
    env: [],
    command: ["/bin/sh", "-l"],
  });
  assert.deepEqual(
    buildTerminalShellLaunch("/bin/bash", {
      initFilePath: "/nonexistent/init.sh",
      baseEnv: {},
      bashVersionSupported: true,
    }),
    { env: [], command: ["/bin/bash", "-l"] }
  );

  const hostDir = dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolve(hostDir, "..");
  const serverSrc = readFileSync(join(hostDir, "server.mjs"), "utf8");
  assert.match(serverSrc, /path === "\/terminal\/start"[\s\S]{0,400}cols:\s*Number\.isInteger\(body\.cols\)/);
  const surfaceSrc = readFileSync(
    join(repoRoot, "dev/client/web-chat/src/oysterun/surfaces/terminal/TerminalSurface.tsx"),
    "utf8"
  );
  assert.match(surfaceSrc, /fitRef\.current\?\.proposeDimensions\(\)[\s\S]{0,300}cols:\s*dims\.cols,\s*rows:\s*dims\.rows[\s\S]{0,300}'\/terminal\/start'/);
});

const tmux = spawnSync("sh", ["-c", "command -v tmux"], { encoding: "utf8" }).stdout.trim();
assert(tmux, "tmux is required on PATH");

const systemBash = spawnSync("sh", ["-c", "command -v bash"], { encoding: "utf8" }).stdout.trim() || "/bin/bash";
assert(existsSync(systemBash), "bash is required");

// Create an isolated scratch HOME with unmodified Ubuntu-style .profile and .bashrc.
const scratch = mkdtempSync(join(tmpdir(), "oysterun-bash-wrap-"));
const socketRoot = mkdtempSync("/tmp/otx-bw-");
const fakeHome = join(scratch, "home");
const deepDir = join(fakeHome, "oysterun-test-hosts", "P659-HP-L-20261129", "browser-root");
mkdirSync(deepDir, { recursive: true });

const UBUNTU_PROFILE = [
  'export OYSTERUN_TEST_PROFILE_LOADED=yes',
  'if [ -n "$BASH_VERSION" ] && [ -f "$HOME/.bashrc" ]; then',
  '  . "$HOME/.bashrc"',
  'fi',
  '',
].join("\n");

const UBUNTU_BASHRC = [
  'case $- in *i*) ;; *) return;; esac',
  'shopt -s checkwinsize',
  'export OYSTERUN_TEST_BASHRC_LOADED=yes',
  'alias test_user_alias="printf USER_ALIAS_OK"',
  '__user_pc_count=0',
  '__user_pc_last_rc=-1',
  '__user_prompt_hook() { __user_pc_last_rc=$?; __user_pc_count=$((__user_pc_count + 1)); }',
  'PROMPT_COMMAND="__user_prompt_hook"',
  "PS1='${debian_chroot:+($debian_chroot)}\\[\\033[01;32m\\]oysterun@oysterun-test-host-20261128-155249-ee409d\\[\\033[00m\\]:\\[\\033[01;34m\\]\\w\\[\\033[00m\\]\\$ '",
  '',
].join("\n");

writeFileSync(join(fakeHome, ".profile"), UBUNTU_PROFILE);
writeFileSync(join(fakeHome, ".bashrc"), UBUNTU_BASHRC);
const bashrcBefore = readFileSync(join(fakeHome, ".bashrc"), "utf8");

function makeSink() {
  const chunks = [];
  return {
    output(buf) { chunks.push(Buffer.from(buf)); },
    message() {},
    closed() {},
    text() { return Buffer.concat(chunks).toString("utf8"); },
  };
}

const managersToClean = [];

try {
  await check("startSession respects optional initial cols/rows and preserves user Bash login settings", async () => {
    const { execFileFn, spawnFn } = makeTmuxEnvExec({
      HOME: fakeHome,
      LANG: UTF8_LANG,
      HISTFILE: "/dev/null",
    });
    const manager = new TerminalSessionManager({
      tmuxCommand: tmux,
      shellPath: systemBash,
      homePath: fakeHome,
      configDir: join(scratch, "cfg-sys"),
      socketRoot,
      execFileFn,
      spawnFn,
    });
    managersToClean.push(manager);

    const started = await manager.startSession("owner-sys", deepDir, { cols: 47, rows: 17 });
    const record = manager.getSessionRecord(started.terminal_id, "owner-sys");
    const sink = makeSink();
    const client = await manager.attachClient(record.id, "owner-sys", { cols: 47, rows: 17, sink });
    try {
      const initial = capturePaneState(tmux, record.socketPath, record.target);
      assert.equal(initial.width, 47);
      assert.equal(initial.height, 17);

      await client.input(Buffer.from("false\r"));
      await sleep(120);
      await client.input(Buffer.from('printf "SETTINGS:%s:%s:%s:%s:%s:%s:%s:%s:" "$?" "$OYSTERUN_TEST_PROFILE_LOADED" "$OYSTERUN_TEST_BASHRC_LOADED" "$__user_pc_last_rc" "$(shopt -q login_shell && echo login || echo nonlogin)" "$(shopt -qo posix && echo posix || echo noposix)" "${ENV-unset}" "${POSIXLY_CORRECT-unset}"; test_user_alias; echo ""\r'));
      await waitFor("settings check output", () => sink.text().includes("SETTINGS:1:yes:yes:1:login:noposix:unset:unset:USER_ALIAS_OK"));
      assert.equal(readFileSync(join(fakeHome, ".bashrc"), "utf8"), bashrcBefore, "user .bashrc is never modified");
    } finally {
      client.close("done");
      await manager.closeSession(record.id, "owner-sys");
    }
  });

  // Run the full wrapped-colored-prompt Bash 5.2+ reproduction & fix verification
  // whenever an affected Bash (>= 4.4) is available (system bash on Ubuntu/Linux,
  // or OYSTERUN_TEST_BASH_BIN in local macOS verification).
  const candidateBash =
    process.env.TEST_BASH_BIN ||
    process.env.OYSTERUN_TEST_BASH_BIN ||
    ["/opt/homebrew/bin/bash", "/usr/local/bin/bash", systemBash].find((p) => {
      if (!existsSync(p)) return false;
      const v = bashMajorMinor(p);
      return Boolean(v && (v.major > 4 || (v.major === 4 && v.minor >= 4)));
    }) ||
    systemBash;
  const ver = existsSync(candidateBash) ? bashMajorMinor(candidateBash) : null;
  const supportsGuard = Boolean(ver && (ver.major > 4 || (ver.major === 4 && ver.minor >= 4)));

  if (supportsGuard) {
    // 1. Control check: prove raw Bash 5.2.x without Oysterun init reproduces the exact 47-col corruption.
    if (ver.major === 5 && ver.minor === 2) {
      await check("BEFORE control: raw Bash 5.2 login shell at 47 cols corrupts typing on wrapped colored Ubuntu prompt", async () => {
        const controlSock = join(socketRoot, "control-raw.sock");
        const env = { ...process.env, HOME: fakeHome, LANG: UTF8_LANG, HISTFILE: "/dev/null" };
        delete env.LC_ALL;
        const created = spawnSync(
          tmux,
          ["-f", "/dev/null", "-S", controlSock, "new-session", "-d", "-s", "ctrl52", "-x", "47", "-y", "17", "-c", deepDir, candidateBash, "-l"],
          { env, encoding: "utf8" }
        );
        assert.equal(created.status, 0, created.stderr);
        try {
          await waitFor("raw prompt ready", () => capturePaneState(tmux, controlSock, "ctrl52:0.0").row.includes("owser-root$"));
          for (const ch of "echo hello") {
            const hex = Buffer.from(ch, "utf8").toString("hex");
            spawnSync(tmux, ["-f", "/dev/null", "-S", controlSock, "send-keys", "-t", "ctrl52:0.0", "-H", hex], { env });
            await sleep(35);
          }
          await sleep(80);
          const after = capturePaneState(tmux, controlSock, "ctrl52:0.0");
          if (process.env.TEST_EVIDENCE_DIR) {
            mkdirSync(process.env.TEST_EVIDENCE_DIR, { recursive: true });
            writeFileSync(
              join(process.env.TEST_EVIDENCE_DIR, "before-raw-bash52-47col.json"),
              `${JSON.stringify(after, null, 2)}\n`
            );
          }
          assert.notEqual(
            after.row.trim(),
            "owser-root$ echo hello",
            `expected Bash 5.2 raw prompt corruption at 47 cols, got row=${JSON.stringify(after.row)}`
          );
          assert.match(after.row, /^cho hello/, `expected left-edge overwrite in raw Bash 5.2, got ${JSON.stringify(after.row)}`);
        } finally {
          spawnSync(tmux, ["-f", "/dev/null", "-S", controlSock, "kill-server"], { env });
          rmSync(controlSock, { force: true });
        }
      });
    }

    await check(`AFTER fix (Bash ${ver.major}.${ver.minor}): wrapped colored Ubuntu prompt at 47 cols types echo hello in order, cursor exact, executes hello, preserves colors & settings`, async () => {
      const { execFileFn, spawnFn } = makeTmuxEnvExec({
        HOME: fakeHome,
        LANG: UTF8_LANG,
        HISTFILE: "/dev/null",
      });
      const manager = new TerminalSessionManager({
        tmuxCommand: tmux,
        shellPath: candidateBash,
        homePath: fakeHome,
        configDir: join(scratch, "cfg-fixed"),
        socketRoot,
        execFileFn,
        spawnFn,
      });
      managersToClean.push(manager);

      const started = await manager.startSession("owner-52", deepDir, { cols: 47, rows: 17 });
      const record = manager.getSessionRecord(started.terminal_id, "owner-52");
      const sink = makeSink();
      const client = await manager.attachClient(record.id, "owner-52", { cols: 47, rows: 17, sink });
      try {
        await waitFor("guarded prompt ready", () => {
          const state = capturePaneState(tmux, record.socketPath, record.target);
          return state.row.trimEnd() === "$" && state.cursorX === 2 && state.lines.some((l) => l.includes("owser-root"));
        });

        // Verify prompt colors (green user@host and blue cwd) are still rendered above the typing row.
        const colored = capturePaneState(tmux, record.socketPath, record.target, { escape: true });
        const joinedAnsi = colored.lines.join("\n");
        assert.match(joinedAnsi, /\x1b\[(?:0?1;32|1m\x1b\[32)m/, "green user@host color is preserved");
        assert.match(joinedAnsi, /\x1b\[(?:0?1;34|1m\x1b\[34)m/, "blue directory color is preserved");

        // Type "echo hello" one character at a time (matching real phone key taps).
        for (const ch of "echo hello") {
          await client.input(Buffer.from(ch, "utf8"));
          await sleep(30);
        }
        await waitFor("typed echo hello visible", () => capturePaneState(tmux, record.socketPath, record.target).row.trimEnd() === "$ echo hello");
        const typedState = capturePaneState(tmux, record.socketPath, record.target);
        if (process.env.TEST_EVIDENCE_DIR) {
          mkdirSync(process.env.TEST_EVIDENCE_DIR, { recursive: true });
          writeFileSync(
            join(process.env.TEST_EVIDENCE_DIR, "after-fixed-bash52-47col-typed.json"),
            `${JSON.stringify({ ...typedState, ansiLines: colored.lines.slice(0, 6) }, null, 2)}\n`
          );
        }
        assert.equal(typedState.row.trimEnd(), "$ echo hello", "typed command stays visibly in order");
        assert.equal(typedState.cursorX, 12, "cursor sits immediately after '$ echo hello'");

        // Execute and confirm stdout is exactly "hello".
        await client.input(Buffer.from("\r"));
        await waitFor("hello output", () => {
          const state = capturePaneState(tmux, record.socketPath, record.target);
          return state.lines.some((line) => line.trim() === "hello") && state.row.trimEnd() === "$" && state.cursorX === 2;
        });

        // Up-arrow history recall shows "$ echo hello" in order with exact cursor.
        await client.input(Buffer.from("\x1b[A"));
        await waitFor("history recall", () => {
          const state = capturePaneState(tmux, record.socketPath, record.target);
          return state.row.trimEnd() === "$ echo hello" && state.cursorX === 12;
        });
        await client.input(Buffer.from("\x15")); // Ctrl+U clears line
        await waitFor("ctrl+u cleared history recall", () => {
          const state = capturePaneState(tmux, record.socketPath, record.target);
          return state.row.trimEnd() === "$" && state.cursorX === 2;
        });

        // Ordinary shell input: Backspace edit, Ctrl+U kill, long command wrap (>47 cols), UTF-8, set -u safety.
        for (const ch of "echo helx") {
          await client.input(Buffer.from(ch, "utf8"));
          await sleep(15);
        }
        await client.input(Buffer.from("\x7flo"));
        await waitFor("backspace edit", () => capturePaneState(tmux, record.socketPath, record.target).row.trimEnd() === "$ echo hello");
        await client.input(Buffer.from("\x15")); // Ctrl+U clears line
        await waitFor("ctrl+u cleared line", () => {
          const state = capturePaneState(tmux, record.socketPath, record.target);
          return state.row.trimEnd() === "$" && state.cursorX === 2;
        });

        // Long command (> 47 cols) wraps cleanly to the next line and executes accurately.
        const longCmd = "echo wrap_0123456789_abcdefghij_klmnopqrstuvwxyz_end";
        await client.input(Buffer.from(`${longCmd}\r`));
        await waitFor("long wrapped command output", () => sink.text().includes("wrap_0123456789_abcdefghij_klmnopqrstuvwxyz_end"));

        await client.input(Buffer.from("echo utf8-你好-ok\r"));
        await waitFor("utf8 output", () => sink.text().includes("utf8-你好-ok"));

        // Verify set -u safety and user settings / PROMPT_COMMAND / $? preservation.
        await client.input(Buffer.from("set -u; false\r"));
        await sleep(100);
        await client.input(Buffer.from('printf "USER:%s:%s:%s:%s:" "$?" "$OYSTERUN_TEST_PROFILE_LOADED" "$OYSTERUN_TEST_BASHRC_LOADED" "$__user_pc_last_rc"; test_user_alias; echo ""; set +u\r'));
        await waitFor("set -u and user settings", () => sink.text().includes("USER:1:yes:yes:1:USER_ALIAS_OK"));

        // Short colored prompt stays single-line; cd into deep dir engages guard; cd ~ restores single-line.
        await client.input(Buffer.from("PS1='\\[\\033[01;32m\\]user@box\\[\\033[00m\\]:\\[\\033[01;34m\\]\\w\\[\\033[00m\\]\\$ '; cd ~\r"));
        await waitFor("short colored prompt stays single-line", () => {
          const state = capturePaneState(tmux, record.socketPath, record.target);
          return state.row.trimEnd() === "user@box:~$" && state.cursorX === 12;
        });
        await client.input(Buffer.from("cd - >/dev/null\r"));
        await waitFor("deep dir re-engages multiline guard", () => {
          const state = capturePaneState(tmux, record.socketPath, record.target);
          return state.row.trimEnd() === "$" && state.cursorX === 2;
        });
        await client.input(Buffer.from("cd ~\r"));
        await waitFor("cd ~ restores single-line colored prompt", () => {
          const state = capturePaneState(tmux, record.socketPath, record.target);
          return state.row.trimEnd() === "user@box:~$" && state.cursorX === 12;
        });

        // Plain non-colored long prompt is left completely untouched.
        await client.input(Buffer.from("PS1='plain-user@very-long-hostname-for-test:~/some/very/deep/folder$ '\r"));
        await waitFor("plain long prompt untouched", () => {
          const state = capturePaneState(tmux, record.socketPath, record.target);
          return state.row.trimEnd().endsWith("folder$");
        });

        // Respecting a user's manual custom PS1 change mid-session.
        await client.input(Buffer.from("PS1='mycustom> '\r"));
        await waitFor("custom PS1 respected", () => {
          const state = capturePaneState(tmux, record.socketPath, record.target);
          return state.row.trimEnd() === "mycustom>" && state.cursorX === 10;
        });
      } finally {
        client.close("done");
        await manager.closeSession(record.id, "owner-52");
      }
    });

    await check(`AFTER fix (Bash ${ver.major}.${ver.minor}): shared-terminal 132->47 resize types echo hello immediately on first key with no synthetic Enter`, async () => {
      const { execFileFn, spawnFn } = makeTmuxEnvExec({
        HOME: fakeHome,
        LANG: UTF8_LANG,
        HISTFILE: "/dev/null",
      });
      const manager = new TerminalSessionManager({
        tmuxCommand: tmux,
        shellPath: candidateBash,
        homePath: fakeHome,
        configDir: join(scratch, "cfg-resize-132-47"),
        socketRoot,
        execFileFn,
        spawnFn,
      });
      managersToClean.push(manager);

      // Start fresh at wide desktop size (132x24), with no prior user commands.
      const started = await manager.startSession("owner-resize", deepDir, { cols: 132, rows: 24 });
      const record = manager.getSessionRecord(started.terminal_id, "owner-resize");
      const desktopSink = makeSink();
      const desktopClient = await manager.attachClient(record.id, "owner-resize", { cols: 132, rows: 24, sink: desktopSink });
      let phoneClient = null;
      try {
        await waitFor("fresh 132-col prompt ready", () => {
          const st = capturePaneState(tmux, record.socketPath, record.target);
          return st.width === 132 && st.row.trimEnd() === "$" && st.cursorX === 2;
        });

        // Phone attaches to the same shared terminal (132 -> 47) and types immediately,
        // with NO synthetic Enter or prior user action.
        const phoneSink = makeSink();
        phoneClient = await manager.attachClient(record.id, "owner-resize", { cols: 47, rows: 17, sink: phoneSink });
        await waitFor("shared terminal resized to 47 cols", () => capturePaneState(tmux, record.socketPath, record.target).width === 47);
        await sleep(120);

        for (const ch of "echo hello") {
          await phoneClient.input(Buffer.from(ch, "utf8"));
          await sleep(30);
        }
        await waitFor("immediate echo hello after 132->47 resize", () => {
          const st = capturePaneState(tmux, record.socketPath, record.target);
          return st.width === 47 && st.row.trimEnd() === "$ echo hello" && st.cursorX === 12;
        });
        const typedAfterResize = capturePaneState(tmux, record.socketPath, record.target);
        assert.equal(typedAfterResize.row.trimEnd(), "$ echo hello");
        assert.equal(typedAfterResize.cursorX, 12);

        await phoneClient.input(Buffer.from("\r"));
        await waitFor("hello executed after 132->47 immediate typing", () => {
          const st = capturePaneState(tmux, record.socketPath, record.target);
          return st.lines.some((line) => line.trim() === "hello") && st.row.trimEnd() === "$" && st.cursorX === 2;
        });
      } finally {
        phoneClient?.close("done");
        desktopClient.close("done");
        await manager.closeSession(record.id, "owner-resize");
      }
    });

    await check(`AFTER fix (Bash ${ver.major}.${ver.minor}): genuine login_shell/logout/.bash_logout, single PS1 expansion, wide desktop, and Unicode width`, async () => {
      const cases = [
        {
          name: "dynamic",
          cols: 47,
          body: '$(printf x >> "$HOME/count"; printf safe)',
          expectRow: "safe$",
          expectCursorX: 6,
          expectCounts: [1, 2],
        },
        {
          name: "dynamic-wrapped",
          cols: 47,
          body: '$(printf x >> "$HOME/count"; printf "long-user@host:~/very/deep/directory/path/here")',
          expectRow: "$",
          expectCursorX: 2,
          expectCounts: [1, 2],
        },
        {
          name: "wide",
          cols: 132,
          body: "host:~/ordinary/desktop/project/working/directory",
          expectRow: "host:~/ordinary/desktop/project/working/directory$",
          expectCursorX: 51,
          expectCounts: [0, 0],
        },
        {
          name: "unicode",
          cols: 47,
          body: "é".repeat(20),
          expectRow: `${"é".repeat(20)}$`,
          expectCursorX: 22,
          expectCounts: [0, 0],
        },
        {
          name: "dashes",
          cols: 47,
          body: "\u2014".repeat(24),
          expectRow: `${"\u2014".repeat(24)}$`,
          expectCursorX: 26,
          expectCounts: [0, 0],
        },
        {
          name: "combining",
          cols: 47,
          body: "a\u0301".repeat(24),
          expectRow: `${"a\u0301".repeat(24)}$`,
          expectCursorX: 26,
          expectCounts: [0, 0],
        },
        {
          name: "cjk",
          cols: 47,
          body: "\u6f22".repeat(16),
          expectRow: `${"\u6f22".repeat(16)}$`,
          expectCursorX: 34,
          expectCounts: [0, 0],
        },
        {
          name: "cjk-wrapped",
          cols: 47,
          body: "\u6f22".repeat(24),
          expectRow: "$",
          expectCursorX: 2,
          expectCounts: [0, 0],
        },
      ];

      for (const tc of cases) {
        const tcHome = join(scratch, `home-${tc.name}`);
        mkdirSync(tcHome, { recursive: true });
        writeFileSync(
          join(tcHome, ".bash_profile"),
          [
            'printf "%s|%s|%s|%s|%s\\n" "$HOME" "$(shopt -qo posix && echo posix || echo noposix)" "$(shopt -q inherit_errexit && echo inher || echo noinher)" "${ENV-unset}" "${POSIXLY_CORRECT-unset}" > "$HOME/startup-state"',
            'if shopt -q login_shell; then echo login; else echo nonlogin; fi > "$HOME/hook"',
            'PROMPT_COMMAND=\'echo prompt >> "$HOME/hook"\'',
            `PS1='\\[\\e[32m\\]${tc.body}\\[\\e[0m\\]$ '`,
            "",
          ].join("\n")
        );
        writeFileSync(join(tcHome, ".bash_logout"), 'echo logout >> "$HOME/hook"\n');

        const { execFileFn, spawnFn } = makeTmuxEnvExec({
          HOME: tcHome,
          LANG: UTF8_LANG,
          HISTFILE: "/dev/null",
        });
        const manager = new TerminalSessionManager({
          tmuxCommand: tmux,
          shellPath: candidateBash,
          homePath: tcHome,
          configDir: join(scratch, `cfg-${tc.name}`),
          socketRoot,
          execFileFn,
          spawnFn,
        });
        managersToClean.push(manager);

        const started = await manager.startSession(`owner-${tc.name}`, tcHome, { cols: tc.cols, rows: 24 });
        const record = manager.getSessionRecord(started.terminal_id, `owner-${tc.name}`);
        const sink = makeSink();
        const client = await manager.attachClient(record.id, `owner-${tc.name}`, { cols: tc.cols, rows: 24, sink });
        try {
          await waitFor(`${tc.name} initial prompt`, () => {
            const st = capturePaneState(tmux, record.socketPath, record.target);
            return st.row.trimEnd() === tc.expectRow && st.cursorX === tc.expectCursorX;
          });
          const countPath = join(tcHome, "count");
          const firstCount = existsSync(countPath) ? readFileSync(countPath).length : 0;
          assert.equal(firstCount, tc.expectCounts[0], `${tc.name} first expansion count`);

          await client.input(Buffer.from(":\r"));
          await waitFor(`${tc.name} second prompt`, () => {
            const hooks = existsSync(join(tcHome, "hook")) ? readFileSync(join(tcHome, "hook"), "utf8") : "";
            return hooks.split("\n").filter((line) => line === "prompt").length >= 2;
          });
          await sleep(80);
          const secondCount = existsSync(countPath) ? readFileSync(countPath).length : 0;
          assert.equal(secondCount, tc.expectCounts[1], `${tc.name} second expansion count`);

          // Genuine login shell accepts `logout` and runs ~/.bash_logout.
          await client.input(Buffer.from("logout\r"));
          await waitFor(`${tc.name} logout executed .bash_logout and closed session`, () => {
            const hooks = existsSync(join(tcHome, "hook")) ? readFileSync(join(tcHome, "hook"), "utf8") : "";
            return hooks.includes("logout\n") && record.state === "closed";
          });
          const hooks = readFileSync(join(tcHome, "hook"), "utf8");
          assert.equal(hooks, "login\nprompt\nprompt\nlogout\n", `${tc.name} exact login/prompt/logout hook sequence`);
          const startupState = readFileSync(join(tcHome, "startup-state"), "utf8").trim();
          assert.equal(startupState, `${tcHome}|noposix|noinher|unset|unset`, `${tc.name} preserves real HOME and non-POSIX Bash state`);
          assert.equal(existsSync(join(socketRoot, "bash-login")), false, "no synthetic bash-login HOME directory created");
        } finally {
          client.close("done");
          await manager.closeSession(record.id, `owner-${tc.name}`);
        }
      }
    });

    await check(`AFTER fix (Bash ${ver.major}.${ver.minor}): inherited POSIXLY_CORRECT=1 with literal ENV='$HOME/...' lets Bash own startup and expands ENV once`, async () => {
      const posixHome = join(scratch, "home-posix-env");
      mkdirSync(posixHome, { recursive: true });
      writeFileSync(
        join(posixHome, "posix-hook.sh"),
        [
          'printf x >> "$HOME/env-hits"',
          'printf "%s|%s|%s|%s|%s\\n" "$HOME" "$(shopt -qo posix && echo posix || echo noposix)" "$(shopt -q login_shell && echo login || echo nonlogin)" "${ENV-unset}" "${POSIXLY_CORRECT-unset}" > "$HOME/posix-state"',
          'PS1="POSIX-READY$ "',
          "",
        ].join("\n")
      );
      writeFileSync(join(posixHome, ".bash_logout"), 'echo logout > "$HOME/logout-hit"\n');

      const savedPosix = process.env.POSIXLY_CORRECT;
      const savedEnv = process.env.ENV;
      process.env.POSIXLY_CORRECT = "1";
      process.env.ENV = "$HOME/posix-hook.sh";
      let manager = null;
      let record = null;
      let client = null;
      try {
        const { execFileFn, spawnFn } = makeTmuxEnvExec({
          HOME: posixHome,
          LANG: UTF8_LANG,
          HISTFILE: "/dev/null",
          POSIXLY_CORRECT: "1",
          ENV: "$HOME/posix-hook.sh",
        });
        manager = new TerminalSessionManager({
          tmuxCommand: tmux,
          shellPath: candidateBash,
          homePath: posixHome,
          configDir: join(scratch, "cfg-posix-env"),
          socketRoot,
          execFileFn,
          spawnFn,
        });
        managersToClean.push(manager);

        const started = await manager.startSession("owner-posix", posixHome, { cols: 80, rows: 24 });
        record = manager.getSessionRecord(started.terminal_id, "owner-posix");
        const sink = makeSink();
        client = await manager.attachClient(record.id, "owner-posix", { cols: 80, rows: 24, sink });

        await waitFor("POSIX ENV hook expanded and sourced once", () => {
          const st = capturePaneState(tmux, record.socketPath, record.target);
          return st.row.trimEnd() === "POSIX-READY$" && existsSync(join(posixHome, "posix-state"));
        });
        assert.equal(readFileSync(join(posixHome, "env-hits"), "utf8"), "x", "expanded ENV hook sourced exactly once");
        assert.equal(
          readFileSync(join(posixHome, "posix-state"), "utf8").trim(),
          `${posixHome}|posix|login|$HOME/posix-hook.sh|1`
        );

        await client.input(Buffer.from("logout\r"));
        await waitFor("POSIX login shell logout ran .bash_logout", () => {
          return existsSync(join(posixHome, "logout-hit")) && record.state === "closed";
        });
        assert.equal(readFileSync(join(posixHome, "logout-hit"), "utf8").trim(), "logout");
      } finally {
        if (savedPosix === undefined) delete process.env.POSIXLY_CORRECT;
        else process.env.POSIXLY_CORRECT = savedPosix;
        if (savedEnv === undefined) delete process.env.ENV;
        else process.env.ENV = savedEnv;
        client?.close("done");
        if (manager && record) {
          await manager.closeSession(record.id, "owner-posix");
        }
      }
    });

    await check(`AFTER fix (Bash ${ver.major}.${ver.minor}): version detection never runs inherited BASH_ENV (silent or banner) on fresh processes`, async () => {
      const mgrModuleUrl = new URL("./terminal-session-manager.mjs", import.meta.url).href;
      for (const mode of ["silent", "banner"]) {
        const hookDir = join(scratch, `bash-env-${mode}`);
        mkdirSync(hookDir, { recursive: true });
        const hookHits = join(hookDir, "hits");
        const hookFile = join(hookDir, "hook.sh");
        writeFileSync(
          hookFile,
          mode === "banner"
            ? `printf x >> ${JSON.stringify(hookHits)}\necho "benign-bash-env-banner"\n`
            : `printf x >> ${JSON.stringify(hookHits)}\n`
        );

        // Fresh Node process (uncached supportsBashPosixEnvLogin) with inherited BASH_ENV.
        const freshEnv = { ...process.env, BASH_ENV: hookFile };
        delete freshEnv.POSIXLY_CORRECT;
        delete freshEnv.POSIX_PEDANTIC;
        delete freshEnv.ENV;
        const probe = spawnSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `import { supportsBashPosixEnvLogin, buildTerminalShellLaunch } from ${JSON.stringify(mgrModuleUrl)};` +
              `const supported = supportsBashPosixEnvLogin(${JSON.stringify(candidateBash)});` +
              `const launch = buildTerminalShellLaunch(${JSON.stringify(candidateBash)});` +
              `console.log(JSON.stringify({ supported, launch }));`,
          ],
          { encoding: "utf8", env: freshEnv }
        );
        assert.equal(probe.status, 0, probe.stderr);
        const parsed = JSON.parse(probe.stdout.trim());
        assert.equal(parsed.supported, true, `${mode}: supportsBashPosixEnvLogin must return true`);
        assert.deepEqual(parsed.launch, {
          env: [["ENV", BASH_INIT_SCRIPT_PATH]],
          command: [candidateBash, "--posix", "-l"],
        });
        assert.equal(existsSync(hookHits), false, `${mode}: BASH_ENV hook must not execute during version detection`);

        // Live 47-col and 132->47 (no Enter) terminal sessions under inherited BASH_ENV.
        const { execFileFn, spawnFn } = makeTmuxEnvExec({
          HOME: fakeHome,
          LANG: UTF8_LANG,
          HISTFILE: "/dev/null",
          BASH_ENV: hookFile,
        });
        const manager = new TerminalSessionManager({
          tmuxCommand: tmux,
          shellPath: candidateBash,
          homePath: fakeHome,
          configDir: join(scratch, `cfg-bashenv-${mode}`),
          socketRoot,
          execFileFn,
          spawnFn,
        });
        managersToClean.push(manager);

        const started = await manager.startSession(`owner-bashenv-${mode}`, deepDir, { cols: 132, rows: 24 });
        const record = manager.getSessionRecord(started.terminal_id, `owner-bashenv-${mode}`);
        const desktopSink = makeSink();
        const desktopClient = await manager.attachClient(record.id, `owner-bashenv-${mode}`, { cols: 132, rows: 24, sink: desktopSink });
        let phoneClient = null;
        try {
          await waitFor(`${mode} 132-col prompt ready`, () => {
            const st = capturePaneState(tmux, record.socketPath, record.target);
            return st.width === 132 && st.row.trimEnd() === "$" && st.cursorX === 2;
          });
          phoneClient = await manager.attachClient(record.id, `owner-bashenv-${mode}`, { cols: 47, rows: 17, sink: makeSink() });
          await waitFor(`${mode} resized to 47`, () => capturePaneState(tmux, record.socketPath, record.target).width === 47);
          await sleep(120);

          await phoneClient.input(Buffer.from("e", "utf8"));
          await waitFor(`${mode} first e after 132->47`, () => {
            const st = capturePaneState(tmux, record.socketPath, record.target);
            return st.row.trimEnd() === "$ e" && st.cursorX === 3;
          });
          for (const ch of "cho hello") {
            await phoneClient.input(Buffer.from(ch, "utf8"));
            await sleep(25);
          }
          await waitFor(`${mode} echo hello after 132->47`, () => {
            const st = capturePaneState(tmux, record.socketPath, record.target);
            return st.row.trimEnd() === "$ echo hello" && st.cursorX === 12;
          });
          await phoneClient.input(Buffer.from("\r"));
          await waitFor(`${mode} hello executed`, () => {
            const st = capturePaneState(tmux, record.socketPath, record.target);
            return st.lines.some((line) => line.trim() === "hello") && st.row.trimEnd() === "$" && st.cursorX === 2;
          });
          assert.equal(existsSync(hookHits), false, `${mode}: interactive login shell must not run BASH_ENV`);
        } finally {
          phoneClient?.close("done");
          desktopClient.close("done");
          await manager.closeSession(record.id, `owner-bashenv-${mode}`);
        }
      }
    });

    await check(`AFTER fix (Bash ${ver.major}.${ver.minor}): preserves array PROMPT_COMMAND`, async () => {
      const arrayHome = join(scratch, "home-array");
      const arrayDeep = join(arrayHome, "oysterun-test-hosts", "P659-HP-L-20261129", "browser-root");
      mkdirSync(arrayDeep, { recursive: true });
      writeFileSync(join(arrayHome, ".profile"), UBUNTU_PROFILE);
      writeFileSync(
        join(arrayHome, ".bashrc"),
        [
          'case $- in *i*) ;; *) return;; esac',
          'shopt -s checkwinsize',
          '__arr_hits=0',
          '__arr_hook() { __arr_hits=$((__arr_hits + 1)); }',
          'PROMPT_COMMAND=(__arr_hook)',
          "PS1='\\[\\033[01;32m\\]oysterun@oysterun-test-host-20261128-155249-ee409d\\[\\033[00m\\]:\\[\\033[01;34m\\]\\w\\[\\033[00m\\]\\$ '",
          '',
        ].join("\n")
      );
      const { execFileFn, spawnFn } = makeTmuxEnvExec({
        HOME: arrayHome,
        LANG: UTF8_LANG,
        HISTFILE: "/dev/null",
      });
      const manager = new TerminalSessionManager({
        tmuxCommand: tmux,
        shellPath: candidateBash,
        homePath: arrayHome,
        configDir: join(scratch, "cfg-arr"),
        socketRoot,
        execFileFn,
        spawnFn,
      });
      managersToClean.push(manager);
      const started = await manager.startSession("owner-arr", arrayDeep, { cols: 47, rows: 17 });
      const record = manager.getSessionRecord(started.terminal_id, "owner-arr");
      const sink = makeSink();
      const client = await manager.attachClient(record.id, "owner-arr", { cols: 47, rows: 17, sink });
      try {
        await waitFor("array PROMPT_COMMAND guarded prompt", () => {
          const state = capturePaneState(tmux, record.socketPath, record.target);
          return state.row.trimEnd() === "$" && state.cursorX === 2;
        });
        await client.input(Buffer.from('echo "ARR_HITS=$__arr_hits"\r'));
        await waitFor("array hook executed", () => /ARR_HITS=[1-9]/.test(sink.text()));
      } finally {
        client.close("done");
        await manager.closeSession(record.id, "owner-arr");
      }
    });

    if (process.env.TEST_BROWSER_VERIFY === "1") {
      await check(`AFTER E2E browser (Bash ${ver.major}.${ver.minor}): real Host + TerminalSurface xterm.js at 47 cols`, async () => {
        const hostServiceDir = dirname(fileURLToPath(import.meta.url));
        const repoRoot = resolve(hostServiceDir, "..");
        const { chromium } = await import("@playwright/test");
        const e2eHome = mkdtempSync("/tmp/otx-e2e-");
        const e2eDeep = join(e2eHome, "oysterun-test-hosts", "P659-HP-L-20261129", "browser-root");
        const e2eConfigDir = join(scratch, "e2e-config");
        const e2eLogPath = join(scratch, "e2e-host.log");
        mkdirSync(e2eDeep, { recursive: true });
        writeFileSync(join(e2eHome, ".profile"), UBUNTU_PROFILE);
        writeFileSync(join(e2eHome, ".bashrc"), UBUNTU_BASHRC);
        const password = "e2e-terminal-password";

        const origCfg = process.env.OYSTERUN_CONFIG_DIR;
        process.env.OYSTERUN_CONFIG_DIR = e2eConfigDir;
        const { writeConfig } = await import(`./config.mjs?bw=${Date.now()}`);
        const { hashDashboardPassword } = await import(`./dashboard-password.mjs?bw=${Date.now()}`);
        writeConfig({
          dashboard_user: "admin",
          dashboard_password_hash: hashDashboardPassword(password),
          default_browse_path: e2eDeep,
        });
        if (origCfg === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
        else process.env.OYSTERUN_CONFIG_DIR = origCfg;

        const port = await new Promise((res, rej) => {
          const srv = createServer();
          srv.once("error", rej);
          srv.listen(0, "127.0.0.1", () => {
            const addr = srv.address();
            srv.close(() => res(addr.port));
          });
        });
        const baseUrl = `http://127.0.0.1:${port}`;
        const hostEnv = {
          ...process.env,
          HOME: e2eHome,
          SHELL: candidateBash,
          LANG: UTF8_LANG,
          HISTFILE: "/dev/null",
          OYSTERUN_CONFIG_DIR: e2eConfigDir,
          OYSTERUN_PORT: String(port),
          OYSTERUN_REPO_ROOT: repoRoot,
          OYSTERUN_BOUNDARY_TEST: "1",
          OYSTERUN_TMUX_COMMAND: tmux,
          OYSTERUN_DEFAULT_BROWSE_PATH: e2eDeep,
          OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(scratch, "e2e-matrix", "homeserver.db"),
          OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(scratch, "e2e-matrix", "media"),
        };
        delete hostEnv.LC_ALL;
        for (const k of [
          "OYSTERUN_ROUTEC_STACK_NAME",
          "OYSTERUN_STACK_NAME",
          "OYSTERUN_STACK",
          "OYSTERUN_RELEASE_STACK",
          "OYSTERUN_ROUTEC_STACK_ROOT",
          "OYSTERUN_HOST_ORIGIN",
          "OYSTERUN_SESSION_ID",
          "OYSTERUN_AGENT_ID",
          "OYSTERUN_CAPABILITY_TOKEN",
          "OYSTERUN_MAIL_WRITE_TOKEN",
          "OYSTERUN_CLI_BIN",
        ]) {
          delete hostEnv[k];
        }

        const logHandle = openSync(e2eLogPath, "a");
        const child = spawn(process.execPath, ["server.mjs"], {
          cwd: hostServiceDir,
          env: hostEnv,
          stdio: ["ignore", logHandle, logHandle],
        });
        closeSync(logHandle);

        let browser = null;
        try {
          await waitFor("e2e host health", async () => {
            try {
              const r = await fetch(`${baseUrl}/health`);
              return r.ok;
            } catch {
              return false;
            }
          }, 15_000);

          const loginRes = await fetch(`${baseUrl}/auth/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: "admin", password }),
          });
          assert.equal(loginRes.status, 200);
          const cookieHeader = loginRes.headers.get("set-cookie")?.split(";", 1)[0] || "";
          const [cookieName, ...cookieVal] = cookieHeader.split("=");

          browser = await chromium.launch({ headless: true });
          const context = await browser.newContext({
            viewport: { width: 402, height: 874 },
            deviceScaleFactor: 2,
            hasTouch: true,
            isMobile: true,
          });
          await context.addCookies([{ name: cookieName, value: cookieVal.join("="), url: baseUrl }]);
          const page = await context.newPage();

          // Probe viewport widths around iPhone 16 Pro (402px) until xterm fits exact 47 columns.
          await page.goto(`${baseUrl}/app/terminal`, { waitUntil: "domcontentloaded" });
          await page.waitForSelector('[data-oysterun-terminal-running="true"]', { timeout: 15_000 });

          // Inspect tmux socket created by the e2e Host to confirm exact column count and live pane state.
          const listRes = await fetch(`${baseUrl}/terminal/list`, { headers: { Cookie: cookieHeader } });
          const listed = await listRes.json();
          assert.equal(listed.terminals.length, 1);
          const termId = listed.terminals[0].terminal_id;
          const sockDir = join(e2eHome, ".otx", "hosts");
          const hostKeyDir = spawnSync("sh", ["-c", `ls -1 "${sockDir}"`], { encoding: "utf8" }).stdout.trim().split("\n")[0];
          const sockPath = join(sockDir, hostKeyDir, `${termId.slice(0, 8)}.sock`);
          const tmuxTarget = `oysterm-${termId.slice(0, 8)}:0.0`;

          // Calibrate width to exact 47 columns if Chromium's default monospace font metrics differ slightly from iOS.
          let curState = capturePaneState(tmux, sockPath, tmuxTarget);
          for (let tries = 0; tries < 8 && curState.width !== 47; tries += 1) {
            const vp = page.viewportSize();
            const delta = Math.round((47 - curState.width) * 7.5);
            await page.setViewportSize({ width: Math.max(300, vp.width + delta), height: vp.height });
            await sleep(250);
            curState = capturePaneState(tmux, sockPath, tmuxTarget);
          }
          assert.equal(curState.width, 47, `expected exact 47-column terminal, got ${curState.width}`);

          // Focus xterm textarea and type "echo hello" one key at a time like a user.
          await page.locator(".xterm-helper-textarea").focus();
          await sleep(150);
          for (const ch of "echo hello") {
            await page.keyboard.type(ch);
            await sleep(40);
          }
          await waitFor("browser typed echo hello", async () => {
            if (capturePaneState(tmux, sockPath, tmuxTarget).row.trimEnd() !== "$ echo hello") return false;
            const domText = await page.locator(".xterm-rows").innerText();
            return domText.includes("$ echo hello");
          });
          const browserTyped = capturePaneState(tmux, sockPath, tmuxTarget);
          const renderedBeforeEnter = await page.locator(".xterm-rows").innerText();
          assert.equal(browserTyped.cursorX, 12);
          assert.ok(renderedBeforeEnter.includes("$ echo hello"), `expected '$ echo hello' in xterm DOM, got: ${renderedBeforeEnter}`);
          if (process.env.TEST_EVIDENCE_DIR) {
            mkdirSync(process.env.TEST_EVIDENCE_DIR, { recursive: true });
            await page.screenshot({ path: join(process.env.TEST_EVIDENCE_DIR, "after-browser-47col-typed.png") });
            writeFileSync(
              join(process.env.TEST_EVIDENCE_DIR, "after-browser-47col-typed.json"),
              `${JSON.stringify({ viewport: page.viewportSize(), pane: browserTyped, renderedRows: renderedBeforeEnter.split("\n").filter((l) => l.trim()) }, null, 2)}\n`
            );
          }

          await page.keyboard.press("Enter");
          await waitFor("browser executed echo hello", async () => {
            const st = capturePaneState(tmux, sockPath, tmuxTarget);
            if (!st.lines.some((l) => l.trim() === "hello") || st.row.trimEnd() !== "$" || st.cursorX !== 2) return false;
            const domText = await page.locator(".xterm-rows").innerText();
            return domText.split("\n").some((l) => l.trim() === "hello");
          });
          const browserExec = capturePaneState(tmux, sockPath, tmuxTarget);
          const renderedAfterEnter = await page.locator(".xterm-rows").innerText();
          assert.ok(renderedAfterEnter.includes("\nhello\n") || renderedAfterEnter.split("\n").some((l) => l.trim() === "hello"));
          if (process.env.TEST_EVIDENCE_DIR) {
            await page.screenshot({ path: join(process.env.TEST_EVIDENCE_DIR, "after-browser-47col-exec.png") });
            writeFileSync(
              join(process.env.TEST_EVIDENCE_DIR, "after-browser-47col-exec.json"),
              `${JSON.stringify({ viewport: page.viewportSize(), pane: browserExec, renderedRows: renderedAfterEnter.split("\n").filter((l) => l.trim()) }, null, 2)}\n`
            );
          }
        } finally {
          await browser?.close().catch(() => {});
          child.kill("SIGTERM");
          await new Promise((r) => child.once("exit", r));
          const socks = spawnSync("sh", ["-c", `find "${join(e2eHome, ".otx")}" -name '*.sock' 2>/dev/null`], { encoding: "utf8" }).stdout.trim().split("\n").filter(Boolean);
          for (const s of socks) spawnSync(tmux, ["-f", "/dev/null", "-S", s, "kill-server"]);
          rmSync(e2eHome, { recursive: true, force: true });
        }
      });
    }
  } else {
    console.log(`info - system bash is ${ver ? `${ver.major}.${ver.minor}` : "unknown"} (< 4.4); set OYSTERUN_TEST_BASH_BIN to run Bash 5.2 wrap cases`);
  }
} finally {
  for (const manager of managersToClean) {
    for (const session of manager.sessions.values()) {
      spawnSync(tmux, ["-f", "/dev/null", "-S", session.socketPath, "kill-server"]);
    }
  }
  rmSync(scratch, { recursive: true, force: true });
  rmSync(socketRoot, { recursive: true, force: true });
}

console.log(`Terminal Bash wrapped prompt: ${checks} checks pass`);
