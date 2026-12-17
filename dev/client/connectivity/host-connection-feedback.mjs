export const HOST_CONNECTION_RECONNECT_WARNING_DELAY_MS = 5_000;
export const HOST_CONNECTION_LOST_DELAY_MS = 30_000;
export const PAGE_REFRESH_PENDING_RESET_MS = 1_500;

function boundedString(value) {
  return typeof value === "string" ? value.trim() : "";
}

// R1027-OW21: a Host page shows its own connection state. The browser connection
// reports it beside the overall state; requests of the Chat client kept loaded
// behind the Host page are not part of it (beta.32 Host pages ran no Chat client).
export function hostPageConnectionStatus(status = {}) {
  if (typeof status?.host_page_last_request_failed !== "boolean") return status;
  return {
    ...status,
    last_request_failed: status.host_page_last_request_failed,
    connection_state: status.host_page_connection_state ?? status.connection_state,
  };
}

export function normalizeHostConnectionStatus(status = {}) {
  const originKind =
    status.origin_kind === "managed_endpoint"
      ? "managed_endpoint"
      : "direct_host";
  const activePathKind = boundedString(status.active_path_kind);
  const unavailable =
    status.closed === true ||
    status.browser_online === false ||
    status.managed_host_unavailable === true ||
    status.last_request_failed === true ||
    ["closed", "disconnected", "recovering", "unavailable"].includes(
      status.connection_state
    );
  // P296: a page not opened through the Tunnel URL reaches the Host on a
  // local address; this is a status description, not a separate entry.
  let qualifier = "Local address";
  if (originKind === "managed_endpoint") {
    qualifier =
      activePathKind === "webrtc" ? "Managed WebRTC" : "Managed Endpoint";
  }
  return {
    connected: !unavailable,
    qualifier,
    origin_kind: originKind,
    active_path_kind: activePathKind || null,
  };
}

export function connectionFeedbackPresentation({
  signal,
  disconnectedAt = null,
  now = Date.now(),
} = {}) {
  if (!signal || signal.connected === true) {
    return {
      visible: true,
      state: "connected",
      label: "Connected",
      qualifier: signal?.qualifier || "",
    };
  }
  const elapsedMs = Math.max(0, now - (disconnectedAt ?? now));
  if (elapsedMs < HOST_CONNECTION_RECONNECT_WARNING_DELAY_MS) {
    return {
      visible: false,
      state: "transient",
      label: "",
      qualifier: signal.qualifier,
    };
  }
  // P825 H31 (Owner Tweak 5a = A): Direct Host pages have no background auto-reconnect;
  // report "Connection lost." honestly from 5s onward instead of fake "Reconnecting..." / "Still retrying.".
  if (signal.origin_kind === "direct_host") {
    return {
      visible: true,
      state: "lost",
      label: "Connection lost.",
      qualifier: signal.qualifier,
    };
  }
  if (elapsedMs < HOST_CONNECTION_LOST_DELAY_MS) {
    return {
      visible: true,
      state: "reconnecting",
      label: "Reconnecting...",
      qualifier: signal.qualifier,
    };
  }
  return {
    visible: true,
    state: "lost",
    label: "Connection Lost. Still retrying.",
    qualifier: signal.qualifier,
  };
}

function presentationKey(presentation) {
  return JSON.stringify([
    presentation.visible,
    presentation.state,
    presentation.label,
    presentation.qualifier,
  ]);
}

export function createHostConnectionFeedbackController({
  onPresentation,
  now = () => Date.now(),
  setTimeoutImpl = globalThis.setTimeout.bind(globalThis),
  clearTimeoutImpl = globalThis.clearTimeout.bind(globalThis),
} = {}) {
  if (typeof onPresentation !== "function") {
    throw new Error("Host connection feedback listener is required");
  }
  let signal = null;
  let disconnectedAt = null;
  let warningTimer = null;
  let lostTimer = null;
  let lastPresentationKey = "";
  let timerGeneration = 0;
  let closed = false;

  const emit = () => {
    if (closed) return;
    const presentation = connectionFeedbackPresentation({
      signal,
      disconnectedAt,
      now: now(),
    });
    const nextKey = presentationKey(presentation);
    if (nextKey === lastPresentationKey) return;
    lastPresentationKey = nextKey;
    onPresentation(presentation);
  };

  const clearTimers = () => {
    timerGeneration += 1;
    if (warningTimer !== null) clearTimeoutImpl(warningTimer);
    if (lostTimer !== null) clearTimeoutImpl(lostTimer);
    warningTimer = null;
    lostTimer = null;
  };

  const scheduleThresholds = () => {
    const generation = timerGeneration;
    warningTimer = setTimeoutImpl(() => {
      // A queued callback must not publish after recovery/unmount or erase a
      // newer recovery's timer handle.
      if (closed || generation !== timerGeneration) return;
      warningTimer = null;
      emit();
    }, HOST_CONNECTION_RECONNECT_WARNING_DELAY_MS);
    lostTimer = setTimeoutImpl(() => {
      if (closed || generation !== timerGeneration) return;
      lostTimer = null;
      emit();
    }, HOST_CONNECTION_LOST_DELAY_MS);
  };

  return {
    handleStatus(status) {
      if (closed) return;
      const nextSignal = normalizeHostConnectionStatus(status);
      const wasConnected = signal?.connected !== false;
      signal = nextSignal;
      if (nextSignal.connected) {
        disconnectedAt = null;
        clearTimers();
        emit();
        return;
      }
      if (wasConnected || disconnectedAt === null) {
        disconnectedAt = now();
        clearTimers();
        scheduleThresholds();
      }
      emit();
    },
    render() {
      emit();
    },
    close() {
      closed = true;
      clearTimers();
    },
  };
}

export function createPageRefreshController({
  reload,
  onPendingChange = () => {},
  setTimeoutImpl = globalThis.setTimeout.bind(globalThis),
  clearTimeoutImpl = globalThis.clearTimeout.bind(globalThis),
  pendingResetMs = PAGE_REFRESH_PENDING_RESET_MS,
} = {}) {
  if (typeof reload !== "function") {
    throw new Error("Page reload callback is required");
  }
  let pending = false;
  let resetTimer = null;

  const setPending = (nextPending) => {
    pending = nextPending;
    onPendingChange(pending);
  };

  return {
    request() {
      if (pending) return false;
      setPending(true);
      resetTimer = setTimeoutImpl(() => {
        resetTimer = null;
        setPending(false);
      }, pendingResetMs);
      reload();
      return true;
    },
    isPending() {
      return pending;
    },
    close() {
      if (resetTimer !== null) clearTimeoutImpl(resetTimer);
      resetTimer = null;
      if (pending) setPending(false);
    },
  };
}
