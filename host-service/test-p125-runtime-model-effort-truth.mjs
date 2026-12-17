#!/usr/bin/env node

// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { ClaudeCodeSession } from "./adapters/claude-code-adapter.mjs";
import { CodexAppServerSession } from "./adapters/codex-app-server-adapter.mjs";
import { buildLiveSessionProfilePayload } from "./session-profile-runtime.mjs";

const configuredProfile = {
  provider: "claude",
  notifications: {},
  telegram: {},
  fields: {
    model: { supported: true, value: "opus" },
    reasoning_effort: { supported: true, value: "low" },
    permission_mode: { supported: true, value: "bypassPermissions" },
    approval_policy: { supported: false, value: null },
    sandbox_mode: { supported: false, value: null },
  },
};
const appliedReceipt = {
  model: { applied: true, applied_value: "sonnet" },
  reasoning_effort: {
    applied: true,
    acknowledged: true,
    applied_effort: "high",
  },
};
const liveProfile = buildLiveSessionProfilePayload(configuredProfile, {
  model: "sonnet",
  reasoningEffort: "high",
  permissionMode: "bypassPermissions",
  approvalPolicy: null,
  sandboxMode: null,
  providerAppliedConfig: appliedReceipt,
});
assert.equal(liveProfile.fields.model.value, "sonnet");
assert.equal(liveProfile.fields.reasoning_effort.value, "high");
assert.equal(liveProfile.configured_fields.model.value, "opus");
assert.equal(liveProfile.configured_fields.reasoning_effort.value, "low");
assert.deepEqual(liveProfile.provider_applied_config, appliedReceipt);

const requests = [];
const session = {
  reasoningEffort: "high",
  providerSessionId: "provider-session-p125",
  configOptions: [
    {
      id: "thought_level",
      label: "Thought Level",
      options: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
      ],
    },
  ],
  rpc: {
    async request(method, params) {
      requests.push({ method, params });
      return {};
    },
  },
  emitRuntimeError() {},
};
const receipt =
  await ClaudeCodeSession.prototype.applyConfiguredReasoningEffort.call(
    session
  );
assert.deepEqual(requests, [
  {
    method: "session/set_config_option",
    params: {
      sessionId: "provider-session-p125",
      configId: "thought_level",
      value: "high",
    },
  },
]);
assert.equal(receipt.applied_effort, "high");
assert.equal(receipt.acknowledged, true);

const unsupportedSession = {
  ...session,
  reasoningEffort: "max",
  rpc: {
    async request() {
      throw new Error("unsupported effort must fail before RPC");
    },
  },
};
await assert.rejects(
  ClaudeCodeSession.prototype.applyConfiguredReasoningEffort.call(
    unsupportedSession
  ),
  (error) =>
    error.code === "claude_acp_reasoning_effort_config_value_unavailable"
);

const autoSession = {
  ...session,
  reasoningEffort: "auto",
  rpc: {
    async request() {
      throw new Error("auto must retain provider default without an RPC");
    },
  },
};
const autoReceipt =
  await ClaudeCodeSession.prototype.applyConfiguredReasoningEffort.call(
    autoSession
  );
assert.equal(autoReceipt.application_kind, "provider_default_not_overridden");
assert.equal(autoReceipt.acknowledged, false);

const codexPendingReceipt =
  CodexAppServerSession.prototype.buildProviderAppliedConfig.call({
    model: "gpt-5.4-mini",
    reasoningEffort: "max",
    reasoningEffortSource: "request",
    threadId: null,
    resumeSessionId: null,
  });
assert.equal(codexPendingReceipt.reasoning_effort.acknowledged, false);
const codexAppliedReceipt =
  CodexAppServerSession.prototype.buildProviderAppliedConfig.call({
    model: "gpt-5.4-mini",
    reasoningEffort: "max",
    reasoningEffortSource: "request",
    threadId: "codex-thread-p125",
    resumeSessionId: null,
  });
assert.equal(codexAppliedReceipt.model.acknowledged, true);
assert.equal(codexAppliedReceipt.reasoning_effort.applied_effort, "max");

process.stdout.write(
  `${JSON.stringify({
    status: "passed",
    live_profile_uses_session_runtime: true,
    configured_defaults_retained_separately: true,
    claude_effort_rpc_applied: true,
    unsupported_effort_fails_closed: true,
    auto_is_provider_default: true,
    codex_receipt_becomes_acknowledged_after_thread_start: true,
  })}\n`
);
