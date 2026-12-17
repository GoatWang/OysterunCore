// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { FETCH_ROUTE } from "./cli-test-route.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { dispatchProductCommand } from "./cli/product-cli.mjs";
import {
  buildInheritedCurrentRunSetupPayload,
  buildSchedulerMutationReceipt,
  resolveSchedulerMutationReceipt,
} from "./scheduler-run-product-contract.mjs";
import { MailStore } from "./mail-store.mjs";
import { buildOysterunSemanticMatrixContent } from "./matrix-event-writer.mjs";
import { projectOysterunSchedulerVisibleAttribution } from "../dev/client/web-chat/src/oysterun/OysterunCallbackSemanticHeader.js";

const env = {
  OYSTERUN_HOST_ORIGIN: "http://127.0.0.1:2322",
  OYSTERUN_CAPABILITY_TOKEN: "g3-secret-token",
  OYSTERUN_SCHEDULE_ID: "schedule-1",
  OYSTERUN_SCHEDULE_RUN_ID: "run-1",
  OYSTERUN_AGENT_ID: "agent-1",
};
const response = (body = { status: "ok" }) => ({
  ok: true,
  status: 200,
  text: async () => JSON.stringify(body),
});

test("G3 six product modules use Scheduler runtime auth for reads and mutations", async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    return response({ status: "ok", session_id: "session-1", agent_id: "agent-1" });
  };
  const commands = [
    ["mail", "unread-count", [], {}],
    ["mail", "read", [], { mailId: "mail-1" }],
    ["notifications", "status", [], {}],
    ["notifications", "send", [], { text: "bounded" }],
    ["sessions", "status", [], { sessionId: "session-1" }],
    ["sessions", "rename", [], { sessionId: "session-1", sessionName: "temporary" }],
    ["scheduler", "get", [], { scheduleId: "schedule-1" }],
    ["scheduler", "update", [], { scheduleId: "schedule-1", prompt: "bounded" }],
    ["website", "status", [], { agentId: "agent-1" }],
    ["website", "validate", [], { agentId: "agent-1" }],
    ["telegram", "status", [], { sessionId: "session-1" }],
    ["sessions", "telegram", ["update"], { sessionId: "session-1", telegramEnabled: true }],
  ];
  for (const [module, action, rest, options] of commands) {
    await dispatchProductCommand({ transport: FETCH_ROUTE, module, action, rest, options, env, fetchFn });
  }
  assert.equal(calls.length, commands.length);
  for (const call of calls) {
    assert.equal(call.init.headers.Authorization, "Bearer g3-secret-token");
    assert.equal(call.init.headers["X-Oysterun-Capability-Auth"], "runtime");
    assert.ok(!JSON.stringify(call).includes("OYSTERUN_CAPABILITY_TOKEN"));
  }
});

test("G3 explicit targets, protected commands, and trusted inheritance fail closed", async () => {
  await assert.rejects(
    dispatchProductCommand({ transport: FETCH_ROUTE, module: "sessions", action: "status", rest: [], options: {}, env: { ...env, OYSTERUN_SESSION_ID: "" }, fetchFn: async () => response() }),
    /session id or session ref is required/
  );
  await assert.rejects(
    dispatchProductCommand({ transport: FETCH_ROUTE, module: "scheduler", action: "get", rest: [], options: {}, env, fetchFn: async () => response() }),
    /schedule id is required/
  );
  await assert.rejects(
    dispatchProductCommand({ transport: FETCH_ROUTE, module: "mail", action: "delete", rest: [], options: { mailId: "mail-1" }, env, fetchFn: async () => response() }),
    /--confirm/
  );
  const dry = await dispatchProductCommand({ transport: FETCH_ROUTE, module: "mail", action: "delete", rest: [], options: { mailId: "mail-1", dryRun: true }, env, fetchFn: async () => response() });
  assert.equal(dry.dry_run, true);
  for (const command of [
    { module: "sessions", action: "stop", options: { sessionId: "session-1" } },
    { module: "scheduler", action: "disable", options: { scheduleId: env.OYSTERUN_SCHEDULE_ID } },
  ]) {
    await assert.rejects(
      dispatchProductCommand({ transport: FETCH_ROUTE, ...command, rest: [], env, fetchFn: async () => response() }),
      /--confirm/
    );
    const preview = await dispatchProductCommand({ transport: FETCH_ROUTE,
      ...command,
      rest: [],
      options: { ...command.options, dryRun: true },
      env,
      fetchFn: async () => response(),
    });
    assert.equal(preview.dry_run, true);
    await dispatchProductCommand({ transport: FETCH_ROUTE,
      ...command,
      rest: [],
      options: { ...command.options, confirm: true },
      env,
      fetchFn: async () => response(),
    });
  }

  let inheritedCall = null;
  await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "scheduler", action: "create", rest: [],
    options: { inheritCurrentRunSetup: true, title: "Child", prompt: "child", frequency: "once", runAt: "2026-09-14T00:00:00.000Z" },
    env,
    fetchFn: async (url, init) => { inheritedCall = JSON.parse(init.body); return response(); },
  });
  assert.equal(inheritedCall.inherit_current_run_setup, true);
  assert.equal(inheritedCall.setup_snapshot, undefined);
});

test("G3 trusted inheritance retains the exact portable setup contract and strips forbidden state", () => {
  const grant = { grant_kind: "scheduler_run", schedule_id: "schedule-1", schedule_run_id: "run-1", agent_id: "agent-1" };
  const run = {
    id: "run-1", schedule_id: "schedule-1",
    metadata: {
      claimed_schedule_identity: {
        schedule_id: "schedule-1", agent_id: "agent-1",
      },
      claimed_target_binding: { setup_snapshot: {
      agent_folder: "/tmp/agent", cwd: "/tmp/agent", provider: "codex",
      session_name: "portable", interface_type: "coding", model: "gpt-5",
      reasoning_effort: "high",
      permission_mode: "acceptEdits", approval_policy: "never",
      sandbox_mode: "workspace-write",
      web_access: "owner_only", notifications_enabled: true,
      allowed_paths: ["/tmp/agent"], search_enabled: true,
      dangerous_mode: false, allow_dangerously_skip_permissions: false,
      image_input_enabled: true,
      credential: "secret", credentials: { provider: "secret" },
      token: "secret", capability_token: "secret", schedule_id: "forged",
      schedule_run_id: "forged", session_id: "forged", agent_id: "forged",
      runtime_capabilities: { "mail:create": false },
      runtimeCapabilities: { "mail:read": false }, capabilities: { mail: false },
    } } },
  };
  const inherited = buildInheritedCurrentRunSetupPayload({ grant, run });
  const sourceKeys = Object.keys(
    run.metadata.claimed_target_binding.setup_snapshot
  );
  assert.deepEqual(inherited.setup_snapshot, {
    agent_folder: "/tmp/agent", cwd: "/tmp/agent", provider: "codex",
    session_name: "portable", interface_type: "coding", model: "gpt-5",
    reasoning_effort: "high",
    permission_mode: "acceptEdits", approval_policy: "never",
    sandbox_mode: "workspace-write",
    web_access: "owner_only", notifications_enabled: true,
    allowed_paths: ["/tmp/agent"], search_enabled: true,
    dangerous_mode: false, allow_dangerously_skip_permissions: false,
    image_input_enabled: true,
  });
  assert.deepEqual(Object.keys(inherited.setup_snapshot).sort(), [
    "agent_folder", "allow_dangerously_skip_permissions", "allowed_paths",
    "approval_policy", "cwd", "dangerous_mode", "image_input_enabled",
    "interface_type", "model", "notifications_enabled", "provider",
    "permission_mode", "reasoning_effort", "sandbox_mode", "search_enabled",
    "session_name", "web_access",
  ].sort());
  assert.deepEqual(
    sourceKeys.filter(
      (key) => !Object.prototype.hasOwnProperty.call(inherited.setup_snapshot, key)
    ).sort(),
    [
      "agent_id", "capabilities", "capability_token", "credential",
      "credentials", "runtimeCapabilities", "runtime_capabilities",
      "schedule_id", "schedule_run_id", "session_id", "token",
    ].sort()
  );
  assert.ok(!JSON.stringify(inherited).includes("secret"));
  assert.ok(!JSON.stringify(inherited).includes("runtime_capabilities"));
  assert.ok(!JSON.stringify(inherited).includes("runtimeCapabilities"));
  assert.ok(!JSON.stringify(inherited).includes('"capabilities"'));
  assert.ok(!JSON.stringify(inherited).includes('"session_id"'));
  assert.ok(!JSON.stringify(inherited).includes('"schedule_run_id"'));
});

test("G4 Scheduler chat is one-way and caller identity is rejected; live P203 flags retain parity", async () => {
  let schedulerBody;
  await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "chat", action: "send", rest: [],
    options: { sessionId: "session-b", text: "scheduled" }, env,
    fetchFn: async (_url, init) => { schedulerBody = JSON.parse(init.body); return response(); },
  });
  assert.equal(schedulerBody.callback_requested, false);
  assert.equal(schedulerBody.nickname, undefined);
  await assert.rejects(
    dispatchProductCommand({ transport: FETCH_ROUTE, module: "chat", action: "send", rest: [], options: { sessionId: "session-b", text: "x", nickname: "forged" }, env, fetchFn: async () => response() }),
    /Host-derived/
  );

  const liveEnv = { ...env, OYSTERUN_SESSION_ID: "session-a", OYSTERUN_SCHEDULE_RUN_ID: "", OYSTERUN_SCHEDULE_ID: "" };
  const bodies = [];
  for (const options of [
    { sessionId: "session-b", text: "default callback" },
    { sessionId: "session-b", text: "no callback", callback: false },
  ]) await dispatchProductCommand({ transport: FETCH_ROUTE, module: "chat", action: "send", rest: [], options, env: liveEnv, fetchFn: async (_url, init) => { bodies.push(JSON.parse(init.body)); return response(); } });
  assert.equal(bodies[0].callback_requested, undefined);
  assert.equal(bodies[1].callback_requested, false);

  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const matrix = readFileSync(new URL("./matrix-facade.mjs", import.meta.url), "utf8");
  assert.ok(server.includes("`Scheduled Agent · ${schedulerAgentDisplayName}`"));
  assert.ok(server.includes('"scheduler_message_identity_injection_forbidden"'));
  assert.ok(server.includes("callback_lifecycle_created: false"));
  assert.ok(server.includes("schedule_run_id: sessionSendAuth.grant.schedule_run_id"));
  assert.ok(matrix.includes('normalized !== "scheduler_run"'));

  const scheduled = buildOysterunSemanticMatrixContent({
    category: "message.user",
    body: "scheduled",
    correlation: {
      delivery_kind: "scheduler_run",
      target_session_id: "session-b",
      schedule_id: "schedule-1",
      schedule_run_id: "run-1",
      agent_id: "agent-1",
      visible_attribution: "Scheduled Agent · Agent One",
      callback_requested: false,
      callback_lifecycle_created: false,
      matrix_event_sender_actor_key: "host",
      matrix_event_sender_actor_kind: "host",
      matrix_sender_semantic_role_distinct: true,
    },
  })["org.oysterun.semantic.v1"];
  assert.equal(scheduled.delivery_kind, "scheduler_run");
  assert.equal(scheduled.source_session_id, null);
  assert.equal(scheduled.schedule_id, "schedule-1");
  assert.equal(scheduled.schedule_run_id, "run-1");
  assert.equal(scheduled.agent_id, "agent-1");
  assert.equal(scheduled.callback_requested, false);
  assert.equal(scheduled.callback_lifecycle_created, false);
  assert.equal(
    projectOysterunSchedulerVisibleAttribution({
      "org.oysterun.semantic.v1": scheduled,
    }),
    "Scheduled Agent · Agent One"
  );
  assert.equal(
    projectOysterunSchedulerVisibleAttribution({
      "org.oysterun.semantic.v1": {
        ...scheduled,
        visible_attribution: "Injected",
      },
    }),
    null
  );
  await assert.rejects(
    async () => buildOysterunSemanticMatrixContent({
      category: "message.user",
      body: "invalid",
      correlation: {
        delivery_kind: "scheduler_run",
        target_session_id: "session-b",
        schedule_id: "schedule-1",
        schedule_run_id: "run-1",
        agent_id: "agent-1",
        visible_attribution: "Scheduled Agent · Agent One",
        callback_requested: true,
        callback_lifecycle_created: false,
      },
    }),
    /callback_requested=false/
  );
});

test("G4 immutable run-attributed receipt is compact and token-free", () => {
  const receipt = buildSchedulerMutationReceipt({
    grant: { grant_kind: "scheduler_run", schedule_id: "schedule-1", schedule_run_id: "run-1", agent_id: "agent-1", token_hash: "not-returned" },
    scope: "scheduler:update", operation: "scheduler.create", targetIdentity: "schedule-child", outcome: "created",
  });
  assert.deepEqual(Object.keys(receipt), ["schedule_id", "schedule_run_id", "agent_id", "capability_scope", "operation", "target_identity", "operation_outcome"]);
  assert.ok(!JSON.stringify(receipt).includes("token"));

  const configDir = mkdtempSync(join(tmpdir(), "p205-audit-"));
  const store = new MailStore({ configDir });
  try {
    const stored = store.recordCapabilityAudit(receipt);
    const rows = store.listCapabilityAudit({
      scheduleId: "schedule-1",
      scheduleRunId: "run-1",
    });
    assert.equal(rows.length, 1);
    for (const key of Object.keys(receipt)) assert.equal(rows[0][key], receipt[key]);
    assert.ok(!JSON.stringify(stored).includes("not-returned"));

    const grant = {
      grant_kind: "scheduler_run", schedule_id: "schedule-1",
      schedule_run_id: "run-1", agent_id: "agent-1",
    };
    const scheduleReceipt = resolveSchedulerMutationReceipt({
      grant, scope: "scheduler:update", method: "POST",
      path: "/scheduler/schedules", status: 201,
      body: {
        status: "created",
        schedule: { id: "schedule-created-1" },
        scheduler_run_audit: buildSchedulerMutationReceipt({
          grant, scope: "scheduler:update", operation: "scheduler.create",
          targetIdentity: "schedule-created-1", outcome: "created",
        }),
      },
    });
    const mailReceipt = resolveSchedulerMutationReceipt({
      grant, scope: "mail:create", method: "POST", path: "/mail/send",
      status: 201,
      body: { status: "mail_sent", mail_id: "mail-created-1" },
    });
    store.recordCapabilityAudit(scheduleReceipt);
    store.recordCapabilityAudit(mailReceipt);
    const persisted = store.listCapabilityAudit({
      scheduleId: "schedule-1", scheduleRunId: "run-1",
    });
    assert.equal(scheduleReceipt.target_identity, "schedule-created-1");
    assert.equal(scheduleReceipt.operation, "scheduler.create");
    assert.notEqual(scheduleReceipt.target_identity, "/scheduler/schedules");
    assert.equal(mailReceipt.target_identity, "mail-created-1");
    assert.notEqual(mailReceipt.target_identity, "/mail/send");
    assert.equal(
      persisted.some((row) => row.target_identity === "schedule-created-1"),
      true
    );
    assert.equal(
      persisted.some((row) => row.target_identity === "mail-created-1"),
      true
    );
  } finally {
    store.close();
    rmSync(configDir, { recursive: true, force: true });
  }
});
