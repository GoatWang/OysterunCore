import { createHash } from "node:crypto";

const PORTABLE_SETUP_KEYS = Object.freeze([
  "agent_folder", "cwd", "provider", "session_name", "interface_type",
  "model", "reasoning_effort", "permission_mode", "approval_policy",
  "sandbox_mode", "web_access", "notifications_enabled", "allowed_paths",
  "allow_dangerously_skip_permissions", "dangerous_mode", "search_enabled",
  "image_input_enabled",
]);

const SCHEDULER_MESSAGE_IDENTITY_FIELDS = Object.freeze([
  "nickname", "sender", "sender_name", "schedule_id", "schedule_run_id",
  "agent_id", "callback_id", "message_id", "client_message_id",
  "client_request_id", "event_id", "matrix_event_id", "txn_id",
  "transaction_id", "operation_id",
  "source_session_id", "source_session_name", "callback_mode",
]);

const SCHEDULER_INHERITANCE_TARGET_FIELDS = Object.freeze([
  "target_kind", "targetKind", "saved_session_id", "savedSessionId",
  "session_setup_record_id", "sessionSetupRecordId", "setup_snapshot",
  "session_setup_payload", "host_session_id", "hostSessionId",
  "agent_id", "agentId", "agent_folder", "agentFolder", "cwd", "provider",
  "session_name", "sessionName", "interface_type", "interfaceType", "model",
  "reasoning_effort", "reasoningEffort", "permission_mode", "permissionMode",
  "approval_policy", "approvalPolicy", "sandbox_mode", "sandboxMode",
  "web_access", "webAccess", "notifications_enabled", "notificationsEnabled",
  "allowed_paths", "allowedPaths", "allow_dangerously_skip_permissions",
  "allowDangerouslySkipPermissions", "dangerous_mode", "dangerousMode",
  "search_enabled", "searchEnabled", "image_input_enabled", "imageInputEnabled",
]);

export function isHostLocalSessionCommand(text) {
  const command = typeof text === "string" ? text.trim() : "";
  return /^\/install_oysterun_skill(?:\s|$)/i.test(command);
}

export function inspectSchedulerSessionSendInput(body = {}) {
  for (const field of SCHEDULER_MESSAGE_IDENTITY_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, field)) {
      return {
        ok: false,
        reason: "scheduler_message_identity_injection_forbidden",
        forbidden_field: field,
      };
    }
  }
  if (isHostLocalSessionCommand(body.text)) {
    return {
      ok: false,
      reason: "scheduler_local_command_forbidden",
      forbidden_field: "text",
    };
  }
  return { ok: true };
}

export function buildSchedulerSessionSendOperationIdentity({
  correlation,
  nonce,
}) {
  const scheduleId = normalizedString(correlation?.schedule_id);
  const runId = normalizedString(correlation?.schedule_run_id);
  const agentId = normalizedString(correlation?.agent_id);
  const operationNonce = normalizedString(nonce);
  if (!scheduleId || !runId || !agentId || !operationNonce) {
    throw new Error("scheduler_send_operation_identity_incomplete");
  }
  const digest = createHash("sha256")
    .update(`${scheduleId}\0${runId}\0${agentId}\0${operationNonce}`)
    .digest("hex")
    .slice(0, 32);
  return `scheduler_send_${digest}`;
}

export function findSchedulerInheritanceTargetOverride(body = {}) {
  for (const field of SCHEDULER_INHERITANCE_TARGET_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, field)) return field;
  }
  if (Object.prototype.hasOwnProperty.call(body, "target")) return "target";
  return null;
}

export function buildInheritedCurrentRunSetupPayload({ grant, run }) {
  if (grant?.grant_kind !== "scheduler_run") {
    throw new Error("inherit_current_run_setup_requires_scheduler_run");
  }
  const claimedIdentity = run?.metadata?.claimed_schedule_identity;
  if (
    !run ||
    run.id !== grant.schedule_run_id ||
    run.schedule_id !== grant.schedule_id ||
    claimedIdentity?.schedule_id !== grant.schedule_id ||
    claimedIdentity?.agent_id !== grant.agent_id
  ) {
    throw new Error("inherit_current_run_setup_binding_mismatch");
  }
  const binding = run.metadata?.claimed_target_binding;
  const source = binding?.setup_snapshot || binding?.session_setup_payload;
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    throw new Error("inherit_current_run_setup_unavailable");
  }
  const setupSnapshot = {};
  for (const key of PORTABLE_SETUP_KEYS) {
    if (source[key] !== undefined) setupSnapshot[key] = structuredClone(source[key]);
  }
  if (!setupSnapshot.agent_folder || !setupSnapshot.provider) {
    throw new Error("inherit_current_run_setup_incomplete");
  }
  return {
    target_kind: "setup_snapshot",
    agent_id: grant.agent_id,
    setup_snapshot: setupSnapshot,
    inherited_from_current_run: true,
  };
}

export function buildSchedulerMutationReceipt({ grant, scope, operation, targetIdentity, outcome }) {
  if (grant?.grant_kind !== "scheduler_run") return null;
  return Object.freeze({
    schedule_id: grant.schedule_id,
    schedule_run_id: grant.schedule_run_id,
    agent_id: grant.agent_id,
    capability_scope: scope,
    operation,
    target_identity: targetIdentity,
    operation_outcome: outcome,
  });
}

function normalizedString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function resolveSchedulerMutationReceipt({
  grant,
  scope,
  method,
  path,
  status,
  body,
  targetIdentity = null,
}) {
  if (grant?.grant_kind !== "scheduler_run") return null;
  const supplied =
    body?.scheduler_run_audit && typeof body.scheduler_run_audit === "object"
      ? body.scheduler_run_audit
      : null;
  const pathSegments = String(path || "")
    .split("?")[0]
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
  const targetFromPath = (() => {
    if (pathSegments[0] === "scheduler" && pathSegments[1] === "schedules") {
      return normalizedString(pathSegments[2]);
    }
    if (pathSegments[0] === "mail" && pathSegments[1] === "items") {
      return normalizedString(pathSegments[2]);
    }
    if (pathSegments[0] === "website") return normalizedString(pathSegments[1]);
    if (pathSegments[0] === "session") {
      if (pathSegments[2] === "telegram") {
        return normalizedString(pathSegments[1]);
      }
      return normalizedString(pathSegments[1]);
    }
    if (pathSegments[0] === "notifications") return "host-notifications";
    return null;
  })();
  return buildSchedulerMutationReceipt({
    grant,
    scope,
    operation:
      normalizedString(supplied?.operation) || `${method} ${path}`,
    targetIdentity:
      normalizedString(supplied?.target_identity) ||
      normalizedString(body?.session_id) ||
      normalizedString(body?.agent_id) ||
      normalizedString(body?.schedule_id) ||
      normalizedString(body?.mail_id) ||
      normalizedString(body?.notification_id) ||
      normalizedString(body?.message_id) ||
      normalizedString(body?.schedule?.id) ||
      normalizedString(body?.mail?.id) ||
      normalizedString(body?.result?.schedule?.id) ||
      normalizedString(body?.result?.mail?.id) ||
      normalizedString(targetIdentity) ||
      targetFromPath ||
      path,
    outcome:
      normalizedString(supplied?.operation_outcome) ||
      normalizedString(body?.status) ||
      normalizedString(body?.reason) ||
      (status >= 200 && status < 300 ? "success" : `http_${status}`),
  });
}
