import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeAtomicJsonFile } from "./atomic-file.mjs";

export const MAX_NOTIFICATION_HISTORY = 20;
const NOTIFICATION_HISTORY_SCHEMA = "oysterun.notification_history.v1";

function trimBounded(value, maxLength) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

function normalizeCreatedAt(value) {
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value.trim());
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return new Date().toISOString();
}

function normalizeTone(input) {
  if (input?.error === true) return "error";
  if (typeof input?.tone === "string" && input.tone.trim().toLowerCase() === "error") {
    return "error";
  }
  return "notice";
}

function sanitizeStoredItem(raw) {
  if (!raw || typeof raw !== "object") return null;
  const message = trimBounded(raw.message, 2000);
  if (!message) return null;
  const id = trimBounded(raw.id, 128) || randomUUID();
  return {
    id,
    tone: normalizeTone(raw),
    title: trimBounded(raw.title, 240),
    message,
    dedupe_key: trimBounded(raw.dedupe_key, 512),
    action_label: trimBounded(raw.action_label, 120),
    action_href: trimBounded(raw.action_href, 1024),
    created_at: normalizeCreatedAt(raw.created_at),
  };
}

function sortNewestFirst(items) {
  return [...items].sort((a, b) => {
    const diff = Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0);
    if (diff !== 0) return diff;
    return String(b.id || "").localeCompare(String(a.id || ""));
  });
}

export class NotificationHistoryStore {
  constructor({ configDir }) {
    if (!configDir || typeof configDir !== "string") {
      throw new Error("NotificationHistoryStore requires configDir");
    }
    this.storePath = join(configDir, "state", "notifications", "history.json");
  }

  list() {
    if (!existsSync(this.storePath)) return [];
    const raw = readFileSync(this.storePath, "utf8");
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.items)
      ? parsed.items
      : null;
    if (!list) {
      throw new Error(`Invalid notification history format in ${this.storePath}`);
    }
    return sortNewestFirst(list.map(sanitizeStoredItem).filter(Boolean)).slice(
      0,
      MAX_NOTIFICATION_HISTORY
    );
  }

  record(input = {}) {
    if (!input || typeof input !== "object") {
      const error = new Error("Notification payload must be an object");
      error.status = 400;
      error.code = "invalid_notification_payload";
      throw error;
    }
    const message = trimBounded(input.message, 2000);
    if (!message) {
      const error = new Error("Notification message is required");
      error.status = 400;
      error.code = "notification_message_required";
      throw error;
    }
    const existing = this.list();
    const dedupeKey = trimBounded(input.dedupe_key ?? input.dedupeKey, 512);
    const createdAt = normalizeCreatedAt(input.created_at ?? input.createdAt);
    const tone = normalizeTone(input);
    const title = trimBounded(input.title, 240);
    const actionLabel = trimBounded(input.action_label ?? input.actionLabel, 120);
    const actionHref = trimBounded(input.action_href ?? input.actionHref, 1024);

    let merged = null;
    const remaining = [];
    for (const item of existing) {
      if (dedupeKey && item.dedupe_key === dedupeKey && !merged) {
        merged = {
          ...item,
          tone,
          title,
          message,
          dedupe_key: dedupeKey,
          action_label: actionLabel,
          action_href: actionHref,
          created_at: createdAt,
        };
      } else {
        remaining.push(item);
      }
    }

    const nextItem =
      merged ||
      sanitizeStoredItem({
        id: trimBounded(input.id, 128) || randomUUID(),
        tone,
        title,
        message,
        dedupe_key: dedupeKey,
        action_label: actionLabel,
        action_href: actionHref,
        created_at: createdAt,
      });

    const nextItems = sortNewestFirst([nextItem, ...remaining]).slice(
      0,
      MAX_NOTIFICATION_HISTORY
    );
    mkdirSync(dirname(this.storePath), { recursive: true });
    writeAtomicJsonFile(this.storePath, {
      schema: NOTIFICATION_HISTORY_SCHEMA,
      limit: MAX_NOTIFICATION_HISTORY,
      items: nextItems,
    });
    return { item: nextItem, items: nextItems };
  }
}
