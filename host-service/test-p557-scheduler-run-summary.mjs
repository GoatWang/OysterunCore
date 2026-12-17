// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P557 (B34, B11): the Scheduler run summary hides only identifiers and the prompt, not
// ordinary Session Setup values ("[redacted] acp transient completed" hid "claude"); the
// project-folder error says what the folder needs. The Codex summary text and its masking
// are tested in test-p557-codex-run-summary.mjs.
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import test from "node:test";
import { collectHostScheduleRedactionTokens } from "./scheduler-service.mjs";
import { PortableSchedulerDefinitionStore } from "./portable-scheduler-definitions.mjs";

test("P557 the run summary hides identifiers and the prompt, never ordinary Session Setup values", () => {
  const schedule = { host_session_id: "host-session-p557" };
  const targetBinding = {
    saved_session_id: "saved-session-p557",
    session_setup_record_id: "setup-record-p557",
    agent_id: "agent-p557",
    session_setup_fields: { provider: "claude", model: "opus", reasoning_effort: "high" },
    session_setup_payload: { provider: "claude", approval_policy: "never", agent_folder: "/tmp/p557", dangerous_mode: true },
    setup_snapshot: { provider: "claude", model: "opus", reasoning_effort: "high", agent_folder: "/tmp/p557" },
  };
  const tokens = collectHostScheduleRedactionTokens(schedule, targetBinding, "Summarize RHP-A3 status");
  assert.deepEqual(
    [...tokens].sort(),
    ["Summarize RHP-A3 status", "agent-p557", "host-session-p557", "saved-session-p557", "setup-record-p557"].sort()
  );
  for (const ordinary of ["claude", "opus", "high", "never", "/tmp/p557", "true"]) {
    assert.equal(tokens.includes(ordinary), false, `${ordinary} is not a secret`);
  }
});

test("P557 a folder that is not a project directly inside Default Browse Root gets a plain reason", () => {
  const service = new PortableSchedulerDefinitionStore({
    runtimeStore: {},
    getBrowserRootProjects: () => [],
    getBrowserRootMutationProjects: () => [],
    refreshBrowserRootProjects: () => {},
    getProjectIndexGeneration: () => 0,
  });
  assert.throws(
    () => service.assertBrowserRootProjectFolder(tmpdir()),
    (error) =>
      error.code === "scheduler_agent_folder_not_browser_root_project" &&
      /directly inside Default Browse Root that contains a \.oysterun folder/.test(error.message) &&
      /nested deeper, or one without \.oysterun/.test(error.message)
  );
});
