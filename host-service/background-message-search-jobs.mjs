import { randomUUID } from "node:crypto";

export const MESSAGE_SEARCH_JOB_TTL_MS = 5 * 60_000;
export const MESSAGE_SEARCH_JOB_MAX_RUNTIME_MS = 30 * 60_000;
export const MESSAGE_SEARCH_JOB_POLL_LEASE_MS = 15_000;
export const MESSAGE_SEARCH_JOB_MAX_CLIENTS = 128;

const stoppedError = () =>
  Object.assign(new Error("Search stopped"), {
    name: "AbortError",
    code: "SEARCH_ABORTED",
  });

/**
 * Host-local background jobs for slow cross-Session searches. A client owns
 * at most one running job; starting another aborts the old one. Completed and
 * cancelled jobs are retained briefly so Managed clients can collect the
 * terminal state.
 */
export function createBackgroundMessageSearchJobs({
  now = Date.now,
  ttlMs = MESSAGE_SEARCH_JOB_TTL_MS,
  maxRuntimeMs = MESSAGE_SEARCH_JOB_MAX_RUNTIME_MS,
  pollLeaseMs = MESSAGE_SEARCH_JOB_POLL_LEASE_MS,
  maxClients = MESSAGE_SEARCH_JOB_MAX_CLIENTS,
  log = console.info,
} = {}) {
  const jobs = new Map();
  const clientJobs = new Map();
  let lastCleanupAt = now();

  const releaseClient = (job) => {
    if (clientJobs.get(job.clientId) === job.id)
      clientJobs.delete(job.clientId);
  };
  const remove = (job) => {
    jobs.delete(job.id);
    releaseClient(job);
  };
  const describe = (job, reason) =>
    `job=${job.id} reason=${reason} duration_ms=${Math.max(0, now() - job.createdAt)}`;
  const stop = (job, reason) => {
    if (job.finishedAt !== null) return false;
    job.controller.abort(stoppedError());
    job.state = "cancelled";
    job.finishedAt = now();
    releaseClient(job);
    log(`[message-search-job] stop ${describe(job, reason)}`);
    return true;
  };
  const cleanup = () => {
    const cleanupAt = now();
    // A synchronous SQLite slice can stall the event loop long enough that
    // neither the client's queued poll nor this timer can run. Do not charge
    // that unobservable interval to the client lease; the next ordinary tick
    // will expire an actually abandoned job.
    const hostLoopWasStalled = cleanupAt - lastCleanupAt > pollLeaseMs;
    lastCleanupAt = cleanupAt;
    const cutoff = cleanupAt - ttlMs;
    for (const job of jobs.values()) {
      if (job.finishedAt !== null && job.finishedAt <= cutoff) {
        remove(job);
      } else if (
        job.finishedAt === null &&
        !hostLoopWasStalled &&
        job.lastPolledAt <= cleanupAt - pollLeaseMs
      ) {
        stop(job, "poll_lease_expired");
      } else if (
        job.finishedAt === null &&
        job.createdAt <= cleanupAt - maxRuntimeMs
      ) {
        stop(job, "max_runtime");
        remove(job);
      }
    }
  };
  const cancel = ({ clientId, jobId, reason = "explicit" }) => {
    cleanup();
    const job = jobs.get(jobId);
    if (!job || job.clientId !== clientId) return false;
    return stop(job, reason);
  };
  const cancelClient = (clientId, reason = "superseded") => {
    const jobId = clientJobs.get(clientId);
    return jobId ? cancel({ clientId, jobId, reason }) : false;
  };
  const start = ({ clientId, run }) => {
    if (!clientId) throw new TypeError("A search client id is required");
    if (typeof run !== "function")
      throw new TypeError("A search job runner is required");
    cleanup();
    const priorId = clientJobs.get(clientId);
    if (priorId) cancel({ clientId, jobId: priorId, reason: "superseded" });
    if (clientJobs.size >= maxClients) {
      throw Object.assign(
        new Error("Too many background searches are running"),
        {
          code: "SEARCH_JOB_LIMIT",
        }
      );
    }
    const controller = new AbortController();
    const job = {
      id: randomUUID(),
      clientId,
      controller,
      state: "running",
      result: null,
      error: null,
      createdAt: now(),
      lastPolledAt: now(),
      finishedAt: null,
    };
    jobs.set(job.id, job);
    clientJobs.set(clientId, job.id);
    log(`[message-search-job] start job=${job.id}`);
    Promise.resolve()
      .then(() => run(controller.signal))
      .then((result) => {
        if (controller.signal.aborted) return;
        job.state = "complete";
        job.result = result;
        job.finishedAt = now();
        releaseClient(job);
        log(`[message-search-job] complete ${describe(job, "complete")}`);
      })
      .catch((error) => {
        if (job.finishedAt !== null && controller.signal.aborted) return;
        if (
          controller.signal.aborted ||
          error?.code === "SEARCH_ABORTED" ||
          error?.name === "AbortError"
        ) {
          job.state = "cancelled";
        } else {
          job.state = "failed";
          job.error = error instanceof Error ? error.message : String(error);
        }
        job.finishedAt = now();
        releaseClient(job);
        log(
          `[message-search-job] ${job.state} ${describe(
            job,
            job.state === "cancelled" ? "aborted" : "error"
          )}`
        );
      });
    return { id: job.id, state: job.state };
  };
  const read = ({ clientId, jobId }) => {
    const polledJob = jobs.get(jobId);
    if (polledJob?.clientId === clientId && polledJob.state === "running") {
      polledJob.lastPolledAt = now();
    }
    cleanup();
    const job = jobs.get(jobId);
    if (!job || job.clientId !== clientId) return null;
    if (job.state === "complete")
      return { state: "complete", result: job.result };
    if (job.state === "failed") return { state: "failed", error: job.error };
    return { state: job.state };
  };

  return { start, read, cancel, cancelClient, cleanup, size: () => jobs.size };
}
