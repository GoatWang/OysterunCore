// P649 (Owner 2026-11-23 "全部這一輪"): `oysterun scheduler update` with only some rule fields (for example only
// --time) kept the given fields and silently turned a weekly schedule into a daily one. A partial update now changes
// only the fields it names; changing the rule type needs that type's own fields. A Monthly rule (which the Host
// saved as daily) keeps its day of month and needs one. Real Host over HTTP + product CLI.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P558: schedules run in the Host time zone; these fixtures use UTC, so the Host runs in UTC.
process.env.TZ = "UTC";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), "p649-http-"));
const folder = join(root, "agent");
mkdirSync(join(folder, ".oysterun"), { recursive: true });
writeFileSync(join(folder, ".oysterun/config.json"), "{}");
process.env.OYSTERUN_CONFIG_DIR = join(root, "host");
const { writeConfig } = await import("./config.mjs");
const { hashDashboardPassword } = await import("./dashboard-password.mjs");
const port = await new Promise((resolve) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});
const password = "p649-isolated-test";
writeConfig({
  port,
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(password),
  managed_tunnel_enabled: false,
  default_browse_path: root,
  debug_fixture_provider_enabled: true,
});
const env = {
  ...process.env,
  OYSTERUN_PORT: String(port),
  OYSTERUN_DEFAULT_BROWSE_PATH: root,
  OYSTERUN_BOUNDARY_TEST: "1",
  OYSTERUN_REPO_ROOT: join(here, ".."),
};
const child = spawn(process.execPath, ["server.mjs"], { cwd: here, env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
child.stdout.on("data", (b) => (logs += b));
child.stderr.on("data", (b) => (logs += b));
const base = `http://127.0.0.1:${port}`;

async function request(path, method = "GET", body, token) {
  const r = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: r.status, body: await r.json() };
}

try {
  let ready = false;
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(base + "/health")).ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(ready, logs);
  const login = await request("/auth/login", "POST", { username: "admin", password });
  assert.equal(login.status, 200);
  const token = login.body.token;
  const { writeProviderModelParams } = await import("./provider-model-params.mjs");
  writeProviderModelParams({
    provider_models: { codex: { models: [{ id: "gpt-5.5", reasoningEffortOptions: ["low"], defaultReasoningEffort: "low" }] } },
  });
  const { dispatchProductCommand } = await import("./cli/product-cli.mjs");
  const options = { host: base, token };
  const setup = {
    provider: "codex",
    model: "gpt-5.5",
    reasoning_effort: "low",
    approval_policy: "never",
    agent_folder: folder,
    cwd: folder,
  };
  const cli = (action, extra) =>
    dispatchProductCommand({ module: "scheduler", action, rest: [], options: { ...options, ...extra }, env: {} });
  const rule = async (id) => (await request("/scheduler/schedules/" + id, "GET", undefined, token)).body.schedule.editable_rule;
  const weekly = await cli("create", {
    title: "P649 weekly",
    prompt: "P649 weekly",
    agentId: "agent",
    targetKind: "setup_snapshot",
    frequency: "weekly",
    weekdays: "monday",
    time: "08:00",
    timezone: "UTC",
    enabled: true,
    setupSnapshot: JSON.stringify(setup),
  });
  const id = weekly.schedule.id;
  // Stored weekdays are numbers (Sunday 0 ... Saturday 6).
  const pick = (r) => ({ type: r.type, weekdays: r.weekdays, time: r.time, day_of_month: r.day_of_month });
  assert.deepEqual(pick(await rule(id)), { type: "weekly", weekdays: [1], time: "08:00", day_of_month: undefined });

  // The reported case: only --time and --prompt.
  await cli("update", { scheduleId: id, time: "09:30", prompt: "P649 weekly, later" });
  assert.deepEqual(pick(await rule(id)), { type: "weekly", weekdays: [1], time: "09:30", day_of_month: undefined });
  // The next run moves with the new time and stays on a Monday.
  const next = new Date((await request("/scheduler/schedules/" + id, "GET", undefined, token)).body.schedule.next_run_at);
  assert.deepEqual([next.getUTCDay(), next.getUTCHours(), next.getUTCMinutes()], [1, 9, 30]);
  // Only the prompt: the rule is untouched.
  await cli("update", { scheduleId: id, prompt: "P649 prompt only" });
  assert.deepEqual(pick(await rule(id)), { type: "weekly", weekdays: [1], time: "09:30", day_of_month: undefined });
  // Only the time zone (the Host's own): the rule is untouched.
  await cli("update", { scheduleId: id, timezone: "UTC" });
  assert.deepEqual(pick(await rule(id)), { type: "weekly", weekdays: [1], time: "09:30", day_of_month: undefined });
  // Only the weekdays: the time stays.
  await cli("update", { scheduleId: id, weekdays: "tuesday,friday" });
  assert.deepEqual(pick(await rule(id)), { type: "weekly", weekdays: [2, 5], time: "09:30", day_of_month: undefined });

  // Changing the rule type needs the new type's own fields; nothing is guessed.
  await assert.rejects(cli("update", { scheduleId: id, frequency: "once" }), /run|at|time|required|invalid/i);
  assert.deepEqual(pick(await rule(id)), { type: "weekly", weekdays: [2, 5], time: "09:30", day_of_month: undefined });
  await assert.rejects(cli("update", { scheduleId: id, frequency: "daily" }), /time|required|invalid/i);
  await cli("update", { scheduleId: id, frequency: "daily", time: "07:15" });
  assert.deepEqual(pick(await rule(id)), { type: "daily", weekdays: undefined, time: "07:15", day_of_month: undefined });

  // The web page sends a complete rule; it still replaces the rule as before.
  const web = await request("/scheduler/schedules/" + id, "PATCH", {
    rule: { type: "weekly", weekdays: ["sunday"], time: "06:00", timezone: "UTC" },
  }, token);
  assert.equal(web.status, 200, JSON.stringify(web.body));
  assert.deepEqual(pick(await rule(id)), { type: "weekly", weekdays: [0], time: "06:00", day_of_month: undefined });

  // Monthly (Manager 2026-11-23, P649 F1): the page's Monthly rule fell through to daily and ran every day.
  const createBody = (ruleBody) => ({
    title: "P649 monthly",
    prompt: "P649 monthly",
    agent_id: "agent",
    target_kind: "setup_snapshot",
    setup_snapshot: setup,
    enabled: true,
    rule: ruleBody,
  });
  const created = await request("/scheduler/schedules", "POST",
    createBody({ type: "monthly", day_of_month: 15, time: "06:00", timezone: "UTC" }), token);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const mid = created.body.schedule.id;
  assert.deepEqual(pick(await rule(mid)), { type: "monthly", weekdays: undefined, time: "06:00", day_of_month: 15 });
  const nextMonthly = new Date((await request("/scheduler/schedules/" + mid, "GET", undefined, token)).body.schedule.next_run_at);
  assert.deepEqual([nextMonthly.getUTCDate(), nextMonthly.getUTCHours()], [15, 6]);
  // A Monthly rule without its day, or an unknown type, is refused instead of becoming daily.
  for (const bad of [{ type: "monthly", time: "06:00", timezone: "UTC" }, { type: "yearly", time: "06:00", timezone: "UTC" }]) {
    const refused = await request("/scheduler/schedules", "POST", createBody(bad), token);
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
  }
  for (const bad of [{ type: "monthly", day_of_month: 32, time: "06:00", timezone: "UTC" }]) {
    const refused = await request("/scheduler/schedules", "POST", createBody(bad), token);
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
  }
  // Edit, full rule (the page): the new day is kept; a Monthly rule without its day is refused and nothing changes.
  const fullEdit = await request("/scheduler/schedules/" + mid, "PATCH",
    { rule: { type: "monthly", day_of_month: 20, time: "07:00", timezone: "UTC" } }, token);
  assert.equal(fullEdit.status, 200, JSON.stringify(fullEdit.body));
  assert.deepEqual(pick(await rule(mid)), { type: "monthly", weekdays: undefined, time: "07:00", day_of_month: 20 });
  const fullMissing = await request("/scheduler/schedules/" + mid, "PATCH",
    { rule: { type: "monthly", time: "08:00", timezone: "UTC" } }, token);
  assert.equal(fullMissing.status, 400, JSON.stringify(fullMissing.body));
  assert.deepEqual(pick(await rule(mid)), { type: "monthly", weekdays: undefined, time: "07:00", day_of_month: 20 });
  // Edit, partial: only the time (CLI) keeps Monthly on day 20; only the day keeps the time.
  await cli("update", { scheduleId: mid, time: "11:45" });
  assert.deepEqual(pick(await rule(mid)), { type: "monthly", weekdays: undefined, time: "11:45", day_of_month: 20 });
  const dayOnly = await request("/scheduler/schedules/" + mid, "PATCH", { day_of_month: 3 }, token);
  assert.equal(dayOnly.status, 200, JSON.stringify(dayOnly.body));
  assert.deepEqual(pick(await rule(mid)), { type: "monthly", weekdays: undefined, time: "11:45", day_of_month: 3 });
  // Partial change to Monthly needs the day; with it the rule becomes Monthly.
  const toMonthlyMissing = await request("/scheduler/schedules/" + id, "PATCH", { frequency: "monthly", time: "05:00" }, token);
  assert.equal(toMonthlyMissing.status, 400, JSON.stringify(toMonthlyMissing.body));
  const toMonthly = await request("/scheduler/schedules/" + id, "PATCH", { frequency: "monthly", day_of_month: 28, time: "05:00" }, token);
  assert.equal(toMonthly.status, 200, JSON.stringify(toMonthly.body));
  assert.deepEqual(pick(await rule(id)), { type: "monthly", weekdays: undefined, time: "05:00", day_of_month: 28 });
  console.log("P649 PASS: partial scheduler updates keep the fields they do not name; Monthly stays Monthly");
} finally {
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    if (child.exitCode !== null) resolve();
    else child.once("exit", resolve);
  });
  rmSync(root, { recursive: true, force: true });
}
