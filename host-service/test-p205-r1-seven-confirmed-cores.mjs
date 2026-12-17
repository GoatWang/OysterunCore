// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P558: schedules run in the Host time zone; these fixtures use UTC, so the Host runs in UTC.
process.env.TZ = "UTC";
import { writeProviderModelParams } from "./provider-model-params.mjs";
// Supply discovered models explicitly; P370 no longer seeds a production catalog.
writeProviderModelParams({ provider_models: { codex: { models: ["gpt-5.6-sol", "edited-model", "concurrent-parent-edit"].map(id => ({ id, reasoningEffortOptions: ["low", "medium", "high"], defaultReasoningEffort: "medium" })) } } });
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SchedulerService } from "./scheduler-service.mjs";
import { SchedulerStore } from "./scheduler-store.mjs";
import { MailStore } from "./mail-store.mjs";
import {
  buildInheritedCurrentRunSetupPayload,
  buildSchedulerSessionSendOperationIdentity,
  findSchedulerInheritanceTargetOverride,
  inspectSchedulerSessionSendInput,
  resolveSchedulerMutationReceipt,
} from "./scheduler-run-product-contract.mjs";
import { findRetiredCapabilitySettingInput } from "./runtime-capability-retirement.mjs";
import { validateSchedulerRunCapabilityGrant } from "./runtime-capability-lifecycle.mjs";
import {
  SCHEDULER_AUDIT_PERSISTENCE_FAILURE,
  finalizeSchedulerMutationResponse,
} from "./scheduler-mutation-audit.mjs";

const sha = (value) => createHash("sha256").update(value).digest("hex");

function makeService(prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const agentFolder = join(root, "agent");
  mkdirSync(agentFolder, { recursive: true });
  const clock = () => new Date("2026-09-13T04:00:00.000Z");
  const store = new SchedulerStore({ configDir: join(root, "host"), clock });
  const projects = () => [{
    project_id: "agent-r1",
    agent_folder: agentFolder,
    status: "ready",
    conflict: false,
    diagnostics: [],
    markers: {},
  }];
  const service = new SchedulerService({
    store,
    clock,
    getBrowserRootProjects: projects,
    getBrowserRootMutationProjects: projects,
  });
  return { root, agentFolder, store, service };
}

function createSchedule(service, agentFolder, { enabled = false } = {}) {
  return service.createHostScheduleForDashboard({
    targetBinding: {
      kind: "setup_snapshot",
      agent_id: "agent-r1",
      setup_snapshot: {
        agent_folder: agentFolder,
        cwd: agentFolder,
        provider: "codex",
        model: "gpt-5.6-sol",
        reasoning_effort: "medium",
        approval_policy: "never",
        sandbox_mode: "workspace-write",
      },
    },
    agentId: "agent-r1",
    prompt: "bounded self-delete run",
    rule: {
      type: "once",
      at: "2026-09-13T04:01:00.000Z",
      timezone: "UTC",
    },
    enabled,
  }).schedule;
}

test("P205-R1 Scheduler sends reject local commands and all caller message identity", () => {
  assert.deepEqual(inspectSchedulerSessionSendInput({
    text: "/install_oysterun_skill --overwrite",
  }), {
    ok: false,
    reason: "scheduler_local_command_forbidden",
    forbidden_field: "text",
  });
  for (const field of [
    "client_message_id", "client_request_id", "message_id", "event_id",
    "matrix_event_id", "txn_id", "transaction_id", "operation_id",
    "callback_id", "nickname",
  ]) {
    const result = inspectSchedulerSessionSendInput({ text: "ordinary", [field]: "forged" });
    assert.equal(result.ok, false);
    assert.equal(result.reason, "scheduler_message_identity_injection_forbidden");
    assert.equal(result.forbidden_field, field);
  }
  assert.deepEqual(inspectSchedulerSessionSendInput({ text: "ordinary" }), { ok: true });

  const correlation = {
    schedule_id: "schedule-1", schedule_run_id: "run-1", agent_id: "agent-1",
  };
  const retryA = buildSchedulerSessionSendOperationIdentity({ correlation, nonce: "operation-a" });
  const retryB = buildSchedulerSessionSendOperationIdentity({ correlation, nonce: "operation-a" });
  const distinct = buildSchedulerSessionSendOperationIdentity({ correlation, nonce: "operation-b" });
  assert.equal(retryA, retryB);
  assert.notEqual(retryA, distinct);
  assert.match(retryA, /^scheduler_send_[a-f0-9]{32}$/);

  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const sendStart = server.indexOf('// ── POST /session/send');
  const sendRoute = server.slice(sendStart, server.indexOf('// ── POST /session/stop', sendStart));
  const runtimeDenial = sendRoute.indexOf("runtime_local_command_forbidden");
  assert.ok(runtimeDenial >= 0);
  assert.ok(runtimeDenial < sendRoute.indexOf("isDemotedLoopStopCommandInput"));
  assert.ok(runtimeDenial < sendRoute.indexOf("writeHostUserMessageSemanticEvent"));
  assert.ok(runtimeDenial < sendRoute.indexOf("deliverRouteCMatrixUserEventToProvider"));
  assert.match(sendRoute, /sessionSendAuth\.mode === "runtime_capability"/);
});

test("P205-R1 Scheduler callback APIs deny without a live actor Session dereference", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const callbackStart = server.indexOf("// ── P203 callback get/list/cancel");
  const callbackEnd = server.indexOf("// ── POST /session/send", callbackStart);
  const callbackRoute = server.slice(callbackStart, callbackEnd);
  assert.match(callbackRoute, /scheduler_callbacks_unsupported/);
  assert.ok(
    callbackRoute.indexOf("scheduler_callbacks_unsupported") <
      callbackRoute.indexOf("callbackAuth.actorSession.id"),
    "Scheduler denial must precede actorSession dereference"
  );
});

for (const mode of ["manual", "automatic"]) {
  test(`P205-R1 ${mode} run finalizes successfully after deleting its own Schedule`, async () => {
    const fixture = makeService(`p205-r1-${mode}-delete-`);
    try {
      const schedule = createSchedule(fixture.service, fixture.agentFolder, {
        enabled: mode === "automatic",
      });
      const dispatch = async ({ messageId }) => {
          fixture.service.deleteHostScheduleForDashboard({ scheduleId: schedule.id });
          return {
            ok: true,
            message_id: messageId,
            provider: "codex",
            command_label: "test",
            host_dispatch_path: "test",
            exit_code: 0,
            log_summary: "provider completed after self-delete",
          };
      };
      const dispatcher = {
        dispatchHostScheduleAcpTransient: dispatch,
        dispatchHostScheduleDirect: dispatch,
      };
      const result = mode === "manual"
        ? await fixture.service.runHostScheduleTestForDashboard({
            scheduleId: schedule.id,
            now: "2026-09-13T04:01:00.000Z",
            dispatcher,
          })
        : await fixture.service.drainDueSchedules({
            now: "2026-09-13T04:01:00.000Z",
            dispatcher,
          });
      const run = mode === "manual" ? result.run : result.runs[0];
      assert.equal(run.status, "dispatched");
      assert.equal(fixture.service.portableDefinitionStore.getSchedule(schedule.id), null);
      const storedRuns = fixture.store.listScheduleRuns(schedule.id);
      assert.equal(storedRuns.length, 1);
      assert.equal(storedRuns[0].status, "dispatched");
      assert.ok(storedRuns[0].completed_at);
    } finally {
      fixture.service.close();
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });
}

test("P205-R1 inheritance uses the immutable claimed-run snapshot and rejects every override shape", () => {
  const grant = {
    grant_kind: "scheduler_run", schedule_id: "schedule-1",
    schedule_run_id: "run-1", agent_id: "agent-1",
  };
  const run = {
    id: "run-1", schedule_id: "schedule-1", status: "claimed",
    metadata: {
      claimed_schedule_identity: { schedule_id: "schedule-1", agent_id: "agent-1" },
      claimed_target_binding: {
        kind: "setup_snapshot", agent_id: "agent-1",
        setup_snapshot: { agent_folder: "/claimed", provider: "codex", model: "claimed-model" },
      },
    },
  };
  const inherited = buildInheritedCurrentRunSetupPayload({ grant, run });
  assert.equal(inherited.setup_snapshot.agent_folder, "/claimed");
  assert.equal(inherited.setup_snapshot.model, "claimed-model");
  for (const body of [
    { target_kind: "setup_snapshot" },
    { setup_snapshot: { provider: "forged" } },
    { session_setup_payload: { provider: "forged" } },
    { saved_session_id: "forged" },
    { agent_id: "forged" },
    { provider: "forged" },
    { reasoningEffort: "forged" },
    { target: { kind: "setup_snapshot" } },
    { target: { setup_snapshot: { provider: "forged" } } },
  ]) assert.ok(findSchedulerInheritanceTargetOverride(body));
  assert.equal(findSchedulerInheritanceTargetOverride({ prompt: "child" }), null);
});

test("P205-R1 an active claimed run remains authenticated after its Schedule is deleted", () => {
  const grant = {
    grant_kind: "scheduler_run", schedule_id: "schedule-1",
    schedule_run_id: "run-1", agent_id: "agent-1", token_hash: "hash-1",
  };
  const run = {
    id: "run-1", schedule_id: "schedule-1", status: "claimed", completed_at: null,
    metadata: {
      claimed_schedule_identity: { schedule_id: "schedule-1", agent_id: "agent-1" },
      claimed_target_binding: { kind: "setup_snapshot", setup_snapshot: {} },
      mail_capability: { token_hash: "hash-1" },
    },
  };
  const result = validateSchedulerRunCapabilityGrant({ grant, run, schedule: null });
  assert.equal(result.ok, true);
  assert.equal(result.schedule, null);
  assert.equal(
    validateSchedulerRunCapabilityGrant({
      grant,
      run: {
        ...run,
        metadata: {
          ...run.metadata,
          claimed_schedule_identity: { schedule_id: "schedule-1", agent_id: "forged" },
        },
      },
      schedule: null,
    }).reason,
    "scheduler_run_agent_mismatch"
  );
});

test("P205-R1 a mid-run Schedule edit cannot change inherited child setup", async () => {
  const fixture = makeService("p205-r1-inherit-edit-");
  try {
    const schedule = createSchedule(fixture.service, fixture.agentFolder);
    const claimedAgentId = fixture.service.requireHostSchedule(schedule.id).agent_id;
    let inheritedDuringRun = null;
    const dispatch = async ({ messageId }) => {
      const claimed = fixture.store.listScheduleRuns(schedule.id)[0];
      fixture.service.updateHostScheduleForDashboard({
        scheduleId: schedule.id,
        targetBinding: {
          kind: "setup_snapshot",
          agent_id: claimedAgentId,
          setup_snapshot: {
            agent_folder: fixture.agentFolder,
            cwd: fixture.agentFolder,
            provider: "codex",
            model: "edited-model",
            reasoning_effort: "medium",
            approval_policy: "never",
          },
        },
        agentId: claimedAgentId,
      });
      inheritedDuringRun = buildInheritedCurrentRunSetupPayload({
        grant: {
          grant_kind: "scheduler_run",
          schedule_id: schedule.id,
          schedule_run_id: claimed.id,
          agent_id: claimedAgentId,
        },
        run: claimed,
      });
      return {
        ok: true, message_id: messageId, provider: "codex",
        command_label: "test", host_dispatch_path: "test", exit_code: 0,
        log_summary: "provider completed",
      };
    };
    const result = await fixture.service.runHostScheduleTestForDashboard({
      scheduleId: schedule.id,
      now: "2026-09-13T04:01:00.000Z",
      dispatcher: {
        dispatchHostScheduleDirect: dispatch,
        dispatchHostScheduleAcpTransient: dispatch,
      },
    });
    assert.equal(result.run.status, "dispatched", JSON.stringify(result));
    assert.equal(
      fixture.service.requireHostSchedule(schedule.id)
        .metadata.target_binding.setup_snapshot.model,
      "edited-model"
    );
    assert.equal(inheritedDuringRun.setup_snapshot.model, "gpt-5.6-sol");
  } finally {
    fixture.service.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("P205-R1 claimed setup survives store reload, provider start, parent edit, and child persistence", async () => {
  const fixture = makeService("p205-r1-inherit-reload-");
  let reloadedService = null;
  let finalService = null;
  try {
    const schedule = createSchedule(fixture.service, fixture.agentFolder);
    const claimedAgentId = fixture.service.requireHostSchedule(schedule.id).agent_id;
    let childId = null;
    const dispatch = async ({ messageId }) => {
      const reloadStore = new SchedulerStore({
        configDir: fixture.store.configDir,
        clock: fixture.store.clock,
      });
      const projects = () => [{
        project_id: "agent-r1",
        agent_folder: fixture.agentFolder,
        status: "ready",
        conflict: false,
        diagnostics: [],
        markers: {},
      }];
      reloadedService = new SchedulerService({
        store: reloadStore,
        clock: fixture.store.clock,
        getBrowserRootProjects: projects,
        getBrowserRootMutationProjects: projects,
      });
      const claimed = reloadStore.listScheduleRuns(schedule.id)[0];
      assert.equal(claimed.status, "claimed");
      reloadedService.updateHostScheduleForDashboard({
        scheduleId: schedule.id,
        targetBinding: {
          kind: "setup_snapshot",
          agent_id: claimedAgentId,
          setup_snapshot: {
            agent_folder: fixture.agentFolder,
            cwd: fixture.agentFolder,
            provider: "codex",
            model: "concurrent-parent-edit",
            reasoning_effort: "high",
            approval_policy: "never",
          },
        },
        agentId: claimedAgentId,
      });
      const inherited = buildInheritedCurrentRunSetupPayload({
        grant: {
          grant_kind: "scheduler_run",
          schedule_id: schedule.id,
          schedule_run_id: claimed.id,
          agent_id: claimedAgentId,
        },
        run: claimed,
      });
      const child = reloadedService.createHostScheduleForDashboard({
        targetBinding: {
          kind: inherited.target_kind,
          agent_id: inherited.agent_id,
          setup_snapshot: inherited.setup_snapshot,
        },
        agentId: inherited.agent_id,
        prompt: "persisted inherited child",
        rule: {
          type: "once",
          at: "2026-09-13T05:00:00.000Z",
          timezone: "UTC",
        },
        enabled: false,
      }).schedule;
      childId = child.id;
      return {
        ok: true,
        message_id: messageId,
        provider: "codex",
        command_label: "test",
        host_dispatch_path: "test",
        exit_code: 0,
        log_summary: "provider callback created inherited child",
      };
    };
    const result = await fixture.service.runHostScheduleTestForDashboard({
      scheduleId: schedule.id,
      now: "2026-09-13T04:01:00.000Z",
      dispatcher: {
        dispatchHostScheduleDirect: dispatch,
        dispatchHostScheduleAcpTransient: dispatch,
      },
    });
    assert.equal(result.run.status, "dispatched", JSON.stringify(result));
    reloadedService.close();
    reloadedService = null;

    const finalStore = new SchedulerStore({
      configDir: fixture.store.configDir,
      clock: fixture.store.clock,
    });
    const projects = () => [{
      project_id: "agent-r1", agent_folder: fixture.agentFolder,
      status: "ready", conflict: false, diagnostics: [], markers: {},
    }];
    finalService = new SchedulerService({
      store: finalStore,
      clock: fixture.store.clock,
      getBrowserRootProjects: projects,
      getBrowserRootMutationProjects: projects,
    });
    const persistedChild = finalService.requireHostSchedule(childId);
    assert.equal(
      persistedChild.metadata.target_binding.setup_snapshot.provider,
      "codex"
    );
    assert.equal(
      persistedChild.metadata.target_binding.setup_snapshot.model,
      "gpt-5.6-sol"
    );
    assert.equal(
      persistedChild.metadata.target_binding.setup_snapshot.reasoning_effort,
      "medium"
    );
    assert.equal(
      finalService.requireHostSchedule(schedule.id)
        .metadata.target_binding.setup_snapshot.model,
      "concurrent-parent-edit"
    );
  } finally {
    finalService?.close();
    reloadedService?.close();
    fixture.service.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("P205-R1 retired capabilities are rejected recursively at Agent PUT and Scheduler PATCH before writes", () => {
  for (const key of ["runtime_capabilities", "runtimeCapabilities", "capabilities"]) {
    const input = { nested: { target: { [key]: { "mail:create": false } } } };
    const before = Buffer.from(JSON.stringify(input));
    assert.equal(findRetiredCapabilitySettingInput(input), key);
    const after = Buffer.from(JSON.stringify(input));
    assert.equal(sha(before), sha(after));
    assert.deepEqual(after, before);
  }
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const agentRoute = server.slice(
    server.indexOf('if (req.method === "PUT" && path === "/agent/config")'),
    server.indexOf("// ── Host scheduler", server.indexOf('if (req.method === "PUT" && path === "/agent/config")'))
  );
  assert.match(agentRoute.slice(0, 500), /rejectRetiredCapabilitySettingInput\(res, body\)/);
  const patchRoute = server.slice(
    server.indexOf('if (req.method === "PATCH")', server.indexOf("const hostSchedulerMatch")),
    server.indexOf('if (req.method === "DELETE")', server.indexOf("const hostSchedulerMatch"))
  );
  assert.ok(
    patchRoute.indexOf("rejectRetiredCapabilitySettingInput(res, body)") <
      patchRoute.indexOf("requireDashboardOrRuntimeCapability"),
    "Scheduler PATCH must reject before auth normalization or write"
  );
});

test("P205-R1 audit resolver derives concrete targets and outcomes for all six modules", () => {
  const grant = {
    grant_kind: "scheduler_run", schedule_id: "source-schedule",
    schedule_run_id: "source-run", agent_id: "source-agent",
  };
  const cases = [
    ["mail:create", "POST", "/mail/items", { mail_id: "mail-1", status: "mail_item_created" }, "mail-1", "host-mailbox", "host-mailbox"],
    ["notifications:send", "POST", "/notifications/send", { status: "sent" }, "host-notifications", null, "host-notifications"],
    ["session:update", "PATCH", "/session/profile", { session_id: "session-1", status: "updated" }, "session-1", "session-1", "session-1"],
    ["scheduler:update", "DELETE", "/scheduler/schedules/schedule-2", { status: "deleted" }, "schedule-2", null, "schedule-2"],
    ["website:update", "POST", "/website/build", { agent_id: "agent-2", status: "built" }, "agent-2", "agent-2", "agent-2"],
    ["telegram:update", "PATCH", "/session/session-2/telegram", { status: "updated" }, "session-2", "session-2", "session-2"],
  ];
  for (const [scope, method, path, body, target, fallbackTarget, failureTarget] of cases) {
    const receipt = resolveSchedulerMutationReceipt({
      grant, scope, method, path, status: 200, body,
      targetIdentity: fallbackTarget,
    });
    assert.equal(receipt.target_identity, target, `${method} ${path}`);
    assert.equal(receipt.operation_outcome, body.status, `${method} ${path}`);
    assert.notEqual(receipt.target_identity, path);
    const failure = resolveSchedulerMutationReceipt({
      grant, scope, method, path, status: 409,
      body: { reason: "post_verified_grant_failure" },
      targetIdentity: fallbackTarget,
    });
    assert.equal(failure.target_identity, failureTarget, `failure ${method} ${path}`);
    assert.equal(failure.operation_outcome, "post_verified_grant_failure");
    assert.notEqual(failure.target_identity, path);
  }
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const mailRoute = server.slice(
    server.indexOf('if (req.method === "POST" && path === "/mail/items")'),
    server.indexOf("// ── Authenticate all other routes")
  );
  assert.match(mailRoute, /_schedulerMutationAudit/);
});

function schedulerAuditContext({ scope, method, path, targetIdentity = null }) {
  return {
    grant: {
      grant_kind: "scheduler_run",
      schedule_id: "source-schedule",
      schedule_run_id: "source-run",
      agent_id: "source-agent",
    },
    scope,
    method,
    path,
    targetIdentity,
    recorded: false,
  };
}

async function withAuditBoundaryServer(handler, verify) {
  const server = createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const { port } = server.address();
    await verify(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("P205-R1 response boundary reports committed mutation when audit SQLite insert fails", async () => {
  const configDir = mkdtempSync(join(tmpdir(), "p205-r1-audit-failure-"));
  const store = new MailStore({ configDir });
  let mutationCount = 0;
  let auditAttempts = 0;
  const diagnostics = [];
  try {
    await withAuditBoundaryServer((req, res) => {
      const result = store.createMailItem({
        id: "mail-committed-before-audit-failure",
        title: "secret body must not escape",
        bodyFormat: "html",
        bodyHtml: "<p>secret body must not escape</p>",
        sourceType: "scheduler",
        idempotencyKey: "single-product-operation",
      });
      mutationCount += result.created ? 1 : 0;
      const audit = schedulerAuditContext({
        scope: "mail:create",
        method: req.method,
        path: "/mail/items",
        targetIdentity: "host-mailbox",
      });
      const finalized = finalizeSchedulerMutationResponse({
        audit,
        status: 201,
        body: {
          status: "mail_item_created",
          mail_id: result.mail.id,
          token: "must-not-escape",
        },
        recordAudit: () => {
          auditAttempts += 1;
          throw new Error("injected SQLite failure with secret-token");
        },
        recordFailureDiagnostic: (record) => {
          diagnostics.push(record);
          return { written: true };
        },
      });
      res.writeHead(finalized.status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(finalized.body));
    }, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/mail/items`, { method: "POST" });
      const body = await response.json();
      assert.equal(response.status, 500);
      assert.equal(body.code, SCHEDULER_AUDIT_PERSISTENCE_FAILURE);
      assert.equal(body.mutation_state, "committed");
      assert.equal(body.mutation_committed, true);
      assert.equal(body.operation, "POST /mail/items");
      assert.equal(body.target_identity, "mail-committed-before-audit-failure");
      assert.equal(body.operation_outcome, "mail_item_created");
      assert.equal(body.scheduler_run_audit, undefined);
      assert.ok(!JSON.stringify(body).includes("must-not-escape"));
      assert.ok(!JSON.stringify(body).includes("secret-token"));
    });
    assert.equal(mutationCount, 1);
    assert.equal(auditAttempts, 1);
    assert.equal(store.getMailItem("mail-committed-before-audit-failure").id,
      "mail-committed-before-audit-failure");
    assert.equal(store.listCapabilityAudit({
      scheduleId: "source-schedule", scheduleRunId: "source-run",
    }).length, 0);
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0].kind, SCHEDULER_AUDIT_PERSISTENCE_FAILURE);
    assert.equal(diagnostics[0].mutation_state, "committed");
    assert.ok(!JSON.stringify(diagnostics).includes("must-not-escape"));
    assert.ok(!JSON.stringify(diagnostics).includes("secret-token"));
  } finally {
    store.close();
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("P205-R1 special Mail success and generic post-grant failure persist one audit each", async () => {
  const configDir = mkdtempSync(join(tmpdir(), "p205-r1-audit-routes-"));
  const store = new MailStore({ configDir });
  try {
    await withAuditBoundaryServer((req, res) => {
      const isMail = req.url === "/mail/items";
      const audit = isMail
        ? schedulerAuditContext({
            scope: "mail:create", method: "POST", path: "/mail/items",
            targetIdentity: "host-mailbox",
          })
        : schedulerAuditContext({
            scope: "scheduler:update", method: "PATCH",
            path: "/scheduler/schedules/missing-schedule",
          });
      const mailResult = isMail
        ? store.createMailItem({
            id: "mail-route-success",
            title: "route persistence success",
            bodyFormat: "html",
            bodyHtml: "<p>route persistence success</p>",
            sourceType: "scheduler",
            idempotencyKey: "mail-route-success-operation",
          })
        : null;
      const status = isMail ? (mailResult.created ? 201 : 200) : 409;
      const body = isMail
        ? { status: "mail_item_created", mail_id: mailResult.mail.id }
        : { reason: "post_verified_grant_failure" };
      const finalized = finalizeSchedulerMutationResponse({
        audit,
        status,
        body,
        recordAudit: (receipt) => store.recordCapabilityAudit(receipt),
      });
      const duplicate = finalizeSchedulerMutationResponse({
        audit,
        status: finalized.status,
        body: finalized.body,
        recordAudit: (receipt) => store.recordCapabilityAudit(receipt),
      });
      res.writeHead(duplicate.status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(duplicate.body));
    }, async (baseUrl) => {
      const mail = await fetch(`${baseUrl}/mail/items`, { method: "POST" });
      assert.equal(mail.status, 201);
      assert.equal((await mail.json()).scheduler_run_audit.target_identity,
        "mail-route-success");
      const generic = await fetch(`${baseUrl}/scheduler/schedules/missing-schedule`, {
        method: "PATCH",
      });
      assert.equal(generic.status, 409);
      assert.equal((await generic.json()).scheduler_run_audit.operation_outcome,
        "post_verified_grant_failure");
    });
    const rows = store.listCapabilityAudit({
      scheduleId: "source-schedule", scheduleRunId: "source-run",
    });
    assert.equal(rows.length, 2);
    assert.deepEqual(
      rows.map(({ capability_scope, target_identity, operation_outcome }) => ({
        capability_scope, target_identity, operation_outcome,
      })).sort((a, b) => a.capability_scope.localeCompare(b.capability_scope)),
      [
        {
          capability_scope: "mail:create",
          target_identity: "mail-route-success",
          operation_outcome: "mail_item_created",
        },
        {
          capability_scope: "scheduler:update",
          target_identity: "missing-schedule",
          operation_outcome: "post_verified_grant_failure",
        },
      ]
    );
  } finally {
    store.close();
    rmSync(configDir, { recursive: true, force: true });
  }
});
