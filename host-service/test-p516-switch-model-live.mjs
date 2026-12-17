// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P516 (Owner 2026-11-12 Q1-Q3 A): switch a live Session's model without stopping
// it. Idle: applied at once. During a turn: pending, the turn finishes on the old
// model, the queued message waits and runs on the new model. Pending can be
// re-chosen or canceled; a provider refusal keeps the old model; the CLI uses
// the same Host API. Same Session id, same Chat.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { hashDashboardPassword } from "./dashboard-password.mjs";
import {
  isModelSwitchBoundary,
  modelSwitchHoldsNextMessage,
  requestModelSwitch,
  serializeModelSwitch,
  validateModelSwitchRequest,
} from "./session-model-switch.mjs";
import { dispatchProductCommand } from "./cli/product-cli.mjs";

const here = dirname(fileURLToPath(import.meta.url));

// ── Unit: capability rules ──────────────────────────────────────────────
{
  assert.throws(
    () => validateModelSwitchRequest({ provider: "claude" }, { model: "x" }),
    (error) => error.code === "model_switch_unsupported" && error.statusCode === 409
  );
  const grok = {
    provider: "xai", model: "grok-a", reasoningEffort: "high",
    liveReasoningEffortSwitchSupported: false, applyLiveModelSwitch: async () => ({}),
  };
  assert.throws(
    () => validateModelSwitchRequest(grok, { model: "grok-a", reasoningEffort: "low" }),
    (error) => error.code === "reasoning_effort_switch_unsupported"
  );
  assert.equal(serializeModelSwitch(grok).reasoning_effort_supported, false);
  assert.equal(serializeModelSwitch(grok).state, "stable");
  const busy = { alive: true, _deliveryState: "ready", _activeOutboxMessageId: "m1" };
  assert.equal(isModelSwitchBoundary(busy), false);
  assert.equal(isModelSwitchBoundary({ ...busy, _activeOutboxMessageId: null }), true);
  for (const [state, holds] of [["pending", true], ["applying", true], ["failed", false]]) {
    assert.equal(modelSwitchHoldsNextMessage({ modelSwitch: { state } }), holds, state);
  }
  assert.equal(modelSwitchHoldsNextMessage({}), false);
  assert.equal(
    isModelSwitchBoundary({ ...busy, _activeOutboxMessageId: null, blocksNextMessage: () => true }),
    false,
    "a Claude model cycle without an outbox message is not a boundary"
  );
  // Choosing the current model again clears a pending switch.
  const notices = [];
  const same = {
    provider: "debug-fixture", model: "1s", reasoningEffort: null,
    applyLiveModelSwitch: async () => ({}),
    modelSwitch: { state: "pending", requested: { model: "5s" } },
  };
  const result = requestModelSwitch(
    { emitModelSwitchNotice: (_s, subtype) => notices.push(subtype), applyModelSwitchAtBoundary: () => false },
    same, { model: "1s" }, { config: { debug_fixture_provider_enabled: true } }
  );
  assert.equal(result.changed, false);
  assert.equal(same.modelSwitch, null);
  assert.deepEqual(notices, ["model_switch.canceled"]);
}

// ── HTTP: real Host with debug-fixture Sessions ─────────────────────────
const root = mkdtempSync(join(tmpdir(), "p516-switch-"));
const configDir = join(root, "host");
const folder = join(root, "agents", "switch");
mkdirSync(configDir);
mkdirSync(folder, { recursive: true });
const port = await new Promise((resolve) => {
  const listener = createServer();
  listener.listen(0, "127.0.0.1", () => {
    const port = listener.address().port;
    listener.close(() => resolve(port));
  });
});
writeFileSync(join(configDir, "config.json"), JSON.stringify({
  port, dashboard_user: "admin", dashboard_password_hash: hashDashboardPassword("p516-test-password"),
  default_browse_path: join(root, "agents"), debug_fixture_provider_enabled: true,
  device_id: "p516-boundary-test", device_token: "p516-boundary-test-credential", cloud_registration_state: "registered",
}));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("OYSTERUN_")));
Object.assign(env, {
  HOME: root, OYSTERUN_CONFIG_DIR: configDir, OYSTERUN_PORT: String(port), OYSTERUN_BOUNDARY_TEST: "1",
  OYSTERUN_DEBUG_FIXTURE_REFUSE_MODEL_SWITCH: "10s",
});
const logs = [];
const child = spawn(process.execPath, ["server.mjs"], { cwd: here, env, stdio: ["ignore", "pipe", "pipe"] });
child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
const origin = `http://127.0.0.1:${port}`;
let token;
async function request(path, method = "GET", body) {
  const response = await fetch(origin + path, {
    method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json() };
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(label, fn, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await sleep(50);
  }
  throw new Error(`Timed out waiting for ${label}`);
}
const status = async (id) => (await request(`/session/status?session_id=${id}`)).body;
try {
  await waitFor("Host health", async () => {
    try { return (await fetch(origin + "/health")).ok; } catch { return false; }
  });
  const login = await request("/auth/login", "POST", { username: "admin", password: "p516-test-password" });
  assert.equal(login.status, 200); token = login.body.token;
  const started = await request("/session/start", "POST", {
    agent_id: "switch", agent_folder: folder, provider: "debug-fixture", model: "1s", session_name: "P516 switch",
  });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const id = started.body.session_id;
  await waitFor("ready", async () => (await status(id)).ready === true || (await status(id)).model_switch);
  await waitFor("delivery ready", async () => {
    const current = await status(id);
    return current.model === "1s" && current.model_switch?.supported === true;
  });

  // Idle: applied at once, same Session id.
  const idle = await request("/session/model", "POST", { session_id: id, model: "0.5s" });
  assert.equal(idle.status, 200, JSON.stringify(idle.body));
  assert.equal(idle.body.model_switch.changed, true);
  const afterIdle = await waitFor("idle switch applied", async () => {
    const current = await status(id);
    return current.model === "0.5s" && current.model_switch.state === "stable" ? current : null;
  });
  assert.equal(afterIdle.session_id, id);
  assert.equal(afterIdle.model_switch.last_result.outcome, "applied");
  assert.deepEqual(afterIdle.model_switch.last_result.from, { model: "1s", reasoning_effort: null });
  // The switch state is pushed on the Sessions collection row.
  const collection = await request("/sessions/collection?view=running");
  const row = collection.body.rows.find((entry) => entry.session_id === id);
  assert.equal(row.model, "0.5s", JSON.stringify(row));
  assert.equal(row.model_switch.state, "stable");
  assert.equal(row.model_switch.last_result.outcome, "applied");

  // During a turn: pending, re-chosen, then applied after the turn; the queued
  // message waits for the switch.
  await request("/session/model", "POST", { session_id: id, model: "5s" });
  await waitFor("5s applied", async () => (await status(id)).model === "5s");
  const first = await request("/session/send", "POST", { session_id: id, text: "first turn" });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  await sleep(500);
  const pendingA = await request("/session/model", "POST", { session_id: id, model: "1s" });
  assert.equal(pendingA.body.model_switch.state, "pending", JSON.stringify(pendingA.body));
  const pendingB = await request("/session/model", "POST", { session_id: id, model: "0.5s" });
  assert.equal(pendingB.body.model_switch.state, "pending");
  assert.equal(pendingB.body.model_switch.requested.model, "0.5s", "the last choice wins");
  const second = await request("/session/send", "POST", { session_id: id, text: "second turn" });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  const duringTurn = await status(id);
  assert.equal(duringTurn.model, "5s", "the running turn keeps the old model");
  assert.equal(duringTurn.model_switch.state, "pending");
  const applied = await waitFor("pending switch applied after the turn", async () => {
    const current = await status(id);
    return current.model === "0.5s" && current.model_switch.state === "stable" ? current : null;
  }, 30000);
  assert.equal(applied.model_switch.last_result.from.model, "5s");
  await sleep(1500); // the second turn runs on the 0.5s model

  // Cancel a pending switch during a turn.
  await request("/session/model", "POST", { session_id: id, model: "5s" });
  await waitFor("5s again", async () => (await status(id)).model === "5s");
  await request("/session/send", "POST", { session_id: id, text: "third turn" });
  await sleep(300);
  const pendingC = await request("/session/model", "POST", { session_id: id, model: "1s" });
  assert.equal(pendingC.body.model_switch.state, "pending");
  const canceled = await request("/session/model/cancel", "POST", { session_id: id });
  assert.equal(canceled.status, 200);
  assert.equal(canceled.body.model_switch.canceled, true);
  assert.equal(canceled.body.model_switch.state, "stable");
  await sleep(6000);
  assert.equal((await status(id)).model, "5s", "a canceled switch is never applied");

  // Provider refusal keeps the old model and reports the failure.
  const refused = await request("/session/model", "POST", { session_id: id, model: "10s" });
  assert.equal(refused.status, 200);
  const failed = await waitFor("refusal reported", async () => {
    const current = await status(id);
    return current.model_switch.state === "failed" ? current : null;
  });
  assert.equal(failed.model, "5s");
  assert.equal(failed.model_switch.error.code, "debug_fixture_model_switch_refused");
  const afterFailure = await request("/session/send", "POST", { session_id: id, text: "after failure" });
  assert.equal(afterFailure.status, 200, "a failed switch does not hold messages");

  // Not in the catalog: refused before anything changes.
  const invalid = await request("/session/model", "POST", { session_id: id, model: "no-such-model" });
  assert.equal(invalid.status, 400, JSON.stringify(invalid.body));
  assert.equal(invalid.body.code, "model_switch_invalid");

  // Update .oysterun/config.json (Owner Q-P516-1 A): new file gets provider +
  // model + effort; another provider's folder is not written; the same
  // provider's folder gets model + effort only.
  const persistCase = async (name, stored) => {
    const caseFolder = join(root, "agents", name);
    mkdirSync(join(caseFolder, ".oysterun"), { recursive: true });
    if (stored) writeFileSync(join(caseFolder, ".oysterun", "config.json"), JSON.stringify(stored, null, 2));
    const caseStart = await request("/session/start", "POST", {
      agent_id: name, agent_folder: caseFolder, provider: "debug-fixture", model: "1s", session_name: `P516 ${name}`,
    });
    assert.equal(caseStart.status, 200, JSON.stringify(caseStart.body));
    const caseId = caseStart.body.session_id;
    await waitFor(`${name} ready`, async () => (await status(caseId)).model_switch?.supported === true);
    const set = await request("/session/model", "POST", { session_id: caseId, model: "0.5s", persist_config: true });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    const done = await waitFor(`${name} applied`, async () => {
      const current = await status(caseId);
      return current.model === "0.5s" && current.model_switch.last_result?.persist_config ? current : null;
    });
    const path = join(caseFolder, ".oysterun", "config.json");
    let config = null;
    try { config = JSON.parse(readFileSync(path, "utf8")); } catch {}
    return { result: done.model_switch.last_result.persist_config, config };
  };
  const fresh = await persistCase("persist-fresh", null);
  assert.equal(fresh.result.status, "saved");
  assert.equal(fresh.result.provider_written, true);
  assert.equal(fresh.config.interface.provider, "debug-fixture");
  assert.equal(fresh.config.interface.model, "0.5s");
  const otherStored = { interface: { type: "coding", provider: "codex", model: "gpt-6.1-sol", reasoning_effort: "low" } };
  const other = await persistCase("persist-other", otherStored);
  assert.equal(other.result.status, "not_saved_other_provider");
  assert.match(other.result.message, /^Not saved to folder settings: this folder uses /);
  assert.deepEqual(other.config, otherStored, "another provider's folder is untouched");
  const same = await persistCase("persist-same", { interface: { type: "coding", provider: "debug-fixture", model: "1s" } });
  assert.equal(same.result.status, "saved");
  assert.equal(same.result.provider_written, false);
  assert.equal(same.config.interface.provider, "debug-fixture");
  assert.equal(same.config.interface.model, "0.5s");

  // P534 (Owner D2/D4 shared Save rule): the folder tick alone, without a model
  // change, writes the current model as the folder default at once.
  {
    const tickFolder = join(root, "agents", "persist-tick");
    mkdirSync(join(tickFolder, ".oysterun"), { recursive: true });
    const tickStart = await request("/session/start", "POST", {
      agent_id: "persist-tick", agent_folder: tickFolder, provider: "debug-fixture", model: "1s", session_name: "P534 persist-tick",
    });
    assert.equal(tickStart.status, 200, JSON.stringify(tickStart.body));
    const tickId = tickStart.body.session_id;
    await waitFor("persist-tick ready", async () => (await status(tickId)).model_switch?.supported === true);
    const tickOnly = await request("/session/model", "POST", { session_id: tickId, model: "1s", persist_config: true });
    assert.equal(tickOnly.status, 200, JSON.stringify(tickOnly.body));
    assert.equal(tickOnly.body.model_switch.changed, false);
    assert.equal(tickOnly.body.model_switch.persist_config_result.status, "saved", JSON.stringify(tickOnly.body));
    const tickConfig = JSON.parse(readFileSync(join(tickFolder, ".oysterun", "config.json"), "utf8"));
    assert.equal(tickConfig.interface.provider, "debug-fixture");
    assert.equal(tickConfig.interface.model, "1s");
    const untickedSame = await request("/session/model", "POST", { session_id: tickId, model: "1s" });
    assert.equal(untickedSame.body.model_switch.persist_config_result, undefined, "no tick, nothing written");
  }

  // CLI: same Host API. Since P702 the CLI reaches this loopback Host through its verified listener, read from the
  // Host's own config folder, as a terminal that selects this Host does.
  const cli = await dispatchProductCommand({
    module: "sessions", action: "model", rest: ["set"],
    options: { host: origin, token, sessionId: id, model: "1s" },
    env: { OYSTERUN_CONFIG_DIR: configDir, OYSTERUN_CLI_PROFILE_PATH: join(root, "cli-profiles.json") }, fetchFn: fetch,
  });
  assert.equal(cli.model_switch.requested?.model ?? cli.model_switch.current.model, "1s", JSON.stringify(cli));
  await waitFor("CLI switch applied", async () => (await status(id)).model === "1s", 30000);
  console.log("P516 PASS: idle switch, pending during a turn (last choice wins, queued message waits), cancel, provider refusal, catalog check, CLI");
} catch (error) {
  console.error(logs.join("").slice(-6000));
  throw error;
} finally {
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once("exit", resolve);
    setTimeout(() => { child.kill("SIGKILL"); }, 2000).unref();
  });
  rmSync(root, { recursive: true, force: true });
}
