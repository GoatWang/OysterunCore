function stringifySessionName(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new Error("session_name must be a string");
  }
  return value.trim();
}

export function normalizeSessionName(value) {
  const trimmed = stringifySessionName(value);
  return trimmed || null;
}

// Pure-function name builder for agent-scoped counter.
// counterValue === 1 → just the agent id (no suffix).
// counterValue >= 2 → `${agentId}-${counterValue}`.
export function buildDefaultSessionName(agentId, counterValue) {
  const normalizedAgentId = typeof agentId === "string" && agentId.trim()
    ? agentId.trim()
    : "session";
  const n = Number(counterValue);
  if (!Number.isFinite(n) || n <= 1) {
    return normalizedAgentId;
  }
  return `${normalizedAgentId}-${n}`;
}

// Each counter value produces a different candidate. At most names.size can collide.
export function buildUniqueDefaultSessionName(agentId, names, nextCounterValue) {
  for (let attempt = 0; attempt <= names.size; attempt += 1) {
    const candidate = buildDefaultSessionName(agentId, nextCounterValue());
    if (!names.has(candidate.toLowerCase())) return candidate;
  }
  throw new Error("Session name counter did not advance");
}

export function previewUniqueDefaultSessionName(agentId, names, firstCounterValue) {
  let counter = Math.max(1, Number(firstCounterValue) || 1);
  return buildUniqueDefaultSessionName(agentId, names, () => counter++);
}

export function buildSessionNameConflictMessage(sessionName) {
  return `Session name ${sessionName} is already in use by another session`;
}
