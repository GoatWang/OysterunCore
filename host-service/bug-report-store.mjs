import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeAtomicJsonFile, writeAtomicTextFile } from "./atomic-file.mjs";
import { hostStoragePath } from "./storage-layout.mjs";

export const BUG_REPORT_DIAGNOSTICS_SCHEMA = "oysterun.bug_diagnostics.v1";
export const MAX_BUG_REPORT_FILES = 5;
export const MAX_BUG_REPORT_FILE_BYTES = 25 * 1024 * 1024; // 25 MiB (matches DEFAULT_MAX_UPLOAD_SIZE_BYTES)
export const MAX_BUG_REPORT_TOTAL_BYTES = 50 * 1024 * 1024; // 50 MiB
export const MAX_BUG_REPORT_METADATA_BYTES = 32 * 1024; // 32 KiB
export const ORPHAN_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
const ERROR_CODE_WINDOW_MS = 15 * 60 * 1000;
const MAX_ERROR_CODE_ENTRIES = 50;

export const BUG_REPORT_AFFECTED_SURFACES = Object.freeze([
  "Chat",
  "Sidebar & Sessions",
  "Host Preferences",
  "Explorer / Preview",
  "Scheduler",
  "Mail",
  "Website",
  "Terminal",
  "iOS / Android App",
  "CLI / Skills",
  "Other",
]);

const AFFECTED_SURFACE_SET = new Set(BUG_REPORT_AFFECTED_SURFACES);
const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SAFE_UPLOAD_ID_RE = /^[a-f0-9-]{8,64}$/;
const SAFE_ERROR_CODE_RE = /^[a-z][a-z0-9_:-]{1,63}$/;
const SAFE_VIEWPORT_RE = /^\d{2,5}x\d{2,5}(?:@\d+(?:\.\d{1,2})?x)?$/;
const SAFE_SIDEBAR_STATES = new Set(["open", "closed", "drawer_open", "unknown"]);
const SAFE_CONNECTIVITY_PATHS = new Set(["managed_tunnel_direct", "relay", "local"]);

const ALLOWED_EXTENSIONS = Object.freeze({
  ".png": { mime: "image/png", kind: "image" },
  ".jpg": { mime: "image/jpeg", kind: "image" },
  ".jpeg": { mime: "image/jpeg", kind: "image" },
  ".webp": { mime: "image/webp", kind: "image" },
  ".mp4": { mime: "video/mp4", kind: "video" },
  ".mov": { mime: "video/quicktime", kind: "video" },
  ".webm": { mime: "video/webm", kind: "video" },
  ".log": { mime: "text/plain", kind: "text" },
  ".txt": { mime: "text/plain", kind: "text" },
  ".json": { mime: "application/json", kind: "text" },
  ".md": { mime: "text/markdown", kind: "text" },
});

function createValidationError(message, code = "bug_report_invalid_input", status = 400) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

export function normalizeBugReportFilename(rawName) {
  const base = path.basename(String(rawName || "attachment").trim());
  const cleaned = base.replace(/[\x00-\x1f\x7f\\/:*?"<>|]/g, "_").trim();
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return "attachment.txt";
  }
  if (cleaned.length <= 160) return cleaned;
  const ext = path.extname(cleaned);
  const stem = cleaned.slice(0, Math.max(1, 160 - ext.length));
  return `${stem}${ext}`;
}

function isPngMagic(buf) {
  return (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  );
}

function isJpegMagic(buf) {
  return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

function isWebpMagic(buf) {
  return (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  );
}

function isMp4Magic(buf) {
  return buf.length >= 12 && buf.subarray(4, 8).toString("ascii") === "ftyp";
}

function isMovMagic(buf) {
  if (buf.length < 8) return false;
  const atom = buf.subarray(4, 8).toString("ascii");
  return atom === "ftyp" || atom === "moov" || atom === "mdat" || atom === "wide" || atom === "free";
}

function isWebmMagic(buf) {
  return (
    buf.length >= 4 &&
    buf[0] === 0x1a &&
    buf[1] === 0x45 &&
    buf[2] === 0xdf &&
    buf[3] === 0xa3
  );
}

function hasKnownBinaryHeader(buf) {
  if (isPngMagic(buf) || isJpegMagic(buf) || isWebpMagic(buf) || isMp4Magic(buf) || isWebmMagic(buf)) {
    return true;
  }
  if (buf.length >= 4) {
    const head4 = buf.subarray(0, 4).toString("ascii");
    if (head4 === "%PDF" || head4 === "PK\x03\x04" || head4 === "\x7fELF" || head4 === "GIF8") {
      return true;
    }
    // Mach-O / Java class / PE
    if (
      (buf[0] === 0xcf && buf[1] === 0xfa && buf[2] === 0xed && buf[3] === 0xfe) ||
      (buf[0] === 0xca && buf[1] === 0xfe && buf[2] === 0xba && buf[3] === 0xbe) ||
      (buf[0] === 0x4d && buf[1] === 0x5a)
    ) {
      return true;
    }
  }
  return false;
}

function isValidPlainTextBuffer(buf) {
  if (hasKnownBinaryHeader(buf)) return false;
  const sampleLen = Math.min(buf.length, 64 * 1024);
  let suspiciousControls = 0;
  for (let i = 0; i < sampleLen; i += 1) {
    const b = buf[i];
    if (b === 0x00) return false;
    if (b < 0x09 || (b > 0x0d && b < 0x20 && b !== 0x1b)) {
      suspiciousControls += 1;
    }
  }
  if (sampleLen > 0 && suspiciousControls / sampleLen > 0.05) {
    return false;
  }
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    decoder.decode(buf.subarray(0, sampleLen));
  } catch {
    return false;
  }
  return true;
}

export function validateBugReportAttachmentBuffer(filename, buffer) {
  if (!Buffer.isBuffer(buffer)) {
    throw createValidationError("Attachment payload must be binary data", "bug_report_invalid_attachment", 400);
  }
  if (buffer.length === 0) {
    throw createValidationError("Attachment cannot be empty", "bug_report_empty_attachment", 400);
  }
  if (buffer.length > MAX_BUG_REPORT_FILE_BYTES) {
    throw createValidationError(
      `Attachment exceeds the ${Math.round(MAX_BUG_REPORT_FILE_BYTES / (1024 * 1024))} MiB single-file limit`,
      "bug_report_file_too_large",
      413
    );
  }
  const normalizedName = normalizeBugReportFilename(filename);
  const ext = path.extname(normalizedName).toLowerCase();
  const spec = ALLOWED_EXTENSIONS[ext];
  if (!spec) {
    throw createValidationError(
      `Unsupported file type "${ext || "(none)"}". Allowed: PNG, JPG, WebP, MP4, MOV, WebM, .log, .txt, .json, .md`,
      "bug_report_unsupported_file_type",
      400
    );
  }

  let magicOk = false;
  if (ext === ".png") magicOk = isPngMagic(buffer);
  else if (ext === ".jpg" || ext === ".jpeg") magicOk = isJpegMagic(buffer);
  else if (ext === ".webp") magicOk = isWebpMagic(buffer);
  else if (ext === ".mp4") magicOk = isMp4Magic(buffer);
  else if (ext === ".mov") magicOk = isMovMagic(buffer);
  else if (ext === ".webm") magicOk = isWebmMagic(buffer);
  else if (spec.kind === "text") magicOk = isValidPlainTextBuffer(buffer);

  if (!magicOk) {
    throw createValidationError(
      `File content does not match the declared ${ext} format`,
      "bug_report_magic_bytes_mismatch",
      400
    );
  }

  return {
    filename: normalizedName,
    mime_type: spec.mime,
    kind: spec.kind,
    size_bytes: buffer.length,
    sha256: crypto.createHash("sha256").update(buffer).digest("hex"),
  };
}

function normalizeBoundedString(value, fieldName, maxLen) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw createValidationError(`${fieldName} must be a string`, "bug_report_invalid_field", 400);
  }
  const normalized = value.replace(/\r\n/g, "\n");
  if (normalized.length > maxLen) {
    throw createValidationError(
      `${fieldName} exceeds maximum length of ${maxLen} characters`,
      "bug_report_field_too_long",
      400
    );
  }
  return normalized;
}

export function validateContactEmail(email) {
  const trimmed = String(email || "").trim();
  if (!trimmed) return "";
  if (trimmed.length > 254 || !BASIC_EMAIL_RE.test(trimmed)) {
    throw createValidationError(
      "Contact email must be a valid email address or left blank",
      "bug_report_invalid_email",
      400
    );
  }
  return trimmed;
}

export function normalizeAffectedSurface(value, fallback = "Chat") {
  if (value === undefined || value === null || value === "") return fallback;
  const trimmed = String(value).trim();
  if (!AFFECTED_SURFACE_SET.has(trimmed)) {
    throw createValidationError(
      `Invalid affected_surface "${trimmed}". Allowed: ${BUG_REPORT_AFFECTED_SURFACES.join(", ")}`,
      "bug_report_invalid_surface",
      400
    );
  }
  return trimmed;
}

export function sanitizeRouteTemplate(rawPath) {
  if (typeof rawPath !== "string" || !rawPath.trim()) return "/app";
  let pathname = rawPath.trim();
  try {
    if (/^https?:\/\//i.test(pathname)) {
      pathname = new URL(pathname).pathname;
    } else {
      pathname = pathname.split("?")[0].split("#")[0];
    }
  } catch {
    pathname = pathname.split("?")[0].split("#")[0];
  }
  if (!pathname.startsWith("/")) pathname = `/${pathname}`;
  pathname = pathname.replace(/\/+/g, "/");
  // Redact session IDs, mail IDs, scheduler IDs, or any long opaque tokens
  pathname = pathname.replace(/^(\/app\/sessions\/)([^/]+)(\/.*)?$/, "$1:id$3");
  pathname = pathname.replace(/^(\/app\/mail\/)([^/]+)(\/.*)?$/, "$1:id$3");
  pathname = pathname.replace(/^(\/app\/scheduler\/)([^/]+)(\/.*)?$/, "$1:id$3");
  pathname = pathname.replace(/^(\/sites\/)([^/]+)(\/.*)?$/, "$1:site$3");
  pathname = pathname.replace(/^(\/dev\/fs)(\/.*)?$/, "$1/:path");
  // Collapse any remaining UUID-like segments
  pathname = pathname.replace(
    /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi,
    "/:id"
  );
  // Keep strictly allowlisted safe characters
  if (!/^\/[A-Za-z0-9/_:-]{0,120}$/.test(pathname)) {
    return "/app";
  }
  return pathname;
}

export function sanitizeClientPlatform(rawPlatform) {
  const value = String(rawPlatform || "").trim();
  if (!value) return "Unknown";
  if (/capacitor.*ios/i.test(value)) return "Capacitor iOS";
  if (/capacitor.*android/i.test(value)) return "Capacitor Android";
  if (/iphone|ipad|ipod|ios/i.test(value) && /safari|webkit/i.test(value)) return "iOS Safari / WebKit";
  if (/android/i.test(value) && /chrome|chromium/i.test(value)) return "Android Chrome";
  if (/mac|darwin/i.test(value) && /safari/i.test(value) && !/chrome|chromium/i.test(value)) {
    return "macOS Safari / WebKit";
  }
  if (/firefox/i.test(value)) return "Firefox";
  if (/edg\//i.test(value)) return "Edge";
  if (/chrome|chromium/i.test(value)) return "Chrome / Chromium";
  if (/safari|webkit/i.test(value)) return "Safari / WebKit";
  return "Web Browser";
}

export function sanitizeClientDiagnosticsInput(raw = {}) {
  const input = raw && typeof raw === "object" ? raw : {};
  const surface = sanitizeRouteTemplate(input.surface);
  const rawViewport = typeof input.viewport === "string" ? input.viewport.trim() : "";
  const viewport = SAFE_VIEWPORT_RE.test(rawViewport) ? rawViewport : "unknown";
  const platform = sanitizeClientPlatform(input.platform);
  const rawSidebar = typeof input.sidebar_state === "string" ? input.sidebar_state.trim() : "unknown";
  const sidebar_state = SAFE_SIDEBAR_STATES.has(rawSidebar) ? rawSidebar : "unknown";
  return { surface, viewport, platform, sidebar_state };
}

export function buildSanitizedBugDiagnostics({
  hostVersion = "unknown",
  connectivityPath = "local",
  client = {},
  recentErrorCodes = [],
  now = new Date(),
} = {}) {
  const safeVersion =
    typeof hostVersion === "string" && /^[0-9A-Za-z._+-]{1,64}$/.test(hostVersion.trim())
      ? hostVersion.trim()
      : "unknown";
  const safeConnectivity = SAFE_CONNECTIVITY_PATHS.has(connectivityPath)
    ? connectivityPath
    : "local";
  const nodeMajor = Number.parseInt(String(process.versions.node || "0").split(".")[0], 10) || 0;
  const safeClient = sanitizeClientDiagnosticsInput(client);
  const safeErrors = [];
  if (Array.isArray(recentErrorCodes)) {
    for (const item of recentErrorCodes.slice(0, MAX_ERROR_CODE_ENTRIES)) {
      if (!item || typeof item !== "object") continue;
      const code = typeof item.code === "string" ? item.code.trim().toLowerCase() : "";
      if (!SAFE_ERROR_CODE_RE.test(code)) continue;
      const count = Number.isInteger(item.count) && item.count > 0 ? item.count : 1;
      const ts = typeof item.ts === "string" && !Number.isNaN(Date.parse(item.ts))
        ? new Date(item.ts).toISOString()
        : now.toISOString();
      safeErrors.push({ ts, code, count });
    }
  }
  return {
    schema: BUG_REPORT_DIAGNOSTICS_SCHEMA,
    collected_at: now.toISOString(),
    host: {
      version: safeVersion,
      os: os.platform(),
      arch: os.arch(),
      node_major: nodeMajor,
      connectivity_path: safeConnectivity,
    },
    client: safeClient,
    recent_error_codes: safeErrors,
    redaction_guarantees: {
      chat_messages: "excluded",
      local_paths: "excluded",
      credentials_and_tokens: "excluded",
      source_code: "excluded",
    },
  };
}

function isDraftEmpty(draft) {
  if (!draft) return true;
  const hasText = Boolean(
    String(draft.title || "").trim() ||
      String(draft.what_happened || "").trim() ||
      String(draft.steps_to_reproduce || "").trim() ||
      String(draft.expected_behavior || "").trim() ||
      String(draft.contact_email || "").trim() ||
      String(draft.environment_notes || "").trim()
  );
  const hasAttachments = Array.isArray(draft.attachments) && draft.attachments.length > 0;
  return !hasText && !hasAttachments;
}

export class BugReportStore {
  constructor({ configDir }) {
    if (!configDir) {
      throw new Error("BugReportStore requires configDir");
    }
    this.configDir = configDir;
    this.recentErrors = [];
    this._lastRevision = 0;
    this._clientSeqs = new Map();
  }

  _normalizeClientId(rawClientId) {
    if (typeof rawClientId !== "string") return null;
    const trimmed = rawClientId.trim();
    if (!trimmed || trimmed.length > 64) return null;
    return trimmed;
  }

  _normalizeClientSeq(rawClientSeq) {
    if (rawClientSeq === undefined || rawClientSeq === null || rawClientSeq === "") return null;
    const parsed = typeof rawClientSeq === "number" ? rawClientSeq : Number(rawClientSeq);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
    return parsed;
  }

  isStaleClientSeq(rawClientId, rawClientSeq) {
    const clientId = this._normalizeClientId(rawClientId);
    const clientSeq = this._normalizeClientSeq(rawClientSeq);
    if (!clientId || !clientSeq) return false;
    const last = this._clientSeqs.get(clientId) || 0;
    return clientSeq <= last;
  }

  recordClientSeq(rawClientId, rawClientSeq) {
    const clientId = this._normalizeClientId(rawClientId);
    const clientSeq = this._normalizeClientSeq(rawClientSeq);
    if (!clientId || !clientSeq) return;
    const prev = this._clientSeqs.get(clientId) || 0;
    if (clientSeq > prev) {
      this._clientSeqs.delete(clientId);
      this._clientSeqs.set(clientId, clientSeq);
      while (this._clientSeqs.size > 64) {
        const oldestKey = this._clientSeqs.keys().next().value;
        if (oldestKey === undefined) break;
        this._clientSeqs.delete(oldestKey);
      }
    }
  }

  currentRevision() {
    const raw = this._readRawDraft();
    const rawRev = Number.isSafeInteger(raw?.revision) && raw.revision > 0 ? raw.revision : 0;
    if (rawRev > this._lastRevision) {
      this._lastRevision = rawRev;
    }
    return this._lastRevision;
  }

  _nextRevision() {
    const next = this.currentRevision() + 1;
    this._lastRevision = next;
    return next;
  }

  _draftFilePath() {
    return hostStoragePath(this.configDir, "state", "bug-report", "draft.json");
  }

  _stagingMetaPath(uploadId) {
    if (!SAFE_UPLOAD_ID_RE.test(String(uploadId || ""))) {
      throw createValidationError("Invalid upload_id", "bug_report_invalid_upload_id", 400);
    }
    return hostStoragePath(this.configDir, "state", "bug-report", "staging", `${uploadId}.meta.json`);
  }

  _stagingBinPath(uploadId) {
    if (!SAFE_UPLOAD_ID_RE.test(String(uploadId || ""))) {
      throw createValidationError("Invalid upload_id", "bug_report_invalid_upload_id", 400);
    }
    return hostStoragePath(this.configDir, "state", "bug-report", "staging", `${uploadId}.bin`);
  }

  _stagingDirPath() {
    return path.dirname(this._stagingMetaPath("00000000-0000-0000-0000-000000000000"));
  }

  recordErrorCode(code, nowMs = Date.now()) {
    const normalized = String(code || "").trim().toLowerCase();
    if (!SAFE_ERROR_CODE_RE.test(normalized)) return;
    this._pruneErrorCodes(nowMs);
    const existing = this.recentErrors.find((entry) => entry.code === normalized);
    if (existing) {
      existing.count += 1;
      existing.ts = new Date(nowMs).toISOString();
      existing.tsMs = nowMs;
      return;
    }
    this.recentErrors.push({
      code: normalized,
      count: 1,
      ts: new Date(nowMs).toISOString(),
      tsMs: nowMs,
    });
    if (this.recentErrors.length > MAX_ERROR_CODE_ENTRIES) {
      this.recentErrors.shift();
    }
  }

  _pruneErrorCodes(nowMs = Date.now()) {
    const cutoff = nowMs - ERROR_CODE_WINDOW_MS;
    this.recentErrors = this.recentErrors.filter((entry) => entry.tsMs >= cutoff);
  }

  listRecentErrorCodes(nowMs = Date.now()) {
    this._pruneErrorCodes(nowMs);
    return this.recentErrors.map(({ ts, code, count }) => ({ ts, code, count }));
  }

  _readStagingMeta(uploadId) {
    const metaPath = this._stagingMetaPath(uploadId);
    const binPath = this._stagingBinPath(uploadId);
    if (!fs.existsSync(metaPath) || !fs.existsSync(binPath)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8"));
      if (!parsed || parsed.upload_id !== uploadId) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  _readRawDraft() {
    const draftPath = this._draftFilePath();
    if (!fs.existsSync(draftPath)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(draftPath, "utf8"));
      if (!parsed || typeof parsed !== "object") return null;
      return parsed;
    } catch {
      return null;
    }
  }

  _hydrateDraft(raw) {
    if (!raw) return null;
    const rawAttachments = Array.isArray(raw.attachments) ? raw.attachments : [];
    const hydratedAttachments = [];
    for (const entry of rawAttachments) {
      const uploadId = typeof entry === "string" ? entry : entry?.upload_id;
      if (!uploadId || !SAFE_UPLOAD_ID_RE.test(uploadId)) continue;
      const meta = this._readStagingMeta(uploadId);
      if (meta) hydratedAttachments.push(meta);
    }
    const rawRev = Number.isSafeInteger(raw.revision) && raw.revision > 0 ? raw.revision : 0;
    if (rawRev > this._lastRevision) {
      this._lastRevision = rawRev;
    }
    const draft = {
      title: typeof raw.title === "string" ? raw.title : "",
      affected_surface: AFFECTED_SURFACE_SET.has(raw.affected_surface) ? raw.affected_surface : "Chat",
      what_happened: typeof raw.what_happened === "string" ? raw.what_happened : "",
      steps_to_reproduce: typeof raw.steps_to_reproduce === "string" ? raw.steps_to_reproduce : "",
      expected_behavior: typeof raw.expected_behavior === "string" ? raw.expected_behavior : "",
      contact_email: typeof raw.contact_email === "string" ? raw.contact_email : "",
      environment_notes: typeof raw.environment_notes === "string" ? raw.environment_notes : "",
      include_diagnostics: raw.include_diagnostics !== false,
      attachments: hydratedAttachments,
      source: raw.source === "agent" ? "agent" : "manual",
      drafted_by_session_name:
        typeof raw.drafted_by_session_name === "string" && raw.drafted_by_session_name.trim()
          ? raw.drafted_by_session_name.trim()
          : null,
      drafted_by_session_id:
        typeof raw.drafted_by_session_id === "string" && raw.drafted_by_session_id.trim()
          ? raw.drafted_by_session_id.trim()
          : null,
      revision: rawRev || this._lastRevision,
      updated_at: typeof raw.updated_at === "string" ? raw.updated_at : new Date().toISOString(),
    };
    if (isDraftEmpty(draft)) return null;
    return draft;
  }

  getDraft() {
    const raw = this._readRawDraft();
    const hydrated = this._hydrateDraft(raw);
    if (!hydrated && raw) {
      try {
        fs.rmSync(this._draftFilePath(), { force: true });
      } catch {
        // ignore
      }
    }
    return hydrated;
  }

  pruneOrphanedUploads(nowMs = Date.now()) {
    const stagingDir = this._stagingDirPath();
    if (!fs.existsSync(stagingDir)) return 0;
    const draft = this.getDraft();
    const referenced = new Set((draft?.attachments || []).map((a) => a.upload_id));
    let removed = 0;
    for (const entry of fs.readdirSync(stagingDir)) {
      if (!entry.endsWith(".meta.json")) continue;
      const uploadId = entry.slice(0, -".meta.json".length);
      if (referenced.has(uploadId)) continue;
      const metaPath = path.join(stagingDir, entry);
      const binPath = path.join(stagingDir, `${uploadId}.bin`);
      try {
        const stat = fs.statSync(metaPath);
        if (nowMs - stat.mtimeMs >= ORPHAN_UPLOAD_TTL_MS) {
          fs.rmSync(metaPath, { force: true });
          fs.rmSync(binPath, { force: true });
          removed += 1;
        }
      } catch {
        // ignore
      }
    }
    return removed;
  }

  saveUpload({ filename, buffer, uploadedBy = "user", allowExceedExistingDraft = false }) {
    this.pruneOrphanedUploads();
    const validated = validateBugReportAttachmentBuffer(filename, buffer);
    const normalizedActor = uploadedBy === "agent" ? "agent" : "user";

    if (!allowExceedExistingDraft) {
      const existingDraft = this.getDraft();
      const existingAttachments = existingDraft?.attachments || [];
      if (existingAttachments.length >= MAX_BUG_REPORT_FILES) {
        throw createValidationError(
          `Maximum of ${MAX_BUG_REPORT_FILES} attachments per bug report`,
          "bug_report_attachment_limit_exceeded",
          400
        );
      }
      const existingTotal = existingAttachments.reduce((sum, item) => sum + (item.size_bytes || 0), 0);
      if (existingTotal + validated.size_bytes > MAX_BUG_REPORT_TOTAL_BYTES) {
        throw createValidationError(
          `Total attachments exceed the ${Math.round(MAX_BUG_REPORT_TOTAL_BYTES / (1024 * 1024))} MiB limit`,
          "bug_report_total_size_exceeded",
          413
        );
      }
    }

    const uploadId = crypto.randomUUID();
    const meta = {
      upload_id: uploadId,
      filename: validated.filename,
      mime_type: validated.mime_type,
      kind: validated.kind,
      size_bytes: validated.size_bytes,
      sha256: validated.sha256,
      uploaded_by: normalizedActor,
      created_at: new Date().toISOString(),
    };
    const binPath = this._stagingBinPath(uploadId);
    const metaPath = this._stagingMetaPath(uploadId);
    writeAtomicTextFile(binPath, buffer, undefined, { mode: 0o600 });
    writeAtomicJsonFile(metaPath, meta, { mode: 0o600 });
    return meta;
  }

  readUploadContent(uploadId) {
    const meta = this._readStagingMeta(uploadId);
    if (!meta) {
      throw createValidationError("Attachment not found", "bug_report_attachment_not_found", 404);
    }
    const binPath = this._stagingBinPath(uploadId);
    const buffer = fs.readFileSync(binPath);
    return { meta, buffer };
  }

  deleteUpload(uploadId, { clientId = null, clientSeq = null } = {}) {
    const metaPath = this._stagingMetaPath(uploadId);
    const binPath = this._stagingBinPath(uploadId);
    const existed = fs.existsSync(metaPath) || fs.existsSync(binPath);
    const existing = this.getDraft();
    fs.rmSync(metaPath, { force: true });
    fs.rmSync(binPath, { force: true });
    this.recordClientSeq(clientId, clientSeq);

    let draft = existing;
    let revision = this.currentRevision();
    const updatedFields = [];
    if (existing) {
      const nextAttachments = existing.attachments.filter((item) => item.upload_id !== uploadId);
      if (nextAttachments.length !== existing.attachments.length) {
        updatedFields.push("attachments");
        revision = this._nextRevision();
        const nextRaw = {
          ...existing,
          attachments: nextAttachments.map((item) => item.upload_id),
          revision,
          updated_at: new Date().toISOString(),
        };
        if (isDraftEmpty({ ...nextRaw, attachments: nextAttachments })) {
          fs.rmSync(this._draftFilePath(), { force: true });
          draft = null;
        } else {
          writeAtomicJsonFile(this._draftFilePath(), nextRaw, { mode: 0o600 });
          draft = this.getDraft();
        }
      }
    }
    return { deleted: existed, draft, revision, updatedFields };
  }

  updateDraft(input = {}, options = {}) {
    return this.updateDraftWithMeta(input, options).draft;
  }

  updateDraftWithMeta(
    input = {},
    { actor = "user", sessionName = null, sessionId = null, replace = false, clientId = null, clientSeq = null } = {}
  ) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw createValidationError("Draft body must be a JSON object", "bug_report_invalid_draft", 400);
    }
    const bodyBytes = Buffer.byteLength(JSON.stringify(input), "utf8");
    if (bodyBytes > MAX_BUG_REPORT_METADATA_BYTES) {
      throw createValidationError(
        "Draft metadata exceeds the 32 KiB limit",
        "bug_report_metadata_too_large",
        413
      );
    }

    if (this.isStaleClientSeq(clientId, clientSeq)) {
      return {
        draft: this.getDraft(),
        revision: this.currentRevision(),
        stale: true,
        updatedFields: [],
      };
    }

    const previousDraft = this.getDraft();
    const existing = replace ? null : previousDraft;
    const previousAttachmentIds = (existing?.attachments || []).map((a) => a.upload_id);

    const pickString = (key, maxLen) => {
      if (Object.prototype.hasOwnProperty.call(input, key) && input[key] !== undefined) {
        return normalizeBoundedString(input[key], key, maxLen);
      }
      return existing ? String(existing[key] || "") : "";
    };

    const title = pickString("title", 160);
    const what_happened = pickString("what_happened", 4000);
    const steps_to_reproduce = pickString("steps_to_reproduce", 4000);
    const expected_behavior = pickString("expected_behavior", 2000);
    const environment_notes = pickString("environment_notes", 1000);
    const contact_email = Object.prototype.hasOwnProperty.call(input, "contact_email") && input.contact_email !== undefined
      ? normalizeBoundedString(input.contact_email, "contact_email", 254).trim()
      : existing
        ? String(existing.contact_email || "")
        : "";
    if (actor === "agent" && contact_email) {
      validateContactEmail(contact_email);
    }

    const affected_surface =
      Object.prototype.hasOwnProperty.call(input, "affected_surface") && input.affected_surface !== undefined
        ? normalizeAffectedSurface(input.affected_surface, existing?.affected_surface || "Chat")
        : existing?.affected_surface || "Chat";

    let include_diagnostics = existing ? existing.include_diagnostics !== false : true;
    if (Object.prototype.hasOwnProperty.call(input, "include_diagnostics") && input.include_diagnostics !== undefined) {
      if (typeof input.include_diagnostics !== "boolean") {
        throw createValidationError("include_diagnostics must be a boolean", "bug_report_invalid_field", 400);
      }
      include_diagnostics = input.include_diagnostics;
    }

    // Attachments merge:
    // - replace=true: use supplied attachments list only
    // - actor="agent" & replace=false: preserve existing attachments and append newly supplied ones
    // - actor="user" & replace=false: use supplied attachments list if provided, else keep existing
    let nextUploadIds;
    const rawAttachments = Array.isArray(input.attachments)
      ? input.attachments.map((item) => (typeof item === "string" ? item : item?.upload_id))
      : null;

    if (replace) {
      nextUploadIds = rawAttachments ? [...new Set(rawAttachments.filter(Boolean))] : [];
    } else if (actor === "agent") {
      const merged = [...previousAttachmentIds];
      if (rawAttachments) {
        for (const id of rawAttachments) {
          if (id && !merged.includes(id)) merged.push(id);
        }
      }
      nextUploadIds = merged;
    } else if (rawAttachments !== null) {
      nextUploadIds = [...new Set(rawAttachments.filter(Boolean))];
    } else {
      nextUploadIds = [...previousAttachmentIds];
    }

    if (nextUploadIds.length > MAX_BUG_REPORT_FILES) {
      throw createValidationError(
        `Maximum of ${MAX_BUG_REPORT_FILES} attachments per bug report`,
        "bug_report_attachment_limit_exceeded",
        400
      );
    }

    const resolvedAttachments = [];
    let totalBytes = 0;
    for (const id of nextUploadIds) {
      if (!SAFE_UPLOAD_ID_RE.test(String(id || ""))) {
        throw createValidationError(`Invalid attachment upload_id "${id}"`, "bug_report_invalid_upload_id", 400);
      }
      const meta = this._readStagingMeta(id);
      if (!meta) {
        throw createValidationError(
          `Attachment "${id}" not found in Host staging storage`,
          "bug_report_attachment_not_found",
          404
        );
      }
      totalBytes += meta.size_bytes;
      resolvedAttachments.push(meta);
    }
    if (totalBytes > MAX_BUG_REPORT_TOTAL_BYTES) {
      throw createValidationError(
        `Total attachments exceed the ${Math.round(MAX_BUG_REPORT_TOTAL_BYTES / (1024 * 1024))} MiB limit`,
        "bug_report_total_size_exceeded",
        413
      );
    }

    // If replacing, delete any previously attached uploads no longer referenced
    if (replace) {
      const prevDraft = this._readRawDraft();
      const prevIds = Array.isArray(prevDraft?.attachments) ? prevDraft.attachments : [];
      const kept = new Set(nextUploadIds);
      for (const oldEntry of prevIds) {
        const oldId = typeof oldEntry === "string" ? oldEntry : oldEntry?.upload_id;
        if (oldId && !kept.has(oldId) && SAFE_UPLOAD_ID_RE.test(oldId)) {
          fs.rmSync(this._stagingMetaPath(oldId), { force: true });
          fs.rmSync(this._stagingBinPath(oldId), { force: true });
        }
      }
    }

    const source = actor === "agent" ? "agent" : existing?.source === "agent" ? "agent" : "manual";
    const nextSessionName =
      actor === "agent"
        ? (typeof sessionName === "string" && sessionName.trim() ? sessionName.trim() : existing?.drafted_by_session_name || "Agent Session")
        : existing?.drafted_by_session_name || null;
    const nextSessionId =
      actor === "agent"
        ? (typeof sessionId === "string" && sessionId.trim() ? sessionId.trim() : existing?.drafted_by_session_id || null)
        : existing?.drafted_by_session_id || null;

    const revision = this._nextRevision();
    const record = {
      title,
      affected_surface,
      what_happened,
      steps_to_reproduce,
      expected_behavior,
      contact_email,
      environment_notes,
      include_diagnostics,
      attachments: nextUploadIds,
      source,
      drafted_by_session_name: nextSessionName,
      drafted_by_session_id: nextSessionId,
      revision,
      updated_at: new Date().toISOString(),
    };

    const updatedFields = [];
    for (const key of [
      "title",
      "affected_surface",
      "what_happened",
      "steps_to_reproduce",
      "expected_behavior",
      "contact_email",
      "environment_notes",
      "include_diagnostics",
    ]) {
      const prevVal = previousDraft ? previousDraft[key] : key === "affected_surface" ? "Chat" : key === "include_diagnostics" ? true : "";
      if (prevVal !== record[key]) updatedFields.push(key);
    }
    const prevIdsAll = (previousDraft?.attachments || []).map((a) => a.upload_id);
    if (
      prevIdsAll.length !== nextUploadIds.length ||
      prevIdsAll.some((id, idx) => id !== nextUploadIds[idx])
    ) {
      updatedFields.push("attachments");
    }

    this.recordClientSeq(clientId, clientSeq);

    if (isDraftEmpty({ ...record, attachments: resolvedAttachments })) {
      fs.rmSync(this._draftFilePath(), { force: true });
      this.pruneOrphanedUploads();
      return { draft: null, revision, stale: false, updatedFields };
    }

    writeAtomicJsonFile(this._draftFilePath(), record, { mode: 0o600 });
    this.pruneOrphanedUploads();
    return { draft: this.getDraft(), revision, stale: false, updatedFields };
  }

  clearDraft({ clientId = null, clientSeq = null } = {}) {
    this.recordClientSeq(clientId, clientSeq);
    const existing = this.getDraft();
    const attachmentIds = (existing?.attachments || []).map((a) => a.upload_id);
    const revision = this._nextRevision();
    fs.rmSync(this._draftFilePath(), { force: true });
    for (const id of attachmentIds) {
      try {
        fs.rmSync(this._stagingMetaPath(id), { force: true });
        fs.rmSync(this._stagingBinPath(id), { force: true });
      } catch {
        // ignore
      }
    }
    this.pruneOrphanedUploads();
    return { cleared: Boolean(existing), removed_attachments: attachmentIds.length, revision };
  }

  validateSubmitPayload(input = {}) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw createValidationError("Submit body must be a JSON object", "bug_report_invalid_submit", 400);
    }
    const existing = this.getDraft();
    const title = normalizeBoundedString(input.title ?? existing?.title ?? "", "title", 160).trim();
    const what_happened = normalizeBoundedString(
      input.what_happened ?? existing?.what_happened ?? "",
      "what_happened",
      4000
    ).trim();
    if (!title) {
      throw createValidationError("Title is required", "bug_report_title_required", 400);
    }
    if (!what_happened) {
      throw createValidationError("What happened is required", "bug_report_what_happened_required", 400);
    }
    const steps_to_reproduce = normalizeBoundedString(
      input.steps_to_reproduce ?? existing?.steps_to_reproduce ?? "",
      "steps_to_reproduce",
      4000
    ).trim();
    const expected_behavior = normalizeBoundedString(
      input.expected_behavior ?? existing?.expected_behavior ?? "",
      "expected_behavior",
      2000
    ).trim();
    const contact_email = validateContactEmail(input.contact_email ?? existing?.contact_email ?? "");
    const environment_notes = normalizeBoundedString(
      input.environment_notes ?? existing?.environment_notes ?? "",
      "environment_notes",
      1000
    ).trim();
    const affected_surface = normalizeAffectedSurface(
      input.affected_surface ?? existing?.affected_surface ?? "Chat",
      "Chat"
    );
    const include_diagnostics =
      typeof input.include_diagnostics === "boolean"
        ? input.include_diagnostics
        : existing
          ? existing.include_diagnostics !== false
          : true;
    const source = existing?.source === "agent" || input.source === "agent" ? "agent" : "manual";

    const rawUploadIds = Array.isArray(input.attachments)
      ? input.attachments.map((item) => (typeof item === "string" ? item : item?.upload_id))
      : (existing?.attachments || []).map((item) => item.upload_id);
    const uploadIds = [...new Set(rawUploadIds.filter(Boolean))];
    if (uploadIds.length > MAX_BUG_REPORT_FILES) {
      throw createValidationError(
        `Maximum of ${MAX_BUG_REPORT_FILES} attachments per bug report`,
        "bug_report_attachment_limit_exceeded",
        400
      );
    }

    const attachments = [];
    let totalBytes = 0;
    for (const id of uploadIds) {
      const { meta, buffer } = this.readUploadContent(id);
      // Re-validate magic bytes & bounds on submit
      validateBugReportAttachmentBuffer(meta.filename, buffer);
      totalBytes += buffer.length;
      attachments.push({ meta, buffer });
    }
    if (totalBytes > MAX_BUG_REPORT_TOTAL_BYTES) {
      throw createValidationError(
        `Total attachments exceed the ${Math.round(MAX_BUG_REPORT_TOTAL_BYTES / (1024 * 1024))} MiB limit`,
        "bug_report_total_size_exceeded",
        413
      );
    }

    const metadata = {
      source,
      title,
      affected_surface,
      what_happened,
      steps_to_reproduce,
      expected_behavior,
      contact_email: contact_email || null,
      environment_notes: environment_notes || null,
      include_diagnostics,
    };
    const metaBytes = Buffer.byteLength(JSON.stringify(metadata), "utf8");
    if (metaBytes > MAX_BUG_REPORT_METADATA_BYTES) {
      throw createValidationError(
        "Bug report metadata exceeds the 32 KiB limit",
        "bug_report_metadata_too_large",
        413
      );
    }

    return { metadata, attachments, totalBytes };
  }
}

export function buildMultipartFormDataBuffer(fields = [], files = []) {
  const boundary = `----OysterunBugReport${crypto.randomBytes(12).toString("hex")}`;
  const chunks = [];
  for (const { name, value, contentType } of fields) {
    chunks.push(Buffer.from(`--${boundary}\r\n`, "utf8"));
    let header = `Content-Disposition: form-data; name="${String(name).replace(/"/g, "")}"\r\n`;
    if (contentType) {
      header += `Content-Type: ${contentType}\r\n`;
    }
    header += "\r\n";
    chunks.push(Buffer.from(header, "utf8"));
    chunks.push(Buffer.isBuffer(value) ? value : Buffer.from(String(value ?? ""), "utf8"));
    chunks.push(Buffer.from("\r\n", "utf8"));
  }
  for (const { name, filename, contentType, buffer } of files) {
    const safeName = normalizeBugReportFilename(filename).replace(/"/g, "");
    chunks.push(Buffer.from(`--${boundary}\r\n`, "utf8"));
    chunks.push(
      Buffer.from(
        `Content-Disposition: form-data; name="${String(name).replace(/"/g, "")}"; filename="${safeName}"\r\n` +
          `Content-Type: ${contentType || "application/octet-stream"}\r\n\r\n`,
        "utf8"
      )
    );
    chunks.push(buffer);
    chunks.push(Buffer.from("\r\n", "utf8"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));
  return {
    boundary,
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(chunks),
  };
}
