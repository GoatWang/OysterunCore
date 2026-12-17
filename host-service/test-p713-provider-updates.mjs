import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync, rmSync, renameSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { WeeklyProviderUpdates, providerWeek } from "./weekly-provider-updates.mjs";
import { createProviderUpdateChannel } from "./provider-update-channel.mjs";
import { setTimeout as delay } from "node:timers/promises";
import { SchedulerService } from "./scheduler-service.mjs";
import { SchedulerStore } from "./scheduler-store.mjs";
import { writeProviderModelParams } from "./provider-model-params.mjs";
import { SessionManager } from "./session-manager.mjs";
import { MailStore } from "./mail-store.mjs";
import { weeklyProviderMail } from "./weekly-provider-mail.mjs";

function folder(t) {
  const root = mkdtempSync(join(tmpdir(), "p713-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function fixture(t) {
  const directory = folder(t);
  const local = { claude: "1.0.0", codex: "1.0.0" };
  const installs = [];
  const ops = {
    inspect: async id => ({ id, name: id, status: "available", installed: local[id], latest: "1.0.1",
      binding: { command: id }, target: { version: "1.0.1" }, previous: { version: "1.0.0" } }),
    readInstalled: async row => local[row.id],
    download: async (spec, out) => writeFileSync(out, spec.version),
    install: async (row, tar) => { local[row.id] = readFileSync(tar, "utf8"); installs.push([row.id, local[row.id]]); },
  };
  const state = { idle: true, date: new Date(2026, 10, 30, 8) };
  const options = { directory, channel: ops, withIdleSessions: async fn => { if (!state.idle) return false; await fn(); return true; },
    ids: Object.keys(local), now: () => state.date };
  const service = new WeeklyProviderUpdates(options);
  const act = (action, id) => service.decide({ batch: service.view().batch, action, ...(id ? { id } : {}) });
  return { service, ops, state, options, act, installs, local };
}

test("calendar uses local Monday 08:00 across DST and coalesces late or repeated checks", async t => {
  for (const zone of ["America/Los_Angeles", "Asia/Taipei"]) {
    const saved = process.env.TZ;
    try {
      process.env.TZ = zone;
      assert.deepEqual(providerWeek(new Date(2026, 2, 9, 7, 59)), { date: "2026-03-09", due: false });
      assert.deepEqual(providerWeek(new Date(2026, 2, 9, 8)), { date: "2026-03-09", due: true });
    } finally { if (saved) process.env.TZ = saved; else delete process.env.TZ; }
  }
  const { service, ops, state, installs } = fixture(t);
  const inspect = ops.inspect;
  let checks = 0;
  ops.inspect = id => { checks++; return inspect(id); };
  await Promise.all([service.tick(), service.tick()]);
  await service.tick();
  assert.equal(checks, 2);
  state.date = new Date(2027, 0, 19, 9);
  assert.equal(service.view(), null);
  await service.tick();
  assert.equal(service.reports.length, 2);
  assert.equal(checks, 4);
  assert.deepEqual(installs, []);
});

for (const selected of [[], ["claude"], ["codex"], ["claude", "codex"]]) {
  test("only selected rows install: " + JSON.stringify(selected), async t => {
    const { service, act, options, installs } = fixture(t);
    await service.tick();
    for (const id of selected) { act("update", id); act("update", id); act("skip", id); }
    act("close");
    await service.tail;
    assert.deepEqual(installs.map(([id]) => id), selected);
    const reopened = new WeeklyProviderUpdates(options);
    await reopened.tick();
    assert.deepEqual(reopened.view(), service.view());
    for (const row of reopened.view().rows) assert.equal(row.status, selected.includes(row.id) ? "updated" : "skipped");
  });
}

test("busy requires a fresh click; selection cannot be transferred across batches, paths or versions", async t => {
  const { service, state, ops, act, installs } = fixture(t);
  await service.tick();
  const batch = service.view().batch;
  for (const input of [{ batch, action: "update", id: "codex", version: "1.0.2" }, { batch: "another-host", action: "close" }]) {
    assert.throws(() => service.decide(input));
  }
  state.idle = false;
  act("update", "codex"); await service.tail;
  assert.equal(service.view().rows[1].status, "busy");
  state.idle = true;
  await service.tick();
  assert.deepEqual(installs, []);
  act("update", "codex"); await service.tail;
  const inspect = ops.inspect;
  ops.inspect = async id => ({ ...await inspect(id), binding: { command: "elsewhere" } });
  act("update", "claude"); await service.tail;
  assert.deepEqual(installs, [["codex", "1.0.1"]]);
  assert.equal(service.view().rows[0].status, "changed");
});

test("wrong installed version rolls back independently and restart reconciles without replay", async t => {
  const { service, ops, act, options, installs, local } = fixture(t);
  await service.tick();
  const install = ops.install;
  ops.install = async (row, tar, rollback) => {
    await install(row, tar);
    if (row.id === "claude" && !rollback) local.claude = "unexpected";
  };
  act("update", "claude"); act("update", "codex");
  await service.tail;
  assert.deepEqual(service.view().rows.map(r => r.status), ["restored", "updated"]);
  for (const row of service.current().rows) row.status = "updating";
  service.save();
  const reboot = new WeeklyProviderUpdates(options);
  await reboot.tick();
  assert.deepEqual(reboot.view().rows.map(r => r.status), ["incomplete", "updated"]);
  assert.equal(installs.length, 3);
});

for (const interrupted of ["missing", "wrong version"]) {
  test(`restart restores the verified previous version after npm leaves the command ${interrupted}`, async t => {
    const { service, ops, options, installs, local } = fixture(t);
    await service.tick();
    const row = service.current().rows[1];
    const previous = Buffer.from(row.installed);
    row.previous.integrity = "sha512-" + createHash("sha512").update(previous).digest("base64");
    const scratch = mkdtempSync(join(options.directory, "packages-"));
    writeFileSync(join(scratch, "previous.tgz"), previous);
    writeFileSync(join(scratch, "target.tgz"), row.latest);
    row.status = "updating";
    row.packages = scratch.split("/").pop();
    service.save();
    local.codex = interrupted === "missing" ? undefined : "0.9.9";
    const read = ops.readInstalled;
    ops.readInstalled = async r => {
      if (local[r.id] === undefined) throw Error("ENOENT");
      return read(r);
    };
    ops.download = () => assert.fail("recovery can use the retained verified package offline");
    const restarted = new WeeklyProviderUpdates(options);
    await restarted.tick();
    assert.equal(restarted.view().rows[1].status, "restored");
    assert.equal(existsSync(scratch), false);
    await new WeeklyProviderUpdates(options).tick();
    assert.deepEqual(installs, [["codex", row.installed]]);
  });
}

test("active turns and pending controls block the install; work queued during a write drains on release", async () => {
  const live = { alive: true, _ready: true, getPendingControlRequests: () => ["control"] };
  const mgr = { sessions: new Map([["s", live]]), desiredOpenRestoreOutcomes: new Map(), getClaudeBackgroundWork: () => null, buildRouteCProviderLifecycle: () => ({ active: false }), drainOutbox: () => { mgr.drained = true; } };
  const lock = operation => SessionManager.prototype.withIdleProviderSessions.call(mgr, operation);
  assert.equal(await lock(() => assert.fail()), false);
  live.getPendingControlRequests = () => [];
  live.activeTurnId = "turn";
  assert.equal(await lock(() => assert.fail()), false);
  live.activeTurnId = null;
  let finish;
  const running = lock(() => new Promise(resolve => { finish = resolve; }));
  assert.ok(mgr.providerUpdateFinished);
  assert.equal(await lock(() => assert.fail()), false);
  finish();
  assert.equal(await running, true);
  assert.equal(mgr.drained, true);
  delete live.getPendingControlRequests;
  assert.equal(await lock(() => assert.fail()), false);
  live.capabilities = { permissionResponses: false };
  assert.equal(await lock(() => {}), true);
});

test("a failed Scheduler run releases only its own place at the update gate", async () => {
  const manager = new SessionManager({ userLoginShellPath: readyUserLoginShellPath() });
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const firstRun = manager.withSchedulerProviderRun(() => first.promise);
  const secondRun = manager.withSchedulerProviderRun(() => second.promise);
  first.reject(new Error("provider exit"));
  await assert.rejects(firstRun, /provider exit/);
  assert.equal(await manager.withIdleProviderSessions(() => assert.fail("second run still active")), false);
  second.resolve();
  await secondRun;
  assert.equal(await manager.withIdleProviderSessions(() => {}), true);
});

test("Scheduler runs and a 12-second npm replacement wait for each other in a disposable prefix", async t => {
  const root = folder(t);
  const prefix = join(root, "prefix");
  const pkg = "@openai/codex";
  const env = { ...process.env, npm_config_prefix: prefix, PATH: join(prefix, "bin") + ":" + process.env.PATH };
  const preinstallStarted = join(root, "preinstall-started");
  const metadata = { versions: {} };
  const bytes = new Map();
  for (const version of ["0.170.0", "0.171.0"]) {
    const dir = join(root, version);
    mkdirSync(dir);
    const scripts = version === "0.171.0" ? { preinstall: "node slow-install.cjs" } : {};
    writeFileSync(join(dir, "slow-install.cjs"),
      `require("fs").writeFileSync(${JSON.stringify(preinstallStarted)}, "started"); setTimeout(() => {}, 12000);`);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: pkg, version, bin: { codex: "cli.js" }, scripts }));
    writeFileSync(join(dir, "cli.js"), "#!/usr/bin/env node\nconsole.log('codex-cli " + version + "');\n", { mode: 0o755 });
    const [pack] = JSON.parse(execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--offline"], { cwd: dir, env }));
    const archive = join(dir, pack.filename);
    const data = readFileSync(archive);
    const tarball = "https://registry.npmjs.org/@openai/codex/-/" + pack.filename;
    metadata.versions[version] = { name: pkg, version, dist: { tarball, integrity: "sha512-" + createHash("sha512").update(data).digest("base64") } };
    bytes.set(tarball, data);
    if (version === "0.170.0") execFileSync("npm", ["install", "-g", "--offline", "--prefix", prefix, "--no-audit", archive], { env });
  }
  const config = { codex_command: join(prefix, "bin", "codex") };
  const channel = createProviderUpdateChannel({ config: () => config, env, fallbackDirectories: [],
    fetchSource: async url => bytes.has(url) ? new Response(bytes.get(url)) : Response.json(metadata),
    // P741: the signed Cloud list approves 0.171.0.
    approvedList: async () => ({ list: { providers: { codex: ["0.171.0"] } } }) });
  const manager = new SessionManager({ userLoginShellPath: readyUserLoginShellPath() });
  const agent = join(root, "agent");
  mkdirSync(join(agent, ".oysterun"), { recursive: true });
  writeProviderModelParams({ provider_models: { codex: { models: [
    { id: "p713-model", reasoningEffortOptions: ["high"], defaultReasoningEffort: "high" },
  ] } } });
  const store = new SchedulerStore({ configDir: join(root, "scheduler") });
  t.after(() => store.close());
  const probes = [];
  const scheduler = new SchedulerService({
    store,
    withProviderRun: operation => manager.withSchedulerProviderRun(operation),
    getBrowserRootProjects: () => [{ project_id: "agent", agent_folder: agent }],
    getProviderInstallation: () => {
      probes.push(existsSync(config.codex_command));
      return { state: probes.at(-1) ? "installed" : "not_installed" };
    },
  });
  const { schedule } = scheduler.createHostScheduleForDashboard({
    targetBinding: { kind: "setup_snapshot", agent_id: "agent", setup_snapshot: {
      provider: "codex", agent_folder: agent, cwd: agent, model: "p713-model",
      reasoning_effort: "high", approval_policy: "never",
    } },
    agentId: "agent", prompt: "Read installed version", enabled: true,
    rule: { type: "daily", time: "09:00" },
  });
  const service = new WeeklyProviderUpdates({ directory: join(root, "weekly"), channel,
    ids: ["codex"], now: () => new Date(2026, 10, 30, 9), withIdleSessions: op => manager.withIdleProviderSessions(op) });
  await service.tick();
  assert.equal(service.view().rows[0].status, "available", JSON.stringify(service.view()));
  const update = () => service.decide({ batch: service.view().batch, action: "update", id: "codex" });
  const entered = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const manual = scheduler.runHostScheduleTestForDashboard({
    scheduleId: schedule.id,
    dispatcher: { dispatchHostScheduleDirect: async () => {
      entered.resolve();
      await finish.promise;
      return { ok: true, provider: "codex" };
    } },
  });
  await entered.promise;
  try {
    update();
    await service.tail;
    assert.equal(service.view().rows[0].status, "busy");
    assert.equal(existsSync(preinstallStarted), false);
  } finally {
    finish.resolve();
    await manual;
  }
  update();
  const deadline = Date.now() + 30000;
  while (!existsSync(preinstallStarted)) {
    assert.ok(Date.now() < deadline, "npm must reach its preinstall script");
    await delay(50);
  }
  assert.equal(existsSync(config.codex_command), false, "npm removed the old executable");
  const versions = [];
  const due = scheduler.drainDueSchedules({
    now: schedule.next_run_at,
    dispatcher: { dispatchHostScheduleDirect: async () => {
      versions.push(execFileSync(config.codex_command, ["--version"], { env, encoding: "utf8" }).trim());
      return { ok: true, provider: "codex" };
    } },
  });
  await delay(100);
  assert.deepEqual(probes, [], "installation preflight must wait too");
  assert.equal((await due).dispatched_count, 1);
  assert.deepEqual(probes, [true]);
  assert.deepEqual(versions, ["codex-cli 0.171.0"]);
  await service.tail;
  assert.equal(service.view().rows[0].status, "updated", JSON.stringify(service.view()));
  assert.equal((await channel.inspect("codex")).status, "current");
  metadata.versions["0.172.0"] = {};
  assert.equal((await channel.inspect("codex")).status, "unapproved");
  // Recreate npm's non-empty retirement directory and the broken executable
  // seen on Linux after the Host and npm were terminated as a process group.
  const row = service.current().rows[0];
  row.staging = channel.unusedStaging(row);
  row.stagingKey = randomUUID();
  const retired = row.staging.find(path => path.includes("/@openai/"));
  renameSync(row.binding.root, retired);
  mkdirSync(row.binding.root);
  assert.equal(existsSync(row.binding.command), false);
  const scratch = mkdtempSync(join(service.directory, "packages-"));
  row.packages = scratch.split("/").pop();
  writeFileSync(join(scratch, "previous.tgz"), bytes.get(row.previous.tarball));
  row.status = "updating";
  service.save();
  const restarted = new WeeklyProviderUpdates({ directory: service.directory, channel, ids: ["codex"],
    now: service.now, withIdleSessions: service.withIdleSessions });
  await restarted.tick();
  assert.equal(restarted.view().rows[0].status, "restored");
  assert.equal(await channel.readInstalled(row), "0.170.0");
  for (const path of [scratch, retired, retired + ".oysterun-" + row.stagingKey]) assert.equal(existsSync(path), false);
  console.log("Scratch npm prefix verified: Codex fixture 0.170.0 -> 0.171.0; newer 0.172.0 awaits review.");
});


test("a new version and a failed rollback never consume another row's consent", async t => {
  const { service, ops, act, state, installs } = fixture(t);
  await service.tick();
  const first = service.view().batch;
  const inspect = ops.inspect;
  ops.inspect = async id => {
    const row = await inspect(id);
    return id === "codex" ? { ...row, latest: "1.0.2" } : row;
  };
  ops.install = async () => { throw Error("fixture installer unavailable"); };
  act("update", "claude"); act("update", "codex"); await service.tail;
  assert.deepEqual(service.view().rows.map(r => r.status), ["restore_failed", "changed"]);
  assert.deepEqual(installs, []);
  state.date = new Date(2026, 11, 7, 8);
  await service.tick();
  assert.notEqual(service.view().batch, first);
  assert.throws(() => service.decide({ batch: first, action: "close" }));
  assert.deepEqual(service.view().rows.map(r => r.status), ["available", "available"]);
});

test("unavailable, disabled, source failure, current, unapproved and unknown installation channels stay report-only", async t => {
  const root = folder(t);
  const command = join(root, "codex");
  const config = { codex_command: command, provider_command_intent: { codex: "disabled" } };
  let source;
  let approved = { list: { providers: { codex: ["0.171.0"] } } };
  const channel = createProviderUpdateChannel({ env: { ...process.env, PATH: root }, config: () => config,
    fallbackDirectories: [], fetchSource: async () => ({ json: async () => source }), approvedList: async () => approved });
  assert.equal((await channel.inspect("codex")).status, "disabled");
  delete config.codex_command;
  config.provider_command_intent.codex = "auto";
  assert.equal((await channel.inspect("codex")).status, "not_installed");
  writeFileSync(command, "#!/bin/sh\necho 'codex-cli 0.170.0'\n", { mode: 0o755 });
  assert.equal((await channel.inspect("codex")).status, "check_failed");
  source = { versions: { "0.170.0": {} } };
  assert.equal((await channel.inspect("codex")).status, "current");
  source.versions["0.171.0"] = {};
  assert.equal((await channel.inspect("codex")).status, "report_only");
  source.versions["0.180.0"] = {};
  // P741: the newest approved version still applies when the official latest is newer.
  assert.deepEqual(await channel.inspect("codex").then(r => [r.status, r.latest, r.official_latest]),
    ["report_only", "0.171.0", "0.180.0"]);
  approved = { list: { providers: {} } };
  assert.deepEqual(await channel.inspect("codex").then(r => [r.status, r.reason]),
    ["unapproved", "Awaiting compatibility review"]);
  approved = { list: null };
  assert.deepEqual(await channel.inspect("codex").then(r => [r.status, r.reason]),
    ["unapproved", "Compatibility list unavailable"]);
});

test("accepted operation finishing in the following week cannot authorize the new week's row", async t => {
  const { service, ops, act, state, installs } = fixture(t);
  await service.tick();
  let started, finish;
  const entered = new Promise(resolve => { started = resolve; });
  const pause = new Promise(resolve => { finish = resolve; });
  const install = ops.install;
  ops.install = async (...args) => { started(); await pause; await install(...args); };
  act("update", "codex");
  await entered;
  act("close");
  state.date = new Date(2026, 11, 7, 8);
  await service.tick();
  act("update", "codex");
  finish(); await service.tail;
  assert.deepEqual(installs, [["codex", "1.0.1"]]);
  assert.deepEqual(service.reports.map(r => r.rows[1].status), ["updated", "changed"]);
});

test("one Oysterun Mail per completed week, including quiet weeks and recovery after a Mail commit", async t => {
  const { options, ops, state } = fixture(t);
  const store = new MailStore({ configDir: options.directory });
  t.after(() => store.close());
  const inbox = () => store.listMailItems({});
  let failAfterCommit = true;
  options.sendReport = report => {
    store.createMailItem(weeklyProviderMail(report));
    if (failAfterCommit) {
      failAfterCommit = false;
      throw Error("simulated interruption after commit");
    }
  };
  let service = new WeeklyProviderUpdates(options);
  await service.tick();
  assert.equal(inbox().length, 0);
  const decide = (id, action) => service.decide({ batch: service.view().batch, id, action });
  state.idle = false;
  decide("codex", "update");
  await service.tail;
  assert.equal(service.view().rows[1].status, "busy");
  decide("claude", "skip");
  assert.equal(inbox().length, 0);
  state.idle = true;
  decide("codex", "update");
  assert.equal(inbox().length, 0, "wait for the final install outcome");
  await service.tail;
  assert.equal(inbox().length, 1);
  const mail = store.getMailItem(inbox()[0].id);
  assert.equal(mail.source_type, "system");
  assert.equal(mail.source_name, "Oysterun");
  assert.equal(mail.severity, "info");
  assert.equal(mail.session_id, "");
  assert.equal(mail.schedule_id, "");
  assert.deepEqual(mail.links, []);
  assert.doesNotMatch(mail.body_html, /<a\b|<button\b/);
  assert.match(mail.title, /1 skipped/);
  assert.match(mail.title, /1 updated/);
  assert.match(mail.body_html, /<td>codex<\/td><td>1.0.0<\/td><td>1.0.1<\/td><td>Updated<\/td>/);
  service = new WeeklyProviderUpdates(options);
  await service.tick();
  assert.equal(inbox().length, 1, "a restart between Mail and journal commits must not duplicate it");
  state.date = new Date(2026, 11, 7, 8);
  ops.inspect = async id => ({ id, name: id, installed: "1.0.1", status: "current" });
  await service.tick();
  await service.tick();
  assert.equal(inbox().length, 2);
  assert.ok(inbox().some(item => item.title === "Weekly provider check: all up to date"));
  state.date = new Date(2026, 11, 14, 8);
  ops.inspect = async id => ({ id, name: id, status: "check_failed", reason: "Source <unavailable>" });
  await service.tick();
  const warning = inbox().find(item => item.severity === "warning");
  assert.ok(warning);
  assert.match(store.getMailItem(warning.id).body_html, /Source &lt;unavailable&gt;/);
  assert.equal(inbox().length, 3);
});
