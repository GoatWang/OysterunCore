import { monitorEventLoopDelay, performance } from "node:perf_hooks";

export function createRouteCRequestDelayWindowController({
  createMonitor = () => monitorEventLoopDelay({ resolution: 10 }),
  now = () => new Date(),
  performanceNow = () => performance.now(),
} = {}) {
  let activeWindow = null;

  function sync(logPath) {
    if (!logPath) {
      activeWindow?.monitor.disable();
      activeWindow = null;
      return null;
    }
    if (activeWindow?.logPath === logPath) return activeWindow;

    activeWindow?.monitor.disable();
    const monitor = createMonitor();
    monitor.enable();
    activeWindow = {
      logPath,
      monitor,
      startedAt: now(),
      startedPerformanceMs: performanceNow(),
    };
    return activeWindow;
  }

  function snapshot(window = activeWindow) {
    if (!window) return null;
    const count = window.monitor.count;
    const milliseconds = (nanoseconds) =>
      count > 0 && Number.isFinite(nanoseconds)
        ? Number((nanoseconds / 1_000_000).toFixed(3))
        : null;
    return {
      monitor: "node_perf_hooks_monitor_event_loop_delay",
      resolution_ms: 10,
      window_started_at: window.startedAt.toISOString(),
      window_elapsed_ms: Number(
        (performanceNow() - window.startedPerformanceMs).toFixed(3)
      ),
      samples: count,
      min_ms: milliseconds(window.monitor.min),
      max_ms: milliseconds(window.monitor.max),
      mean_ms: milliseconds(window.monitor.mean),
      p50_ms: milliseconds(window.monitor.percentile(50)),
      p95_ms: milliseconds(window.monitor.percentile(95)),
      p99_ms: milliseconds(window.monitor.percentile(99)),
    };
  }

  return { sync, snapshot };
}
