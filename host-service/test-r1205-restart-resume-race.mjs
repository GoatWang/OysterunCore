// PRECHECK2-A (ROUND_20261205, team-verifier2 finding b): SessionManager.restartSession removes the old runtime, then
// awaits prepareProviderStart (P758) before starting the same Session id. A Resume of that Session landing in the
// await starts it first. The restart must then answer a clean live-Session conflict (409) and leave the resumed
// Session live and untouched, not throw "Session ... already exists" from start().
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = realpathSync(mkdtempSync(join(tmpdir(), "oysterun-r1205-race-")));
const configDir = join(root, "config");
mkdirSync(configDir, { recursive: true });
writeFileSync(join(configDir, "config.debug.json"), "{}\n");
process.env.OYSTERUN_CONFIG_DIR = configDir;
process.env.OYSTERUN_ROUTEC_ARTIFACT_ROOT = join(root, "artifacts");
process.on("exit", () => rmSync(root, { recursive: true, force: true }));

const { SessionManager, SESSION_RESTART_LIVE_SESSION_CONFLICT } = await import("./session-manager.mjs");
const { readyUserLoginShellPath } = await import("./user-login-shell-path-test-support.mjs");

class FakeSession extends EventEmitter {
  constructor(options) {
    super();
    Object.assign(this, { id: options.sessionId, provider: "claude", cwd: options.cwd, agentId: options.agentId,
      alive: true, _ready: false, capabilities: { interactiveSession: true, resume: true }, resumeSessionId: null,
      providerResumeId: null, generation: options.resume ? "resumed" : "first" });
  }
}

test("a Resume that lands in restart's provider-start await keeps its Session; the restart answers 409", async () => {
  const cwd = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  const runtimes = [];
  const adapter = {
    providerId: "claude", capabilities: { interactiveSession: true, resume: true }, supportsResume: () => true,
    getResumeIdentityKind: () => "provider_metadata",
    startSession(options) { const s = new FakeSession(options); runtimes.push(s); return s; },
    sendMessage() {}, interruptSession() {},
    stopSession(s) { s.alive = false; s.emit("exit", 0, null); },
    killSession(s) { s.alive = false; s.emit("exit", 0, null); },
  };
  writeFileSync(join(configDir, "config.json"), JSON.stringify({ port: 19771, claude_command: process.execPath, provider_command_intent: { claude: "manual" } }));
  const manager = new SessionManager({ adapter, userLoginShellPath: readyUserLoginShellPath() });
  const start = (extra = {}) => manager.start({ agentId: "race", cwd, provider: "claude", sessionId: "race-session",
    sessionName: "race", permissionMode: "plan", ...extra });
  start();
  assert.equal(runtimes.length, 1);

  let release;
  let prepared = false;
  manager.prepareProviderStart = () => { prepared = true; return new Promise((resolve) => { release = resolve; }); };
  const restart = manager.restartSession("race-session");
  restart.catch(() => {});
  while (!prepared) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(manager.getSession("race-session"), null, "the old runtime has left the Session map");

  // The Resume (same Session id) starts while the restart waits.
  start({ resume: true, resumeSessionId: "race-session" });
  assert.equal(runtimes.length, 2);
  release();

  await assert.rejects(restart, (err) => {
    assert.equal(err.code, SESSION_RESTART_LIVE_SESSION_CONFLICT);
    assert.equal(err.statusCode, 409);
    assert.doesNotMatch(err.message, /already exists/);
    return true;
  });
  assert.equal(runtimes.length, 2, "the restart started no third runtime");
  const live = manager.getSession("race-session");
  assert.ok(live, "one live Session");
  assert.equal(runtimes[1].alive, true, "the resumed runtime keeps running");
  assert.equal(manager.desiredOpenRestoreOutcomes.get("race-session")?.state === "failed", false, "no restore failure recorded on it");
});
