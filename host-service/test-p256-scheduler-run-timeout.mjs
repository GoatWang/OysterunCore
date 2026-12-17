// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { FETCH_ROUTE } from "./cli-test-route.mjs";
// P558: schedules run in the Host time zone; these fixtures use UTC, so the Host runs in UTC.
process.env.TZ = "UTC";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { dispatchProductCommand } from "./cli/product-cli.mjs";
import { runSchedulerDirectProviderCommand } from "./scheduler-direct-provider-runner.mjs";
import {
  DEFAULT_SCHEDULER_RUN_TIMEOUT_SECONDS,
  parseSchedulerRunTimeoutDuration,
  resolveSchedulerRunTimeout,
} from "./scheduler-run-timeout-policy.mjs";
import { SchedulerService } from "./scheduler-service.mjs";
import { SchedulerStore } from "./scheduler-store.mjs";
import { writeProviderModelParams } from "./provider-model-params.mjs";

// A discovered catalog is required by P370; these tests exercise Scheduler behavior.
writeProviderModelParams({
  provider_models: {
    codex: {
      models: [{ id: "gpt-5.5", reasoningEffortOptions: ["low", "high"], defaultReasoningEffort: "low" }],
    },
  },
});

function setupTarget(agentFolder) {
  return {
    kind: "setup_snapshot",
    agent_id: "p256-agent",
    setup_snapshot: {
      provider: "codex",
      model: "gpt-5.5",
      reasoning_effort: "high",
      approval_policy: "never",
      agent_folder: agentFolder,
      cwd: agentFolder,
    },
  };
}

function response(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(data);
    },
  };
}

function fakeChild({ completeAfterMs = null } = {}) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kills = [];
  child.kill = (signal) => {
    child.kills.push(signal);
    queueMicrotask(() => child.emit("close", null, signal));
    return true;
  };
  if (Number.isFinite(completeAfterMs)) {
    setTimeout(() => child.emit("close", 0, null), completeAfterMs);
  }
  return child;
}

test("shared finite policy defaults missing values and rejects unlimited/invalid bounds", () => {
  assert.deepEqual(resolveSchedulerRunTimeout(undefined, { present: false }), {
    seconds: 3600,
    source: "default_missing",
    explicit: false,
  });
  assert.equal(DEFAULT_SCHEDULER_RUN_TIMEOUT_SECONDS, 3600);
  for (const [token, seconds] of [
    ["15m", 900],
    ["30m", 1800],
    ["60m", 3600],
    ["2h", 7200],
    ["4h", 14400],
    ["24h", 86400],
    ["1m", 60],
  ]) {
    assert.equal(parseSchedulerRunTimeoutDuration(token), seconds);
  }
  for (const token of ["unlimited", "none", "0m", "-1m", "1.5h", "25h", "wat"]) {
    assert.throws(() => parseSchedulerRunTimeoutDuration(token));
  }
  for (const value of [null, 0, -1, 59, 60.5, 86401, "3600"]) {
    assert.throws(() => resolveSchedulerRunTimeout(value, { present: true }));
  }
});

test("portable create stores the 60-minute default, explicit values round-trip, and update omission preserves", () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p256-portable-"));
  const agentFolder = join(root, "agent");
  mkdirSync(join(agentFolder, ".oysterun"), { recursive: true });
  const store = new SchedulerStore({ configDir: join(root, "runtime") });
  const service = new SchedulerService({
    store,
    getBrowserRootProjects: () => [
      { project_id: "agent", agent_folder: agentFolder },
    ],
    getBrowserRootMutationProjects: () => [
      { project_id: "agent", agent_folder: agentFolder },
    ],
  });
  try {
    const created = service.createHostScheduleForDashboard({
      targetBinding: setupTarget(agentFolder),
      agentId: "p256-agent",
      prompt: "P256 timeout contract",
      rule: { type: "daily", time: "09:00", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    });
    assert.equal(created.schedule.run_timeout_seconds, 3600);
    assert.equal(created.schedule.run_timeout_source, "default");
    let portable = JSON.parse(
      readFileSync(join(agentFolder, ".oysterun", "schedulers.json"), "utf8")
    );
    assert.equal(portable.schedulers[0].run_timeout_seconds, 3600);
    assert.equal(portable.schedulers[0].run_timeout_source, "default");

    for (const seconds of [900, 1800, 3600, 7200, 14400, 5460]) {
      const roundTrip = service.updateHostScheduleForDashboard({
        scheduleId: created.schedule.id,
        runTimeoutSeconds: seconds,
      });
      assert.equal(roundTrip.schedule.run_timeout_seconds, seconds);
      assert.equal(roundTrip.schedule.run_timeout_source, "explicit");
    }

    const explicit = service.updateHostScheduleForDashboard({
      scheduleId: created.schedule.id,
      runTimeoutSeconds: 7200,
    });
    assert.equal(explicit.schedule.run_timeout_seconds, 7200);
    assert.equal(explicit.schedule.run_timeout_source, "explicit");
    const omitted = service.updateHostScheduleForDashboard({
      scheduleId: created.schedule.id,
      prompt: "P256 omission preserves",
    });
    assert.equal(omitted.schedule.run_timeout_seconds, 7200);
    assert.equal(omitted.schedule.run_timeout_source, "explicit");
    assert.throws(
      () =>
        service.updateHostScheduleForDashboard({
          scheduleId: created.schedule.id,
          runTimeoutSeconds: null,
        }),
      /whole number/
    );
    assert.equal(
      service.getHostScheduleForDashboard(created.schedule.id)
        .run_timeout_seconds,
      7200
    );

    portable = JSON.parse(
      readFileSync(join(agentFolder, ".oysterun", "schedulers.json"), "utf8")
    );
    delete portable.schedulers[0].run_timeout_seconds;
    delete portable.schedulers[0].run_timeout_source;
    writeFileSync(
      join(agentFolder, ".oysterun", "schedulers.json"),
      `${JSON.stringify(portable, null, 2)}\n`
    );
    const reloadedService = new SchedulerService({
      store,
      getBrowserRootProjects: () => [
        { project_id: "agent", agent_folder: agentFolder },
      ],
      getBrowserRootMutationProjects: () => [
        { project_id: "agent", agent_folder: agentFolder },
      ],
    });
    const legacy = reloadedService.listHostSchedulesForDashboard()[0];
    assert.equal(legacy.run_timeout_seconds, 3600);
    assert.equal(legacy.run_timeout_source, "default_missing");
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI create/update sends typed finite duration and omission sends no mutation", async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    return response({ status: "ok" });
  };
  const env = {
    OYSTERUN_HOST_ORIGIN: "http://127.0.0.1:4999",
    OYSTERUN_DASHBOARD_TOKEN: "test-token",
  };
  await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "scheduler",
    action: "create",
    rest: [],
    options: {
      title: "P256 CLI",
      prompt: "P256 CLI",
      runTimeout: "2h",
      targetKind: "setup_snapshot",
      setupSnapshot: JSON.stringify({ provider: "codex" }),
    },
    env,
    fetchFn,
  });
  assert.equal(calls[0].body.run_timeout_seconds, 7200);
  await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "scheduler",
    action: "update",
    rest: [],
    options: { scheduleId: "p256-schedule", prompt: "text only" },
    env,
    fetchFn,
  });
  assert.equal("run_timeout_seconds" in calls[1].body, false);
  await assert.rejects(
    dispatchProductCommand({ transport: FETCH_ROUTE,
      module: "scheduler",
      action: "update",
      rest: [],
      options: { scheduleId: "p256-schedule", runTimeout: "unlimited" },
      env,
      fetchFn,
    }),
    /must be finite/
  );
  assert.equal(calls.length, 2);
});

test("React Scheduler UI exposes finite presets and a bounded custom input", () => {
  const surface = readFileSync(
    new URL(
      "../dev/client/web-chat/src/oysterun/surfaces/scheduler/SchedulerSurface.tsx",
      import.meta.url
    ),
    "utf8"
  );
  const styles = readFileSync(
    new URL("../dev/client/web/src/styles.css", import.meta.url),
    "utf8"
  );
  assert.match(surface, /\[900, '15 minutes'\]/);
  assert.match(surface, /\[1800, '30 minutes'\]/);
  assert.match(surface, /\[3600, '60 minutes \(default\)'\]/);
  assert.match(surface, /\[7200, '2 hours'\]/);
  assert.match(surface, /\[14400, '4 hours'\]/);
  assert.match(surface, /<option value="custom">Custom<\/option>/);
  assert.match(surface, /min=\{1\}/);
  assert.match(surface, /data-scheduler-field="run_timeout_custom_unit"/);
  assert.match(surface, /<option value="hours">Hours<\/option>/);
  assert.match(surface, /Maximum run time must be a whole duration from 1 minute through 24 hours/);
  assert.doesNotMatch(surface, /No time limit/);
  assert.match(styles, /\.scheduler-timeout-custom/);
  assert.match(styles, /@media \(max-width: 599px\), \(max-height: 479px\)/);
  assert.match(styles, /grid-template-columns: minmax\(0, 1fr\)/);
});

test("identical direct-runner boundary times out shorter value with cleanup and crosses it with longer value", async () => {
  const hold = setInterval(() => {}, 1000);
  try {
    const shortChild = fakeChild();
    const short = await runSchedulerDirectProviderCommand({
      runtime: { provider: "codex" },
      cwd: process.cwd(),
      prompt: "never completes",
      timeoutMs: 20,
      gracefulExitMs: 50,
      forcedExitMs: 50,
      spawnFn: () => shortChild,
    });
    assert.equal(short.signal, "timeout");
    assert.equal(short.error_summary, "scheduler_provider_run_timed_out");
    assert.equal(short.provider_process_exited, true);
    assert.deepEqual(shortChild.kills, ["SIGTERM"]);

    const longChild = fakeChild({ completeAfterMs: 45 });
    const long = await runSchedulerDirectProviderCommand({
      runtime: { provider: "codex" },
      cwd: process.cwd(),
      prompt: "crosses former boundary",
      timeoutMs: 100,
      gracefulExitMs: 50,
      forcedExitMs: 50,
      spawnFn: () => longChild,
    });
    assert.equal(long.ok, true);
    assert.equal(long.provider_process_exited, true);
    assert.deepEqual(longChild.kills, []);
  } finally {
    clearInterval(hold);
  }
});

test("Scheduler records a truthful timed_out terminal run", async () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p256-timed-out-"));
  const agentFolder = join(root, "agent");
  mkdirSync(join(agentFolder, ".oysterun"), { recursive: true });
  const store = new SchedulerStore({ configDir: join(root, "runtime") });
  const service = new SchedulerService({
    store,
    getBrowserRootProjects: () => [
      { project_id: "agent", agent_folder: agentFolder },
    ],
    getBrowserRootMutationProjects: () => [
      { project_id: "agent", agent_folder: agentFolder },
    ],
  });
  try {
    const created = service.createHostScheduleForDashboard({
      targetBinding: setupTarget(agentFolder),
      agentId: "p256-agent",
      prompt: "P256 runtime timeout",
      rule: { type: "daily", time: "09:00", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
      runTimeoutSeconds: 900,
    });
    const result = await service.runHostScheduleTestForDashboard({
      scheduleId: created.schedule.id,
      dispatcher: {
        async dispatchHostScheduleDirect({ schedule }) {
          assert.equal(schedule.run_timeout_seconds, 900);
          return {
            ok: false,
            provider: "codex",
            signal: "timeout",
            error_summary: "scheduler_provider_run_timed_out",
            log_summary: "provider reached finite boundary",
            provider_process_exited: true,
          };
        },
      },
    });
    assert.equal(result.status, "test_run_timed_out");
    assert.equal(result.run.status, "timed_out");
    const runs = service.listHostScheduleRunsForDashboard(created.schedule.id);
    assert.equal(runs[0].status, "timed_out");
    assert.equal(runs[0].outcome, "timed_out");
    assert.equal(runs[0].run_timeout_seconds, 900);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
