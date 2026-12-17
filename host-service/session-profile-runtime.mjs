function normalizedString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function liveField(configuredField, value) {
  const supported = configuredField?.supported === true;
  return {
    supported,
    value: supported ? normalizedString(value) : null,
  };
}

export function buildLiveSessionProfilePayload(configuredProfile, session) {
  if (
    !configuredProfile ||
    typeof configuredProfile !== "object" ||
    Array.isArray(configuredProfile) ||
    !session ||
    typeof session !== "object" ||
    Array.isArray(session)
  ) {
    return null;
  }
  const configuredFields =
    configuredProfile.fields &&
    typeof configuredProfile.fields === "object" &&
    !Array.isArray(configuredProfile.fields)
      ? configuredProfile.fields
      : {};
  return {
    ...configuredProfile,
    fields: {
      model: liveField(configuredFields.model, session.model),
      reasoning_effort: liveField(
        configuredFields.reasoning_effort,
        session.reasoningEffort
      ),
      permission_mode: liveField(
        configuredFields.permission_mode,
        session.permissionMode
      ),
      approval_policy: liveField(
        configuredFields.approval_policy,
        session.approvalPolicy
      ),
      sandbox_mode: liveField(
        configuredFields.sandbox_mode,
        session.sandboxMode
      ),
    },
    configured_fields: configuredFields,
    provider_applied_config: session.providerAppliedConfig || null,
  };
}
