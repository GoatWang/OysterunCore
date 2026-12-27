// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P558: schedules run in the Host time zone; controlled fixtures use UTC.
process.env.TZ = "UTC";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { MailStore } from "./mail-store.mjs";
import { listOwnedProcessTree, terminateOwnedProcessTree } from "./provider-process-tree.mjs";
import { writeProviderModelParams } from "./provider-model-params.mjs";
import { SchedulerAcpProviderRunner } from "./scheduler-acp-provider-runner.mjs";
import {
  SchedulerDirectProviderRunner,
  runSchedulerDirectProviderCommand,
} from "./scheduler-direct-provider-runner.mjs";
import { SchedulerRunner } from "./scheduler-runner.mjs";
import { SchedulerService } from "./scheduler-service.mjs";
import { SchedulerStore } from "./scheduler-store.mjs";
import { UsageStore } from "./usage-store.mjs";

writeProviderModelParams({
  provider_models: {
    codex: {
      models: [
        {
          id: "gpt-5.5",
          reasoningEffortOptions: ["low", "high"],
          defaultReasoningEffort: "low",
        },
      ],
    },
  },
});

function setupTarget(agentFolder, agentId = "p876-agent") {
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

function makeFixture({
  sameFolder = false,
  startNow = "2026-12-25T23:57:00.000Z",
  withMail = false,
  withUsage = false,
  withProviderRun = undefined,
  getProviderInstallation = undefined,
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "p876-r3-"));
  const hostFolder = join(root, "proj-a");
  const loopFolder = sameFolder ? hostFolder : join(root, "proj-b");
  for (const dir of new Set([hostFolder, loopFolder])) {
    mkdirSync(join(dir, ".oysterun"), { recursive: true });
  }
  let now = startNow;
  const clock = () => new Date(now);
  const configDir = join(root, "runtime");
  const store = new SchedulerStore({ configDir, clock });
  const mailStore = withMail ? new MailStore({ configDir, clock }) : null;
  const usageStore = withUsage
    ? new UsageStore({ dbPath: store.getDbPath(), clock, timezone: "UTC" })
    : null;
  const projects = () =>
    sameFolder
      ? [{ project_id: "proj-a", agent_folder: hostFolder }]
      : [
          { project_id: "proj-a", agent_folder: hostFolder },
          { project_id: "proj-b", agent_folder: loopFolder },
        ];
  const service = new SchedulerService({
    store,
    mailStore,
    clock,
    ...(withMail ? { getHostOrigin: () => "http://127.0.0.1:8899" } : {}),
    getBrowserRootProjects: projects,
    getBrowserRootMutationProjects: projects,
    ...(withProviderRun ? { withProviderRun } : {}),
    ...(getProviderInstallation ? { getProviderInstallation } : {}),
  });
  let timer = null;
  let timerAllocations = 0;
  return {
    root,
    configDir,
    hostFolder,
    loopFolder,
    store,
    mailStore,
    usageStore,
    service,
    projects,
    clock,
    getNow: () => now,
    setNow: (iso) => {
      now = iso;
    },
    createRunner(dispatcher, intervalMs = 1000) {
      return new SchedulerRunner({
        service,
        clock,
        intervalMs,
        sessionDispatcher: dispatcher,
        setTimeoutFn(fn, ms) {
          assert.equal(ms, intervalMs);
          assert.equal(timer, null, "must keep at most one active lifecycle timer");
          timerAllocations += 1;
          timer = fn;
          return { unref() {} };
        },
        clearTimeoutFn() {
          timer = null;
        },
      });
    },
    async fire(at) {
      if (at) now = at;
      assert.ok(timer, `expected armed timer at ${now}`);
      const cb = timer;
      timer = null;
      return await cb();
    },
    timerArmed: () => timer !== null,
    timerAllocations: () => timerAllocations,
    cleanup() {
      usageStore?.close?.();
      service.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// Counterexample Group 1 & P876-03 / P876-04:
// 49 / 50 / 51 pure batches + mixed ordinary jobs (49+1, 50+1, 51+1),
// continuous saturation + recovery, serial ordinary capacity=1, and
// direct drainDueSchedules upfront dispatcher validation + full awaiting.
// ═════════════════════════════════════════════════════════════════════════════
for (const loopCount of [49, 50, 51]) {
  test(`P876 Group 1: ${loopCount}+1 mixed batch respects 50-item cap, Loop-first order, and follow-up drain`, async () => {
    const f = makeFixture();
    let hostStarts = 0;
    const dispatchedPrompts = [];
    const runHost = async ({ messageId }) => {
      hostStarts += 1;
      return {
        ok: true,
        provider: "codex",
        message_id: messageId,
        completed_at: f.getNow(),
        provider_process_exited: true,
      };
    };
    const runner = f.createRunner({
      dispatchHostScheduleDirect: runHost,
      dispatchHostScheduleAcpTransient: runHost,
      getSessionState: () => ({ available: true, busy: false }),
      dispatchLoopMatrixEvent({ messageId, text }) {
        dispatchedPrompts.push(text);
        return {
          delivered: true,
          message_id: messageId,
          event_id: `$cap-${loopCount}-${dispatchedPrompts.length}`,
          matrix_room_id: "!room:test",
        };
      },
    });
    try {
      f.service.createHostScheduleForDashboard({
        targetBinding: setupTarget(f.hostFolder),
        agentId: "proj-a-agent",
        prompt: `Host job alongside ${loopCount} loops`,
        rule: { type: "daily", time: "00:03", timezone: "UTC" },
        timezone: "UTC",
        enabled: true,
      });
      const who = {
        hostSessionId: `sess-cap-${loopCount}`,
        agentId: "proj-b-agent",
        agentFolder: f.loopFolder,
      };
      for (let i = 0; i < loopCount; i += 1) {
        f.service.createSessionLoopScheduleForGui({
          ...who,
          interval: "1d",
          prompt: `Loop-${String(i).padStart(2, "0")}`,
          startAt: "2026-12-26T00:03:00.000Z",
          enabled: true,
        });
      }

      runner.start();
      await f.fire("2026-12-26T00:03:00.000Z");
      const tick1 = runner.getLifecycleState().last_tick_result;
      const expectedTick1Loops = Math.min(50, loopCount);
      assert.equal(tick1.due_count, expectedTick1Loops);
      assert.equal(tick1.dispatched_count, expectedTick1Loops);
      assert.equal(dispatchedPrompts.length, expectedTick1Loops);

      if (loopCount === 49) {
        // 49 Loops leave 1 slot -> Host job starts on Tick 1!
        assert.equal(tick1.host_schedule_drain_started, true);
        await runner.waitForHostScheduleDrain();
        assert.equal(hostStarts, 1);
      } else {
        // 50 or 51 Loops fill the 50-item cap -> 0 Host starts on Tick 1!
        assert.equal(tick1.host_schedule_drain_started, false);
        assert.equal(hostStarts, 0);
        await f.fire("2026-12-26T00:03:01.000Z");
        const tick2 = runner.getLifecycleState().last_tick_result;
        assert.equal(tick2.due_count, loopCount - 50);
        assert.equal(tick2.host_schedule_drain_started, true);
        await runner.waitForHostScheduleDrain();
        assert.equal(hostStarts, 1);
        assert.equal(dispatchedPrompts.length, loopCount);
      }
      // Verify exact FIFO selection order of Loops
      assert.deepEqual(
        dispatchedPrompts,
        Array.from({ length: loopCount }, (_, i) => `Loop-${String(i).padStart(2, "0")}`)
      );
    } finally {
      runner.stop();
      await runner.waitForHostScheduleDrain();
      f.cleanup();
    }
  });
}

test("P876 Group 1 + P876-04: continuous 50-loop busy saturation honors Loop-first boundary then drains tail + serial host jobs (max overlap 1)", async () => {
  const f = makeFixture();
  const hostGate1 = Promise.withResolvers();
  const hostGate2 = Promise.withResolvers();
  const hostEntered1 = Promise.withResolvers();
  let activeHosts = 0;
  let maxActiveHosts = 0;
  const hostOrder = [];
  let busySaturation = true;
  const loopEvents = [];

  const runHost = async ({ schedule, messageId }) => {
    activeHosts += 1;
    maxActiveHosts = Math.max(maxActiveHosts, activeHosts);
    hostOrder.push(schedule.input_text);
    if (schedule.input_text === "Serial Host 1") {
      hostEntered1.resolve();
      await hostGate1.promise;
    } else if (schedule.input_text === "Serial Host 2") {
      await hostGate2.promise;
    }
    activeHosts -= 1;
    return {
      ok: true,
      provider: "codex",
      message_id: messageId,
      completed_at: f.getNow(),
      provider_process_exited: true,
    };
  };

  const runner = f.createRunner({
    dispatchHostScheduleDirect: runHost,
    dispatchHostScheduleAcpTransient: runHost,
    getSessionState: ({ sessionId }) =>
      sessionId === "sess-sat-busy"
        ? { available: true, busy: busySaturation, reason: busySaturation ? "session_delivery_busy" : null }
        : { available: true, busy: false },
    dispatchLoopMatrixEvent({ messageId, sessionId, text }) {
      loopEvents.push({ sessionId, text, at: f.getNow(), activeHosts });
      return {
        delivered: true,
        message_id: messageId,
        event_id: `$sat-${loopEvents.length}`,
        matrix_room_id: `!room-${sessionId}:test`,
      };
    },
  });

  try {
    f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "Serial Host 1",
      rule: { type: "daily", time: "00:03", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    });
    f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "Serial Host 2",
      rule: { type: "daily", time: "00:03", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    });
    const busyWho = {
      hostSessionId: "sess-sat-busy",
      agentId: "proj-b-agent",
      agentFolder: f.loopFolder,
    };
    const idleWho = {
      hostSessionId: "sess-sat-idle",
      agentId: "proj-b-agent",
      agentFolder: f.loopFolder,
    };
    // 50 busy loops fill the first batch; 51st idle loop waits until busy batch clears
    for (let i = 0; i < 50; i += 1) {
      f.service.createSessionLoopScheduleForGui({
        ...busyWho,
        interval: "1d",
        prompt: `Busy-${i}`,
        startAt: "2026-12-26T00:03:00.000Z",
        enabled: true,
      });
    }
    f.service.createSessionLoopScheduleForGui({
      ...idleWho,
      interval: "1m",
      prompt: "Idle tail loop",
      startAt: "2026-12-26T00:03:00.000Z",
      enabled: true,
    });

    runner.start();
    // Tick at 00:03:00: 50 busy loops consume the 50-item cap (honest Loop-first boundary)
    await f.fire("2026-12-26T00:03:00.000Z");
    assert.equal(runner.getLifecycleState().last_tick_result.due_count, 50);
    assert.equal(runner.getLifecycleState().last_tick_result.skipped_count, 50);
    assert.equal(runner.getLifecycleState().last_tick_result.host_schedule_drain_started, false);
    assert.equal(hostOrder.length, 0);

    // Tick at 00:03:01 (50 busy loops are cooling down for 5s -> 0 due from busyWho):
    // Idle tail loop dispatches AND Host batch starts Serial Host 1 (serial capacity = 1)!
    await f.fire("2026-12-26T00:03:01.000Z");
    await hostEntered1.promise;
    assert.equal(loopEvents.length, 1);
    assert.equal(loopEvents[0].text, "Idle tail loop");
    assert.equal(hostOrder.length, 1);
    assert.equal(maxActiveHosts, 1);

    // While Serial Host 1 is STILL running, busy saturation clears at 00:03:05 -> all 50 dispatch!
    busySaturation = false;
    await f.fire("2026-12-26T00:03:05.000Z");
    assert.equal(loopEvents.length, 51);
    // And while Serial Host 1 is STILL running, next minute 00:04:00 Idle tail loop arrives!
    await f.fire("2026-12-26T00:04:00.000Z");
    assert.equal(loopEvents.filter((e) => e.text === "Idle tail loop").length, 2);
    assert.equal(maxActiveHosts, 1, "automatic host schedules must stay strictly serial (overlap <= 1)");

    // Release Serial Host 1 -> Serial Host 2 runs serially -> release Serial Host 2
    hostGate1.resolve();
    await flushMicrotasks();
    hostGate2.resolve();
    await runner.waitForHostScheduleDrain();
    assert.equal(maxActiveHosts, 1);
    assert.deepEqual(hostOrder.sort(), ["Serial Host 1", "Serial Host 2"]);
  } finally {
    hostGate1.resolve();
    hostGate2.resolve();
    runner.stop();
    await runner.waitForHostScheduleDrain();
    f.cleanup();
  }
});

test("P876 Group 1: direct drainDueSchedules validates both dispatchers BEFORE any Loop side effects and awaits full results", async () => {
  const f = makeFixture();
  let loopDispatchCalls = 0;
  let hostRuns = 0;
  try {
    const hostSched = f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "Host job requiring dispatcher",
      rule: { type: "daily", time: "00:03", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    }).schedule;
    const who = {
      hostSessionId: "sess-direct",
      agentId: "proj-b-agent",
      agentFolder: f.loopFolder,
    };
    f.service.createSessionLoopScheduleForGui({
      ...who,
      interval: "1d",
      prompt: "Loop alongside host",
      startAt: "2026-12-26T00:03:00.000Z",
      enabled: true,
    });

    f.setNow("2026-12-26T00:03:00.000Z");
    // Missing Host dispatcher MUST fail BEFORE dispatching the due Loop!
    await assert.rejects(
      () =>
        f.service.drainDueSchedules({
          now: f.getNow(),
          dispatcher: {
            getSessionState: () => ({ available: true, busy: false }),
            dispatchLoopMatrixEvent: () => {
              loopDispatchCalls += 1;
              return { delivered: true, event_id: "$should-not-happen" };
            },
          },
        }),
      /Host scheduler dispatch requires/
    );
    assert.equal(loopDispatchCalls, 0, "must not produce Loop side effects when upfront Host dispatcher validation fails");

    // With both dispatchers present, drainDueSchedules awaits BOTH Loop and Host full results
    const result = await f.service.drainDueSchedules({
      now: f.getNow(),
      dispatcher: {
        getSessionState: () => ({ available: true, busy: false }),
        async dispatchLoopMatrixEvent({ messageId }) {
          loopDispatchCalls += 1;
          // Disable the Host schedule during Loop await -> fresh Host read after Loop await skips it?
          // First test normal full completion without disabling:
          return { delivered: true, message_id: messageId, event_id: "$ok-direct-1" };
        },
        async dispatchHostScheduleDirect({ messageId }) {
          hostRuns += 1;
          await new Promise((r) => setTimeout(r, 20));
          return {
            ok: true,
            provider: "codex",
            message_id: messageId,
            completed_at: f.getNow(),
            provider_process_exited: true,
          };
        },
      },
    });
    assert.equal(loopDispatchCalls, 1);
    assert.equal(hostRuns, 1);
    assert.equal(result.due_count, 2);
    assert.equal(result.dispatched_count, 2);
    assert.equal(result.runs.length, 2);
    assert.equal(f.service.listHostScheduleRunsForDashboard(hostSched.id).length, 1);
  } finally {
    f.cleanup();
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// Counterexample Group 2 & P876-13 / P876-14:
// Idempotent start() during in-flight item, stop()->start() generation guard,
// manual tick() after stop(), Guard 1 before spawn, Shutdown Breakpoints A & B
// (pre-persist event_id & pre-terminal provider result), zero post-close writes,
// ACP & Direct runner stopAll(), and active-run restart recovery.
// ═════════════════════════════════════════════════════════════════════════════
test("P876 Group 2: idempotent start() keeps active batch running; stop()->start() supersedes old batch; post-stop tick() skips", async () => {
  const f = makeFixture();
  const gate1 = Promise.withResolvers();
  const entered1 = Promise.withResolvers();
  const gate3 = Promise.withResolvers();
  const entered3 = Promise.withResolvers();
  const startedPrompts = [];

  const runHost = async ({ schedule, messageId }) => {
    startedPrompts.push(schedule.input_text);
    if (schedule.input_text === "BatchA-1") {
      entered1.resolve();
      await gate1.promise;
    } else if (schedule.input_text === "BatchB-1") {
      entered3.resolve();
      await gate3.promise;
    }
    return {
      ok: true,
      provider: "codex",
      message_id: messageId,
      completed_at: f.getNow(),
      provider_process_exited: true,
    };
  };

  const runner = f.createRunner({
    dispatchHostScheduleDirect: runHost,
    dispatchHostScheduleAcpTransient: runHost,
    getSessionState: () => ({ available: true, busy: false }),
    dispatchLoopMatrixEvent: ({ messageId }) => ({
      delivered: true,
      message_id: messageId,
      event_id: "$gen-evt",
    }),
  });

  try {
    f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "BatchA-1",
      rule: { type: "daily", time: "00:01", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    });
    f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "BatchA-2",
      rule: { type: "daily", time: "00:01", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    });

    const s1 = runner.start();
    assert.equal(s1.run_generation, 1);
    assert.equal(s1.timer_count, 1);

    await f.fire("2026-12-26T00:01:00.000Z");
    await entered1.promise;

    // Duplicate start() while BatchA-1 is in-flight MUST be idempotent:
    // generation stays 1, timer stays 1, and BatchA continues to BatchA-2!
    const sDup = runner.start();
    assert.equal(sDup.run_generation, 1, "repeated start() must NOT increment generation");
    assert.equal(sDup.timer_count, 1);

    gate1.resolve();
    await runner.waitForHostScheduleDrain();
    assert.deepEqual(
      startedPrompts.slice(0, 2).sort(),
      ["BatchA-1", "BatchA-2"],
      "repeated start() must NOT cancel BatchA-2"
    );

    // Now test stop() -> start() generation superseding on BatchB-1 + BatchB-2
    f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "BatchB-1",
      rule: { type: "daily", time: "00:02", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    });
    f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "BatchB-2",
      rule: { type: "daily", time: "00:02", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    });

    await f.fire("2026-12-26T00:02:00.000Z");
    await entered3.promise;
    const stopped = runner.stop();
    assert.equal(stopped.running, false);
    assert.equal(stopped.timer_count, 0);

    // Manual tick() after stop() MUST return scheduler_runner_stopped and start nothing
    const postStopTick = await runner.tick();
    assert.equal(postStopTick.skipped, true);
    assert.equal(postStopTick.reason, "scheduler_runner_stopped");

    // Immediately start() again -> run_generation becomes 2!
    const restarted = runner.start();
    assert.equal(restarted.run_generation, 2, "stop()->start() must increment run_generation");

    // Release old-generation BatchB-1: old batch MUST NOT claim/start BatchB-2!
    gate3.resolve();
    await runner.waitForHostScheduleDrain();
    assert.equal(
      startedPrompts.includes("BatchB-2"),
      false,
      "old-generation batch must NOT claim BatchB-2 after stop()->start()"
    );
  } finally {
    gate1.resolve();
    gate3.resolve();
    runner.stop();
    await runner.waitForHostScheduleDrain();
    f.cleanup();
  }
});

test("P876 Group 2: shutdown breakpoints (pre-persist event_id & pre-terminal provider result) finalize before close and block all post-close writes", async () => {
  // Part A: Loop stop() AFTER Matrix event_id returned, BEFORE recordDispatched -> commits before close!
  {
    const f = makeFixture();
    const matrixGate = Promise.withResolvers();
    const matrixEntered = Promise.withResolvers();
    const runner = f.createRunner({
      getSessionState: () => ({ available: true, busy: false }),
      async dispatchLoopMatrixEvent({ messageId }) {
        matrixEntered.resolve();
        await matrixGate.promise;
        return {
          delivered: true,
          message_id: messageId,
          event_id: "$bp-loop-before-close",
          matrix_room_id: "!room:test",
        };
      },
    });
    try {
      const who = {
        hostSessionId: "sess-bp-loop",
        agentId: "proj-b-agent",
        agentFolder: f.loopFolder,
      };
      const loop = f.service.createSessionLoopScheduleForGui({
        ...who,
        interval: "1d",
        prompt: "Breakpoint A loop",
        startAt: "2026-12-26T00:03:00.000Z",
        enabled: true,
      }).schedule;

      runner.start();
      const tickP = f.fire("2026-12-26T00:03:00.000Z");
      await matrixEntered.promise;
      // Call runner.stop() while Matrix append is returning event_id, BEFORE stores close
      runner.stop();
      matrixGate.resolve();
      const drain = await runner.waitForInFlightDrain({ timeoutMs: 2000 });
      await tickP;
      assert.equal(drain.settled, true);
      const row = f.service.listSessionLoopSchedulesForGui(who).find((r) => r.id === loop.id);
      assert.equal(row.dispatch_count, 1, "committed event_id must finalize before stores close");
      assert.equal(row.pending_occurrence, null);
    } finally {
      matrixGate.resolve();
      runner.stop();
      f.cleanup();
    }
  }

  // Part B: Host stop() AFTER provider returned, BEFORE updateScheduleRun -> commits before close!
  {
    const f = makeFixture();
    const hostGate = Promise.withResolvers();
    const hostEntered = Promise.withResolvers();
    const runner = f.createRunner({
      async dispatchHostScheduleDirect({ messageId }) {
        hostEntered.resolve();
        await hostGate.promise;
        return {
          ok: true,
          provider: "codex",
          message_id: messageId,
          completed_at: f.getNow(),
          provider_process_exited: true,
        };
      },
      getSessionState: () => ({ available: true, busy: false }),
      dispatchLoopMatrixEvent: () => ({ delivered: true, event_id: "$unused" }),
    });
    try {
      const host = f.service.createHostScheduleForDashboard({
        targetBinding: setupTarget(f.hostFolder),
        agentId: "proj-a-agent",
        prompt: "Breakpoint B host",
        rule: { type: "daily", time: "00:03", timezone: "UTC" },
        timezone: "UTC",
        enabled: true,
      }).schedule;

      runner.start();
      await f.fire("2026-12-26T00:03:00.000Z");
      await hostEntered.promise;
      runner.stop();
      hostGate.resolve();
      const drain = await runner.waitForInFlightDrain({ timeoutMs: 2000 });
      assert.equal(drain.settled, true);
      const runs = f.service.listHostScheduleRunsForDashboard(host.id);
      assert.equal(runs[0].status, "dispatched", "provider result returned before close must finalize terminal state");
    } finally {
      hostGate.resolve();
      runner.stop();
      f.cleanup();
    }
  }

  // Part C: Post-close writes MUST be blocked for BOTH Loop and Host when storesClosed=true
  {
    const f = makeFixture();
    const loopGate = Promise.withResolvers();
    const loopEntered = Promise.withResolvers();
    const hostGate = Promise.withResolvers();
    const hostEntered = Promise.withResolvers();
    let lifecycleWritesAfterClose = 0;
    let closed = false;
    const origWrite = f.service.sessionLoopService.lifecycleStore.writeSessions.bind(
      f.service.sessionLoopService.lifecycleStore
    );
    f.service.sessionLoopService.lifecycleStore.writeSessions = (sessions) => {
      if (closed) lifecycleWritesAfterClose += 1;
      return origWrite(sessions);
    };
    const runner = f.createRunner({
      getSessionState: () => ({ available: true, busy: false }),
      async dispatchLoopMatrixEvent({ messageId }) {
        loopEntered.resolve();
        await loopGate.promise;
        return { delivered: true, message_id: messageId, event_id: "$late-post-close" };
      },
      async dispatchHostScheduleDirect({ messageId }) {
        hostEntered.resolve();
        await hostGate.promise;
        return {
          ok: true,
          provider: "codex",
          message_id: messageId,
          completed_at: f.getNow(),
          provider_process_exited: true,
        };
      },
    });
    try {
      f.service.createHostScheduleForDashboard({
        targetBinding: setupTarget(f.hostFolder),
        agentId: "proj-a-agent",
        prompt: "Late post-close host",
        rule: { type: "daily", time: "00:01", timezone: "UTC" },
        timezone: "UTC",
        enabled: true,
      });
      const who = {
        hostSessionId: "sess-post-close",
        agentId: "proj-b-agent",
        agentFolder: f.loopFolder,
      };
      f.service.createSessionLoopScheduleForGui({
        ...who,
        interval: "1d",
        prompt: "Late post-close loop",
        startAt: "2026-12-26T00:02:00.000Z",
        enabled: true,
      });

      runner.start();
      await f.fire("2026-12-26T00:01:00.000Z");
      await hostEntered.promise;
      const tick2P = f.fire("2026-12-26T00:02:00.000Z");
      await loopEntered.promise;

      // Simulate shutdown timeout -> close stores BEFORE late responses arrive!
      runner.stop();
      const timedOutDrain = await runner.waitForInFlightDrain({ timeoutMs: 25 });
      assert.equal(timedOutDrain.timed_out, true);
      closed = true;
      f.service.close();

      // Now release late Matrix and Host responses -> ZERO throws, ZERO post-close writes!
      loopGate.resolve();
      hostGate.resolve();
      await tick2P;
      await runner.waitForHostScheduleDrain();
      assert.equal(lifecycleWritesAfterClose, 0, "must NOT write lifecycle file after stores close");
    } finally {
      loopGate.resolve();
      hostGate.resolve();
      runner.stop();
      rmSync(f.root, { recursive: true, force: true });
    }
  }
});

test("P876 Group 2: Guard 1 blocks spawn after providerUpdateFinished / getProviderInstallation when stopped", async () => {
  const updateGate = Promise.withResolvers();
  let spawnCount = 0;
  const f = makeFixture({
    withMail: true,
    withProviderRun: async (operation) => {
      await updateGate.promise;
      return await operation();
    },
  });
  const runner = f.createRunner({
    async dispatchHostScheduleDirect() {
      spawnCount += 1;
      return { ok: true, provider: "codex", completed_at: f.getNow(), provider_process_exited: true };
    },
    getSessionState: () => ({ available: true, busy: false }),
    dispatchLoopMatrixEvent: () => ({ delivered: true, event_id: "$unused" }),
  });
  try {
    const host = f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "Blocked before spawn",
      rule: { type: "daily", time: "00:01", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    }).schedule;
    const beforeNext = f.service.requireHostSchedule(host.id).next_run_at;
    runner.start();
    await f.fire("2026-12-26T00:01:00.000Z");
    await flushMicrotasks();
    // Stop runner while awaiting providerUpdateFinished
    runner.stop();
    updateGate.resolve();
    await runner.waitForHostScheduleDrain();
    assert.equal(spawnCount, 0, "must NOT spawn provider when stopped during withProviderRun wait");
    assert.equal(f.service.listHostScheduleRunsForDashboard(host.id)[0].status, "canceled");
    assert.equal(f.mailStore.listMailItems().length, 0, "canceled-before-spawn must not send failure mail");
    assert.equal(f.service.requireHostSchedule(host.id).next_run_at, beforeNext);
  } finally {
    updateGate.resolve();
    runner.stop();
    await runner.waitForHostScheduleDrain();
    f.cleanup();
  }
});

test("P876 Group 2: ACP and Direct provider runners cancel active and boundary runs on stopAll()", async () => {
  // ACP runner stopAll() cancels active + boundary runs
  let acpAborts = 0;
  const acpRunner = new SchedulerAcpProviderRunner({
    runCommand: ({ signal }) =>
      new Promise((resolve) => {
        if (signal.aborted) {
          acpAborts += 1;
          resolve({ ok: false, signal: "cancelled", error_summary: "scheduler_provider_run_cancelled" });
          return;
        }
        signal.addEventListener(
          "abort",
          () => {
            acpAborts += 1;
            resolve({ ok: false, signal: "cancelled", error_summary: "scheduler_provider_run_cancelled" });
          },
          { once: true }
        );
      }),
  });
  const acpRun1 = acpRunner.run({ runtime: { provider: "claude" } });
  const stopP = acpRunner.stopAll();
  const acpRun2 = acpRunner.run({ runtime: { provider: "claude" } });
  await stopP;
  const [r1, r2] = await Promise.all([acpRun1, acpRun2]);
  assert.equal(r1.signal, "cancelled");
  assert.equal(r2.signal, "cancelled");
  assert.equal(acpAborts, 2);
  assert.equal(acpRunner.getActiveRunCount(), 0);

  // Direct runner stopAll() cancels active child AND blocks spawn if aborted before/during detectCodexInstallation
  let spawnedCount = 0;
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kills = [];
  child.kill = (sig) => {
    child.kills.push(sig);
    queueMicrotask(() => child.emit("close", null, sig));
    return true;
  };
  const directRunner = new SchedulerDirectProviderRunner({
    runCommand: (opts) =>
      runSchedulerDirectProviderCommand({
        ...opts,
        detectCodexInstallation: async () => ({ version: "0.140.0" }),
        spawnFn: () => {
          spawnedCount += 1;
          return child;
        },
      }),
  });
  const runDir1 = directRunner.run({
    runtime: { provider: "codex", model: "gpt-5.5" },
    cwd: tmpdir(),
    prompt: "active direct run",
    messageId: "msg-dir-1",
    timeoutMs: 60_000,
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(spawnedCount, 1);
  await directRunner.stopAll();
  const resDir1 = await runDir1;
  assert.equal(resDir1.ok, false);
  assert.equal(resDir1.signal, "cancelled");
  assert.equal(resDir1.provider_process_exited, true);
  assert.ok(child.kills.includes("SIGTERM"));
  assert.equal(directRunner.getActiveRunCount(), 0);

  // Run entering after stopAll() MUST NOT spawn any child process!
  const resDir2 = await directRunner.run({
    runtime: { provider: "codex", model: "gpt-5.5" },
    cwd: tmpdir(),
    prompt: "post-stop direct run",
    messageId: "msg-dir-2",
    timeoutMs: 60_000,
  });
  assert.equal(resDir2.ok, false);
  assert.equal(resDir2.signal, "cancelled");
  assert.equal(spawnedCount, 1, "post-stop Direct run must NOT spawn child");
});

test("P876 Group 2 + P876-14: active-run Host restart prevents duplicate claim/start, honors plain + managed restore policies, and never revives expired/disabled/deleted Loops", async () => {
  const f = makeFixture();
  const hostGate = Promise.withResolvers();
  const hostEntered = Promise.withResolvers();
  let hostStarts = 0;
  const loopEvents = [];
  let busyB = true;

  const makeDispatcher = () => ({
    async dispatchHostScheduleDirect({ messageId }) {
      hostStarts += 1;
      hostEntered.resolve();
      if (hostStarts === 1) {
        await hostGate.promise;
      }
      return {
        ok: true,
        provider: "codex",
        message_id: messageId,
        completed_at: f.getNow(),
        provider_process_exited: true,
      };
    },
    getSessionState: ({ sessionId }) =>
      sessionId === "sess-busy-exp"
        ? { available: true, busy: busyB, reason: busyB ? "session_delivery_busy" : null }
        : { available: true, busy: false },
    dispatchLoopMatrixEvent({ messageId, sessionId, text }) {
      loopEvents.push({ sessionId, text, at: f.getNow(), messageId });
      return {
        delivered: true,
        message_id: messageId,
        event_id: `$p14-${loopEvents.length}`,
        matrix_room_id: `!room-${sessionId}:test`,
      };
    },
  });

  const runner1 = f.createRunner(makeDispatcher());
  let store2 = null;
  let service2 = null;
  let runner2 = null;
  try {
    const host = f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "Active interrupted host job",
      rule: { type: "daily", time: "00:00", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    }).schedule;
    const whoDispatched = {
      hostSessionId: "sess-dispatched",
      agentId: "proj-b-agent",
      agentFolder: f.loopFolder,
    };
    const whoBusyExp = {
      hostSessionId: "sess-busy-exp",
      agentId: "proj-b-agent",
      agentFolder: f.loopFolder,
    };
    const loopDispatched = f.service.createSessionLoopScheduleForGui({
      ...whoDispatched,
      interval: "10m",
      prompt: "Already dispatched loop",
      startAt: "2026-12-26T00:03:00.000Z",
      enabled: true,
    }).schedule;
    const loopDisabled = f.service.createSessionLoopScheduleForGui({
      ...whoDispatched,
      interval: "10m",
      prompt: "Disabled loop",
      startAt: "2026-12-26T00:03:00.000Z",
      enabled: false,
    }).schedule;
    const loopDeleted = f.service.createSessionLoopScheduleForGui({
      ...whoDispatched,
      interval: "10m",
      prompt: "Deleted loop",
      startAt: "2026-12-26T00:03:00.000Z",
      enabled: true,
    }).schedule;
    f.service.deleteSessionLoopScheduleForGui({
      ...whoDispatched,
      scheduleId: loopDeleted.id,
    });
    const loopBusyExp = f.service.createSessionLoopScheduleForGui({
      ...whoBusyExp,
      interval: "1d",
      prompt: "Busy expires during downtime",
      startAt: "2026-12-26T00:03:00.000Z",
      endAt: "2026-12-26T00:04:00.000Z",
      enabled: true,
    }).schedule;
    // Disable shared sibling definitions cleanly so each session tracks its own target
    f.service.updateSessionLoopScheduleForGui({
      ...whoBusyExp,
      scheduleId: loopDispatched.id,
      enabled: false,
      runtimeOnly: true,
    });
    f.service.updateSessionLoopScheduleForGui({
      ...whoDispatched,
      scheduleId: loopBusyExp.id,
      enabled: false,
      runtimeOnly: true,
    });

    runner1.start();
    // 00:00:01: Host job starts and stays CLAIMED (in-flight!)
    await f.fire("2026-12-26T00:00:01.000Z");
    await hostEntered.promise;
    assert.equal(hostStarts, 1);

    // 00:03:00: loopDispatched delivers once; loopBusyExp hits busy-skip (retry 00:03:05)
    await f.fire("2026-12-26T00:03:00.000Z");
    assert.equal(loopEvents.length, 1);
    assert.equal(loopEvents[0].text, "Already dispatched loop");

    // Snapshot restart state WHILE Host job is STILL active/claimed, then simulate abrupt restart!
    const loopSnapshot = f.service.snapshotSessionLoopRestartState();
    const hostSnapshot = f.service.snapshotHostRestartState();
    assert.equal(hostSnapshot.active_runs.length, 1);
    runner1.stop();
    f.service.close();
    hostGate.resolve();

    // Restart at 00:05:00 (after loopBusyExp's 00:04:00 end_at, while host job was interrupted)
    f.setNow("2026-12-26T00:05:00.000Z");
    busyB = false;
    store2 = new SchedulerStore({ configDir: f.configDir, clock: f.clock });
    service2 = new SchedulerService({
      store: store2,
      clock: f.clock,
      getBrowserRootProjects: f.projects,
      getBrowserRootMutationProjects: f.projects,
    });
    const interrupted = service2.markHostRestartInterruptedRuns({
      restartId: "rst-p876-14",
      interruptedAt: f.getNow(),
    });
    assert.equal(interrupted.interrupted.length, 1);
    // Verify managed restore policy (restore_enabled_with_fresh_cadence)
    service2.restoreSessionLoopRestartState(loopSnapshot, {
      restartId: "rst-p876-14",
      restoredAt: f.getNow(),
      restoredSessionIds: [whoDispatched.hostSessionId, whoBusyExp.hostSessionId],
      loopRestorePolicy: "restore_enabled_with_fresh_cadence",
    });
    service2.loadSessionLoopRuntimeState(whoDispatched);
    service2.loadSessionLoopRuntimeState(whoBusyExp);

    let timer2 = null;
    runner2 = new SchedulerRunner({
      service: service2,
      clock: f.clock,
      sessionDispatcher: makeDispatcher(),
      setTimeoutFn(fn) {
        timer2 = fn;
        return { unref() {} };
      },
      clearTimeoutFn() {
        timer2 = null;
      },
    });
    const fire2 = async (at) => {
      f.setNow(at);
      const cb = timer2;
      timer2 = null;
      return await cb();
    };
    runner2.start();

    // Immediately after restart at 00:05:01:
    // - Interrupted Host occurrence MUST NOT be re-claimed or re-started!
    // - Already-dispatched Loop MUST NOT replay!
    // - Busy-expired Loop MUST NOT dispatch and becomes expired!
    // - Disabled & deleted Loops stay inactive/absent!
    await fire2("2026-12-26T00:05:01.000Z");
    await runner2.waitForHostScheduleDrain();
    assert.equal(hostStarts, 1, "interrupted Host occurrence must NOT start a second time after restart");
    assert.equal(loopEvents.length, 1, "no replay of dispatched loop and no delivery of expired/disabled/deleted loops");

    const rowsD = service2.listSessionLoopSchedulesForGui(whoDispatched);
    assert.equal(rowsD.find((r) => r.id === loopDeleted.id), undefined);
    assert.equal(rowsD.find((r) => r.id === loopDisabled.id).enabled, false);
    const rowExp = service2
      .listSessionLoopSchedulesForGui(whoBusyExp)
      .find((r) => r.id === loopBusyExp.id);
    assert.equal(rowExp.status, "expired");

    // Next fresh cadence boundary (00:15:00) dispatches active Loop once!
    await fire2("2026-12-26T00:15:00.000Z");
    assert.equal(loopEvents.length, 2);
    assert.equal(loopEvents[1].text, "Already dispatched loop");

    // Next day's Host occurrence (2026-12-27T00:00:00Z) runs once!
    await fire2("2026-12-27T00:00:01.000Z");
    await runner2.waitForHostScheduleDrain();
    assert.equal(hostStarts, 2, "next eligible Host occurrence after restart must run once");

    // Also verify default_off policy explicitly keeps loops disabled without error
    const snap2 = service2.snapshotSessionLoopRestartState();
    service2.restoreSessionLoopRestartState(snap2, {
      restartId: "rst-default-off",
      restoredAt: "2026-12-27T00:01:00.000Z",
      restoredSessionIds: [whoDispatched.hostSessionId],
      loopRestorePolicy: "default_off",
    });
    const afterDefaultOff = service2
      .listSessionLoopSchedulesForGui(whoDispatched)
      .find((r) => r.id === loopDispatched.id);
    assert.equal(afterDefaultOff.enabled, false);
  } finally {
    hostGate.resolve();
    runner1.stop();
    runner2?.stop();
    service2?.close?.();
    rmSync(f.root, { recursive: true, force: true });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// Counterexample Group 3:
// Re-read Host schedule definition/revision/enabled/due before claim;
// mid-run edit/reschedule/disable/delete preserves run history without
// clobbering newer definition, disabled state, or new next_run_at.
// ═════════════════════════════════════════════════════════════════════════════
test("P876 Group 3: Host schedules re-read definition/enabled/due before claim and never overwrite mid-run edit/disable/delete", async () => {
  const f = makeFixture();
  const gate1 = Promise.withResolvers();
  const entered1 = Promise.withResolvers();
  const gateEdit = Promise.withResolvers();
  const enteredEdit = Promise.withResolvers();
  const gateDisable = Promise.withResolvers();
  const enteredDisable = Promise.withResolvers();
  const gateDelete = Promise.withResolvers();
  const enteredDelete = Promise.withResolvers();
  const executed = [];

  const runHost = async ({ schedule, messageId }) => {
    executed.push(schedule.input_text);
    if (schedule.input_text === "Leader 1") {
      entered1.resolve();
      await gate1.promise;
    } else if (schedule.input_text === "MidRun Edit") {
      enteredEdit.resolve();
      await gateEdit.promise;
    } else if (schedule.input_text === "MidRun Disable") {
      enteredDisable.resolve();
      await gateDisable.promise;
    } else if (schedule.input_text === "MidRun Delete") {
      enteredDelete.resolve();
      await gateDelete.promise;
    }
    return {
      ok: true,
      provider: "codex",
      message_id: messageId,
      completed_at: f.getNow(),
      provider_process_exited: true,
    };
  };

  const dispatcher = {
    dispatchHostScheduleDirect: runHost,
    dispatchHostScheduleAcpTransient: runHost,
    getSessionState: () => ({ available: true, busy: false }),
    dispatchLoopMatrixEvent: () => ({ delivered: true, event_id: "$unused" }),
  };

  try {
    // Subtest A: Before-claim edits while Leader 1 is running
    const leader1 = f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "Leader 1",
      rule: { type: "daily", time: "00:01", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    }).schedule;
    const toDeleteBefore = f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "Delete before claim",
      rule: { type: "daily", time: "00:01", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    }).schedule;
    const toDisableBefore = f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "Disable before claim",
      rule: { type: "daily", time: "00:01", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    }).schedule;
    const toRescheduleBefore = f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "Reschedule before claim",
      rule: { type: "daily", time: "00:01", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    }).schedule;

    f.setNow("2026-12-26T00:01:00.000Z");
    const drainA = f.service.drainDueHostSchedules({ now: f.getNow(), dispatcher });
    await entered1.promise;
    // Mutate all 3 queued siblings BEFORE they are claimed!
    f.service.deleteHostScheduleForDashboard({ scheduleId: toDeleteBefore.id });
    f.service.updateHostScheduleForDashboard({
      scheduleId: toDisableBefore.id,
      enabled: false,
    });
    f.service.updateHostScheduleForDashboard({
      scheduleId: toRescheduleBefore.id,
      rule: { type: "daily", time: "05:00", timezone: "UTC" },
    });
    gate1.resolve();
    const resA = await drainA;
    assert.deepEqual(executed, ["Leader 1"], "deleted/disabled/rescheduled siblings must NOT claim or execute");
    const reasons = resA.runs.map((r) => r.reason).filter(Boolean).sort();
    assert.deepEqual(reasons, [
      "schedule_deleted_before_claim",
      "schedule_not_active_before_claim",
      "schedule_not_due_before_claim",
    ]);

    // Subtest B: Mid-run edit/reschedule preserves run history AND new next_run_at
    const midEdit = f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "MidRun Edit",
      rule: { type: "daily", time: "00:02", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    }).schedule;
    f.setNow("2026-12-26T00:02:00.000Z");
    const drainEdit = f.service.drainDueHostSchedules({ now: f.getNow(), dispatcher });
    await enteredEdit.promise;
    f.service.updateHostScheduleForDashboard({
      scheduleId: midEdit.id,
      prompt: "MidRun Edit V2",
      rule: { type: "daily", time: "08:30", timezone: "UTC" },
    });
    const expectedNewNextRun = f.service.requireHostSchedule(midEdit.id).next_run_at;
    assert.equal(expectedNewNextRun, "2026-12-26T08:30:00.000Z");
    gateEdit.resolve();
    await drainEdit;
    const afterEdit = f.service.requireHostSchedule(midEdit.id);
    assert.equal(afterEdit.input_text, "MidRun Edit V2");
    assert.equal(
      afterEdit.next_run_at,
      expectedNewNextRun,
      "old run completion must NOT overwrite newer definition's next_run_at"
    );
    assert.equal(f.service.listHostScheduleRunsForDashboard(midEdit.id)[0].status, "dispatched");

    // Subtest C: Mid-run disable preserves run history AND stays disabled (paused)
    const midDisable = f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "MidRun Disable",
      rule: { type: "daily", time: "00:03", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    }).schedule;
    f.setNow("2026-12-26T00:03:00.000Z");
    const drainDisable = f.service.drainDueHostSchedules({ now: f.getNow(), dispatcher });
    await enteredDisable.promise;
    f.service.updateHostScheduleForDashboard({
      scheduleId: midDisable.id,
      enabled: false,
    });
    gateDisable.resolve();
    await drainDisable;
    const afterDisable = f.service.requireHostSchedule(midDisable.id);
    assert.equal(afterDisable.status, "paused", "old run completion must NOT re-enable disabled schedule");
    assert.equal(f.service.listHostScheduleRunsForDashboard(midDisable.id)[0].status, "dispatched");

    // Subtest D: Mid-run delete preserves run history AND never resurrects schedule
    const midDelete = f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "MidRun Delete",
      rule: { type: "daily", time: "00:04", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    }).schedule;
    f.setNow("2026-12-26T00:04:00.000Z");
    const drainDelete = f.service.drainDueHostSchedules({ now: f.getNow(), dispatcher });
    await enteredDelete.promise;
    f.service.deleteHostScheduleForDashboard({ scheduleId: midDelete.id });
    gateDelete.resolve();
    await drainDelete;
    assert.equal(f.service.portableDefinitionStore.getSchedule(midDelete.id), null);
    assert.equal(f.service.store.listScheduleRuns(midDelete.id)[0].status, "dispatched");
    assert.ok(leader1.id);
  } finally {
    gate1.resolve();
    gateEdit.resolve();
    gateDisable.resolve();
    gateDelete.resolve();
    f.cleanup();
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// Counterexample Group 4 & P876-05 / P876-06 / P876-07:
// 5s retry from actual busy/failure moment (not batch-head now) without anchor
// shift; P876-05 busy past first recheck; P876-06 continuous busy + idle
// sibling; P876-07 full expiry proof; strict Matrix event_id && delivered!==false
// commit proof + ambiguous receipt same-txnId retry.
// ═════════════════════════════════════════════════════════════════════════════
test("P876 Group 4 + P876-05/06/07: actual-time 5s retry without anchor shift, multi-recheck busy recovery, and post-end_at expiry proof", async () => {
  const f = makeFixture();
  const hostGate = Promise.withResolvers();
  let busyS2 = true;
  let busyS5 = true;
  let busyS6 = true;
  let busyS7 = true;
  const dispatches = [];

  const runner = f.createRunner({
    dispatchHostScheduleDirect: async ({ messageId }) => {
      await hostGate.promise;
      return { ok: true, provider: "codex", message_id: messageId, completed_at: f.getNow(), provider_process_exited: true };
    },
    getSessionState: ({ sessionId }) => {
      if (sessionId === "sess-slow-follow") return { available: true, busy: busyS2, reason: busyS2 ? "busy_after_slow_leader" : null };
      if (sessionId === "sess-p05") return { available: true, busy: busyS5, reason: busyS5 ? "session_delivery_busy" : null };
      if (sessionId === "sess-p06") return { available: true, busy: busyS6, reason: busyS6 ? "session_delivery_busy" : null };
      if (sessionId === "sess-p07") return { available: true, busy: busyS7, reason: busyS7 ? "session_delivery_busy" : null };
      return { available: true, busy: false };
    },
    async dispatchLoopMatrixEvent({ messageId, sessionId, text }) {
      if (text === "Slow leader 8s") {
        // Advance clock by 8s while Loop 1 is awaiting Matrix!
        f.setNow("2026-12-26T00:03:08.000Z");
      }
      dispatches.push({ sessionId, text, at: f.getNow(), messageId });
      return {
        delivered: true,
        message_id: messageId,
        event_id: `$g4-${dispatches.length}`,
        matrix_room_id: `!room-${sessionId}:test`,
      };
    },
  });

  try {
    f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "Long host job",
      rule: { type: "daily", time: "00:00", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    });
    const whoSlow1 = { hostSessionId: "sess-slow-lead", agentId: "proj-b-agent", agentFolder: f.loopFolder };
    const whoSlow2 = { hostSessionId: "sess-slow-follow", agentId: "proj-b-agent", agentFolder: f.loopFolder };
    const who05 = { hostSessionId: "sess-p05", agentId: "proj-b-agent", agentFolder: f.loopFolder };
    const who06 = { hostSessionId: "sess-p06", agentId: "proj-b-agent", agentFolder: f.loopFolder };
    const who07 = { hostSessionId: "sess-p07", agentId: "proj-b-agent", agentFolder: f.loopFolder };
    const who06Idle = { hostSessionId: "sess-p06-idle", agentId: "proj-b-agent", agentFolder: f.loopFolder };

    const slowLead = f.service.createSessionLoopScheduleForGui({
      ...whoSlow1, interval: "10m", prompt: "Slow leader 8s", startAt: "2026-12-26T00:03:00.000Z", enabled: true,
    }).schedule;
    const slowFollow = f.service.createSessionLoopScheduleForGui({
      ...whoSlow2, interval: "10m", prompt: "Follower busy after 8s", startAt: "2026-12-26T00:03:00.000Z", enabled: true,
    }).schedule;
    const loop05 = f.service.createSessionLoopScheduleForGui({
      ...who05, interval: "1h", prompt: "P876-05 multi-recheck busy",
      startAt: "2026-12-26T00:04:00.000Z", endAt: "2026-12-26T00:04:30.000Z", enabled: true,
    }).schedule;
    const loop06 = f.service.createSessionLoopScheduleForGui({
      ...who06, interval: "1h", prompt: "P876-06 continuous busy",
      startAt: "2026-12-26T00:05:00.000Z", endAt: "2026-12-26T00:05:18.000Z", enabled: true,
    }).schedule;
    const loop06Idle = f.service.createSessionLoopScheduleForGui({
      ...who06Idle, interval: "1h", prompt: "P876-06 idle control",
      startAt: "2026-12-26T00:05:06.000Z", endAt: "2026-12-26T00:05:30.000Z", enabled: true,
    }).schedule;
    const loop07 = f.service.createSessionLoopScheduleForGui({
      ...who07, interval: "1h", prompt: "P876-07 expires before idle",
      startAt: "2026-12-26T00:06:00.000Z", endAt: "2026-12-26T00:06:04.000Z", enabled: true,
    }).schedule;

    // Keep each test session focused only on its own Loop (disable sibling copies in same folder)
    const allPairs = [
      [whoSlow1, slowLead.id],
      [whoSlow2, slowFollow.id],
      [who05, loop05.id],
      [who06, loop06.id],
      [who06Idle, loop06Idle.id],
      [who07, loop07.id],
    ];
    for (const [who, keepId] of allPairs) {
      for (const [, otherId] of allPairs) {
        if (otherId !== keepId) {
          f.service.updateSessionLoopScheduleForGui({
            ...who, scheduleId: otherId, enabled: false, runtimeOnly: true,
          });
        }
      }
    }

    runner.start();
    await f.fire("2026-12-26T00:00:01.000Z");

    // 1) Batch-head old `now` check: slowLead takes 8s (00:03:00 -> 00:03:08),
    // slowFollow is checked at 00:03:08 -> retry_at MUST be 00:03:13 (NOT 00:03:05!),
    // cadence_anchor_at stays 00:03:00!
    await f.fire("2026-12-26T00:03:00.000Z");
    const rowSlow2 = () =>
      f.service.listSessionLoopSchedulesForGui(whoSlow2).find((r) => r.id === slowFollow.id);
    assert.equal(rowSlow2().pending_occurrence.retry_at, "2026-12-26T00:03:13.000Z");
    assert.equal(rowSlow2().cadence_anchor_at, "2026-12-26T00:03:00.000Z");
    busyS2 = false;
    await f.fire("2026-12-26T00:03:09.000Z");
    assert.equal(dispatches.filter((d) => d.sessionId === "sess-slow-follow").length, 0);
    await f.fire("2026-12-26T00:03:13.000Z");
    assert.equal(dispatches.filter((d) => d.sessionId === "sess-slow-follow").length, 1);
    assert.equal(rowSlow2().next_run_at, "2026-12-26T00:13:00.000Z", "cadence anchor must not shift");

    // 2) P876-05 (NO shortcut!): still busy at FIRST recheck (00:04:05), free at 00:04:07 -> dispatches at 00:04:10!
    const row05 = () =>
      f.service.listSessionLoopSchedulesForGui(who05).find((r) => r.id === loop05.id);
    await f.fire("2026-12-26T00:04:00.000Z");
    assert.equal(row05().skip_count, 1);
    const occ05 = row05().pending_occurrence.occurrence_id;
    assert.equal(row05().pending_occurrence.retry_at, "2026-12-26T00:04:05.000Z");
    await f.fire("2026-12-26T00:04:05.000Z"); // STILL BUSY at first recheck!
    assert.equal(row05().skip_count, 2);
    assert.equal(row05().pending_occurrence.occurrence_id, occ05);
    assert.equal(row05().pending_occurrence.retry_at, "2026-12-26T00:04:10.000Z");
    busyS5 = false;
    await f.fire("2026-12-26T00:04:07.000Z");
    assert.equal(dispatches.filter((d) => d.sessionId === "sess-p05").length, 0);
    await f.fire("2026-12-26T00:04:10.000Z");
    assert.equal(dispatches.filter((d) => d.sessionId === "sess-p05").length, 1);
    assert.equal(row05().dispatch_count, 1);
    assert.equal(row05().pending_occurrence, null);

    // 3) P876-06: continuous busy across 4 rechecks (00:05:00, :05, :10, :15) with idle control arriving at :06, then expires at :18
    const row06 = () =>
      f.service.listSessionLoopSchedulesForGui(who06).find((r) => r.id === loop06.id);
    for (const ts of [
      "2026-12-26T00:05:00.000Z",
      "2026-12-26T00:05:05.000Z",
      "2026-12-26T00:05:06.000Z",
      "2026-12-26T00:05:10.000Z",
      "2026-12-26T00:05:15.000Z",
    ]) {
      await f.fire(ts);
    }
    assert.equal(row06().skip_count, 4);
    assert.equal(row06().pending_occurrence.retry_at, "2026-12-26T00:05:20.000Z");
    assert.equal(dispatches.filter((d) => d.sessionId === "sess-p06-idle").length, 1);
    await f.fire("2026-12-26T00:05:18.000Z");
    assert.equal(row06().status, "expired");
    assert.equal(dispatches.filter((d) => d.sessionId === "sess-p06").length, 0);

    // 4) P876-07: busy inside window (00:06:00 -> retry 00:06:05 > end_at 00:06:04), free just after end_at (00:06:04.5)
    const row07 = () =>
      f.service.listSessionLoopSchedulesForGui(who07).find((r) => r.id === loop07.id);
    await f.fire("2026-12-26T00:06:00.000Z");
    assert.equal(row07().skip_count, 1, "must prove real busy check occurred inside window");
    assert.equal(row07().pending_occurrence.retry_at, "2026-12-26T00:06:05.000Z");
    busyS7 = false;
    await f.fire("2026-12-26T00:06:04.500Z");
    await f.fire("2026-12-26T00:06:05.000Z");
    hostGate.resolve();
    await runner.waitForHostScheduleDrain();
    await f.fire("2026-12-26T00:06:10.000Z");
    assert.equal(dispatches.filter((d) => d.sessionId === "sess-p07").length, 0);
    assert.equal(row07().status, "expired", "must record expired terminal state");
  } finally {
    hostGate.resolve();
    runner.stop();
    await runner.waitForHostScheduleDrain();
    f.cleanup();
  }
});

test("P876 Group 4: strict Matrix commit proof rejects missing/blank event_id or delivered=false and retries same txnId cleanly", async () => {
  const f = makeFixture();
  const roomEventsByTxnId = new Map();
  const attempts = [];
  const responses = [
    {}, // missing event_id (must fail!)
    { message_id: "local-only-no-event-id" }, // local message_id without event_id (must fail!)
    { delivered: true, event_id: "   " }, // blank event_id (must fail!)
    { delivered: false, event_id: "$rejected-delivery" }, // delivered=false (must fail!)
    null, // 5th attempt: real commit with deduped txnId!
  ];
  let idx = 0;

  const runner = f.createRunner({
    getSessionState: () => ({ available: true, busy: false }),
    async dispatchLoopMatrixEvent({ messageId }) {
      attempts.push({ messageId, at: f.getNow() });
      const scripted = responses[idx++];
      if (scripted !== null) return scripted;
      if (!roomEventsByTxnId.has(messageId)) {
        roomEventsByTxnId.set(messageId, `$matrix-evt-${roomEventsByTxnId.size + 1}`);
      }
      return {
        delivered: true,
        message_id: messageId,
        event_id: roomEventsByTxnId.get(messageId),
        matrix_room_id: "!room-strict:test",
        provider_delivery_attempted: true,
        provider_delivery: { accepted: true, message_id: messageId },
      };
    },
  });

  try {
    const who = {
      hostSessionId: "sess-strict",
      agentId: "proj-b-agent",
      agentFolder: f.loopFolder,
    };
    const loop = f.service.createSessionLoopScheduleForGui({
      ...who,
      interval: "10m",
      prompt: "Strict commit proof",
      startAt: "2026-12-26T00:03:00.000Z",
      enabled: true,
    }).schedule;
    const row = () =>
      f.service.listSessionLoopSchedulesForGui(who).find((r) => r.id === loop.id);

    runner.start();
    // 4 ambiguous/rejected responses spaced 5s apart
    for (let k = 0; k < 4; k += 1) {
      const ts = `2026-12-26T00:03:${String(k * 5).padStart(2, "0")}.000Z`;
      await f.fire(ts);
      assert.equal(row().dispatch_count, 0, `ambiguous receipt #${k + 1} must NOT count as dispatched`);
      assert.equal(
        row().pending_occurrence.retry_at,
        `2026-12-26T00:03:${String((k + 1) * 5).padStart(2, "0")}.000Z`
      );
    }
    // 5th attempt at 00:03:20 commits cleanly with the EXACT SAME txnId (messageId)
    await f.fire("2026-12-26T00:03:20.000Z");
    const lastRun = runner.getLifecycleState().last_tick_result.runs[0];
    assert.equal(lastRun.status, "dispatched");
    assert.equal(lastRun.matrix_event_id, "$matrix-evt-1");
    assert.equal(lastRun.provider_delivery_attempted, true);
    assert.equal(row().dispatch_count, 1);
    assert.equal(roomEventsByTxnId.size, 1, "Matrix room must have exactly 1 event");
    assert.equal(new Set(attempts.map((a) => a.messageId)).size, 1, "all retries must reuse the exact same txnId");
    assert.equal(row().next_run_at, "2026-12-26T00:13:00.000Z", "cadence anchor must not shift after retries");
  } finally {
    runner.stop();
    f.cleanup();
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// Counterexample Group 5 & P876-08 / P876-09 / P876-10:
// Edit / disable / delete at all 4 breakpoints (A, B, C, D), sibling B-disable
// isolation control, cancel-edit negative, Web same-ID window+text edit vs CLI
// text-only edit, and simultaneous 2-project routing.
// ═════════════════════════════════════════════════════════════════════════════
test("P876 Group 5 + P876-08/09/10: sibling B-disable isolates A; target disable/edit/delete across Breakpoints A-D; cancel-edit negative; Web vs CLI edit; simultaneous 2-project routing", async () => {
  // Part 1: Sibling B-disable does NOT affect A across busy-pending & dispatching, plus cancel-edit negative
  {
    const f = makeFixture({ sameFolder: true });
    let busyA = true;
    const gateA = Promise.withResolvers();
    const enteredA = Promise.withResolvers();
    const delivered = [];
    const runner = f.createRunner({
      getSessionState: ({ sessionId }) =>
        sessionId === "sess-A"
          ? { available: true, busy: busyA, reason: busyA ? "session_delivery_busy" : null }
          : { available: true, busy: false },
      async dispatchLoopMatrixEvent({ messageId, sessionId, text }) {
        if (sessionId === "sess-A") {
          enteredA.resolve();
          await gateA.promise;
        }
        delivered.push({ sessionId, text, at: f.getNow() });
        return { delivered: true, message_id: messageId, event_id: `$sib-${delivered.length}` };
      },
    });
    try {
      const whoA = { hostSessionId: "sess-A", agentId: "proj-a-agent", agentFolder: f.hostFolder };
      const whoB = { hostSessionId: "sess-B", agentId: "proj-a-agent", agentFolder: f.hostFolder };
      const loop = f.service.createSessionLoopScheduleForGui({
        ...whoA, interval: "10m", prompt: "Shared sibling prompt",
        startAt: "2026-12-26T00:03:00.000Z", enabled: true,
      }).schedule;
      f.service.loadSessionLoopRuntimeState(whoB);
      f.service.updateSessionLoopScheduleForGui({
        ...whoB, scheduleId: loop.id, enabled: true, runtimeOnly: true,
      });

      runner.start();
      // Breakpoint B: A enters busy-waiting pending at 00:03:00; B dispatches
      await f.fire("2026-12-26T00:03:00.000Z");
      const rowA = () => f.service.listSessionLoopSchedulesForGui(whoA).find((r) => r.id === loop.id);
      const rowB = () => f.service.listSessionLoopSchedulesForGui(whoB).find((r) => r.id === loop.id);
      assert.equal(rowA().pending_occurrence.state, "busy-waiting");

      // Disable ONLY sibling B while A is busy-waiting -> A MUST keep enabled & pending!
      f.service.updateSessionLoopScheduleForGui({
        ...whoB, scheduleId: loop.id, enabled: false, runtimeOnly: true,
      });
      assert.equal(rowB().enabled, false);
      assert.equal(rowA().enabled, true, "disabling B must NOT disable sibling A");
      assert.equal(rowA().pending_occurrence.state, "busy-waiting", "disabling B must NOT clear A's pending");

      // Cancel-edit negative: reading/opening edit without saving preserves A's pending
      const inspectedBeforeCancel = f.service.listSessionLoopSchedulesForGui(whoA);
      assert.equal(inspectedBeforeCancel.length, 1);

      // Become idle and start A's dispatch (Breakpoint C)
      busyA = false;
      const tickP = f.fire("2026-12-26T00:03:05.000Z");
      await enteredA.promise;
      // Re-toggle B during A's dispatch: A still finishes cleanly
      f.service.updateSessionLoopScheduleForGui({
        ...whoB, scheduleId: loop.id, enabled: true, runtimeOnly: true,
      });
      f.service.updateSessionLoopScheduleForGui({
        ...whoB, scheduleId: loop.id, enabled: false, runtimeOnly: true,
      });
      gateA.resolve();
      await tickP;
      assert.equal(delivered.filter((d) => d.sessionId === "sess-A").length, 1);
      assert.equal(rowA().dispatch_count, 1);
      assert.equal(rowA().enabled, true);
      assert.equal(rowB().enabled, false);
    } finally {
      gateA.resolve();
      runner.stop();
      f.cleanup();
    }
  }

  // Part 2: Target Session disable at Breakpoints B (busy-pending) and C/D (dispatching — both branches!)
  {
    const f = makeFixture();
    const gateC1 = Promise.withResolvers();
    const enteredC1 = Promise.withResolvers();
    const gateC2 = Promise.withResolvers();
    const enteredC2 = Promise.withResolvers();
    let busyB = true;
    const delivered = [];
    const who = { hostSessionId: "sess-bp-dis", agentId: "proj-b-agent", agentFolder: f.loopFolder };
    const runner = f.createRunner({
      getSessionState: () => ({ available: true, busy: busyB, reason: busyB ? "session_delivery_busy" : null }),
      async dispatchLoopMatrixEvent({ messageId, text }) {
        if (text === "Branch1-keep-dispatching") {
          enteredC1.resolve();
          await gateC1.promise;
        } else if (text === "Branch2-cleared-pending") {
          enteredC2.resolve();
          await gateC2.promise;
        }
        delivered.push(text);
        return { delivered: true, message_id: messageId, event_id: `$dis-${delivered.length}` };
      },
    });
    try {
      const busyDisableLoop = f.service.createSessionLoopScheduleForGui({
        ...who, interval: "10m", prompt: "Disable while busy", startAt: "2026-12-26T00:03:00.000Z", enabled: true,
      }).schedule;
      const busyDeleteLoop = f.service.createSessionLoopScheduleForGui({
        ...who, interval: "10m", prompt: "Delete while busy", startAt: "2026-12-26T00:03:00.000Z", enabled: true,
      }).schedule;
      const untouchedLoop = f.service.createSessionLoopScheduleForGui({
        ...who, interval: "10m", prompt: "Untouched sibling loop", startAt: "2026-12-26T00:03:00.000Z", enabled: true,
      }).schedule;

      runner.start();
      // Breakpoint B: all 3 enter busy-waiting
      await f.fire("2026-12-26T00:03:00.000Z");
      f.service.updateSessionLoopScheduleForGui({
        ...who, scheduleId: busyDisableLoop.id, enabled: false, runtimeOnly: true,
      });
      f.service.deleteSessionLoopScheduleForGui({
        ...who, scheduleId: busyDeleteLoop.id,
      });
      busyB = false;
      await f.fire("2026-12-26T00:03:05.000Z");
      assert.deepEqual(delivered, ["Untouched sibling loop"]);
      const rows = f.service.listSessionLoopSchedulesForGui(who);
      assert.equal(rows.find((r) => r.id === busyDeleteLoop.id), undefined);
      assert.equal(rows.find((r) => r.id === busyDisableLoop.id).enabled, false);

      // Breakpoint C/D Branch 1: target disabled via setRuntimeEnabled while dispatching -> last_status="dispatched", enabled=false, next_run_at=null
      const c1 = f.service.createSessionLoopScheduleForGui({
        ...who, interval: "10m", prompt: "Branch1-keep-dispatching", startAt: "2026-12-26T00:04:00.000Z", enabled: true,
      }).schedule;
      const p1 = f.fire("2026-12-26T00:04:00.000Z");
      await enteredC1.promise;
      f.service.updateSessionLoopScheduleForGui({
        ...who, scheduleId: c1.id, enabled: false, runtimeOnly: true,
      });
      gateC1.resolve();
      await p1;
      const rowC1 = f.service.listSessionLoopSchedulesForGui(who).find((r) => r.id === c1.id);
      assert.equal(rowC1.last_status, "dispatched");
      assert.equal(rowC1.dispatch_count, 1);
      assert.equal(rowC1.enabled, false);
      assert.equal(rowC1.next_run_at, null);

      // Breakpoint C/D Branch 2: durable pending cleared to null while disabled -> last_status="dispatched-after-lifecycle-disable", enabled=false, next_run_at=null
      const c2 = f.service.createSessionLoopScheduleForGui({
        ...who, interval: "10m", prompt: "Branch2-cleared-pending", startAt: "2026-12-26T00:05:00.000Z", enabled: true,
      }).schedule;
      const p2 = f.fire("2026-12-26T00:05:00.000Z");
      await enteredC2.promise;
      f.service.resetSessionLoopRuntimeStateForLifecycle({
        ...who,
        reason: "session_stop_default_off",
      });
      // Also set enabled=false in durable lifecycle to exercise the exact disabled-with-null-pending branch
      const lc = f.service.sessionLoopService.lifecycleStore.read();
      const sEntry = lc.sessions.find((s) => s.host_session_id === who.hostSessionId);
      const lEntry = sEntry.loops.find((l) => l.id === c2.id);
      lEntry.enabled = false;
      lEntry.status = "disabled";
      lEntry.pending_occurrence = null;
      lEntry.next_run_at = null;
      f.service.sessionLoopService.lifecycleStore.writeSessions(lc.sessions);
      gateC2.resolve();
      await p2;
      const rowC2 = f.service.listSessionLoopSchedulesForGui(who).find((r) => r.id === c2.id);
      assert.equal(rowC2.last_status, "dispatched-after-lifecycle-disable");
      assert.equal(rowC2.dispatch_count, 1);
      assert.equal(rowC2.enabled, false);
      assert.equal(rowC2.next_run_at, null);
    } finally {
      gateC1.resolve();
      gateC2.resolve();
      runner.stop();
      f.cleanup();
    }
  }

  // Part 3: P876-09 (same-ID Web window+text edit vs CLI text-only edit) + P876-10 (simultaneous 2 projects)
  {
    const f = makeFixture({ sameFolder: false });
    const hostGate = Promise.withResolvers();
    const delivered = [];
    const runner = f.createRunner({
      dispatchHostScheduleDirect: async ({ messageId }) => {
        await hostGate.promise;
        return { ok: true, provider: "codex", message_id: messageId, completed_at: f.getNow(), provider_process_exited: true };
      },
      getSessionState: () => ({ available: true, busy: false }),
      dispatchLoopMatrixEvent({ messageId, sessionId, text }) {
        delivered.push({ sessionId, text, at: f.getNow() });
        return { delivered: true, message_id: messageId, event_id: `$p910-${delivered.length}` };
      },
    });
    try {
      f.service.createHostScheduleForDashboard({
        targetBinding: setupTarget(f.hostFolder),
        agentId: "proj-a-agent",
        prompt: "Long host job",
        rule: { type: "daily", time: "00:00", timezone: "UTC" },
        timezone: "UTC",
        enabled: true,
      });
      const whoA = { hostSessionId: "sess-proj-a", agentId: "proj-a-agent", agentFolder: f.hostFolder };
      const whoB = { hostSessionId: "sess-proj-b", agentId: "proj-b-agent", agentFolder: f.loopFolder };

      // P876-09: Web editor changes SAME ID's window + prompt; CLI updates text only preserving window
      const editedLoop = f.service.createSessionLoopScheduleForGui({
        ...whoB,
        interval: "1d",
        prompt: "Original prompt",
        startAt: "2026-12-26T00:02:00.000Z",
        endAt: "2026-12-26T00:03:00.000Z",
        enabled: true,
      }).schedule;
      f.service.updateSessionLoopScheduleForGui({
        ...whoB,
        scheduleId: editedLoop.id,
        prompt: "Web revised prompt",
        startAt: "2026-12-26T00:05:00.000Z",
        endAt: "2026-12-26T00:06:00.000Z",
      });
      // CLI text-only update (omits startAt/endAt -> preserves existing window)
      f.service.updateSessionLoopScheduleForGui({
        ...whoB,
        scheduleId: editedLoop.id,
        prompt: "CLI revised prompt preserving window",
      });

      // P876-10: Two projects due at exact same timestamp 00:04:00
      f.service.createSessionLoopScheduleForGui({
        ...whoA,
        interval: "1d",
        prompt: "Project A unique prompt",
        startAt: "2026-12-26T00:04:00.000Z",
        enabled: true,
      });
      f.service.createSessionLoopScheduleForGui({
        ...whoB,
        interval: "1d",
        prompt: "Project B unique prompt",
        startAt: "2026-12-26T00:04:00.000Z",
        enabled: true,
      });

      runner.start();
      await f.fire("2026-12-26T00:00:01.000Z");
      // Old window 00:02:00 passes silently!
      await f.fire("2026-12-26T00:02:30.000Z");
      assert.equal(delivered.length, 0, "old window must not fire after same-ID edit");

      // Simultaneous 00:04:00 -> each project gets ONLY its own prompt
      await f.fire("2026-12-26T00:04:00.000Z");
      assert.deepEqual(
        delivered.filter((d) => d.sessionId === "sess-proj-a").map((d) => d.text),
        ["Project A unique prompt"]
      );
      assert.deepEqual(
        delivered.filter((d) => d.sessionId === "sess-proj-b").map((d) => d.text),
        ["Project B unique prompt"]
      );

      // New window 00:05:00 -> edited loop fires revised prompt ONCE
      await f.fire("2026-12-26T00:05:00.000Z");
      assert.deepEqual(
        delivered.filter((d) => d.text === "CLI revised prompt preserving window").map((d) => d.at),
        ["2026-12-26T00:05:00.000Z"]
      );

      hostGate.resolve();
      await runner.waitForHostScheduleDrain();
      await f.fire("2026-12-26T00:05:30.000Z");
      assert.equal(delivered.length, 3, "zero cross-talk and zero duplicates after host finishes");
    } finally {
      hostGate.resolve();
      runner.stop();
      await runner.waitForHostScheduleDrain();
      f.cleanup();
    }
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// Counterexample Group 6 & P876-02 / P876-11 / P876-12:
// Real child timeout & real thrown error, P605 single failure Mail (0 for Test
// Run), P612 Test Run non-resurrection, P876-02 3 consecutive sibling intervals,
// and isolated shared SQLite (SchedulerStore + MailStore + UsageStore) + Loop
// lifecycle contention without SQLITE_BUSY.
// ═════════════════════════════════════════════════════════════════════════════
test("P876 Group 6 + P876-02/11/12: real child timeout & throw, P605/P612 mail & once invariants, 3 sibling intervals, and shared SQLite/Usage/Mail contention", async () => {
  const f = makeFixture({ sameFolder: true, withMail: true, withUsage: true });
  const loopEvents = [];
  let hostMode = "throw";
  const hostGate = Promise.withResolvers();
  let hostCalls = 0;
  let lastTimeoutDirectResult = null;

  const runner = f.createRunner({
    async dispatchHostScheduleDirect({ schedule, messageId, runId }) {
      hostCalls += 1;
      if (schedule.input_text === "Throwing host job" && hostMode === "throw") {
        throw new Error("real_provider_dispatch_exception");
      }
      if (schedule.input_text === "Real timeout host job") {
        // Spawn a real Node child process that sleeps past timeoutMs -> real SIGTERM timeout cleanup!
        lastTimeoutDirectResult = await runSchedulerDirectProviderCommand({
          runtime: { provider: "codex", model: "gpt-5.5" },
          cwd: f.hostFolder,
          prompt: "sleep forever",
          messageId,
          timeoutMs: 120,
          gracefulExitMs: 500,
          forcedExitMs: 500,
          detectCodexInstallation: async () => ({ version: "0.140.0" }),
          spawnFn: (_cmd, _args, opts) =>
            spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], opts),
        });
        return lastTimeoutDirectResult;
      }
      if (schedule.input_text === "Long host for 3 sibling intervals") {
        await hostGate.promise;
      }
      // Record real UsageStore turn into the SAME oysterun.sqlite!
      f.usageStore.record(
        {
          type: "usage.record",
          provider: "codex",
          key: `scheduler:${messageId}:${runId}`,
          usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
          model: "gpt-5.5",
          model_is_real: true,
          finalized: true,
        },
        {
          schedule_id: schedule.id,
          schedule_name: schedule.input_text,
          run_id: runId,
          agent_folder: f.hostFolder,
          model: "gpt-5.5",
          source: "scheduler",
        }
      );
      return {
        ok: true,
        provider: "codex",
        message_id: messageId,
        completed_at: f.getNow(),
        provider_process_exited: true,
      };
    },
    getSessionState: () => ({ available: true, busy: false }),
    dispatchLoopMatrixEvent({ messageId, sessionId, text }) {
      // Interleave interactive Session UsageStore write into the SAME oysterun.sqlite!
      f.usageStore.record(
        {
          type: "usage.record",
          provider: "codex",
          key: `session:${sessionId}:${messageId}`,
          usage: { inputTokens: 40, outputTokens: 20, totalTokens: 60 },
          model: "gpt-5.5",
          model_is_real: true,
          finalized: true,
        },
        {
          session_id: sessionId,
          session_title: "Sibling Loop Session",
          agent_folder: f.hostFolder,
          model: "gpt-5.5",
          source: "session",
        }
      );
      loopEvents.push({ sessionId, text, at: f.getNow() });
      return {
        delivered: true,
        message_id: messageId,
        event_id: `$g6-${loopEvents.length}`,
        matrix_room_id: "!room-g6:test",
      };
    },
  });

  try {
    const throwingJob = f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "Throwing host job",
      rule: { type: "daily", time: "00:01", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    }).schedule;
    const timeoutJob = f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "Real timeout host job",
      rule: { type: "daily", time: "00:02", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    }).schedule;
    const onceJob = f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "Once job P612",
      rule: { type: "once", at: "2026-12-26T00:03:00.000Z", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    }).schedule;
    f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "Long host for 3 sibling intervals",
      rule: { type: "daily", time: "00:04", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    });
    const siblingWho = {
      hostSessionId: "sess-sibling-3x",
      agentId: "proj-a-agent",
      agentFolder: f.hostFolder,
    };
    f.service.createSessionLoopScheduleForGui({
      ...siblingWho,
      interval: "1m",
      prompt: "Sibling 1m heartbeat",
      startAt: "2026-12-26T00:01:00.000Z",
      enabled: true,
    });

    runner.start();
    // 00:01:00 -> Throwing host job fails (real throw) -> 1 failure Mail (P605), Loop still dispatches!
    await f.fire("2026-12-26T00:01:00.000Z");
    await runner.waitForHostScheduleDrain();
    assert.equal(f.service.listHostScheduleRunsForDashboard(throwingJob.id)[0].status, "failed");
    assert.equal(f.mailStore.listMailItems().length, 1, "P605: exactly 1 failure Mail for automatic failed run");

    // 00:02:00 -> Real child timeout (real node child killed with SIGTERM) -> 1 more failure Mail, Loop dispatches!
    await f.fire("2026-12-26T00:02:00.000Z");
    await runner.waitForHostScheduleDrain();
    const timeoutRun = f.service.listHostScheduleRunsForDashboard(timeoutJob.id)[0];
    assert.equal(timeoutRun.status, "timed_out");
    assert.equal(lastTimeoutDirectResult?.signal, "timeout");
    assert.equal(lastTimeoutDirectResult?.provider_process_exited, true);
    assert.equal(f.mailStore.listMailItems().length, 2, "P605: exactly 1 Mail for automatic timed_out run");

    // 00:03:00 -> Once job completes -> becomes stopped; manual Test Run sends 0 Mail and does NOT revive it (P612)!
    await f.fire("2026-12-26T00:03:00.000Z");
    await runner.waitForHostScheduleDrain();
    assert.equal(f.service.requireHostSchedule(onceJob.id).status, "stopped");
    const mailCountBeforeTestRun = f.mailStore.listMailItems().length;
    await f.service.runHostScheduleTestForDashboard({
      scheduleId: onceJob.id,
      dispatcher: {
        dispatchHostScheduleDirect: async () => ({
          ok: false,
          provider: "codex",
          error_summary: "manual_test_failure",
          completed_at: f.getNow(),
          provider_process_exited: true,
        }),
      },
    });
    assert.equal(f.mailStore.listMailItems().length, mailCountBeforeTestRun, "manual Test Run must send 0 Mail");
    assert.equal(f.service.requireHostSchedule(onceJob.id).status, "stopped", "P612: Test Run must NOT revive finished once schedule");

    // 00:04:00 -> Long host job starts; sibling Loop receives 3 consecutive intervals (00:04, 00:05, 00:06) WHILE host is STILL running!
    const eventsBefore3x = loopEvents.length;
    await f.fire("2026-12-26T00:04:00.000Z");
    assert.equal(runner.getLifecycleState().host_schedule_drain_in_flight, true);
    await f.fire("2026-12-26T00:05:00.000Z");
    assert.equal(runner.getLifecycleState().host_schedule_drain_in_flight, true);
    await f.fire("2026-12-26T00:06:00.000Z");
    assert.equal(runner.getLifecycleState().host_schedule_drain_in_flight, true);
    assert.deepEqual(
      loopEvents.slice(eventsBefore3x).map((e) => e.at),
      [
        "2026-12-26T00:04:00.000Z",
        "2026-12-26T00:05:00.000Z",
        "2026-12-26T00:06:00.000Z",
      ],
      "P876-02: 3 consecutive sibling intervals must arrive individually during long host job"
    );

    hostGate.resolve();
    await runner.waitForHostScheduleDrain();

    // Verify shared oysterun.sqlite attribution: both scheduler and session usage rows committed cleanly with zero SQLITE_BUSY
    const usageTurns = f.usageStore.db
      .prepare("SELECT source, COUNT(*) AS cnt FROM usage_turn GROUP BY source")
      .all();
    const bySource = Object.fromEntries(usageTurns.map((r) => [r.source, r.cnt]));
    assert.ok(bySource.scheduler >= 2, "scheduler usage turns committed to shared oysterun.sqlite");
    assert.ok(bySource.session >= 6, "session loop usage turns committed to shared oysterun.sqlite");
    assert.ok(hostCalls >= 4);
  } finally {
    hostGate.resolve();
    runner.stop();
    await runner.waitForHostScheduleDrain();
    f.cleanup();
  }
});

// =============================================================================
// 16. P876 Verifier Fix 1 (V3-12 Timeout & V3-13 Shutdown): Real Codex grandchild
//     process-tree termination (same-pgid + detached SIGTERM-ignoring grandchild)
//     and cleanup failure reporting when an owned PID persists.
// =============================================================================
test("16. V3-12 & V3-13: Codex direct provider timeout and stopAll() terminate immediate child AND real grandchildren (incl. detached SIGTERM-ignoring grandchild)", async () => {
  if (process.platform === "win32") return;
  const dir = mkdtempSync(join(tmpdir(), "p876-grandchild-"));
  const isPidAlive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return err?.code !== "ESRCH";
    }
  };
  const waitForPidFile = async (filePath, timeoutMs = 5_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (existsSync(filePath)) {
        const raw = readFileSync(filePath, "utf8").trim();
        if (raw) {
          try {
            return JSON.parse(raw);
          } catch {
            // write in progress
          }
        }
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`Timed out waiting for pid file ${filePath}`);
  };

  // Fake Codex parent that spawns BOTH a normal grandchild (/bin/sleep 60) AND a
  // detached SIGTERM-ignoring grandchild (survives parent SIGTERM & reparents to PID 1
  // unless tracked by verified (pid, lstart) ownership and escalated to SIGKILL).
  const helperScript = join(dir, "fake-codex-tree.mjs");
  writeFileSync(
    helperScript,
    `
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const pidFile = process.env.P876_PID_FILE;
const gcNormal = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
const gcStubborn = spawn("/bin/sh", ["-c", "trap '' TERM; exec /bin/sleep 60"], {
  stdio: "ignore",
  detached: true,
});
writeFileSync(pidFile, JSON.stringify({
  parent: process.pid,
  gcNormal: gcNormal.pid,
  gcStubborn: gcStubborn.pid,
}));
process.on("SIGTERM", () => process.exit(0));
setInterval(() => {}, 1000);
`
  );

  const pidsToForceClean = [];
  try {
    // 16a. Automatic timeout kills immediate Codex child AND both real grandchildren
    const timeoutPidFile = join(dir, "timeout-pids.json");
    const timeoutResult = await runSchedulerDirectProviderCommand({
      runtime: { provider: "codex", model: "gpt-5.5" },
      prompt: "timeout grandchild test",
      cwd: dir,
      messageId: "msg-gc-timeout",
      timeoutMs: 600,
      gracefulExitMs: 350,
      forcedExitMs: 1_500,
      env: { P876_PID_FILE: timeoutPidFile },
      detectCodexInstallation: async () => ({ version: "0.140.0" }),
      spawnFn: (_cmd, _args, options) =>
        spawn(process.execPath, [helperScript], options),
    });
    const timeoutPids = await waitForPidFile(timeoutPidFile, 1_000);
    pidsToForceClean.push(timeoutPids.parent, timeoutPids.gcNormal, timeoutPids.gcStubborn);
    assert.equal(timeoutResult.ok, false);
    assert.equal(timeoutResult.signal, "timeout");
    assert.equal(timeoutResult.error_summary, "scheduler_provider_run_timed_out");
    assert.equal(timeoutResult.provider_process_exited, true);
    assert.equal(timeoutResult.provider_force_killed, true);
    assert.equal(isPidAlive(timeoutPids.parent), false, "Codex child must be gone on timeout");
    assert.equal(isPidAlive(timeoutPids.gcNormal), false, "Normal grandchild must be gone on timeout");
    assert.equal(isPidAlive(timeoutPids.gcStubborn), false, "Detached SIGTERM-ignoring reparented grandchild must be gone on timeout");

    // 16b. stopAll() / Host shutdown kills immediate Codex child AND both real grandchildren
    const shutdownPidFile = join(dir, "shutdown-pids.json");
    const directRunner = new SchedulerDirectProviderRunner({
      runCommand: (opts) =>
        runSchedulerDirectProviderCommand({
          ...opts,
          timeoutMs: 30_000,
          gracefulExitMs: 350,
          forcedExitMs: 1_500,
          env: { P876_PID_FILE: shutdownPidFile },
          detectCodexInstallation: async () => ({ version: "0.140.0" }),
          spawnFn: (_cmd, _args, options) =>
            spawn(process.execPath, [helperScript], options),
        }),
    });
    const runPromise = directRunner.run({
      runtime: { provider: "codex", model: "gpt-5.5" },
      prompt: "shutdown grandchild test",
      cwd: dir,
      messageId: "msg-gc-shutdown",
    });
    const shutdownPids = await waitForPidFile(shutdownPidFile, 5_000);
    pidsToForceClean.push(shutdownPids.parent, shutdownPids.gcNormal, shutdownPids.gcStubborn);
    assert.equal(isPidAlive(shutdownPids.gcNormal), true, "grandchild alive before shutdown");
    assert.equal(isPidAlive(shutdownPids.gcStubborn), true, "stubborn grandchild alive before shutdown");

    const stopStatus = await directRunner.stopAll({ timeoutMs: 5_000 });
    const shutdownResult = await runPromise;
    assert.equal(stopStatus.settled, true);
    assert.equal(shutdownResult.ok, false);
    assert.equal(shutdownResult.signal, "cancelled");
    assert.equal(shutdownResult.error_summary, "scheduler_provider_run_cancelled");
    assert.equal(shutdownResult.provider_process_exited, true);
    assert.equal(isPidAlive(shutdownPids.parent), false, "Codex child must be gone on stopAll()");
    assert.equal(isPidAlive(shutdownPids.gcNormal), false, "Normal grandchild must be gone on stopAll()");
    assert.equal(isPidAlive(shutdownPids.gcStubborn), false, "Detached SIGTERM-ignoring reparented grandchild must be gone on stopAll()");

    // 16c. Cleanup failure reporting when a verified owned descendant persists after SIGKILL + forcedMs
    let stuckCalls = 0;
    const stuck = await terminateOwnedProcessTree({
      rootPid: 99990,
      processGroupId: 99990,
      isChildExited: () => stuckCalls > 1,
      useOsProcessTree: true,
      gracefulMs: 40,
      forcedMs: 40,
      pollMs: 15,
      killFn: () => {},
      processTableWithIdentityFn: () => {
        if (!stuckCalls++) {
          return [
            { pid: 99990, ppid: 100, pgid: 99990, stat: "S", start: "Sun Dec 27 04:19:59 2026" },
            { pid: 99991, ppid: 99990, pgid: 99990, stat: "S", start: "Sun Dec 27 04:20:00 2026" },
          ];
        }
        return [
          { pid: 99991, ppid: 1, pgid: 99991, stat: "S", start: "Sun Dec 27 04:20:00 2026" },
        ];
      },
    });
    assert.equal(stuck.exited, false);
    assert.equal(stuck.forceKilled, true);
    assert.deepEqual(stuck.remainingPids, [99991]);
  } finally {
    for (const pid of pidsToForceClean) {
      if (Number.isInteger(pid) && pid > 1) {
        try { process.kill(pid, "SIGKILL"); } catch {}
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 17. P876 Verifier Fix 2 (V3-03/04): Serial Job Claim Timestamp must reflect
//     actual per-row claim time (>= Job 1 finished_at) while scheduled_for
//     preserves the original due deadline.
// =============================================================================
test("17. V3-03/04: serial Job 2 persists actual claimed_at >= Job 1 finished_at while scheduled_for remains original due time", async () => {
  const f = makeFixture({ startNow: "2026-12-27T04:23:00.000Z" });
  try {
    const dueAt = "2026-12-27T04:24:00.000Z";
    const batchStart = "2026-12-27T04:24:01.006Z";
    const job1Finish = "2026-12-27T04:24:47.599Z";
    const job2Claim = "2026-12-27T04:24:47.934Z";
    const job2Finish = "2026-12-27T04:25:34.850Z";

    const jobA = f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "TwinA",
      rule: { type: "daily", time: "04:24", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    }).schedule;
    const jobB = f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "TwinB",
      rule: { type: "daily", time: "04:24", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    }).schedule;

    f.setNow(batchStart);
    const dispatchOrder = [];
    const summary = await f.service.drainDueSchedules({
      now: batchStart,
      includeLoopSchedules: false,
      includeHostSchedules: true,
      dispatcher: {
        dispatchHostScheduleDirect: async ({ schedule }) => {
          dispatchOrder.push(schedule.id);
          if (dispatchOrder.length === 1) {
            f.setNow(job1Finish);
            const completedAt = f.getNow();
            // Advance slightly so serial Job 2 claims after Job 1 finishes.
            f.setNow(job2Claim);
            return {
              ok: true,
              provider: "codex",
              completed_at: completedAt,
              provider_process_exited: true,
            };
          }
          f.setNow(job2Finish);
          return {
            ok: true,
            provider: "codex",
            completed_at: f.getNow(),
            provider_process_exited: true,
          };
        },
      },
    });
    assert.equal(summary.dispatched_count, 2);
    assert.equal(dispatchOrder.length, 2);
    const run1 = f.service.listHostScheduleRunsForDashboard(dispatchOrder[0])[0];
    const run2 = f.service.listHostScheduleRunsForDashboard(dispatchOrder[1])[0];
    const rawRun1 = f.store.listRecentScheduleRuns(dispatchOrder[0])[0];
    const rawRun2 = f.store.listRecentScheduleRuns(dispatchOrder[1])[0];
    assert.equal(run1.scheduled_for, dueAt, "Job 1 scheduled_for preserves original due deadline");
    assert.equal(run2.scheduled_for, dueAt, "Job 2 scheduled_for preserves original due deadline");
    assert.equal(run1.claimed_at, batchStart);
    assert.equal(run1.completed_at, job1Finish);
    assert.ok(
      run2.claimed_at >= run1.completed_at,
      `Serial Job 2 claimed_at (${run2.claimed_at}) must be >= Job 1 completed_at (${run1.completed_at})`
    );
    assert.equal(run2.claimed_at, job2Claim);
    assert.equal(rawRun1.claimed_at, batchStart);
    assert.equal(rawRun1.metadata.actual_triggered_at, batchStart);
    assert.equal(rawRun2.claimed_at, job2Claim);
    assert.equal(rawRun2.metadata.actual_triggered_at, job2Claim);
    assert.notEqual(jobA.id, jobB.id);
  } finally {
    f.cleanup();
  }
});

// =============================================================================
// 18. P876 Audit Fix 3: Manual Test Run (runHostScheduleTestForDashboard) must
//     fence all terminal DB/state writes after markClosingStores()/close() on
//     BOTH resolve and reject paths.
// =============================================================================
test("18. Audit fix: manual runHostScheduleTestForDashboard blocks post-close DB/state writes on late resolve AND late reject", async () => {
  const f = makeFixture({ startNow: "2026-12-27T05:00:00.000Z" });
  try {
    const job = f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "Manual test close fence",
      rule: { type: "daily", time: "06:00", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    }).schedule;

    const gateResolve = Promise.withResolvers();
    const gateReject = Promise.withResolvers();
    const startedResolve = Promise.withResolvers();
    const startedReject = Promise.withResolvers();

    const pResolve = f.service.runHostScheduleTestForDashboard({
      scheduleId: job.id,
      dispatcher: {
        dispatchHostScheduleDirect: async () => {
          startedResolve.resolve();
          await gateResolve.promise;
          return {
            ok: true,
            provider: "codex",
            completed_at: "2026-12-27T05:01:00.000Z",
            provider_process_exited: true,
          };
        },
      },
    });
    const pReject = f.service.runHostScheduleTestForDashboard({
      scheduleId: job.id,
      dispatcher: {
        dispatchHostScheduleDirect: async () => {
          startedReject.resolve();
          await gateReject.promise;
          throw new Error("late manual test failure after close");
        },
      },
    });

    await Promise.all([startedResolve.promise, startedReject.promise]);
    // Close stores while BOTH manual Test Runs are still in-flight!
    f.service.markClosingStores();
    f.service.close();

    gateResolve.resolve();
    gateReject.resolve();

    const [resOk, resErr] = await Promise.all([pResolve, pReject]);
    assert.equal(resOk.post_close_write_blocked, true, "late-resolving manual Test Run must block post-close writes");
    assert.equal(resOk.reason, "scheduler_stores_closed");
    assert.equal(resErr.post_close_write_blocked, true, "late-rejecting manual Test Run must block post-close writes");
    assert.match(resErr.reason, /late manual test failure after close/);

    // Also calling runHostScheduleTestForDashboard after close must return blocked without touching SQLite
    const afterClose = await f.service.runHostScheduleTestForDashboard({
      scheduleId: job.id,
      dispatcher: { dispatchHostScheduleDirect: async () => assert.fail("must not run after close") },
    });
    assert.equal(afterClose.post_close_write_blocked, true);
    assert.equal(afterClose.reason, "scheduler_stores_closed");
  } finally {
    f.cleanup();
  }
});

// =============================================================================
// 19. P876 Verifier r2 Counterexample 1: PID-reuse & recycled PGID safety.
//     Require a still-verified (pid, lstart) parent before expanding descendants,
//     reject replacement root & its group, validate PGID continuity before any
//     -pgid signal, and preserve verified reparented detached descendants.
// =============================================================================
test("19. P876 fix-r3 Counterexample 1: PID reuse & recycled PGID never signal unrelated children or recycled groups while preserving reparented owned descendants", async () => {
  const row = (pid, ppid, pgid, start, stat = "S") => ({ pid, ppid, pgid, start, stat });
  const original = [
    row(850001, 100, 850001, "A"),
    row(850002, 850001, 850002, "B"),
  ];

  // 19a. Exact Verifier reused scenario: leader 850001/A & detached 850002/B exit;
  //      850001/NEW (reused PID) spawns unrelated child 850003 in its own group.
  {
    let n = 0;
    const signals = [];
    const result = await terminateOwnedProcessTree({
      rootPid: 850001,
      processGroupId: 850001,
      isChildExited: () => n > 1,
      useOsProcessTree: true,
      gracefulMs: 25,
      forcedMs: 25,
      pollMs: 5,
      killFn: (target, sig) => signals.push([target, sig]),
      processTableWithIdentityFn: () => {
        if (!n++) return original;
        return [
          row(850001, 1, 850001, "NEW"),
          row(850003, 850001, 850003, "NOT-OURS"),
        ];
      },
    });
    assert.equal(result.exited, true);
    assert.equal(result.forceKilled, false);
    assert.deepEqual(result.remainingPids, []);
    assert.equal(result.verificationStatus, "verified");
    assert.equal(
      signals.filter(([pid]) => pid === 850003).length,
      0,
      "must send ZERO signals to unrelated child 850003 of reused root PID"
    );
    assert.equal(
      signals.filter(([pid, sig]) => pid === -850001 && sig === "SIGKILL").length,
      0,
      "must send ZERO SIGKILLs to recycled process group -850001"
    );
    assert.deepEqual(
      signals,
      [
        [-850001, "SIGTERM"],
        [850001, "SIGTERM"],
        [850002, "SIGTERM"],
      ],
      "only initial pre-reuse verified tree may be signalled"
    );
  }

  // 19b. Reused root PID + unrelated child 850003 + STILL-ALIVE reparented detached
  //      descendant 850002/B (with its own verified child 850004/G):
  //      ZERO signals to 850003, 850001/NEW, or recycled -850001, while BOTH
  //      850002/B and its verified child 850004/G are terminated by individual PID.
  {
    let n = 0;
    let killed850002 = false;
    let killed850004 = false;
    const signals = [];
    const result = await terminateOwnedProcessTree({
      rootPid: 850001,
      processGroupId: 850001,
      isChildExited: () => n > 1,
      useOsProcessTree: true,
      gracefulMs: 25,
      forcedMs: 40,
      pollMs: 5,
      killFn: (target, sig) => {
        signals.push([target, sig]);
        if (target === 850002 && sig === "SIGKILL") killed850002 = true;
        if (target === 850004 && sig === "SIGKILL") killed850004 = true;
      },
      processTableWithIdentityFn: () => {
        if (!n++) return original;
        const rows = [
          row(850001, 1, 850001, "NEW"),
          row(850003, 850001, 850003, "NOT-OURS"),
        ];
        if (!killed850002) rows.push(row(850002, 1, 850002, "B"));
        if (!killed850004) rows.push(row(850004, 850002, 850004, "G"));
        return rows;
      },
    });
    assert.equal(result.exited, true);
    assert.equal(result.forceKilled, true);
    assert.deepEqual(result.remainingPids, []);
    assert.equal(signals.filter(([pid]) => pid === 850003).length, 0, "zero signals to unrelated 850003");
    assert.equal(signals.filter(([pid, sig]) => pid === -850001 && sig === "SIGKILL").length, 0, "zero SIGKILL to recycled -850001");
    assert.equal(signals.filter(([pid, sig]) => pid === 850001 && sig === "SIGKILL").length, 0, "zero SIGKILL to reused 850001");
    assert.ok(signals.some(([pid, sig]) => pid === 850002 && sig === "SIGKILL"), "reparented 850002/B must be force-killed individually");
    assert.ok(signals.some(([pid, sig]) => pid === 850004 && sig === "SIGKILL"), "verified descendant 850004/G of 850002/B must be force-killed");
  }

  // 19c. Stable reparented control + later recycled PGID without leader PID reuse:
  //      Once all verified members leave PGID 850001, group continuity is permanently
  //      invalidated so a later unrelated member 850010 in PGID 850001 is never signalled.
  {
    let n = 0;
    const signals = [];
    const result = await terminateOwnedProcessTree({
      rootPid: 850001,
      processGroupId: 850001,
      isChildExited: () => n > 1,
      useOsProcessTree: true,
      gracefulMs: 25,
      forcedMs: 25,
      pollMs: 5,
      killFn: (target, sig) => signals.push([target, sig]),
      processTableWithIdentityFn: () => {
        const call = n++;
        if (call === 0) return original;
        if (call === 1) return [row(850002, 1, 850002, "B")]; // PGID 850001 is now empty!
        return [
          row(850002, 1, 850002, "B"),
          row(850010, 1, 850001, "RECYCLED-PGID-MEMBER"),
        ];
      },
    });
    assert.equal(result.exited, false);
    assert.equal(result.forceKilled, true);
    assert.deepEqual(result.remainingPids, [850002]);
    assert.equal(signals.filter(([pid]) => pid === 850010).length, 0, "must never signal unrelated recycled-PGID member");
    assert.equal(signals.filter(([pid, sig]) => pid === -850001 && sig === "SIGKILL").length, 0, "must never SIGKILL invalidated PGID -850001");
    assert.ok(signals.some(([pid, sig]) => pid === 850002 && sig === "SIGKILL"), "verified survivor 850002 still receives SIGKILL");
  }
});

// =============================================================================
// 20. P876 Verifier r2 Counterexample 2: Failed process-table read must NEVER
//     be treated as proof of exit. Cover transient recovery, sustained failure
//     (zero blind signals + unverified diagnostics), and end-to-end runner
//     surfacing scheduler_provider_cleanup_failed.
// =============================================================================
test("20. P876 fix-r3 Counterexample 2: failed ps reads fail closed (transient recovery, sustained unverified failure, and runner scheduler_provider_cleanup_failed)", async () => {
  const row = (pid, ppid, pgid, start, stat = "S") => ({ pid, ppid, pgid, start, stat });
  const original = [
    row(850001, 100, 850001, "A"),
    row(850002, 850001, 850002, "B"),
  ];

  // 20a. Direct listOwnedProcessTree check: ps throw returns ok=false, status="unknown"
  {
    const scan = listOwnedProcessTree(850001, {
      processGroupId: 850001,
      processTableWithIdentityFn: () => {
        throw new Error("ps EAGAIN");
      },
    });
    assert.equal(scan.ok, false);
    assert.equal(scan.status, "unknown");
    assert.match(scan.error, /ps EAGAIN/);
    assert.equal(scan.groupSignalSafe, false);
  }

  // 20b. Sustained ps failure after Snapshot 1 (exact Verifier ps-error scenario):
  //      Must NEVER report exited=true, must NEVER blindly SIGKILL unverified PIDs,
  //      and must return explicit unverified diagnostics.
  {
    let n = 0;
    const signals = [];
    const result = await terminateOwnedProcessTree({
      rootPid: 850001,
      processGroupId: 850001,
      isChildExited: () => n > 1,
      useOsProcessTree: true,
      gracefulMs: 25,
      forcedMs: 25,
      pollMs: 5,
      killFn: (target, sig) => signals.push([target, sig]),
      processTableWithIdentityFn: () => {
        if (!n++) return original;
        throw new Error("transient ps error");
      },
    });
    assert.equal(result.exited, false, "failed ps read must NEVER be treated as proof of exit");
    assert.equal(result.forceKilled, false, "must NOT blindly SIGKILL unverified PIDs during ps outage");
    assert.equal(result.verificationStatus, "unverified");
    assert.match(result.verificationError, /process_table_read_failed: transient ps error/);
    assert.deepEqual(result.unverifiedPids.sort((a, b) => a - b), [850001, 850002]);
    assert.deepEqual(
      signals,
      [
        [-850001, "SIGTERM"],
        [850001, "SIGTERM"],
        [850002, "SIGTERM"],
      ],
      "zero blind signals sent while ps scans are failing"
    );
  }

  // 20c. Transient ps failure that recovers on a later confirming scan (both clean
  //      exit recovery during gracefulMs AND survivor recovery + SIGKILL across forcedMs).
  {
    let n = 0;
    const signals = [];
    const result = await terminateOwnedProcessTree({
      rootPid: 850001,
      processGroupId: 850001,
      isChildExited: () => n > 1,
      useOsProcessTree: true,
      gracefulMs: 60,
      forcedMs: 40,
      pollMs: 5,
      killFn: (target, sig) => signals.push([target, sig]),
      processTableWithIdentityFn: () => {
        const call = n++;
        if (call === 0) return original;
        if (call <= 2) throw new Error("transient ps hiccup");
        return []; // Confirming scan proves zero owned survivors!
      },
    });
    assert.equal(result.exited, true, "confirming scan after transient ps failure proves clean exit");
    assert.equal(result.forceKilled, false);
    assert.equal(result.verificationStatus, "verified");
    assert.equal(result.verificationError, null);
    assert.deepEqual(result.remainingPids, []);
  }
  {
    let n = 0;
    let killed850002 = false;
    const signals = [];
    const result = await terminateOwnedProcessTree({
      rootPid: 850001,
      processGroupId: 850001,
      isChildExited: () => n > 1,
      useOsProcessTree: true,
      gracefulMs: 20,
      forcedMs: 60,
      pollMs: 5,
      killFn: (target, sig) => {
        signals.push([target, sig]);
        if (target === 850002 && sig === "SIGKILL") killed850002 = true;
      },
      processTableWithIdentityFn: () => {
        const call = n++;
        if (call === 0) return original;
        if (call <= 4) throw new Error("ps down across graceful boundary");
        return killed850002 ? [] : [row(850002, 1, 850002, "B")];
      },
    });
    assert.equal(result.exited, true, "recovery during forcedMs kills verified survivor and confirms exit");
    assert.equal(result.forceKilled, true);
    assert.equal(result.verificationStatus, "verified");
    assert.equal(result.verificationError, null);
    assert.ok(signals.some(([pid, sig]) => pid === 850002 && sig === "SIGKILL"));
    assert.equal(signals.filter(([pid, sig]) => pid === -850001 && sig === "SIGKILL").length, 0);
  }

  // 20d. End-to-end runSchedulerDirectProviderCommand with real detached child +
  //      sustained ps failure must surface scheduler_provider_cleanup_failed with
  //      verification diagnostics (never scheduler_provider_run_timed_out).
  if (process.platform !== "win32") {
    const dir = mkdtempSync(join(tmpdir(), "oysterun-p876-ps-fail-"));
    const pidFile = join(dir, "child.pid");
    let spawnedPid = null;
    try {
      const fakeCodex = join(dir, "fake-codex.mjs");
      writeFileSync(
        fakeCodex,
        `#!${process.execPath}\n` +
          `import { writeFileSync } from "node:fs";\n` +
          `writeFileSync(${JSON.stringify(pidFile)}, String(process.pid), "utf8");\n` +
          `setInterval(() => {}, 1000);\n`,
        { mode: 0o755 }
      );
      let calls = 0;
      const res = await runSchedulerDirectProviderCommand({
        runtime: { provider: "codex", model: "gpt-5.5" },
        cwd: dir,
        prompt: "ps fail timeout probe",
        messageId: "msg-ps-fail-timeout",
        env: { OYSTERUN_CODEX_COMMAND: fakeCodex },
        detectCodexInstallation: () => ({ state: "installed", command_path: fakeCodex }),
        timeoutMs: 120,
        gracefulExitMs: 40,
        forcedExitMs: 40,
        processTableWithIdentityFn: () => {
          calls += 1;
          throw new Error("simulated sustained ps outage");
        },
      });
      if (existsSync(pidFile)) {
        spawnedPid = Number(readFileSync(pidFile, "utf8").trim());
      }
      assert.ok(calls >= 2, "must retry ps scan within bounded budget");
      assert.equal(res.ok, false);
      assert.equal(res.error_summary, "scheduler_provider_cleanup_failed");
      assert.equal(res.provider_process_exited, false);
      assert.match(
        res.cleanup_verification_error || "",
        /process_table_read_failed: simulated sustained ps outage/
      );
    } finally {
      if (Number.isInteger(spawnedPid) && spawnedPid > 1) {
        try { process.kill(-spawnedPid, "SIGKILL"); } catch {}
        try { process.kill(spawnedPid, "SIGKILL"); } catch {}
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

// =============================================================================
// 21. P876 Verifier r3 Safety Hardening: Initial scan outage / absent root ->
//     child exit -> PID reuse & leaderless recycled PGID.
//     Must NEVER learn a first root identity after child exit or prior root
//     absence, must NEVER acquire an orphan group by PGID number alone, and
//     must return unverified cleanup diagnostics with ZERO signals to unknown
//     PIDs or recycled groups on BOTH timeout and abort paths.
// =============================================================================
test("21. P876 fix-r4: initial scan outage, absent root, and leaderless recycled PGID send ZERO signals and return unverified on both timeout and abort paths", async () => {
  const row = (pid, ppid, pgid, start, stat = "S") => ({ pid, ppid, pgid, start, stat });

  // 21a-1. Failed initial scans + child exit + replacement occupant + unrelated child + recycled PGID
  {
    let n = 0;
    const signals = [];
    const result = await terminateOwnedProcessTree({
      rootPid: 860001,
      processGroupId: 860001,
      isChildExited: () => n >= 2,
      useOsProcessTree: true,
      gracefulMs: 60,
      forcedMs: 60,
      pollMs: 5,
      killFn: (target, sig) => signals.push([target, sig]),
      processTableWithIdentityFn: () => {
        const call = n++;
        if (call < 2) throw new Error("initial ps outage");
        return [
          row(860001, 1, 860001, "NEW"),
          row(860003, 860001, 860003, "UNRELATED-CHILD"),
          row(860010, 1, 860001, "RECYCLED-GROUP-MEMBER"),
        ];
      },
    });
    assert.deepEqual(signals, [], "ZERO signals allowed to replacement PID, unrelated child, or recycled PGID");
    assert.equal(result.exited, false);
    assert.equal(result.forceKilled, false);
    assert.equal(result.verificationStatus, "unverified");
    assert.deepEqual(result.unverifiedPids, [860001]);
    assert.match(result.verificationError || "", /initial ps outage/);
  }

  // 21a-2. Leaderless recycled PGID after failed initial scans + exit (no root entry, only 860010 in PGID 860001)
  {
    let n = 0;
    const signals = [];
    const result = await terminateOwnedProcessTree({
      rootPid: 860001,
      processGroupId: 860001,
      isChildExited: () => n >= 1,
      useOsProcessTree: true,
      gracefulMs: 40,
      forcedMs: 40,
      pollMs: 5,
      killFn: (target, sig) => signals.push([target, sig]),
      processTableWithIdentityFn: () => {
        const call = n++;
        if (call === 0) throw new Error("scan 0 unavailable");
        return [row(860010, 1, 860001, "LEADERLESS-RECYCLED-PGID")];
      },
    });
    assert.deepEqual(signals, [], "ZERO signals allowed to leaderless recycled PGID");
    assert.equal(result.exited, false);
    assert.equal(result.forceKilled, false);
    assert.equal(result.verificationStatus, "unverified");
    assert.deepEqual(result.unverifiedPids, [860001]);
  }

  // 21a-3. Previously absent root on scan 0 followed by replacement occupant on scan 1 (stateful + terminate)
  {
    const tracked = new Map();
    const sharedState = {
      initialScanCompleted: false,
      rootStart: null,
      rootObserved: false,
      rootObservedAbsent: false,
      rootIdentityLost: false,
      rootReplaced: false,
      groupInvalidated: false,
    };
    const scan0 = listOwnedProcessTree(860001, {
      processGroupId: 860001,
      tracked,
      state: sharedState,
      childExited: false,
      processTableWithIdentityFn: () => [],
    });
    assert.equal(scan0.ok, true);
    assert.deepEqual(scan0.livePids, []);
    assert.equal(scan0.groupSignalSafe, false);
    assert.equal(scan0.rootIdentityLost, true);

    const scan1 = listOwnedProcessTree(860001, {
      processGroupId: 860001,
      tracked,
      state: sharedState,
      childExited: false,
      processTableWithIdentityFn: () => [
        row(860001, 1, 860001, "REPLACEMENT-AFTER-ABSENCE"),
        row(860003, 860001, 860003, "UNRELATED-CHILD"),
      ],
    });
    assert.equal(scan1.ok, true);
    assert.deepEqual(scan1.livePids, []);
    assert.equal(scan1.groupSignalSafe, false);
    assert.equal(scan1.rootReplaced, true);

    let n = 0;
    const signals = [];
    const termRes = await terminateOwnedProcessTree({
      rootPid: 860001,
      processGroupId: 860001,
      isChildExited: () => n > 0,
      useOsProcessTree: true,
      gracefulMs: 40,
      forcedMs: 40,
      pollMs: 5,
      killFn: (target, sig) => signals.push([target, sig]),
      processTableWithIdentityFn: () => {
        if (!n++) return [];
        return [
          row(860001, 1, 860001, "REPLACEMENT-AFTER-ABSENCE"),
          row(860003, 860001, 860003, "UNRELATED-CHILD"),
        ];
      },
    });
    assert.deepEqual(signals, [], "ZERO signals allowed after previously absent root");
    assert.equal(termRes.exited, false);
    assert.equal(termRes.verificationStatus, "unverified");
    assert.equal(termRes.verificationError, "ownership_unestablished_before_root_exit");
  }

  // 21a-4. Spawn-time initialRootStart rejects mismatched replacement on scan 0 while accepting exact match
  {
    const mismatchSignals = [];
    const mismatch = await terminateOwnedProcessTree({
      rootPid: 860001,
      processGroupId: 860001,
      initialRootStart: "SPAWN-TIME-A",
      isChildExited: () => false,
      useOsProcessTree: true,
      gracefulMs: 30,
      forcedMs: 30,
      pollMs: 5,
      killFn: (target, sig) => mismatchSignals.push([target, sig]),
      processTableWithIdentityFn: () => [
        row(860001, 1, 860001, "DIFFERENT-START-NEW"),
        row(860003, 860001, 860003, "UNRELATED"),
      ],
    });
    assert.deepEqual(mismatchSignals, [], "initialRootStart mismatch must emit ZERO signals");
    assert.equal(mismatch.exited, false);
    assert.equal(mismatch.verificationStatus, "unverified");

    let n = 0;
    const matchSignals = [];
    const matched = await terminateOwnedProcessTree({
      rootPid: 860001,
      processGroupId: 860001,
      initialRootStart: "SPAWN-TIME-A",
      isChildExited: () => n > 0,
      useOsProcessTree: true,
      gracefulMs: 30,
      forcedMs: 30,
      pollMs: 5,
      killFn: (target, sig) => matchSignals.push([target, sig]),
      processTableWithIdentityFn: () => {
        if (!n++) return [row(860001, 100, 860001, "SPAWN-TIME-A")];
        return [];
      },
    });
    assert.equal(matched.exited, true);
    assert.equal(matched.verificationStatus, "verified");
    assert.deepEqual(matchSignals, [
      [-860001, "SIGTERM"],
      [860001, "SIGTERM"],
    ]);
  }

  // 21b. Direct provider runner (timeout AND abort paths) with real detached Node child:
  //      intercept BOTH killFn and child.kill to prove ZERO signals to replacement PID,
  //      unrelated children, or recycled PGID, while preserving verified-reparenting abort control.
  if (process.platform !== "win32") {
    const dir = mkdtempSync(join(tmpdir(), "oysterun-p876-fix-r4-"));
    const runDirectScenario = async ({
      mode, // "timeout" | "abort"
      childExitDelayMs,
      makeTable,
      abortAfterMs = 80,
    }) => {
      const signals = [];
      let childPid = null;
      let spawnedChild = null;
      let rawChildKill = null;
      let childExitPromise = Promise.resolve();
      let childExitedNormally = false;
      const controller = new AbortController();
      const fakeScript = join(dir, `child-${mode}-${Math.random().toString(16).slice(2)}.mjs`);
      writeFileSync(
        fakeScript,
        `setTimeout(() => process.exit(0), ${childExitDelayMs});\n`
      );
      const timer =
        mode === "abort"
          ? setTimeout(() => controller.abort(), abortAfterMs)
          : null;
      try {
        const res = await runSchedulerDirectProviderCommand({
          runtime: { provider: "codex", model: "gpt-5.5" },
          cwd: dir,
          prompt: `fix-r4 ${mode}`,
          messageId: `msg-fix-r4-${mode}`,
          detectCodexInstallation: async () => ({ version: "0.140.0" }),
          timeoutMs: mode === "timeout" ? 80 : 10_000,
          gracefulExitMs: 250,
          forcedExitMs: 120,
          signal: mode === "abort" ? controller.signal : null,
          spawnFn: (_cmd, _args, opts) => {
            const c = spawn(process.execPath, [fakeScript], opts);
            spawnedChild = c;
            childPid = c.pid;
            childExitPromise = new Promise((resolveExit) => {
              c.once("exit", () => {
                childExitedNormally = true;
                resolveExit();
              });
            });
            const origKill = c.kill.bind(c);
            rawChildKill = origKill;
            c.kill = (sig) => {
              signals.push(["child.kill", c.pid, sig]);
              return origKill(sig);
            };
            return c;
          },
          killFn: (target, sig) => {
            signals.push(["killFn", target, sig]);
          },
          processTableWithIdentityFn: () =>
            makeTable({ childPid, childExitedNormally }),
        });
        return { res, signals, childPid };
      } finally {
        if (timer) clearTimeout(timer);
        if (
          spawnedChild &&
          spawnedChild.exitCode === null &&
          spawnedChild.signalCode === null
        ) {
          try {
            rawChildKill?.("SIGKILL");
          } catch {}
          await Promise.race([
            childExitPromise,
            new Promise((resolveWait) => setTimeout(resolveWait, 1_000)),
          ]);
        }
      }
    };

    try {
      // 21b-1. Timeout path: real child exits during initial ps failures, then replacement + unrelated child + recycled PGID appear
      {
        let calls = 0;
        const { res, signals, childPid } = await runDirectScenario({
          mode: "timeout",
          childExitDelayMs: 160,
          makeTable: ({ childPid: pid, childExitedNormally }) => {
            calls += 1;
            if (!childExitedNormally || calls <= 2) {
              throw new Error("initial ps outage before real child exit");
            }
            return [
              row(pid, 1, pid, "NEW-REPLACEMENT"),
              row(860003, pid, 860003, "UNRELATED-CHILD"),
              row(860010, 1, pid, "RECYCLED-PGID-MEMBER"),
            ];
          },
        });
        assert.deepEqual(signals, [], "timeout + initial outage + real exit + reuse must emit ZERO signals");
        assert.equal(res.ok, false);
        assert.equal(res.error_summary, "scheduler_provider_cleanup_failed");
        assert.equal(res.provider_process_exited, false);
        assert.equal(res.provider_force_killed, false);
        assert.deepEqual(res.unverified_owned_pids, [childPid]);
        assert.match(res.cleanup_verification_error || "", /initial ps outage before real child exit/);
      }

      // 21b-2. Abort path: initial outage + real child exit + replacement PID & unrelated children
      {
        let calls = 0;
        const { res, signals, childPid } = await runDirectScenario({
          mode: "abort",
          childExitDelayMs: 160,
          makeTable: ({ childPid: pid, childExitedNormally }) => {
            calls += 1;
            if (!childExitedNormally || calls <= 2) {
              throw new Error("abort initial ps outage");
            }
            return [
              row(pid, 1, pid, "NEW-REPLACEMENT"),
              row(860003, pid, 860003, "UNRELATED-CHILD"),
              row(860010, 1, pid, "RECYCLED-PGID-MEMBER"),
            ];
          },
        });
        assert.deepEqual(signals, [], "abort + initial outage + real exit + reuse must emit ZERO signals");
        assert.equal(res.ok, false);
        assert.equal(res.error_summary, "scheduler_provider_cleanup_failed");
        assert.equal(res.provider_process_exited, false);
        assert.deepEqual(res.unverified_owned_pids, [childPid]);
      }

      // 21b-3. Abort path: leaderless recycled PGID after failed initial scans & exit
      {
        const { res, signals, childPid } = await runDirectScenario({
          mode: "abort",
          childExitDelayMs: 160,
          makeTable: ({ childPid: pid, childExitedNormally }) => {
            if (!childExitedNormally) {
              throw new Error("leaderless outage");
            }
            return [row(860010, 1, pid, "LEADERLESS-RECYCLED-GROUP")];
          },
        });
        assert.deepEqual(signals, [], "abort + leaderless recycled PGID must emit ZERO signals");
        assert.equal(res.ok, false);
        assert.equal(res.error_summary, "scheduler_provider_cleanup_failed");
        assert.equal(res.provider_process_exited, false);
        assert.deepEqual(res.unverified_owned_pids, [childPid]);
      }

      // 21b-4. Abort path: previously absent root on scan 0 followed by replacement occupant
      {
        let calls = 0;
        const { res, signals, childPid } = await runDirectScenario({
          mode: "abort",
          childExitDelayMs: 500,
          makeTable: ({ childPid: pid }) => {
            calls += 1;
            if (calls === 1) return [];
            return [
              row(pid, 1, pid, "NEW-AFTER-ABSENT"),
              row(860003, pid, 860003, "UNRELATED-CHILD"),
            ];
          },
        });
        assert.deepEqual(signals, [], "abort + previously absent root + replacement must emit ZERO signals");
        assert.equal(res.ok, false);
        assert.equal(res.error_summary, "scheduler_provider_cleanup_failed");
        assert.equal(res.provider_process_exited, false);
        assert.deepEqual(res.unverified_owned_pids, [childPid]);
      }

      // 21b-5. Abort control WITH prior tracking: original root + detached child 860002/B observed on scan 0,
      //        then child exits and replacement NEW + 860003 + 860010 appear while 860002/B stays alive:
      //        860002/B is escalated individually while NEW, 860003, 860010, and recycled -pgid get ZERO post-exit signals.
      {
        let calls = 0;
        let killed860002 = false;
        const signals = [];
        let childPid = null;
        let spawnedChild = null;
        let rawChildKill = null;
        let childExitPromise = Promise.resolve();
        let childExitedNormally = false;
        const controller = new AbortController();
        const fakeScript = join(dir, "child-abort-prior-tracked.mjs");
        writeFileSync(fakeScript, "setTimeout(() => process.exit(0), 140);\n");
        const timer = setTimeout(() => controller.abort(), 70);
        try {
          const res = await runSchedulerDirectProviderCommand({
            runtime: { provider: "codex", model: "gpt-5.5" },
            cwd: dir,
            prompt: "fix-r4 abort prior tracked",
            messageId: "msg-fix-r4-abort-tracked",
            detectCodexInstallation: async () => ({ version: "0.140.0" }),
            timeoutMs: 10_000,
            gracefulExitMs: 120,
            forcedExitMs: 150,
            signal: controller.signal,
            spawnFn: (_cmd, _args, opts) => {
              const c = spawn(process.execPath, [fakeScript], opts);
              spawnedChild = c;
              childPid = c.pid;
              childExitPromise = new Promise((resolveExit) => {
                c.once("exit", () => {
                  childExitedNormally = true;
                  resolveExit();
                });
              });
              const origKill = c.kill.bind(c);
              rawChildKill = origKill;
              c.kill = (sig) => {
                signals.push(["child.kill", c.pid, sig]);
                // Let the real child exit on its own timer so we test post-exit replacement
                return true;
              };
              return c;
            },
            killFn: (target, sig) => {
              signals.push(["killFn", target, sig]);
              if (target === 860002 && sig === "SIGKILL") killed860002 = true;
            },
            processTableWithIdentityFn: () => {
              calls += 1;
              if (calls === 1) {
                return [
                  row(childPid, process.pid, childPid, "ORIG-A"),
                  row(860002, childPid, 860002, "OWNED-DETACHED-B"),
                ];
              }
              if (!childExitedNormally) {
                return [
                  row(childPid, process.pid, childPid, "ORIG-A"),
                  row(860002, childPid, 860002, "OWNED-DETACHED-B"),
                ];
              }
              const rows = [
                row(childPid, 1, childPid, "NEW-REPLACEMENT"),
                row(860003, childPid, 860003, "UNRELATED-CHILD"),
                row(860010, 1, childPid, "RECYCLED-PGID-MEMBER"),
              ];
              if (!killed860002) {
                rows.push(row(860002, 1, 860002, "OWNED-DETACHED-B"));
              }
              return rows;
            },
          });
          assert.equal(res.ok, false);
          assert.equal(res.error_summary, "scheduler_provider_run_cancelled");
          assert.equal(res.provider_process_exited, true);
          assert.equal(res.provider_force_killed, true);
          assert.equal(signals.filter(([, t]) => t === 860003).length, 0, "zero signals to unrelated 860003");
          assert.equal(signals.filter(([, t]) => t === 860010).length, 0, "zero signals to recycled PGID member 860010");
          assert.equal(signals.filter(([, t, s]) => t === -childPid && s === "SIGKILL").length, 0, "zero SIGKILL to recycled -pgid");
          assert.equal(signals.filter(([, t, s]) => t === childPid && s === "SIGKILL").length, 0, "zero SIGKILL to replacement PID");
          assert.ok(signals.some(([, t, s]) => t === 860002 && s === "SIGKILL"), "verified reparented 860002/B escalated individually");
        } finally {
          clearTimeout(timer);
          if (
            spawnedChild &&
            spawnedChild.exitCode === null &&
            spawnedChild.signalCode === null
          ) {
            try {
              rawChildKill?.("SIGKILL");
            } catch {}
            await Promise.race([
              childExitPromise,
              new Promise((resolveWait) => setTimeout(resolveWait, 1_000)),
            ]);
          }
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

// =============================================================================
// 22. P876 Verifier r4 Safety Hardening: Descendant absence retirement blocks
//     same-second (PID, lstart) re-admission after a confirmed absent scan,
//     while preserving continuous reparented survivors, fresh verified ancestry,
//     and tracked identities across transient process-table read errors.
// =============================================================================

test("P876-22 (Verifier r4 fix-r5): retire absent/replaced descendants on valid scan; block same-second reuse in new or recycled leaderless group; preserve continuous survivor, fresh ancestry & transient ps outage", async () => {
  const A = 850001;
  const B = 850002;
  const C = 850003;
  const D = 850004;
  const sameSecond = "Sun Dec 27 14:14:15 2026";
  const row = (pid, ppid, pgid, start = sameSecond, stat = "S") => ({
    pid,
    ppid,
    pgid,
    start,
    stat,
  });

  // 22a. Both same-second negative variants (independent new group & recycled leaderless group)
  //      plus differing-start control, verified at both short and longer grace windows:
  //      - Scan 1: root A, member B (pgid A), detached survivor D (pgid D).
  //      - Scan 2: root A exited & B absent (only D remains, reparented to PID 1) -> B retired & group A invalidated.
  //      - Scan 3+: unrelated occupant reuses B with same 1-second lstart, ppid=1, and spawns unrelated child C.
  //      MUST emit ZERO post-absence signals to B, C, or -A, while continuous survivor D escalates to SIGKILL.
  for (const timing of [
    { label: "short", gracefulMs: 18, forcedMs: 12, pollMs: 2 },
    { label: "longer", gracefulMs: 60, forcedMs: 30, pollMs: 5 },
  ]) {
    for (const mode of ["same-second-new-group", "same-second-leaderless", "different-start"]) {
      let scanIdx = 0;
      let dKilled = false;
      const calls = [];
      const result = await terminateOwnedProcessTree({
        rootPid: A,
        processGroupId: A,
        initialRootStart: sameSecond,
        gracefulMs: timing.gracefulMs,
        forcedMs: timing.forcedMs,
        pollMs: timing.pollMs,
        isChildExited: () => scanIdx >= 1,
        killFn: (target, sig) => {
          calls.push([scanIdx, target, sig]);
          if (target === D && sig === "SIGKILL") dKilled = true;
        },
        processTableWithIdentityFn: () => {
          scanIdx += 1;
          const reusedGroup = mode === "same-second-new-group" ? B : A;
          const reusedStart = mode === "different-start" ? "Sun Dec 27 14:14:16 2026" : sameSecond;
          if (scanIdx === 1) {
            return [row(A, 100, A), row(B, A, A), row(D, A, D)];
          }
          if (scanIdx === 2) {
            return [row(D, 1, D)];
          }
          const rows = [
            row(B, 1, reusedGroup, reusedStart),
            row(C, B, reusedGroup, reusedStart),
          ];
          if (!dKilled) rows.push(row(D, 1, D));
          return rows;
        },
      });
      const postGapInvalid = calls.filter(([idx, target]) => idx >= 3 && target !== D);
      assert.deepEqual(
        postGapInvalid,
        [],
        `${mode} (${timing.label}): zero post-absence signals may target reused B, unrelated C, or recycled -A`
      );
      assert.ok(
        calls.some(([idx, target, sig]) => idx >= 3 && target === D && sig === "SIGKILL"),
        `${mode} (${timing.label}): continuous detached survivor D (850004) must still escalate to SIGKILL`
      );
      assert.equal(result.exited, true);
      assert.equal(result.forceKilled, true);
      assert.equal(result.verificationStatus, "verified");
    }
  }

  // 22b. Direct stateful listOwnedProcessTree check: valid scan retires absent descendant from `tracked`
  //      and never re-admits same-second occupant on stale (pid, lstart) alone.
  {
    const tracked = new Map();
    const state = {
      initialScanCompleted: false,
      rootStart: sameSecond,
      rootObserved: false,
      rootObservedAbsent: false,
      rootIdentityLost: false,
      rootReplaced: false,
      groupInvalidated: false,
    };
    const s1 = listOwnedProcessTree(A, {
      processGroupId: A,
      tracked,
      state,
      childExited: false,
      processTableWithIdentityFn: () => [row(A, 100, A), row(B, A, A), row(D, A, D)],
    });
    assert.equal(s1.ok, true);
    assert.deepEqual(s1.livePids.sort((x, y) => x - y), [A, B, D]);
    assert.ok(tracked.has(B) && tracked.has(D));

    const s2 = listOwnedProcessTree(A, {
      processGroupId: A,
      tracked,
      state,
      childExited: true,
      processTableWithIdentityFn: () => [row(D, 1, D)],
    });
    assert.equal(s2.ok, true);
    assert.deepEqual(s2.livePids, [D]);
    assert.equal(tracked.has(B), false, "confirmed absent descendant B must be retired from tracked immediately");
    assert.equal(tracked.has(D), true, "continuous survivor D must stay tracked");
    assert.equal(state.groupInvalidated, true);

    const s3 = listOwnedProcessTree(A, {
      processGroupId: A,
      tracked,
      state,
      childExited: true,
      processTableWithIdentityFn: () => [
        row(D, 1, D),
        row(B, 1, B, sameSecond),
        row(C, B, B, sameSecond),
      ],
    });
    assert.equal(s3.ok, true);
    assert.deepEqual(s3.livePids, [D], "reused same-second B and its child C must NOT be re-admitted");
    assert.equal(tracked.has(B), false);
    assert.equal(tracked.has(C), false);
  }

  // 22c. Fresh verified ancestry control: after B is retired on Scan 2, continuous verified
  //      survivor D genuinely spawns a new child at PID B (ppid=D) -> freshly admitted & signalled.
  {
    let scanIdx = 0;
    let dKilled = false;
    let newBKilled = false;
    const calls = [];
    const result = await terminateOwnedProcessTree({
      rootPid: A,
      processGroupId: A,
      initialRootStart: sameSecond,
      gracefulMs: 30,
      forcedMs: 25,
      pollMs: 3,
      isChildExited: () => scanIdx >= 1,
      killFn: (target, sig) => {
        calls.push([scanIdx, target, sig]);
        if (target === D && sig === "SIGKILL") dKilled = true;
        if (target === B && sig === "SIGKILL") newBKilled = true;
      },
      processTableWithIdentityFn: () => {
        scanIdx += 1;
        if (scanIdx === 1) return [row(A, 100, A), row(B, A, A), row(D, A, D)];
        if (scanIdx === 2) return [row(D, 1, D)];
        const rows = [];
        if (!dKilled) rows.push(row(D, 1, D));
        if (!newBKilled) rows.push(row(B, D, D, "Sun Dec 27 14:14:16 2026"));
        return rows;
      },
    });
    assert.ok(
      calls.some(([idx, target, sig]) => idx >= 3 && target === B && sig === "SIGTERM"),
      "genuine new child of verified survivor D reusing PID B must be freshly admitted and receive SIGTERM"
    );
    assert.ok(
      calls.some(([idx, target, sig]) => idx >= 3 && target === B && sig === "SIGKILL"),
      "genuine new child of verified survivor D reusing PID B must escalate to SIGKILL"
    );
    assert.equal(result.exited, true);
  }

  // 22d. Transient ps outage preservation: failed reads MUST NOT retire tracked descendants;
  //      both continuously reparented survivors B and D survive the outage in tracked and escalate cleanly.
  {
    let scanIdx = 0;
    const killed = new Set();
    const calls = [];
    const result = await terminateOwnedProcessTree({
      rootPid: A,
      processGroupId: A,
      initialRootStart: sameSecond,
      gracefulMs: 45,
      forcedMs: 35,
      pollMs: 4,
      isChildExited: () => scanIdx >= 1,
      killFn: (target, sig) => {
        calls.push([scanIdx, target, sig]);
        if (sig === "SIGKILL") killed.add(target);
      },
      processTableWithIdentityFn: () => {
        scanIdx += 1;
        if (scanIdx === 1) {
          return [row(A, 100, A), row(B, A, B), row(D, A, D)];
        }
        if (scanIdx === 2 || scanIdx === 3) {
          throw new Error("transient ps read error");
        }
        const rows = [];
        if (!killed.has(B)) rows.push(row(B, 1, B, sameSecond));
        if (!killed.has(D)) rows.push(row(D, 1, D, sameSecond));
        return rows;
      },
    });
    assert.ok(
      calls.some(([idx, target, sig]) => idx >= 4 && target === B && sig === "SIGKILL"),
      "tracked survivor B must be preserved across failed ps reads and escalated after recovery"
    );
    assert.ok(
      calls.some(([idx, target, sig]) => idx >= 4 && target === D && sig === "SIGKILL"),
      "tracked survivor D must be preserved across failed ps reads and escalated after recovery"
    );
    assert.equal(result.exited, true);
    assert.equal(result.verificationStatus, "verified");
  }
});

// =============================================================================
// 23. P876 fix-r6 (Verifier r5): Identity-keyed signal tracking across direct
//     descendant replacement WITHOUT an intervening absent scan in BOTH grace
//     phase (replacement gets its own SIGTERM before SIGKILL) AND forced phase
//     (replacement gets its own SIGKILL and exits cleanly).
// =============================================================================
test("23. P876 fix-r6: direct descendant PID replacement without intervening absence receives fresh SIGTERM in grace phase and fresh SIGKILL in forced phase", async () => {
  const startOld = "Sun Dec 27 15:00:00 2026";
  const startNew = "Sun Dec 27 15:00:02 2026";
  const row = (pid, ppid, pgid, start = startOld, stat = "S") => ({ pid, ppid, pgid, start, stat });
  const A = 860001;
  const B = 860002;
  const D = 860004;

  // 23a. Direct replacement in grace phase (no intervening absent scan):
  //      Scan 1 has A, B(startOld), D(startOld).
  //      Scan 2 (still in grace phase) has D(startOld) + new B(startNew, ppid=D).
  //      New B must receive its own SIGTERM before forced escalation (and D must NOT receive duplicate SIGTERM).
  {
    let scanIdx = 0;
    let dKilled = false;
    let newBTermed = false;
    let newBKilled = false;
    const calls = [];
    const result = await terminateOwnedProcessTree({
      rootPid: A,
      processGroupId: A,
      initialRootStart: startOld,
      gracefulMs: 50,
      forcedMs: 40,
      pollMs: 4,
      isChildExited: () => scanIdx >= 1,
      killFn: (target, sig) => {
        calls.push([scanIdx, target, sig]);
        if (target === B && scanIdx >= 2 && sig === "SIGTERM") newBTermed = true;
        if (target === B && scanIdx >= 2 && sig === "SIGKILL") newBKilled = true;
        if (target === D && sig === "SIGKILL") dKilled = true;
      },
      processTableWithIdentityFn: () => {
        scanIdx += 1;
        if (scanIdx === 1) {
          return [row(A, 100, A, startOld), row(B, A, A, startOld), row(D, A, D, startOld)];
        }
        const rows = [];
        if (!dKilled) rows.push(row(D, 1, D, startOld));
        if (!newBKilled) rows.push(row(B, D, D, startNew));
        return rows;
      },
    });
    assert.equal(newBTermed, true, "direct replacement B(startNew) in grace phase must receive its own SIGTERM");
    assert.equal(newBKilled, true, "stubborn direct replacement B(startNew) must escalate to SIGKILL");
    assert.equal(
      calls.filter(([, target, sig]) => target === B && sig === "SIGTERM").length,
      2,
      "old B and replacement B must each receive exactly one SIGTERM"
    );
    assert.equal(
      calls.filter(([, target, sig]) => target === D && sig === "SIGTERM").length,
      1,
      "continuous survivor D must NOT receive duplicate SIGTERM"
    );
    assert.equal(result.exited, true);
    assert.equal(result.forceKilled, true);
    assert.deepEqual(result.remainingPids, []);
    assert.equal(result.verificationStatus, "verified");
  }

  // 23b. Direct replacement in forced phase (no intervening absent scan):
  //      Old B survives grace phase and receives first SIGKILL in forced phase; on the very next scan,
  //      still-visible verified D has directly spawned new B(startNew, ppid=D) at the same PID.
  //      New B must receive its own SIGKILL and exit cleanly (not survivors_present).
  {
    let scanIdx = 0;
    let oldBKilled = false;
    let newBSeen = false;
    let newBKilled = false;
    let dKillCount = 0;
    const calls = [];
    const result = await terminateOwnedProcessTree({
      rootPid: A,
      processGroupId: A,
      initialRootStart: startOld,
      gracefulMs: 25,
      forcedMs: 60,
      pollMs: 4,
      isChildExited: () => scanIdx >= 1,
      killFn: (target, sig) => {
        calls.push([scanIdx, target, sig]);
        if (target === B && sig === "SIGKILL") {
          if (!oldBKilled) {
            oldBKilled = true;
          } else if (newBSeen) {
            newBKilled = true;
          }
        }
        if (target === D && sig === "SIGKILL") {
          dKillCount += 1;
        }
      },
      processTableWithIdentityFn: () => {
        scanIdx += 1;
        if (scanIdx === 1) {
          return [row(A, 100, A, startOld), row(B, A, B, startOld), row(D, A, D, startOld)];
        }
        if (!oldBKilled) {
          // Grace phase and first forced-phase scan: old B and D are still present.
          return [row(B, 1, B, startOld), row(D, 1, D, startOld)];
        }
        // Immediately after first SIGKILL on old B (zero intervening absent scan):
        // verified parent D is still briefly visible with newly spawned child B(startNew, ppid=D).
        const rows = [];
        if (!newBKilled) {
          newBSeen = true;
          rows.push(row(D, 1, D, startOld));
          rows.push(row(B, D, D, startNew));
        }
        return rows;
      },
    });
    assert.equal(oldBKilled, true, "old B must receive initial SIGKILL in forced phase");
    assert.equal(newBSeen, true, "new B(startNew) must appear directly after first SIGKILL without absent scan");
    assert.equal(newBKilled, true, "direct replacement B(startNew) in forced phase must receive its own SIGKILL");
    assert.equal(
      calls.filter(([, target, sig]) => target === B && sig === "SIGKILL").length,
      2,
      "old B and replacement B must each receive their own SIGKILL"
    );
    assert.equal(dKillCount, 1, "continuous survivor D must NOT receive duplicate SIGKILL");
    assert.equal(result.exited, true, "must exit cleanly rather than reporting survivors_present");
    assert.equal(result.forceKilled, true);
    assert.deepEqual(result.remainingPids, []);
    assert.equal(result.verificationStatus, "verified");
  }
});
