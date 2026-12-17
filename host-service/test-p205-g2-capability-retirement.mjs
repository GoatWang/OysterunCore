// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { writeProviderModelParams } from "./provider-model-params.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildRetiredCapabilitySettingResponse,
  findRetiredCapabilitySettingInput,
  preserveLegacyCapabilitySettingFields,
} from "./runtime-capability-retirement.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const sha = (value) => createHash("sha256").update(value).digest("hex");

function sliceBetween(source, startNeedle, endNeedle) {
  const start = source.indexOf(startNeedle);
  const end = source.indexOf(endNeedle, start + startNeedle.length);
  assert.ok(start >= 0, `missing start marker ${startNeedle}`);
  assert.ok(end > start, `missing end marker ${endNeedle}`);
  return source.slice(start, end);
}

test("G2 all retired input spellings return one deprecation result without mutation", () => {
  for (const key of ["runtime_capabilities", "runtimeCapabilities", "capabilities"]) {
    const body = { session_id: "session-1", [key]: { "mail:create": false } };
    const before = JSON.stringify(body);
    const found = findRetiredCapabilitySettingInput(body);
    assert.equal(found, key);
    assert.deepEqual(buildRetiredCapabilitySettingResponse(found), {
      error: "Product capability settings are retired",
      reason: "runtime_capabilities_deprecated",
      deprecated_input: key,
      capability_settings_mutated: false,
    });
    assert.equal(JSON.stringify(body), before);
  }
  assert.equal(
    findRetiredCapabilitySettingInput({ setup_snapshot: { runtimeCapabilities: {} } }),
    "runtimeCapabilities"
  );
});

test("G2 Session Setup, Profile, and Host Preferences contain no capability controls", () => {
  const markup = [
    "../dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx",
    "../dev/client/web-chat/src/oysterun/surfaces/profile/ProfileSurface.tsx",
    "../dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx",
  ].map((path) => readFileSync(join(here, path), "utf8")).join("\n");
  for (const marker of [
    "create-runtime-capabilities",
    "host-default-runtime-capabilities",
    "agent-profile-runtime-capabilities",
    "data-oysterun-p85-capability-debug-ui",
    "data-create-runtime-capability",
    "data-host-default-runtime-capability",
    "data-session-runtime-capability",
  ]) assert.ok(!markup.includes(marker), marker);
});

test("G2 Host Preferences apply ignores legacy capabilities without dirtying the editable draft", () => {
  const source = readFileSync(
    join(here, "../dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx"),
    "utf8"
  );
  const draft = sliceBetween(source, "type Draft = {", "type LoginQr =");
  const fromPreferences = sliceBetween(
    source,
    "const draftFromPreferences = (data: Preferences): Draft => {",
    "const serializeDraft ="
  );
  const serializer = sliceBetween(
    source,
    "const serializeDraft = (draft: Draft) => ({",
    "function Field("
  );
  assert.doesNotMatch(
    `${draft}\n${fromPreferences}\n${serializer}`,
    /runtime_capabilities|runtimeCapabilities|\bcapabilities\b/,
    "React Host Preferences keeps legacy capability data outside editable and serialized draft state"
  );
  // P506 G7: a save sends the changed keys of the same serialized draft.
  assert.match(source, /const serializeChangedDraft = \(draft: Draft, baseline: Draft \| null\) =>\s*baseline\s*\?\s*changedOysterunSettingsFields\(serializeDraft\(draft\), serializeDraft\(baseline\), NESTED_PREFERENCES\)\s*:\s*serializeDraft\(draft\);/);
  assert.match(source, /body: JSON\.stringify\(changes\)/);
});

test("G2 real compatibility loads and rejected writes preserve five legacy stores byte-for-byte", async () => {
  const root = mkdtempSync(join(tmpdir(), "p205-g2-no-migration-"));
  const previousConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = join(root, "host");
  try {
    const hostDir = process.env.OYSTERUN_CONFIG_DIR;
    // Supply discovered models explicitly; P370 no longer seeds a production catalog.
    writeProviderModelParams({ provider_models: { codex: { models: [{
      id: "gpt-5.5", reasoningEffortOptions: ["low", "medium", "high"], defaultReasoningEffort: "medium",
    }] } } });
    const agentFolder = join(root, "agent");
    const setupPath = join(root, "setup", "saved-setup.json");
    const sessionPath = join(hostDir, "session-history.json");
    const schedulerPath = join(agentFolder, ".oysterun", "schedulers.json");
    for (const path of [hostDir, join(agentFolder, ".oysterun"), dirname(setupPath)]) {
      mkdirSync(path, { recursive: true });
    }

    const configModule = await import(`./config.mjs?p205-g2=${Date.now()}`);
    const hostConfig = configModule.getDefaultConfig();
    hostConfig.session_defaults.runtime_capabilities = {
      "mail:create": false,
      legacy_unknown_scope: true,
    };
    const hostPath = join(hostDir, "config.json");
    writeFileSync(hostPath, `${JSON.stringify(hostConfig, null, 2)}\n`);
    configModule.readConfig();

    const agentConfig = {
      interface: {
        type: "coding", provider: "claude",
        model: "claude-sonnet-4-20250514", reasoning_effort: "low",
        permission_mode: "acceptEdits",
      },
      permissions: { allowed_paths: ["."] },
      runtime_capabilities: { "mail:read": false, legacy_agent_scope: true },
    };
    const agentPath = join(agentFolder, ".oysterun", "config.json");
    writeFileSync(agentPath, `${JSON.stringify(agentConfig, null, 2)}\n`);

    const setupFixture = {
      agent_folder: agentFolder, cwd: agentFolder, provider: "claude",
      model: "claude-sonnet-4-20250514", reasoning_effort: "low",
      permission_mode: "acceptEdits",
      runtimeCapabilities: { "session:list": false, legacy_setup_scope: true },
    };
    writeFileSync(setupPath, `${JSON.stringify(setupFixture, null, 2)}\n`);

    const sessionFixture = [{
      session_id: "legacy-session", session_name: "Legacy Session",
      agent_id: "legacy-agent", agent_folder: agentFolder, runtime: "claude",
      created_at: "2026-09-13T00:00:00.000Z",
      runtime_capabilities: { "website:read": false, legacy_session_scope: true },
    }];
    writeFileSync(sessionPath, `${JSON.stringify(sessionFixture, null, 2)}\n`);

    const schedulerFixture = {
      version: 1,
      schedulers: [{
        id: "legacy-schedule", created_by: "fixture", enabled: false,
        command_text: "bounded fixture", normalized_command: "bounded fixture",
        schedule_rule: {
          type: "daily", time: "09:00", timezone: "UTC",
          missed_run_policy: "skip_without_catch_up",
        },
        timezone: "UTC",
        setup_snapshot: {
          provider: "codex", model: "gpt-5.5",
          reasoning_effort: "high", approval_policy: "never",
          runtime_capabilities: {
            "scheduler:read": false, legacy_scheduler_scope: true,
          },
        },
        metadata: {}, created_at: "2026-09-13T00:00:00.000Z",
        updated_at: "2026-09-13T00:00:00.000Z",
      }],
    };
    writeFileSync(schedulerPath, `${JSON.stringify(schedulerFixture, null, 2)}\n`);

    const paths = { host: hostPath, agent: agentPath, setup: setupPath,
      session: sessionPath, scheduler: schedulerPath };
    const before = Object.fromEntries(
      Object.entries(paths).map(([kind, path]) => [kind, sha(readFileSync(path))])
    );

    assert.equal(
      configModule.readConfig().session_defaults.runtime_capabilities.legacy_unknown_scope,
      true
    );
    const agentModule = await import(`./agent-config.mjs?p205-g2=${Date.now()}`);
    assert.equal(
      agentModule.readAgentConfigLayers(agentFolder).sharedConfig
        .runtime_capabilities.legacy_agent_scope,
      true
    );
    const setupModule = await import("./scheduler-setup-snapshot-contract.mjs");
    assert.equal(
      setupModule.buildSchedulerSetupPayloadFromTargetBinding({
        setup_snapshot: JSON.parse(readFileSync(setupPath, "utf8")),
      }).runtimeCapabilities.legacy_setup_scope,
      true
    );
    const historyModule = await import(`./session-history.mjs?p205-g2=${Date.now()}`);
    assert.equal(historyModule.getSessionHistory()[0].session_id, "legacy-session");
    const { PortableSchedulerDefinitionStore } = await import(
      "./portable-scheduler-definitions.mjs"
    );
    const schedulerStore = new PortableSchedulerDefinitionStore({
      runtimeStore: {},
      getBrowserRootProjects: () => [{
        project_id: "agent", agent_folder: agentFolder,
      }],
    });
    assert.equal(
      schedulerStore.readDefinitionsForFolder(agentFolder)[0]
        .portable_setup_snapshot.runtime_capabilities.legacy_scheduler_scope,
      true
    );

    for (const path of Object.values(paths)) {
      const parsed = JSON.parse(readFileSync(path, "utf8"));
      const deprecatedInput = findRetiredCapabilitySettingInput(parsed);
      assert.ok(deprecatedInput);
      assert.equal(
        buildRetiredCapabilitySettingResponse(deprecatedInput)
          .capability_settings_mutated,
        false
      );
    }

    const legacyDefaults = JSON.parse(readFileSync(hostPath, "utf8")).session_defaults;
    const legacyCapabilityHash = sha(
      JSON.stringify(legacyDefaults.runtime_capabilities)
    );
    const normalizedPreferences = preserveLegacyCapabilitySettingFields(
      legacyDefaults,
      { ...legacyDefaults, notifications: { enabled: true } }
    );
    assert.deepEqual(
      normalizedPreferences.runtime_capabilities,
      legacyDefaults.runtime_capabilities
    );
    configModule.writeConfig({ display_name: hostConfig.display_name });

    const after = Object.fromEntries(
      Object.entries(paths).map(([kind, path]) => [kind, sha(readFileSync(path))])
    );
    assert.deepEqual(after, before);

    configModule.writeConfig({ display_name: "P205 unrelated preference" });
    const afterUnrelatedSave = JSON.parse(readFileSync(hostPath, "utf8"));
    assert.equal(afterUnrelatedSave.display_name, "P205 unrelated preference");
    assert.equal(
      sha(JSON.stringify(afterUnrelatedSave.session_defaults.runtime_capabilities)),
      legacyCapabilityHash
    );
  } finally {
    if (previousConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = previousConfigDir;
    rmSync(root, { recursive: true, force: true });
  }
});

test("G2 mutation routes reject before legacy normalizers or writers", () => {
  const server = readFileSync(join(here, "server.mjs"), "utf8");
  assert.ok(server.includes("respond(res, 410, buildRetiredCapabilitySettingResponse"));
  assert.ok(!server.includes('status: "runtime_capabilities_updated"'));
  assert.ok(!server.includes("sessionManager.updateRuntimeCapabilities("));
  assert.equal((server.match(/rejectRetiredCapabilitySettingInput\(res, body\)/g) || []).length >= 7, true);
  assert.ok(server.includes("preserveLegacyCapabilitySettingFields(\n    currentSessionDefaults"));
});
