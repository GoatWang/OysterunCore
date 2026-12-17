const entries = new Map();
const listeners = new Map();
const DEFAULT_SYNC_TIMEOUT_MS = 15_000;

function emit(roomId) {
  for (const listener of listeners.get(roomId) ?? []) listener();
}

function clearTimer(entry) {
  if (entry?.timer) clearTimeout(entry.timer);
}

export function getOysterunOptimisticTerminalEntries(roomId) {
  return [...entries.values()].filter((entry) => entry.roomId === roomId);
}

export function subscribeOysterunOptimisticTerminal(roomId, listener) {
  const roomListeners = listeners.get(roomId) ?? new Set();
  roomListeners.add(listener);
  listeners.set(roomId, roomListeners);
  return () => {
    roomListeners.delete(listener);
    if (roomListeners.size === 0) listeners.delete(roomId);
  };
}

export function beginOysterunOptimisticTerminal({ requestId, roomId, command }) {
  entries.set(requestId, { requestId, roomId, command, state: 'running', timer: null });
  emit(roomId);
}

export function acceptOysterunOptimisticTerminal(
  requestId,
  { roomId, execId },
  timeoutMs = DEFAULT_SYNC_TIMEOUT_MS,
  onTimeout,
) {
  const entry = entries.get(requestId);
  if (!entry || entry.state !== 'running' || entry.roomId !== roomId || !execId) return;
  clearTimer(entry);
  entry.execId = execId;
  entry.timer = setTimeout(() => {
    const current = entries.get(requestId);
    if (!current || current.state !== 'running') return;
    entries.delete(requestId);
    emit(current.roomId);
    onTimeout?.('Command accepted, but its Chat card did not sync. Check the connection before retrying.');
  }, timeoutMs);
  emit(entry.roomId);
}

export function failOysterunOptimisticTerminal(requestId, message) {
  const entry = entries.get(requestId);
  if (!entry) return false;
  clearTimer(entry);
  entries.delete(requestId);
  emit(entry.roomId);
  return true;
}

export function findOysterunOptimisticTerminal(roomId, execId) {
  if (!roomId || !execId) return undefined;
  return [...entries.values()].find(
    (entry) => entry.roomId === roomId && entry.execId === execId,
  );
}

export function acknowledgeOysterunOptimisticTerminal(roomId, execId) {
  const entry = findOysterunOptimisticTerminal(roomId, execId);
  if (!entry) return false;
  clearTimer(entry);
  entries.delete(entry.requestId);
  emit(entry.roomId);
  return true;
}

// A started row is replaced by its result; once the result is in the timeline the whole
// started row is left out, so no empty sender row stays above the result card.
export function collectOysterunReplacedTerminalStarts(semanticPayloads) {
  const finished = new Set();
  for (const payload of semanticPayloads) {
    if (payload?.semantic_type === 'terminal.command.result' && payload.terminal_exec_id) {
      finished.add(payload.terminal_exec_id);
    }
  }
  return finished;
}

export function isOysterunReplacedTerminalStart(payload, finishedExecIds) {
  return (
    payload?.semantic_type === 'terminal.command.started' &&
    Boolean(payload.terminal_exec_id) &&
    finishedExecIds.has(payload.terminal_exec_id)
  );
}

// Owner 2026-11-08: the real started card is the running indicator. It stays visible until its
// result is in the timeline, whatever state the optimistic entry is in.
export function isOysterunTerminalCardHidden({ semanticType, resultVisible }) {
  return semanticType === 'terminal.command.started' && resultVisible === true;
}

// A mounted card acknowledges its optimistic entry as soon as the exec identity is known,
// also when the HTTP answer that carries it arrives after the card mounted.
export function watchOysterunOptimisticTerminalAck(roomId, execId) {
  if (!roomId || !execId) return () => {};
  const check = () => {
    if (findOysterunOptimisticTerminal(roomId, execId)) {
      acknowledgeOysterunOptimisticTerminal(roomId, execId);
    }
  };
  check();
  return subscribeOysterunOptimisticTerminal(roomId, check);
}

export function resetOysterunOptimisticTerminalForTests() {
  for (const entry of entries.values()) clearTimer(entry);
  entries.clear();
  listeners.clear();
}
