import { existsSync, readFileSync, chmodSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { writeAtomicJsonFile } from "./atomic-file.mjs";
import { buildCloudApiUrl, readConfig, resolveCloudBackendStage } from "./config.mjs";
import { cloudNotificationSoundEnabled } from "./notification-sound.mjs";
import { hostStoragePath } from "./storage-layout.mjs";

export const PUSH_TARGETS_FILE_NAME = "push-targets.json";
export const PUSH_TARGETS_SCHEMA_VERSION = 1;
export const PUSH_TARGETS_CONTRACT_VERSION = "v2";
export const MAX_TARGETS_PER_CANDIDATE = 64;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_PATCH_REQUEST_KEYS = new Set([
  "installation_id",
  "enabled",
  "expected_target_policy_version",
  "operation_id",
  "registration_epoch",
]);

export const QUALIFIED_PERSISTENT_AUTH_SOURCES = Object.freeze(
  new Set([
    "password",
    "native_hardware_key",
    "webauthn_passkey",
    "phone_approval",
    "initial_setup",
  ])
);

export function isQualifiedPersistentAuthSource(source) {
  return (
    typeof source === "string" &&
    QUALIFIED_PERSISTENT_AUTH_SOURCES.has(source.trim())
  );
}

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isValidInstallationId(value) {
  return typeof value === "string" && value.trim().length >= 1 && value.trim().length <= 64;
}

function isValidEpoch(value) {
  return typeof value === "string" && value.trim().length >= 1 && value.trim().length <= 64;
}

function isValidUuid(value) {
  return typeof value === "string" && UUID_RE.test(value.trim());
}

function parseRetryAfterSeconds(response) {
  const raw = response?.headers?.get?.("retry-after");
  if (!raw) return null;
  const parsed = Number.parseInt(String(raw).trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parseCloudErrorCode(response, data) {
  const headerCode = normalizeString(response?.headers?.get?.("x-oysterun-error-code"));
  if (headerCode) return headerCode;
  if (typeof data?.code === "string" && data.code.trim()) return data.code.trim();
  if (typeof data?.error_code === "string" && data.error_code.trim()) return data.error_code.trim();
  return null;
}

function hasTargetInState(state, installationId) {
  if (!installationId || !state?.targets) return false;
  if (Array.isArray(state.targets)) {
    return state.targets.some((t) => t && t.installation_id === installationId);
  }
  if (isPlainObject(state.targets)) {
    const entry = state.targets[installationId];
    return Boolean(entry && entry.installation_id === installationId);
  }
  return false;
}

function createEmptyState() {
  return {
    schema_version: PUSH_TARGETS_SCHEMA_VERSION,
    cloud_stage: null,
    host_id: null,
    registration_epoch: null,
    policy_revision: null,
    rollout_mode: null,
    targets: {},
    credential_installations: {},
    pending_patches: {},
    pending_revokes: {},
    last_reconciled_at: null,
  };
}

function normalizeTargetRecord(raw) {
  if (!isPlainObject(raw)) return null;
  const installation_id = normalizeString(raw.installation_id);
  if (!isValidInstallationId(installation_id)) return null;
  if (typeof raw.enabled !== "boolean") return null;
  if (
    !Number.isInteger(raw.target_policy_version) ||
    raw.target_policy_version < 1
  ) {
    return null;
  }
  const display_label =
    typeof raw.display_label === "string" ? raw.display_label.trim() : "";
  if (!display_label) return null;
  const platform = normalizeString(raw.platform).toLowerCase() || "ios";
  const short_code =
    typeof raw.short_code === "string" && raw.short_code.trim()
      ? raw.short_code.trim()
      : null;
  const registered = raw.registered === true;
  const permission_state =
    typeof raw.permission_state === "string" && raw.permission_state.trim()
      ? raw.permission_state.trim()
      : null;
  const active_grant_sources = Array.isArray(raw.active_grant_sources)
    ? raw.active_grant_sources
        .filter((item) => typeof item === "string" && item.trim())
        .map((item) => item.trim())
    : [];
  const updated_at =
    typeof raw.updated_at === "string" && raw.updated_at.trim()
      ? raw.updated_at.trim()
      : null;
  return {
    installation_id,
    platform,
    display_label,
    short_code,
    enabled: raw.enabled,
    target_policy_version: raw.target_policy_version,
    registered,
    permission_state,
    active_grant_sources,
    updated_at,
  };
}

function parseV2TargetsEnvelope(response, data) {
  if (
    response.status === 404 ||
    response.status === 405 ||
    response.status === 501
  ) {
    return {
      ok: false,
      update_required: true,
      sync_error: false,
      status_code: response.status,
      code: "update_required",
      error: "Cloud update required for per-device push targets.",
    };
  }
  if (!response.ok) {
    return {
      ok: false,
      update_required: false,
      sync_error: true,
      status_code: response.status,
      code: parseCloudErrorCode(response, data) || `http_${response.status}`,
      error:
        normalizeString(data?.detail) ||
        normalizeString(data?.error) ||
        `Cloud push targets request failed (HTTP ${response.status})`,
    };
  }
  if (
    !isPlainObject(data) ||
    data.contract_version !== PUSH_TARGETS_CONTRACT_VERSION ||
    !isValidEpoch(data.registration_epoch) ||
    !Number.isInteger(data.policy_revision) ||
    data.policy_revision < 0 ||
    !Array.isArray(data.targets)
  ) {
    return {
      ok: false,
      update_required: true,
      sync_error: false,
      status_code: response.status,
      code: "update_required",
      error: "Cloud returned an incompatible push targets contract.",
    };
  }
  const normalizedCloudStage = normalizeString(data.cloud_stage)?.toLowerCase() || "";
  const normalizedHostId = normalizeString(data.host_id);
  if (
    !normalizedHostId ||
    !(
      normalizedCloudStage === "prod" ||
      normalizedCloudStage === "beta" ||
      normalizedCloudStage === "dev"
    )
  ) {
    return {
      ok: false,
      update_required: false,
      sync_error: true,
      status_code: response.status,
      code: "cloud_scope_mismatch",
      error: "Cloud push targets response is missing required host_id or cloud_stage.",
    };
  }
  const normalizedTargets = [];
  const seen = new Set();
  for (const item of data.targets) {
    const normalized = normalizeTargetRecord(item);
    if (!normalized || seen.has(normalized.installation_id)) {
      return {
        ok: false,
        update_required: true,
        sync_error: false,
        status_code: response.status,
        code: "update_required",
        error: "Cloud returned an invalid push target entry.",
      };
    }
    seen.add(normalized.installation_id);
    normalizedTargets.push(normalized);
  }
  return {
    ok: true,
    update_required: false,
    sync_error: false,
    status_code: response.status,
    snapshot: {
      contract_version: PUSH_TARGETS_CONTRACT_VERSION,
      cloud_stage: normalizedCloudStage,
      host_id: normalizedHostId,
      registration_epoch: data.registration_epoch.trim(),
      policy_revision: data.policy_revision,
      rollout_mode: normalizeString(data.rollout_mode) || "switched_to_v2",
      targets: normalizedTargets,
    },
  };
}

function normalizePersistedState(raw) {
  if (!isPlainObject(raw)) return createEmptyState();
  const state = createEmptyState();
  state.cloud_stage = normalizeString(raw.cloud_stage) || null;
  state.host_id = normalizeString(raw.host_id) || null;
  state.registration_epoch = isValidEpoch(raw.registration_epoch)
    ? raw.registration_epoch.trim()
    : null;
  state.policy_revision =
    Number.isInteger(raw.policy_revision) && raw.policy_revision >= 0
      ? raw.policy_revision
      : null;
  state.rollout_mode = normalizeString(raw.rollout_mode) || null;
  state.last_reconciled_at = normalizeString(raw.last_reconciled_at) || null;

  if (isPlainObject(raw.targets)) {
    for (const [id, entry] of Object.entries(raw.targets)) {
      const normalized = normalizeTargetRecord(entry);
      if (normalized && normalized.installation_id === id) {
        state.targets[id] = normalized;
      }
    }
  }
  if (isPlainObject(raw.credential_installations)) {
    for (const [credId, entry] of Object.entries(raw.credential_installations)) {
      const normalizedCred = normalizeString(credId);
      const instId = normalizeString(entry?.installation_id);
      const instStage = normalizeString(entry?.cloud_stage)?.toLowerCase() || "";
      if (normalizedCred && isValidInstallationId(instId)) {
        state.credential_installations[normalizedCred] = {
          installation_id: instId,
          registration_epoch: isValidEpoch(entry?.registration_epoch)
            ? entry.registration_epoch.trim()
            : null,
          ...(instStage === "prod" || instStage === "beta" || instStage === "dev"
            ? { cloud_stage: instStage }
            : {}),
          recorded_at: normalizeString(entry?.recorded_at) || null,
        };
      }
    }
  }
  if (isPlainObject(raw.pending_patches)) {
    for (const [instId, entry] of Object.entries(raw.pending_patches)) {
      if (
        isValidInstallationId(instId) &&
        isPlainObject(entry) &&
        typeof entry.enabled === "boolean" &&
        Number.isInteger(entry.expected_target_policy_version) &&
        entry.expected_target_policy_version >= 1 &&
        isValidUuid(entry.operation_id)
      ) {
        state.pending_patches[instId] = {
          installation_id: instId,
          enabled: entry.enabled,
          expected_target_policy_version: entry.expected_target_policy_version,
          operation_id: entry.operation_id.trim(),
          registration_epoch: isValidEpoch(entry.registration_epoch)
            ? entry.registration_epoch.trim()
            : null,
          state: entry.state === "in_flight" ? "in_flight" : "uncertain",
          created_at: normalizeString(entry.created_at) || null,
        };
      }
    }
  }
  if (isPlainObject(raw.pending_revokes)) {
    for (const [instId, entry] of Object.entries(raw.pending_revokes)) {
      if (
        isValidInstallationId(instId) &&
        isPlainObject(entry) &&
        isValidUuid(entry.operation_id)
      ) {
        state.pending_revokes[instId] = {
          installation_id: instId,
          registration_epoch: isValidEpoch(entry.registration_epoch)
            ? entry.registration_epoch.trim()
            : null,
          operation_id: entry.operation_id.trim(),
          revoked_credential_id:
            normalizeString(entry.revoked_credential_id) || null,
          created_at: normalizeString(entry.created_at) || null,
        };
      }
    }
  }
  return state;
}

export class HostPushTargetManager {
  constructor({
    configDir,
    getHostConfig = readConfig,
    getCloudDeliveryConfig = null,
    fetchImpl = (...args) => globalThis.fetch(...args),
    logger = console,
    now = () => new Date(),
  }) {
    this.configDir = configDir;
    this.getHostConfig = getHostConfig;
    this.getCloudDeliveryConfig = getCloudDeliveryConfig;
    this.fetchImpl = fetchImpl;
    this.logger = logger;
    this.now = now;
    this._writeQueue = Promise.resolve();
    this._inFlightPatchIds = new Set();
    this._lastReconcileOutcome = null;
  }

  storagePath() {
    return hostStoragePath(this.configDir, PUSH_TARGETS_FILE_NAME);
  }

  readState() {
    const filePath = this.storagePath();
    if (!existsSync(filePath)) {
      return createEmptyState();
    }
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8"));
      return normalizePersistedState(parsed);
    } catch (err) {
      this.logger.warn?.("[push-targets] failed to parse push-targets.json", {
        error: err?.message || String(err),
      });
      return createEmptyState();
    }
  }

  _writeStateSync(state) {
    const filePath = this.storagePath();
    writeAtomicJsonFile(filePath, state);
    try {
      chmodSync(filePath, 0o600);
    } catch {
      // writeAtomicJsonFile already enforces fchmod 0o600 before rename.
    }
    return state;
  }

  mutateState(mutator) {
    const run = async () => {
      const current = this.readState();
      const next = await mutator(current);
      const toPersist = next || current;
      this._writeStateSync(toPersist);
      return toPersist;
    };
    const nextPromise = this._writeQueue.then(run, run);
    this._writeQueue = nextPromise.catch(() => {});
    return nextPromise;
  }

  resolveCloudDelivery() {
    if (typeof this.getCloudDeliveryConfig === "function") {
      const custom = this.getCloudDeliveryConfig();
      if (!custom) return null;
      const backendUrl = normalizeString(custom.backendUrl || custom.backend_url);
      const deviceToken = normalizeString(
        custom.deviceToken || custom.device_token
      );
      if (!backendUrl || !deviceToken) return null;
      return {
        backendUrl: backendUrl.replace(/\/+$/, ""),
        backendStage:
          normalizeString(custom.backendStage || custom.backend_stage) || "prod",
        deviceToken,
        hostId: normalizeString(custom.hostId || custom.host_id || custom.device_id) || null,
        soundEnabled:
          typeof custom.soundEnabled === "boolean"
            ? custom.soundEnabled
            : cloudNotificationSoundEnabled(this.getHostConfig()),
      };
    }

    let hostConfig;
    try {
      hostConfig = this.getHostConfig();
    } catch (err) {
      this.logger.warn?.("[push-targets] config read failed", {
        error: err?.message || String(err),
      });
      return null;
    }
    const backendUrl = normalizeString(hostConfig?.backend_url);
    const deviceToken = normalizeString(hostConfig?.device_token);
    if (!backendUrl || !deviceToken) return null;
    return {
      backendUrl: backendUrl.replace(/\/+$/, ""),
      backendStage: resolveCloudBackendStage(hostConfig),
      deviceToken,
      hostId:
        normalizeString(hostConfig?.host_id || hostConfig?.device_id) || null,
      soundEnabled: cloudNotificationSoundEnabled(hostConfig),
    };
  }

  async getLoginOptionsPushMetadata({ forceRefresh = false } = {}) {
    const cloud = this.resolveCloudDelivery();
    if (!cloud) {
      return {
        cloud_stage: null,
        registration_epoch: null,
        push_metadata_verified: false,
      };
    }
    const cloudStage = normalizeString(cloud.backendStage)?.toLowerCase() || null;
    const expectedHostId = normalizeString(cloud.hostId);
    if (forceRefresh) {
      // J01a + J01c strict fail-closed: on forceRefresh (refresh_push_metadata=1), ONLY an authoritative
      // successful Cloud GET /api/v2/notifications/targets response with matching (host_id, cloud_stage)
      // and valid non-empty registration_epoch may verify metadata.
      // NEVER fall back to stale disk or in-memory state on 503, non-200, timeout, scope mismatch, or missing field!
      const rec = await this.reconcileWithCloud({ timeoutMs: 4000 }).catch(() => ({ ok: false }));
      const recStage = normalizeString(rec?.cloud_stage)?.toLowerCase() || null;
      const recHostId = normalizeString(rec?.host_id);
      const stageConsistent = Boolean(recStage && cloudStage && recStage === cloudStage);
      const hostConsistent = Boolean(
        recHostId && (!expectedHostId || recHostId === expectedHostId)
      );
      const authoritativeEpoch =
        rec &&
        rec.ok === true &&
        stageConsistent &&
        hostConsistent &&
        isValidEpoch(rec.registration_epoch)
          ? rec.registration_epoch.trim()
          : null;
      if (!authoritativeEpoch) {
        return {
          cloud_stage: cloudStage,
          host_id: null,
          registration_epoch: null,
          push_metadata_verified: false,
        };
      }
      return {
        cloud_stage: cloudStage,
        host_id: recHostId,
        registration_epoch: authoritativeEpoch,
        push_metadata_verified: true,
      };
    }
    const existing = this.readState();
    const cachedEpoch =
      existing.registration_epoch &&
      (!existing.cloud_stage || !cloudStage || existing.cloud_stage === cloudStage) &&
      (!expectedHostId || !existing.host_id || existing.host_id === expectedHostId)
        ? existing.registration_epoch
        : null;
    if (cachedEpoch) {
      return {
        cloud_stage: cloudStage,
        host_id: existing.host_id || expectedHostId || null,
        registration_epoch: cachedEpoch,
        push_metadata_verified: true,
      };
    }
    const rec = await this.reconcileWithCloud({ timeoutMs: 4000 }).catch(() => ({ ok: false }));
    const recStage = normalizeString(rec?.cloud_stage)?.toLowerCase() || null;
    const recHostId = normalizeString(rec?.host_id);
    const stageConsistent = Boolean(recStage && cloudStage && recStage === cloudStage);
    const hostConsistent = Boolean(
      recHostId && (!expectedHostId || recHostId === expectedHostId)
    );
    const freshEpoch =
      rec &&
      rec.ok === true &&
      stageConsistent &&
      hostConsistent &&
      isValidEpoch(rec.registration_epoch)
        ? rec.registration_epoch.trim()
        : null;
    return {
      cloud_stage: cloudStage,
      host_id: freshEpoch ? recHostId : null,
      registration_epoch: freshEpoch,
      push_metadata_verified: Boolean(freshEpoch),
    };
  }

  async recordCredentialInstallationMapping({
    credentialId,
    installationId,
    registrationEpoch = null,
    cloudStage = null,
    stageVerified = false,
    isInitialEnroll = false,
  }) {
    const normalizedCred = normalizeString(credentialId);
    const normalizedInst = normalizeString(installationId);
    if (!normalizedCred || !isValidInstallationId(normalizedInst)) {
      return { recorded: false };
    }
    const normalizedStage = (() => {
      const s = normalizeString(cloudStage)?.toLowerCase() || "";
      return s === "prod" || s === "beta" || s === "dev" ? s : null;
    })();
    const cloud = this.resolveCloudDelivery();
    const preState = this.readState();
    const preExisting = preState.credential_installations[normalizedCred];
    const isChangingExisting = Boolean(
      preExisting &&
        preExisting.installation_id &&
        preExisting.installation_id !== normalizedInst
    );
    const preTargetsCount = isPlainObject(preState.targets)
      ? Object.keys(preState.targets).length
      : Array.isArray(preState.targets)
        ? preState.targets.length
        : 0;
    const preHasNew = hasTargetInState(preState, normalizedInst);
    let reconcileChecked = false;
    if (cloud && (isChangingExisting || preTargetsCount === 0 || (!isInitialEnroll && !preHasNew))) {
      const rec = await this.reconcileWithCloud({ timeoutMs: 4000 }).catch(() => ({ ok: false }));
      reconcileChecked = Boolean(rec && rec.ok);
    }

    let epoch = isValidEpoch(registrationEpoch) ? registrationEpoch.trim() : null;
    let preserved = false;
    let rejectedReason = null;
    let preservedInstallationId = null;
    await this.mutateState((state) => {
      const effectiveEpoch = epoch || state.registration_epoch || null;
      const stateStage =
        normalizeString(state.cloud_stage)?.toLowerCase() ||
        (cloud?.backendStage ? String(cloud.backendStage).toLowerCase() : null);
      const stageMatches =
        !normalizedStage || !stateStage || normalizedStage === stateStage;
      const existing = state.credential_installations[normalizedCred];
      const existingInTargets = existing?.installation_id
        ? hasTargetInState(state, existing.installation_id)
        : false;
      const newInTargets = hasTargetInState(state, normalizedInst);

      if (
        existing &&
        existing.installation_id &&
        existing.installation_id !== normalizedInst &&
        (!effectiveEpoch ||
          !existing.registration_epoch ||
          existing.registration_epoch === effectiveEpoch)
      ) {
        // J02 strict guard:
        // If existing.installation_id is STILL present in current-epoch Cloud targets (object map),
        // NEVER overwrite it unless normalizedInst is ALSO verified in current-epoch Cloud targets
        // AND matches this Host's verified cloud_stage!
        // Even for same-stage (e.g. dev) verify-key, an unregistered/foreign installation_id
        // can NEVER replace a valid registered mapping.
        const allowOverwrite = existingInTargets
          ? Boolean(newInTargets && stageMatches && stageVerified === true)
          : cloud
            ? Boolean(
                stageMatches &&
                  ((newInTargets && stageVerified === true) ||
                    (reconcileChecked && isInitialEnroll === true))
              )
            : Boolean(stageMatches && isInitialEnroll === true);
        if (!allowOverwrite) {
          preserved = true;
          rejectedReason = "existing_mapping_protected";
          preservedInstallationId = existing.installation_id;
          return state;
        }
      } else if (!existing && !isInitialEnroll) {
        // Non-initial verify-key must not create a mapping to an unregistered or cross-stage ID.
        if (!stageMatches || (cloud && !newInTargets)) {
          preserved = true;
          rejectedReason = !stageMatches
            ? "stage_mismatch"
            : "unregistered_installation_id";
          return state;
        }
      } else if (!stageMatches) {
        preserved = true;
        rejectedReason = "stage_mismatch";
        preservedInstallationId = existing?.installation_id || null;
        return state;
      }

      state.credential_installations[normalizedCred] = {
        installation_id: normalizedInst,
        registration_epoch: effectiveEpoch,
        ...(normalizedStage ? { cloud_stage: normalizedStage } : {}),
        recorded_at: this.now().toISOString(),
      };
      epoch = effectiveEpoch;
      return state;
    });
    if (preserved) {
      return {
        recorded: false,
        preserved_existing: Boolean(preservedInstallationId),
        reason: rejectedReason || "existing_mapping_protected",
        credential_id: normalizedCred,
        installation_id: preservedInstallationId,
        registration_epoch: epoch,
      };
    }
    return {
      recorded: true,
      credential_id: normalizedCred,
      installation_id: normalizedInst,
      ...(normalizedStage ? { cloud_stage: normalizedStage } : {}),
      registration_epoch: epoch,
    };
  }

  async _sendRevokeToCloud(cloud, revokeEntry) {
    const payload = {
      registration_epoch: revokeEntry.registration_epoch,
      installation_id: revokeEntry.installation_id,
      operation_id: revokeEntry.operation_id,
      ...(revokeEntry.revoked_credential_id
        ? { revoked_credential_id: revokeEntry.revoked_credential_id }
        : {}),
    };
    try {
      const response = await this.fetchImpl(
        buildCloudApiUrl(
          cloud.backendUrl,
          "/api/v2/notifications/targets/revoke-installation",
          cloud.backendStage
        ),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cloud.deviceToken}`,
          },
          body: JSON.stringify(payload),
        }
      );
      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      if (
        response.status === 404 ||
        response.status === 405 ||
        response.status === 501
      ) {
        return { ok: false, update_required: true, status_code: response.status };
      }
      if (response.ok) {
        return { ok: true, status_code: response.status, data };
      }
      return {
        ok: false,
        status_code: response.status,
        code: parseCloudErrorCode(response, data) || `http_${response.status}`,
        data,
      };
    } catch (err) {
      return {
        ok: false,
        status_code: 0,
        code: "network_error",
        error: err?.message || String(err),
      };
    }
  }

  async flushPendingRevokes(cloud = this.resolveCloudDelivery()) {
    const state = this.readState();
    const pendingEntries = Object.values(state.pending_revokes);
    if (!pendingEntries.length) {
      return { flushed: 0, remaining: 0, update_required: false };
    }
    if (!cloud) {
      return {
        flushed: 0,
        remaining: pendingEntries.length,
        update_required: false,
      };
    }
    let flushed = 0;
    let updateRequired = false;
    for (const entry of pendingEntries) {
      const effectiveEpoch = entry.registration_epoch || state.registration_epoch;
      if (!effectiveEpoch) {
        // Epoch not yet known; wait until GET /targets tells us the active epoch.
        continue;
      }
      const res = await this._sendRevokeToCloud(cloud, {
        ...entry,
        registration_epoch: effectiveEpoch,
      });
      if (res.update_required) {
        updateRequired = true;
        break;
      }
      if (res.ok) {
        flushed += 1;
        await this.mutateState((curr) => {
          delete curr.pending_revokes[entry.installation_id];
          delete curr.pending_patches[entry.installation_id];
          if (curr.targets[entry.installation_id]) {
            curr.targets[entry.installation_id].enabled = false;
          }
          return curr;
        });
      } else if (
        res.status_code === 409 &&
        res.code === "registration_epoch_mismatch"
      ) {
        // Old epoch revoke will be cleaned up when reconcile observes the new epoch.
        break;
      }
    }
    const after = this.readState();
    return {
      flushed,
      remaining: Object.keys(after.pending_revokes).length,
      update_required: updateRequired,
    };
  }

  async revokeCredentialPushTargets({ credentialId }) {
    const normalizedCred = normalizeString(credentialId);
    if (!normalizedCred) {
      return {
        mapped: false,
        synced: false,
        code: "invalid_credential_id",
      };
    }
    const current = this.readState();
    const mapping = current.credential_installations[normalizedCred];
    if (!mapping || !isValidInstallationId(mapping.installation_id)) {
      return {
        mapped: false,
        synced: false,
        code: "legacy_key_unmapped_installation",
        message:
          "Device access revoked. This older device key cannot be matched to push notifications automatically. Turn the phone off in Push Devices and select Save.",
      };
    }
    if (
      current.registration_epoch &&
      mapping.registration_epoch &&
      mapping.registration_epoch !== current.registration_epoch
    ) {
      await this.mutateState((state) => {
        delete state.credential_installations[normalizedCred];
        return state;
      });
      return {
        mapped: false,
        synced: false,
        code: "stale_epoch_mapping",
        message:
          "Device access revoked. The stored push mapping belonged to an older Host registration.",
      };
    }

    const installationId = mapping.installation_id;
    const operationId = randomUUID();
    const epoch = mapping.registration_epoch || current.registration_epoch || null;

    await this.mutateState((state) => {
      state.pending_revokes[installationId] = {
        installation_id: installationId,
        registration_epoch: epoch,
        operation_id: operationId,
        revoked_credential_id: normalizedCred,
        created_at: this.now().toISOString(),
      };
      delete state.pending_patches[installationId];
      delete state.credential_installations[normalizedCred];
      if (state.targets[installationId]) {
        state.targets[installationId].enabled = false;
      }
      return state;
    });

    const cloud = this.resolveCloudDelivery();
    if (!cloud) {
      return {
        mapped: true,
        synced: false,
        pending_sync: true,
        installation_id: installationId,
        code: "revoked_pending_cloud_sync",
      };
    }

    let effectiveEpoch = epoch;
    if (!effectiveEpoch) {
      const reconciled = await this.reconcileWithCloud({ skipRevokeFlush: true });
      if (reconciled.ok && reconciled.registration_epoch) {
        effectiveEpoch = reconciled.registration_epoch;
        await this.mutateState((state) => {
          if (state.pending_revokes[installationId]) {
            state.pending_revokes[installationId].registration_epoch = effectiveEpoch;
          }
          return state;
        });
      }
    }

    if (!effectiveEpoch) {
      return {
        mapped: true,
        synced: false,
        pending_sync: true,
        installation_id: installationId,
        code: "revoked_pending_cloud_sync",
      };
    }

    const sendRes = await this._sendRevokeToCloud(cloud, {
      installation_id: installationId,
      registration_epoch: effectiveEpoch,
      operation_id: operationId,
      revoked_credential_id: normalizedCred,
    });
    if (sendRes.ok) {
      await this.mutateState((state) => {
        delete state.pending_revokes[installationId];
        delete state.pending_patches[installationId];
        if (state.targets[installationId]) {
          state.targets[installationId].enabled = false;
        }
        return state;
      });
      await this.reconcileWithCloud({ clearUncertainAfterReconcile: false }).catch(
        () => null
      );
      return {
        mapped: true,
        synced: true,
        pending_sync: false,
        installation_id: installationId,
        code: "revoked_and_synced",
      };
    }
    return {
      mapped: true,
      synced: false,
      pending_sync: true,
      update_required: sendRes.update_required === true,
      installation_id: installationId,
      code: sendRes.update_required
        ? "update_required"
        : "revoked_pending_cloud_sync",
    };
  }

  async reconcileWithCloud({
    clearUncertainAfterReconcile = false,
    skipRevokeFlush = false,
    timeoutMs = 0,
  } = {}) {
    const cloud = this.resolveCloudDelivery();
    if (!cloud) {
      return {
        ok: false,
        cloud_configured: false,
        cloud_reachable: false,
        update_required: false,
        sync_error: false,
        reason: "cloud_delivery_not_configured",
        targets: [],
      };
    }

    if (!skipRevokeFlush) {
      const flushResult = await this.flushPendingRevokes(cloud);
      if (flushResult.update_required) {
        return {
          ok: false,
          cloud_configured: true,
          cloud_reachable: true,
          update_required: true,
          sync_error: false,
          status_code: 404,
          reason: "update_required",
          targets: [],
        };
      }
    }

    let response;
    let data = null;
    try {
      const abortSignal =
        Number.isFinite(timeoutMs) && timeoutMs > 0 && typeof AbortSignal?.timeout === "function"
          ? AbortSignal.timeout(timeoutMs)
          : undefined;
      response = await this.fetchImpl(
        buildCloudApiUrl(
          cloud.backendUrl,
          "/api/v2/notifications/targets",
          cloud.backendStage
        ),
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${cloud.deviceToken}`,
            Accept: "application/json",
          },
          ...(abortSignal ? { signal: abortSignal } : {}),
        }
      );
      try {
        data = await response.json();
      } catch {
        data = null;
      }
    } catch (err) {
      return {
        ok: false,
        cloud_configured: true,
        cloud_reachable: false,
        update_required: false,
        sync_error: true,
        status_code: 503,
        reason: "cloud_unreachable",
        error: err?.message || String(err),
        targets: [],
      };
    }

    const parsed = parseV2TargetsEnvelope(response, data);
    if (!parsed.ok) {
      return {
        ok: false,
        cloud_configured: true,
        cloud_reachable: parsed.update_required === true,
        update_required: parsed.update_required === true,
        sync_error: parsed.sync_error === true,
        status_code: parsed.status_code,
        reason: parsed.code,
        error: parsed.error,
        targets: [],
      };
    }

    const snapshot = parsed.snapshot;
    // J01c strict scope verification BEFORE any disk write or pending-revoke mutation:
    // Cloud GET /api/v2/notifications/targets MUST return non-empty host_id and cloud_stage
    // matching this Host's configured Cloud scope; otherwise fail closed without polluting push-targets.json!
    const expectedHostId = normalizeString(cloud.hostId);
    const expectedStage = normalizeString(cloud.backendStage)?.toLowerCase() || null;
    if (
      !snapshot.host_id ||
      !snapshot.cloud_stage ||
      (expectedHostId && snapshot.host_id !== expectedHostId) ||
      (expectedStage && snapshot.cloud_stage !== expectedStage)
    ) {
      this.logger.warn?.(
        "[push-targets] Cloud targets response scope mismatch; failing closed without writing state",
        {
          expected_host_id: expectedHostId || null,
          response_host_id: snapshot.host_id || null,
          expected_cloud_stage: expectedStage,
          response_cloud_stage: snapshot.cloud_stage || null,
        }
      );
      return {
        ok: false,
        cloud_configured: true,
        cloud_reachable: true,
        update_required: false,
        sync_error: true,
        status_code: 409,
        reason: "cloud_scope_mismatch",
        error: "Cloud push targets response scope does not match this Host.",
        targets: [],
      };
    }
    const effectiveHostId = snapshot.host_id;

    // Validate monotonic versions within the same (cloud_stage, host_id, registration_epoch).
    const existing = this.readState();
    const sameScopeAndEpoch =
      existing.registration_epoch !== null &&
      existing.registration_epoch === snapshot.registration_epoch &&
      (!existing.cloud_stage || existing.cloud_stage === snapshot.cloud_stage) &&
      (!existing.host_id ||
        !effectiveHostId ||
        existing.host_id === effectiveHostId);

    if (sameScopeAndEpoch) {
      if (
        Number.isInteger(existing.policy_revision) &&
        snapshot.policy_revision < existing.policy_revision
      ) {
        this.logger.warn?.(
          "[push-targets] Cloud policy_revision regressed; failing closed",
          {
            local_policy_revision: existing.policy_revision,
            cloud_policy_revision: snapshot.policy_revision,
            registration_epoch: snapshot.registration_epoch,
          }
        );
        return {
          ok: false,
          cloud_configured: true,
          cloud_reachable: true,
          update_required: false,
          sync_error: true,
          regression_detected: true,
          status_code: 409,
          reason: "policy_revision_regression",
          error: "Cloud push policy revision regressed; stopping push dispatch.",
          targets: [],
        };
      }
      for (const cloudTarget of snapshot.targets) {
        const localTarget = existing.targets[cloudTarget.installation_id];
        if (
          localTarget &&
          cloudTarget.target_policy_version < localTarget.target_policy_version
        ) {
          this.logger.warn?.(
            "[push-targets] Cloud target_policy_version regressed; failing closed",
            {
              installation_id: cloudTarget.installation_id,
              local_version: localTarget.target_policy_version,
              cloud_version: cloudTarget.target_policy_version,
            }
          );
          return {
            ok: false,
            cloud_configured: true,
            cloud_reachable: true,
            update_required: false,
            sync_error: true,
            regression_detected: true,
            status_code: 409,
            reason: "target_policy_version_regression",
            error:
              "Cloud push target version regressed; stopping push dispatch.",
            targets: [],
          };
        }
      }
    }

    // If epoch was previously unknown and there were epochless pending revokes,
    // stamp them now and flush once before committing final snapshot.
    const hadEpochlessRevokes =
      !skipRevokeFlush &&
      Object.values(existing.pending_revokes).some((r) => !r.registration_epoch);
    if (hadEpochlessRevokes) {
      await this.mutateState((state) => {
        for (const rev of Object.values(state.pending_revokes)) {
          if (!rev.registration_epoch) {
            rev.registration_epoch = snapshot.registration_epoch;
          }
        }
        return state;
      });
      await this.flushPendingRevokes(cloud);
      return this.reconcileWithCloud({
        clearUncertainAfterReconcile,
        skipRevokeFlush: true,
      });
    }

    const updatedState = await this.mutateState((state) => {
      const epochChanged =
        state.registration_epoch !== null &&
        (state.registration_epoch !== snapshot.registration_epoch ||
          (state.cloud_stage && state.cloud_stage !== snapshot.cloud_stage) ||
          (state.host_id && effectiveHostId && state.host_id !== effectiveHostId));

      state.cloud_stage = snapshot.cloud_stage;
      state.host_id = effectiveHostId;
      state.registration_epoch = snapshot.registration_epoch;
      state.policy_revision = snapshot.policy_revision;
      state.rollout_mode = snapshot.rollout_mode;
      state.last_reconciled_at = this.now().toISOString();

      if (epochChanged) {
        // Epoch rotated: reset old-epoch state; never write stale backup back.
        state.pending_patches = {};
        state.pending_revokes = {};
        state.credential_installations = {};
      } else {
        // Bind any epochless credential mappings recorded before first reconcile.
        for (const mapping of Object.values(state.credential_installations)) {
          if (!mapping.registration_epoch) {
            mapping.registration_epoch = snapshot.registration_epoch;
          }
        }
      }

      const nextTargets = {};
      for (const t of snapshot.targets) {
        const copy = { ...t };
        if (state.pending_revokes[t.installation_id]) {
          copy.enabled = false;
        }
        nextTargets[t.installation_id] = copy;
      }
      state.targets = nextTargets;

      // Reconcile pending_patches against authoritative Cloud state.
      for (const [instId, pending] of Object.entries(state.pending_patches)) {
        if (this._inFlightPatchIds.has(instId)) {
          continue;
        }
        const cloudTarget = nextTargets[instId];
        if (!cloudTarget) {
          delete state.pending_patches[instId];
          continue;
        }
        if (
          cloudTarget.target_policy_version >
          pending.expected_target_policy_version
        ) {
          // Cloud advanced past our expected version (either our patch committed or another update did).
          delete state.pending_patches[instId];
        } else if (clearUncertainAfterReconcile) {
          // Dashboard reopen/reload explicitly checked Cloud truth; clear stale uncertain lock.
          delete state.pending_patches[instId];
        }
      }

      return state;
    });

    const targetsList = snapshot.targets.map((t) => ({
      ...t,
      enabled: updatedState.pending_revokes[t.installation_id]
        ? false
        : t.enabled,
    }));

    this._lastReconcileOutcome = {
      ok: true,
      reconciled_at: updatedState.last_reconciled_at,
      registration_epoch: updatedState.registration_epoch,
      policy_revision: updatedState.policy_revision,
    };

    return {
      ok: true,
      cloud_configured: true,
      cloud_reachable: true,
      update_required: false,
      sync_error: false,
      contract_version: PUSH_TARGETS_CONTRACT_VERSION,
      cloud_stage: updatedState.cloud_stage,
      host_id: updatedState.host_id,
      registration_epoch: updatedState.registration_epoch,
      policy_revision: updatedState.policy_revision,
      rollout_mode: updatedState.rollout_mode,
      targets: targetsList,
      pending_patch_ids: Object.keys(updatedState.pending_patches),
      uncertain_ids: Object.values(updatedState.pending_patches)
        .filter((p) => p.state === "uncertain")
        .map((p) => p.installation_id),
      pending_revoke_ids: Object.keys(updatedState.pending_revokes),
    };
  }

  async getTargetsForDashboard() {
    const res = await this.reconcileWithCloud({
      clearUncertainAfterReconcile: true,
    });
    if (!res.ok) {
      return {
        contract_version: PUSH_TARGETS_CONTRACT_VERSION,
        status: res.update_required
          ? "update_required"
          : !res.cloud_configured
            ? "unconfigured"
            : "unavailable",
        cloud_configured: res.cloud_configured === true,
        cloud_reachable: res.cloud_reachable === true,
        update_required: res.update_required === true,
        sync_error: res.sync_error === true,
        reason: res.reason || "unavailable",
        error: res.error || null,
        targets: [],
      };
    }
    return {
      contract_version: PUSH_TARGETS_CONTRACT_VERSION,
      status: "ready",
      cloud_configured: true,
      cloud_reachable: true,
      update_required: false,
      sync_error: false,
      cloud_stage: res.cloud_stage,
      host_id: res.host_id,
      registration_epoch: res.registration_epoch,
      policy_revision: res.policy_revision,
      rollout_mode: res.rollout_mode,
      targets: res.targets,
      pending_patch_ids: res.pending_patch_ids,
      uncertain_ids: res.uncertain_ids,
      pending_revoke_ids: res.pending_revoke_ids,
    };
  }

  async patchTarget(rawBody) {
    if (!isPlainObject(rawBody)) {
      return {
        ok: false,
        status: 400,
        code: "invalid_payload",
        error: "Request body must be a JSON object.",
      };
    }
    for (const key of Object.keys(rawBody)) {
      if (!VALID_PATCH_REQUEST_KEYS.has(key)) {
        return {
          ok: false,
          status: 400,
          code: "unexpected_field",
          error: `Unexpected field: ${key}`,
        };
      }
    }

    const installationId = normalizeString(rawBody.installation_id);
    if (!isValidInstallationId(installationId)) {
      return {
        ok: false,
        status: 400,
        code: "invalid_installation_id",
        error: "installation_id is required.",
      };
    }
    if (typeof rawBody.enabled !== "boolean") {
      return {
        ok: false,
        status: 400,
        code: "invalid_enabled",
        error: "enabled must be a boolean.",
      };
    }
    if (
      !Number.isInteger(rawBody.expected_target_policy_version) ||
      rawBody.expected_target_policy_version < 1
    ) {
      return {
        ok: false,
        status: 400,
        code: "invalid_expected_version",
        error: "expected_target_policy_version must be a positive integer.",
      };
    }
    const operationId = normalizeString(rawBody.operation_id);
    if (!isValidUuid(operationId)) {
      return {
        ok: false,
        status: 400,
        code: "invalid_operation_id",
        error: "operation_id must be a valid UUID.",
      };
    }

    const cloud = this.resolveCloudDelivery();
    if (!cloud) {
      return {
        ok: false,
        status: 409,
        code: "cloud_delivery_not_configured",
        error: "Cloud push is not configured on this Host.",
      };
    }

    let state = this.readState();
    if (!state.registration_epoch) {
      const initReconcile = await this.reconcileWithCloud();
      if (!initReconcile.ok) {
        return {
          ok: false,
          status: initReconcile.update_required ? 426 : 503,
          code: initReconcile.reason || "cloud_unavailable",
          update_required: initReconcile.update_required === true,
          error: initReconcile.error || "Could not load push targets from Cloud.",
        };
      }
      state = this.readState();
    }

    const requestedEpoch = normalizeString(rawBody.registration_epoch);
    const registrationEpoch = requestedEpoch || state.registration_epoch;
    if (
      requestedEpoch &&
      state.registration_epoch &&
      requestedEpoch !== state.registration_epoch
    ) {
      const refreshed = await this.getTargetsForDashboard();
      return {
        ok: false,
        status: 409,
        code: "registration_epoch_mismatch",
        error: "Host registration epoch changed. Please review the latest device list.",
        refreshed,
      };
    }

    if (state.pending_revokes[installationId]) {
      return {
        ok: false,
        status: 409,
        code: "installation_revocation_pending",
        error: "Access for this phone was revoked and cannot be re-enabled from a saved draft.",
      };
    }

    // Persist pending patch BEFORE calling Cloud so dispatch suspends this installation while in flight.
    this._inFlightPatchIds.add(installationId);
    await this.mutateState((curr) => {
      curr.pending_patches[installationId] = {
        installation_id: installationId,
        enabled: rawBody.enabled,
        expected_target_policy_version: rawBody.expected_target_policy_version,
        operation_id: operationId,
        registration_epoch: registrationEpoch,
        state: "in_flight",
        created_at: this.now().toISOString(),
      };
      return curr;
    });

    const cloudPayload = {
      registration_epoch: registrationEpoch,
      installation_id: installationId,
      enabled: rawBody.enabled,
      expected_target_policy_version: rawBody.expected_target_policy_version,
      operation_id: operationId,
    };

    try {
      const response = await this.fetchImpl(
        buildCloudApiUrl(
          cloud.backendUrl,
          "/api/v2/notifications/targets",
          cloud.backendStage
        ),
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cloud.deviceToken}`,
          },
          body: JSON.stringify(cloudPayload),
        }
      );
      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }

      if (
        response.status === 404 ||
        response.status === 405 ||
        response.status === 501
      ) {
        await this.mutateState((curr) => {
          delete curr.pending_patches[installationId];
          return curr;
        });
        return {
          ok: false,
          status: 426,
          code: "update_required",
          update_required: true,
          error: "Cloud update required for per-device push targets.",
        };
      }

      if (response.status === 409) {
        await this.mutateState((curr) => {
          delete curr.pending_patches[installationId];
          return curr;
        });
        const refreshed = await this.getTargetsForDashboard();
        return {
          ok: false,
          status: 409,
          code: parseCloudErrorCode(response, data) || "target_policy_version_conflict",
          error:
            normalizeString(data?.detail) ||
            "Push target settings changed elsewhere. Review the updated status and try again.",
          conflict: data,
          refreshed,
        };
      }

      if (response.status >= 500) {
        await this.mutateState((curr) => {
          if (curr.pending_patches[installationId]) {
            curr.pending_patches[installationId].state = "uncertain";
          }
          return curr;
        });
        return {
          ok: false,
          status: 504,
          code: "sync_unavailable",
          uncertain: true,
          installation_id: installationId,
          error: "Could not confirm the change. Reopen Host Preferences to check.",
        };
      }

      if (!response.ok) {
        await this.mutateState((curr) => {
          delete curr.pending_patches[installationId];
          return curr;
        });
        return {
          ok: false,
          status: response.status,
          code: parseCloudErrorCode(response, data) || `http_${response.status}`,
          error:
            normalizeString(data?.detail) ||
            normalizeString(data?.error) ||
            `Could not update push device (HTTP ${response.status}).`,
        };
      }

      // HTTP 200: validate v2 response contract cleanly.
      const updatedTarget = normalizeTargetRecord(data?.target);
      if (
        !isPlainObject(data) ||
        data.contract_version !== PUSH_TARGETS_CONTRACT_VERSION ||
        !updatedTarget ||
        updatedTarget.installation_id !== installationId ||
        !Number.isInteger(data.policy_revision) ||
        data.policy_revision < 0
      ) {
        await this.mutateState((curr) => {
          delete curr.pending_patches[installationId];
          return curr;
        });
        return {
          ok: false,
          status: 426,
          code: "update_required",
          update_required: true,
          error: "Cloud returned an incompatible push target update response.",
        };
      }

      await this.mutateState((curr) => {
        delete curr.pending_patches[installationId];
        curr.registration_epoch =
          normalizeString(data.registration_epoch) || curr.registration_epoch;
        curr.policy_revision = Math.max(
          Number.isInteger(curr.policy_revision) ? curr.policy_revision : 0,
          data.policy_revision
        );
        curr.rollout_mode =
          normalizeString(data.rollout_mode) || curr.rollout_mode || "switched_to_v2";
        curr.targets[installationId] = updatedTarget;
        curr.last_reconciled_at = this.now().toISOString();
        return curr;
      });

      return {
        ok: true,
        status: 200,
        data: {
          contract_version: PUSH_TARGETS_CONTRACT_VERSION,
          registration_epoch:
            normalizeString(data.registration_epoch) || registrationEpoch,
          policy_revision: data.policy_revision,
          rollout_mode:
            normalizeString(data.rollout_mode) || "switched_to_v2",
          target: updatedTarget,
        },
      };
    } catch (err) {
      // Timeout or network interruption: outcome is uncertain; keep pending_patches[id]
      // marked uncertain to suspend dispatch selection until confirmed.
      await this.mutateState((curr) => {
        if (curr.pending_patches[installationId]) {
          curr.pending_patches[installationId].state = "uncertain";
        }
        return curr;
      });
      return {
        ok: false,
        status: 504,
        code: "sync_unavailable",
        uncertain: true,
        installation_id: installationId,
        error: "Could not confirm the change. Reopen Host Preferences to check.",
        detail: err?.message || String(err),
      };
    } finally {
      this._inFlightPatchIds.delete(installationId);
    }
  }

  async dispatchV2Candidate({
    dedupeKey,
    sessionId,
    semanticType,
    title,
    body,
    matrixEventId = null,
    route = null,
    focusEventId = null,
    soundEnabled = undefined,
    testSelfInstallationId = null,
  }) {
    const cloud = this.resolveCloudDelivery();
    if (!cloud) {
      return {
        attempted: false,
        delivery: "cloud",
        ok: false,
        status_code: 409,
        reason: "cloud_delivery_not_configured",
        error:
          "Cloud push is not configured (missing Host Cloud identity). Run `oysterun setup` to register this Host.",
      };
    }

    const reconciled = await this.reconcileWithCloud({
      clearUncertainAfterReconcile: false,
    });
    if (!reconciled.ok) {
      return {
        attempted: false,
        delivery: "cloud",
        ok: false,
        status_code: reconciled.update_required
          ? 426
          : reconciled.status_code || 503,
        update_required: reconciled.update_required === true,
        reason: reconciled.reason || "cloud_targets_unavailable",
        error:
          reconciled.error ||
          (reconciled.update_required
            ? "Cloud update required for per-device push notifications."
            : "Could not verify push targets with Cloud."),
      };
    }

    const state = this.readState();
    const pendingPatchSet = new Set(Object.keys(state.pending_patches));
    const pendingRevokeSet = new Set(Object.keys(state.pending_revokes));

    const selfTestId = normalizeString(testSelfInstallationId);
    let selectedTargets = [];

    if (selfTestId) {
      const target = reconciled.targets.find(
        (item) => item.installation_id === selfTestId
      );
      if (!target) {
        return {
          attempted: false,
          delivery: "cloud",
          ok: false,
          status_code: 409,
          errorCode: "test_device_not_found",
          reason: "test_device_not_found",
          error:
            "This phone is not listed in Push Devices for this Host. Sign in with a Host password or device key first.",
        };
      }
      if (pendingRevokeSet.has(selfTestId) || pendingPatchSet.has(selfTestId)) {
        return {
          attempted: false,
          delivery: "cloud",
          ok: false,
          status_code: 409,
          errorCode: "test_device_sync_pending",
          reason: "test_device_sync_pending",
          error:
            "Push setting for this phone is still syncing. Reopen Host Preferences to check.",
        };
      }
      if (target.enabled !== true) {
        return {
          attempted: false,
          delivery: "cloud",
          ok: false,
          status_code: 409,
          errorCode: "test_device_push_disabled",
          reason: "test_device_push_disabled",
          error:
            "Push notifications are turned off for this phone on this Host. Turn it on in Host Preferences -> Notification -> Push Devices and select Save.",
        };
      }
      selectedTargets = [target];
    } else {
      selectedTargets = reconciled.targets
        .filter(
          (item) =>
            item.enabled === true &&
            !pendingRevokeSet.has(item.installation_id) &&
            !pendingPatchSet.has(item.installation_id)
        )
        .sort((a, b) => a.installation_id.localeCompare(b.installation_id))
        .slice(0, MAX_TARGETS_PER_CANDIDATE);

      // All-Off local short-circuit: stop locally with ZERO Cloud POST and ZERO quota consumed.
      if (selectedTargets.length === 0) {
        return {
          attempted: false,
          skipped_no_targets: true,
          delivery: "cloud",
          ok: true,
          status_code: 200,
          disposition: "no_targets",
          selected_token_count: 0,
          submitted_provider_count: 0,
          skipped_count: 0,
          reason: "no_targets",
        };
      }
    }

    const targetInstallationIds = selectedTargets.map(
      (item) => item.installation_id
    );
    const targetVersions = {};
    for (const item of selectedTargets) {
      targetVersions[item.installation_id] = item.target_policy_version;
    }

    const requestBody = {
      dedupe_key: normalizeString(dedupeKey),
      session_id: normalizeString(sessionId),
      semantic_type: normalizeString(semanticType) || "message.assistant",
      title: normalizeString(title) || "Oysterun",
      body: normalizeString(body) || "New notification",
      registration_epoch: reconciled.registration_epoch,
      policy_revision: reconciled.policy_revision,
      target_installation_ids: targetInstallationIds,
      target_versions: targetVersions,
      sound_enabled:
        typeof soundEnabled === "boolean" ? soundEnabled : cloud.soundEnabled,
    };
    const normalizedMatrixEventId = normalizeString(matrixEventId);
    if (normalizedMatrixEventId) {
      requestBody.matrix_event_id = normalizedMatrixEventId;
    }
    const normalizedRoute = normalizeString(route);
    if (normalizedRoute) {
      requestBody.route = normalizedRoute;
    }
    const normalizedFocusEventId = normalizeString(focusEventId);
    if (normalizedFocusEventId) {
      requestBody.focus_event_id = normalizedFocusEventId;
    }
    if (selfTestId) {
      requestBody.test_self_installation_id = selfTestId;
    }

    // Single POST to v2 candidates endpoint — strictly ZERO auto-retry (P868 429 hard lock)
    // and strictly ZERO downgrade to v1 /api/notifications/candidates.
    try {
      const response = await this.fetchImpl(
        buildCloudApiUrl(
          cloud.backendUrl,
          "/api/v2/notifications/candidates",
          cloud.backendStage
        ),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cloud.deviceToken}`,
          },
          body: JSON.stringify(requestBody),
        }
      );
      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }

      if (
        response.status === 404 ||
        response.status === 405 ||
        response.status === 501
      ) {
        return {
          attempted: true,
          delivery: "cloud",
          ok: false,
          status_code: 426,
          update_required: true,
          reason: "update_required",
          error: "Cloud update required for per-device push notifications.",
        };
      }

      const retryAfterSeconds = parseRetryAfterSeconds(response);
      const errorCode = parseCloudErrorCode(response, data);

      if (response.status === 429) {
        return {
          attempted: true,
          delivery: "cloud",
          ok: false,
          status_code: 429,
          rate_limited: true,
          retryAfterSeconds,
          errorCode,
          reason:
            normalizeString(data?.detail) ||
            normalizeString(data?.reason) ||
            "rate_limited",
          error:
            normalizeString(data?.detail) ||
            normalizeString(data?.reason) ||
            "Push notification rate limit exceeded.",
          data,
        };
      }

      const ok = response.ok && data?.accepted !== false;
      const disposition =
        normalizeString(data?.disposition) || (ok ? "accepted" : null);
      return {
        attempted: true,
        delivery: "cloud",
        ok,
        status_code: response.status,
        disposition,
        skipped_no_targets: ok && disposition === "no_targets",
        selected_token_count:
          Number.isInteger(data?.selected_token_count)
            ? data.selected_token_count
            : data?.selected_token_count ?? null,
        submitted_provider_count:
          Number.isInteger(data?.submitted_provider_count)
            ? data.submitted_provider_count
            : null,
        skipped_count:
          Number.isInteger(data?.skipped_count) ? data.skipped_count : null,
        retryAfterSeconds,
        errorCode,
        reason: ok
          ? disposition === "no_targets"
            ? "no_targets"
            : null
          : normalizeString(data?.detail) ||
            normalizeString(data?.reason) ||
            `http_${response.status}`,
        error: ok
          ? null
          : normalizeString(data?.detail) ||
            normalizeString(data?.reason) ||
            `Cloud rejected the notification candidate (HTTP ${response.status})`,
        data,
      };
    } catch (err) {
      return {
        attempted: true,
        delivery: "cloud",
        ok: false,
        status_code: 503,
        reason: err?.message || "cloud_post_failed",
        error: err?.message || "cloud_post_failed",
      };
    }
  }

  async deriveRegisteredPlatformsSummary() {
    const res = await this.reconcileWithCloud({
      clearUncertainAfterReconcile: false,
    });
    if (!res.ok) {
      return {
        ios_registered: false,
        android_registered: false,
        ios_count: 0,
        android_count: 0,
        cloud_reachable: false,
        update_required: res.update_required === true,
        sync_error: res.sync_error === true,
        reason: res.reason || "unavailable",
      };
    }
    let iosCount = 0;
    let androidCount = 0;
    for (const target of res.targets) {
      if (target.registered !== true) continue;
      if (target.platform === "ios") iosCount += 1;
      else if (target.platform === "android") androidCount += 1;
    }
    return {
      ios_registered: iosCount > 0,
      android_registered: androidCount > 0,
      ios_count: iosCount,
      android_count: androidCount,
      cloud_reachable: true,
      update_required: false,
      sync_error: false,
    };
  }
}

export function createHostPushTargetManager(options) {
  return new HostPushTargetManager(options);
}
