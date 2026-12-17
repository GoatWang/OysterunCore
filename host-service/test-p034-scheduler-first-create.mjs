// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P558: schedules run in the Host time zone; these fixtures use UTC, so the Host runs in UTC.
process.env.TZ = "UTC";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BrowserRootProjectIndex } from "./browser-root-project-index.mjs";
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

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function createProject(root, name) {
  const folder = join(root, name);
  writeJson(join(folder, ".oysterun", "config.json"), {});
  return realpathSync(folder);
}

function target(agentId, agentFolder) {
  return {
    kind: "setup_snapshot",
    agent_id: agentId,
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

function createInput({ agentId, agentFolder, prompt, time }) {
  return {
    targetBinding: target(agentId, agentFolder),
    agentId,
    prompt,
    rule: { type: "daily", time, timezone: "UTC" },
    timezone: "UTC",
    enabled: true,
  };
}

function errorCode(fn) {
  try {
    fn();
    return null;
  } catch (err) {
    return err?.code || err?.message || String(err);
  }
}

const root = mkdtempSync(join(tmpdir(), "oysterun-p034-first-create-"));
const outsideRoot = mkdtempSync(join(tmpdir(), "oysterun-p034-outside-"));
const index = new BrowserRootProjectIndex({ resolveRoot: () => root });
const runtimeStore = new SchedulerStore({
  configDir: join(root, "host-runtime"),
  clock: () => new Date("2026-07-24T04:00:00.000Z"),
});

const listReadProjects = () =>
  index
    .listProjects({ includeConflicts: false })
    .filter((project) => project.markers?.schedulers?.present === true)
    .map((project) => ({
      project_id: project.project_id,
      agent_folder: project.agent_folder,
    }));

const listMutationProjects = () =>
  index.listProjects({ includeConflicts: true });

const refreshProjects = ({ agentFolder }) => {
  const snapshot = index.refresh({
    reason: "p034_test_first_create",
    rebuildWatchers: false,
  });
  return snapshot.projects.some(
    (project) =>
      project.agent_folder === agentFolder &&
      project.conflict !== true &&
      project.markers?.schedulers?.present === true
  );
};

const service = new SchedulerService({
  store: runtimeStore,
  getBrowserRootProjects: listReadProjects,
  getBrowserRootMutationProjects: listMutationProjects,
  refreshBrowserRootProjects: refreshProjects,
  getProjectIndexGeneration: () => index.getLifecycleState().generation,
  clock: () => new Date("2026-07-24T04:00:00.000Z"),
});

try {
  const projectFolder = createProject(root, "first-create-agent");
  const schedulersPath = join(
    projectFolder,
    ".oysterun",
    "schedulers.json"
  );
  index.refresh({ reason: "p034_project_created", rebuildWatchers: false });

  assert.equal(existsSync(schedulersPath), false);
  assert.equal(listReadProjects().length, 0);
  assert.equal(listMutationProjects().length, 1);

  const first = service.createHostScheduleForDashboard(
    createInput({
      agentId: "first-create-agent",
      agentFolder: projectFolder,
      prompt: "P034 first schedule",
      time: "09:00",
    })
  );
  assert.equal(first.status, "created");
  assert.equal(first.portable_file_initialized, true);
  assert.equal(first.portable_project_index_reconciled, true);
  assert.equal(first.portable_project_index_reconciliation_error, null);
  assert.equal(existsSync(schedulersPath), true);
  assert.equal(listReadProjects().length, 1);

  const firstFile = JSON.parse(readFileSync(schedulersPath, "utf8"));
  assert.equal(firstFile.version, 1);
  assert.equal(firstFile.schedulers.length, 1);
  assert.equal(firstFile.schedulers[0].command_text, "P034 first schedule");
  assert.equal(
    service.listHostSchedulesForDashboard().some(
      (schedule) => schedule.id === first.schedule.id
    ),
    true,
    "first create must be immediately visible through the normal read index"
  );

  const second = service.createHostScheduleForDashboard(
    createInput({
      agentId: "first-create-agent",
      agentFolder: projectFolder,
      prompt: "P034 second schedule",
      time: "10:00",
    })
  );
  assert.equal(second.portable_file_initialized, false);
  assert.equal(
    JSON.parse(readFileSync(schedulersPath, "utf8")).schedulers.length,
    2
  );

  const concurrent = await Promise.all(
    [
      ["P034 concurrent A", "11:00"],
      ["P034 concurrent B", "12:00"],
    ].map(([prompt, time]) =>
      Promise.resolve().then(() =>
        service.createHostScheduleForDashboard(
          createInput({
            agentId: "first-create-agent",
            agentFolder: projectFolder,
            prompt,
            time,
          })
        )
      )
    )
  );
  assert.equal(concurrent.every((result) => result.status === "created"), true);
  const afterConcurrent = JSON.parse(readFileSync(schedulersPath, "utf8"));
  assert.equal(afterConcurrent.schedulers.length, 4);
  assert.deepEqual(
    new Set(afterConcurrent.schedulers.map((schedule) => schedule.command_text)),
    new Set([
      "P034 first schedule",
      "P034 second schedule",
      "P034 concurrent A",
      "P034 concurrent B",
    ])
  );

  const invalidFileFolder = createProject(root, "invalid-file-agent");
  const invalidFilePath = join(
    invalidFileFolder,
    ".oysterun",
    "schedulers.json"
  );
  writeFileSync(invalidFilePath, "{not-json\n");
  index.refresh({ reason: "p034_invalid_file", rebuildWatchers: false });
  const invalidFileBefore = readFileSync(invalidFilePath, "utf8");
  assert.equal(
    errorCode(() =>
      service.createHostScheduleForDashboard(
        createInput({
          agentId: "invalid-file-agent",
          agentFolder: invalidFileFolder,
          prompt: "must not overwrite invalid JSON",
          time: "13:00",
        })
      )
    ),
    "scheduler_portable_file_invalid"
  );
  assert.equal(readFileSync(invalidFilePath, "utf8"), invalidFileBefore);
  const invalidFileRow = service
    .listHostSchedulesForDashboard()
    .find(
      (schedule) =>
        schedule.editable_target_binding?.setup_snapshot?.agent_folder ===
        invalidFileFolder
    );
  assert.equal(invalidFileRow?.status, "failed");
  assert.match(
    invalidFileRow?.command_text || "",
    /Invalid portable scheduler definition/
  );

  const outsideFolder = createProject(outsideRoot, "outside-agent");
  assert.equal(
    errorCode(() =>
      service.createHostScheduleForDashboard(
        createInput({
          agentId: "outside-agent",
          agentFolder: outsideFolder,
          prompt: "outside root",
          time: "14:00",
        })
      )
    ),
    "scheduler_agent_folder_not_browser_root_project"
  );
  assert.equal(
    existsSync(join(outsideFolder, ".oysterun", "schedulers.json")),
    false
  );
  assert.equal(
    errorCode(() =>
      service.updateHostScheduleForDashboard({
        scheduleId: first.schedule.id,
        targetBinding: target("first-create-agent", outsideFolder),
        agentId: "first-create-agent",
        prompt: "P034 first schedule",
        rule: { type: "daily", time: "09:00", timezone: "UTC" },
        timezone: "UTC",
        enabled: true,
      })
    ),
    "scheduler_agent_folder_not_browser_root_project"
  );
  assert.equal(
    JSON.parse(readFileSync(schedulersPath, "utf8")).schedulers.length,
    4,
    "failed outside-root update must preserve existing definitions"
  );

  const collisionA = createProject(root, "Collision Agent");
  createProject(root, "collision-agent");
  index.refresh({ reason: "p034_collision", rebuildWatchers: false });
  assert.equal(
    errorCode(() =>
      service.createHostScheduleForDashboard(
        createInput({
          agentId: "collision-agent",
          agentFolder: collisionA,
          prompt: "collision",
          time: "15:00",
        })
      )
    ),
    "scheduler_browser_root_project_conflict"
  );
  assert.equal(
    existsSync(join(collisionA, ".oysterun", "schedulers.json")),
    false
  );

  const invalidProject = createProject(root, "invalid-project");
  writeFileSync(join(invalidProject, ".oysterun", "config.json"), "[]\n");
  index.refresh({ reason: "p034_invalid_project", rebuildWatchers: false });
  assert.equal(
    errorCode(() =>
      service.createHostScheduleForDashboard(
        createInput({
          agentId: "invalid-project",
          agentFolder: invalidProject,
          prompt: "invalid project",
          time: "16:00",
        })
      )
    ),
    "scheduler_browser_root_project_invalid"
  );

  const symlinkTarget = createProject(outsideRoot, "symlink-target");
  const symlinkProject = join(root, "symlink-project");
  symlinkSync(symlinkTarget, symlinkProject, "dir");
  index.refresh({ reason: "p034_symlink", rebuildWatchers: false });
  assert.equal(
    errorCode(() =>
      service.createHostScheduleForDashboard(
        createInput({
          agentId: "symlink-project",
          agentFolder: symlinkProject,
          prompt: "symlink project",
          time: "17:00",
        })
      )
    ),
    "scheduler_agent_folder_not_browser_root_project"
  );

  const deletedProject = createProject(root, "deleted-project");
  index.refresh({ reason: "p034_before_delete", rebuildWatchers: false });
  rmSync(deletedProject, { recursive: true, force: true });
  assert.equal(
    errorCode(() =>
      service.createHostScheduleForDashboard(
        createInput({
          agentId: "deleted-project",
          agentFolder: deletedProject,
          prompt: "deleted project",
          time: "18:00",
        })
      )
    ),
    "scheduler_browser_root_project_invalid"
  );

  console.log("p034-scheduler-first-create: ok");
} finally {
  runtimeStore.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(outsideRoot, { recursive: true, force: true });
}
