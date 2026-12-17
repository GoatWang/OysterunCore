// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createBackgroundMessageSearchJobs } from "./background-message-search-jobs.mjs";

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("one client owns one job and a new search aborts the old one", async () => {
  const jobs = createBackgroundMessageSearchJobs();
  let firstAborted = false;
  const first = jobs.start({
    clientId: "browser-a",
    run: (signal) =>
      new Promise((resolve) =>
        signal.addEventListener(
          "abort",
          () => {
            firstAborted = true;
            resolve(null);
          },
          { once: true }
        )
      ),
  });
  await tick();
  const second = jobs.start({
    clientId: "browser-a",
    run: async () => ({ groups: [] }),
  });
  await tick();
  assert.equal(firstAborted, true);
  assert.deepEqual(jobs.read({ clientId: "browser-a", jobId: first.id }), {
    state: "cancelled",
  });
  assert.deepEqual(jobs.read({ clientId: "browser-a", jobId: second.id }), {
    state: "complete",
    result: { groups: [] },
  });
});

test("explicit cancellation interrupts iteration and retains a tombstone", async () => {
  const jobs = createBackgroundMessageSearchJobs();
  let signal;
  const job = jobs.start({
    clientId: "browser-a",
    run: async (value) => {
      signal = value;
      await new Promise((resolve) =>
        value.addEventListener("abort", resolve, { once: true })
      );
    },
  });
  await tick();
  assert.equal(jobs.cancel({ clientId: "browser-a", jobId: job.id }), true);
  assert.equal(signal.aborted, true);
  assert.deepEqual(jobs.read({ clientId: "browser-a", jobId: job.id }), {
    state: "cancelled",
  });
});

test("a fast search can cancel the client's older background job", async () => {
  const jobs = createBackgroundMessageSearchJobs();
  let aborted = false;
  const job = jobs.start({
    clientId: "browser-a",
    run: (signal) =>
      new Promise((resolve) =>
        signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            resolve(null);
          },
          { once: true }
        )
      ),
  });
  await tick();
  assert.equal(jobs.cancelClient("browser-a"), true);
  await tick();
  assert.equal(aborted, true);
  assert.deepEqual(jobs.read({ clientId: "browser-a", jobId: job.id }), {
    state: "cancelled",
  });
});

test("a cancelled tombstone expires while unknown jobs remain missing", async () => {
  let time = 1_000;
  const jobs = createBackgroundMessageSearchJobs({
    now: () => time,
    ttlMs: 100,
  });
  const job = jobs.start({
    clientId: "browser-a",
    run: () => new Promise(() => {}),
  });
  await tick();
  assert.equal(jobs.cancel({ clientId: "browser-a", jobId: job.id }), true);
  assert.deepEqual(jobs.read({ clientId: "browser-a", jobId: job.id }), {
    state: "cancelled",
  });
  assert.equal(
    jobs.read({ clientId: "browser-a", jobId: "unknown-job" }),
    null
  );
  time += 101;
  jobs.cleanup();
  assert.equal(jobs.read({ clientId: "browser-a", jobId: job.id }), null);
});

test("completed jobs expire after the collection TTL", async () => {
  let time = 1_000;
  const jobs = createBackgroundMessageSearchJobs({
    now: () => time,
    ttlMs: 100,
  });
  const job = jobs.start({ clientId: "browser-a", run: async () => 7 });
  await tick();
  assert.deepEqual(jobs.read({ clientId: "browser-a", jobId: job.id }), {
    state: "complete",
    result: 7,
  });
  time += 101;
  jobs.cleanup();
  assert.equal(jobs.read({ clientId: "browser-a", jobId: job.id }), null);
  assert.equal(jobs.size(), 0);
});

test("poll lease aborts a job whose client stopped polling and logs the reason", async () => {
  let time = 1_000;
  const logs = [];
  let signal;
  const jobs = createBackgroundMessageSearchJobs({
    now: () => time,
    pollLeaseMs: 15,
    log: (line) => logs.push(line),
  });
  const job = jobs.start({
    clientId: "closed-tab",
    run: (value) => {
      signal = value;
      return new Promise(() => {});
    },
  });
  await tick();
  time += 15;
  jobs.cleanup();
  assert.equal(signal.aborted, true);
  assert.deepEqual(jobs.read({ clientId: "closed-tab", jobId: job.id }), {
    state: "cancelled",
  });
  assert.match(logs[0], /^\[message-search-job\] start job=/);
  assert.match(
    logs[1],
    /^\[message-search-job\] stop job=.* reason=poll_lease_expired duration_ms=15$/
  );
});

test("an actively polled long job keeps its lease", async () => {
  let time = 1_000;
  let signal;
  const jobs = createBackgroundMessageSearchJobs({
    now: () => time,
    pollLeaseMs: 15,
    log: () => undefined,
  });
  const job = jobs.start({
    clientId: "active-tab",
    run: (value) => {
      signal = value;
      return new Promise(() => {});
    },
  });
  await tick();
  for (let round = 0; round < 3; round += 1) {
    time += 14;
    assert.deepEqual(jobs.read({ clientId: "active-tab", jobId: job.id }), {
      state: "running",
    });
    jobs.cleanup();
    assert.equal(signal.aborted, false);
  }
  jobs.cancel({ clientId: "active-tab", jobId: job.id });
});

test("an active poll survives a host-loop stall longer than its lease in either callback order", async () => {
  for (const timerRunsFirst of [true, false]) {
    let time = 1_000;
    let signal;
    const jobs = createBackgroundMessageSearchJobs({
      now: () => time,
      pollLeaseMs: 15,
      log: () => undefined,
    });
    const job = jobs.start({
      clientId: `active-stalled-${timerRunsFirst}`,
      run: (value) => {
        signal = value;
        return new Promise(() => {});
      },
    });
    await tick();
    time += 20;
    if (timerRunsFirst) jobs.cleanup();
    assert.deepEqual(
      jobs.read({ clientId: `active-stalled-${timerRunsFirst}`, jobId: job.id }),
      { state: "running" }
    );
    if (!timerRunsFirst) jobs.cleanup();
    assert.equal(signal.aborted, false);
    jobs.cancel({ clientId: `active-stalled-${timerRunsFirst}`, jobId: job.id });
  }
});

test("an abandoned job expires within one lease after a host-loop stall", async () => {
  let time = 1_000;
  let signal;
  const jobs = createBackgroundMessageSearchJobs({
    now: () => time,
    pollLeaseMs: 15,
    log: () => undefined,
  });
  jobs.start({
    clientId: "abandoned-during-stall",
    run: (value) => {
      signal = value;
      return new Promise(() => {});
    },
  });
  await tick();
  time += 20;
  jobs.cleanup();
  assert.equal(signal.aborted, false);
  time += 15;
  jobs.cleanup();
  assert.equal(signal.aborted, true);
});

test("a stuck scan is aborted at the maximum runtime", async () => {
  let time = 1_000;
  const jobs = createBackgroundMessageSearchJobs({
    now: () => time,
    maxRuntimeMs: 100,
  });
  let signal;
  const job = jobs.start({
    clientId: "browser-a",
    run: (value) => {
      signal = value;
      return new Promise(() => {});
    },
  });
  await tick();
  time += 101;
  jobs.cleanup();
  assert.equal(signal.aborted, true);
  assert.equal(jobs.read({ clientId: "browser-a", jobId: job.id }), null);
});

test("the global client ceiling rejects another running browser", () => {
  const jobs = createBackgroundMessageSearchJobs({ maxClients: 1 });
  jobs.start({ clientId: "browser-a", run: () => new Promise(() => {}) });
  assert.throws(
    () => jobs.start({ clientId: "browser-b", run: async () => null }),
    (error) => error.code === "SEARCH_JOB_LIMIT"
  );
});
