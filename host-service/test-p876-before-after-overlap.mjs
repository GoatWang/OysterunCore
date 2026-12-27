// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P558: schedules run in the Host time zone; controlled fixtures use UTC.
process.env.TZ = "UTC";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { writeProviderModelParams } from "./provider-model-params.mjs";
import { SchedulerRunner } from "./scheduler-runner.mjs";
import { SchedulerService } from "./scheduler-service.mjs";
import { SchedulerStore } from "./scheduler-store.mjs";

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

function setupTarget(agentFolder) {
  return {
    kind: "setup_snapshot",
    agent_id: "p876-host-agent",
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

function makeFixture({ sameFolder = false, intervalMs = 1000, useRealTimers = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "p876-ba-"));
  const hostFolder = join(root, "proj-a");
  const loopFolder = sameFolder ? hostFolder : join(root, "proj-b");
  for (const dir of new Set([hostFolder, loopFolder])) {
    mkdirSync(join(dir, ".oysterun"), { recursive: true });
  }
  let now = "2026-12-25T23:57:17.413Z";
  const clock = () => (useRealTimers ? new Date() : new Date(now));
  const configDir = join(root, "runtime");
  const store = new SchedulerStore({ configDir, clock });
  const projects = () =>
    sameFolder
      ? [{ project_id: "proj-a", agent_folder: hostFolder }]
      : [
          { project_id: "proj-a", agent_folder: hostFolder },
          { project_id: "proj-b", agent_folder: loopFolder },
        ];
  const service = new SchedulerService({
    store,
    clock,
    getBrowserRootProjects: projects,
    getBrowserRootMutationProjects: projects,
  });
  let timer = null;
  let timerAllocations = 0;
  return {
    root,
    configDir,
    hostFolder,
    loopFolder,
    store,
    service,
    getNow: () => (useRealTimers ? new Date().toISOString() : now),
    setNow: (iso) => {
      now = iso;
    },
    createRunner(dispatcher) {
      if (useRealTimers) {
        return new SchedulerRunner({
          service,
          clock,
          intervalMs,
          sessionDispatcher: dispatcher,
        });
      }
      return new SchedulerRunner({
        service,
        clock,
        intervalMs,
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
        sessionDispatcher: dispatcher,
      });
    },
    triggerTimerNonBlocking(at) {
      if (at) now = at;
      if (!timer) return null;
      const cb = timer;
      timer = null;
      return Promise.resolve().then(() => cb());
    },
    timerArmed: () => timer !== null,
    timerAllocations: () => timerAllocations,
    cleanup() {
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

async function flushTurns(count = 10) {
  for (let i = 0; i < count; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

// 1. Controlled-clock cross-project long-job overlap (short window + retain window)
test("P876 frozen before/after: controlled-clock cross-project short window dispatches before long host job finishes", async () => {
  const f = makeFixture({ sameFolder: false });
  const hostEntered = Promise.withResolvers();
  const hostGate = Promise.withResolvers();
  const hostFinished = Promise.withResolvers();
  let hostRunsStarted = 0;
  let hostRunning = false;
  const loopCalls = [];
  const runHost = async ({ messageId }) => {
    hostRunsStarted += 1;
    hostRunning = true;
    hostEntered.resolve();
    try {
      await hostGate.promise;
      return {
        ok: true,
        provider: "codex",
        message_id: messageId,
        completed_at: f.getNow(),
        provider_process_exited: true,
      };
    } finally {
      hostRunning = false;
      hostFinished.resolve();
    }
  };
  const runner = f.createRunner({
    dispatchHostScheduleDirect: runHost,
    dispatchHostScheduleAcpTransient: runHost,
    getSessionState: () => ({ available: true, busy: false }),
    dispatchLoopMatrixEvent({ messageId, schedule, sessionId }) {
      loopCalls.push({
        session_id: sessionId,
        schedule_id: schedule.id,
        prompt: schedule.command_text,
        at: f.getNow(),
        while_host_running: hostRunning,
      });
      return {
        delivered: true,
        message_id: messageId,
        event_id: `$evt-${loopCalls.length}`,
        matrix_room_id: "!room-b:test",
      };
    },
  });
  let firstTickPromise = null;
  try {
    f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "Long scheduled job in project A",
      rule: { type: "daily", time: "00:00", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    });
    const whoB = {
      hostSessionId: "sess-b",
      agentId: "proj-b-agent",
      agentFolder: f.loopFolder,
    };
    const shortLoop = f.service.createSessionLoopScheduleForGui({
      ...whoB,
      interval: "1d",
      prompt: "Short window loop in project B",
      startAt: "2026-12-26T00:03:03.000Z",
      endAt: "2026-12-26T00:05:00.000Z",
      enabled: true,
    }).schedule;
    const retainLoop = f.service.createSessionLoopScheduleForGui({
      ...whoB,
      interval: "1d",
      prompt: "Retain window loop in project B",
      startAt: "2026-12-26T00:03:03.000Z",
      endAt: "2026-12-26T00:55:00.000Z",
      enabled: true,
    }).schedule;

    runner.start();
    firstTickPromise = f.triggerTimerNonBlocking("2026-12-26T00:00:00.765Z");
    await hostEntered.promise;
    await flushTurns();

    const timerArmedDuringHost = f.timerArmed();
    // Before start_at (00:03:02): must not dispatch
    const preWindowTick = f.triggerTimerNonBlocking("2026-12-26T00:03:02.000Z");
    if (preWindowTick) await preWindowTick;
    const callsBeforeStartAt = loopCalls.length;

    // Inside short window (00:03:03) while host job is STILL running
    const inWindowTick = f.triggerTimerNonBlocking("2026-12-26T00:03:03.000Z");
    if (inWindowTick) await inWindowTick;
    const callsDuringHostRun = [...loopCalls];

    // Release long host job at 00:11:52.341Z
    f.setNow("2026-12-26T00:11:52.341Z");
    hostGate.resolve();
    await hostFinished.promise;
    if (firstTickPromise) await firstTickPromise;
    if (typeof runner.waitForHostScheduleDrain === "function") {
      await runner.waitForHostScheduleDrain();
    }

    // Post-release scan at 00:11:53.438Z
    const postReleaseTick = f.triggerTimerNonBlocking("2026-12-26T00:11:53.438Z");
    if (postReleaseTick) await postReleaseTick;
    const finalRows = f.service.listSessionLoopSchedulesForGui(whoB);
    const shortRow = finalRows.find((r) => r.id === shortLoop.id);
    const retainRow = finalRows.find((r) => r.id === retainLoop.id);

    console.log(
      "P876_BEFORE_AFTER_RECEIPT",
      JSON.stringify({
        case_id: "controlled_cross_project",
        timer_armed_during_host: timerArmedDuringHost,
        calls_before_start_at: callsBeforeStartAt,
        calls_during_host_run: callsDuringHostRun,
        total_calls_after_release: loopCalls,
        host_runs_started: hostRunsStarted,
        short_final_status: shortRow?.status ?? null,
        short_dispatch_count: shortRow?.dispatch_count ?? null,
        retain_final_status: retainRow?.status ?? null,
        retain_dispatch_count: retainRow?.dispatch_count ?? null,
      })
    );

    assert.equal(timerArmedDuringHost, true, "single timer must stay armed during long host job");
    assert.equal(callsBeforeStartAt, 0, "must not dispatch before start_at");
    assert.equal(
      callsDuringHostRun.filter((c) => c.schedule_id === shortLoop.id).length,
      1,
      "short-window loop must dispatch once while long host job is still running"
    );
    assert.equal(
      callsDuringHostRun.find((c) => c.schedule_id === shortLoop.id)?.at,
      "2026-12-26T00:03:03.000Z"
    );
    assert.equal(
      callsDuringHostRun.filter((c) => c.schedule_id === retainLoop.id).length,
      1,
      "retain-window loop must dispatch on time while long host job is still running"
    );
    assert.equal(loopCalls.length, 2, "zero duplicate dispatches after long host job releases");
    assert.equal(hostRunsStarted, 1, "host job must claim and start exactly once");
  } finally {
    hostGate.resolve();
    runner.stop();
    if (firstTickPromise) await firstTickPromise.catch(() => {});
    if (typeof runner.waitForHostScheduleDrain === "function") {
      await runner.waitForHostScheduleDrain();
    }
    f.cleanup();
  }
});

// 2. Controlled-clock same-folder two Sessions long-job overlap
test("P876 frozen before/after: controlled-clock same-folder two Sessions both dispatch before long host job finishes", async () => {
  const f = makeFixture({ sameFolder: true });
  const hostEntered = Promise.withResolvers();
  const hostGate = Promise.withResolvers();
  const hostFinished = Promise.withResolvers();
  let hostRunsStarted = 0;
  let hostRunning = false;
  const loopCalls = [];
  const runHost = async ({ messageId }) => {
    hostRunsStarted += 1;
    hostRunning = true;
    hostEntered.resolve();
    try {
      await hostGate.promise;
      return {
        ok: true,
        provider: "codex",
        message_id: messageId,
        completed_at: f.getNow(),
        provider_process_exited: true,
      };
    } finally {
      hostRunning = false;
      hostFinished.resolve();
    }
  };
  const runner = f.createRunner({
    dispatchHostScheduleDirect: runHost,
    dispatchHostScheduleAcpTransient: runHost,
    getSessionState: () => ({ available: true, busy: false }),
    dispatchLoopMatrixEvent({ messageId, schedule, sessionId }) {
      loopCalls.push({
        session_id: sessionId,
        schedule_id: schedule.id,
        at: f.getNow(),
        while_host_running: hostRunning,
      });
      return {
        delivered: true,
        message_id: messageId,
        event_id: `$evt-same-${loopCalls.length}`,
        matrix_room_id: `!room-${sessionId}:test`,
      };
    },
  });
  let firstTickPromise = null;
  try {
    f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "Long scheduled job in shared folder",
      rule: { type: "daily", time: "00:00", timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    });
    const who1 = {
      hostSessionId: "sess-a1",
      agentId: "proj-a-agent",
      agentFolder: f.hostFolder,
    };
    const who2 = {
      hostSessionId: "sess-a2",
      agentId: "proj-a-agent",
      agentFolder: f.hostFolder,
    };
    const sharedLoop = f.service.createSessionLoopScheduleForGui({
      ...who1,
      interval: "1d",
      prompt: "Shared short-window loop",
      startAt: "2026-12-26T00:03:03.000Z",
      endAt: "2026-12-26T00:05:00.000Z",
      enabled: true,
    }).schedule;
    // Register second Session in the SAME folder and enable the shared Loop for it
    f.service.loadSessionLoopRuntimeState(who2);
    f.service.updateSessionLoopScheduleForGui({
      ...who2,
      scheduleId: sharedLoop.id,
      enabled: true,
      runtimeOnly: true,
    });

    runner.start();
    firstTickPromise = f.triggerTimerNonBlocking("2026-12-26T00:00:00.765Z");
    await hostEntered.promise;
    await flushTurns();

    const timerArmedDuringHost = f.timerArmed();
    const inWindowTick = f.triggerTimerNonBlocking("2026-12-26T00:03:03.000Z");
    if (inWindowTick) await inWindowTick;
    const callsDuringHostRun = [...loopCalls];

    f.setNow("2026-12-26T00:11:52.341Z");
    hostGate.resolve();
    await hostFinished.promise;
    if (firstTickPromise) await firstTickPromise;
    if (typeof runner.waitForHostScheduleDrain === "function") {
      await runner.waitForHostScheduleDrain();
    }

    const postReleaseTick = f.triggerTimerNonBlocking("2026-12-26T00:11:53.438Z");
    if (postReleaseTick) await postReleaseTick;

    console.log(
      "P876_BEFORE_AFTER_RECEIPT",
      JSON.stringify({
        case_id: "controlled_same_folder_two_sessions",
        timer_armed_during_host: timerArmedDuringHost,
        calls_during_host_run: callsDuringHostRun,
        total_calls_after_release: loopCalls,
        host_runs_started: hostRunsStarted,
      })
    );

    assert.equal(timerArmedDuringHost, true);
    assert.deepEqual(
      callsDuringHostRun.map((c) => c.session_id).sort(),
      ["sess-a1", "sess-a2"],
      "both same-folder sessions must receive the short-window loop while host job runs"
    );
    assert.equal(loopCalls.length, 2, "zero duplicate dispatches after release");
    assert.equal(hostRunsStarted, 1);
  } finally {
    hostGate.resolve();
    runner.stop();
    if (firstTickPromise) await firstTickPromise.catch(() => {});
    if (typeof runner.waitForHostScheduleDrain === "function") {
      await runner.waitForHostScheduleDrain();
    }
    f.cleanup();
  }
});

// 3. Real-timer cross-project long-job overlap (no fake clock)
test("P876 frozen before/after: real-timer cross-project short window dispatches before long host job finishes", async () => {
  const f = makeFixture({ sameFolder: false, intervalMs: 100, useRealTimers: true });
  const hostEntered = Promise.withResolvers();
  const hostGate = Promise.withResolvers();
  const hostFinished = Promise.withResolvers();
  let hostEnteredAtMs = null;
  let hostFinishedAtMs = null;
  let hostRuns = 0;
  let hostRunning = false;
  const loopCalls = [];

  const runHost = async ({ messageId }) => {
    hostRuns += 1;
    hostRunning = true;
    hostEnteredAtMs = Date.now();
    hostEntered.resolve();
    try {
      await hostGate.promise;
      return {
        ok: true,
        provider: "codex",
        message_id: messageId,
        completed_at: new Date().toISOString(),
        provider_process_exited: true,
      };
    } finally {
      hostRunning = false;
      hostFinishedAtMs = Date.now();
      hostFinished.resolve();
    }
  };
  const runner = f.createRunner({
    dispatchHostScheduleDirect: runHost,
    dispatchHostScheduleAcpTransient: runHost,
    getSessionState: () => ({ available: true, busy: false }),
    dispatchLoopMatrixEvent({ messageId, sessionId }) {
      loopCalls.push({
        session_id: sessionId,
        at_ms: Date.now(),
        while_host_running: hostRunning,
      });
      return {
        delivered: true,
        message_id: messageId,
        event_id: `$real-cross-${loopCalls.length}`,
        matrix_room_id: "!room-real-b:test",
      };
    },
  });

  try {
    const t0 = Date.now();
    const hostAtMs = t0 + 120;
    const startAtMs = t0 + 550;
    const endAtMs = t0 + 1550;

    f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "Real-timer long host job",
      rule: { type: "once", at: new Date(hostAtMs).toISOString(), timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    });
    const whoB = {
      hostSessionId: "sess-real-b",
      agentId: "proj-b-agent",
      agentFolder: f.loopFolder,
    };
    const loop = f.service.createSessionLoopScheduleForGui({
      ...whoB,
      interval: "1h",
      prompt: "Real-timer cross-project short window loop",
      startAt: new Date(startAtMs).toISOString(),
      endAt: new Date(endAtMs).toISOString(),
      enabled: true,
    }).schedule;

    runner.start();
    await Promise.race([
      hostEntered.promise,
      sleep(4000).then(() => {
        throw new Error("Host schedule did not enter within 4000ms");
      }),
    ]);

    // Keep long host job open strictly past endAtMs so the entire short window falls inside it
    const waitUntilReleaseMs = Math.max(0, endAtMs + 150 - Date.now());
    await sleep(waitUntilReleaseMs);
    const callsBeforeRelease = [...loopCalls];

    hostGate.resolve();
    await hostFinished.promise;
    if (typeof runner.waitForHostScheduleDrain === "function") {
      await runner.waitForHostScheduleDrain();
    }
    // Wait for post-release ticks to prove zero duplicate (and on unmodified base, allow expiry check)
    await sleep(350);

    const finalRow = f.service
      .listSessionLoopSchedulesForGui(whoB)
      .find((r) => r.id === loop.id);

    console.log(
      "P876_BEFORE_AFTER_RECEIPT",
      JSON.stringify({
        case_id: "real_timer_cross_project",
        host_entered_at_ms: hostEnteredAtMs,
        loop_start_at_ms: startAtMs,
        loop_end_at_ms: endAtMs,
        host_finished_at_ms: hostFinishedAtMs,
        calls_before_release: callsBeforeRelease,
        total_calls_after_release: loopCalls,
        host_runs: hostRuns,
        final_status: finalRow?.status ?? null,
      })
    );

    assert.ok(hostEnteredAtMs < startAtMs, "host job must start before loop start_at");
    assert.ok(hostFinishedAtMs > endAtMs, "host job must finish after loop end_at");
    assert.equal(
      callsBeforeRelease.length,
      1,
      "real-timer short-window loop must dispatch once before long host job finishes"
    );
    assert.ok(
      callsBeforeRelease[0].at_ms >= startAtMs &&
        callsBeforeRelease[0].at_ms < endAtMs &&
        callsBeforeRelease[0].at_ms < hostFinishedAtMs &&
        callsBeforeRelease[0].while_host_running === true,
      "dispatch timestamp must fall inside [startAt, endAt) strictly before host finishes"
    );
    assert.equal(loopCalls.length, 1, "zero duplicate after host job finishes");
    assert.equal(hostRuns, 1, "host job must run exactly once");
  } finally {
    hostGate.resolve();
    runner.stop();
    if (typeof runner.waitForHostScheduleDrain === "function") {
      await runner.waitForHostScheduleDrain();
    }
    f.cleanup();
  }
});

// 4. Real-timer same-folder two Sessions long-job overlap (no fake clock)
test("P876 frozen before/after: real-timer same-folder two Sessions both dispatch before long host job finishes", async () => {
  const f = makeFixture({ sameFolder: true, intervalMs: 100, useRealTimers: true });
  const hostEntered = Promise.withResolvers();
  const hostGate = Promise.withResolvers();
  const hostFinished = Promise.withResolvers();
  let hostEnteredAtMs = null;
  let hostFinishedAtMs = null;
  let hostRuns = 0;
  let hostRunning = false;
  const loopCalls = [];

  const runHost = async ({ messageId }) => {
    hostRuns += 1;
    hostRunning = true;
    hostEnteredAtMs = Date.now();
    hostEntered.resolve();
    try {
      await hostGate.promise;
      return {
        ok: true,
        provider: "codex",
        message_id: messageId,
        completed_at: new Date().toISOString(),
        provider_process_exited: true,
      };
    } finally {
      hostRunning = false;
      hostFinishedAtMs = Date.now();
      hostFinished.resolve();
    }
  };
  const runner = f.createRunner({
    dispatchHostScheduleDirect: runHost,
    dispatchHostScheduleAcpTransient: runHost,
    getSessionState: () => ({ available: true, busy: false }),
    dispatchLoopMatrixEvent({ messageId, sessionId }) {
      loopCalls.push({
        session_id: sessionId,
        at_ms: Date.now(),
        while_host_running: hostRunning,
      });
      return {
        delivered: true,
        message_id: messageId,
        event_id: `$real-same-${loopCalls.length}`,
        matrix_room_id: `!room-${sessionId}:test`,
      };
    },
  });

  try {
    const t0 = Date.now();
    const hostAtMs = t0 + 120;
    const startAtMs = t0 + 550;
    const endAtMs = t0 + 1550;

    f.service.createHostScheduleForDashboard({
      targetBinding: setupTarget(f.hostFolder),
      agentId: "proj-a-agent",
      prompt: "Real-timer same-folder long host job",
      rule: { type: "once", at: new Date(hostAtMs).toISOString(), timezone: "UTC" },
      timezone: "UTC",
      enabled: true,
    });
    const who1 = {
      hostSessionId: "sess-real-a1",
      agentId: "proj-a-agent",
      agentFolder: f.hostFolder,
    };
    const who2 = {
      hostSessionId: "sess-real-a2",
      agentId: "proj-a-agent",
      agentFolder: f.hostFolder,
    };
    const loop = f.service.createSessionLoopScheduleForGui({
      ...who1,
      interval: "1h",
      prompt: "Real-timer same-folder short window loop",
      startAt: new Date(startAtMs).toISOString(),
      endAt: new Date(endAtMs).toISOString(),
      enabled: true,
    }).schedule;
    f.service.loadSessionLoopRuntimeState(who2);
    f.service.updateSessionLoopScheduleForGui({
      ...who2,
      scheduleId: loop.id,
      enabled: true,
      runtimeOnly: true,
    });

    runner.start();
    await Promise.race([
      hostEntered.promise,
      sleep(4000).then(() => {
        throw new Error("Host schedule did not enter within 4000ms");
      }),
    ]);

    const waitUntilReleaseMs = Math.max(0, endAtMs + 150 - Date.now());
    await sleep(waitUntilReleaseMs);
    const callsBeforeRelease = [...loopCalls];

    hostGate.resolve();
    await hostFinished.promise;
    if (typeof runner.waitForHostScheduleDrain === "function") {
      await runner.waitForHostScheduleDrain();
    }
    await sleep(350);

    console.log(
      "P876_BEFORE_AFTER_RECEIPT",
      JSON.stringify({
        case_id: "real_timer_same_folder_two_sessions",
        host_entered_at_ms: hostEnteredAtMs,
        loop_start_at_ms: startAtMs,
        loop_end_at_ms: endAtMs,
        host_finished_at_ms: hostFinishedAtMs,
        calls_before_release: callsBeforeRelease,
        total_calls_after_release: loopCalls,
        host_runs: hostRuns,
      })
    );

    assert.ok(hostEnteredAtMs < startAtMs);
    assert.ok(hostFinishedAtMs > endAtMs);
    assert.deepEqual(
      callsBeforeRelease.map((c) => c.session_id).sort(),
      ["sess-real-a1", "sess-real-a2"],
      "both same-folder sessions must dispatch while host job is still running"
    );
    for (const call of callsBeforeRelease) {
      assert.ok(
        call.at_ms >= startAtMs &&
          call.at_ms < endAtMs &&
          call.at_ms < hostFinishedAtMs &&
          call.while_host_running === true
      );
    }
    assert.equal(loopCalls.length, 2, "zero duplicate after release");
    assert.equal(hostRuns, 1);
  } finally {
    hostGate.resolve();
    runner.stop();
    if (typeof runner.waitForHostScheduleDrain === "function") {
      await runner.waitForHostScheduleDrain();
    }
    f.cleanup();
  }
});
