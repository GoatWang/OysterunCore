import React, { useState } from 'react';
import { OysterunNotice } from './OysterunNotice';
import { formatTelegramClockTime } from './surfaces/profile/originalTelegramRuntimeText.mjs';

export type OysterunTelegramListenerAlert = {
  outage_id: string;
  reason_class: string;
  retryable: boolean;
  outage_started_at: string;
  bot_id_ending?: string | null;
};

// P317: one Chat reminder per Telegram listener outage. × only hides it; the
// Host keeps retrying, and a later outage has a new identity.
const DISMISSED_STORAGE_KEY = 'oysterun.telegram_listener_reminder.dismissed.v1';
const DISMISSED_RETAINED = 50;

const readDismissed = (): string[] => {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(DISMISSED_STORAGE_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((key) => typeof key === 'string') : [];
  } catch {
    return [];
  }
};

export function formatOysterunTelegramListenerReminder(alert: OysterunTelegramListenerAlert): string {
  const since = formatTelegramClockTime(alert.outage_started_at);
  const sinceText = since ? ` since ${since}` : '';
  const prefix = 'Telegram is not receiving messages for this Session';
  const details = 'Details: Session Profile → Telegram.';
  switch (alert.reason_class) {
    case 'telegram_unreachable':
      return `${prefix}. Cannot reach Telegram${sinceText}; retrying automatically. ${details}`;
    case 'telegram_server_error':
      return `${prefix}. Telegram has returned server errors${sinceText}; retrying automatically. ${details}`;
    case 'telegram_rate_limited':
      return `${prefix}. Telegram has rate-limited this bot${sinceText}; retrying automatically. ${details}`;
    case 'bot_token_rejected':
      return `${prefix}: the Bot Token was rejected. It will not retry until you fix it in Session Profile → Telegram.`;
    case 'bot_in_use':
      return `${prefix}: this bot is already listening in another Session. ${details}`;
    case 'external_poll_conflict': {
      // P809 (Owner spec #7): strictly numeric trailing digits of bot ID (before colon), never secret.
      const rawEnding = typeof alert.bot_id_ending === 'string' ? alert.bot_id_ending.trim() : '';
      const idEnding = /^\d+$/.test(rawEnding) ? rawEnding : '';
      const base =
        "Telegram isn't receiving messages because another app or device is already using this bot. Check Session Profile → Telegram.";
      return idEnding
        ? `${base} Copy this to your agent: @.agents/skills/Oysterun/modules/oysterun-sessions/SKILL.md, Find which session is connecting to the telegram bot with id ending with ${idEnding}`
        : `${base} Copy this to your agent: @.agents/skills/Oysterun/modules/oysterun-sessions/SKILL.md, Find which session is connecting to this telegram bot`;
    }
    default:
      return "Telegram isn't receiving messages right now. Check Session Profile → Telegram.";
  }
}

export function OysterunTelegramListenerReminder({
  sessionId,
  alert,
}: {
  sessionId: string;
  alert: OysterunTelegramListenerAlert | null | undefined;
}) {
  const [dismissed, setDismissed] = useState(readDismissed);
  if (!sessionId || !alert?.outage_id) return null;
  const key = `${sessionId}:${alert.outage_id}`;
  if (dismissed.includes(key)) return null;
  return (
    <OysterunNotice
      message={formatOysterunTelegramListenerReminder(alert)}
      error
      dismissLabel="Dismiss Telegram reminder"
      data-oysterun-notice-owner="telegram-listener"
      data-oysterun-telegram-outage-id={alert.outage_id}
      onDismiss={() => {
        const next = [...dismissed.filter((entry) => entry !== key), key].slice(-DISMISSED_RETAINED);
        try {
          window.localStorage.setItem(DISMISSED_STORAGE_KEY, JSON.stringify(next));
        } catch {
          // Storage can be unavailable; the reminder still hides for this page.
        }
        setDismissed(next);
      }}
    />
  );
}
