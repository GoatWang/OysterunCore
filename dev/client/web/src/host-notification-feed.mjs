// P336: the Host sends this frame on every feed socket (host-service/server.mjs
// FEED_HEARTBEAT_INTERVAL_MS, 10 s). Once a feed has seen one, a socket that
// delivers nothing for livenessTimeoutMs is treated as dead and replaced.
export const HOST_NOTIFICATION_FEED_HEARTBEAT_TYPE = "feed.heartbeat";

function managedHostIsUnavailable(getManagedHostStatus, suppressed) {
  if (suppressed) return true;
  try {
    return getManagedHostStatus?.()?.managed_host_unavailable === true;
  } catch {
    return false;
  }
}

export function createHostNotificationFeedController({
  pathname,
  payloadType,
  onPayload,
  onOpen,
  onBeforeReconnect,
  onBeforeReconnectDecision,
  getToken,
  getManagedHostStatus,
  waitForManagedHostAvailability,
  WebSocketCtor = globalThis.WebSocket,
  getLocation = () => globalThis.location,
  setTimeoutImpl = globalThis.setTimeout?.bind(globalThis),
  clearTimeoutImpl = globalThis.clearTimeout?.bind(globalThis),
  reconnectDelayMs = 2000,
  maxRetryDelayMs = 10_000,
  livenessTimeoutMs = 20_000,
  // P654: on resume, a socket silent for longer than one heartbeat (10 s) plus margin is treated as dead.
  resumeSilenceMs = 12_000,
  now = () => Date.now(),
} = {}) {
  if (typeof pathname !== "string" || !pathname.startsWith("/")) {
    throw new Error("Notification feed pathname is required");
  }
  if (typeof payloadType !== "string" || !payloadType.trim()) {
    throw new Error("Notification feed payload type is required");
  }
  if (typeof onPayload !== "function") {
    throw new Error("Notification feed payload handler is required");
  }
  let socket = null;
  let reconnectTimer = null;
  let livenessTimer = null;
  let managedHostUnavailable = false;
  let availabilityCheckPromise = null;
  let reconnectGuardPending = false;
  let lifecycleGeneration = 0;
  let enabled = false;
  let closed = false;
  let heartbeatSeen = false;
  let lastFrameAt = 0;
  let retryDelayMs = reconnectDelayMs;
  // R1027-OW5: the last Host feed position this page received. A reconnect
  // asks the Host for what it missed after it; the first connection does not.
  let feedInstance = "";
  let feedSeq = 0;

  function canAttempt() {
    return (
      !closed &&
      enabled &&
      typeof WebSocketCtor === "function"
    );
  }

  function hostUnavailable() {
    return managedHostIsUnavailable(
      getManagedHostStatus,
      managedHostUnavailable
    );
  }

  function canConnect() {
    return canAttempt() && !hostUnavailable() && !reconnectGuardPending;
  }

  function feedUrl() {
    const location = getLocation();
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const url = new URL(pathname, `${protocol}//${location.host}`);
    if (feedInstance) {
      url.searchParams.set("instance", feedInstance);
      url.searchParams.set("after", String(feedSeq));
    }
    return url.toString();
  }

  function cancelReconnect() {
    if (reconnectTimer === null) return;
    clearTimeoutImpl?.(reconnectTimer);
    reconnectTimer = null;
  }

  function cancelLiveness() {
    if (livenessTimer === null) return;
    clearTimeoutImpl?.(livenessTimer);
    livenessTimer = null;
  }

  function nextRetryDelay() {
    const delay = retryDelayMs;
    retryDelayMs = Math.min(retryDelayMs * 2, maxRetryDelayMs);
    return delay;
  }

  function scheduleReconnect(delayMs = reconnectDelayMs) {
    if (!canConnect() || reconnectTimer !== null) return;
    reconnectTimer = setTimeoutImpl?.(() => {
      reconnectTimer = null;
      if (!canConnect()) {
        recoverConnection();
        return;
      }
      openSocket();
    }, delayMs);
  }

  // P336: while the Host is unreachable (marked unavailable, or the probe
  // fails), keep re-checking with a capped backoff instead of giving up, so
  // the feed reopens once the Host is back. One timer at a time. A Host
  // marked unavailable through handleManagedHostStatus is reopened by its
  // recovery status instead.
  function scheduleRecovery() {
    if (managedHostUnavailable) return;
    if (!canAttempt() || reconnectTimer !== null) return;
    reconnectTimer = setTimeoutImpl?.(() => {
      reconnectTimer = null;
      recoverConnection();
    }, nextRetryDelay());
  }

  function recoverConnection({ immediate = false } = {}) {
    if (!canAttempt() || availabilityCheckPromise || reconnectGuardPending) return;
    if (socket || managedHostUnavailable) return;
    const guardGeneration = lifecycleGeneration;
    const continueRecovery = () => {
      if (guardGeneration !== lifecycleGeneration || !canAttempt() || socket || managedHostUnavailable) {
        return;
      }
      if (immediate && canConnect()) {
        openSocket();
        return;
      }
      if (typeof waitForManagedHostAvailability !== "function") {
        if (hostUnavailable()) scheduleRecovery();
        else scheduleReconnect();
        return;
      }
      const probePromise = Promise.resolve(waitForManagedHostAvailability())
        .then((available) => {
          if (guardGeneration !== lifecycleGeneration || !canAttempt() || socket) return;
          if (hostUnavailable()) {
            scheduleRecovery();
            return;
          }
          if (available) {
            scheduleReconnect(nextRetryDelay());
            return;
          }
          // The Host is not marked unavailable but the probe failed: attempt
          // the socket after the backoff delay.
          scheduleReconnect(nextRetryDelay());
        })
        .catch(() => {
          if (guardGeneration !== lifecycleGeneration || !canAttempt() || socket) return;
          if (hostUnavailable()) scheduleRecovery();
          else scheduleReconnect(nextRetryDelay());
        })
        .finally(() => {
          if (availabilityCheckPromise === probePromise) {
            availabilityCheckPromise = null;
          }
        });
      availabilityCheckPromise = probePromise;
    };
    if (typeof onBeforeReconnect === "function") {
      reconnectGuardPending = true;
      const isCurrentGuard = () =>
        guardGeneration === lifecycleGeneration && !closed && enabled;
      const guardContext = {
        generation: guardGeneration,
        isCurrent: isCurrentGuard,
      };
      const guardPromise = Promise.resolve()
        .then(() => {
          if (!isCurrentGuard()) return null;
          return onBeforeReconnect(guardContext);
        })
        .then((decision) => {
          if (availabilityCheckPromise === guardPromise) {
            availabilityCheckPromise = null;
          }
          if (!isCurrentGuard()) {
            return;
          }
          reconnectGuardPending = false;
          if (decision && typeof decision === "object" && decision.action === "stale") {
            return;
          }
          if (typeof onBeforeReconnectDecision === "function") {
            onBeforeReconnectDecision(decision, guardContext);
          }
          const stop =
            decision === false ||
            decision === "stop" ||
            (decision &&
              typeof decision === "object" &&
              (decision.stop === true ||
                decision.action === "revoked" ||
                decision.action === "auth_rejected"));
          if (stop) {
            disconnect();
            return;
          }
          continueRecovery();
        })
        .catch(() => {
          if (availabilityCheckPromise === guardPromise) {
            availabilityCheckPromise = null;
          }
          if (!isCurrentGuard()) {
            return;
          }
          reconnectGuardPending = false;
          continueRecovery();
        });
      availabilityCheckPromise = guardPromise;
      return;
    }
    continueRecovery();
  }

  function armLiveness(candidate) {
    cancelLiveness();
    if (!heartbeatSeen || socket !== candidate) return;
    livenessTimer = setTimeoutImpl?.(() => {
      livenessTimer = null;
      if (socket !== candidate) return;
      // Open but silent: replace the socket.
      socket = null;
      try {
        candidate.close();
      } catch {
        // The replacement below does not depend on this close.
      }
      recoverConnection();
    }, livenessTimeoutMs);
  }

  function disconnectSocket() {
    cancelReconnect();
    cancelLiveness();
    const activeSocket = socket;
    socket = null;
    if (!activeSocket) return;
    try {
      activeSocket.close();
    } catch {
      // Best-effort cleanup. The state gate still prevents reconnect.
    }
  }

  function openSocket() {
    if (!canConnect()) return false;
    if (
      socket &&
      (socket.readyState === WebSocketCtor.OPEN ||
        socket.readyState === WebSocketCtor.CONNECTING)
    ) {
      return false;
    }
    const requestedReplay = Boolean(feedInstance);
    const candidate = new WebSocketCtor(feedUrl());
    socket = candidate;
    candidate.onopen = () => {
      if (socket !== candidate) return;
      retryDelayMs = reconnectDelayMs;
      lastFrameAt = now();
      armLiveness(candidate);
      if (typeof onOpen === "function") onOpen();
    };
    candidate.onmessage = (event) => {
      if (socket !== candidate) return;
      lastFrameAt = now();
      let payload = null;
      try {
        payload = JSON.parse(event.data);
      } catch {
        armLiveness(candidate);
        return;
      }
      if (payload?.type === HOST_NOTIFICATION_FEED_HEARTBEAT_TYPE) {
        heartbeatSeen = true;
      }
      const hasCursor =
        typeof payload?.feed_instance === "string" &&
        Number.isSafeInteger(payload?.feed_seq);
      const isPayload = payload?.type === payloadType;
      if (hasCursor) {
        if (payload.feed_instance !== feedInstance) {
          // First connect or Host restart: adopt the new instance baseline.
          feedInstance = payload.feed_instance;
          feedSeq = payload.feed_seq;
        } else if (isPayload) {
          // Advance per delivered event so a mid-replay disconnect resumes after the last processed event.
          feedSeq = Math.max(feedSeq, payload.feed_seq);
        } else if (!requestedReplay || payload?.replay_complete === true) {
          // On reconnect with `after`, only advance cursor from `status` once replay completes
          // (never prematurely before replayed events arrive).
          feedSeq = Math.max(feedSeq, payload.feed_seq);
        }
      }
      armLiveness(candidate);
      if (!isPayload) return;
      onPayload(payload);
    };
    candidate.onclose = () => {
      if (socket !== candidate) return;
      socket = null;
      cancelLiveness();
      recoverConnection();
    };
    candidate.onerror = () => {
      if (socket !== candidate) return;
      try {
        candidate.close();
      } catch {
        // The close/reconnect path remains bounded by current state.
      }
    };
    return true;
  }

  function connect() {
    if (enabled && reconnectGuardPending) {
      return false;
    }
    if (
      enabled &&
      socket &&
      (socket.readyState === WebSocketCtor?.OPEN ||
        socket.readyState === WebSocketCtor?.CONNECTING)
    ) {
      return false;
    }
    if (enabled && !socket && typeof onBeforeReconnect === "function") {
      recoverConnection({ immediate: true });
      return false;
    }
    lifecycleGeneration += 1;
    reconnectGuardPending = false;
    availabilityCheckPromise = null;
    enabled = true;
    return openSocket();
  }

  function disconnect() {
    lifecycleGeneration += 1;
    reconnectGuardPending = false;
    availabilityCheckPromise = null;
    enabled = false;
    disconnectSocket();
  }

  function handleManagedHostStatus(status) {
    const unavailable = status?.managed_host_unavailable === true;
    managedHostUnavailable = unavailable;
    if (unavailable) {
      disconnectSocket();
      return;
    }
    if (reconnectGuardPending) {
      return;
    }
    if (typeof onBeforeReconnect === "function" && !socket) {
      recoverConnection({ immediate: true });
      return;
    }
    openSocket();
  }

  // P654: the page came back (App foreground, tab visible, network back). After a background network loss the
  // socket can be open but dead, and a pending reconnect can be up to maxRetryDelayMs away; waiting for the
  // liveness timer and the backoff kept the Session list, and with it the read acknowledgement, stale for 20-40 s.
  // Replace a silent socket and connect now instead.
  function resume() {
    if (!canAttempt() || reconnectGuardPending) return false;
    if (socket) {
      if (socket.readyState !== WebSocketCtor.OPEN || !heartbeatSeen) return false;
      if (now() - lastFrameAt <= resumeSilenceMs) return false;
      const silent = socket;
      socket = null;
      cancelLiveness();
      try {
        silent.close();
      } catch {
        // The replacement below does not depend on this close.
      }
    }
    cancelReconnect();
    retryDelayMs = reconnectDelayMs;
    if (!canConnect()) {
      recoverConnection();
      return false;
    }
    if (typeof onBeforeReconnect === "function") {
      recoverConnection({ immediate: true });
      return false;
    }
    return openSocket();
  }

  function resetCursor() {
    feedInstance = "";
    feedSeq = 0;
  }

  function close() {
    lifecycleGeneration += 1;
    reconnectGuardPending = false;
    availabilityCheckPromise = null;
    closed = true;
    enabled = false;
    disconnectSocket();
  }

  function status() {
    return {
      connected: Boolean(
        socket && socket.readyState === WebSocketCtor?.OPEN
      ),
      connecting: Boolean(
        socket && socket.readyState === WebSocketCtor?.CONNECTING
      ),
      reconnect_scheduled: reconnectTimer !== null,
      availability_check_active: availabilityCheckPromise !== null,
      reconnect_guard_pending: reconnectGuardPending,
      liveness_armed: livenessTimer !== null,
      heartbeat_seen: heartbeatSeen,
      managed_host_unavailable: managedHostUnavailable,
      enabled,
      closed,
    };
  }

  return {
    connect,
    disconnect,
    handleManagedHostStatus,
    resume,
    resetCursor,
    close,
    status,
  };
}
