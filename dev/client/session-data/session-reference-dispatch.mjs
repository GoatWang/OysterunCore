export const SESSION_REFERENCE_EVENT = "oysterun:session-reference";
export const SESSION_REFERENCE_CHANNEL = "oysterun-session-reference-v1";

export function normalizeSessionReferenceDetail(detail) {
  const sessionId =
    typeof detail?.sessionId === "string" ? detail.sessionId.trim() : "";
  const sessionName =
    typeof detail?.sessionName === "string" ? detail.sessionName.trim() : "";
  if (!sessionId || !sessionName) return null;
  return { sessionId, sessionName };
}

export function dispatchSessionReference(
  detail,
  targetWindow = globalThis.window
) {
  const normalized = normalizeSessionReferenceDetail(detail);
  if (!normalized) return false;
  try {
    const localEvent = new CustomEvent(SESSION_REFERENCE_EVENT, {
      detail: normalized,
      cancelable: true,
    });
    const handledLocally = targetWindow?.dispatchEvent?.(localEvent) === false;
    if (!handledLocally && typeof BroadcastChannel === "function") {
      const channel = new BroadcastChannel(SESSION_REFERENCE_CHANNEL);
      channel.postMessage({ type: SESSION_REFERENCE_EVENT, detail: normalized });
      channel.close();
    }
    return handledLocally;
  } catch {
    return false;
  }
}

export function subscribeSessionReferences(
  listener,
  targetWindow = globalThis.window
) {
  const accept = (detail) => {
    const normalized = normalizeSessionReferenceDetail(detail);
    return normalized ? listener(normalized) === true : false;
  };
  const onWindowEvent = (event) => {
    if (accept(event?.detail)) event?.preventDefault?.();
  };
  targetWindow?.addEventListener?.(SESSION_REFERENCE_EVENT, onWindowEvent);
  const channel =
    typeof BroadcastChannel === "function"
      ? new BroadcastChannel(SESSION_REFERENCE_CHANNEL)
      : null;
  const onChannelMessage = (event) => {
    if (event?.data?.type === SESSION_REFERENCE_EVENT)
      accept(event.data.detail);
  };
  channel?.addEventListener("message", onChannelMessage);
  return () => {
    targetWindow?.removeEventListener?.(SESSION_REFERENCE_EVENT, onWindowEvent);
    channel?.removeEventListener("message", onChannelMessage);
    channel?.close();
  };
}
