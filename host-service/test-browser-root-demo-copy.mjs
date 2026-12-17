// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { writeProviderModelParams } from "./provider-model-params.mjs";

// A discovered catalog is required by P370; these tests exercise Scheduler behavior.
writeProviderModelParams({
  provider_models: {
    claude: { models: [{ id: "opus", reasoningEffortOptions: ["low", "high"], defaultReasoningEffort: "high" }] },
    codex: {
      models: [{ id: "gpt-5.5", reasoningEffortOptions: ["low", "high", "max"], defaultReasoningEffort: "low" }],
    },
  },
});

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyDemoAgent } from "./folder-browser.mjs";

const root = mkdtempSync(join(tmpdir(), "oysterun-p026-demo-copy-"));

try {
  const first = await copyDemoAgent({ parentPath: root });
  const second = await copyDemoAgent({ parentPath: root });
  assert.equal(first.folder_name, "oysterun-github-tracker");
  assert.equal(second.folder_name, "oysterun-github-tracker-2");

  for (const copied of [first, second]) {
    const schedulerText = readFileSync(
      join(copied.copied_path, ".oysterun", "schedulers.json"),
      "utf8"
    );
    const payload = JSON.parse(schedulerText);
    assert.equal(payload.schedulers.length, 2);
    assert.equal(
      payload.schedulers.every(
        (schedule) =>
          !Object.prototype.hasOwnProperty.call(schedule, "agent_id") &&
          !Object.prototype.hasOwnProperty.call(schedule, "project_id") &&
          !Object.prototype.hasOwnProperty.call(
            schedule.metadata || {},
            "target_binding"
          )
      ),
      true
    );
    assert.doesNotMatch(schedulerText, /__OYSTERUN_DEMO_AGENT_FOLDER__/);
    assert.doesNotMatch(schedulerText, /"agent_folder"\s*:/);
    assert.doesNotMatch(schedulerText, /"cwd"\s*:/);
    assert.doesNotMatch(schedulerText, /"agent_id"\s*:/);
    assert.doesNotMatch(schedulerText, /"project_id"\s*:/);
    assert.equal(schedulerText.includes(copied.copied_path), false);
  }

  console.log("browser-root-demo-copy: ok");
} finally {
  rmSync(root, { recursive: true, force: true });
}
