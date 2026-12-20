// P758 (Owner Q2 = A, 2026-12-05): Sessions and provider child processes use the
// user's terminal PATH (read from the account's interactive login shell), then the
// resolved provider folders, then Oysterun's own Node folder, then system folders.
// Oysterun's own programs (Claude bridge, $OYSTERUN_CLI_BIN) run on Oysterun's Node.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

const tempRoot = mkdtempSync(join(tmpdir(), "oysterun-p758-"));
const configDir = join(tempRoot, "config");
mkdirSync(configDir, { recursive: true });
writeFileSync(join(configDir, "config.debug.json"), "{}\n", "utf8");
process.env.OYSTERUN_CONFIG_DIR = configDir;
process.env.OYSTERUN_ROUTEC_ARTIFACT_ROOT = join(tempRoot, "artifacts");
process.on("exit", () => rmSync(tempRoot, { recursive: true, force: true }));

const {
  createUserLoginShellPathSource,
  readUserLoginShellPath,
  resolveUserLoginShellIdentity,
} = await import("./user-login-shell-path.mjs");
const { buildSessionCommandPath, buildProviderLaunchPath, isPrivateBundledRuntime } = await import("./provider-command-detection.mjs");
const { SessionManager, prepareProviderRuntimeWorkspace } = await import("./session-manager.mjs");
const { ClaudeCodeSession } = await import("./adapters/claude-code-adapter.mjs");
const { ensureOysterunCliLauncher, renderOysterunCliLauncher } = await import("./oysterun-cli-launcher.mjs");

let counter = 0;
function scratch(label) {
  counter += 1;
  const dir = join(tempRoot, `${label}-${counter}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function executable(path, body) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body, "utf8");
  chmodSync(path, 0o755);
  return path;
}

// A stand-in login shell: records its arguments and environment, sets PATH like
// startup files would, then runs the Host's command.
function fakeShell(dir, { path, before = "", after = "" }) {
  return executable(join(dir, "fake-shell"), [
    "#!/bin/sh",
    `printf '%s\\n' "$@" > '${dir}/args.txt'`,
    `/usr/bin/env > '${dir}/env.txt'`,
    before,
    `PATH='${path}'`,
    'eval "$4"',
    after,
    "",
  ].join("\n"));
}

function whichFirst(name, path) {
  for (const directory of path.split(delimiter)) {
    const candidate = join(directory, name);
    try {
      if (statSync(candidate).isFile() && (statSync(candidate).mode & 0o111)) return candidate;
    } catch {
      // not in this folder
    }
  }
  return null;
}

test("the login shell runs -i -l -c with only HOME, USER, SHELL and TERM", async () => {
  const dir = scratch("shell");
  const shell = fakeShell(dir, { path: "/u/nvm/bin:relative/bin:/u/nvm/bin:/usr/bin" });
  process.env.OYSTERUN_P758_SHOULD_NOT_LEAK = "leak";
  const result = await readUserLoginShellPath({ identity: { shell, homeDir: dir, userName: "u" } });
  delete process.env.OYSTERUN_P758_SHOULD_NOT_LEAK;
  assert.equal(result.path, "/u/nvm/bin:/usr/bin", "only absolute folders, once each, in the shell's order");
  assert.equal(result.shell, shell);
  assert.ok(Number.isFinite(result.duration_ms));
  const args = readFileSync(join(dir, "args.txt"), "utf8").trim().split("\n");
  assert.deepEqual(args.slice(0, 3), ["-i", "-l", "-c"]);
  const env = readFileSync(join(dir, "env.txt"), "utf8");
  assert.match(env, new RegExp(`^HOME=${dir}$`, "m"));
  assert.match(env, /^USER=u$/m);
  assert.match(env, new RegExp(`^SHELL=${shell}$`, "m"));
  assert.match(env, /^TERM=dumb$/m);
  assert.doesNotMatch(env, /OYSTERUN_|^PATH=.*node-v/m, "nothing from the Host service environment");
});

test("startup-file noise around the PATH is ignored", async () => {
  const dir = scratch("noise");
  const shell = fakeShell(dir, { path: "/a/bin", before: "echo 'Welcome back'", after: "echo bye" });
  const result = await readUserLoginShellPath({ identity: { shell, homeDir: dir, userName: "u" } });
  assert.equal(result.path, "/a/bin");
});

test("a shell that hangs fails visibly after the limit and its process group is stopped", async () => {
  const dir = scratch("hang");
  const marker = join(dir, "still-running");
  const shell = executable(join(dir, "hang-shell"), `#!/bin/sh\n(sleep 2; touch '${marker}') &\nsleep 30\n`);
  const startedAt = Date.now();
  await assert.rejects(
    readUserLoginShellPath({ identity: { shell, homeDir: dir, userName: "u" }, timeoutMs: 300 }),
    (error) =>
      error.code === "user_login_shell_path_unavailable" &&
      error.message === `Could not read your terminal PATH from ${shell}: timed out after 300 ms`
  );
  assert.ok(Date.now() - startedAt < 2000, "the read gives up at the limit");
  await new Promise((resolve) => setTimeout(resolve, 2500));
  assert.equal(existsSync(marker), false, "the shell's background child was stopped with it");
});

test("a process left holding stdout does not delay the result", async () => {
  const dir = scratch("holder");
  const shell = fakeShell(dir, { path: "/b/bin", after: "sleep 5 &" });
  const startedAt = Date.now();
  const result = await readUserLoginShellPath({ identity: { shell, homeDir: dir, userName: "u" } });
  assert.equal(result.path, "/b/bin");
  assert.ok(Date.now() - startedAt < 3000);
});

test("a shell that prints no PATH fails with its exit status", async () => {
  const dir = scratch("broken");
  const shell = executable(join(dir, "broken-shell"), "#!/bin/sh\necho oops\nexit 3\n");
  await assert.rejects(
    readUserLoginShellPath({ identity: { shell, homeDir: dir, userName: "u" } }),
    (error) => error.message === `Could not read your terminal PATH from ${shell}: the shell printed no PATH (exit 3)`
  );
  await assert.rejects(
    readUserLoginShellPath({ identity: { shell: join(dir, "missing-shell"), homeDir: dir, userName: "u" } }),
    /ENOENT/
  );
});

test("the login shell comes from the account and HOME from the Host", () => {
  const identity = resolveUserLoginShellIdentity({
    env: { HOME: "/home/u" },
    accountInfo: () => ({ shell: "/bin/zsh", username: "u", homedir: "/elsewhere" }),
  });
  assert.deepEqual(identity, { shell: "/bin/zsh", homeDir: "/home/u", userName: "u" });
  assert.throws(
    () => resolveUserLoginShellIdentity({ env: { HOME: "/home/u" }, accountInfo: () => ({ shell: null, username: "u" }) }),
    /the account has no login shell/
  );
  assert.throws(
    () => resolveUserLoginShellIdentity({ env: {}, accountInfo: () => ({ shell: "/bin/zsh", username: "u" }) }),
    /HOME is not set/
  );
});

test("a real interactive login shell reads both the login and the interactive startup files", async (t) => {
  const shells = ["/bin/zsh", "/bin/bash"].filter((shell) => existsSync(shell));
  if (!shells.length) return t.skip("no zsh or bash");
  for (const shell of shells) {
    const home = scratch("home");
    // nvm's installer writes ~/.zshrc / ~/.bashrc; Ubuntu's ~/.profile sources ~/.bashrc.
    writeFileSync(join(home, ".zprofile"), 'export PATH="/login/bin:$PATH"\n');
    writeFileSync(join(home, ".zshrc"), 'export PATH="/nvm/bin:$PATH"\n');
    writeFileSync(join(home, ".bash_profile"), 'export PATH="/login/bin:$PATH"\n. "$HOME/.bashrc"\n');
    writeFileSync(join(home, ".bashrc"), 'export PATH="/nvm/bin:$PATH"\n');
    const result = await readUserLoginShellPath({ identity: { shell, homeDir: home, userName: "u" } });
    const entries = result.path.split(":");
    assert.ok(entries.indexOf("/nvm/bin") >= 0, `${shell} read the interactive startup file`);
    assert.ok(entries.indexOf("/login/bin") >= 0, `${shell} read the login startup file`);
  }
});

test("the source reads again on refresh, shares a running read and reports a failure", async () => {
  let reads = 0;
  let fail = false;
  const source = createUserLoginShellPathSource({
    readFn: async () => {
      reads += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (fail) throw new Error("Could not read your terminal PATH from /bin/zsh: timed out after 10000 ms");
      return { path: `/read-${reads}/bin`, shell: "/bin/zsh", duration_ms: 1 };
    },
  });
  await Promise.all([source.refresh(), source.refresh()]);
  assert.equal(reads, 1, "concurrent starts share one read");
  assert.equal(source.current().path, "/read-1/bin");
  await source.refresh();
  assert.equal(source.current().path, "/read-2/bin", "each start reads again (nvm switch is followed)");
  fail = true;
  await source.refresh();
  assert.throws(() => source.current(), /timed out after 10000 ms/, "never the previous PATH or Oysterun's Node");

  let coldReads = 0;
  const cold = createUserLoginShellPathSource({ readFn: async () => ({ path: `/cold-${++coldReads}/bin` }) });
  assert.throws(
    () => cold.current(),
    (error) => error.code === "user_login_shell_path_not_read" && /await refresh\(\) first/.test(error.message),
    "a caller that skipped the refresh fails loudly; there is no blocking read"
  );
  assert.equal(coldReads, 0);
});

test("the shell read never blocks the Host's main thread", async () => {
  const source = readFileSync(new URL("./user-login-shell-path.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /spawnSync|execSync|execFileSync/, "no synchronous child process in the module");
  const dir = scratch("slow");
  // A slow .zshrc: the PATH arrives after one second.
  const shell = fakeShell(dir, { path: "/slow/bin", before: "sleep 1" });
  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, 50);
  const result = await readUserLoginShellPath({ identity: { shell, homeDir: dir, userName: "u" } });
  clearInterval(timer);
  assert.equal(result.path, "/slow/bin");
  assert.ok(ticks >= 10, `the event loop kept running during the read (${ticks} ticks)`);
});

// Folders shaped like the Owner's Mac: Oysterun's Node folder with its own node,
// npm and an old codex copy; the user's folder with node, npm and codex.
function machine() {
  const root = scratch("machine");
  const oysterunBin = join(root, "oysterun-node", "bin");
  const oysterunNode = executable(join(oysterunBin, "node"), "#!/bin/sh\n");
  executable(join(oysterunBin, "npm"), "#!/bin/sh\n");
  executable(join(oysterunBin, "codex"), "#!/bin/sh\n");
  const userBin = join(root, "user", "bin");
  for (const name of ["node", "npm", "codex", "claude"]) executable(join(userBin, name), "#!/bin/sh\n");
  const nodelessBin = join(root, "nodeless", "bin");
  executable(join(nodelessBin, "codex"), "#!/bin/sh\n");
  const providerBin = join(root, "provider-only", "bin");
  const grok = executable(join(providerBin, "grok"), "#!/bin/sh\n");
  return { root, oysterunBin, oysterunNode, userBin, nodelessBin, providerBin, grok };
}

test("Session PATH: the user's terminal first, provider folders, Oysterun's Node, system folders", () => {
  const m = machine();
  const config = {
    grok_command: m.grok,
    provider_command_intent: { claude: "disabled", codex: "disabled", xai: "manual", agy: "disabled", opencode: "disabled" },
  };
  const hostEnv = { PATH: `${m.oysterunBin}:/usr/bin:/bin`, HOME: m.root };
  const path = buildSessionCommandPath({ userPath: `${m.userBin}:/usr/bin`, config, env: hostEnv, homeDir: m.root, nodeBin: m.oysterunNode });
  assert.deepEqual(path.split(":").slice(0, 4), [m.userBin, "/usr/bin", m.providerBin, m.oysterunBin]);
  for (const name of ["node", "npm", "codex"]) {
    assert.equal(whichFirst(name, path), join(m.userBin, name), `${name} is the user's own copy`);
  }
  assert.equal(whichFirst("grok", path), m.grok, "a provider the terminal PATH lacks is still reachable");

  const before = buildProviderLaunchPath({ config, env: hostEnv, homeDir: m.root, nodeBin: m.oysterunNode });
  assert.equal(whichFirst("node", before), join(m.oysterunBin, "node"), "baseline: the Host PATH puts Oysterun's node first");
  assert.equal(whichFirst("codex", before), join(m.oysterunBin, "codex"));
});

test("Session PATH: a user without node of their own gets Oysterun's Node", () => {
  const m = machine();
  const config = { provider_command_intent: { claude: "disabled", codex: "disabled", xai: "disabled", agy: "disabled", opencode: "disabled" } };
  const path = buildSessionCommandPath({ userPath: `${m.nodelessBin}:/usr/bin:/bin`, config, env: { PATH: "" }, homeDir: m.root, nodeBin: m.oysterunNode });
  assert.equal(whichFirst("codex", path), join(m.nodelessBin, "codex"));
  const node = whichFirst("node", path);
  assert.ok(
    node === m.oysterunNode || (node && !node.startsWith(m.root)),
    "node is Oysterun's (or a system node the user's terminal also sees)"
  );
  assert.ok(path.split(":").indexOf(m.oysterunBin) > path.split(":").indexOf(m.nodelessBin));
  assert.throws(() => buildSessionCommandPath({ userPath: "", config, nodeBin: m.oysterunNode }), /terminal PATH is required/);
});

test("the runtime workspace sets the Session PATH over any inherited PATH", () => {
  const cwd = scratch("agent");
  const prepared = prepareProviderRuntimeWorkspace({
    cwd,
    provider: "debug_fixture",
    runtimeCapabilityEnv: { OYSTERUN_SESSION_ID: "s1", PATH: "/host/bin" },
    sessionPath: "/user/bin:/usr/bin",
    ensureTrustedAgentRoot: () => null,
  });
  assert.equal(prepared.normalizedRuntimeEnv.PATH, "/user/bin:/usr/bin");
  assert.equal(prepared.normalizedRuntimeEnv.OYSTERUN_SESSION_ID, "s1");
  assert.throws(
    () => prepareProviderRuntimeWorkspace({ cwd, provider: "debug_fixture", runtimeCapabilityEnv: {}, ensureTrustedAgentRoot: () => null }),
    /A Session PATH is required/
  );
});

class FakeSession extends EventEmitter {
  constructor(options, provider) {
    super();
    Object.assign(this, {
      id: options.sessionId, provider, cwd: options.cwd, agentId: options.agentId, alive: true, _ready: false,
      capabilities: { interactiveSession: true, resume: true }, resumeSessionId: null, providerResumeId: null,
    });
  }
}

class RecordingAdapter {
  constructor(providerId) {
    this.providerId = providerId;
    this.capabilities = { interactiveSession: true, resume: true };
    this.starts = [];
  }
  startSession(options) {
    this.starts.push(options);
    return new FakeSession(options, this.providerId);
  }
  sendMessage() {}
  stopSession(session) { session.alive = false; session.emit("exit", 0, null); }
  interruptSession() {}
  killSession(session) { session.alive = false; session.emit("exit", null, "SIGKILL"); }
  supportsResume() { return true; }
  getResumeIdentityKind() { return "host_session"; }
}

test("a Session start reads the terminal PATH again and hands it to the provider; a failed read stops the start", async () => {
  const m = machine();
  const claude = join(m.userBin, "claude");
  writeFileSync(join(configDir, "config.json"), JSON.stringify({
    port: 19758,
    claude_command: claude,
    provider_command_intent: { claude: "manual", codex: "disabled", xai: "disabled", agy: "disabled", opencode: "disabled" },
  }) + "\n");
  let terminalPath = `${m.userBin}:/usr/bin:/bin`;
  let failure = null;
  const adapter = new RecordingAdapter("claude");
  const manager = new SessionManager({
    adapter,
    userLoginShellPath: createUserLoginShellPathSource({
      readFn: async () => {
        if (failure) throw failure;
        return { path: terminalPath, shell: "/bin/zsh", duration_ms: 1 };
      },
    }),
  });
  const cwd = scratch("cwd");
  await manager.prepareProviderStart();
  manager.start({ agentId: "p758", cwd, provider: "claude", sessionId: "p758-a", permissionMode: "plan" });
  const firstPath = adapter.starts[0].runtimeEnv.PATH;
  assert.ok(firstPath.startsWith(`${m.userBin}:/usr/bin:/bin`));
  assert.equal(whichFirst("node", firstPath), join(m.userBin, "node"));
  assert.ok(firstPath.split(":").includes(dirname(process.execPath)), "Oysterun's Node folder stays reachable");

  terminalPath = `${m.nodelessBin}:${m.userBin}:/usr/bin:/bin`;
  await manager.prepareProviderStart();
  manager.start({ agentId: "p758", cwd, provider: "claude", sessionId: "p758-b", permissionMode: "plan" });
  assert.ok(adapter.starts[1].runtimeEnv.PATH.startsWith(`${m.nodelessBin}:`), "the next Session follows the terminal");

  failure = new Error("Could not read your terminal PATH from /bin/zsh: timed out after 10000 ms");
  await manager.prepareProviderStart();
  assert.throws(
    () => manager.start({ agentId: "p758", cwd, provider: "claude", sessionId: "p758-c", permissionMode: "plan" }),
    /Could not read your terminal PATH from \/bin\/zsh: timed out/
  );
  assert.equal(adapter.starts.length, 2, "no provider starts without the user's PATH");
});

test("a start that skipped the refresh fails loudly; a Session restart reads again", async () => {
  const m = machine();
  writeFileSync(join(configDir, "config.json"), JSON.stringify({
    port: 19758,
    claude_command: join(m.userBin, "claude"),
    provider_command_intent: { claude: "manual", codex: "disabled", xai: "disabled", agy: "disabled", opencode: "disabled" },
  }) + "\n");
  let reads = 0;
  const adapter = new RecordingAdapter("claude");
  const manager = new SessionManager({
    adapter,
    userLoginShellPath: createUserLoginShellPathSource({
      readFn: async () => ({ path: `/read-${++reads}/bin:${m.userBin}:/usr/bin:/bin`, shell: "/bin/zsh", duration_ms: 1 }),
    }),
  });
  const cwd = scratch("cwd-restart");
  assert.throws(
    () => manager.start({ agentId: "p758", cwd, provider: "claude", sessionId: "p758-r0", permissionMode: "plan" }),
    (error) => error.code === "user_login_shell_path_not_read"
  );
  assert.equal(adapter.starts.length, 0);
  assert.equal(reads, 0, "no read happens inside the synchronous start");
  await manager.prepareProviderStart();
  manager.start({ agentId: "p758", cwd, provider: "claude", sessionId: "p758-r1", permissionMode: "plan" });
  assert.ok(adapter.starts[0].runtimeEnv.PATH.startsWith("/read-1/bin:"));
  await manager.restartSession("p758-r1");
  assert.equal(reads, 2, "the restart awaited a new read before starting the provider");
  assert.ok(adapter.starts[1].runtimeEnv.PATH.startsWith("/read-2/bin:"));
});

// Every Host path that starts a provider awaits the refresh in the same function,
// before the synchronous start (server.mjs and session-manager.mjs call sites).
test("every Host start path awaits the terminal PATH refresh before the provider start", () => {
  const sites = [
    ["server.mjs", /sessionManager\.start\(|sessionManager\.restoreHostRestartState\(|sessionManager\.restoreDesiredOpenSessions\(|activeSessionManager\.prepareProviderRuntimeWorkspace\(|runSchedulerDirectProviderCommand\(\{/g],
    ["session-manager.mjs", /this\.start\(\{/g],
  ];
  const awaited = /await (?:this|sessionManager|activeSessionManager)\.(?:prepareProviderStart|refreshUserLoginShellPath)\(\)/g;
  let checked = 0;
  for (const [file, callPattern] of sites) {
    const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    const awaits = [...source.matchAll(awaited)].map((match) => match.index);
    for (const call of source.matchAll(callPattern)) {
      const line = source.slice(0, call.index).split("\n").length;
      const method = [...source.slice(0, call.index).matchAll(/\n  (?:async )?([A-Za-z_]+)\(/g)].pop()?.[1];
      if (file === "session-manager.mjs" && method === "restoreHostRestartState") {
        // Synchronous restore batch: its server callers (boot restore, P450 reattach and the
        // desired-open worker via restoreDesiredOpenSessions) are checked in server.mjs above.
        assert.doesNotMatch(
          source.replace(/\n  restoreHostRestartState\(|\n  restoreDesiredOpenSessions\(/g, ""),
          /[^.]\b(?:restoreHostRestartState|restoreDesiredOpenSessions)\(/,
          "restore batches are only entered from session-manager itself"
        );
        checked += 1;
        continue;
      }
      const before = awaits.filter((index) => index < call.index).pop();
      assert.ok(before !== undefined, `${file}:${line} has no awaited refresh before it`);
      const between = source.slice(before, call.index);
      assert.doesNotMatch(between, /\n(?:async )?function |\n  (?:async )?[A-Za-z_]+\([^)]*\) \{\n/, `${file}:${line}: the awaited refresh is in another function`);
      checked += 1;
    }
  }
  // P748 runs boot restore and the P450 reattach through one paced worker
  // (restorePacedRestartSessions), so the server has 8 provider start sites.
  assert.ok(checked >= 8, `checked ${checked} start sites`);
});

test("the Claude bridge runs on Oysterun's Node, not the node first on the Session PATH", () => {
  const spawns = [];
  const session = new ClaudeCodeSession({
    sessionId: "p758-claude",
    cwd: scratch("claude-cwd"),
    runtimeEnv: { PATH: "/user/node20/bin:/usr/bin" },
    runnerResolution: { runner_path: "/pkg/node_modules/.bin/claude-agent-acp", runner_source: "managed_host_dependency" },
    claudeCliResolution: { resolved_command: "/user/bin/claude" },
    spawnFn: (command, args, options) => {
      spawns.push({ command, args, env: options.env });
      throw new Error("stop after spawn");
    },
  });
  assert.equal(session.alive, false);
  assert.equal(spawns.length, 1);
  assert.equal(spawns[0].command, process.execPath);
  assert.deepEqual(spawns[0].args, ["/pkg/node_modules/.bin/claude-agent-acp"]);
  assert.equal(spawns[0].env.PATH, "/user/node20/bin:/usr/bin", "the bridge's children still see the user's PATH");
  assert.equal(spawns[0].env.CLAUDE_CODE_EXECUTABLE, "/user/bin/claude");
});

test("$OYSTERUN_CLI_BIN runs the Oysterun CLI on Oysterun's Node whatever node the PATH has", () => {
  const dir = scratch("launcher");
  const cliModule = join(dir, "pkg's", "bin", "oysterun.mjs");
  mkdirSync(dirname(cliModule), { recursive: true });
  writeFileSync(cliModule, "console.log(JSON.stringify({ node: process.execPath, args: process.argv.slice(2) }));\n");
  const wrongNode = executable(join(dir, "user-node20", "bin", "node"), "#!/bin/sh\necho WRONG-NODE\n");
  const runtimeDir = join(dir, "runtime");
  const launcher = ensureOysterunCliLauncher({ runtimeDir, cliModule, nodeBin: process.execPath });
  assert.equal(launcher, join(runtimeDir, "oysterun-cli"));
  assert.equal(statSync(launcher).mode & 0o777, 0o755);
  const output = execFileSync(launcher, ["chat", "send", "it's \"quoted\""], {
    env: { PATH: `${dirname(wrongNode)}:/usr/bin:/bin` },
    encoding: "utf8",
  });
  assert.deepEqual(JSON.parse(output), { node: process.execPath, args: ["chat", "send", "it's \"quoted\""] });
  // Skill helpers run a non-.mjs CLI path directly.
  const viaSpawn = spawnSync(launcher, ["usage"], { env: { PATH: dirname(wrongNode) }, encoding: "utf8" });
  assert.equal(JSON.parse(viaSpawn.stdout).node, process.execPath);
  const firstWrite = statSync(launcher).mtimeMs;
  ensureOysterunCliLauncher({ runtimeDir, cliModule, nodeBin: process.execPath });
  assert.equal(statSync(launcher).mtimeMs, firstWrite, "an unchanged launcher is not rewritten");
  assert.throws(() => renderOysterunCliLauncher({ nodeBin: "node", cliModule }), /absolute path/);
});

test("Session PATH: private .app bundled runtime is NEVER exposed on Session PATH (3-question gate NO/NO/YES)", () => {
  const m = machine();
  const bundledBin = join(m.root, "Oysterun Host.app", "Contents", "Resources", "runtime", "bin");
  const bundledNode = executable(join(bundledBin, "node"), "#!/bin/sh\n");
  const config = { provider_command_intent: { claude: "disabled", codex: "disabled", xai: "disabled", agy: "disabled", opencode: "disabled" } };

  assert.equal(isPrivateBundledRuntime({ nodeBin: bundledNode, env: {} }), true);
  assert.equal(isPrivateBundledRuntime({ nodeBin: m.oysterunNode, env: { OYSTERUN_PRIVATE_BUNDLED_RUNTIME: "1" } }), true);
  assert.equal(isPrivateBundledRuntime({ nodeBin: m.oysterunNode, env: {} }), false);

  // Blank Mac (user terminal has no node/npm): private bundled runtime directory MUST be omitted from Session PATH.
  const blankPathByPath = buildSessionCommandPath({
    userPath: `${m.nodelessBin}:/usr/bin:/bin`,
    config,
    env: { PATH: "" },
    homeDir: m.root,
    nodeBin: bundledNode,
  });
  assert.equal(blankPathByPath.split(":").includes(bundledBin), false, "bundled .app runtime/bin must never enter Session PATH");

  const blankPathByEnv = buildSessionCommandPath({
    userPath: `${m.nodelessBin}:/usr/bin:/bin`,
    config,
    env: { PATH: "", OYSTERUN_PRIVATE_BUNDLED_RUNTIME: "1" },
    homeDir: m.root,
    nodeBin: m.oysterunNode,
  });
  assert.equal(blankPathByEnv.split(":").includes(m.oysterunBin), false, "OYSTERUN_PRIVATE_BUNDLED_RUNTIME=1 must omit Host Node dir from Session PATH");

  // Mac WITH user-installed node/npm: Session resolves user's exact copy and still omits private bundled runtime.
  const userInstalledPath = buildSessionCommandPath({
    userPath: `${m.userBin}:/usr/bin:/bin`,
    config,
    env: { PATH: "", OYSTERUN_PRIVATE_BUNDLED_RUNTIME: "1" },
    homeDir: m.root,
    nodeBin: bundledNode,
  });
  assert.equal(userInstalledPath.split(":").includes(bundledBin), false);
  assert.equal(whichFirst("node", userInstalledPath), join(m.userBin, "node"));
  assert.equal(whichFirst("npm", userInstalledPath), join(m.userBin, "npm"));
});
