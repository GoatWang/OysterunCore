// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { createRouteCRequestDelayWindowController } from "./routec-request-delay-window.mjs";

function fakeMonitor() {
  return {
    count: 7,
    min: 1_000_000,
    max: 9_000_000,
    mean: 4_000_000,
    enabled: 0,
    disabled: 0,
    enable() { this.enabled += 1; },
    disable() { this.disabled += 1; },
    percentile(value) { return value * 100_000; },
  };
}

test("P236 delay window is reused only while the same diagnostic path stays active", () => {
  const monitors = [];
  let monotonic = 100;
  const controller = createRouteCRequestDelayWindowController({
    createMonitor() {
      const monitor = fakeMonitor();
      monitors.push(monitor);
      return monitor;
    },
    now: () => new Date("2026-09-18T13:00:00.000Z"),
    performanceNow: () => monotonic,
  });

  const first = controller.sync("/tmp/p236.jsonl");
  assert.equal(first, controller.sync("/tmp/p236.jsonl"));
  assert.equal(monitors.length, 1);
  assert.equal(monitors[0].enabled, 1);

  monotonic = 125;
  assert.deepEqual(controller.snapshot(first), {
    monitor: "node_perf_hooks_monitor_event_loop_delay",
    resolution_ms: 10,
    window_started_at: "2026-09-18T13:00:00.000Z",
    window_elapsed_ms: 25,
    samples: 7,
    min_ms: 1,
    max_ms: 9,
    mean_ms: 4,
    p50_ms: 5,
    p95_ms: 9.5,
    p99_ms: 9.9,
  });

  assert.equal(controller.sync(""), null);
  assert.equal(monitors[0].disabled, 1);
  assert.equal(controller.snapshot(), null);

  monotonic = 200;
  const restarted = controller.sync("/tmp/p236.jsonl");
  assert.notEqual(restarted, first);
  assert.equal(monitors.length, 2);
  assert.equal(monitors[1].enabled, 1);
});

test("P236 changing diagnostic paths disables the prior monitor", () => {
  const monitors = [];
  const controller = createRouteCRequestDelayWindowController({
    createMonitor() {
      const monitor = fakeMonitor();
      monitors.push(monitor);
      return monitor;
    },
  });
  controller.sync("/tmp/a.jsonl");
  controller.sync("/tmp/b.jsonl");
  assert.equal(monitors[0].disabled, 1);
  assert.equal(monitors[1].enabled, 1);
});

test("P236 real Node delay monitor produces a nonempty sampling window", async () => {
  const controller = createRouteCRequestDelayWindowController();
  const window = controller.sync("/tmp/p236-real-monitor.jsonl");
  await new Promise((resolve) => setTimeout(resolve, 45));
  const sample = controller.snapshot(window);
  assert.ok(sample.samples > 0, `expected samples, got ${sample.samples}`);
  assert.ok(sample.window_elapsed_ms >= 35);
  assert.ok(Number.isFinite(sample.p95_ms));
  controller.sync("");
  assert.equal(controller.snapshot(), null);
});
