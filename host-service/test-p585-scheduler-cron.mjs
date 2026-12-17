// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  computeNextCronRunAt,
  computeNextScheduleRunAt,
  computeNextScheduleRuns,
  cronExpressionFromSimpleRule,
  formatScheduleRuleTitle,
  getHostSystemTimezone,
  matchSimpleRuleFromCron,
  normalizeScheduleRule,
  parseCronExpression,
} from "./scheduler-rule-model.mjs";
import {
  normalizePortableSchedulerDefinitionsToHostTimezone,
} from "./portable-scheduler-definitions.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));

test("P585: parseCronExpression parses standard 5-field syntax (*, ,, -, /, dow 7=Sun) and rejects invalid syntax", () => {
  const adv = parseCronExpression("*/30 9-18 * * 1-5");
  assert.equal(adv.expression, "*/30 9-18 * * 1-5");
  assert.deepEqual(adv.minutes, [0, 30]);
  assert.deepEqual(adv.hours, [9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
  assert.deepEqual(adv.daysOfWeek, [1, 2, 3, 4, 5]);

  const sun7 = parseCronExpression("15 8 * * 7,3");
  assert.deepEqual(sun7.daysOfWeek, [0, 3]);

  const steppedRange = parseCronExpression("5/20 2-10/4 * * *");
  assert.deepEqual(steppedRange.minutes, [5, 25, 45]);
  assert.deepEqual(steppedRange.hours, [2, 6, 10]);

  for (const bad of [
    "",
    "0 9 * *",
    "0 9 * * * *",
    "99 9 * * *",
    "0 24 * * *",
    "0 9 0 * *",
    "0 9 32 * *",
    "0 9 * 13 *",
    "0 9 * * 8",
    "*/0 9 * * *",
    "0 18-9 * * *",
    "0 9 * * mon",
  ]) {
    assert.throws(() => parseCronExpression(bad), `should reject "${bad}"`);
  }
});

test("P585: computeNextCronRunAt handles cross-day, cross-month, leap year Feb 29, OR dom/dow, and timezones", () => {
  // Cross-day in UTC
  assert.equal(
    computeNextCronRunAt("*/30 * * * *", {
      after: new Date("2026-12-14T23:45:00.000Z"),
      timezone: "UTC",
    }),
    "2026-12-15T00:00:00.000Z"
  );

  // Cross-month in Asia/Taipei (UTC+8): Jan 31 23:30 +08:00 -> Feb 1 09:00 +08:00 (01:00Z)
  assert.equal(
    computeNextCronRunAt("0 9 * * *", {
      after: new Date("2026-01-31T15:30:00.000Z"),
      timezone: "Asia/Taipei",
    }),
    "2026-02-01T01:00:00.000Z"
  );

  // Leap year Feb 29: after 2026-03-01 -> 2028-02-29 09:00 UTC
  assert.equal(
    computeNextCronRunAt("0 9 29 2 *", {
      after: new Date("2026-03-01T00:00:00.000Z"),
      timezone: "UTC",
    }),
    "2028-02-29T09:00:00.000Z"
  );

  // Impossible date Feb 31 -> throws
  assert.throws(
    () =>
      computeNextCronRunAt("0 9 31 2 *", {
        after: new Date("2026-01-01T00:00:00.000Z"),
        timezone: "UTC",
      }),
    /no valid upcoming run date/i
  );

  // Standard Cron OR semantics when both dom and dow are non-wildcard:
  // 2026-12-14 is Monday; 15th is Tuesday -> "0 9 15 * 1" hits Mon Dec 14 09:00 then Tue Dec 15 09:00
  const runs = computeNextScheduleRuns(
    { type: "cron", expression: "0 9 15 * 1", timezone: "UTC" },
    { after: new Date("2026-12-14T00:00:00.000Z"), count: 3 }
  );
  assert.deepEqual(runs, [
    "2026-12-14T09:00:00.000Z",
    "2026-12-15T09:00:00.000Z",
    "2026-12-21T09:00:00.000Z",
  ]);

  // America/New_York DST spring-forward (2026-03-08 02:00 jumps to 03:00 EDT = UTC-4)
  const nyRun = computeNextScheduleRunAt(
    { type: "cron", expression: "30 9 * * *", timezone: "America/New_York" },
    { after: new Date("2026-03-08T05:00:00.000Z") }
  );
  assert.equal(nyRun, "2026-03-08T13:30:00.000Z");
});

test("P585: 2-way simple <-> cron mapping and rule titles preserve multi-day weekly and advanced cron", () => {
  const mwf = normalizeScheduleRule({
    type: "weekly",
    weekdays: ["monday", "wednesday", "friday"],
    time: "09:00",
    timezone: "UTC",
  });
  assert.deepEqual(mwf.weekdays, [1, 3, 5]);
  assert.equal(cronExpressionFromSimpleRule(mwf), "0 9 * * 1,3,5");
  assert.deepEqual(matchSimpleRuleFromCron("0 9 * * 1,3,5"), {
    type: "weekly",
    weekdays: [1, 3, 5],
    time: "09:00",
  });
  assert.equal(formatScheduleRuleTitle(mwf), "Every Mon, Wed, Fri at 09:00 UTC");

  assert.equal(
    cronExpressionFromSimpleRule({ type: "daily", time: "21:15" }),
    "15 21 * * *"
  );
  assert.deepEqual(matchSimpleRuleFromCron("15 21 * * *"), {
    type: "daily",
    time: "21:15",
  });

  assert.equal(
    cronExpressionFromSimpleRule({ type: "monthly", day_of_month: 15, time: "08:05" }),
    "5 8 15 * *"
  );
  assert.deepEqual(matchSimpleRuleFromCron("5 8 15 * *"), {
    type: "monthly",
    day_of_month: 15,
    time: "08:05",
  });

  assert.equal(matchSimpleRuleFromCron("*/30 9-18 * * 1-5"), null);
  const cronRule = normalizeScheduleRule({
    type: "cron",
    expression: "*/30 9-18 * * 1-5",
    timezone: "UTC",
  });
  assert.equal(cronRule.type, "cron");
  assert.equal(cronRule.expression, "*/30 9-18 * * 1-5");
  assert.equal(formatScheduleRuleTitle(cronRule), "Cron */30 9-18 * * 1-5 UTC");
});

test("P585: portable .oysterun/schedulers.json preserves type: cron and multi-day weekly across timezone normalization", () => {
  const folder = mkdtempSync(join(tmpdir(), "p585-portable-"));
  try {
    mkdirSync(join(folder, ".oysterun"), { recursive: true });
    writeFileSync(
      join(folder, ".oysterun", "schedulers.json"),
      JSON.stringify({
        version: 1,
        schedulers: [
          {
            id: "sched-cron-1",
            title: "Workday half-hour",
            command_text: "check queue",
            enabled: true,
            timezone: "UTC",
            schedule_rule: {
              type: "cron",
              expression: "*/30 9-18 * * 1-5",
              timezone: "UTC",
              missed_run_policy: "skip_without_catch_up",
            },
            next_run_at: "2026-12-14T09:00:00.000Z",
            updated_at: "2026-12-13T00:00:00.000Z",
          },
          {
            id: "sched-weekly-mwf",
            title: "MWF standup",
            command_text: "standup",
            enabled: true,
            timezone: "UTC",
            schedule_rule: {
              type: "weekly",
              weekdays: [1, 3, 5],
              time: "09:00",
              timezone: "UTC",
              missed_run_policy: "skip_without_catch_up",
            },
            next_run_at: "2026-12-14T09:00:00.000Z",
            updated_at: "2026-12-13T00:00:00.000Z",
          },
        ],
      })
    );

    const result = normalizePortableSchedulerDefinitionsToHostTimezone(folder, {
      hostTimezone: "Asia/Taipei",
      now: "2026-12-14T00:00:00.000Z",
    });
    assert.equal(result.changed, true);
    const saved = JSON.parse(readFileSync(join(folder, ".oysterun", "schedulers.json"), "utf8"));
    assert.equal(saved.schedulers[0].schedule_rule.type, "cron");
    assert.equal(saved.schedulers[0].schedule_rule.expression, "*/30 9-18 * * 1-5");
    assert.equal(saved.schedulers[0].schedule_rule.timezone, "Asia/Taipei");
    assert.ok(saved.schedulers[0].next_run_at);
    assert.deepEqual(saved.schedulers[1].schedule_rule.weekdays, [1, 3, 5]);
    assert.equal(saved.schedulers[1].schedule_rule.timezone, "Asia/Taipei");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("P585 live Host HTTP & CLI: create/update cron and multi-day weekly schedules and reject invalid cron", async () => {
  const testRoot = mkdtempSync(join(tmpdir(), "p585-http-"));
  const configDir = join(testRoot, "config");
  const browseRoot = join(testRoot, "agents");
  const agentFolder = join(browseRoot, "p585-agent");
  mkdirSync(join(agentFolder, ".oysterun"), { recursive: true });
  const password = "p585-test-password";

  const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  const { writeConfig } = await import(`./config.mjs?p585=${Date.now()}`);
  const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p585=${Date.now()}`);
  writeConfig({
    dashboard_user: "admin",
    dashboard_password_hash: hashDashboardPassword(password),
    default_browse_path: browseRoot,
    device_id: "p585-http-host",
    device_token: ["p585", "http", "credential"].join("-"),
    cloud_registration_state: "registered",
    debug_fixture_provider_enabled: true,
  });
  if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
  else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;

  const port = await new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port: free } = s.address();
      s.close((err) => (err ? reject(err) : resolve(free)));
    });
  });
  assert.notEqual(port, 8802);
  const baseUrl = `http://127.0.0.1:${port}`;

  const childEnv = { ...process.env };
  for (const key of Object.keys(childEnv)) if (key.startsWith("OYSTERUN_")) delete childEnv[key];
  Object.assign(childEnv, {
    HOME: testRoot,
    CODEX_HOME: join(testRoot, ".codex"),
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_PORT: String(port),
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.db"),
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(configDir, "matrix", "media"),
    OYSTERUN_BOUNDARY_TEST: "1",
    OYSTERUN_REPO_ROOT: join(__dirname, ".."),
  });

  const logs = [];
  const host = spawn(process.execPath, ["server.mjs"], {
    cwd: __dirname,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  host.stdout.on("data", (c) => logs.push(c.toString()));
  host.stderr.on("data", (c) => logs.push(c.toString()));

  const api = async (path, { method = "GET", token = null, body = undefined } = {}) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };

  try {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if ((await fetch(`${baseUrl}/health`).catch(() => ({ ok: false }))).ok) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    const login = await api("/auth/login", { method: "POST", body: { username: "admin", password } });
    assert.equal(login.status, 200, logs.join(""));
    const token = login.body.token;
    const hostTz = getHostSystemTimezone();

    const { writeProviderModelParams } = await import("./provider-model-params.mjs");
    const savedConfigDir = process.env.OYSTERUN_CONFIG_DIR;
    process.env.OYSTERUN_CONFIG_DIR = configDir;
    writeProviderModelParams({
      provider_models: {
        codex: {
          models: [{ id: "gpt-5.5", reasoningEffortOptions: ["low"], defaultReasoningEffort: "low" }],
        },
      },
    });
    if (savedConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = savedConfigDir;

    const { dispatchProductCommand } = await import("./cli/product-cli.mjs");
    const setupSnapshot = {
      provider: "codex",
      model: "gpt-5.5",
      reasoning_effort: "low",
      approval_policy: "never",
      agent_folder: agentFolder,
      cwd: agentFolder,
    };

    // 1. Create advanced Cron schedule via HTTP
    const createdCron = await api("/scheduler/schedules", {
      method: "POST",
      token,
      body: {
        title: "Workday Cron",
        command_text: "check inbox",
        enabled: true,
        timezone: hostTz,
        rule: { type: "cron", expression: "*/30 9-18 * * 1-5", timezone: hostTz },
        target: {
          kind: "setup_snapshot",
          agent_id: "p585-agent",
          setup_snapshot: setupSnapshot,
        },
      },
    });
    assert.equal(createdCron.status, 201, JSON.stringify(createdCron.body));
    assert.equal(createdCron.body.schedule.editable_rule.type, "cron");
    assert.equal(createdCron.body.schedule.editable_rule.expression, "*/30 9-18 * * 1-5");
    assert.ok(createdCron.body.schedule.next_run_at);

    // 2. Patch to multi-day weekly via CLI `scheduler update`
    const schedId = createdCron.body.schedule.id;
    const cliEnv = { HOME: testRoot, OYSTERUN_CONFIG_DIR: configDir };
    const updatedWeekly = await dispatchProductCommand({
      module: "scheduler",
      action: "update",
      options: {
        host: baseUrl,
        token,
        id: schedId,
        frequency: "weekly",
        weekdays: "monday,wednesday,friday",
        time: "09:30",
      },
      env: cliEnv,
    });
    assert.equal(updatedWeekly.schedule.editable_rule.type, "weekly");
    assert.deepEqual(updatedWeekly.schedule.editable_rule.weekdays, [1, 3, 5]);
    assert.equal(updatedWeekly.schedule.editable_rule.time, "09:30");

    // 3. Patch back to cron via CLI `scheduler update --cron`
    const updatedCron = await dispatchProductCommand({
      module: "scheduler",
      action: "update",
      options: {
        host: baseUrl,
        token,
        id: schedId,
        cron: "15 8 * * 1-5",
      },
      env: cliEnv,
    });
    assert.equal(updatedCron.schedule.editable_rule.type, "cron");
    assert.equal(updatedCron.schedule.editable_rule.expression, "15 8 * * 1-5");

    // 4. Create new schedule directly via CLI `scheduler create --cron`
    const cliCreated = await dispatchProductCommand({
      module: "scheduler",
      action: "create",
      options: {
        host: baseUrl,
        token,
        title: "CLI Cron Task",
        prompt: "run cron check",
        cron: "0 */2 * * 1-5",
        targetKind: "setup_snapshot",
        agentId: "p585-agent",
        setupSnapshot: JSON.stringify(setupSnapshot),
      },
      env: cliEnv,
    });
    assert.equal(cliCreated.schedule.editable_rule.type, "cron");
    assert.equal(cliCreated.schedule.editable_rule.expression, "0 */2 * * 1-5");

    // 5. Reject invalid Cron expression
    const badCron = await api(`/scheduler/schedules/${encodeURIComponent(schedId)}`, {
      method: "PATCH",
      token,
      body: {
        cron: "99 9 * * *",
      },
    });
    assert.equal(badCron.status, 400);
  } finally {
    const exited = new Promise((resolve) => host.once("exit", resolve));
    host.kill("SIGTERM");
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5_000))]);
    if (host.exitCode === null) host.kill("SIGKILL");
    rmSync(testRoot, { recursive: true, force: true });
  }
});
