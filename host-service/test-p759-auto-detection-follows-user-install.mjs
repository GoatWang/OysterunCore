// P759 (Owner Q2 = A, 2026-12-05): automatic provider detection follows the copy the user's
// own terminal runs. In automatic mode the stored path is only the previous result: the
// user's terminal PATH (P758 read) is searched first, then the Host PATH and the fallback
// list, then the stored path. A changed result is stored with previous -> current for Host
// Preferences. Typed (manual) paths are never changed.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const tempRoot = mkdtempSync(join(tmpdir(), "oysterun-p759-"));
const configDir = join(tempRoot, "config");
mkdirSync(configDir, { recursive: true });
writeFileSync(join(configDir, "config.debug.json"), "{}\n", "utf8");
process.env.OYSTERUN_CONFIG_DIR = configDir;
process.env.OYSTERUN_ROUTEC_ARTIFACT_ROOT = join(tempRoot, "artifacts");
process.on("exit", () => rmSync(tempRoot, { recursive: true, force: true }));

const {
  buildAutoProviderCommandChanges,
  buildSessionCommandPath,
  resolveProviderCommand,
  resolveProviderCommands,
  setHostUserTerminalPath,
} = await import("./provider-command-detection.mjs");
const { createUserLoginShellPathSource } = await import("./user-login-shell-path.mjs");
const { SessionManager } = await import("./session-manager.mjs");
const { readConfig, writeConfig } = await import("./config.mjs");

let counter = 0;
function scratch(label) {
  counter += 1;
  const dir = join(tempRoot, `${label}-${counter}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}
function fakeBinary(path) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "#!/bin/sh\necho fake\n");
  chmodSync(path, 0o755);
  return path;
}
// A: the copy found first (Oysterun's Node folder on the Host PATH, or an older install).
// B: the copy the user's terminal runs now (earlier on the user's PATH).
function installs() {
  const root = scratch("installs");
  const hostBin = join(root, "oysterun-node", "bin");
  const userBin = join(root, "user", "bin");
  return {
    root,
    hostBin,
    userBin,
    a: fakeBinary(join(hostBin, "codex")),
    b: fakeBinary(join(userBin, "codex")),
    env: { PATH: `${hostBin}:/usr/bin:/bin`, HOME: root },
  };
}
const auto = { provider_command_intent: { claude: "disabled", codex: "auto", xai: "disabled", agy: "disabled", opencode: "disabled" } };
const resolveCodex = (m, config, userPath) =>
  resolveProviderCommand("codex", { config, env: m.env, homeDir: m.root, userPath, fallbackDirectories: [] });

test("automatic: the user's terminal copy wins over the stored path and the Host PATH", () => {
  const m = installs();
  const config = { ...auto, codex_command: m.a };
  const result = resolveCodex(m, config, `${m.userBin}:/usr/bin`);
  assert.equal(result.status, "resolved");
  assert.equal(result.command, m.b);
  assert.equal(result.source, "user_path");
});

test("automatic: without the user's PATH the stored path keeps working as before (tools, Setup)", () => {
  const m = installs();
  const config = { ...auto, codex_command: m.b };
  assert.equal(resolveCodex(m, config, null).command, m.b, "stored path first");
  assert.equal(resolveCodex(m, config, null).source, "configured");
  assert.equal(resolveCodex(m, { ...auto }, null).command, m.a, "nothing stored: Host PATH");
});

// P759 Verifier V6c/V6a (Manager ruling 2026-12-06): once the user's PATH is known, automatic mode
// searches the user's PATH, then the fixed install locations, then keeps the stored command; never the
// Host process PATH (Oysterun's Node folder first, folders of earlier stored commands baked in) and never
// anything inside Oysterun's own Node folder.
function hostShapes() {
  const m = installs();
  const oysterunNode = join(m.root, "runtime", "node-v22");
  const bundled = fakeBinary(join(oysterunNode, "bin", "codex"));
  const baked = fakeBinary(join(m.root, "v2b", "bin", "codex"));
  const env = { PATH: `${join(oysterunNode, "bin")}:${join(m.root, "v2b", "bin")}:/usr/bin:/bin`, HOME: m.root };
  return { ...m, oysterunNode, bundled, baked, env };
}
const resolveAuto = (h, config, userPath, fallbackDirectories = []) =>
  resolveProviderCommand("codex", { config: { ...auto, ...config }, env: h.env, homeDir: h.root, userPath, fallbackDirectories, oysterunNodeFolder: h.oysterunNode });

test("V6c: no copy on the user's PATH: Oysterun's own Node copy on the Host PATH is never detected or kept", () => {
  const h = hostShapes();
  assert.equal(resolveAuto(h, {}, "/usr/bin:/bin").status, "not_found", "not the Host PATH's bundled copy");
  const stored = resolveAuto(h, { codex_command: h.bundled }, "/usr/bin:/bin");
  assert.equal(stored.status, "invalid_configured_path", "a stored copy inside Oysterun's Node folder is not kept");
  const npmInOysterun = resolveAuto(h, {}, "/usr/bin", [{ directory: join(h.oysterunNode, "bin"), source: "npm_env_prefix" }]);
  assert.equal(npmInOysterun.status, "not_found", "a fallback folder inside Oysterun's Node folder is skipped");
});

test("V6a: a folder baked into the Host PATH by an earlier stored command is not searched", () => {
  const h = hostShapes();
  const result = resolveAuto(h, { codex_command: h.b }, "/usr/bin:/bin");
  assert.equal(result.command, h.b, "the stored command is kept (still executable, not Oysterun's)");
  assert.equal(result.source, "configured");
  assert.notEqual(result.command, h.baked);
  rmSync(h.b);
  assert.equal(resolveAuto(h, { codex_command: h.b }, "/usr/bin:/bin").status, "invalid_configured_path", "unavailable, not the baked copy");
});

test("order: user PATH, then the fixed install locations, then the stored command; the change says where", () => {
  const h = hostShapes();
  const brew = fakeBinary(join(h.root, "homebrew", "bin", "codex"));
  const fallback = [{ directory: join(h.root, "homebrew", "bin"), source: "homebrew_bin" }];
  assert.equal(resolveAuto(h, { codex_command: h.a }, `${h.userBin}:/usr/bin`, fallback).source, "user_path");
  const found = resolveAuto(h, { codex_command: h.a }, "/usr/bin", fallback);
  assert.deepEqual([found.command, found.source], [brew, "homebrew_bin"], "fallback location before the stored command");
  const now = new Date("2026-12-06T09:00:00.000Z");
  const viaFallback = buildAutoProviderCommandChanges({ ...auto, codex_command: h.a }, { codex: found, claude: { provider: "claude", status: "explicitly_disabled" },
    xai: { provider: "xai", status: "explicitly_disabled" }, agy: { provider: "agy", status: "explicitly_disabled" }, opencode: { provider: "opencode", status: "explicitly_disabled" } }, now);
  assert.equal(viaFallback.provider_command_auto_change.codex.source, "fallback_location");
  const viaUser = resolveAuto(h, { codex_command: h.a }, `${h.userBin}:/usr/bin`, fallback);
  const userChange = buildAutoProviderCommandChanges({ ...auto, codex_command: h.a }, { codex: viaUser, claude: { provider: "claude", status: "explicitly_disabled" },
    xai: { provider: "xai", status: "explicitly_disabled" }, agy: { provider: "agy", status: "explicitly_disabled" }, opencode: { provider: "opencode", status: "explicitly_disabled" } }, now);
  assert.equal(userChange.provider_command_auto_change.codex.source, "user_path");
});

test("before the user's PATH is read (Setup, stack sync) the old order stays: stored command, then the process PATH", () => {
  const h = hostShapes();
  assert.equal(resolveAuto(h, { codex_command: h.b }, null).command, h.b);
  assert.equal(resolveAuto(h, {}, null).command, h.bundled, "unchanged pre-read behaviour");
});

test("manual and disabled commands are never changed by the user's PATH", () => {
  const m = installs();
  const manual = resolveCodex(m, { codex_command: m.a, provider_command_intent: { codex: "manual" } }, `${m.userBin}:/usr/bin`);
  assert.equal(manual.command, m.a);
  assert.equal(manual.source, "configured");
  const disabled = resolveCodex(m, { provider_command_intent: { codex: "disabled" } }, `${m.userBin}:/usr/bin`);
  assert.equal(disabled.status, "explicitly_disabled");
});

test("a changed automatic result is stored with previous -> current; a first fill has no change line", () => {
  const m = installs();
  const now = new Date("2026-12-06T08:00:00.000Z");
  const userPath = `${m.userBin}:/usr/bin`;
  const changedConfig = { ...auto, codex_command: m.a };
  const changed = buildAutoProviderCommandChanges(changedConfig,
    resolveProviderCommands(changedConfig, { env: m.env, homeDir: m.root, userPath, fallbackDirectories: [] }), now);
  assert.deepEqual(changed, {
    codex_command: m.b,
    provider_command_auto_change: { codex: { previous: m.a, current: m.b, changed_at: now.toISOString(), source: "user_path" } },
  });
  const firstConfig = { ...auto };
  const first = buildAutoProviderCommandChanges(firstConfig,
    resolveProviderCommands(firstConfig, { env: m.env, homeDir: m.root, userPath, fallbackDirectories: [] }), now);
  assert.deepEqual(first, { codex_command: m.b });
  const sameConfig = { ...auto, codex_command: m.b };
  assert.equal(buildAutoProviderCommandChanges(sameConfig,
    resolveProviderCommands(sameConfig, { env: m.env, homeDir: m.root, userPath, fallbackDirectories: [] }), now), null);
  const manualConfig = { codex_command: m.a, provider_command_intent: { ...auto.provider_command_intent, codex: "manual" } };
  assert.equal(buildAutoProviderCommandChanges(manualConfig,
    resolveProviderCommands(manualConfig, { env: m.env, homeDir: m.root, userPath, fallbackDirectories: [] }), now), null);
});

test("the change record survives a config round trip and rejects a malformed entry", () => {
  writeConfig({ provider_command_auto_change: { codex: { previous: "/a/codex", current: "/b/codex", changed_at: "2026-12-06T08:00:00.000Z" } } });
  assert.deepEqual(readConfig().provider_command_auto_change, {
    codex: { previous: "/a/codex", current: "/b/codex", changed_at: "2026-12-06T08:00:00.000Z" },
  });
  assert.throws(() => writeConfig({ provider_command_auto_change: { codex: { previous: "/a/codex" } } }), /requires previous, current and changed_at/);
  assert.throws(() => writeConfig({ provider_command_auto_change: { gemini: { previous: "a", current: "b", changed_at: "c" } } }), /is not a provider/);
  writeConfig({ provider_command_auto_change: {} });
});

test("the Session PATH carries the user's provider folder, not the stored one", () => {
  const m = installs();
  const path = buildSessionCommandPath({ userPath: "/usr/bin:/bin", config: { ...auto, codex_command: m.b }, env: m.env, homeDir: m.root, nodeBin: process.execPath });
  // codex is not on the user's PATH here: the stored copy B is kept (the Host PATH is not searched).
  assert.ok(path.split(":").includes(m.userBin));
  assert.ok(!path.split(":").includes(m.hostBin));
  const userFirst = buildSessionCommandPath({ userPath: `${m.userBin}:/usr/bin`, config: { ...auto, codex_command: m.a }, env: m.env, homeDir: m.root, nodeBin: process.execPath });
  assert.ok(!userFirst.split(":").includes(m.hostBin), "the stored copy's folder is not added when the user's copy wins");
});

class FakeSession extends EventEmitter {
  constructor(options, provider) {
    super();
    Object.assign(this, { id: options.sessionId, provider, cwd: options.cwd, agentId: options.agentId, alive: true, _ready: false,
      capabilities: { interactiveSession: true, resume: true }, resumeSessionId: null, providerResumeId: null });
  }
}

test("each read before a start is followed; a failed read is not; the next Session uses the new copy", async () => {
  const m = installs();
  const followed = [];
  let fail = null;
  let userPath = "/usr/bin:/bin";
  const starts = [];
  const manager = new SessionManager({
    getCurrentConfig: () => ({ ...auto, codex_command: m.a }),
    userLoginShellPath: createUserLoginShellPathSource({
      readFn: async () => { if (fail) throw fail; return { path: userPath, shell: "/bin/zsh", duration_ms: 1 }; },
    }),
    onUserTerminalPathRead: (path) => followed.push(path),
    codexAdapter: {
      providerId: "codex",
      capabilities: { interactiveSession: true, resume: true },
      supportsResume: () => true,
      getResumeIdentityKind: () => "provider_metadata",
      startSession(options) {
        starts.push(resolveProviderCommand("codex", { config: { ...auto, codex_command: m.a }, env: m.env, homeDir: m.root, fallbackDirectories: [] }).command);
        return new FakeSession(options, "codex");
      },
      sendMessage() {}, stopSession(session) { session.alive = false; }, interruptSession() {}, killSession(session) { session.alive = false; },
    },
  });
  await manager.prepareProviderStart();
  assert.deepEqual(followed, ["/usr/bin:/bin"]);
  userPath = `${m.userBin}:/usr/bin:/bin`;
  await manager.prepareProviderStart();
  assert.deepEqual(followed, ["/usr/bin:/bin", userPath]);
  fail = new Error("Could not read your terminal PATH from /bin/zsh: timed out after 10000 ms");
  await manager.prepareProviderStart();
  assert.equal(followed.length, 2, "a failed read publishes nothing");

  // The Host follows each read by publishing it to automatic detection.
  setHostUserTerminalPath(`${m.userBin}:/usr/bin:/bin`);
  fail = null;
  await manager.prepareProviderStart();
  manager.start({ agentId: "p759", cwd: scratch("cwd"), provider: "codex", sessionId: "p759-a", approvalPolicy: "never", sandboxMode: "danger-full-access" });
  assert.deepEqual(starts, [m.b], "the new Session resolves the user's copy without a restart");
  assert.throws(() => setHostUserTerminalPath(""), /terminal PATH is required/);
});

test("the Host wires the follower, reads at start, exposes the change and clears it on an intent switch", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(server, /onUserTerminalPathRead: followUserTerminalPath/);
  assert.match(server, /function followUserTerminalPath\(userPath\) \{\n  setHostUserTerminalPath\(userPath\);/);
  assert.match(server, /buildAutoProviderCommandChanges\(config, resolveProviderCommands\(config, \{ userPath \}\)\)/);
  assert.match(server, /sessionManager\.refreshUserLoginShellPath\(\)\.catch\(/, "read once at Host start");
  assert.match(server, /command_auto_change:\n      PROVIDER_COMMAND_IDS\.includes\(provider\.id\) &&\n      getProviderCommandIntent\(config, provider\.id\) === "auto"/);
  assert.match(server, /updates\.provider_command_auto_change = autoChange;/);
  const detection = readFileSync(new URL("./provider-command-detection.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(detection, /oysterun_npm_prefix|"\.local", "npm", "bin"/, "no hard-coded ~/.local/npm/bin");
});
