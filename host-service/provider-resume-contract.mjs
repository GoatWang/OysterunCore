export const PROVIDER_METADATA_RESUME_IDENTITY_KIND = "provider_metadata";
export const HOST_SESSION_RESUME_IDENTITY_KIND = "host_session";

const RESUME_IDENTITY_KINDS = new Set([
  PROVIDER_METADATA_RESUME_IDENTITY_KIND,
  HOST_SESSION_RESUME_IDENTITY_KIND,
]);

export function normalizeResumeIdentity(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function getAdapterResumeIdentityKind(adapter) {
  if (typeof adapter?.getResumeIdentityKind !== "function") return null;
  const kind = normalizeResumeIdentity(adapter.getResumeIdentityKind());
  return kind && RESUME_IDENTITY_KINDS.has(kind) ? kind : null;
}

export function resolveAdapterResumeIdentityFromHistory(adapter, record) {
  if (typeof adapter?.resolveResumeIdentityFromHistory !== "function") {
    return null;
  }
  return normalizeResumeIdentity(
    adapter.resolveResumeIdentityFromHistory(record)
  );
}

export function normalizeFixtureResumeGeneration(value, defaultValue = 0) {
  if (value === undefined || value === null) return defaultValue;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(
      "fixture resume generation must be a non-negative safe integer"
    );
  }
  return value;
}

export function assertHostSessionFixtureStart({
  sessionId,
  resumeSessionId,
  fixtureResumeGeneration,
}) {
  const normalizedSessionId = normalizeResumeIdentity(sessionId);
  if (!normalizedSessionId) {
    throw new Error("host-session fixture start requires sessionId");
  }
  const normalizedResumeSessionId = normalizeResumeIdentity(resumeSessionId);
  const generation = normalizeFixtureResumeGeneration(
    fixtureResumeGeneration,
    normalizedResumeSessionId ? 1 : 0
  );
  if (
    normalizedResumeSessionId &&
    normalizedResumeSessionId !== normalizedSessionId
  ) {
    throw new Error(
      "host-session fixture resume identity must equal sessionId"
    );
  }
  if (normalizedResumeSessionId && generation < 1) {
    throw new Error(
      "resumed host-session fixture requires a positive generation"
    );
  }
  if (!normalizedResumeSessionId && generation !== 0) {
    throw new Error("fresh host-session fixture requires generation zero");
  }
  return generation;
}

export function buildFixtureProviderTurnId(
  providerId,
  fixtureResumeGeneration,
  turnSequence,
  options = {}
) {
  const normalizedProviderId = normalizeResumeIdentity(providerId);
  if (!normalizedProviderId) {
    throw new Error("fixture provider turn id requires providerId");
  }
  const generation = normalizeFixtureResumeGeneration(fixtureResumeGeneration);
  if (!Number.isSafeInteger(turnSequence) || turnSequence < 1) {
    throw new Error(
      "fixture provider turn id requires a positive turn sequence"
    );
  }
  const width = Number.isSafeInteger(options.sequencePadWidth)
    ? Math.max(0, options.sequencePadWidth)
    : 0;
  const sequence = width
    ? String(turnSequence).padStart(width, "0")
    : String(turnSequence);
  const generationSegment = generation > 0 ? `-resume-${generation}` : "";
  return `${normalizedProviderId}${generationSegment}-turn-${sequence}`;
}
