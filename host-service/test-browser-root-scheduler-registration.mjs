// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P558: schedules run in the Host time zone; these fixtures use UTC, so the Host runs in UTC.
process.env.TZ = "UTC";
import { writeProviderModelParams } from "./provider-model-params.mjs";

// A discovered catalog is required by P370; these tests exercise Scheduler behavior.
writeProviderModelParams({
  provider_models: {
    codex: {
      models: [{ id: "gpt-5.5", reasoningEffortOptions: ["low", "high"], defaultReasoningEffort: "low" }],
    },
  },
});

import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BrowserRootProjectIndex } from "./browser-root-project-index.mjs";
import {
  PortableSchedulerDefinitionStore,
  normalizePortableSetupSnapshot,
} from "./portable-scheduler-definitions.mjs";
import { SchedulerService } from "./scheduler-service.mjs";
import { SchedulerStore } from "./scheduler-store.mjs";

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

const setupWithUnreadObsoleteColumns = {
  provider: "codex",
  model: "gpt-5.5",
  reasoning_effort: "high",
  approval_policy: "never",
};
for (const obsoleteKey of ["agent_folder", "cwd"]) {
  Object.defineProperty(setupWithUnreadObsoleteColumns, obsoleteKey, {
    enumerable: true,
    get() {
      throw new Error(`obsolete portable column was read: ${obsoleteKey}`);
    },
  });
}
assert.deepEqual(normalizePortableSetupSnapshot(setupWithUnreadObsoleteColumns), {
  provider: "codex",
  model: "gpt-5.5",
  reasoning_effort: "high",
  approval_policy: "never",
});

function schedule({
  id,
  enabled,
  obsoleteFolderColumns = null,
  obsoleteIdentityColumns = null,
}) {
  const setupSnapshot = {
    provider: "codex",
    model: "gpt-5.5",
    reasoning_effort: "high",
    approval_policy: "never",
  };
  if (obsoleteFolderColumns) {
    setupSnapshot.agent_folder = obsoleteFolderColumns.agent_folder;
    setupSnapshot.cwd = obsoleteFolderColumns.cwd;
  }
  const definition = {
    id,
    command_text: `run ${id}`,
    enabled,
    status: enabled ? "active" : "paused",
    schedule_rule: {
      type: "daily",
      time: "12:00",
      timezone: "UTC",
    },
    setup_snapshot: setupSnapshot,
    metadata: {
      source: "test",
    },
  };
  if (obsoleteIdentityColumns) {
    definition.agent_id = obsoleteIdentityColumns.agent_id;
    definition.project_id = obsoleteIdentityColumns.project_id;
    definition.agent_folder = obsoleteIdentityColumns.agent_folder;
    definition.cwd = obsoleteIdentityColumns.cwd;
    definition.metadata.target_binding = {
      kind: "setup_snapshot",
      agent_id: obsoleteIdentityColumns.agent_id,
      setup_snapshot: { ...setupSnapshot },
    };
  }
  return definition;
}

const root = mkdtempSync(join(tmpdir(), "oysterun-p026-scheduler-"));
const projectFolder = join(root, "sample-agent");
const canonicalProjectFolder = realpathSync(root) + "/sample-agent";
const schedulerPath = join(projectFolder, ".oysterun", "schedulers.json");
mkdirSync(join(projectFolder, ".oysterun"), { recursive: true });
writeJson(join(projectFolder, ".oysterun", "config.json"), {});
writeJson(schedulerPath, {
  version: 1,
  schedulers: [
      schedule({ id: "enabled", enabled: true }),
      schedule({ id: "disabled", enabled: false }),
      schedule({
        id: "enabled-without-next-run",
        enabled: true,
      }),
  ],
});

const index = new BrowserRootProjectIndex({ resolveRoot: () => root });
index.refresh({ reason: "test" });
const runtimeStore = new SchedulerStore({
  configDir: join(root, "host-runtime"),
});
const store = new PortableSchedulerDefinitionStore({
  runtimeStore,
  getBrowserRootProjects: () =>
    index.listProjects({ includeConflicts: false }).map((project) => ({
      project_id: project.project_id,
      agent_folder: project.agent_folder,
    })),
  getProjectIndexGeneration: () => index.getLifecycleState().generation,
});

const rows = store.listSchedules();
assert.equal(existsSync(runtimeStore.getDbPath()), true);
assert.equal(rows.length, 3);
assert.equal(rows.find((row) => row.id === "enabled")?.status, "active");
assert.equal(rows.find((row) => row.id === "disabled")?.status, "paused");
assert.match(
  rows.find((row) => row.id === "enabled-without-next-run")?.next_run_at || "",
  /^\d{4}-\d{2}-\d{2}T/
);
assert.equal(
  store.updateSchedule("disabled", {
    enabled: true,
    status: "active",
  }).status,
  "active"
);
assert.equal(
  store.updateSchedule("disabled", {
    enabled: false,
    status: "paused",
  }).status,
  "paused"
);
store.listSchedules();
const portableBeforeDispatch = readFileSync(schedulerPath, "utf8");
store.recordScheduleDispatch("enabled", {
  triggeredAt: "2026-07-19T01:00:00.000Z",
  nextRunAt: "2026-07-20T12:00:00.000Z",
  dispatchedMessageId: "portable-dispatch-message",
  status: "active",
});
assert.equal(
  store.getSchedule("enabled").next_run_at,
  "2026-07-20T12:00:00.000Z"
);
assert.equal(readFileSync(schedulerPath, "utf8"), portableBeforeDispatch);
assert.equal(
  runtimeStore.getPortableScheduleRuntimeState({
    scheduleId: "enabled",
    agentFolder: canonicalProjectFolder,
  }).next_run_at,
  "2026-07-20T12:00:00.000Z"
);
for (const row of rows) {
  assert.equal(
    row.metadata.target_binding.setup_snapshot.agent_folder,
    canonicalProjectFolder
  );
  assert.equal(row.metadata.target_binding.setup_snapshot.cwd, canonicalProjectFolder);
  assert.equal(
    row.metadata.runtime_state_owner,
    "host_config_oysterun_sqlite_runtime"
  );
}

const collidingProjectFolder = join(root, "Sample Agent");
mkdirSync(join(collidingProjectFolder, ".oysterun"), { recursive: true });
writeJson(join(collidingProjectFolder, ".oysterun", "config.json"), {});
writeJson(join(collidingProjectFolder, ".oysterun", "schedulers.json"), {
  version: 1,
  schedulers: [
    schedule({
      id: "colliding-enabled",
      enabled: true,
    }),
  ],
});
index.refresh({ reason: "project_id_collision" });
assert.equal(
  index
    .listProjects()
    .filter((project) => project.project_id === "sample-agent")
    .every((project) => project.conflict === true),
  true
);
assert.deepEqual(
  store.listSchedules(),
  [],
  "Scheduler must register neither Browser Root folder for an ambiguous project ID"
);
rmSync(collidingProjectFolder, { recursive: true, force: true });
index.refresh({ reason: "project_id_collision_resolved" });
assert.equal(store.listSchedules().length, 3);

const externallyEdited = JSON.parse(readFileSync(schedulerPath, "utf8"));
externallyEdited.schedulers[0].enabled = false;
externallyEdited.schedulers[0].status = "paused";
writeJson(schedulerPath, externallyEdited);
assert.equal(store.getSchedule("enabled").status, "active");
index.refresh({ reason: "scheduler_file_changed" });
assert.equal(store.getSchedule("enabled").status, "paused");
externallyEdited.schedulers[0].enabled = true;
externallyEdited.schedulers[0].status = "active";
writeJson(schedulerPath, externallyEdited);
index.refresh({ reason: "scheduler_file_restored" });

store.writeDefinitionsForFolder(
  projectFolder,
  store.readDefinitionsForFolder(projectFolder)
);
const canonicalFile = readFileSync(schedulerPath, "utf8");
assert.equal(/"agent_folder"\s*:/.test(canonicalFile), false);
assert.equal(/"cwd"\s*:/.test(canonicalFile), false);
assert.equal(/"agent_id"\s*:/.test(canonicalFile), false);
assert.equal(/"project_id"\s*:/.test(canonicalFile), false);
assert.equal(/"next_run_at"\s*:/.test(canonicalFile), false);
assert.equal(/"status"\s*:/.test(canonicalFile), false);

writeJson(schedulerPath, {
  version: 1,
  schedulers: [
    schedule({
      id: "obsolete-folder-columns-ignored",
      enabled: true,
      obsoleteFolderColumns: {
        agent_folder: "__OYSTERUN_DEMO_AGENT_FOLDER__",
        cwd: join(root, "different-agent"),
      },
      obsoleteIdentityColumns: {
        agent_id: "wrong-agent-id",
        project_id: "wrong-project-id",
        agent_folder: "__OYSTERUN_DEMO_AGENT_FOLDER__",
        cwd: join(root, "different-agent"),
      },
    }),
  ],
});
index.refresh({ reason: "obsolete_folder_columns" });
const decoyFolderRow = store.listSchedules()[0];
assert.equal(decoyFolderRow.status, "active");
assert.equal(
  decoyFolderRow.metadata.portable_scheduler_validation_error,
  undefined
);
assert.equal(
  decoyFolderRow.metadata.target_binding.setup_snapshot.agent_folder,
  canonicalProjectFolder
);
assert.equal(
  decoyFolderRow.metadata.target_binding.setup_snapshot.cwd,
  canonicalProjectFolder
);
store.writeDefinitionsForFolder(
  projectFolder,
  store.readDefinitionsForFolder(projectFolder)
);
const canonicalizedDecoyFile = readFileSync(schedulerPath, "utf8");
assert.equal(/"agent_folder"\s*:/.test(canonicalizedDecoyFile), false);
assert.equal(/"cwd"\s*:/.test(canonicalizedDecoyFile), false);
assert.equal(/"agent_id"\s*:/.test(canonicalizedDecoyFile), false);
assert.equal(/"project_id"\s*:/.test(canonicalizedDecoyFile), false);
assert.equal(/"next_run_at"\s*:/.test(canonicalizedDecoyFile), false);
assert.equal(/"status"\s*:/.test(canonicalizedDecoyFile), false);

const schedulerService = new SchedulerService({
  store: runtimeStore,
  portableDefinitionStore: store,
});
const createdThroughRuntimeBoundary =
  schedulerService.createHostScheduleForDashboard({
    targetBinding: {
      kind: "setup_snapshot",
      agent_id: "sample-agent",
      setup_snapshot: {
        provider: "codex",
        model: "gpt-5.5",
        reasoning_effort: "high",
        approval_policy: "never",
        agent_folder: canonicalProjectFolder,
        cwd: canonicalProjectFolder,
      },
    },
    agentId: "sample-agent",
    prompt: "runtime boundary create",
    rule: {
      type: "daily",
      time: "13:00",
      timezone: "UTC",
    },
    timezone: "UTC",
  });
assert.equal(createdThroughRuntimeBoundary.status, "created");
assert.equal(
  createdThroughRuntimeBoundary.schedule.editable_target_binding.setup_snapshot
    .agent_folder,
  canonicalProjectFolder
);
const runtimeCreatedPortableFile = readFileSync(schedulerPath, "utf8");
assert.equal(/"agent_folder"\s*:/.test(runtimeCreatedPortableFile), false);
assert.equal(/"cwd"\s*:/.test(runtimeCreatedPortableFile), false);
assert.equal(/"agent_id"\s*:/.test(runtimeCreatedPortableFile), false);
assert.equal(/"project_id"\s*:/.test(runtimeCreatedPortableFile), false);
assert.equal(/"next_run_at"\s*:/.test(runtimeCreatedPortableFile), false);
assert.equal(/"status"\s*:/.test(runtimeCreatedPortableFile), false);

writeJson(schedulerPath, {
  version: 1,
  schedulers: [
    {
      ...schedule({
        id: "missing-model",
        enabled: true,
      }),
      setup_snapshot: {
        provider: "codex",
        reasoning_effort: "high",
        approval_policy: "never",
      },
    },
  ],
});
index.refresh({ reason: "invalid_definition" });
const missingModelRow = store.listSchedules()[0];
assert.equal(missingModelRow.status, "failed");
assert.match(
  missingModelRow.metadata.portable_scheduler_validation_error,
  /setup_snapshot\.model/
);

const movedFolder = `${root}-removed-project`;
renameSync(projectFolder, movedFolder);
index.refresh({ reason: "project_removed" });
assert.deepEqual(store.listSchedules(), []);

runtimeStore.close();
rmSync(root, { recursive: true, force: true });
rmSync(movedFolder, { recursive: true, force: true });
console.log("browser-root-scheduler-registration: ok");
