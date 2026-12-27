import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { requestOysterunSessionSurface } from './OysterunHostClient';
import { resolveOysterunShellNotice, showOysterunShellNotice } from './OysterunShellNotice';
import { oysterunTranslateUserError } from './oysterunUserError';
import {
  OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT,
  OYSTERUN_TRAFFIC_LIMIT_MESSAGE,
  isOysterunTrafficLimitActive,
} from './oysterunTrafficLimit';

const PROVIDER_UPDATES_PATH = '/sessions/provider-updates';
const SKILLS_STATUS_PATH = '/skills/status';
const SKILLS_REMINDER_DISMISS_PATH = '/skills/reminder/dismiss';
const SKILLS_SECTION_ID = 'host-oysterun-skills-section';

export type ProviderUpdateManual = {
  reason: string;
  prompt: string;
  instructions?: string;
};
export type ProviderUpdateRow = {
  id: string;
  name: string;
  installed?: string;
  latest?: string;
  status: string;
  reason?: string;
  manual?: ProviderUpdateManual | null;
};
export type ProviderUpdateReport = { day?: string; week?: string; batch: string; rows: ProviderUpdateRow[] };
type ProviderUpdateReply = { report: ProviderUpdateReport | null };
type SkillsStatusReply = {
  updatable?: number;
  totals?: { outdated?: number };
  job?: { state?: string } | null;
  reminder?: { visible?: boolean; version?: string };
};

export const providerPreferencesSectionId = (id: string): string =>
  `host-preferences-provider-${id}-section`;

export function isBannerPendingProviderRow(row: ProviderUpdateRow): boolean {
  return row.status === 'available' || row.status === 'busy';
}

export function isBannerPendingSkills(skills: SkillsStatusReply | null): boolean {
  if (!skills || skills.job?.state === 'running') return false;
  if (skills.reminder?.visible !== true) return false;
  const count = Number(skills.updatable ?? skills.totals?.outdated ?? 0);
  return count > 0;
}

export function formatUnifiedUpdateNoticeMessage(
  pendingProviders: Array<{ name: string; latest?: string }>,
  hasSkillsUpdate: boolean
): string {
  const parts: string[] = [];
  if (pendingProviders.length > 0) {
    const names = pendingProviders
      .map((row) => (row.latest ? `${row.name} ${row.latest}` : row.name))
      .join(', ');
    parts.push(
      `${pendingProviders.length} provider update${pendingProviders.length === 1 ? '' : 's'} (${names})`
    );
  }
  if (hasSkillsUpdate) {
    parts.push('Oysterun Skills');
  }
  return parts.length ? `Updates available: ${parts.join(' · ')}.` : '';
}

export function resolveUnifiedUpdateTargetSection(
  pendingProviders: Array<{ id: string }>,
  hasSkillsUpdate: boolean
): string {
  if (pendingProviders.length > 0) {
    return providerPreferencesSectionId(pendingProviders[0].id);
  }
  return hasSkillsUpdate ? SKILLS_SECTION_ID : 'host-preferences-account-section';
}

// P807 / P872: unified lightweight page-top P449 reminder for both Provider updates and
// Oysterun Skills updates. Clicking the action navigates to Host Preferences at the
// first section with an update; dismissing with × hides the banner (providers for this
// version, Skills for this Host version) while Host Preferences keeps its Update buttons.
export function OysterunWeeklyUpdatePrompt() {
  const navigate = useNavigate();
  const [report, setReport] = useState<ProviderUpdateReport | null>(null);
  const [skills, setSkills] = useState<SkillsStatusReply | null>(null);
  const [dismissedKey, setDismissedKey] = useState('');
  const revision = useRef(0);
  const dismissing = useRef(false);

  useEffect(() => {
    let live = true;
    const read = async () => {
      if (document.visibilityState === 'hidden') return;
      if (typeof isOysterunTrafficLimitActive === 'function' && isOysterunTrafficLimitActive()) return;
      const request = ++revision.current;
      const [providerResult, skillsResult] = await Promise.allSettled([
        requestOysterunSessionSurface<ProviderUpdateReply>(PROVIDER_UPDATES_PATH),
        requestOysterunSessionSurface<SkillsStatusReply>(SKILLS_STATUS_PATH),
      ]);
      if (!live || request !== revision.current) return;
      if (providerResult.status === 'fulfilled') {
        setReport(providerResult.value?.report ?? null);
      }
      if (skillsResult.status === 'fulfilled') {
        setSkills(skillsResult.value ?? null);
      }
    };
    void read();
    const timer = window.setInterval(read, 15000);
    document.addEventListener('visibilitychange', read);
    const clearedEvent = OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT || 'oysterun-traffic-limit-cleared';
    window.addEventListener(clearedEvent, read);
    return () => {
      live = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', read);
      window.removeEventListener(clearedEvent, read);
    };
  }, []);

  const pendingProviders = (report?.rows || []).filter(isBannerPendingProviderRow);
  const hasSkillsUpdate = isBannerPendingSkills(skills);
  const providerSignature = pendingProviders.length
    ? `${report?.batch || 'none'}:${pendingProviders.map((row) => `${row.id}@${row.latest || ''}`).join(',')}`
    : 'none';
  const skillsSignature = hasSkillsUpdate ? skills?.reminder?.version || 'skills' : 'none';
  const noticeKey =
    pendingProviders.length || hasSkillsUpdate
      ? `unified-updates:${providerSignature}:${skillsSignature}`
      : '';

  const lastDismissErrorRef = useRef('');
  const dismissAll = useCallback(
    async (
      keyToDismiss: string,
      batch: string | null,
      hadProviders: boolean,
      hadSkills: boolean
    ) => {
      if (dismissing.current) return;
      dismissing.current = true;
      setDismissedKey(keyToDismiss);
      try {
        const requests: Promise<unknown>[] = [];
        if (hadProviders && batch) {
          requests.push(
            requestOysterunSessionSurface<ProviderUpdateReply>(PROVIDER_UPDATES_PATH, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ batch, action: 'close' }),
            }).then((reply) => {
              ++revision.current;
              if (reply && 'report' in reply) setReport(reply.report);
            })
          );
        }
        if (hadSkills) {
          requests.push(
            requestOysterunSessionSurface(SKILLS_REMINDER_DISMISS_PATH, {
              method: 'POST',
              body: '{}',
            }).then(() => {
              setSkills((current) =>
                current
                  ? { ...current, reminder: { ...current.reminder, visible: false } }
                  : current
              );
            })
          );
        }
        // P825 H34: wait for both requests so partial success is preserved; keep fixed dedupeKey
        // and replace the banner via resolve + show if the failure cause changes.
        const settled = await Promise.allSettled(requests);
        const firstRejected = settled.find(
          (entry): entry is PromiseRejectedResult => entry.status === 'rejected'
        );
        if (firstRejected) {
          setDismissedKey('');
          const cause = oysterunTranslateUserError(firstRejected.reason, { isUpload: false });
          const message =
            cause === OYSTERUN_TRAFFIC_LIMIT_MESSAGE
              ? cause
              : cause === 'Something went wrong. Try again.'
              ? "Couldn't dismiss update reminder. Try again."
              : `Couldn't dismiss update reminder: ${cause}`;
          if (lastDismissErrorRef.current && lastDismissErrorRef.current !== message) {
            resolveOysterunShellNotice('unified-updates-dismiss-error');
          }
          lastDismissErrorRef.current = message;
          showOysterunShellNotice(message, {
            error: true,
            dedupeKey: 'unified-updates-dismiss-error',
          });
        } else {
          lastDismissErrorRef.current = '';
          resolveOysterunShellNotice('unified-updates-dismiss-error');
        }
      } finally {
        dismissing.current = false;
      }
    },
    []
  );

  useEffect(() => {
    if (!noticeKey || dismissedKey === noticeKey) return undefined;
    const message = formatUnifiedUpdateNoticeMessage(pendingProviders, hasSkillsUpdate);
    if (!message) return undefined;
    const targetSection = resolveUnifiedUpdateTargetSection(pendingProviders, hasSkillsUpdate);
    const batch = report?.batch || null;
    const hadProviders = pendingProviders.length > 0;
    const hadSkills = hasSkillsUpdate;

    showOysterunShellNotice(
      <span data-oysterun-unified-update-notice="true">{message}</span>,
      {
        dedupeKey: noticeKey,
        persistent: true,
        keepUntilDismissed: true,
        error: false,
        action: {
          label: 'Review in Host Preferences →',
          ariaLabel: 'Review updates in Host Preferences',
          onClick: () => {
            resolveOysterunShellNotice(noticeKey);
            navigate(`/app/settings#${targetSection}`);
          },
        },
        dismissLabel: 'Dismiss update reminder',
        onDismiss: () => {
          void dismissAll(noticeKey, batch, hadProviders, hadSkills);
        },
      }
    );
    return () => resolveOysterunShellNotice(noticeKey);
  }, [
    noticeKey,
    dismissedKey,
    report?.batch,
    hasSkillsUpdate,
    navigate,
    dismissAll,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    providerSignature,
    skillsSignature,
  ]);

  return null;
}
