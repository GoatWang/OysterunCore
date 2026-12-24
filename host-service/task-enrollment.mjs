/**
 * Shared disposable task enrollment binding resolver (P864 #9 / P832).
 *
 * Ensures non-production disposable test Hosts preserve exact first-registration
 * metadata (`environment_lifecycle="disposable_task"`, `task_ref`, `resource_kind`,
 * and `provider_vm_id` iff `resource_kind === "provider_vm"`) across local-first
 * Setup, explicit Cloud Setup, launch/restart without ambient env vars, and
 * deferred Cloud registration / retries in server.mjs & host-account-binding.mjs.
 *
 * Ordinary user Hosts (no `OYSTERUN_TEST_ENVIRONMENT_*` env vars and no
 * persisted `disposable_task` lifecycle/enrollment) resolve to `{}` with zero
 * config or behavior changes.
 */

export const DISPOSABLE_TASK_LIFECYCLE = "disposable_task";
export const VALID_TASK_RESOURCE_KINDS = Object.freeze(new Set(["local_mac", "provider_vm"]));

export class TaskEnrollmentError extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.name = "TaskEnrollmentError";
    this.code = code;
    this.error_code = code;
    this.status = status;
  }
}

function isPlainObject(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function normalizeTrimmed(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function validateTaskEnrollmentFields({ lifecycle, taskRef, resourceKind, providerVmId, sourceLabel }) {
  if (lifecycle !== null && lifecycle !== undefined) {
    const normalizedLifecycle = normalizeTrimmed(lifecycle)?.toLowerCase() ?? null;
    if (normalizedLifecycle !== DISPOSABLE_TASK_LIFECYCLE) {
      throw new TaskEnrollmentError(
        "disposable_task_registration_binding_invalid",
        `${sourceLabel} environment_lifecycle must be "${DISPOSABLE_TASK_LIFECYCLE}".`
      );
    }
  }
  const cleanTaskRef = normalizeTrimmed(taskRef);
  const cleanResourceKind = normalizeTrimmed(resourceKind);
  const cleanProviderVmId = normalizeTrimmed(providerVmId);
  if (!cleanTaskRef || !cleanResourceKind || !VALID_TASK_RESOURCE_KINDS.has(cleanResourceKind)) {
    throw new TaskEnrollmentError(
      "disposable_task_registration_binding_invalid",
      `${sourceLabel} requires task_ref and resource_kind "local_mac" or "provider_vm".`
    );
  }
  if (cleanResourceKind === "provider_vm" && !cleanProviderVmId) {
    throw new TaskEnrollmentError(
      "disposable_task_registration_binding_invalid",
      `${sourceLabel} with resource_kind "provider_vm" requires provider_vm_id.`
    );
  }
  if (cleanResourceKind === "local_mac" && cleanProviderVmId) {
    throw new TaskEnrollmentError(
      "disposable_task_registration_binding_invalid",
      `${sourceLabel} with resource_kind "local_mac" must not include provider_vm_id.`
    );
  }
  return {
    environment_lifecycle: DISPOSABLE_TASK_LIFECYCLE,
    task_ref: cleanTaskRef,
    resource_kind: cleanResourceKind,
    provider_vm_id: cleanProviderVmId || null,
  };
}

export function normalizeTaskEnrollmentRecord(raw, { strict = false, sourceLabel = "Persisted task_enrollment" } = {}) {
  if (raw === undefined || raw === null) return null;
  if (!isPlainObject(raw)) {
    if (strict) {
      throw new TaskEnrollmentError(
        "disposable_task_registration_binding_invalid",
        `${sourceLabel} must be a JSON object.`
      );
    }
    return null;
  }
  try {
    const hasLifecycleField = Object.prototype.hasOwnProperty.call(raw, "environment_lifecycle");
    const lifecycleVal = hasLifecycleField ? raw.environment_lifecycle : DISPOSABLE_TASK_LIFECYCLE;
    if (hasLifecycleField && (typeof raw.environment_lifecycle !== "string" || !raw.environment_lifecycle.trim())) {
      throw new TaskEnrollmentError(
        "disposable_task_registration_binding_invalid",
        `${sourceLabel} environment_lifecycle must be "${DISPOSABLE_TASK_LIFECYCLE}".`
      );
    }
    if (raw.task_ref !== undefined && raw.task_ref !== null && typeof raw.task_ref !== "string") {
      throw new TaskEnrollmentError(
        "disposable_task_registration_binding_invalid",
        `${sourceLabel} task_ref must be a non-empty string.`
      );
    }
    if (raw.resource_kind !== undefined && raw.resource_kind !== null && typeof raw.resource_kind !== "string") {
      throw new TaskEnrollmentError(
        "disposable_task_registration_binding_invalid",
        `${sourceLabel} resource_kind must be "local_mac" or "provider_vm".`
      );
    }
    if (raw.provider_vm_id !== undefined && raw.provider_vm_id !== null && typeof raw.provider_vm_id !== "string") {
      throw new TaskEnrollmentError(
        "disposable_task_registration_binding_invalid",
        `${sourceLabel} provider_vm_id must be a string or null.`
      );
    }
    return validateTaskEnrollmentFields({
      lifecycle: lifecycleVal,
      taskRef: raw.task_ref,
      resourceKind: raw.resource_kind,
      providerVmId: raw.provider_vm_id,
      sourceLabel,
    });
  } catch (err) {
    if (strict) throw err;
    return null;
  }
}

export function readTaskEnrollmentFromEnv(env = process.env) {
  const rawTaskRef = env?.OYSTERUN_TEST_ENVIRONMENT_TASK_REF;
  const rawResourceKind = env?.OYSTERUN_TEST_ENVIRONMENT_RESOURCE_KIND;
  const rawProviderVmId = env?.OYSTERUN_TEST_ENVIRONMENT_PROVIDER_VM_ID;
  const taskRef = normalizeTrimmed(rawTaskRef);
  const resourceKind = normalizeTrimmed(rawResourceKind);
  const providerVmId = normalizeTrimmed(rawProviderVmId);
  if (!taskRef && !resourceKind && !providerVmId) return null;
  if (!taskRef || !resourceKind || !VALID_TASK_RESOURCE_KINDS.has(resourceKind)) {
    throw new TaskEnrollmentError(
      "disposable_task_registration_binding_invalid",
      "Task enrollment requires OYSTERUN_TEST_ENVIRONMENT_TASK_REF and resource kind local_mac or provider_vm"
    );
  }
  if (resourceKind === "provider_vm" && !providerVmId) {
    throw new TaskEnrollmentError(
      "disposable_task_registration_binding_invalid",
      "provider_vm task enrollment requires provider VM ID"
    );
  }
  if (resourceKind === "local_mac" && providerVmId) {
    throw new TaskEnrollmentError(
      "disposable_task_registration_binding_invalid",
      "local_mac task enrollment must not include provider VM ID"
    );
  }
  return {
    environment_lifecycle: DISPOSABLE_TASK_LIFECYCLE,
    task_ref: taskRef,
    resource_kind: resourceKind,
    provider_vm_id: providerVmId || null,
  };
}

export function taskEnrollmentBindingsEqual(a, b) {
  if (!a || !b) return false;
  return (
    a.environment_lifecycle === b.environment_lifecycle &&
    a.task_ref === b.task_ref &&
    a.resource_kind === b.resource_kind &&
    (a.provider_vm_id || null) === (b.provider_vm_id || null)
  );
}

export function resolveTaskEnvironmentRegistrationBinding({
  config = null,
  rawConfig = null,
  env = process.env,
  hasRegisteredIdentity = false,
  allowLegacyRegisteredWithoutBinding = false,
} = {}) {
  const envBinding = readTaskEnrollmentFromEnv(env);

  const hasRawLifecycle =
    isPlainObject(rawConfig) &&
    Object.prototype.hasOwnProperty.call(rawConfig, "environment_lifecycle") &&
    rawConfig.environment_lifecycle !== null &&
    rawConfig.environment_lifecycle !== undefined &&
    !(typeof rawConfig.environment_lifecycle === "string" && !rawConfig.environment_lifecycle.trim());
  const rawLifecycleValue = hasRawLifecycle
    ? rawConfig.environment_lifecycle
    : isPlainObject(config) && config.environment_lifecycle !== null && config.environment_lifecycle !== undefined
      ? config.environment_lifecycle
      : null;

  const hasPersistedLifecycle = rawLifecycleValue !== null && !(typeof rawLifecycleValue === "string" && !rawLifecycleValue.trim());
  const persistedLifecycle =
    typeof rawLifecycleValue === "string" ? rawLifecycleValue.trim().toLowerCase() : null;

  const hasRawEnrollment =
    isPlainObject(rawConfig) &&
    Object.prototype.hasOwnProperty.call(rawConfig, "task_enrollment") &&
    rawConfig.task_enrollment !== null &&
    rawConfig.task_enrollment !== undefined;
  const hasConfigEnrollment =
    isPlainObject(config) &&
    Object.prototype.hasOwnProperty.call(config, "task_enrollment") &&
    config.task_enrollment !== null &&
    config.task_enrollment !== undefined;
  const rawEnrollmentSource = hasRawEnrollment
    ? rawConfig.task_enrollment
    : hasConfigEnrollment
      ? config.task_enrollment
      : null;

  const persistedBinding =
    rawEnrollmentSource !== null
      ? normalizeTaskEnrollmentRecord(rawEnrollmentSource, {
          strict: true,
          sourceLabel: "Persisted config task_enrollment",
        })
      : null;

  // B1: Never reclassify an already-registered non-disposable (ordinary/null or standard) Host identity.
  if (hasRegisteredIdentity === true && persistedLifecycle !== DISPOSABLE_TASK_LIFECYCLE) {
    if (persistedBinding || envBinding) {
      throw new TaskEnrollmentError(
        "disposable_task_registration_binding_conflict",
        "Cannot apply disposable_task enrollment to an already-registered non-disposable Host identity."
      );
    }
    return {};
  }

  // Detect conflicting non-disposable lifecycle when disposable metadata or env is present.
  if (hasPersistedLifecycle && persistedLifecycle !== DISPOSABLE_TASK_LIFECYCLE) {
    if (persistedBinding || envBinding) {
      throw new TaskEnrollmentError(
        "disposable_task_registration_binding_conflict",
        "Persisted Host environment_lifecycle conflicts with disposable_task enrollment binding."
      );
    }
    return {};
  }

  // Persisted task_enrollment without environment_lifecycle="disposable_task" is an inconsistent/incomplete record.
  if (persistedBinding && persistedLifecycle !== DISPOSABLE_TASK_LIFECYCLE) {
    throw new TaskEnrollmentError(
      "disposable_task_registration_binding_conflict",
      "Persisted config task_enrollment requires environment_lifecycle=\"disposable_task\"."
    );
  }

  // Both env and persisted binding present -> must match exact 4-tuple.
  if (persistedBinding && envBinding) {
    if (!taskEnrollmentBindingsEqual(persistedBinding, envBinding)) {
      throw new TaskEnrollmentError(
        "disposable_task_registration_binding_conflict",
        "Task enrollment environment variables disagree with persisted config task_enrollment."
      );
    }
    return persistedBinding;
  }

  // B3: Already-registered legacy disposable_task Host without persisted task_enrollment.
  if (hasRegisteredIdentity === true && persistedLifecycle === DISPOSABLE_TASK_LIFECYCLE && !persistedBinding) {
    if (envBinding) {
      throw new TaskEnrollmentError(
        "disposable_task_registration_binding_conflict",
        "Cannot attach new task_enrollment to an already-registered legacy disposable_task Host identity."
      );
    }
    if (allowLegacyRegisteredWithoutBinding === true) {
      return {};
    }
  }

  // Explicit disposable_task Host missing complete persisted binding and no valid env binding -> FAIL CLOSED.
  if (persistedLifecycle === DISPOSABLE_TASK_LIFECYCLE && !persistedBinding && !envBinding) {
    throw new TaskEnrollmentError(
      "disposable_task_registration_binding_missing",
      "Host is marked environment_lifecycle=\"disposable_task\" but is missing complete task_enrollment metadata (task_ref, resource_kind, and provider_vm_id when provider_vm); refusing Cloud registration."
    );
  }

  return persistedBinding || envBinding || {};
}

export function buildTaskEnrollmentConfigUpdates(binding) {
  if (!binding || binding.environment_lifecycle !== DISPOSABLE_TASK_LIFECYCLE) {
    return {};
  }
  const normalized = normalizeTaskEnrollmentRecord(binding, {
    strict: true,
    sourceLabel: "Task enrollment binding",
  });
  return {
    environment_lifecycle: DISPOSABLE_TASK_LIFECYCLE,
    task_enrollment: normalized,
  };
}
