// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
// P558 (found in P538 verification): 'oysterun scheduler create --timezone UTC'
// made a schedule that runs in the Host's own time zone (Asia/Taipei). The
// create path stores UTC; the P031 Browser Root reconciliation then rewrites it.
// Assistant decision (option A): schedules run in the Host's time zone (P031);
// a requested time zone other than the Host's is refused with a plain reason,
// the Host's own zone or none is accepted, and nothing changes silently.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeProviderModelParams } from "../host-service/provider-model-params.mjs";

const HOST_TIMEZONE = "Asia/Taipei";
const NOW = "2026-11-14T00:00:00.000Z";

// The create path checks the provider's model list; seed a private one.
const MODEL_CONFIG_DIR = mkdtempSync(join(tmpdir(), "oysterun-p558-models-"));
process.env.OYSTERUN_CONFIG_DIR = MODEL_CONFIG_DIR;
writeProviderModelParams({
  provider_models: {
    codex: { source: "app_server_model_list", refreshed_at: NOW, models: [{ id: "gpt-5.5", reasoningEffortOptions: ["low", "high"], defaultReasoningEffort: "low" }] },
  },
}, { configDir: MODEL_CONFIG_DIR });
const { SchedulerService } = await import("../host-service/scheduler-service.mjs");
const { SchedulerStore } = await import("../host-service/scheduler-store.mjs");
// The Host's system time zone for this test, whatever machine runs it.
process.env.TZ = HOST_TIMEZONE;

function setup(t) {
  const workspace = mkdtempSync(join(tmpdir(), "oysterun-p558-"));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const folder = join(workspace, "BrowserRoot", "agent-a");
  mkdirSync(join(folder, ".oysterun"), { recursive: true });
  writeFileSync(join(folder, ".oysterun", "config.json"), "{}\n");
  const agentFolder = realpathSync(folder);
  let generation = 0;
  const scheduler = new SchedulerService({
    store: new SchedulerStore({ configDir: join(workspace, "host-config"), clock: () => new Date(NOW) }),
    clock: () => new Date(NOW),
    getBrowserRootProjects: () => [{ project_id: "agent-a", agent_folder: agentFolder }],
    getProjectIndexGeneration: () => generation,
  });
  // The body the CLI sends for '--frequency daily --time 13:00 [--timezone <zone>]'.
  const create = (prompt, timezone) => scheduler.createHostScheduleForDashboard({
    targetBinding: {
      kind: "setup_snapshot",
      agent_id: "agent-a",
      setup_snapshot: {
        provider: "codex", model: "gpt-5.5", reasoning_effort: "high", approval_policy: "never",
        agent_folder: agentFolder, cwd: agentFolder,
      },
    },
    agentId: "agent-a",
    prompt,
    rule: { type: "daily", time: "13:00", ...(timezone ? { timezone } : {}) },
    timezone: timezone || "",
  });
  const reconcile = () => {
    generation += 1;
    scheduler.reconcileBrowserRootPortableSchedulesForGeneration({ generation, refreshReason: "p558-test", hostTimezone: HOST_TIMEZONE });
  };
  const stored = (prompt) => JSON.parse(readFileSync(join(agentFolder, ".oysterun", "schedulers.json"), "utf8"))
    .schedulers.find((schedule) => schedule.command_text === prompt);
  return { scheduler, create, reconcile, stored, agentFolder };
}

test.after(() => rmSync(MODEL_CONFIG_DIR, { recursive: true, force: true }));

test("P558 --timezone UTC on a Host in Asia/Taipei is refused with the plain reason", (t) => {
  const { create, agentFolder } = setup(t);
  assert.throws(() => create("p558 utc", "UTC"), /Schedules run in this Host's time zone, Asia\/Taipei/);
  assert.throws(() => create("p558 utc", "utc"), /Schedules run in this Host's time zone/);
  assert.throws(() => readFileSync(join(agentFolder, ".oysterun", "schedulers.json"), "utf8"), /ENOENT/,
    "nothing is saved");
});

test("P558 the Host's own zone or no zone is accepted and stays the Host's", (t) => {
  const { create, reconcile, stored } = setup(t);
  assert.equal(create("p558 same", HOST_TIMEZONE).status, "created");
  assert.equal(create("p558 none").status, "created");
  reconcile();
  for (const prompt of ["p558 same", "p558 none"]) {
    assert.equal(stored(prompt).schedule_rule.timezone, HOST_TIMEZONE, prompt);
    assert.equal(stored(prompt).timezone, HOST_TIMEZONE, prompt);
  }
});

test("P558 changing a schedule to another zone is refused and leaves it unchanged", (t) => {
  const { scheduler, create, stored } = setup(t);
  const id = create("p558 edit", HOST_TIMEZONE).schedule.id;
  assert.throws(() => scheduler.updateHostScheduleForDashboard({ scheduleId: id, timezone: "UTC" }), /Schedules run in this Host's time zone/);
  assert.throws(() => scheduler.updateHostScheduleForDashboard({ scheduleId: id, rule: { type: "daily", time: "14:00", timezone: "UTC" } }), /Schedules run in this Host's time zone/);
  assert.equal(stored("p558 edit").schedule_rule.time, "13:00");
  assert.equal(stored("p558 edit").schedule_rule.timezone, HOST_TIMEZONE);
});

test("P558 an unknown time zone name is refused", (t) => {
  const { create } = setup(t);
  assert.throws(() => create("p558 bad", "Mars/Base"), /Unsupported time zone Mars\/Base/);
});
