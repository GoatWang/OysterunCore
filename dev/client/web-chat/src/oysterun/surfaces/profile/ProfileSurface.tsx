import { generatedSessionName } from '../../sessionIdentity';
import { unsavedChangesQuestion, useOysterunConfirmation } from '../../useOysterunConfirmation';
import { OYSTERUN_CHAT_TITLE_STYLE } from '../../OysterunPageTitle';
import { OysterunArrow, OysterunChevron, OysterunSaveButton, OysterunSwitch } from '../../OysterunControls';
import React, { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useBlocker, useNavigate } from 'react-router-dom';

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

const createProfileDirtyState = (): Record<ProfileDraftSection, boolean> => ({
  identity: false,
  tags: false,
  notifications: false,
  website: false,
  telegram: false,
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
  const [telegramBotTokenDirty, setTelegramBotTokenDirty] = useState(false);
  const [telegramAllowedUsers, setTelegramAllowedUsers] = useState('');
  const [telegramAllowedUsersDirty, setTelegramAllowedUsersDirty] = useState(false);
  // P534 (Owner D4 A): unticked by default, like every other folder tick.
  const [telegramPersist, setTelegramPersist] = useState(false);
  const [telegramTestTarget, setTelegramTestTarget] = useState('');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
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
  const dirtyRef = useRef(createProfileDirtyState());
  const mountedRef = useRef(true);
  const refreshRevisionRef = useRef(0);
  const [, setDirtyRevision] = useState(0);
  const markDirty = (section: ProfileDraftSection) => {
    dirtyRef.current[section] = true;
    setDirtyRevision((revision) => revision + 1);
  };

  const applyStatus = useCallback((next: ProfileStatus, reset?: ProfileDraftSection | 'all') => {
    setStatus(next);
    const shouldReset = (section: ProfileDraftSection) =>
      reset === 'all' || reset === section || dirtyRef.current[section] !== true;
    if (shouldReset('identity')) setSessionName(next.session_name ?? '');
    if (shouldReset('tags')) {
      setTags([...(next.tags ?? [])]);
      setTagResetKey((key) => key + 1);
    }
    if (shouldReset('notifications')) {
      setNotificationsEnabled(
        next.notification_settings?.per_session_notification_enabled !== false
      );
      setPersistNotifications(false);
    }
    if (shouldReset('website')) {
      setWebsiteEnabled(next.website?.enabled === true);
      setWebsiteAccess(normalizeWebsiteAccess(next.website?.access));
      setWebsitePassword(next.website?.password ?? '');
    }
    if (shouldReset('telegram')) {
      setTelegramEnabled(next.telegram?.enabled === true);
      setTelegramSendTools(next.telegram?.send_tool_messages === true);
      setTelegramBotToken(next.telegram?.bot_token ?? '');
      setTelegramBotTokenDirty(false);
      setTelegramAllowedUsers(
        next.telegram?.allowed_users_text ?? (next.telegram?.allowed_users ?? []).join(', ')
      );
      setTelegramAllowedUsersDirty(false);
      setTelegramPersist(false);
    }
    if (reset === 'all') dirtyRef.current = createProfileDirtyState();
    else if (reset) dirtyRef.current[reset] = false;
  }, []);

  const refresh = useCallback(
    async (reset?: ProfileDraftSection | 'all') => {
      const revision = ++refreshRevisionRef.current;
      setError('');
      const next = await requestOysterunSessionSurface<ProfileStatus>(profileStatusPath(sessionId));
      if (!mountedRef.current || revision !== refreshRevisionRef.current) return;
      applyStatus(next, reset);
      const params = new URLSearchParams({
        agent_id: next.agent_id,
        agent_folder: next.agent_folder ?? next.cwd ?? '',
        session_id: next.session_id,
        provider: next.provider,
      });
      const nextSkillStatus = await requestOysterunSessionSurface<SkillStatus>(
        `/agent/provider-skill-status?${params.toString()}`
      );
      if (!mountedRef.current || revision !== refreshRevisionRef.current) return;
      setSkillStatus(nextSkillStatus);
    },
    [applyStatus, sessionId]
  );

  useEffect(() => {
    let active = true;
    mountedRef.current = true;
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
    reset?: ProfileDraftSection
  ) => {
    setBusy(name);
    setError('');
    setMessage('');
    try {
      const result = await action();
      await refresh(reset);
      setMessage(result || 'Saved.');
    } catch (cause) {
      setError(oysterunHostPageErrorText(cause));
    } finally {
      setBusy('');
    }
  };

  const saveIdentity = (event: FormEvent) => {
    event.preventDefault();
    const normalized = sessionName.trim();
    const current = (status?.session_name ?? '').trim();
    if (normalized && normalized === current) {
      setSessionName(current);
      dirtyRef.current.identity = false;
      setDirtyRevision((revision) => revision + 1);
      return;
    }
    run(
      'identity',
      async () => {
        if (!normalized) throw new Error('session_name required');
        const result = await requestOysterunSessionSurface<{ session_name?: string }>(
          '/session/rename',
          {
            method: 'POST',
            body: JSON.stringify({ session_id: sessionId, session_name: normalized }),
          }
        );
        return `Renamed session to ${result.session_name ?? normalized}.`;
      },
      'identity'
    ).catch(() => undefined);
  };

  // P401 v2: Save adds text still in the typing field first; text that breaks a rule keeps its
  // red reason and Save stops.
  const saveTags = () => {
    const next = tagCommitRef.current ? tagCommitRef.current() : tags;
    if (next === null) return Promise.resolve();
    return run(
      'tags',
      async () => {
        const orderedTags = normalizeProfileTags(next);
        await requestOysterunSessionSurface('/session/profile-config', {
          method: 'PATCH',
          body: JSON.stringify({ session_id: sessionId, tags: orderedTags }),
        });
        // Saving tags updates the Host's recent list.
        loadRecentTags().catch(() => undefined);
        return 'Saved Session tags.';
      },
      'tags'
    );
  };

  const saveNotifications = () =>
    run(
      'notifications',
      async () => {
        await requestOysterunSessionSurface('/session/profile-config', {
          method: 'PATCH',
          body: JSON.stringify({
            session_id: sessionId,
            notifications_enabled: notificationsEnabled,
            update_config: persistNotifications,
          }),
        });
        return persistNotifications
          ? 'Saved notifications to .oysterun/config.json.'
          : 'Saved notifications for this Session.';
      },
      'notifications'
    );

  useEffect(() => {
    let active = true;
    requestOysterunSessionSurface<{ account?: { bound?: boolean } | null }>(
      '/dev/preferences/account'
    )
      .then((res) => {
        if (!active) return;
        if (typeof res?.account?.bound === 'boolean') {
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

  const saveWebsite = () =>
    run(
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
        if (websiteAccess === 'password' && !websitePassword.trim()) {
          throw new Error('Website Password is required when Website Access is Password.');
        }
        const result = await requestOysterunSessionSurface<{ website?: WebsiteStatus | null }>(
          '/session/profile-config',
          {
            method: 'PATCH',
            body: JSON.stringify({
              session_id: sessionId,
              web_enabled: websiteEnabled,
              web_access: websiteAccess,
              ...(websiteAccess === 'password' ? { web_password: websitePassword.trim() } : {}),
              update_config: true,
            }),
          }
        );
        if (
          result.website?.enabled !== websiteEnabled ||
          normalizeWebsiteAccess(result.website?.access) !== websiteAccess
        ) {
          throw new Error("Couldn't confirm that Website settings were saved. Try again.");
        }
        const savedFolder = (status?.agent_folder || status?.cwd || '').trim().replace(/\/+$/, '');
        const configPath = savedFolder ? `${savedFolder}/.oysterun/config.json` : '.oysterun/config.json';
        return `Saved Website settings to ${configPath}.`;
      },
      'website'
    );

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

  const telegramPayload = () => ({
    telegram_enabled: telegramEnabled,
    telegram_send_tool_messages: telegramSendTools,
    ...(telegramBotTokenDirty ? { telegram_bot_token: telegramBotToken.trim() } : {}),
    ...(telegramAllowedUsersDirty
      ? {
          telegram_allowed_users: parseTelegramAllowedUsers(telegramAllowedUsers),
        }
      : {}),
  });

  const saveTelegram = () =>
    run(
      'telegram',
      async () => {
        if (telegramEnabled) {
          if (!telegramBotToken.trim() && !status?.telegram?.bot_token_configured) {
            throw new Error(
              'Telegram Bot Token is required when Telegram is enabled. Disable Telegram before clearing the token.'
            );
          }
          if (
            parseTelegramAllowedUsers(telegramAllowedUsers).length === 0 &&
            !status?.telegram?.allowed_users_configured
          ) {
            throw new Error(
              'Telegram Allowed Users are required when Telegram is enabled. Disable Telegram before clearing allowed users.'
            );
          }
        }
        const result = await requestOysterunSessionSurface<{ config_mutated?: boolean }>(
          '/session/profile-config',
          {
            method: 'PATCH',
            body: JSON.stringify({
              session_id: sessionId,
              ...telegramPayload(),
              update_config: telegramPersist,
            }),
          }
        );
        return result.config_mutated
          ? 'Saved and updated .oysterun/config.json + local.json.'
          : 'Saved Telegram settings for this running Session.';
      },
      'telegram'
    );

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

  const hasUnsavedChanges = Boolean(
    status &&
      (dirtyRef.current.identity ||
        websiteEnabled !== (status.website?.enabled === true) ||
        websiteAccess !== normalizeWebsiteAccess(status.website?.access) ||
        websitePassword.trim() !== (status.website?.password ?? '').trim() ||
        notificationsEnabled !==
          (status.notification_settings?.per_session_notification_enabled !== false) ||
        persistNotifications ||
        dirtyRef.current.telegram)
  );
  // P534 (Owner D4 A): the shared Save rule, as Notifications already does:
  // enabled only when a value differs from the saved one or the folder tick is set.
  const websiteChanged = Boolean(
    status &&
      (websiteEnabled !== (status.website?.enabled === true) ||
        websiteAccess !== normalizeWebsiteAccess(status.website?.access) ||
        websitePassword.trim() !== (status.website?.password ?? '').trim())
  );
  const telegramChanged = Boolean(
    status &&
      (telegramEnabled !== (status.telegram?.enabled === true) ||
        telegramSendTools !== (status.telegram?.send_tool_messages === true) ||
        telegramBotTokenDirty ||
        telegramAllowedUsersDirty ||
        telegramPersist)
  );
  const blocker = useBlocker(hasUnsavedChanges);
  const profileFields = status?.profile_config?.fields;
  const showProfileField = (field: ProfileConfigField | undefined, fallback: unknown) =>
    field ? field.supported === true : fallback !== undefined && fallback !== null;
  const selectSession = useOysterunSessionSelect();
  const telegramFolderOwnedElsewhere =
    status?.telegram_runtime?.disabled_reason === 'agent_folder_owned_by_another_session';
  const telegramFolderOwnerId = status?.telegram_runtime?.owner_session_id ?? '';
  const telegramFolderOwnerName =
    sessionRows.find((row) => row.session_id === telegramFolderOwnerId)?.session_name ?? '';
  const telegramRuntimeOwnedElsewhere = Boolean(
    status?.telegram_runtime?.disabled_reason === 'agent_folder_owned_by_another_session' ||
      status?.telegram_runtime?.disabled_reason === 'bot_identity_owned_by_another_session'
  );
  const handledBlockerKeyRef = useRef('');
  useEffect(() => {
    if (blocker.state !== 'blocked') {
      handledBlockerKeyRef.current = '';
      return;
    }
    const blockerKey = blocker.location.key;
    if (handledBlockerKeyRef.current === blockerKey) return;
    handledBlockerKeyRef.current = blockerKey;

    void ask(unsavedChangesQuestion).then(leave => { if (leave) blocker.proceed(); else blocker.reset(); });
  }, [blocker]);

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
                        markDirty('identity');
                        setSessionName(event.target.value);
                      }}
                    />
                    <button
                      className="oysterun-generate-name"
                      type="button"
                      onClick={() => {
                        markDirty('identity');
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
                      busy === 'identity' || !sessionName.trim() || sessionName.trim() === (status.session_name ?? '')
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
                        markDirty('tags');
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
                          busy === 'tags' || Boolean(tagValidationError) ||
                          (JSON.stringify(tags) === JSON.stringify(status.tags ?? []) && !tagTyped.trim())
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
                      markDirty('notifications');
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
                      markDirty('notifications');
                      setPersistNotifications(event.target.checked);
                    }}
                  />
                </label>
                <OysterunSaveButton
                  type="button"
                  disabled={busy === 'notifications' || !sessionId || (notificationsEnabled === (status.notification_settings?.per_session_notification_enabled !== false) && !persistNotifications)}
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
                  <ProfileModelSwitchFields sessionId={sessionId} afterFields={runtimeFixedRows} />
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
                      markDirty('website');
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
                      markDirty('website');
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
                        markDirty('website');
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
                      markDirty('telegram');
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
                      markDirty('telegram');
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
                      setTelegramBotTokenDirty(true);
                      markDirty('telegram');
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
                      setTelegramAllowedUsersDirty(true);
                      markDirty('telegram');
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
                      markDirty('telegram');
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
