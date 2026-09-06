export const HOST_CONNECTION_RECONNECT_WARNING_DELAY_MS = 1_500;
export const HOST_CONNECTION_LOST_DELAY_MS = 30_000;
export const PAGE_REFRESH_PENDING_RESET_MS = 1_500;

function boundedString(value) {
  return typeof value === "string" ? value.trim() : "";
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
  let qualifier = "Direct Host";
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

  const emit = () => {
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
    if (warningTimer !== null) clearTimeoutImpl(warningTimer);
    if (lostTimer !== null) clearTimeoutImpl(lostTimer);
    warningTimer = null;
    lostTimer = null;
  };

  const scheduleThresholds = () => {
    warningTimer = setTimeoutImpl(() => {
      warningTimer = null;
      emit();
    }, HOST_CONNECTION_RECONNECT_WARNING_DELAY_MS);
    lostTimer = setTimeoutImpl(() => {
      lostTimer = null;
      emit();
    }, HOST_CONNECTION_LOST_DELAY_MS);
  };

  return {
    handleStatus(status) {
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
