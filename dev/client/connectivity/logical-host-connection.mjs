import { createConnectivityRandomId } from "./random-id.mjs";

const MATRIX_SYNC_PATH = /^\/_matrix\/client\/[^/]+\/sync(?:\?|$)/;
const DEFAULT_TRANSPORT_RETIRE_TIMEOUT_MS = 35_000;

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function withTimeout(promise, timeoutMs, message) {
  let timeoutId;
  const timeout = new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() =>
    clearTimeout(timeoutId)
  );
}

function headersToObject(headers) {
  return Object.fromEntries([...headers.entries()]);
}

function createAbortError() {
  if (typeof DOMException === "function") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

async function fetchWithDeadline(fetchImpl, url, options, timeoutMs) {
  const upstreamSignal = options.signal || null;
  const hasDeadline = Number.isFinite(timeoutMs) && timeoutMs > 0;
  if (!hasDeadline && !upstreamSignal) {
    return await fetchImpl(url, options);
  }

  const controller = new AbortController();
  let deadlineTimer = null;
  let upstreamAbortHandler = null;
  const cancellation = new Promise((_, reject) => {
    if (upstreamSignal) {
      upstreamAbortHandler = () => {
        controller.abort();
        reject(createAbortError());
      };
      if (upstreamSignal.aborted) {
        upstreamAbortHandler();
        return;
      }
      upstreamSignal.addEventListener("abort", upstreamAbortHandler, {
        once: true,
      });
    }
    if (hasDeadline) {
      deadlineTimer = setTimeout(() => {
        const error = new Error(
          `Bootstrap Host request timed out after ${timeoutMs}ms`
        );
        error.code = "logical_transport_bootstrap_timeout";
        reject(error);
        controller.abort();
      }, timeoutMs);
    }
  });

  try {
    return await Promise.race([
      Promise.resolve(
        fetchImpl(url, { ...options, signal: controller.signal })
      ),
      cancellation,
    ]);
  } finally {
    if (deadlineTimer) clearTimeout(deadlineTimer);
    if (upstreamSignal && upstreamAbortHandler) {
      upstreamSignal.removeEventListener("abort", upstreamAbortHandler);
    }
  }
}

export class BootstrapFetchTransport {
  constructor({
    fetchImpl = globalThis.fetch,
    origin = "",
    diagnostic,
    responseGuard = null,
  } = {}) {
    if (typeof fetchImpl !== "function") {
      throw new Error("Bootstrap fetch implementation is required");
    }
    if (responseGuard !== null && typeof responseGuard !== "function") {
      throw new Error("Bootstrap response guard must be a function");
    }
    this.fetchImpl = fetchImpl;
    this.origin = origin.replace(/\/+$/, "");
    this.diagnostic = diagnostic;
    this.responseGuard = responseGuard;
    this.pathKind = "bootstrap";
  }

  async request(request, { requestId }) {
    const headers = new Headers(request.headers || {});
    headers.set("X-Oysterun-Request-Id", requestId);
    const response = await fetchWithDeadline(
      this.fetchImpl,
      `${this.origin}${request.path}`,
      {
        method: request.method,
        headers,
        body: request.body,
        credentials: "same-origin",
        ...(MATRIX_SYNC_PATH.test(request.path) ? { cache: "no-store" } : {}),
        signal: request.signal || null,
      },
      request.timeoutMs
    );
    await this.responseGuard?.(response);
    const body = new Uint8Array(await response.arrayBuffer());
    this.diagnostic?.({
      event_type: "bootstrap_request_completed",
      request_id: requestId,
      status: response.status,
      response_bytes: body.byteLength,
    });
    return {
      ok: true,
      response: {
        status: response.status,
        status_text: response.statusText,
        headers: headersToObject(response.headers),
        body,
      },
    };
  }

  async close() {}
}

export class OysterunLogicalHostConnection {
  constructor({
    bootstrapTransport,
    diagnostic,
    transportRetireTimeoutMs = DEFAULT_TRANSPORT_RETIRE_TIMEOUT_MS,
  }) {
    if (!bootstrapTransport) {
      throw new Error("Bootstrap transport is required");
    }
    this.bootstrapTransport = bootstrapTransport;
    this.activeTransport = bootstrapTransport;
    this.transportChangeWaiters = new Set();
    this.activePathKind = "bootstrap";
    this.activeConnectionId = null;
    this.diagnostic = diagnostic;
    this.transportRetireTimeoutMs = transportRetireTimeoutMs;
    this.transportStates = new Map();
    this.retiringTransports = new Set();
    this.transitionGeneration = 0;
    this.transitionState = "stable";
    this.syncOwnerId = null;
    // P654 F1 / P776: Matrix sync and safe read requests (GET/HEAD) in flight on a
    // WebRTC transport being abandoned immediately move to the new active path.
    this.inFlightSyncRequests = new Set();
    this.inFlightSafeReadRequests = new Set();
    this.closed = false;
    this.ensureTransportState(bootstrapTransport);
  }

  emitDiagnostic(event) {
    this.diagnostic?.({
      schema: "oysterun.connectivity.logical_host_connection.v1",
      at: new Date().toISOString(),
      active_path_kind: this.activePathKind,
      active_connection_id: this.activeConnectionId,
      ...event,
    });
  }

  acquireSyncOwner(ownerId) {
    if (this.closed) throw new Error("Logical Host connection is closed");
    if (typeof ownerId !== "string" || !ownerId) {
      throw new Error("sync owner id is required");
    }
    if (this.syncOwnerId && this.syncOwnerId !== ownerId) {
      throw new Error(
        `Matrix sync is already owned by ${this.syncOwnerId}; duplicate stream rejected`
      );
    }
    this.syncOwnerId = ownerId;
    this.emitDiagnostic({
      event_type: "matrix_sync_owner_acquired",
      sync_owner_id: ownerId,
    });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (this.syncOwnerId === ownerId) this.syncOwnerId = null;
      this.emitDiagnostic({
        event_type: "matrix_sync_owner_released",
        sync_owner_id: ownerId,
      });
    };
  }

  ensureTransportState(transport) {
    let state = this.transportStates.get(transport);
    if (!state) {
      state = {
        inFlight: 0,
        idleWaiters: new Set(),
        retirePromise: null,
      };
      this.transportStates.set(transport, state);
    }
    return state;
  }

  acquireTransportLease(transport) {
    const state = this.ensureTransportState(transport);
    state.inFlight += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      state.inFlight -= 1;
      if (state.inFlight !== 0) return;
      for (const waiter of state.idleWaiters) waiter.resolve();
      state.idleWaiters.clear();
    };
  }

  async waitForTransportIdle(transport) {
    const state = this.ensureTransportState(transport);
    if (state.inFlight === 0) return;
    const waiter = deferred();
    state.idleWaiters.add(waiter);
    try {
      await withTimeout(
        waiter.promise,
        this.transportRetireTimeoutMs,
        "Previous logical transport did not become idle"
      );
    } finally {
      state.idleWaiters.delete(waiter);
    }
  }

  retireTransport(transport, { transitionGeneration, reason }) {
    if (transport === this.bootstrapTransport) return Promise.resolve();
    const state = this.ensureTransportState(transport);
    if (state.retirePromise) return state.retirePromise;

    const retirePromise = (async () => {
      this.emitDiagnostic({
        event_type: "logical_transport_retirement_started",
        transition_generation: transitionGeneration,
        reason,
        in_flight_request_count: state.inFlight,
      });
      let graceful = true;
      try {
        await this.waitForTransportIdle(transport);
      } catch (error) {
        graceful = false;
        this.emitDiagnostic({
          event_type: "logical_transport_retirement_timed_out",
          transition_generation: transitionGeneration,
          reason,
          in_flight_request_count: state.inFlight,
          error_code: "logical_transport_retirement_timeout",
        });
      }
      await transport.close?.({ graceful });
      this.transportStates.delete(transport);
      this.emitDiagnostic({
        event_type: "logical_transport_retired",
        transition_generation: transitionGeneration,
        reason,
        graceful,
      });
    })();
    state.retirePromise = retirePromise;
    this.retiringTransports.add(retirePromise);
    void retirePromise.finally(() => {
      this.retiringTransports.delete(retirePromise);
      if (this.transitionGeneration === transitionGeneration) {
        this.transitionState = "stable";
      }
    });
    return retirePromise;
  }

  async waitForTransportReplacement(transport, restart) {
    const waiter = deferred();
    if (this.activeTransport === transport) this.transportChangeWaiters.add(waiter);
    else waiter.resolve();
    try {
      // A coalesced or cancelled reconciliation can finish without switching paths.
      return await Promise.race([restart, waiter.promise]);
    } finally {
      this.transportChangeWaiters.delete(waiter);
    }
  }

  changeActiveTransport({ transport, pathKind, connectionId, reason }) {
    const previousTransport = this.activeTransport;
    const previousPathKind = this.activePathKind;
    if (
      previousTransport === transport &&
      previousPathKind === pathKind &&
      this.activeConnectionId === connectionId
    ) {
      return Promise.resolve();
    }

    const transitionGeneration = ++this.transitionGeneration;
    this.transitionState =
      pathKind === "webrtc" ? "promoting_webrtc" : "falling_back_bootstrap";
    this.activeTransport = transport;
    this.activePathKind = pathKind;
    this.activeConnectionId = connectionId;
    this.ensureTransportState(transport);
    if (previousTransport !== transport) {
      for (const waiter of this.transportChangeWaiters) waiter.resolve();
      this.transportChangeWaiters.clear();
    }
    this.emitDiagnostic({
      event_type: "active_path_changed",
      transition_generation: transitionGeneration,
      previous_path_kind: previousPathKind,
      next_path_kind: pathKind,
      reason,
    });

    if (previousPathKind === "webrtc" && previousTransport !== transport) {
      // P654 F1 / P776: any Matrix sync or safe read (GET/HEAD) still waiting on the
      // WebRTC path being given up moves to the new active path at once and releases
      // its old lease so closePeer() does not stall for 30 s. Mutations never move.
      for (const entry of this.inFlightSyncRequests) {
        if (entry.transport === previousTransport) entry.moveToActivePath();
      }
      for (const entry of this.inFlightSafeReadRequests) {
        if (entry.transport === previousTransport) entry.moveToActivePath();
      }
      return this.retireTransport(previousTransport, {
        transitionGeneration,
        reason,
      });
    }
    this.transitionState = "stable";
    return Promise.resolve();
  }

  async request(
    request,
    {
      requestId = createConnectivityRandomId(),
      syncOwnerId = null,
      timeoutMs = undefined,
      onUploadProgress = null,
      photoRead = false,
      onDispatch = null,
    } = {}
  ) {
    if (this.closed) throw new Error("Logical Host connection is closed");
    if (MATRIX_SYNC_PATH.test(request.path)) {
      if (!syncOwnerId || syncOwnerId !== this.syncOwnerId) {
        throw new Error(
          "Matrix sync request requires the single active sync owner"
        );
      }
    }
    const isMatrixSync = MATRIX_SYNC_PATH.test(request.path);
    if (isMatrixSync) {
      return await this.requestMatrixSync(request, { requestId, timeoutMs, onDispatch });
    }
    const method = String(request.method || "GET").toUpperCase();
    const isSafeRead = method === "GET" || method === "HEAD";
    if (isSafeRead) {
      return await this.requestSafeRead(request, {
        requestId,
        timeoutMs,
        onUploadProgress,
        photoRead,
        onDispatch,
      });
    }
    const transport = this.activeTransport;
    const pathKind = this.activePathKind;
    const startedAt = Date.now();
    const releaseTransport = this.acquireTransportLease(transport);
    // P308: report the transport that really carries this request; the caller
    // decodes and meters by it, not by the path it saw before awaiting the body.
    onDispatch?.({ pathKind });
    this.emitDiagnostic({
      event_type: isMatrixSync
        ? "matrix_sync_request_started"
        : "logical_request_started",
      request_id: requestId,
      path_kind: pathKind,
      request_timeout_ms: timeoutMs,
    });
    try {
      const result = await transport.request(request, {
        requestId,
        signal: request.signal || null,
        onUploadProgress,
        photoRead,
        timeoutMs,
      });
      this.emitDiagnostic({
        event_type: isMatrixSync
          ? "matrix_sync_request_completed"
          : "logical_request_completed",
        request_id: requestId,
        path_kind: pathKind,
        request_duration_ms: Math.max(0, Date.now() - startedAt),
      });
      return result;
    } catch (error) {
      this.emitDiagnostic({
        event_type: isMatrixSync
          ? "matrix_sync_request_failed"
          : "logical_request_failed",
        request_id: requestId,
        path_kind: pathKind,
        error_code: error?.code || "logical_request_failed",
        request_duration_ms: Math.max(0, Date.now() - startedAt),
      });
      // Never retry an in-flight mutation on another path. The caller may
      // resolve its request id before deciding whether a retry is safe.
      throw error;
    } finally {
      releaseTransport();
    }
  }

  // P776: a safe read (GET/HEAD) waiting on a WebRTC transport that is abandoned for
  // Bootstrap moves immediately to the new active path and releases its old lease so
  // neither the caller nor closePeer() stalls for 30 s. Mutations never use this path.
  async requestSafeRead(
    request,
    { requestId, timeoutMs, onUploadProgress, photoRead, onDispatch }
  ) {
    const startedAt = Date.now();
    for (;;) {
      const transport = this.activeTransport;
      const pathKind = this.activePathKind;
      let moveToActivePath;
      const moved = new Promise((resolve) => {
        moveToActivePath = () => resolve({ moved: true });
      });
      const entry = { transport, moveToActivePath };
      this.inFlightSafeReadRequests.add(entry);
      const releaseTransport = this.acquireTransportLease(transport);
      onDispatch?.({ pathKind });
      this.emitDiagnostic({
        event_type: "logical_request_started",
        request_id: requestId,
        path_kind: pathKind,
        request_timeout_ms: timeoutMs,
      });
      const attempt = transport.request(request, {
        requestId,
        signal: request.signal || null,
        onUploadProgress,
        photoRead,
        timeoutMs,
      });
      try {
        const outcome = await Promise.race([
          attempt.then((result) => ({ result })),
          moved,
        ]);
        if (outcome.moved) {
          attempt.catch(() => {});
          if (request.signal?.aborted) {
            throw new DOMException("The operation was aborted.", "AbortError");
          }
          if (this.closed) throw new Error("Logical Host connection is closed");
          this.emitDiagnostic({
            event_type: "logical_request_moved",
            request_id: requestId,
            from_path_kind: pathKind,
            to_path_kind: this.activePathKind,
            request_duration_ms: Math.max(0, Date.now() - startedAt),
          });
          continue;
        }
        this.emitDiagnostic({
          event_type: "logical_request_completed",
          request_id: requestId,
          path_kind: pathKind,
          request_duration_ms: Math.max(0, Date.now() - startedAt),
        });
        return outcome.result;
      } catch (error) {
        this.emitDiagnostic({
          event_type: "logical_request_failed",
          request_id: requestId,
          path_kind: pathKind,
          error_code: error?.code || "logical_request_failed",
          request_duration_ms: Math.max(0, Date.now() - startedAt),
        });
        throw error;
      } finally {
        this.inFlightSafeReadRequests.delete(entry);
        releaseTransport();
      }
    }
  }

  // P654 F1: a Matrix sync request (a read-only long poll, safe to send again) runs on the active path; when that
  // path is a WebRTC path being given up, the request is sent again on the new active path and the caller gets that
  // answer. The abandoned attempt keeps no lease and its outcome is ignored. Mutations never move (see request()).
  async requestMatrixSync(request, { requestId, timeoutMs, onDispatch }) {
    const startedAt = Date.now();
    for (;;) {
      const transport = this.activeTransport;
      const pathKind = this.activePathKind;
      let moveToActivePath;
      const moved = new Promise((resolve) => {
        moveToActivePath = () => resolve({ moved: true });
      });
      const entry = { transport, moveToActivePath };
      this.inFlightSyncRequests.add(entry);
      const releaseTransport = this.acquireTransportLease(transport);
      onDispatch?.({ pathKind });
      this.emitDiagnostic({
        event_type: "matrix_sync_request_started",
        request_id: requestId,
        path_kind: pathKind,
        request_timeout_ms: timeoutMs,
      });
      const attempt = transport.request(request, {
        requestId,
        signal: request.signal || null,
        onUploadProgress: null,
        timeoutMs,
      });
      try {
        const outcome = await Promise.race([attempt.then((result) => ({ result })), moved]);
        if (outcome.moved) {
          attempt.catch(() => {});
          if (this.closed) throw new Error("Logical Host connection is closed");
          this.emitDiagnostic({
            event_type: "matrix_sync_request_moved",
            request_id: requestId,
            from_path_kind: pathKind,
            to_path_kind: this.activePathKind,
            request_duration_ms: Math.max(0, Date.now() - startedAt),
          });
          continue;
        }
        this.emitDiagnostic({
          event_type: "matrix_sync_request_completed",
          request_id: requestId,
          path_kind: pathKind,
          request_duration_ms: Math.max(0, Date.now() - startedAt),
        });
        return outcome.result;
      } catch (error) {
        this.emitDiagnostic({
          event_type: "matrix_sync_request_failed",
          request_id: requestId,
          path_kind: pathKind,
          error_code: error?.code || "logical_request_failed",
          request_duration_ms: Math.max(0, Date.now() - startedAt),
        });
        throw error;
      } finally {
        this.inFlightSyncRequests.delete(entry);
        releaseTransport();
      }
    }
  }

  async activateWebRtc({ transport, connectionId }) {
    if (this.closed) throw new Error("Logical Host connection is closed");
    if (!transport || typeof transport.request !== "function") {
      throw new Error("Ready WebRTC transport is required");
    }
    if (typeof connectionId !== "string" || !connectionId) {
      throw new Error("WebRTC connection id is required");
    }
    await this.changeActiveTransport({
      transport,
      pathKind: "webrtc",
      connectionId,
      reason: "webrtc_ready",
    });
  }

  async activateBootstrap({ reason = "webrtc_unavailable" } = {}) {
    if (this.closed) throw new Error("Logical Host connection is closed");
    await this.changeActiveTransport({
      transport: this.bootstrapTransport,
      pathKind: "bootstrap",
      connectionId: null,
      reason,
    });
  }

  status() {
    return {
      active_path_kind: this.activePathKind,
      active_connection_id: this.activeConnectionId,
      transition_generation: this.transitionGeneration,
      transition_state: this.transitionState,
      active_in_flight_request_count: this.ensureTransportState(
        this.activeTransport
      ).inFlight,
      retiring_transport_count: this.retiringTransports.size,
      matrix_sync_owner_id: this.syncOwnerId,
      closed: this.closed,
    };
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    if (
      this.activeTransport !== this.bootstrapTransport &&
      typeof this.activeTransport.close === "function"
    ) {
      await this.waitForTransportIdle(this.activeTransport).catch(() => {});
      await this.activeTransport.close({ graceful: true });
    }
    await Promise.allSettled([...this.retiringTransports]);
    await this.bootstrapTransport.close?.();
    this.syncOwnerId = null;
    this.emitDiagnostic({ event_type: "logical_host_connection_closed" });
  }
}
