// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveAgentRuntimeConfig } from "./agent-config.mjs";
import { writeProviderModelParams } from "./provider-model-params.mjs";
import { buildRuntimeOverridesFromBody } from "./scheduler-setup-snapshot-contract.mjs";
import { buildSessionSwitcherRows } from "./session-switcher-projection.mjs";
import { evaluateCompletedMessageVisibilityAcknowledgement, isCompletedMessageViewportVisible } from "../dev/client/connectivity/completed-message-visibility.mjs";
import { decideOysterunUnreadFavicon } from "../dev/client/session-data/completed-unread-favicon.mjs";

const visibleInput = {
  routeCChatShell: true, currentHostSessionId: "session-a", targetHostSessionId: "session-a",
  currentMatrixRoomId: "!room-a:oysterun.local", targetMatrixRoomId: "!room-a:oysterun.local",
  latestCompletedEventId: "$latest-a", latestTimelineLoaded: true, hasUnreadCompletedMessage: true,
  documentVisibilityState: "visible", documentHasFocus: true, visibleMessageConnected: true,
  visibleMessageHidden: false,
  visibleMessageRect: { top: 10, right: 210, bottom: 90, left: 10, width: 200, height: 80 },
  viewportRect: { top: 0, right: 320, bottom: 200, left: 0, width: 320, height: 200 },
};

test("visible focused current Chat acknowledges only its latest loaded completion", () => {
  assert.deepEqual(evaluateCompletedMessageVisibilityAcknowledgement(visibleInput), { qualified: true, reason: "visible_focused_latest_timeline" });
  for (const patch of [{ documentVisibilityState: "hidden" }, { routeCChatShell: false }, { currentHostSessionId: "session-b" }, { latestTimelineLoaded: false }, { documentHasFocus: false }]) {
    assert.equal(evaluateCompletedMessageVisibilityAcknowledgement({ ...visibleInput, ...patch }).qualified, false);
  }
  assert.equal(isCompletedMessageViewportVisible({ elementRect: visibleInput.visibleMessageRect, viewportRect: visibleInput.viewportRect }), true);
});

test("switcher runtime projection excludes History", () => {
  const rows = buildSessionSwitcherRows({
    liveSessions: [{ sessionId: "live-a", agentId: "agent-a", sessionName: "Live A", startedAt: new Date(0).toISOString() }],
    historyRecords: [{ session_id: "history-a", agent_id: "agent-a" }], previewBySessionId: new Map(), bindingBySessionId: new Map(),
  });
  assert.deepEqual(rows.map((row) => [row.kind, row.session_id]), [["running", "live-a"]]);
});

test("favicon decision follows the live completed-unread aggregate", () => {
  const base = { decorationReady: true, seen: new Map(), oysterunFocused: false };
  assert.equal(decideOysterunUnreadFavicon({ ...base, previews: [] }), false);
  assert.equal(decideOysterunUnreadFavicon({ ...base, previews: [{ session_id: "A", has_unread_completed_message: true, latest_completed_stream_seq: 2 }] }), true);
  assert.equal(decideOysterunUnreadFavicon({ ...base, oysterunFocused: true, previews: [{ session_id: "A", has_unread_completed_message: true, latest_completed_stream_seq: 2 }] }), false);
});

test("P217 explicit Codex-folder to xAI setup normalizes xAI fields without fallback", () => {
  const folder = mkdtempSync(join(tmpdir(), "oysterun-p217-xai-"));
  const configDir = join(folder, "host-config");
  const previousConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  try {
    mkdirSync(configDir, { recursive: true });
    mkdirSync(join(folder, ".oysterun"), { recursive: true });
    writeFileSync(join(configDir, "config.json"), JSON.stringify({ port: 12223 }) + "\n", { mode: 0o600 });
    writeProviderModelParams({ provider_models: { xai: { source: "p217_fixture", models: [{
      id: "grok-4.6", label: "Grok 4.6", reasoningEffortOptions: ["high"],
      defaultReasoningEffort: "high", hidden: false, isDefault: true,
    }] } } }, { configDir });
    process.env.OYSTERUN_CONFIG_DIR = configDir;
    writeFileSync(join(folder, ".oysterun/config.json"), JSON.stringify({
      interface: { type: "coding", provider: "codex", model: "gpt-5.5", reasoning_effort: "max", approval_policy: "never" },
      permissions: { allowed_paths: ["."] },
    }));
    const switchedDefaults = resolveAgentRuntimeConfig(folder, { provider: "xai" });
    assert.deepEqual({
      provider: switchedDefaults.runtime.provider,
      model: switchedDefaults.runtime.model,
      reasoningEffort: switchedDefaults.runtime.reasoningEffort,
      approvalPolicy: switchedDefaults.runtime.approvalPolicy,
    }, { provider: "xai", model: "grok-4.6", reasoningEffort: "high", approvalPolicy: "always-approve" });
    const overrides = buildRuntimeOverridesFromBody({
      provider: "xai", model: "grok-4.6", reasoning_effort: "high", approval_policy: "always-approve",
    }, "xai");
    assert.equal(overrides.approvalPolicy, "always-approve");
    const resolved = resolveAgentRuntimeConfig(folder, overrides);
    assert.deepEqual({
      provider: resolved.runtime.provider,
      model: resolved.runtime.model,
      reasoningEffort: resolved.runtime.reasoningEffort,
      approvalPolicy: resolved.runtime.approvalPolicy,
    }, { provider: "xai", model: "grok-4.6", reasoningEffort: "high", approvalPolicy: "always-approve" });
  } finally {
    if (previousConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = previousConfigDir;
    rmSync(folder, { recursive: true, force: true });
  }
});
