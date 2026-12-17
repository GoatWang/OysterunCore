// P749 (2026-12-04, P741 team weekly schedule): one disabled schedule whose model had left the provider catalog
// made every Scheduler write in its folder fail (create, edit, enable, disable and delete, including deleting that
// schedule), because each write re-validated the whole schedulers.json. A write now validates only the schedule it
// creates or changes; the stale entry stays listed with its reason, can be deleted or re-pointed to an available
// model, and running it still fails with the catalog reason. Real Host over HTTP + product CLI.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P558: schedules run in the Host time zone; these fixtures use UTC, so the Host runs in UTC.
process.env.TZ = "UTC";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), "p749-http-"));
const folder = join(root, "agent");
mkdirSync(join(folder, ".oysterun"), { recursive: true });
writeFileSync(join(folder, ".oysterun/config.json"), "{}");
const otherFolder = join(root, "other-agent", ".oysterun");
mkdirSync(otherFolder, { recursive: true });
writeFileSync(join(otherFolder, "config.json"), "{}");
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
const password = "p749-isolated-test";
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
    provider_models: { codex: { models: ["gpt-5.5", "fixture-alternative"].map(id => ({ id, reasoningEffortOptions: ["low"], defaultReasoningEffort: "low" })) } },
  });
  const { dispatchProductCommand } = await import("./cli/product-cli.mjs");
  const options = { host: base, token };
  const setup = { provider: "codex", model: "gpt-5.5", reasoning_effort: "low", approval_policy: "never", agent_folder: folder, cwd: folder };
  const cli = (action, extra) =>
    dispatchProductCommand({ module: "scheduler", action, rest: [], options: { ...options, ...extra }, env: {} });
  const create = (title) => cli("create", {
    title, prompt: title, agentId: "agent", targetKind: "setup_snapshot", frequency: "weekly", weekdays: "monday",
    time: "08:00", timezone: "UTC", enabled: true, setupSnapshot: JSON.stringify(setup),
  });
  const file = join(folder, ".oysterun/schedulers.json");
  const saved = () => JSON.parse(readFileSync(file, "utf8")).schedulers;
  const a = (await create("P749 healthy")).schedule.id;
  // A disabled schedule saved earlier with a model the provider has since retired.
  const stale = (id) => ({
    ...(id === undefined ? {} : { id }), created_by: "p749", command_text: "P749 stale draft", enabled: false,
    schedule_rule: { type: "daily", time: "23:59", timezone: "UTC", missed_run_policy: "skip_without_catch_up" },
    timezone: "UTC",
    setup_snapshot: { provider: "codex", model: "gpt-retired", reasoning_effort: "low", approval_policy: "never" },
    metadata: {}, created_at: "2026-11-16T17:04:56.910Z", updated_at: "2026-11-16T17:18:45.706Z",
  });
  const savedLimits = {
    start_at: "2090-01-01T00:00:00.000Z", end_at: "2090-02-01T00:00:00.000Z",
    run_timeout_seconds: 900, run_timeout_source: "explicit", enabled: false,
  };
  const readLimits = (schedule) => Object.fromEntries(Object.keys(savedLimits).map(key => [key, schedule[key]]));
  const staleId = "22222222-0000-4000-8000-000000000002";
  writeFileSync(file, JSON.stringify({ version: 1, schedulers: [...saved(), { ...stale(staleId), ...savedLimits, title: "Archived schedule", normalized_command: "Stored normalized prompt", metadata: { source: "portable-import" } }] }, null, 2));
  const list = async () => (await request("/scheduler/schedules?refresh_browser_root=1", "GET", undefined, token)).body.schedules;
  const row = (rows, id) => rows.find((r) => r.id === id);
  const staleRow = row(await list(), staleId);
  assert.equal(staleRow.display_title, "Archived schedule");
  assert.equal(staleRow.portable_scheduler_validation_failed, true);
  assert.match(staleRow.portable_scheduler_validation_error, /gpt-retired.*not in the current/);
  const staleBytes = JSON.stringify(saved().find((e) => e.id === staleId));

  // Every write to the healthy schedule, and a new create, succeeds; the stale entry is kept exactly as saved.
  await cli("update", { scheduleId: a, title: "P749 healthy renamed" });
  await cli("disable", { scheduleId: a, confirm: true });
  await cli("enable", { scheduleId: a });
  const b = (await create("P749 created")).schedule.id;
  assert.equal(JSON.stringify(saved().find((e) => e.id === staleId)), staleBytes);
  const rows = await list();
  assert.equal(row(rows, a).title, "P749 healthy renamed");
  assert.equal(row(rows, a).enabled, true);
  assert.ok(row(rows, b));

  // The stale schedule itself: enabling or running it still fails with the catalog reason.
  await assert.rejects(cli("enable", { scheduleId: staleId }), /gpt-retired.*not in the current/);
  await assert.rejects(cli("update", { scheduleId: staleId, title: "Still stale" }), /gpt-retired.*not in the current/);
  assert.equal(JSON.stringify(saved().find((e) => e.id === staleId)), staleBytes);
  await cli("delete", { scheduleId: b, confirm: true });
  const run = await cli("test-run", { scheduleId: staleId });
  assert.equal(run.run.status, "failed");
  assert.match(run.run.reason, /gpt-retired.*not in the current/);
  // It can be re-pointed to an available model; it stays disabled and validates again.
  const sibling = saved().find(entry => entry.id === a);
  const repair = await cli("update", { scheduleId: staleId, targetKind: "setup_snapshot", agentId: "agent", setupSnapshot: JSON.stringify(setup) });
  const repointed = row(await list(), staleId);
  assert.equal(repointed.portable_scheduler_validation_failed, false);
  assert.equal(repointed.enabled, false);
  // A second stale schedule can be deleted.
  const staleId2 = "33333333-0000-4000-8000-000000000003";
  writeFileSync(file, JSON.stringify({ version: 1, schedulers: [...saved(), stale(staleId2)] }, null, 2));
  assert.equal(row(await list(), staleId2).portable_scheduler_validation_failed, true);
  assert.equal(row(await list(), staleId2).display_title, "P749 stale draft");
  await cli("delete", { scheduleId: staleId2, confirm: true });
  assert.deepEqual(saved().map((e) => e.id).sort(), [a, staleId].sort());
  const healthy = saved();
  const repairedEntry = healthy.find(entry => entry.id === staleId);
  assert.deepEqual(healthy.find(entry => entry.id === a), sibling);
  const put = entries => writeFileSync(file, JSON.stringify({ version: 1, schedulers: entries }, null, 2));
  const remove = scheduleId => cli("delete", { scheduleId, confirm: true });
  const legacy = { ...stale(undefined), title: "Legacy no ID" };
  const legacyId = async () => (await list()).find(entry => entry.title === legacy.title).id;
  put([...healthy, legacy]);
  const originalId = await legacyId();
  // A sibling changed position after listing. Delete must still remove just the chosen row.
  put([legacy, ...healthy]);
  await remove(originalId);
  console.log("model-only repair returned", readLimits(repair.schedule), "stored", readLimits(repairedEntry));
  console.log("explicit legacy delete returned success; remaining rows with the chosen title:", saved().filter(entry => entry.title === legacy.title).length);
  assert.deepEqual(readLimits(repair.schedule), savedLimits);
  assert.deepEqual(readLimits(repointed), savedLimits);
  assert.deepEqual(readLimits(repairedEntry), savedLimits);
  assert.equal(repair.schedule.editable_target_binding.setup_snapshot.model, setup.model);
  assert.equal(repairedEntry.setup_snapshot.model, setup.model);
  assert.equal(repairedEntry.normalized_command, "Stored normalized prompt");
  assert.deepEqual(repairedEntry.metadata, { source: "portable-import" });
  assert.deepEqual(saved(), healthy);

  const { getSchedulerDbPath } = await import("./scheduler-store.mjs");
  const db = new Database(getSchedulerDbPath(), { readonly: true, fileMustExist: true });
  try {
    const runtime = db.prepare("SELECT * FROM portable_schedule_runtime_state WHERE schedule_id = ? ORDER BY agent_folder");
    assert.deepEqual(runtime.all(originalId), []);
    async function expectRefusal(id) {
      const bytes = readFileSync(file);
      const state = runtime.all(id);
      assert.ok(state.length, "listed row has runtime state");
      await assert.rejects(remove(id), /not found|ambiguous|changed/i);
      assert.deepEqual(readFileSync(file), bytes);
      assert.deepEqual(runtime.all(id), state);
    }

    // Client one keeps its selection while client two refreshes the replacement.
    const selectedPath = selected => "/scheduler/schedules/" + encodeURIComponent(selected.id) +
      (selected.selection_identity ? "?selected_identity=" + encodeURIComponent(selected.selection_identity) : "");
    const modelPatch = { target_kind: "setup_snapshot", agent_id: "agent", setup_snapshot: setup };
    const allRuntime = db.prepare("SELECT * FROM portable_schedule_runtime_state ORDER BY schedule_id, agent_folder");
    const beforeReplacement = { ...stale(staleId2), title: "Selected A" };
    const replacement = { ...beforeReplacement, title: "Replacement B", setup_snapshot: { ...setup, model: "fixture-alternative" } };
    delete replacement.created_at;
    const results = [];
    for (const method of ["DELETE", "PATCH"]) {
      put([...healthy, beforeReplacement]);
      const selected = row(await list(), staleId2);
      assert.equal(selected.portable_scheduler_validation_failed, true);
      put([...healthy, replacement]);
      const refreshed = row(await list(), staleId2);
      assert.equal(refreshed.title, "Replacement B");
      assert.equal(refreshed.portable_scheduler_validation_failed, false);
      const bytes = readFileSync(file);
      const state = allRuntime.all();
      const response = await request(selectedPath(selected), method, method === "PATCH" ? modelPatch : undefined, token);
      results.push({ method, status: response.status, fileUnchanged: bytes.equals(readFileSync(file)),
        runtimeUnchanged: JSON.stringify(allRuntime.all()) === JSON.stringify(state) });
    }
    console.log("Original selection after second client refresh:", results);
    assert.deepEqual(results, ["DELETE", "PATCH"].map(method => ({ method, status: 409, fileUnchanged: true, runtimeUnchanged: true })));

    // Imported replacements can copy A's creation time. A stale selection still means the saved definition A.
    put([...healthy, beforeReplacement]);
    const copiedTimeSelection = row(await list(), staleId2);
    put([...healthy, { ...replacement, created_at: beforeReplacement.created_at }]);
    await list();
    const copiedTimeBytes = readFileSync(file);
    const copiedTimeRuntime = allRuntime.all();
    assert.equal((await request(selectedPath(copiedTimeSelection), "PATCH", modelPatch, token)).status, 409);
    assert.equal((await request(selectedPath(copiedTimeSelection), "DELETE", undefined, token)).status, 409);
    assert.deepEqual(readFileSync(file), copiedTimeBytes);
    assert.deepEqual(allRuntime.all(), copiedTimeRuntime);

    put([...healthy, replacement]);
    await list();
    // ID-only CLI commands address the current row, even when it lacks created_at.
    await cli("update", { scheduleId: staleId2, title: "CLI addressed B" });
    assert.equal(saved().find(entry => entry.id === staleId2).title, "CLI addressed B");
    await remove(staleId2);
    assert.deepEqual(saved(), healthy);

    // A genuinely selected timestamp-less row can still be repaired and explicitly deleted.
    const undated = { ...beforeReplacement };
    delete undated.created_at;
    put([...healthy, undated]);
    const selectedUndated = row(await list(), staleId2);
    const selectedAgain = row(await list(), staleId2);
    assert.match(selectedUndated.selection_identity, /^[0-9a-f]{64}$/);
    assert.equal(selectedAgain.selection_identity, selectedUndated.selection_identity);
    const accepted = await request(selectedPath(selectedUndated), "PATCH", modelPatch, token);
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.equal(accepted.body.schedule.enabled, false);
    assert.equal(saved().find(entry => entry.id === staleId2).setup_snapshot.model, setup.model);
    const acceptedDelete = await request(selectedPath(row(await list(), staleId2)), "DELETE", undefined, token);
    assert.equal(acceptedDelete.status, 200);
    assert.deepEqual(saved(), healthy);

    // Both absent and whitespace-only IDs occur in legacy files.
    const blank = { ...legacy, id: "  " };
    const anotherLegacy = { ...legacy, title: "Other legacy schedule" };
    put([...healthy, blank, anotherLegacy]);
    await remove(await legacyId());
    assert.deepEqual(saved(), [...healthy, anotherLegacy]);

    put([...healthy, legacy]);
    const changedId = await legacyId();
    put([...healthy, { ...legacy, title: "Replacement at the same index" }]);
    await expectRefusal(changedId);
    // Even after another client refreshes, the old handle cannot name the replacement.
    await list();
    await expectRefusal(changedId);

    put([...healthy, legacy]);
    const ambiguousId = await legacyId();
    put([...healthy, legacy, blank]);
    await expectRefusal(ambiguousId);

    put([...healthy, stale(staleId2)]);
    await list();
    put([...healthy, { ...stale(staleId2), created_at: "2026-12-01T00:00:00.000Z" }]);
    await expectRefusal(staleId2);
    put([...healthy, stale(staleId2), { ...stale(staleId2), title: "Duplicate ID" }]);
    await expectRefusal(staleId2);
    // Another registered folder can acquire the same ID before its marker is refreshed.
    put([...healthy, stale(staleId2)]);
    const otherFile = join(otherFolder, "schedulers.json");
    const otherBytes = JSON.stringify({ version: 1, schedulers: [stale(staleId2)] });
    writeFileSync(otherFile, otherBytes);
    await expectRefusal(staleId2);
    assert.equal(readFileSync(otherFile, "utf8"), otherBytes);
    writeFileSync(otherFile, JSON.stringify({ version: 1, schedulers: [] }));
    put(healthy);
    await expectRefusal(staleId2);
  } finally {
    db.close();
  }
  console.log("P749 PASS: a stale schedule no longer blocks writes in its folder; it can be deleted or re-pointed");
} finally {
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    if (child.exitCode !== null) resolve();
    else child.once("exit", resolve);
  });
  rmSync(root, { recursive: true, force: true });
}
