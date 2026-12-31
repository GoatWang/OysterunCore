import { hostStoragePath } from "./storage-layout.mjs";
import { appendFileSync, mkdirSync } from "fs";
import { dirname } from "path";
import { readConfig, resolveCloudBackendStage } from "./config.mjs";
import { cloudNotificationSoundEnabled } from "./notification-sound.mjs";
import { createHostPushTargetManager } from "./push-targets.mjs";
import { isApnsRuntimeObservabilityEnabled } from "./apns-complete-message-dispatcher.mjs";

const APNS_RUNTIME_OBSERVABILITY_FILE = "apns-runtime-observability.jsonl";
const APNS_RUNTIME_OBSERVABILITY_MARKER = "oysterun_apns_runtime_observability_v1";

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function stripHtml(value) {
  return String(value || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function truncateNotificationBody(text) {
  const normalized = normalizeString(text).replace(/\s+/g, " ");
  if (!normalized) return "New Mail is available.";
  return normalized.length > 180 ? `${normalized.slice(0, 177).trimEnd()}...` : normalized;
}

function mailNotificationBody(mail) {
  return truncateNotificationBody(
    normalizeString(mail?.summary) ||
      stripHtml(mail?.body_html) ||
      normalizeString(mail?.body_markdown)
  );
}

function mailNotificationTitle(mail) {
  return normalizeString(mail?.title) || "Oysterun Mail";
}

function mailNotificationUrl(mailId) {
  return `/app/mail/${encodeURIComponent(mailId)}`;
}

function apnsRuntimeObservabilityPath(configDir) {
  return hostStoragePath(configDir, APNS_RUNTIME_OBSERVABILITY_FILE);
}

function buildMailApnsRuntimeRecord({
  stage,
  mailId,
  recipientUserId,
  candidateCreated,
  selectedDeviceCount,
  tokenSuffix = null,
  apnsStatusCode = null,
  apnsId = null,
  apnsReason = null,
  ok = null,
}) {
  const normalizedApnsStatusCode =
    apnsStatusCode !== null &&
    apnsStatusCode !== undefined &&
    Number.isFinite(Number(apnsStatusCode))
      ? Number(apnsStatusCode)
      : null;
  return {
    marker: APNS_RUNTIME_OBSERVABILITY_MARKER,
    notification_type: "mail_item",
    recorded_at: new Date().toISOString(),
    stage,
    mail_id: mailId || null,
    recipient_user_id: recipientUserId || null,
    on_committed_mail_item_observed: true,
    candidate_created: candidateCreated === true,
    selected_device_count: Number.isFinite(Number(selectedDeviceCount))
      ? Number(selectedDeviceCount)
      : null,
    token_suffix: tokenSuffix || null,
    apns_status_code: normalizedApnsStatusCode,
    apns_id: apnsId || null,
    apns_reason: apnsReason || null,
    ok,
  };
}

export function buildCommittedMailNotificationCandidate(mail) {
  const mailId = normalizeString(mail?.id);
  if (!mailId) return null;
  const recipientUserId = normalizeString(mail?.recipient_user_id) || "host_owner";
  const key = `mail:${mailId}`;
  return {
    type: "mail_notification",
    source: "mail_item_committed",
    key,
    dedupeKey: key,
    dedupe_key: key,
    mailId,
    mail_id: mailId,
    recipientUserId,
    recipient_user_id: recipientUserId,
    title: mailNotificationTitle(mail),
    body: mailNotificationBody(mail),
    url: mailNotificationUrl(mailId),
    createdAt: normalizeString(mail?.created_at),
    created_at: normalizeString(mail?.created_at),
    sourceType: normalizeString(mail?.source_type),
    source_type: normalizeString(mail?.source_type),
    sourceName: normalizeString(mail?.source_name),
    source_name: normalizeString(mail?.source_name),
    scheduleId: normalizeString(mail?.schedule_id),
    schedule_id: normalizeString(mail?.schedule_id),
    scheduleRunId: normalizeString(mail?.schedule_run_id),
    schedule_run_id: normalizeString(mail?.schedule_run_id),
    agentId: normalizeString(mail?.agent_id),
    agent_id: normalizeString(mail?.agent_id),
  };
}

export class ApnsMailNotificationDispatcher {
  constructor({
    configDir,
    getHostConfig = readConfig,
    pushTargetManager = null,
    logger = console,
  }) {
    this.configDir = configDir;
    this.getHostConfig = getHostConfig;
    this.pushTargetManager =
      pushTargetManager ||
      createHostPushTargetManager({
        configDir,
        getHostConfig,
        logger,
      });
    this.logger = logger;
  }

  // Cloud holds the APNs p8 and does the signing. The Host only posts a
  // notification candidate (Cloud selects tokens, signs, and sends).
  resolveCloudDelivery() {
    return this.pushTargetManager.resolveCloudDelivery();
  }

  recordApnsRuntime(record) {
    if (!isApnsRuntimeObservabilityEnabled(this.getHostConfig())) {
      return false;
    }
    try {
      const path = apnsRuntimeObservabilityPath(this.configDir);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      appendFileSync(path, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 });
    } catch (err) {
      this.logger.warn?.("[apns-runtime] mail observability write failed", {
        error: err.message || String(err),
      });
    }
    this.logger.log?.(`[apns-runtime] ${JSON.stringify(record)}`);
    return true;
  }

  async dispatchCommittedMailItem(mail) {
    const candidate = buildCommittedMailNotificationCandidate(mail);
    if (!candidate) {
      return {
        attempted: false,
        reason: "not_committed_mail_item_candidate",
      };
    }
    return this.dispatchMailNotificationCandidate(candidate);
  }

  async dispatchMailNotificationCandidate(candidate) {
    if (!candidate || candidate.source !== "mail_item_committed") {
      return {
        attempted: false,
        reason: "not_committed_mail_item_candidate",
      };
    }
    const cloud = this.resolveCloudDelivery();
    if (!cloud) {
      this.recordApnsRuntime(
        buildMailApnsRuntimeRecord({
          stage: "dispatch_skipped",
          mailId: candidate.mailId,
          recipientUserId: candidate.recipientUserId,
          candidateCreated: true,
          selectedDeviceCount: 0,
          apnsReason: "cloud_delivery_not_configured",
          ok: false,
        })
      );
      return {
        attempted: false,
        reason: "cloud_delivery_not_configured",
        candidate,
      };
    }

    const result = await this.pushTargetManager.dispatchV2Candidate({
      dedupeKey: candidate.dedupeKey,
      // Mail items have no chat session; use the mail id as the candidate's
      // session identifier (the schema only requires a non-empty string).
      sessionId: candidate.mailId,
      matrixEventId: candidate.dedupeKey,
      semanticType: "mail",
      title: candidate.title,
      body: candidate.body,
      route: candidate.url,
      soundEnabled: cloud.soundEnabled,
    });
    if (result.skipped_no_targets) {
      this.recordApnsRuntime(
        buildMailApnsRuntimeRecord({
          stage: "dispatch_skipped",
          mailId: candidate.mailId,
          recipientUserId: candidate.recipientUserId,
          candidateCreated: true,
          selectedDeviceCount: 0,
          apnsStatusCode: 200,
          apnsReason: "no_targets",
          ok: true,
        })
      );
      return {
        attempted: false,
        skipped_no_targets: true,
        delivery: "cloud",
        candidate,
        ok: true,
        status_code: 200,
        selected_token_count: 0,
        reason: "no_targets",
      };
    }
    this.recordApnsRuntime(
      buildMailApnsRuntimeRecord({
        stage: result.attempted ? "cloud_candidate_sent" : "dispatch_skipped",
        mailId: candidate.mailId,
        recipientUserId: candidate.recipientUserId,
        candidateCreated: true,
        selectedDeviceCount: result.selected_token_count ?? null,
        apnsStatusCode: result.status_code ?? null,
        apnsReason: result.ok ? null : result.reason || "cloud_post_failed",
        ok: result.ok === true,
      })
    );
    return {
      attempted: result.attempted === true,
      delivery: "cloud",
      candidate,
      ok: result.ok === true,
      status_code: result.status_code ?? null,
      selected_token_count: result.selected_token_count ?? null,
      update_required: result.update_required === true,
      rate_limited: result.rate_limited === true,
      retry_after_seconds: result.retryAfterSeconds ?? null,
      reason: result.ok ? null : result.reason || "cloud_post_failed",
    };
  }
}
