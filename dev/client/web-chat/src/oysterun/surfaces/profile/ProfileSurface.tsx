import { generatedSessionName } from '../../sessionIdentity';
import { unsavedChangesQuestion, useOysterunConfirmation } from '../../useOysterunConfirmation';
import { OYSTERUN_CHAT_TITLE_STYLE } from '../../OysterunPageTitle';
import { OysterunArrow, OysterunChevron, OysterunSaveButton, OysterunSwitch } from '../../OysterunControls';
import React, { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { OysterunDraftBlockerGuard } from '../../OysterunNavigationBlocker';

import {
  getOysterunHostSessionChatPath,
  getOysterunHostSessionChatPathForSession,
  getOysterunSessionDataSnapshot,
  oysterunHostPageErrorText,
  requestOysterunSessionSurface,
  subscribeOysterunSessionData,
} from '../../OysterunHostClient';
import { oysterunHostActionErrorText } from '../../oysterunUserError';
import { SessionSurfaceStatus } from '../SessionSurfaceStatus';
import { useOysterunSessionSelect } from '../../OysterunSessionSelect';
import { showOysterunShellNotice } from '../../OysterunShellNotice';

import './ProfileSurface.css';
import { SessionTagPicker } from './SessionTagPicker';
import { ProfileModelSwitchFields } from './ProfileModelSwitchFields';
import {
  formatTelegramRuntimeStatusText,
  TELEGRAM_FOLDER_OWNER_LEAD,
  TELEGRAM_FOLDER_OWNER_RULE,
} from './originalTelegramRuntimeText.mjs';
import { useOysterunSettingsResync } from '../../useOysterunSettingsResync';

type WebsiteStatus = {
  enabled?: boolean;
  access?: 'owner_only' | 'password' | 'public';
  browser_root_authorized?: boolean;
  password?: string;
  password_configured?: boolean;
  reason_message?: string;
};

type TelegramStatus = {
  enabled?: boolean;
  send_tool_messages?: boolean;
  bot_token?: string;
  bot_token_configured?: boolean;
  allowed_users?: string[];
  allowed_users_text?: string;
  allowed_users_allow_all?: boolean;
  allowed_users_configured?: boolean;
};

type TelegramStartFailure = {
  reason_class?: string;
  retryable?: boolean;
  http_status?: number | null;
  next_retry_at?: string | null;
  next_retry_number?: number | null;
};

// P495: the Runtime row shows the provider's product name, never its id (agy, xai).
const PROFILE_RUNTIME_NAMES: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  xai: 'Grok',
  agy: 'Antigravity',
};
const profileRuntimeName = (provider: string): string => PROFILE_RUNTIME_NAMES[provider] ?? provider;
// Session Setup's Claude permission labels; other providers show the value.
const PROFILE_PERMISSION_LABELS: Record<string, string> = {
  bypassPermissions: 'Approve everything',
  default: 'Ask when needed',
  plan: 'Plan only (read-only)',
  acceptEdits: 'Auto-approve file edits',
};

type TelegramRuntimeStatus = {
  status?: string;
  listening?: boolean;
  disabled?: boolean;
  disabled_reason?: string;
  owner_session_id?: string;
  start_failure?: TelegramStartFailure | null;
};

// A listener that did not start keeps the real reason; Refresh never reports success for it.
const telegramStartFailed = (runtime?: TelegramRuntimeStatus | null) =>
  Boolean(runtime && runtime.listening !== true && runtime.start_failure);

type ProfileStatus = {
  session_id: string;
  session_name?: string | null;
  alive?: boolean;
  agent_id: string;
  provider: string;
  model?: string | null;
  reasoning_effort?: string | null;
  model_switch?: { supported?: boolean } | null;
  permission_mode?: string | null;
  approval_policy?: string | null;
  sandbox_mode?: string | null;
  cwd?: string | null;
  agent_folder?: string | null;
  tags?: string[];
  website?: WebsiteStatus | null;
  telegram?: TelegramStatus | null;
  telegram_runtime?: TelegramRuntimeStatus | null;
  notification_settings?: {
    per_session_notification_enabled?: boolean;
  };
  profile_config?: ProfileConfig | null;
  workspace_policy?: { root?: string | null } | null;
};

type SkillStatus = {
  installed?: boolean;
  ownership_marker_valid?: boolean;
  can_install?: boolean;
  disabled?: boolean;
  reason?: string;
};

type ProfileConfigField = {
  supported?: boolean;
  value?: string | null;
};

type ProfileConfig = {
  fields?: {
    model?: ProfileConfigField;
    reasoningEffort?: ProfileConfigField;
    permissionMode?: ProfileConfigField;
    approvalPolicy?: ProfileConfigField;
    sandboxMode?: ProfileConfigField;
  };
};

const websiteStatusMessage = (website?: WebsiteStatus | null): string => {
  if (website?.browser_root_authorized !== true) {
    return website?.reason_message || 'Website is unavailable outside the Browser Root.';
  }
  return website.password_configured
    ? 'A Website password is configured.'
    : 'No Website password is configured.';
};

const profileStatusPath = (sessionId: string) =>
  `/session/status?${new URLSearchParams({ session_id: sessionId }).toString()}`;

type ProfileDraftSection = 'identity' | 'tags' | 'notifications' | 'website' | 'telegram';

const createSectionCounters = (): Record<ProfileDraftSection, number> => ({
  identity: 0,
  tags: 0,
  notifications: 0,
  website: 0,
  telegram: 0,
});

const normalizeWebsiteAccess = (value?: string | null): 'owner_only' | 'password' | 'public' =>
  value === 'password' || value === 'public' ? value : 'owner_only';

const parseTelegramAllowedUsers = (value: string): string[] => {
  const ordered = value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry, index, all) => entry && all.indexOf(entry) === index);
  return ordered.includes('.') ? ['.'] : ordered;
};

const normalizeProfileTags = (value: string[]): string[] => {
  const tags = value.map((tag) => tag.trim());
  if (tags.length > 10) throw new Error('A Session may contain at most 10 tags.');
  const identities = new Set<string>();
  const Segmenter = (
    Intl as typeof Intl & {
      Segmenter: new (locales?: string | string[], options?: { granularity: 'grapheme' }) => {
        segment: (input: string) => Iterable<unknown>;
      };
    }
  ).Segmenter;
  const segmenter = new Segmenter(undefined, { granularity: 'grapheme' });
  return tags.map((tag, index) => {
    if (!tag) throw new Error(`Session tag ${index + 1} must not be empty.`);
    if (tag.includes(',')) {
      throw new Error(`Session tag ${index + 1} must not contain a comma.`);
    }
    if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value[index])) {
      throw new Error(
        `Session tag ${index + 1} must not contain line breaks or control characters.`
      );
    }
    if ([...segmenter.segment(tag)].length > 128) {
      throw new Error(`Session tag ${index + 1} must be at most 128 visible Unicode characters.`);
    }
    const identity = tag.normalize('NFKC');
    if (identities.has(identity)) {
      throw new Error(`Session tag ${index + 1} duplicates an earlier tag.`);
    }
    identities.add(identity);
    return tag;
  });
};

function ProfileStreamState({ sessionId }: { sessionId: string }) {
  const [state, setState] = useState('Idle');
  useEffect(() => {
    setState('Idle');
    if (!sessionId || typeof WebSocket === 'undefined') return undefined;
    let active = true;
    let socket: WebSocket;
    let retry: number | undefined;
    let handshake: number | undefined;
    const connect = () => {
      if (!active) return;
      setState('Connecting');
      const url = new URL('/session/stream', window.location.origin);
      url.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      url.search = new URLSearchParams({ session_id: sessionId, replay: 'off' }).toString();
      const current = new WebSocket(url.toString());
      socket = current;
      handshake = window.setTimeout(() => { if (active && socket === current && current.readyState === WebSocket.CONNECTING) current.close(); }, 8000);
      current.onopen = () => { if (active && socket === current) { window.clearTimeout(handshake); setState('Live'); } };
      current.onclose = () => { if (active && socket === current) { window.clearTimeout(handshake); setState('Disconnected'); retry = window.setTimeout(connect, 1500); } };
    };
    connect();
    return () => { active = false; window.clearTimeout(retry); window.clearTimeout(handshake); socket.onopen = null; socket.onclose = null; socket.close(); };
  }, [sessionId]);
  return <span className={`oysterun-profile-stream-state ${state.toLowerCase()}`}>{state}</span>;
}

export function ProfileSurface() {
  const { ask, dialog } = useOysterunConfirmation();
  const navigate = useNavigate();
  const chatPath = getOysterunHostSessionChatPath() ?? '/app/sessions';
  const sessionId = window.location.pathname.split('/').filter(Boolean)[2] ?? '';
  const [status, setStatus] = useState<ProfileStatus>();
  const [skillStatus, setSkillStatus] = useState<SkillStatus>();
  const [skillHint, setSkillHint] = useState('Check the current provider skill folder before updating.');
  const [sessionName, setSessionName] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [tagTyped, setTagTyped] = useState('');
  const tagCommitRef = useRef<(() => string[] | null) | null>(null);
  const [tagResetKey, setTagResetKey] = useState(0);
  const [recentTags, setRecentTags] = useState<string[]>([]);
  const [recentTagsError, setRecentTagsError] = useState('');
  let tagValidationError = '';
  try { normalizeProfileTags(tags); }
  catch (failure) { tagValidationError = failure instanceof Error ? failure.message : String(failure); }
  const [notificationsEnabled, setNotificationsEnabled] = useState(true);
  const [persistNotifications, setPersistNotifications] = useState(false);
  const [websiteEnabled, setWebsiteEnabled] = useState(false);
  const [websiteAccess, setWebsiteAccess] = useState<'owner_only' | 'password' | 'public'>(
    'owner_only'
  );
  const [websitePassword, setWebsitePassword] = useState('');
  const [hostAccountBound, setHostAccountBound] = useState<boolean | null>(null);
  const [telegramEnabled, setTelegramEnabled] = useState(false);
  const [telegramSendTools, setTelegramSendTools] = useState(false);
  const [telegramBotToken, setTelegramBotToken] = useState('');
  const [telegramAllowedUsers, setTelegramAllowedUsers] = useState('');
  // P534 (Owner D4 A): unticked by default, like every other folder tick.
  const [telegramPersist, setTelegramPersist] = useState(false);
  const [telegramTestTarget, setTelegramTestTarget] = useState('');
  const [modelSwitchDirty, setModelSwitchDirty] = useState(false);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [, setInFlightRevision] = useState(0);
  useEffect(() => {
    if (recentTagsError) showOysterunShellNotice(recentTagsError, { error: true });
  }, [recentTagsError]);
  useEffect(() => {
    if (message) {
      showOysterunShellNotice(message, {
        error: message === 'Check the current provider skill folder before updating.',
      });
    }
  }, [message]);
  useEffect(() => {
    if (error) showOysterunShellNotice(error, { error: true });
  }, [error]);
  const mountedRef = useRef(true);
  const activeSessionIdRef = useRef(sessionId);
  activeSessionIdRef.current = sessionId;
  const refreshRevisionRef = useRef(0);
  const sectionSaveSeqRef = useRef(createSectionCounters());
  const inFlightSectionsRef = useRef(createSectionCounters());
  const statusRef = useRef<ProfileStatus | undefined>(undefined);
  statusRef.current = status;
  const sessionNameRef = useRef(sessionName);
  sessionNameRef.current = sessionName;
  const tagsRef = useRef(tags);
  tagsRef.current = tags;
  const tagTypedRef = useRef(tagTyped);
  tagTypedRef.current = tagTyped;
  const notificationsEnabledRef = useRef(notificationsEnabled);
  notificationsEnabledRef.current = notificationsEnabled;
  const persistNotificationsRef = useRef(persistNotifications);
  persistNotificationsRef.current = persistNotifications;
  const websiteEnabledRef = useRef(websiteEnabled);
  websiteEnabledRef.current = websiteEnabled;
  const websiteAccessRef = useRef(websiteAccess);
  websiteAccessRef.current = websiteAccess;
  const websitePasswordRef = useRef(websitePassword);
  websitePasswordRef.current = websitePassword;
  const telegramEnabledRef = useRef(telegramEnabled);
  telegramEnabledRef.current = telegramEnabled;
  const telegramSendToolsRef = useRef(telegramSendTools);
  telegramSendToolsRef.current = telegramSendTools;
  const telegramBotTokenRef = useRef(telegramBotToken);
  telegramBotTokenRef.current = telegramBotToken;
  const telegramAllowedUsersRef = useRef(telegramAllowedUsers);
  telegramAllowedUsersRef.current = telegramAllowedUsers;
  const telegramPersistRef = useRef(telegramPersist);
  telegramPersistRef.current = telegramPersist;

  const applyStatus = useCallback(
    (
      next: ProfileStatus,
      reset?: ProfileDraftSection | 'all',
      saveSeqsAtStart?: Record<ProfileDraftSection, number>
    ) => {
      if (next.session_id && activeSessionIdRef.current && next.session_id !== activeSessionIdRef.current) {
        return;
      }
      const prev = statusRef.current;
      const sameSession = Boolean(prev && prev.session_id === next.session_id);
      const reconciled: ProfileStatus = { ...next };
      if (saveSeqsAtStart && sameSession && prev) {
        if (sectionSaveSeqRef.current.identity > saveSeqsAtStart.identity) {
          reconciled.session_name = prev.session_name;
        }
        if (sectionSaveSeqRef.current.tags > saveSeqsAtStart.tags) {
          reconciled.tags = prev.tags;
        }
        if (sectionSaveSeqRef.current.notifications > saveSeqsAtStart.notifications) {
          reconciled.notification_settings = prev.notification_settings;
        }
        if (sectionSaveSeqRef.current.website > saveSeqsAtStart.website) {
          reconciled.website = prev.website;
        }
        if (sectionSaveSeqRef.current.telegram > saveSeqsAtStart.telegram) {
          reconciled.telegram = prev.telegram;
        }
      }

      const prevConfirmedAllowed = parseTelegramAllowedUsers(
        prev?.telegram?.allowed_users_text ?? (prev?.telegram?.allowed_users ?? []).join(', ')
      );
      const hasLocalDraft: Record<ProfileDraftSection, boolean> = sameSession
        ? {
            identity:
              sessionNameRef.current.trim() !== (prev?.session_name ?? '').trim() ||
              inFlightSectionsRef.current.identity > 0,
            tags:
              JSON.stringify(tagsRef.current) !== JSON.stringify(prev?.tags ?? []) ||
              Boolean(tagTypedRef.current.trim()) ||
              inFlightSectionsRef.current.tags > 0,
            notifications:
              notificationsEnabledRef.current !==
                (prev?.notification_settings?.per_session_notification_enabled !== false) ||
              persistNotificationsRef.current ||
              inFlightSectionsRef.current.notifications > 0,
            website:
              websiteEnabledRef.current !== (prev?.website?.enabled === true) ||
              websiteAccessRef.current !== normalizeWebsiteAccess(prev?.website?.access) ||
              (websiteAccessRef.current === 'password' &&
                websitePasswordRef.current.trim() !== (prev?.website?.password ?? '').trim()) ||
              inFlightSectionsRef.current.website > 0,
            telegram:
              telegramEnabledRef.current !== (prev?.telegram?.enabled === true) ||
              telegramSendToolsRef.current !== (prev?.telegram?.send_tool_messages === true) ||
              telegramBotTokenRef.current.trim() !== (prev?.telegram?.bot_token ?? '').trim() ||
              JSON.stringify(parseTelegramAllowedUsers(telegramAllowedUsersRef.current)) !==
                JSON.stringify(prevConfirmedAllowed) ||
              telegramPersistRef.current ||
              inFlightSectionsRef.current.telegram > 0,
          }
        : {
            identity: false,
            tags: false,
            notifications: false,
            website: false,
            telegram: false,
          };

      statusRef.current = reconciled;
      setStatus(reconciled);

      const shouldReset = (section: ProfileDraftSection) =>
        reset === 'all' || reset === section || !hasLocalDraft[section];

      if (shouldReset('identity')) {
        const nextName = reconciled.session_name ?? '';
        sessionNameRef.current = nextName;
        setSessionName(nextName);
      }
      if (shouldReset('tags')) {
        const nextTags = [...(reconciled.tags ?? [])];
        tagsRef.current = nextTags;
        setTags(nextTags);
        if (reset === 'all' || reset === 'tags' || !tagTypedRef.current.trim()) {
          tagTypedRef.current = '';
          setTagTyped('');
          setTagResetKey((key) => key + 1);
        }
      }
      if (shouldReset('notifications')) {
        const nextNotif = reconciled.notification_settings?.per_session_notification_enabled !== false;
        notificationsEnabledRef.current = nextNotif;
        setNotificationsEnabled(nextNotif);
        persistNotificationsRef.current = false;
        setPersistNotifications(false);
      }
      if (shouldReset('website')) {
        const nextWebEnabled = reconciled.website?.enabled === true;
        const nextWebAccess = normalizeWebsiteAccess(reconciled.website?.access);
        const nextWebPassword = reconciled.website?.password ?? '';
        websiteEnabledRef.current = nextWebEnabled;
        websiteAccessRef.current = nextWebAccess;
        websitePasswordRef.current = nextWebPassword;
        setWebsiteEnabled(nextWebEnabled);
        setWebsiteAccess(nextWebAccess);
        setWebsitePassword(nextWebPassword);
      }
      if (shouldReset('telegram')) {
        const nextTgEnabled = reconciled.telegram?.enabled === true;
        const nextTgTools = reconciled.telegram?.send_tool_messages === true;
        const nextTgToken = reconciled.telegram?.bot_token ?? '';
        const nextTgUsers =
          reconciled.telegram?.allowed_users_text ??
          (reconciled.telegram?.allowed_users ?? []).join(', ');
        telegramEnabledRef.current = nextTgEnabled;
        telegramSendToolsRef.current = nextTgTools;
        telegramBotTokenRef.current = nextTgToken;
        telegramAllowedUsersRef.current = nextTgUsers;
        telegramPersistRef.current = false;
        setTelegramEnabled(nextTgEnabled);
        setTelegramSendTools(nextTgTools);
        setTelegramBotToken(nextTgToken);
        setTelegramAllowedUsers(nextTgUsers);
        setTelegramPersist(false);
      }
      if (reset === 'all') {
        setModelSwitchDirty(false);
      }
    },
    []
  );

  const refresh = useCallback(
    async (reset?: ProfileDraftSection | 'all') => {
      const targetSessionId = sessionId;
      const revision = ++refreshRevisionRef.current;
      const saveSeqsAtStart = { ...sectionSaveSeqRef.current };
      if (reset === 'all') setError('');
      const next = await requestOysterunSessionSurface<ProfileStatus>(profileStatusPath(targetSessionId));
      if (!mountedRef.current || targetSessionId !== activeSessionIdRef.current || revision !== refreshRevisionRef.current) {
        return;
      }
      applyStatus(next, reset, reset === 'all' ? undefined : saveSeqsAtStart);
      const params = new URLSearchParams({
        agent_id: next.agent_id,
        agent_folder: next.agent_folder ?? next.cwd ?? '',
        session_id: next.session_id,
        provider: next.provider,
      });
      try {
        const nextSkillStatus = await requestOysterunSessionSurface<SkillStatus>(
          `/agent/provider-skill-status?${params.toString()}`
        );
        if (
          !mountedRef.current ||
          targetSessionId !== activeSessionIdRef.current ||
          revision !== refreshRevisionRef.current
        ) {
          return;
        }
        setSkillStatus(nextSkillStatus);
      } catch {
        // Secondary skill status read failures must never roll back or fail a confirmed Profile save.
      }
    },
    [applyStatus, sessionId]
  );

  useEffect(() => {
    let active = true;
    mountedRef.current = true;
    sectionSaveSeqRef.current = createSectionCounters();
    inFlightSectionsRef.current = createSectionCounters();
    refresh('all').catch((cause: unknown) => {
      if (active) setError(oysterunHostPageErrorText(cause, { isUpload: false }));
    });
    return () => {
      active = false;
      mountedRef.current = false;
      refreshRevisionRef.current += 1;
    };
  }, [refresh]);

  // P506 G7: back in the foreground, connection restored, or this Session's
  // profile changed anywhere: read again; sections with unsaved edits are kept.
  useOysterunSettingsResync(
    'session_profile',
    () => {
      refresh().catch(() => undefined);
    },
    sessionId
  );

  // P401 (Owner 4A): Session Profile lists the Host's recently used tags, like Session Setup.
  const loadRecentTags = useCallback(async () => {
    try {
      const response = await requestOysterunSessionSurface<{ tags?: string[] }>('/sessions/tags/recent');
      if (!mountedRef.current) return;
      setRecentTags(Array.isArray(response.tags) ? response.tags.slice(0, 10) : []);
      setRecentTagsError('');
    } catch (cause) {
      if (!mountedRef.current) return;
      setRecentTags([]);
      setRecentTagsError(oysterunHostActionErrorText("Couldn't load recent tags", cause, { isUpload: false }));
    }
  }, []);
  useEffect(() => {
    loadRecentTags().catch(() => undefined);
  }, [loadRecentTags, sessionId]);

  // The Telegram status follows its automatic retries without a manual reload.
  // A due retry is re-read every 2 s until its result replaces the retry time.
  useEffect(() => {
    const nextRetryAt = status?.telegram_runtime?.start_failure?.next_retry_at;
    if (!nextRetryAt) return undefined;
    const delay = Math.max(Date.parse(nextRetryAt) - Date.now(), 0) + 2_000;
    const timer = window.setTimeout(() => {
      refresh().catch(() => undefined);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [refresh, status]);

  // P343: the Session rows name the folder's Telegram owner. When that changes for this Session
  // (the owner turned Telegram off or stopped), re-read the Profile so the toggle follows at once.
  const [sessionRows, setSessionRows] = useState(() => getOysterunSessionDataSnapshot().session_rows);
  useEffect(() => subscribeOysterunSessionData((view) => setSessionRows(view.session_rows)), []);
  const rowFolderOwner =
    sessionRows.find((row) => row.session_id === sessionId)?.telegram_folder_owner_session_id ?? null;
  const rowFolderOwnerRef = useRef(rowFolderOwner);
  useEffect(() => {
    if (rowFolderOwnerRef.current === rowFolderOwner) return;
    rowFolderOwnerRef.current = rowFolderOwner;
    refresh().catch(() => undefined);
  }, [refresh, rowFolderOwner]);

  const run = async (
    name: string,
    action: () => Promise<string | void>,
    section?: ProfileDraftSection
  ) => {
    const targetSessionId = sessionId;
    if (section) {
      inFlightSectionsRef.current[section] += 1;
      setInFlightRevision((revision) => revision + 1);
    }
    setBusy(name);
    setError('');
    setMessage('');
    let releasedInFlight = false;
    const releaseInFlight = () => {
      if (!section || releasedInFlight) return;
      releasedInFlight = true;
      inFlightSectionsRef.current[section] = Math.max(0, inFlightSectionsRef.current[section] - 1);
      setInFlightRevision((revision) => revision + 1);
    };
    try {
      const result = await action();
      releaseInFlight();
      if (mountedRef.current && targetSessionId === activeSessionIdRef.current) {
        setMessage(result || 'Saved.');
        await refresh().catch(() => undefined);
      }
    } catch (cause) {
      releaseInFlight();
      if (mountedRef.current && targetSessionId === activeSessionIdRef.current) {
        setError(oysterunHostPageErrorText(cause));
      }
    } finally {
      releaseInFlight();
      if (mountedRef.current && targetSessionId === activeSessionIdRef.current) {
        setBusy('');
      }
    }
  };

  const saveIdentity = (event: FormEvent) => {
    event.preventDefault();
    const normalized = sessionName.trim();
    const current = (status?.session_name ?? '').trim();
    const targetSessionId = sessionId;
    if (normalized && normalized === current) {
      sessionNameRef.current = current;
      setSessionName(current);
      return;
    }
    run(
      'identity',
      async () => {
        if (!normalized) throw new Error('session_name required');
        const result = await requestOysterunSessionSurface<{
          session_id?: string;
          session_name?: string;
        }>('/session/rename', {
          method: 'POST',
          body: JSON.stringify({ session_id: targetSessionId, session_name: normalized }),
        });
        const confirmedSessionId =
          typeof result?.session_id === 'string' ? result.session_id.trim() : '';
        const confirmedName =
          typeof result?.session_name === 'string' ? result.session_name.trim() : '';
        if (!confirmedSessionId || confirmedSessionId !== targetSessionId || !confirmedName) {
          throw new Error("Couldn't confirm that the session was renamed. Try again.");
        }
        if (!mountedRef.current || targetSessionId !== activeSessionIdRef.current) {
          return `Renamed session to ${confirmedName}.`;
        }
        sectionSaveSeqRef.current.identity += 1;
        setStatus((prev) => {
          if (!prev || prev.session_id !== targetSessionId) return prev;
          const updated = { ...prev, session_name: confirmedName };
          statusRef.current = updated;
          return updated;
        });
        if (sessionNameRef.current.trim() === normalized) {
          sessionNameRef.current = confirmedName;
          setSessionName(confirmedName);
        }
        return `Renamed session to ${confirmedName}.`;
      },
      'identity'
    ).catch(() => undefined);
  };

  // P401 v2: Save adds text still in the typing field first; text that breaks a rule keeps its
  // red reason and Save stops.
  const saveTags = () => {
    const next = tagCommitRef.current ? tagCommitRef.current() : tags;
    if (next === null) return Promise.resolve();
    const targetSessionId = sessionId;
    return run(
      'tags',
      async () => {
        const orderedTags = normalizeProfileTags(next);
        const result = await requestOysterunSessionSurface<{ tags?: string[] }>(
          '/session/profile-config',
          {
            method: 'PATCH',
            body: JSON.stringify({ session_id: targetSessionId, tags: orderedTags }),
          }
        );
        if (mountedRef.current && targetSessionId === activeSessionIdRef.current) {
          const confirmedTags = Array.isArray(result?.tags) ? [...result.tags] : [...orderedTags];
          sectionSaveSeqRef.current.tags += 1;
          setStatus((prev) => {
            if (!prev || prev.session_id !== targetSessionId) return prev;
            const updated = { ...prev, tags: confirmedTags };
            statusRef.current = updated;
            return updated;
          });
          if (
            JSON.stringify(tagsRef.current) === JSON.stringify(orderedTags) &&
            !tagTypedRef.current.trim()
          ) {
            tagsRef.current = confirmedTags;
            setTags(confirmedTags);
            setTagResetKey((key) => key + 1);
          }
        }
        // Saving tags updates the Host's recent list.
        loadRecentTags().catch(() => undefined);
        return 'Saved Session tags.';
      },
      'tags'
    );
  };

  const saveNotifications = () => {
    const targetSessionId = sessionId;
    const submittedEnabled = notificationsEnabled;
    const submittedPersist = persistNotifications;
    return run(
      'notifications',
      async () => {
        const result = await requestOysterunSessionSurface<{
          notification_settings?: { per_session_notification_enabled?: boolean };
        }>('/session/profile-config', {
          method: 'PATCH',
          body: JSON.stringify({
            session_id: targetSessionId,
            notifications_enabled: submittedEnabled,
            update_config: submittedPersist,
          }),
        });
        if (mountedRef.current && targetSessionId === activeSessionIdRef.current) {
          const confirmedEnabled =
            typeof result?.notification_settings?.per_session_notification_enabled === 'boolean'
              ? result.notification_settings.per_session_notification_enabled
              : submittedEnabled;
          sectionSaveSeqRef.current.notifications += 1;
          setStatus((prev) => {
            if (!prev || prev.session_id !== targetSessionId) return prev;
            const updated = {
              ...prev,
              notification_settings: {
                ...(prev.notification_settings ?? {}),
                per_session_notification_enabled: confirmedEnabled,
              },
            };
            statusRef.current = updated;
            return updated;
          });
          if (notificationsEnabledRef.current === submittedEnabled) {
            notificationsEnabledRef.current = confirmedEnabled;
            setNotificationsEnabled(confirmedEnabled);
          }
          if (persistNotificationsRef.current === submittedPersist) {
            persistNotificationsRef.current = false;
            setPersistNotifications(false);
          }
        }
        return submittedPersist
          ? 'Saved notifications to .oysterun/config.json.'
          : 'Saved notifications for this Session.';
      },
      'notifications'
    );
  };

  useEffect(() => {
    let active = true;
    requestOysterunSessionSurface<{
      account?: { bound?: boolean } | null;
      website_sharing_available?: boolean;
    }>('/dev/preferences/account')
      .then((res) => {
        if (!active) return;
        if (res?.website_sharing_available === true) {
          setHostAccountBound(true);
        } else if (typeof res?.account?.bound === 'boolean') {
          setHostAccountBound(res.account.bound);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const websiteSharingRequiresAccount =
    hostAccountBound === false &&
    (websiteAccess === 'password' || websiteAccess === 'public');

  const saveWebsite = () => {
    const targetSessionId = sessionId;
    const submittedEnabled = websiteEnabled;
    const submittedAccess = websiteAccess;
    const submittedPassword = websitePassword.trim();
    return run(
      'website',
      async () => {
        if (status?.website?.browser_root_authorized !== true) {
          throw new Error(
            status?.website?.reason_message ||
              'Website is available only for agents in the Browser Root.'
          );
        }
        if (websiteSharingRequiresAccount) {
          throw new Error(
            'Account binding is required to share websites with password or public access. Bind an Apple or Google account in Host Preferences → Account first.'
          );
        }
        if (submittedAccess === 'password' && !submittedPassword) {
          throw new Error('Website Password is required when Website Access is Password.');
        }
        const result = await requestOysterunSessionSurface<{ website?: WebsiteStatus | null }>(
          '/session/profile-config',
          {
            method: 'PATCH',
            body: JSON.stringify({
              session_id: targetSessionId,
              web_enabled: submittedEnabled,
              web_access: submittedAccess,
              ...(submittedAccess === 'password' ? { web_password: submittedPassword } : {}),
              update_config: true,
            }),
          }
        );
        if (
          result.website?.enabled !== submittedEnabled ||
          normalizeWebsiteAccess(result.website?.access) !== submittedAccess
        ) {
          throw new Error("Couldn't confirm that Website settings were saved. Try again.");
        }
        if (mountedRef.current && targetSessionId === activeSessionIdRef.current) {
          const confirmedWebsite: WebsiteStatus = {
            ...(statusRef.current?.website ?? {}),
            ...(result.website ?? {}),
            enabled: submittedEnabled,
            access: submittedAccess,
            ...(submittedAccess === 'password'
              ? {
                  password:
                    typeof result.website?.password === 'string'
                      ? result.website.password
                      : submittedPassword,
                  password_configured: true,
                }
              : {}),
          };
          sectionSaveSeqRef.current.website += 1;
          setStatus((prev) => {
            if (!prev || prev.session_id !== targetSessionId) return prev;
            const updated = { ...prev, website: confirmedWebsite };
            statusRef.current = updated;
            return updated;
          });
          if (websiteEnabledRef.current === submittedEnabled) {
            websiteEnabledRef.current = submittedEnabled;
            setWebsiteEnabled(submittedEnabled);
          }
          if (websiteAccessRef.current === submittedAccess) {
            websiteAccessRef.current = submittedAccess;
            setWebsiteAccess(submittedAccess);
          }
          if (
            submittedAccess === 'password' &&
            websitePasswordRef.current.trim() === submittedPassword
          ) {
            const nextPassword = confirmedWebsite.password ?? submittedPassword;
            websitePasswordRef.current = nextPassword;
            setWebsitePassword(nextPassword);
          }
        }
        const savedFolder = (status?.agent_folder || status?.cwd || '').trim().replace(/\/+$/, '');
        const configPath = savedFolder ? `${savedFolder}/.oysterun/config.json` : '.oysterun/config.json';
        return `Saved Website settings to ${configPath}.`;
      },
      'website'
    );
  };

  const installSkills = () =>
    run('skills', async () => {
      const overwrite = skillStatus?.installed === true;
      if (
        overwrite &&
        (skillStatus?.ownership_marker_valid !== true || skillStatus?.can_install !== true)
      ) {
        return 'Check the current provider skill folder before updating.';
      }

      const confirmed = overwrite
        ? await ask({ title: 'Overwrite existing Oysterun skills in this provider folder?', action: 'Overwrite' })
        : true;
      if (!confirmed) {
        return 'Update canceled. Existing Oysterun skills were not changed.';
      }
      await requestOysterunSessionSurface('/agent/provider-skill-install', {
        method: 'POST',
        body: JSON.stringify({
          agent_id: status?.agent_id,
          agent_folder: status?.agent_folder ?? status?.cwd,
          session_id: sessionId,
          provider: status?.provider,
          overwrite,
        }),
      });
      setSkillHint(overwrite
        ? 'Oysterun skills were updated in the provider skill folder.'
        : 'Oysterun skills were installed into the provider skill folder.');
      return overwrite
        ? 'Oysterun skills were updated in this provider folder.'
        : 'Oysterun skills were installed in this provider folder.';
    });

  const confirmedTelegramAllowedUsers = parseTelegramAllowedUsers(
    status?.telegram?.allowed_users_text ?? (status?.telegram?.allowed_users ?? []).join(', ')
  );
  const telegramTokenChanged = Boolean(
    status && telegramBotToken.trim() !== (status.telegram?.bot_token ?? '').trim()
  );
  const telegramAllowedUsersChanged = Boolean(
    status &&
      JSON.stringify(parseTelegramAllowedUsers(telegramAllowedUsers)) !==
        JSON.stringify(confirmedTelegramAllowedUsers)
  );

  const telegramPayload = () => {
    const parsedUsers = parseTelegramAllowedUsers(telegramAllowedUsers);
    return {
      telegram_enabled: telegramEnabled,
      telegram_send_tool_messages: telegramSendTools,
      ...(telegramTokenChanged ? { telegram_bot_token: telegramBotToken.trim() } : {}),
      ...(telegramAllowedUsersChanged || (telegramPersist && parsedUsers.length > 0)
        ? {
            telegram_allowed_users: parsedUsers,
          }
        : {}),
    };
  };

  const saveTelegram = () => {
    const targetSessionId = sessionId;
    const submittedEnabled = telegramEnabled;
    const submittedSendTools = telegramSendTools;
    const submittedToken = telegramBotToken.trim();
    const submittedTokenChanged = telegramTokenChanged;
    const submittedUsersList = parseTelegramAllowedUsers(telegramAllowedUsers);
    const submittedUsersChanged = telegramAllowedUsersChanged;
    const submittedPersist = telegramPersist;
    return run(
      'telegram',
      async () => {
        if (submittedEnabled) {
          if (!submittedToken && !status?.telegram?.bot_token_configured) {
            throw new Error(
              'Telegram Bot Token is required when Telegram is enabled. Disable Telegram before clearing the token.'
            );
          }
          if (
            submittedUsersList.length === 0 &&
            !status?.telegram?.allowed_users_configured
          ) {
            throw new Error(
              'Telegram Allowed Users are required when Telegram is enabled. Disable Telegram before clearing allowed users.'
            );
          }
        }
        const result = await requestOysterunSessionSurface<{
          config_mutated?: boolean;
          telegram?: TelegramStatus | null;
        }>('/session/profile-config', {
          method: 'PATCH',
          body: JSON.stringify({
            session_id: targetSessionId,
            telegram_enabled: submittedEnabled,
            telegram_send_tool_messages: submittedSendTools,
            ...(submittedTokenChanged ? { telegram_bot_token: submittedToken } : {}),
            ...(submittedUsersChanged || (submittedPersist && submittedUsersList.length > 0)
              ? { telegram_allowed_users: submittedUsersList }
              : {}),
            update_config: submittedPersist,
          }),
        });
        if (mountedRef.current && targetSessionId === activeSessionIdRef.current) {
          const prevTg = statusRef.current?.telegram ?? {};
          const nextTg: TelegramStatus = {
            ...prevTg,
            ...(result.telegram ?? {}),
            enabled:
              typeof result.telegram?.enabled === 'boolean'
                ? result.telegram.enabled
                : submittedEnabled,
            send_tool_messages:
              typeof result.telegram?.send_tool_messages === 'boolean'
                ? result.telegram.send_tool_messages
                : submittedSendTools,
            ...(submittedTokenChanged
              ? {
                  bot_token:
                    typeof result.telegram?.bot_token === 'string'
                      ? result.telegram.bot_token
                      : submittedToken,
                  bot_token_configured: Boolean(
                    typeof result.telegram?.bot_token === 'string'
                      ? result.telegram.bot_token.trim()
                      : submittedToken
                  ),
                }
              : {}),
            ...(submittedUsersChanged
              ? {
                  allowed_users: Array.isArray(result.telegram?.allowed_users)
                    ? result.telegram.allowed_users
                    : submittedUsersList,
                  allowed_users_text:
                    typeof result.telegram?.allowed_users_text === 'string'
                      ? result.telegram.allowed_users_text
                      : submittedUsersList.join(', '),
                  allowed_users_configured: submittedUsersList.length > 0,
                }
              : {}),
          };
          sectionSaveSeqRef.current.telegram += 1;
          setStatus((prev) => {
            if (!prev || prev.session_id !== targetSessionId) return prev;
            const updated = { ...prev, telegram: nextTg };
            statusRef.current = updated;
            return updated;
          });
          if (telegramEnabledRef.current === submittedEnabled) {
            telegramEnabledRef.current = nextTg.enabled === true;
            setTelegramEnabled(nextTg.enabled === true);
          }
          if (telegramSendToolsRef.current === submittedSendTools) {
            telegramSendToolsRef.current = nextTg.send_tool_messages === true;
            setTelegramSendTools(nextTg.send_tool_messages === true);
          }
          if (submittedTokenChanged && telegramBotTokenRef.current.trim() === submittedToken) {
            const confirmedToken = nextTg.bot_token ?? submittedToken;
            telegramBotTokenRef.current = confirmedToken;
            setTelegramBotToken(confirmedToken);
          }
          if (
            submittedUsersChanged &&
            JSON.stringify(parseTelegramAllowedUsers(telegramAllowedUsersRef.current)) ===
              JSON.stringify(submittedUsersList)
          ) {
            const confirmedUsersText =
              nextTg.allowed_users_text ?? (nextTg.allowed_users ?? []).join(', ');
            telegramAllowedUsersRef.current = confirmedUsersText;
            setTelegramAllowedUsers(confirmedUsersText);
          }
          if (telegramPersistRef.current === submittedPersist) {
            telegramPersistRef.current = false;
            setTelegramPersist(false);
          }
        }
        return result.config_mutated
          ? 'Saved and updated .oysterun/config.json + local.json.'
          : 'Saved Telegram settings for this running Session.';
      },
      'telegram'
    );
  };

  const refreshTelegram = () =>
    run('telegram-refresh', async () => {
      const next = await requestOysterunSessionSurface<ProfileStatus>(
        `${profileStatusPath(sessionId)}&refresh_config=telegram`
      );
      applyStatus(next, 'telegram');
      if (telegramStartFailed(next.telegram_runtime)) {
        throw new Error(
          `Telegram listener did not start. ${formatTelegramRuntimeStatusText(next.telegram_runtime ?? undefined)}`
        );
      }
      return 'Telegram settings refreshed.';
    });

  const testTelegram = () =>
    run('telegram-test', async () => {
      const target = telegramTestTarget.trim();
      if (!telegramBotToken.trim() && !status?.telegram?.bot_token_configured) {
        throw new Error('Telegram Bot Token is required for Test Send.');
      }
      if (!target) throw new Error('Test Send User/Chat ID is required.');
      if (target === '.') {
        throw new Error(
          'Dot only allows inbound Telegram users. Enter an explicit user/chat id for Test Send.'
        );
      }
      await requestOysterunSessionSurface('/telegram/test-send', {
        method: 'POST',
        body: JSON.stringify({
          session_id: sessionId,
          agent_id: status?.agent_id,
          agent_folder: status?.agent_folder ?? status?.cwd,
          ...telegramPayload(),
          telegram_test_send_chat_id: target,
        }),
      });
      return 'Telegram test message sent.';
    });

  const telegramRuntimeOwnedElsewhere = Boolean(
    status?.telegram_runtime?.disabled_reason === 'agent_folder_owned_by_another_session' ||
      status?.telegram_runtime?.disabled_reason === 'bot_identity_owned_by_another_session'
  );
  // P534 (Owner D4 A) & P875: Save buttons and the unsaved-changes leave guard share
  // the exact normalized diff predicates for every editable Profile section.
  const identityChanged = Boolean(
    status && sessionName.trim() !== (status.session_name ?? '').trim()
  );
  const tagsChanged = Boolean(
    status &&
      (JSON.stringify(tags) !== JSON.stringify(status.tags ?? []) || Boolean(tagTyped.trim()))
  );
  const notificationsChanged = Boolean(
    status &&
      (notificationsEnabled !==
        (status.notification_settings?.per_session_notification_enabled !== false) ||
        persistNotifications)
  );
  const websitePasswordChanged = Boolean(
    status &&
      websiteAccess === 'password' &&
      websitePassword.trim() !== (status.website?.password ?? '').trim()
  );
  const websiteChanged = Boolean(
    status &&
      (websiteEnabled !== (status.website?.enabled === true) ||
        websiteAccess !== normalizeWebsiteAccess(status.website?.access) ||
        websitePasswordChanged)
  );
  const telegramChanged = Boolean(
    status &&
      !telegramRuntimeOwnedElsewhere &&
      (telegramEnabled !== (status.telegram?.enabled === true) ||
        telegramSendTools !== (status.telegram?.send_tool_messages === true) ||
        telegramTokenChanged ||
        telegramAllowedUsersChanged ||
        telegramPersist)
  );
  const anyProfileSaveInFlight = Object.values(inFlightSectionsRef.current).some((count) => count > 0);
  const hasUnsavedChanges = Boolean(
    status &&
      (identityChanged ||
        tagsChanged ||
        notificationsChanged ||
        websiteChanged ||
        telegramChanged ||
        modelSwitchDirty ||
        anyProfileSaveInFlight)
  );
  const confirmLeave = useCallback(() => ask(unsavedChangesQuestion), [ask]);
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      if (hasUnsavedChanges) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener?.('beforeunload', guard);
    return () => window.removeEventListener?.('beforeunload', guard);
  }, [hasUnsavedChanges]);
  const profileFields = status?.profile_config?.fields;
  const showProfileField = (field: ProfileConfigField | undefined, fallback: unknown) =>
    field ? field.supported === true : fallback !== undefined && fallback !== null;
  const selectSession = useOysterunSessionSelect();
  const telegramFolderOwnedElsewhere =
    status?.telegram_runtime?.disabled_reason === 'agent_folder_owned_by_another_session';
  const telegramFolderOwnerId = status?.telegram_runtime?.owner_session_id ?? '';
  const telegramFolderOwnerName =
    sessionRows.find((row) => row.session_id === telegramFolderOwnerId)?.session_name ?? '';

  // P534 (Owner D5 A, design v7): Permission Mode is a disabled select, as in
  // Session Setup, without the "Fixed to …" line; Native Sandbox stays text.
  const permissionValue = status?.permission_mode || status?.approval_policy || '';
  const runtimeFixedRows = status ? (
    <>
      {showProfileField(
        profileFields?.permissionMode ?? profileFields?.approvalPolicy,
        status.permission_mode ?? status.approval_policy
      ) ? (
        <label className="oysterun-profile-fixed-row">
          <span>Permission Mode/Approval Style</span>
          <select value={permissionValue} disabled data-oysterun-profile-permission="true">
            <option value={permissionValue}>{PROFILE_PERMISSION_LABELS[permissionValue] || permissionValue || '--'}</option>
          </select>
        </label>
      ) : null}
      {showProfileField(profileFields?.sandboxMode, status.sandbox_mode) ? (
        <dl className="oysterun-profile-runtime-row">
          <dt>Native Sandbox</dt>
          <dd>{status.sandbox_mode || '--'}</dd>
        </dl>
      ) : null}
    </>
  ) : null;

  return (
    <section
      className="oysterun-session-surface oysterun-profile-surface"
      data-oysterun-session-surface="profile"
      data-oysterun-session-profile-frontend="react"
    >
      <OysterunDraftBlockerGuard when={hasUnsavedChanges} confirmLeave={confirmLeave} />
      {dialog}
      <header className="oysterun-profile-topbar">
        <OysterunArrow type="button" aria-label="Return to Chat" onClick={() => navigate(chatPath)} />
        <div className="oysterun-profile-title"><strong style={OYSTERUN_CHAT_TITLE_STYLE}>{status?.session_name || 'Session Profile'}</strong><ProfileStreamState sessionId={status?.alive ? sessionId : ''} /></div>
        <span aria-hidden="true" />
      </header>
      <SessionSurfaceStatus />
      <div className="oysterun-profile-scroll">
        {!status ? (
          <div className="oysterun-profile-card">
            {error ? (
              <button
                type="button"
                onClick={() =>
                  refresh('all').catch((cause) =>
                    setError(oysterunHostPageErrorText(cause, { isUpload: false }))
                  )
                }
              >
                Retry Session Profile
              </button>
            ) : (
              'Loading Session Profile...'
            )}
          </div>
        ) : (
          <div className="oysterun-profile-stack">
            <section className="oysterun-profile-card">
              <h2>Session Identity</h2>
              <div className="oysterun-profile-table">
                <dl>
                  <dt>Start Folder</dt>
                  <dd className="mono">{status.agent_folder || status.cwd || '--'}</dd>
                </dl>
                <form className="oysterun-profile-identity-form" onSubmit={saveIdentity}>
                  <label htmlFor="oysterun-profile-session-name">
                    Session Name
                  </label>
                  <div className="oysterun-name-controls">
                    <input
                      id="oysterun-profile-session-name"
                      type="text"
                      value={sessionName}
                      onChange={(event) => {
                        setSessionName(event.target.value);
                      }}
                    />
                    <button
                      className="oysterun-generate-name"
                      type="button"
                      onClick={() => {
                        setSessionName(generatedSessionName(status.agent_folder || status.cwd || ''));
                      }}
                    >
                      Generate name
                    </button>
                  </div>
                  <p>Choose a unique name for this Session.</p>
                  <OysterunSaveButton
                    type="submit"
                    disabled={
                      busy === 'identity' || !sessionName.trim() || !identityChanged
                    }
                  >
                    {busy === 'identity' ? 'Saving...' : 'Save'}
                  </OysterunSaveButton>
                </form>
                <dl>
                  <dt>Session ID</dt>
                  <dd className="mono">{status.session_id}</dd>
                </dl>
              </div>
            </section>
            <section className="oysterun-profile-card">
              <h2>Session Tags</h2>
              <div className="oysterun-profile-table oysterun-profile-tags-table">
                <strong className="oysterun-profile-tags-label">Tags</strong>
                <div className="oysterun-profile-tags-value">
                  <div id="oysterun-profile-tags" className="oysterun-profile-tags-editor">
                    <SessionTagPicker
                      tags={tags}
                      recent={recentTags}
                      normalize={normalizeProfileTags}
                      stateError={tagValidationError}
                      onChange={(next) => {
                        setTags(next);
                      }}
                      resetKey={tagResetKey}
                      onTypedChange={setTagTyped}
                      commitRef={tagCommitRef}
                    />
                  </div>
                  <p>Drag the lines at a tag's start to change the order. Saving does not restart this Session.</p>
                    <div className="oysterun-profile-actions">
                      <OysterunSaveButton
                        type="button"
                        disabled={
                          busy === 'tags' || Boolean(tagValidationError) || !tagsChanged
                        }
                        onClick={() => saveTags().catch(() => undefined)}
                      >
                        Save
                      </OysterunSaveButton>
                    </div>
                </div>
              </div>
            </section>
            <section className="oysterun-profile-card">
              <h2>Notifications</h2>
              <div className="oysterun-profile-table oysterun-profile-workspace-table">
                <div className="oysterun-profile-tags-label">Complete message notifications</div>
                <div className="oysterun-profile-native-value oysterun-profile-notification-value">
                <label className="oysterun-profile-toggle" htmlFor="oysterun-profile-notifications">
                  <span><strong>Enable</strong></span>
                  <OysterunSwitch
                    id="oysterun-profile-notifications"
                    checked={notificationsEnabled}
                    onChange={(event) => {
                      setNotificationsEnabled(event.target.checked);
                    }}
                  />
                </label>
                </div>
                <div className="oysterun-profile-native-value oysterun-profile-native-action-stack">
                <label
                  className="oysterun-profile-toggle"
                  htmlFor="oysterun-profile-persist-notifications"
                >
                  <span><strong>Update .oysterun/config.json</strong></span>
                  <OysterunSwitch
                    id="oysterun-profile-persist-notifications"
                    checked={persistNotifications}
                    onChange={(event) => {
                      setPersistNotifications(event.target.checked);
                    }}
                  />
                </label>
                <OysterunSaveButton
                  type="button"
                  disabled={busy === 'notifications' || !sessionId || !notificationsChanged}
                  onClick={() => saveNotifications().catch(() => undefined)}
                >
                  Save
                </OysterunSaveButton>
                </div>
              </div>
            </section>
            <section className="oysterun-profile-card">
              <h2>Workspace Policy</h2>
              <div className="oysterun-profile-table oysterun-profile-workspace-table">
                <dl>
                  <dt>Root</dt>
                  <dd className="mono">
                    {status.workspace_policy?.root || status.agent_folder || status.cwd || '--'}
                  </dd>
                </dl>
              </div>
            </section>
            <section className="oysterun-profile-card" data-oysterun-profile-provider-runtime="true">
              <h2>Provider Runtime</h2>
              <div className="oysterun-profile-table">
                <dl className="oysterun-profile-runtime-row">
                  <dt>Runtime</dt>
                  <dd>{profileRuntimeName(status.provider)}</dd>
                </dl>
                {status.model_switch?.supported ? (
                  // P534 (Owner D5 A): Model and Reasoning Effort are edited here
                  // and switch this Session from its next turn.
                  <ProfileModelSwitchFields
                    sessionId={sessionId}
                    afterFields={runtimeFixedRows}
                    onDraftDirtyChange={setModelSwitchDirty}
                  />
                ) : (
                  <>
                    <dl>
                      {showProfileField(profileFields?.model, status.model) ? (
                        <>
                          <dt>Model</dt>
                          <dd>{status.model || '--'}</dd>
                        </>
                      ) : null}
                      {showProfileField(profileFields?.reasoningEffort, status.reasoning_effort) ? (
                        <>
                          <dt>Reasoning Effort</dt>
                          <dd>{status.reasoning_effort || '--'}</dd>
                        </>
                      ) : null}
                    </dl>
                    {runtimeFixedRows}
                  </>
                )}
              </div>
            </section>
            <section className="oysterun-profile-card">
              <h2>Oysterun Skills</h2>
              <div className="oysterun-profile-table oysterun-profile-skills-table">
                <strong className="oysterun-profile-tags-label">Provider Skill Set</strong>
                <div className="oysterun-profile-tags-value">
                  <p>
                    {skillHint}
                  </p>
                  <div className="oysterun-profile-actions">
                    <button
                      type="button"
                      disabled={busy === 'skills' || skillStatus?.can_install === false}
                      onClick={() => installSkills().catch(() => undefined)}
                    >
                      {busy === 'skills' ? 'Updating...' : 'Install/Update Oysterun Skills'}
                    </button>
                  </div>
                </div>
              </div>
            </section>
            <section className="oysterun-profile-card">
              <h2>Website Access</h2>
              <div className="oysterun-profile-table">
                <strong className="oysterun-profile-tags-label">Access</strong>
                <div className="oysterun-profile-native-value">
                <div className="oysterun-profile-native-stack">
                <label
                  className="oysterun-profile-toggle"
                  htmlFor="oysterun-profile-website-enabled"
                >
                  <span><strong>Enabled</strong><span>Create or keep <code>.oysterun/site/index.html</code> for this agent.</span></span>
                  <OysterunSwitch
                    id="oysterun-profile-website-enabled"
                    checked={websiteEnabled}
                    onChange={(event) => {
                      setWebsiteEnabled(event.target.checked);
                    }}
                    disabled={status.website?.browser_root_authorized !== true}
                  />
                </label>
                {status.website?.browser_root_authorized !== true ? <div className="oysterun-profile-native-hint oysterun-profile-native-warning">{status.website?.reason_message || 'Website is available only for agents in the Browser Root.'}</div> : null}
                <label htmlFor="oysterun-profile-website-access">
                  Access
                  <select
                    id="oysterun-profile-website-access"
                    value={websiteAccess}
                    onChange={(event) => {
                      setWebsiteAccess(event.target.value as typeof websiteAccess);
                    }}
                    disabled={status.website?.browser_root_authorized !== true}
                  >
                    <option value="owner_only">Owner Only</option>
                    <option value="password">Password</option>
                    <option value="public">Public</option>
                  </select>
                </label>
                {websiteSharingRequiresAccount ? (
                  <div
                    className="oysterun-profile-native-hint oysterun-profile-native-warning"
                    data-oysterun-website-account-gate="profile"
                    id="oysterun-profile-website-account-gate"
                  >
                    <div>
                      <strong>Account required to share websites.</strong> Unbound Hosts can view <code>owner_only</code> websites locally and remotely. Bind an Apple or Google account in Host Preferences to enable <code>{websiteAccess}</code> sharing.
                    </div>
                    <div style={{ marginTop: 8 }}>
                      <button
                        className="btn-primary"
                        type="button"
                        id="oysterun-profile-website-bind-btn"
                        onClick={() => navigate('/app/settings#host-preferences-account-section')}
                      >
                        Open Host Preferences to Bind
                      </button>
                    </div>
                  </div>
                ) : null}
                <label htmlFor="oysterun-profile-website-password">
                    Website Password
                    <input
                      id="oysterun-profile-website-password"
                      type="text"
                      autoComplete="off"
                      disabled={websiteAccess !== 'password' || busy === 'website' || status.website?.browser_root_authorized !== true}
                      value={websitePassword}
                      onChange={(event) => {
                        setWebsitePassword(event.target.value);
                      }}
                    />
                    <span className="oysterun-profile-native-hint">{websiteAccess !== 'password'
                      ? 'Only used when Website Access is Password.'
                      : websitePassword.trim()
                        ? 'Website password loaded from .oysterun/local.json.'
                        : 'Website password is required when Website Access is Password.'}</span>
                  </label>
                <div className="oysterun-profile-native-action-stack">
                <label className="oysterun-profile-toggle">
                  <span><strong>Update .oysterun/config.json</strong></span>
                  <OysterunSwitch checked disabled readOnly />
                </label>
                <OysterunSaveButton
                  type="button"
                  disabled={busy === 'website' || status.website?.browser_root_authorized !== true || !websiteChanged || websiteSharingRequiresAccount}
                  onClick={() => saveWebsite().catch(() => undefined)}
                >
                  Save
                </OysterunSaveButton>
                </div>
                </div>
                </div>
              </div>
            </section>
            <section className="oysterun-profile-card">
              <h2>Telegram</h2>
              <div className="oysterun-profile-table">
                <strong className="oysterun-profile-tags-label">Settings</strong>
                <div className="oysterun-profile-native-value">
                <div className="oysterun-profile-native-stack">
                <label
                  className="oysterun-profile-toggle"
                  htmlFor="oysterun-profile-telegram-enabled"
                >
                  <span><strong>Telegram enabled</strong></span>
                  <OysterunSwitch
                    id="oysterun-profile-telegram-enabled"
                    // P343 req 2: while another Session uses this folder's Telegram the toggle shows it checked
                    // and locked; the Session's own saved value returns when it unlocks.
                    checked={telegramRuntimeOwnedElsewhere || telegramEnabled}
                    disabled={telegramRuntimeOwnedElsewhere}
                    onChange={(event) => {
                      setTelegramEnabled(event.target.checked);
                    }}
                  />
                </label>
                <label
                  className="oysterun-profile-toggle"
                  htmlFor="oysterun-profile-telegram-tools"
                >
                  <span><strong>Send tool activity</strong></span>
                  <OysterunSwitch
                    id="oysterun-profile-telegram-tools"
                    checked={telegramSendTools}
                    disabled={telegramRuntimeOwnedElsewhere}
                    onChange={(event) => {
                      setTelegramSendTools(event.target.checked);
                    }}
                  />
                </label>
                <label htmlFor="oysterun-profile-telegram-token">
                  Bot Token
                  <input
                    id="oysterun-profile-telegram-token"
                    type="text"
                    autoComplete="off"
                    disabled={telegramRuntimeOwnedElsewhere}
                    value={telegramBotToken}
                    onChange={(event) => {
                      setTelegramBotToken(event.target.value);
                    }}
                  />
                </label>
                <label htmlFor="oysterun-profile-telegram-users">
                  Allowed Users
                  <input
                    id="oysterun-profile-telegram-users"
                    type="text"
                    value={telegramAllowedUsers}
                    placeholder={status.telegram?.allowed_users_allow_all ? '.' : '., 123456789'}
                    disabled={telegramRuntimeOwnedElsewhere}
                    onChange={(event) => {
                      setTelegramAllowedUsers(event.target.value);
                    }}
                  />
                </label>

                <div className="oysterun-profile-native-action-stack">
                <label
                  className="oysterun-profile-toggle"
                  htmlFor="oysterun-profile-telegram-persist"
                >
                  <span><strong>Save to .oysterun/config.json + local.json</strong></span>
                  <OysterunSwitch
                    id="oysterun-profile-telegram-persist"
                    checked={telegramPersist}
                    disabled={telegramRuntimeOwnedElsewhere}
                    onChange={(event) => {
                      setTelegramPersist(event.target.checked);
                    }}
                  />
                </label>
                <details className="oysterun-profile-test-send"><summary><OysterunChevron variant="inline" size={16} /><span>Test Send</span></summary><div className="oysterun-profile-test-send-content">
                <label htmlFor="oysterun-profile-telegram-test-target">
                  Test Send User/Chat ID
                  <input
                    id="oysterun-profile-telegram-test-target"
                    type="text"
                    value={telegramTestTarget}
                    onChange={(event) => setTelegramTestTarget(event.target.value)}
                  />
                </label>

                  <button
                    type="button"
                    disabled={busy === 'telegram-test'}
                    onClick={() => testTelegram().catch(() => undefined)}
                  >
                    {busy === 'telegram-test' ? 'Sending...' : 'Send'}
                  </button>
                </div></details>
                  <button
                    type="button"
                    disabled={busy === 'telegram-refresh'}
                    onClick={() => refreshTelegram().catch(() => undefined)}
                  >
                    {busy === 'telegram-refresh' ? 'Refreshing...' : 'Refresh'}
                  </button>
                  <OysterunSaveButton
                    type="button"
                    disabled={busy === 'telegram' || telegramRuntimeOwnedElsewhere || !telegramChanged}
                    onClick={() => saveTelegram().catch(() => undefined)}
                  >
                    {busy === 'telegram' ? 'Saving...' : 'Save'}
                  </OysterunSaveButton>
                </div>
                {telegramFolderOwnedElsewhere ? (
                  <div className="oysterun-profile-native-hint" data-oysterun-telegram-folder-owner={telegramFolderOwnerId}>
                    {TELEGRAM_FOLDER_OWNER_LEAD}
                    {telegramFolderOwnerName ? (
                      <>
                        :{' '}
                        <a
                          href={getOysterunHostSessionChatPathForSession(telegramFolderOwnerId)}
                          onClick={(event) => {
                            event.preventDefault();
                            if (selectSession) selectSession(telegramFolderOwnerId);
                            else navigate(getOysterunHostSessionChatPathForSession(telegramFolderOwnerId));
                          }}
                        >
                          <strong>{telegramFolderOwnerName}</strong>
                        </a>
                      </>
                    ) : null}
                    . {TELEGRAM_FOLDER_OWNER_RULE}
                  </div>
                ) : (
                                <div className={`oysterun-profile-native-hint${telegramStartFailed(status.telegram_runtime) ? ' oysterun-profile-native-warning' : ''}`}>{formatTelegramRuntimeStatusText(status.telegram_runtime)}</div>
                )}
                {telegramRuntimeOwnedElsewhere && !telegramFolderOwnedElsewhere ? (
                  <p>
                    Telegram is active in another live session. Refresh or stop that session before
                    editing.
                  </p>
                ) : null}

                </div>
                </div>
              </div>
            </section>
          </div>
        )}
      </div>
    </section>
  );
}
