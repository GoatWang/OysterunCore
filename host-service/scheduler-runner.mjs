import { SchedulerService } from "./scheduler-service.mjs";

export class SchedulerRunner {
  constructor({
    service = new SchedulerService(),
    sessionDispatcher,
    intervalMs = 1000,
    clock = () => new Date(),
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout,
    logger = console,
  } = {}) {
    if (!Number.isInteger(intervalMs) || intervalMs < 100) {
      throw new Error("Scheduler runner intervalMs must be an integer >= 100");
    }
    this.service = service;
    this.sessionDispatcher = sessionDispatcher;
    this.intervalMs = intervalMs;
    this.clock = clock;
    this.setTimeoutFn = setTimeoutFn;
    this.clearTimeoutFn = clearTimeoutFn;
    this.logger = logger;
    this.timer = null;
    this.running = false;
    this.stopped = false;
    this.runGeneration = 0;
    this.tickInFlight = false;
    this.tickPromise = null;
    this.hostScheduleDrainInFlight = false;
    this.hostScheduleDrainPromise = null;
    this.tickCount = 0;
    this.lastTickResult = null;
    this.lastTickError = null;
    this.lastHostScheduleResult = null;
    this.lastHostScheduleError = null;
  }

  start() {
    // R3 §3.1: start() is strictly idempotent when already running.
    // Only a stopped -> running transition increments runGeneration.
    if (this.running) return this.getLifecycleState();
    this.service.initialize();
    this.runGeneration += 1;
    this.running = true;
    this.stopped = false;
    this.scheduleNextTick();
    return this.getLifecycleState();
  }

  stop() {
    this.running = false;
    this.stopped = true;
    if (this.timer) {
      this.clearTimeoutFn(this.timer);
      this.timer = null;
    }
    return this.getLifecycleState();
  }

  scheduleNextTick(expectedGeneration = this.runGeneration) {
    if (!this.running || this.timer || expectedGeneration !== this.runGeneration) {
      return;
    }
    const armedGeneration = this.runGeneration;
    this.timer = this.setTimeoutFn(async () => {
      this.timer = null;
      if (!this.running || this.runGeneration !== armedGeneration) {
        return;
      }
      try {
        await this.tick({ generation: armedGeneration });
      } catch {
        // tick() records and logs the error. Background scheduler failures must
        // not escape as process-level unhandled rejections.
      } finally {
        if (this.running && this.runGeneration === armedGeneration) {
          this.scheduleNextTick(armedGeneration);
        }
      }
    }, this.intervalMs);
    if (typeof this.timer?.unref === "function") {
      this.timer.unref();
    }
  }

  startHostScheduleDrain({ now, limit, shouldContinue }) {
    if (
      this.hostScheduleDrainInFlight ||
      limit <= 0 ||
      this.stopped ||
      (typeof shouldContinue === "function" && !shouldContinue())
    ) {
      return false;
    }
    this.hostScheduleDrainInFlight = true;
    let tracked = null;
    const run = async () => {
      try {
        const result = await this.service.drainDueHostSchedules({
          now,
          dispatcher: this.sessionDispatcher,
          limit,
          dispatchOrigin: "host_scheduler_runner_tick",
          dispatchAuthority: "host_scheduler_runner",
          shouldContinue,
        });
        this.lastHostScheduleResult = result;
        this.lastHostScheduleError = null;
        return result;
      } catch (err) {
        this.lastHostScheduleError = err.message || String(err);
        this.logger.error?.("[scheduler-runner] host schedule drain failed", err);
        return null;
      } finally {
        this.hostScheduleDrainInFlight = false;
        if (this.hostScheduleDrainPromise === tracked) {
          this.hostScheduleDrainPromise = null;
        }
      }
    };
    tracked = run();
    this.hostScheduleDrainPromise = tracked;
    return true;
  }

  async waitForHostScheduleDrain() {
    if (!this.hostScheduleDrainPromise) return this.lastHostScheduleResult;
    return await this.hostScheduleDrainPromise;
  }

  async waitForInFlightDrain({ timeoutMs = 5000 } = {}) {
    const tickP = this.tickPromise;
    const hostP = this.hostScheduleDrainPromise;
    if (!tickP && !hostP) {
      return {
        settled: true,
        tick_settled: true,
        host_drain_settled: true,
        timed_out: false,
      };
    }
    let tickSettled = !tickP;
    let hostSettled = !hostP;
    const watched = [];
    if (tickP) {
      watched.push(
        Promise.resolve(tickP)
          .catch(() => null)
          .then(() => {
            tickSettled = true;
          })
      );
    }
    if (hostP) {
      watched.push(
        Promise.resolve(hostP)
          .catch(() => null)
          .then(() => {
            hostSettled = true;
          })
      );
    }
    const allSettled = Promise.all(watched).then(() => true);
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      await allSettled;
      return {
        settled: true,
        tick_settled: tickSettled,
        host_drain_settled: hostSettled,
        timed_out: false,
      };
    }
    let timer = null;
    const timedOut = await Promise.race([
      allSettled.then(() => false),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(true), timeoutMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
    return {
      settled: !timedOut,
      tick_settled: tickSettled,
      host_drain_settled: hostSettled,
      timed_out: timedOut,
    };
  }

  async tick({ generation = null } = {}) {
    if (this.stopped && !this.running) {
      return {
        skipped: true,
        reason: "scheduler_runner_stopped",
      };
    }
    if (this.tickInFlight) {
      return {
        skipped: true,
        reason: "scheduler_tick_already_in_flight",
      };
    }
    const activeGeneration =
      generation !== null ? generation : this.runGeneration;
    const wasRunning = this.running;
    if (wasRunning && activeGeneration !== this.runGeneration) {
      return {
        skipped: true,
        reason: "scheduler_runner_generation_superseded",
      };
    }
    const shouldContinue = () =>
      wasRunning
        ? this.running && this.runGeneration === activeGeneration
        : !this.stopped && this.runGeneration === activeGeneration;

    this.tickInFlight = true;
    let trackedTick = null;
    const runTick = async () => {
      try {
        this.tickCount += 1;
        const now = new Date(this.clock()).toISOString();
        const supportsSplitDrain =
          typeof this.service.drainDueSessionLoops === "function" &&
          typeof this.service.drainDueHostSchedules === "function";
        if (!supportsSplitDrain) {
          const result = await this.service.drainDueSchedules({
            now,
            dispatcher: this.sessionDispatcher,
            dispatchOrigin: "host_scheduler_runner_tick",
            dispatchAuthority: "host_scheduler_runner",
            shouldContinue,
          });
          this.lastTickResult = result;
          this.lastTickError = null;
          return result;
        }
        const loopResult = await this.service.drainDueSessionLoops({
          now,
          dispatcher: this.sessionDispatcher,
          limit: 50,
          shouldContinue,
        });
        const hostLimit = Math.max(0, 50 - loopResult.due_count);
        const hostDrainStarted = shouldContinue()
          ? this.startHostScheduleDrain({
              now,
              limit: hostLimit,
              shouldContinue,
            })
          : false;
        const result = {
          ...loopResult,
          host_schedule_drain_started: hostDrainStarted,
          host_schedule_drain_in_flight: this.hostScheduleDrainInFlight,
        };
        this.lastTickResult = result;
        this.lastTickError = null;
        return result;
      } catch (err) {
        this.lastTickError = err.message || String(err);
        this.logger.error?.("[scheduler-runner] tick failed", err);
        throw err;
      } finally {
        this.tickInFlight = false;
        if (this.tickPromise === trackedTick) {
          this.tickPromise = null;
        }
      }
    };
    trackedTick = runTick();
    this.tickPromise = trackedTick;
    return await trackedTick;
  }

  getLifecycleState() {
    return {
      running: this.running,
      run_generation: this.runGeneration,
      interval_ms: this.intervalMs,
      timer_active: Boolean(this.timer),
      timer_count: this.timer ? 1 : 0,
      per_row_timers: false,
      tick_in_flight: this.tickInFlight,
      host_schedule_drain_in_flight: this.hostScheduleDrainInFlight,
      tick_count: this.tickCount,
      last_tick_result: this.lastTickResult,
      last_tick_error: this.lastTickError,
      last_host_schedule_result: this.lastHostScheduleResult,
      last_host_schedule_error: this.lastHostScheduleError,
      lifecycle_owner: "host_scheduler_runner_single_timer",
    };
  }
}
