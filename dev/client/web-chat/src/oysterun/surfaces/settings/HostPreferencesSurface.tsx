import { unsavedChangesQuestion, useOysterunConfirmation } from '../../useOysterunConfirmation';
import { OysterunChevron, OysterunSwitch } from '../../OysterunControls';
import { OysterunInfoButton } from '../../OysterunInfoButton';
import type { ProviderUpdateReport, ProviderUpdateRow } from '../../OysterunProviderUpdates';
import { oysterunRestoreFailureReason } from '../../OysterunRestoreFailureText';
import { oysterunHostActionErrorText, oysterunTranslateUserError } from '../../oysterunUserError';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { OysterunDraftBlockerGuard } from '../../OysterunNavigationBlocker';

import { isOysterunAndroidApp } from '../../device/OysterunDevice';
import { saveOysterunFile } from '../../OysterunSaveFile';
import { managedRelayUsageLines, managedRelayUsageStatus } from './managedRelayUsageText';
import {
  getOysterunTrafficLimitHostUrl,
  isOysterunTrafficLimitError,
  OYSTERUN_TRAFFIC_LIMIT_TEXT,
  OYSTERUN_TRAFFIC_LIMIT_TITLE,
} from '../../oysterunTrafficLimit';
import { TrafficLimitIncreaseLine } from '../../TrafficLimitIncreaseLine';
import { formatOysterunBytes } from '../../formatOysterunBytes';
import { getManagedHostConnectionStatus, subscribeManagedHostConnectionStatus } from '../../../../../connectivity/managed-host-browser.mjs';
import { resolveBrowserNotificationCapability } from '../../../../../notifications/browser-notification-capability.mjs';
import * as OysterunHostClient from '../../OysterunHostClient';
import {
  oysterunHostPageErrorText,
  requestOysterunSessionSurface as requestHostSurface,
  requestOysterunSessionSurfaceDownload as requestHostSurfaceDownload,
} from '../../OysterunHostClient';
import { ManagedCustomAddressField } from './ManagedCustomAddress';
import {
  clearHostPreferencesDraftHandoff,
  clearHostPreferencesDraftHandoffIfReturning,
  consumeHostPreferencesDraftHandoff,
  hasActiveHostPreferencesSubRouteHandoff,
  isHostPreferencesSelfPath,
  storeHostPreferencesDraftHandoff,
  type HostPreferencesSubRouteSource,
} from './hostPreferencesDraftHandoff';
import { HostAccountSection, type HostAccountSummary } from './HostAccountSection';
import {
  AuthorizedDevicesSection,
  HOST_PREFERENCES_AUTHORIZED_DEVICES_SECTION_ID,
} from './AuthorizedDevicesSection';
import { OysterunOverlay } from '../../OysterunOverlay';
import { isNonLoopbackHttpUrl, resolvePhoneReachablePairingUrl } from '../../OysterunZeroTrustAuthHelpers';
import { OysterunSkillsSection, useOysterunSkills } from './OysterunSkillsSection';
import { useMacLoginPreference } from './useMacLoginPreference';
import {
  expireOysterunHostSession,
  classifyOysterunHostRequestAuthRejection,
  isOysterunHostRequestSignInRejected,
  useOysterunHostAuthReconnectState,
} from '../../OysterunHostAuthBoundary';
import {
  describeHostRestartHandoff,
  hasOysterunLifecycleFailure,
  getOysterunUpdatePhase,
  isOysterunBetaInstallAvailable,
  isOysterunUpdateOperationBlocking,
  isOysterunUpdateOperationRunning,
  type OysterunUpdateStatusPayload,
  useHostRestartHandoff,
} from '../../OysterunHostRestartHandoff';
import { subscribeOysterunAutomaticUpdateResult } from '../../OysterunUpdateReminder';
import { useOysterunSettingsResync } from '../../useOysterunSettingsResync';
import { changedOysterunSettingsFields, mergeOysterunSettingsRead } from '../../OysterunSettingsSync';
import { describeOysterunLifecycleOverlay, OysterunLifecycleOverlay } from '../../OysterunLifecycleOverlay';
import { markOysterunLifecycleResultSeen, OYSTERUN_RECOVERY_PROMPT_COPIED, readOysterunLifecycleResult } from '../../OysterunLifecycleResult';
import { showOysterunLifecycleResultNotice } from '../../OysterunLifecycleResultNotice';
import * as OysterunNotificationRuntime from '../../OysterunNotificationRuntime';
import {
  getLastOysterunNativePushReconciliationResult,
  getOysterunNativePushAdapter,
  getOysterunPushReconciliationSnapshot,
  isOysterunCapacitorIOSRuntime,
  isOysterunNativePushRegistered,
  isOysterunNativePushRuntime,
  reconcileOysterunNativePushWithResult,
  sendOysterunNativePushTestNotification,
  subscribeOysterunPushReconciliation,
} from '../../OysterunNotificationRuntime';
import { resolveOysterunShellNotice, showOysterunShellNotice } from '../../OysterunShellNotice';
import { SharedHostFrame } from '../shared/SharedHostFrame';

const UPDATE_MEMORY_HELP_URL = 'https://oysterun.com/getting-started/en/index.html#add-linux-swap';
const MACOS_FINDER_UPDATE_GUIDE_URL = 'https://oysterun.com/guides/update-and-restart/en/index.html#macos-finder-replace';
const MANAGED_RELAY_USAGE_DOC_URL = 'https://oysterun.com/guides/managed-relay-usage/en/index.html';
const OPENAI_API_KEYS_URL = 'https://platform.openai.com/api-keys';
const OYSTERUN_SKILLS_TUTORIAL_URL = 'https://oysterun.com/guides/install-and-use-a-skill/en/index.html#skills-video-walkthrough';
const SELF_HOSTED_GUIDE_URL = 'https://oysterun.com/guides/self-hosted-https-domain/en/index.html#configure-in-oysterun';
const UPDATE_MEMORY_ERROR_PREFIX = 'This machine does not have enough free memory to update Oysterun safely.';

function validateSelfHostedDraftUrls(rawUrl: string, rawSitesUrl: string): {
  valid: boolean;
  error: string;
  normalizedUrl: string | null;
  normalizedSitesUrl: string | null;
} {
  const parseOrigin = (raw: string, label: string): { origin: string | null; error: string } => {
    const trimmed = raw.trim();
    if (!trimmed) return { origin: null, error: '' };
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return { origin: null, error: `${label} must be a valid http:// or https:// URL.` };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { origin: null, error: `${label} must use http:// or https://.` };
    }
    if (parsed.username || parsed.password) {
      return { origin: null, error: `${label} must not include credentials.` };
    }
    if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
      return { origin: null, error: `${label} must be an origin without a path, query, or fragment.` };
    }
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]' || host === '0.0.0.0') {
      return { origin: null, error: `${label} must be a phone-reachable address, not localhost.` };
    }
    return { origin: parsed.origin, error: '' };
  };
  const dash = parseOrigin(rawUrl, 'App URL');
  if (dash.error) return { valid: false, error: dash.error, normalizedUrl: null, normalizedSitesUrl: null };
  const sites = parseOrigin(rawSitesUrl, 'Websites URL');
  if (sites.error) return { valid: false, error: sites.error, normalizedUrl: null, normalizedSitesUrl: null };
  if (sites.origin && !dash.origin) {
    return { valid: false, error: 'Enter an App URL before setting a Websites URL.', normalizedUrl: null, normalizedSitesUrl: null };
  }
  if (dash.origin && sites.origin && dash.origin === sites.origin) {
    return { valid: false, error: 'Websites URL must be a different origin from App URL.', normalizedUrl: null, normalizedSitesUrl: null };
  }
  return { valid: true, error: '', normalizedUrl: dash.origin, normalizedSitesUrl: sites.origin };
}

// The markup, classes, texts and conditions below follow the v1.6.0-beta.32
// Host Preferences page (dev/client/web/src/index.template.html
// HostPreferencesView / renderHostPreferences); React owns state and actions.

type ProviderId = 'claude' | 'codex' | 'xai' | 'agy' | 'opencode';
type ProviderModel = { id: string; label?: string; default_reasoning_effort?: string | null; reasoning_effort_options?: string[] };
type ProviderInstallation = {
  state?: 'installed' | 'not_installed' | 'update_required'; reason?: string | null;
  command_path?: string | null; source?: 'configured' | 'automatic'; version?: string | null;
  minimum_version?: string | null;
};
type Provider = {
  id: ProviderId; label?: string; command_available?: boolean;
  installation?: ProviderInstallation | null;
  // P759: the last automatic command change, shown under the command field.
  command_auto_change?: { previous?: string; current?: string; changed_at?: string; source?: string } | null;
  command_status?: {
    command?: string; source?: string; status?: string; version?: string; version_status?: string;
    minimum_version?: string; supported_version?: boolean; notice?: string;
  } | null;
  default_model?: string | null; model_options?: string[]; models?: ProviderModel[];
  saved_default_model?: string | null; saved_default_model_available?: boolean;
  permission_mode_options?: string[]; approval_policy_options?: string[];
  model_catalog_status?: {
    last_success_at?: string | null; last_attempt_at?: string | null; last_attempt_source?: string | null;
    last_attempt_status?: string | null; last_attempt_reason?: string | null; using_previous_catalog?: boolean;
    next_refresh_at?: string | null; refresh_time_zone?: string | null; error?: string | null;
  } | null;
};
type ProviderCatalog = { loaded: boolean; loading: boolean; error: string; providers: Provider[] };
type ProviderDefaults = { model?: string | null; reasoning_effort?: string | null; permission_mode?: string | null; approval_policy?: string | null };
type DebugField = { key: string; description?: string; type: 'boolean' | 'number' | 'enum'; options?: string[] };
type DebugEntry = {
  key: string; description?: string; impact?: string; restart_needed?: boolean;
  type: 'boolean' | 'number' | 'enum' | 'object'; value?: unknown; options?: string[]; fields?: DebugField[];
};
type UpdatePayload = OysterunUpdateStatusPayload;
type VoiceInput = {
  enabled?: boolean; available?: boolean; can_enable?: boolean; token_configured?: boolean;
  token_validated?: boolean; token_masked?: string | null; sample_expected?: string; model?: string;
};
type VoiceUsageWindow = { total_tokens?: number; estimated_cost_nano_usd?: number; unknown_cost_requests?: number };
type VoiceUsage = { generated_at?: string; windows?: Record<string, VoiceUsageWindow | undefined> };
type DesiredRestoreSession = {
  session_id?: string; session_name?: string; provider?: string; agent_folder?: string;
  state?: string; reason?: string | null; oom_confirmed?: boolean; is_live?: boolean;
};
type SelfHostedPhoneNotifications = {
  ios_registered?: boolean;
  android_registered?: boolean;
  ios_count?: number;
  android_count?: number;
  cloud_available?: boolean;
  cloud_reachable?: boolean;
  update_required?: boolean;
  sync_error?: boolean;
};
type PushTargetItem = {
  installation_id: string;
  platform: string;
  display_label: string;
  short_code?: string | null;
  enabled: boolean;
  target_policy_version: number;
  registered: boolean;
  permission_state?: string | null;
  active_grant_sources?: string[];
  updated_at?: string | null;
};
type PushTargetsApiResponse = {
  contract_version?: string;
  status?: 'ready' | 'update_required' | 'unavailable' | 'unconfigured' | string;
  cloud_configured?: boolean;
  cloud_reachable?: boolean;
  update_required?: boolean;
  sync_error?: boolean;
  cloud_stage?: string | null;
  host_id?: string | null;
  registration_epoch?: string | null;
  policy_revision?: number | null;
  rollout_mode?: string | null;
  targets?: PushTargetItem[];
  pending_patch_ids?: string[];
  uncertain_ids?: string[];
  pending_revoke_ids?: string[];
  reason?: string | null;
  error?: string | null;
};
type PushTargetPatchResponse = {
  contract_version?: string;
  registration_epoch?: string;
  policy_revision?: number;
  rollout_mode?: string;
  target?: PushTargetItem;
};
type PushTargetMode = 'loading' | 'ready' | 'update_required' | 'unavailable';

function createPushOperationUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
type SelfHostedPreferencesState = {
  self_hosted_enabled?: boolean;
  self_hosted_configured?: boolean;
  self_hosted_url?: string | null;
  self_hosted_sites_url?: string | null;
  self_hosted_agent_url_preference?: 'self_hosted' | 'managed_tunnel';
  self_hosted_qr_target_preference?: 'self_hosted' | 'managed_tunnel';
  local_port?: number;
  site_port?: number;
  verified?: boolean;
  last_verified?: {
    ok?: boolean;
    verified_at?: string | null;
    summary?: string | null;
  } | null;
  last_verification?: {
    ok?: boolean;
    verified_at?: string | null;
    summary?: string | null;
  } | null;
  phone_notifications?: SelfHostedPhoneNotifications | null;
};
type Preferences = {
  platform?: string; install_source?: string; login_start_supported?: boolean;
  display_name?: string; local_url?: string; managed_endpoint?: string;
  host_address?: string; custom_host_url?: string; self_hosted_dashboard_url?: string | null;
  self_hosted?: SelfHostedPreferencesState | null;
  website_sharing_available?: boolean;
  managed_tunnel_enabled?: boolean; remote_access_setup_completed_once?: boolean; remote_runtime_enabled?: boolean;
  remote_state?: string | null;
  managed_tunnel_status?: string; managed_tunnel_status_reason?: string; managed_tunnel_status_detail?: string;
  managed_tunnel_quota?: {
    state?: string; relay_egress_bytes?: number; monthly_limit_bytes?: number;
    percent_used?: number; period_start?: string; error?: string;
    // P746: the two monthly limits (a Cloud before P746 reports only the fields above).
    oysterun?: { counted_bytes?: number; limit_bytes?: number; percent_used?: number; state?: string } | null;
    site?: { counted_bytes?: number; limit_bytes?: number; percent_used?: number; state?: string } | null;
  } | null;
  account?: HostAccountSummary | null;
  host_restart_supported?: boolean; folder_access_settings_supported?: boolean;
  debug_host_preferences_full_disk_access_block_enabled?: boolean; debug_notification_diagnostics_ui_enabled?: boolean;
  debug_host_preferences_beta_update_enabled?: boolean;
  default_browse_path?: string; resolved_default_browse_path?: string; config_path?: string;
  claude_command?: string; codex_command?: string; grok_command?: string; agy_command?: string; opencode_command?: string;
  notification_sound_web_enabled?: boolean; notification_sound_app_enabled?: boolean;
  restore_previous_sessions_after_restart?: boolean; daily_telemetry_enabled?: boolean;
  daily_telemetry_consent_recorded_at?: string | null;
  daily_telemetry?: {
    enabled?: boolean;
    delivery_ready?: boolean;
    delivery_blocked_reason?: string | null;
    last_completed_report_date?: string | null;
    last_sent_at?: string | null;
    send_error?: string | null;
  } | null;
  desired_open_restore?: { running?: boolean; live_count?: number; sessions?: DesiredRestoreSession[] } | null;
  ios_push?: { config?: { enabled?: boolean; error?: string | null } | null } | null;
  voice_input?: VoiceInput;
  session_defaults?: {
    default_provider?: string; interface_type?: string; notifications?: { enabled?: boolean };
    claude?: ProviderDefaults; codex?: ProviderDefaults; xai?: ProviderDefaults; agy?: ProviderDefaults; opencode?: ProviderDefaults;
  };
  provider_permission?: { debug_mode_dropdown_enable?: boolean; debugModeDropdownEnable?: boolean };
  debug_options?: { enabled?: boolean; entries?: DebugEntry[] }; update?: UpdatePayload;
};
type Draft = {
  displayName: string; defaultBrowsePath: string; notificationSoundWebEnabled: boolean;
  notificationSoundAppEnabled: boolean; restorePreviousSessionsAfterRestart: boolean;
  dailyTelemetryEnabled: boolean; voiceInputEnabled: boolean; defaultNotificationsEnabled: boolean;
  claudeCommand: string; codexCommand: string; xaiCommand: string; agyCommand: string; opencodeCommand: string;
  defaultProvider: ProviderId; interfaceType: string;
  policiesEditable: boolean;
  claudePermissionMode: string;
  codexApprovalPolicy: string;
  xaiApprovalPolicy: string;
};
type LoginQr = {
  qr_svg_data_uri?: string;
  qr_payload?: unknown;
  qr_payload_compact_text?: string;
  qr_payload_compact?: unknown;
  host_url?: string;
  target_kind?: string;
  enrollment_id?: string;
  allow_device_key?: boolean;
  expires_at?: string;
};
const isProviderRowUpdatable = (row?: ProviderUpdateRow | null): boolean =>
  Boolean(row && row.latest && ['available', 'busy', 'skipped'].includes(row.status));
const isProviderRowManual = (row?: ProviderUpdateRow | null): boolean =>
  Boolean(row && row.status === 'report_only' && row.latest && row.manual?.prompt);
const formatProviderUpdateOutcome = (
  row?: ProviderUpdateRow | null
): { text: string; tone: 'success' | 'error' } | null => {
  if (!row) return null;
  if (row.status === 'updated') {
    return { text: `Updated to ${row.latest || row.installed || 'latest version'} today.`, tone: 'success' };
  }
  if (row.status === 'restored') {
    return { text: `Update failed. Restored ${row.installed || 'previous version'}.`, tone: 'error' };
  }
  if (row.status === 'restore_failed') {
    return { text: 'Could not verify the original version.', tone: 'error' };
  }
  if (row.status === 'changed') {
    return { text: 'Installation or available version changed.', tone: 'error' };
  }
  if (row.status === 'incomplete') {
    return { text: 'Update incomplete.', tone: 'error' };
  }
  return null;
};
type ManagedDiagnostics = {
  schema: string; recorded_at: string; managed_endpoint: string | null;
  browser: Record<string, unknown>; host: Record<string, unknown> | null;
};

const UNSAVED_MESSAGE = 'Unsaved changes\n\nYou have unsaved changes. If you leave this page, your changes will be lost.\n\nStay on Page / Leave without Saving';
const FOLDER_PICKER_ROUTE = /^\/app\/folder-picker\/?$/;
const VOICE_INPUT_USAGE_ROUTE = /^\/app\/host-preferences\/voice-input-usage\/?$/;
const PROVIDER_ORDER: ProviderId[] = ['claude', 'codex', 'xai', 'agy', 'opencode'];
const VOICE_INPUT_MINIMUM_NATIVE_APP_VERSION = '1.6.0';
const NOTIFICATION_ICON_PATH = '/static/favicons/oysterun_logo_v5.PNG';
const clean = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const errorText = oysterunHostPageErrorText;
// beta.32 handleHostPreferencesAuthFailure: every Host Preferences request whose dashboard
// sign-in is rejected signs out with the expired-session notice (P481: once the Host confirms it).
const signOutOnAuthRejection = async (reason: unknown): Promise<never> => {
  if (await isOysterunHostRequestSignInRejected(reason)) expireOysterunHostSession();
  throw reason;
};
// P793: a request refused for an earlier sign-in while the current one is valid (another tab signed in again) is
// sent once more instead of showing "Authentication required".
const requestOysterunSessionSurface = <T = unknown,>(path: string, init?: RequestInit): Promise<T> =>
  requestHostSurface<T>(path, init).catch(async (reason: unknown) => {
    const outcome = await classifyOysterunHostRequestAuthRejection(reason);
    if (outcome === 'stale_sign_in') return requestHostSurface<T>(path, init).catch(signOutOnAuthRejection);
    if (outcome === 'signed_out') expireOysterunHostSession();
    throw reason;
  });
const requestOysterunSessionSurfaceDownload = (...args: Parameters<typeof requestHostSurfaceDownload>) =>
  requestHostSurfaceDownload(...args).catch(signOutOnAuthRejection);
const formatBytes = formatOysterunBytes;
const permissionLabel = (value: string): string => ({
  bypassPermissions: 'Approve everything', default: 'Ask when needed', plan: 'Plan only (read-only)',
  acceptEdits: 'Auto-approve file edits',
}[value] || 'Reported by runtime');
const providerFallbackLabel = (id: ProviderId): string => (id === 'codex' ? 'Codex' : id === 'xai' ? 'Grok' : id === 'agy' ? 'Antigravity' : id === 'opencode' ? 'OpenCode' : 'Claude');

// The Host injects its fresh-Session defaults into the app document (server.mjs
// serveWebChatAppDocument); beta.32 read the same payload.
type HostSessionDefaults = {
  claude: { model: string; reasoningEffort: string; permissionMode: string };
  codex: { model: string; reasoningEffort: string; approvalPolicy: string };
  xai: { model: string; reasoningEffort: string; approvalPolicy: string };
  // P423: agy always runs with full permission; it has no permission default.
  agy: { model: string; reasoningEffort: string };
  // P486: OpenCode always runs with full permission; it has no permission default.
  opencode: { model: string; reasoningEffort: string };
};
let hostSessionDefaultsCache: HostSessionDefaults | null = null;
const hostSessionDefaults = (): HostSessionDefaults => {
  if (hostSessionDefaultsCache) return hostSessionDefaultsCache;
  const script = document.getElementById('host-default-session-defaults-json');
  if (!script) throw new Error('Missing host default session defaults payload');
  const parsed = JSON.parse(script.textContent || '');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid host default session defaults payload');
  }
  hostSessionDefaultsCache = {
    claude: { model: parsed.claude.model, reasoningEffort: parsed.claude.reasoning_effort, permissionMode: parsed.claude.permission_mode },
    codex: { model: parsed.codex.model, reasoningEffort: parsed.codex.reasoning_effort, approvalPolicy: parsed.codex.approval_policy },
    xai: { model: parsed.xai?.model || '', reasoningEffort: parsed.xai?.reasoning_effort || '', approvalPolicy: parsed.xai?.approval_policy || 'always-approve' },
    agy: { model: parsed.agy?.model || '', reasoningEffort: parsed.agy?.reasoning_effort || '' },
    opencode: { model: parsed.opencode?.model || '', reasoningEffort: parsed.opencode?.reasoning_effort || '' },
  };
  return hostSessionDefaultsCache;
};
const policiesEditableIn = (data: Preferences | null): boolean =>
  data?.provider_permission?.debug_mode_dropdown_enable === true || data?.provider_permission?.debugModeDropdownEnable === true;

const formatProviderRefreshStatus = (provider?: Provider): string => {
  const status = provider?.model_catalog_status;
  if (!status) return '';
  const formatTime = (value?: string | null, timeZone?: string | null) => value
    ? new Date(value).toLocaleString(undefined, timeZone ? { timeZone } : undefined)
    : 'Not yet';
  const source = status.last_attempt_source === 'background' ? 'Background' : status.last_attempt_source ? 'Manual' : '';
  const lines = [
    `Last successful refresh: ${formatTime(status.last_success_at)}`,
    status.last_attempt_at
      ? `Latest attempt: ${source} ${status.last_attempt_status || 'unknown'} · ${formatTime(status.last_attempt_at)}`
      : 'No refresh attempt recorded.',
  ];
  if (status.last_attempt_reason) lines.push(`Reason: ${status.last_attempt_reason === 'provider_unavailable' ? 'Provider command is unavailable.' : status.last_attempt_reason}`);
  if (status.using_previous_catalog) lines.push('Still using the previous model list.');
  lines.push(status.next_refresh_at
    ? `Next background refresh: ${formatTime(status.next_refresh_at, status.refresh_time_zone)} (Host time${status.refresh_time_zone ? ` · ${status.refresh_time_zone}` : ''})`
    : 'Next background refresh: not scheduled.');
  return lines.join('\n');
};
const formatUpdateCheckedAt = (update: UpdatePayload | null): string => {
  const checkedAt = update?.checked_at || '';
  if (!checkedAt) return 'Last checked: --';
  const source = update?.source === 'automatic' ? 'automatic' : 'manual';
  const date = new Date(checkedAt);
  const time = Number.isNaN(date.getTime())
    ? checkedAt
    : date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return `Last checked ${source}: ${time}`;
};
const formatUsageTokens = (value: unknown): string => {
  const normalized = Number(value);
  return Number.isFinite(normalized) ? Math.max(0, Math.round(normalized)).toLocaleString('en-US') : '0';
};
const formatUsageCost = (value: unknown): string => {
  const normalized = Number(value);
  return `US$${(Number.isFinite(normalized) ? Math.max(0, normalized) / 1_000_000_000 : 0).toFixed(6)}`;
};
const formatUsageSummary = (label: string, stats?: VoiceUsageWindow): string => {
  if (!stats) return `${label}: No usage data.`;
  const unknown = Number(stats.unknown_cost_requests || 0);
  return `${label}: ${formatUsageTokens(stats.total_tokens)} tokens used · Estimated cost: ${formatUsageCost(stats.estimated_cost_nano_usd)}${
    unknown > 0 ? ` · ${unknown.toLocaleString('en-US')} request${unknown === 1 ? '' : 's'} not included` : ''}`;
};
const isVersionBefore = (value: string, minimum: string): boolean => {
  const parse = (input: string) => {
    const match = String(input || '').trim().match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/);
    return match ? [Number(match[1]), Number(match[2] || '0'), Number(match[3] || '0')] : null;
  };
  const version = parse(value); const required = parse(minimum);
  if (!version || !required) return false;
  for (let index = 0; index < required.length; index += 1) {
    if (version[index] < required[index]) return true;
    if (version[index] > required[index]) return false;
  }
  return false;
};

// Provider catalog selection (beta.32 getNormalizedProvider*Selection).
const catalogPending = (catalog: ProviderCatalog) => !catalog.loaded && !catalog.error;
const catalogFailed = (catalog: ProviderCatalog) => !catalog.loaded && Boolean(catalog.error);
const findProvider = (catalog: ProviderCatalog, id: ProviderId) => catalog.providers.find((entry) => entry.id === id);
const providerLabel = (catalog: ProviderCatalog, id: ProviderId) => clean(findProvider(catalog, id)?.label) || providerFallbackLabel(id);
const providerAvailable = (catalog: ProviderCatalog, id: ProviderId) => {
  const provider = findProvider(catalog, id);
  return provider?.installation
    ? provider.installation.state === 'installed'
    : provider?.command_available === true;
};
const modelOptionsOf = (provider?: Provider): string[] => {
  const ids = (provider?.models || []).map((entry) => entry.id);
  return (ids.length ? ids : provider?.model_options || []).filter((entry) => typeof entry === 'string' && entry.trim());
};
const modelEntryOf = (provider: Provider | undefined, modelId: string): ProviderModel | null => {
  if (!modelId.trim() && provider?.id === 'opencode') return null;
  const models = provider?.models || [];
  return models.find((entry) => entry.id === modelId.trim())
    || models.find((entry) => entry.id === provider?.default_model)
    || models[0] || null;
};
const pick = (options: string[], requested: string, fallback: string, last: string): string => {
  if (!options.length) return '';
  if (requested.trim() && options.includes(requested.trim())) return requested.trim();
  if (fallback.trim() && options.includes(fallback.trim())) return fallback.trim();
  return options.includes(last) ? last : options[0];
};
const modelSelection = (provider: Provider | undefined, requested: string, fallback: string) => {
  const options = modelOptionsOf(provider);
  const trimmed = requested.trim();
  const selectedValue = !options.length ? ''
    : trimmed && options.includes(trimmed) ? trimmed
    : !trimmed && fallback && options.includes(fallback) ? fallback
    : options.includes(provider?.default_model || '') ? String(provider?.default_model)
    // P486 (Owner A, 2026-11-13): no first-listed OpenCode model is shown as the default.
    : provider?.id === 'opencode' ? '' : options[0];
  return { options, selectedValue };
};
const effortSelection = (provider: Provider | undefined, modelId: string, requested: string, fallback: string) => {
  const entry = modelEntryOf(provider, modelId);
  const options = (entry?.reasoning_effort_options || []).filter((value) => typeof value === 'string' && value.trim());
  return { options, selectedValue: pick(options, requested, fallback, clean(entry?.default_reasoning_effort)) };
};
const runtimeSelection = (provider: Provider | undefined, id: ProviderId, draft: Draft) => {
  const defaults = hostSessionDefaults()[id];
  const requestedModel = String(draft[`${id}Model` as keyof Draft] || '');
  const requestedEffort = String(draft[`${id}ReasoningEffort` as keyof Draft] || '');
  const model = modelSelection(provider, requestedModel, defaults.model);
  const effort = effortSelection(
    provider,
    model.selectedValue,
    model.selectedValue === requestedModel ? requestedEffort : '',
    model.selectedValue === defaults.model ? defaults.reasoningEffort : ''
  );
  return { model, effort };
};
const policySelection = (provider: Provider | undefined, id: Exclude<ProviderId, 'agy' | 'opencode'>, requested: string, editable: boolean) => {
  const defaults = hostSessionDefaults();
  const fixedValue = id === 'claude' ? defaults.claude.permissionMode : defaults[id].approvalPolicy;
  if (!editable) return { options: [fixedValue], selectedValue: fixedValue };
  const allowed = id === 'claude' ? null : id === 'xai' ? ['always-approve', 'default'] : ['on-request', 'never'];
  const catalogOptions = (id === 'claude' ? provider?.permission_mode_options || [] : provider?.approval_policy_options || [])
    .filter((option) => !allowed || allowed.includes(option));
  const fallbackOptions = [...new Set([requested, fixedValue, ...(id === 'claude' ? ['default', 'plan', 'acceptEdits', 'bypassPermissions'] : allowed || [])])]
    .filter((option) => option && (!allowed || allowed.includes(option)));
  const options = catalogOptions.length ? catalogOptions : fallbackOptions;
  return { options, selectedValue: pick(options, requested, fixedValue, options[0]) };
};
const describeAvailability = (catalog: ProviderCatalog, id: ProviderId): string => {
  const name = providerLabel(catalog, id);
  if (catalogPending(catalog)) return `Checking ${name}…`;
  if (catalogFailed(catalog)) return `Could not check ${name}. Reopen this page to check again.`;
  const provider = findProvider(catalog, id);
  const installation = provider?.installation;
  if (installation?.state === 'installed') {
    return `Installed: version ${installation.version || 'unknown'} · ${installation.command_path || 'resolved command'} (${installation.source === 'configured' ? 'set here' : 'found automatically'})`;
  }
  if (installation?.state === 'update_required' && id === 'agy') {
    // P541: an Antigravity CLI older than Oysterun's minimum (1.5.1).
    return `Update required: the Antigravity CLI (agy) ${installation.version || 'installed version'} at ${installation.command_path || 'the resolved command'} is too old for Oysterun. Update it to ${installation.minimum_version} or newer, then reopen this page.`;
  }
  if (installation?.state === 'update_required') {
    return `Update required: Grok ${installation.version || 'installed version'} is installed at ${installation.command_path || 'the resolved command'}, but Oysterun needs ${installation.minimum_version || '1.0.25'} or newer. Update the official Grok CLI, then reopen this page.`;
  }
  if (installation?.reason === 'invalid_configured_path')
    return `Not installed. No ${name} command was found at this path.`;
  if (installation?.reason === 'detection_timed_out')
    return `Not installed. ${name} did not answer its version check within 5 seconds.`;
  if (installation?.reason === 'version_check_failed')
    return `Not installed. ${name} did not complete its version check.`;
  if (installation?.reason === 'explicitly_disabled')
    return `Not installed. ${name} is disabled.`;
  if (installation?.reason === 'not_found')
    return 'Not installed.';
  const status = provider?.command_status;
  if (provider?.command_available === true) {
    return `Available on this Host${status?.source ? ` (${status.source})` : ''}: ${status?.command || 'resolved executable'}.`;
  }
  if (status?.status === 'invalid_configured_path') return `Configured path is invalid: ${status.command}.`;
  if (status?.status === 'explicitly_disabled') return `${providerLabel(catalog, id)} is explicitly disabled on this Host.`;
  if (id === 'xai' && status?.version_status === 'update_required') {
    return `Update required: ${status.notice || `Grok ${status.version || 'installed version'} is unsupported. Update the official Grok CLI to ${status.minimum_version || '1.0.25'} or newer, then retry.`}`;
  }
  if (id === 'xai' && status?.supported_version === false) {
    return status.notice || 'The official Grok CLI version could not be verified, so Oysterun will not start this provider.';
  }
  return `Official ${providerLabel(catalog, id)} command was not found in the bounded discovery paths.`;
};

const defaultDraft = (): Draft => ({
  displayName: '', defaultBrowsePath: '', notificationSoundWebEnabled: true,
  notificationSoundAppEnabled: true, restorePreviousSessionsAfterRestart: true,
  dailyTelemetryEnabled: false, voiceInputEnabled: false, defaultNotificationsEnabled: true,
  claudeCommand: '', codexCommand: '', xaiCommand: '', agyCommand: '', opencodeCommand: '',
  defaultProvider: 'claude', interfaceType: 'coding',
  policiesEditable: false,
  claudePermissionMode: 'default',
  codexApprovalPolicy: 'on-request',
  xaiApprovalPolicy: 'always-approve',
});
const draftFromPreferences = (data: Preferences): Draft => {
  const defaults = data.session_defaults || {};
  const host = hostSessionDefaults();
  const editable = policiesEditableIn(data);
  return {
    ...defaultDraft(), displayName: data.display_name || '',
    defaultBrowsePath: data.default_browse_path || '',
    notificationSoundWebEnabled: data.notification_sound_web_enabled !== false,
    notificationSoundAppEnabled: data.notification_sound_app_enabled !== false,
    restorePreviousSessionsAfterRestart: data.restore_previous_sessions_after_restart !== false,
    dailyTelemetryEnabled: data.daily_telemetry_enabled === true, voiceInputEnabled: data.voice_input?.enabled === true,
    defaultNotificationsEnabled: defaults.notifications?.enabled !== false,
    claudeCommand: data.claude_command || '', codexCommand: data.codex_command || '', xaiCommand: data.grok_command || '',
    agyCommand: data.agy_command || '', opencodeCommand: data.opencode_command || '',
    defaultProvider: ['claude', 'codex', 'xai', 'agy', 'opencode'].includes(defaults.default_provider || '') ? defaults.default_provider as Draft['defaultProvider'] : 'claude',
    interfaceType: defaults.interface_type || 'coding',
    policiesEditable: editable,
    claudePermissionMode: editable ? defaults.claude?.permission_mode || host.claude.permissionMode : host.claude.permissionMode,
    codexApprovalPolicy: editable ? defaults.codex?.approval_policy || host.codex.approvalPolicy : host.codex.approvalPolicy,
    xaiApprovalPolicy: editable ? defaults.xai?.approval_policy || host.xai.approvalPolicy : host.xai.approvalPolicy,
  };
};
const serializeDraft = (draft: Draft) => ({
  display_name: draft.displayName.trim() || null, default_browse_path: draft.defaultBrowsePath.trim(),
  notification_sound_web_enabled: draft.notificationSoundWebEnabled,
  notification_sound_app_enabled: draft.notificationSoundAppEnabled,
  restore_previous_sessions_after_restart: draft.restorePreviousSessionsAfterRestart,
  daily_telemetry_enabled: draft.dailyTelemetryEnabled,
  claude_command: draft.claudeCommand.trim() || null, codex_command: draft.codexCommand.trim() || null,
  grok_command: draft.xaiCommand.trim() || null, agy_command: draft.agyCommand.trim() || null,
  opencode_command: draft.opencodeCommand.trim() || null, voice_input: { enabled: draft.voiceInputEnabled, token_action: 'retain' },
  // P812 (Owner Option A): Host Preferences no longer writes per-provider default model or
  // reasoning_effort; permission/approval policy fields are only written in Debug mode.
  session_defaults: {
    default_provider: draft.defaultProvider, interface_type: draft.interfaceType,
    notifications: { enabled: draft.defaultNotificationsEnabled },
    ...(draft.policiesEditable
      ? {
          claude: { permission_mode: draft.claudePermissionMode },
          codex: { approval_policy: draft.codexApprovalPolicy },
          xai: { approval_policy: draft.xaiApprovalPolicy },
        }
      : {}),
  },
});

// P506 G7: a save sends only what the user changed since the page last read the
// Host (the Host keeps every key left out), so a change made elsewhere is kept.
// session_defaults and its provider and notification blocks are compared per key.
const NESTED_PREFERENCES = new Set(['session_defaults']);
const serializeChangedDraft = (draft: Draft, baseline: Draft | null) =>
  baseline
    ? changedOysterunSettingsFields(serializeDraft(draft), serializeDraft(baseline), NESTED_PREFERENCES)
    : serializeDraft(draft);

const draftEditedDelta = (draft: Draft, baseline: Draft | null): Partial<Draft> => {
  if (!baseline) return {};
  const delta: Partial<Draft> = {};
  const normalizedDraft = serializeDraft(draft);
  const normalizedBase = serializeDraft(baseline);
  const compareText = (a: string, b: string) => a.trim() !== b.trim();
  if (compareText(draft.displayName, baseline.displayName)) delta.displayName = draft.displayName;
  if (compareText(draft.defaultBrowsePath, baseline.defaultBrowsePath)) delta.defaultBrowsePath = draft.defaultBrowsePath;
  if (draft.notificationSoundWebEnabled !== baseline.notificationSoundWebEnabled) delta.notificationSoundWebEnabled = draft.notificationSoundWebEnabled;
  if (draft.notificationSoundAppEnabled !== baseline.notificationSoundAppEnabled) delta.notificationSoundAppEnabled = draft.notificationSoundAppEnabled;
  if (draft.restorePreviousSessionsAfterRestart !== baseline.restorePreviousSessionsAfterRestart) delta.restorePreviousSessionsAfterRestart = draft.restorePreviousSessionsAfterRestart;
  if (draft.dailyTelemetryEnabled !== baseline.dailyTelemetryEnabled) delta.dailyTelemetryEnabled = draft.dailyTelemetryEnabled;
  if (draft.voiceInputEnabled !== baseline.voiceInputEnabled) delta.voiceInputEnabled = draft.voiceInputEnabled;
  if (draft.defaultNotificationsEnabled !== baseline.defaultNotificationsEnabled) delta.defaultNotificationsEnabled = draft.defaultNotificationsEnabled;
  if (compareText(draft.claudeCommand, baseline.claudeCommand)) delta.claudeCommand = draft.claudeCommand;
  if (compareText(draft.codexCommand, baseline.codexCommand)) delta.codexCommand = draft.codexCommand;
  if (compareText(draft.xaiCommand, baseline.xaiCommand)) delta.xaiCommand = draft.xaiCommand;
  if (compareText(draft.agyCommand, baseline.agyCommand)) delta.agyCommand = draft.agyCommand;
  if (compareText(draft.opencodeCommand, baseline.opencodeCommand)) delta.opencodeCommand = draft.opencodeCommand;
  if (draft.defaultProvider !== baseline.defaultProvider) delta.defaultProvider = draft.defaultProvider;
  if (draft.policiesEditable && normalizedDraft.session_defaults.claude?.permission_mode !== normalizedBase.session_defaults.claude?.permission_mode) {
    delta.claudePermissionMode = draft.claudePermissionMode;
  }
  if (draft.policiesEditable && normalizedDraft.session_defaults.codex?.approval_policy !== normalizedBase.session_defaults.codex?.approval_policy) {
    delta.codexApprovalPolicy = draft.codexApprovalPolicy;
  }
  if (draft.policiesEditable && normalizedDraft.session_defaults.xai?.approval_policy !== normalizedBase.session_defaults.xai?.approval_policy) {
    delta.xaiApprovalPolicy = draft.xaiApprovalPolicy;
  }
  return delta;
};

const pruneEqualDebugDraft = (
  staged: Record<string, unknown>,
  entries?: DebugEntry[]
): Record<string, unknown> => {
  if (!Object.keys(staged).length) return {};
  if (!entries || !entries.length) return { ...staged };
  const entryByKey = new Map(entries.map((entry) => [entry.key, entry]));
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(staged)) {
    const entry = entryByKey.get(key);
    if (!entry) {
      next[key] = value;
      continue;
    }
    if (entry.type === 'object' && value && typeof value === 'object' && !Array.isArray(value)) {
      const savedObj = (entry.value as Record<string, unknown> | undefined) || {};
      const keptFields: Record<string, unknown> = {};
      for (const [subKey, subVal] of Object.entries(value as Record<string, unknown>)) {
        if (subVal !== savedObj[subKey]) keptFields[subKey] = subVal;
      }
      if (Object.keys(keptFields).length) next[key] = keptFields;
    } else if (value !== entry.value) {
      next[key] = value;
    }
  }
  return next;
};

const applyConfirmedDebugDraftToPreferences = (
  prev: Preferences | null,
  submitted: Record<string, unknown>
): Preferences | null => {
  if (!prev || !prev.debug_options?.entries || !Object.keys(submitted).length) return prev;
  const nextEntries = prev.debug_options.entries.map((entry) => {
    if (!Object.prototype.hasOwnProperty.call(submitted, entry.key)) return entry;
    const patchVal = submitted[entry.key];
    if (entry.type === 'object' && patchVal && typeof patchVal === 'object' && !Array.isArray(patchVal)) {
      return {
        ...entry,
        value: {
          ...((entry.value as Record<string, unknown> | undefined) || {}),
          ...(patchVal as Record<string, unknown>),
        },
      };
    }
    return { ...entry, value: patchVal };
  });
  return {
    ...prev,
    debug_options: {
      ...prev.debug_options,
      entries: nextEntries,
    },
  };
};

const reconcileDebugDraftAfterSave = (
  current: Record<string, unknown>,
  submitted: Record<string, unknown>
): Record<string, unknown> => {
  const next: Record<string, unknown> = {};
  for (const [key, curVal] of Object.entries(current)) {
    if (!Object.prototype.hasOwnProperty.call(submitted, key)) {
      next[key] = curVal;
      continue;
    }
    const subVal = submitted[key];
    if (
      curVal &&
      typeof curVal === 'object' &&
      !Array.isArray(curVal) &&
      subVal &&
      typeof subVal === 'object' &&
      !Array.isArray(subVal)
    ) {
      const remaining: Record<string, unknown> = {};
      for (const [subKey, fieldCur] of Object.entries(curVal as Record<string, unknown>)) {
        if (
          !Object.prototype.hasOwnProperty.call(subVal, subKey) ||
          fieldCur !== (subVal as Record<string, unknown>)[subKey]
        ) {
          remaining[subKey] = fieldCur;
        }
      }
      if (Object.keys(remaining).length) next[key] = remaining;
    } else if (curVal !== subVal) {
      next[key] = curVal;
    }
  }
  return next;
};

function Field({ label, children, full = false, labelId, valueId, hidden = false, valueClass = '' }: {
  label: React.ReactNode; children: React.ReactNode; full?: boolean; labelId?: string; valueId?: string; hidden?: boolean; valueClass?: string;
}) {
  return <>
    <div id={labelId} className={`kv-label${full ? ' settings-row-full-label' : ''}${hidden ? ' hidden' : ''}`}>{label}</div>
    <div id={valueId} className={`kv-value${full ? ' settings-row-full-value' : ''}${valueClass ? ` ${valueClass}` : ''}${hidden ? ' hidden' : ''}`}>{children}</div>
  </>;
}
const HOST_PREFERENCES_UPDATE_SECTION_ID = 'host-preferences-update-section';
const HOST_PREFERENCES_ACCOUNT_SECTION_ID = 'host-preferences-account-section';
const HOST_PREFERENCES_SKILLS_SECTION_ID = 'host-oysterun-skills-section';

export type HostPreferencesTocGroup = 'host-management' | 'advanced-ai';

export type HostPreferencesTocItem = {
  id: string;
  label: string;
  group: HostPreferencesTocGroup;
  sub?: boolean;
  conditional?: 'folder-access' | 'debug-options';
  tag?: string;
};

export function buildHostPreferencesTocItems(options: {
  folderAccessVisible: boolean;
  debugOptionsVisible: boolean;
}): HostPreferencesTocItem[] {
  const items: HostPreferencesTocItem[] = [
    { id: 'host-preferences-connection-section', label: 'Connection', group: 'host-management' },
    { id: HOST_PREFERENCES_AUTHORIZED_DEVICES_SECTION_ID, label: 'Authorized Devices', group: 'host-management', sub: true },
    { id: 'host-preferences-local-section', label: 'Local Access', group: 'host-management', sub: true },
    { id: 'host-preferences-remote-section', label: 'Remote Access', group: 'host-management', sub: true },
    { id: 'host-preferences-pairing-qr-section', label: 'Pairing QR code', group: 'host-management', sub: true },
  ];
  if (options.folderAccessVisible) {
    items.push({
      id: 'host-folder-access-card',
      label: 'macOS Folder Permissions',
      group: 'host-management',
      conditional: 'folder-access',
      tag: 'macOS',
    });
  }
  items.push(
    { id: 'host-preferences-identity-section', label: 'Host Settings', group: 'host-management' },
    { id: HOST_PREFERENCES_UPDATE_SECTION_ID, label: 'Update', group: 'host-management' },
    { id: 'host-notification-card', label: 'Notification', group: 'host-management' },
    { id: 'host-preferences-voice-input-section', label: 'Voice Input', group: 'advanced-ai' },
    { id: HOST_PREFERENCES_SKILLS_SECTION_ID, label: 'Oysterun Skills', group: 'advanced-ai' },
    { id: 'host-preferences-workspace-restore-section', label: 'Session Workspace Restore', group: 'advanced-ai' },
    { id: 'host-preferences-telemetry-section', label: 'Help improve Oysterun?', group: 'advanced-ai' },
    { id: 'host-preferences-session-defaults-section', label: 'Session Defaults', group: 'advanced-ai' },
    { id: 'host-preferences-provider-claude-section', label: 'Claude', group: 'advanced-ai', sub: true },
    { id: 'host-preferences-provider-codex-section', label: 'Codex', group: 'advanced-ai', sub: true },
    { id: 'host-preferences-provider-xai-section', label: 'Grok', group: 'advanced-ai', sub: true },
    { id: 'host-preferences-provider-agy-section', label: 'Antigravity', group: 'advanced-ai', sub: true },
    { id: 'host-preferences-provider-opencode-section', label: 'OpenCode', group: 'advanced-ai', sub: true }
  );
  if (options.debugOptionsVisible) {
    items.push({
      id: 'host-debug-options',
      label: 'Debug options',
      group: 'advanced-ai',
      conditional: 'debug-options',
      tag: 'Debug',
    });
  }
  return items;
}

const TOC_WIDE_MIN_CONTENT_WIDTH = 440;
export function computeHostPreferencesTocScrollTop({
  scrollTop,
  scrollHeight,
  clientHeight,
  boxTop,
  targetTop,
  offset,
}: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  boxTop: number;
  targetTop: number;
  offset: number;
}): number {
  const maxScrollTop = Math.max(0, scrollHeight - clientHeight);
  const rawTop = scrollTop + (targetTop - boxTop) - offset;
  return Math.min(maxScrollTop, Math.max(0, rawTop));
}

function ExternalLinkIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      style={{ display: 'inline-block', verticalAlign: '-1.5px', marginLeft: '3px', flexShrink: 0 }}
    >
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <path d="M15 3h6v6" />
      <path d="M10 14L21 3" />
    </svg>
  );
}

function Section({ title, titleId, copy, info, pill, children, ...rest }: {
  title: string; titleId?: string; copy?: React.ReactNode; info?: React.ReactNode; pill?: React.ReactNode; children: React.ReactNode;
} & React.HTMLAttributes<HTMLElement> & Record<`data-${string}`, string>) {
  return <section className="table-panel" {...rest}>
    <div className="table-title"><div className="table-title-main"><span className="hp-title-with-info"><strong id={titleId}>{title}</strong>{info}</span>{!info && copy ? <div className="table-title-copy">{copy}</div> : null}</div>{pill}</div>
    <div className="kv-table">{children}</div>
  </section>;
}

// P759: "(the copy your terminal uses now)" only for a copy found on the user's terminal PATH;
// a copy from a fixed install location says where it was found.
function autoChangeLine(change: { previous?: string; current?: string; source?: string }): string {
  const where = change.source === 'user_path'
    ? ' (the copy your terminal uses now)'
    : change.source === 'fallback_location'
      ? ` (found in ${clean(change.current).replace(/\/[^/]*$/, '') || '/'}, not on your terminal PATH)`
      : '';
  return `Automatic detection: changed from ${change.previous} to ${change.current}${where}.`;
}

function providerCommandAutoChange(
  command: string,
  savedCommand: string,
  provider: ProviderEntry | undefined
): { previous?: string; current?: string; source?: string } | null {
  const commandDirty = command.trim() !== savedCommand.trim();
  return !command.trim() &&
    !commandDirty &&
    clean(provider?.command_auto_change?.previous) &&
    clean(provider?.command_auto_change?.current)
    ? (provider?.command_auto_change ?? null)
    : null;
}

function ProviderSection({ id, sectionId, title, copy, info, draft, savedCommand, catalog, controlsDisabled, policiesEditable, onPatch, updateRow, updateSubmitting = false, updateOutcomeNote = '', onUpdateProvider, manualPromptCopied = false, onCopyManualPrompt }: {
  id: ProviderId; sectionId?: string; title: string; copy: string; info?: React.ReactNode; draft: Draft; catalog: ProviderCatalog; controlsDisabled: boolean;
  savedCommand: string;
  policiesEditable: boolean; onPatch: (patch: Partial<Draft>) => void;
  updateRow?: ProviderUpdateRow | null; updateSubmitting?: boolean; updateOutcomeNote?: string; onUpdateProvider?: () => void;
  manualPromptCopied?: boolean; onCopyManualPrompt?: () => void;
}) {
  const provider = findProvider(catalog, id);
  const name = id === 'xai' ? 'Grok' : id === 'agy' ? 'Antigravity' : id === 'opencode' ? 'OpenCode' : id === 'codex' ? 'Codex' : 'Claude';
  // P423 agy and P486 OpenCode always run with full permission: no permission row.
  const fullPermission = id === 'agy' || id === 'opencode';
  const commandKey = `${id}Command` as keyof Draft;
  const policyKey = (id === 'claude' ? 'claudePermissionMode' : `${id}ApprovalPolicy`) as keyof Draft;
  const policy = id === 'agy' || id === 'opencode' ? { options: [], selectedValue: '' } : policySelection(provider, id, String(draft[policyKey] || ''), policiesEditable);
  const command = String(draft[commandKey] || '');
  const commandDirty = command.trim() !== savedCommand.trim();
  const installation = provider?.installation;
  // P532 (Owner 2026-11-14): a command Oysterun found by itself is shown as the
  // field's grey hint, not saved: saving keeps the setting automatic, and only a
  // typed path is "set here". A provider that is not installed keeps the plain hint.
  const automaticCommandPath = installation?.source === 'automatic'
    && (installation.state === 'installed' || installation.state === 'update_required')
    ? clean(installation.command_path)
    : '';
  const availability = commandDirty
    ? 'Save to check this path.'
    : !command.trim() && installation?.state === 'installed' && installation.source === 'automatic'
      ? `Installed: version ${installation.version || 'unknown'}`
      : describeAvailability(catalog, id);
  const policyControlDisabled = id === 'xai' ? false : controlsDisabled;
  const policyId = id === 'claude' ? 'host-claude-permission' : `host-${id}-approval`;
  const updateAvailable = isProviderRowUpdatable(updateRow);
  const updateSkipped = updateRow?.status === 'skipped' && Boolean(updateRow.latest);
  const updateManual = isProviderRowManual(updateRow);
  const updateInProgress = updateSubmitting || updateRow?.status === 'updating';
  const persistentOutcome = formatProviderUpdateOutcome(updateRow);
  const outcomeToShow = persistentOutcome || (updateOutcomeNote ? { text: updateOutcomeNote, tone: 'error' as const } : null);
  const updatePill = updateInProgress
    ? <span className="pill host-provider-update-pill" id={`host-${id}-update-pill`}>Updating…</span>
    : updateSkipped
      ? <span className="pill host-provider-update-pill is-skipped" id={`host-${id}-update-pill`} data-oysterun-provider-update-pill-state="skipped">Skipped for this version</span>
      : updateAvailable
        ? <span className="pill host-provider-update-pill" id={`host-${id}-update-pill`} data-oysterun-provider-update-pill-state="available">Update available</span>
        : undefined;
  return <Section id={sectionId} title={title} copy={copy} info={info} pill={updatePill} {...(id === 'xai' ? { 'data-provider-preferences': 'xai' } : {})}>
    <Field label={`${name} Command`}><div className="value-stack">
      <input id={`host-${id}-command`} type="text" value={command} disabled={controlsDisabled} placeholder={automaticCommandPath || `/path/to/${id === 'xai' ? 'grok' : id}`} onChange={(event) => onPatch({ [commandKey]: event.target.value } as Partial<Draft>)} />
      <div className="field-hint" id={`host-${id}-command-status`}>{availability}</div>
      {(updateAvailable || updateInProgress) && updateRow?.latest ? (
        <div
          className="host-provider-update-row"
          id={`host-${id}-update-row`}
          data-oysterun-provider-update-row={id}
          data-oysterun-provider-update-status={updateInProgress ? 'updating' : updateRow.status}
        >
          <span className="host-provider-update-copy">
            <strong>{`${updateRow.installed || installation?.version || 'current'} → ${updateRow.latest}`}</strong>
            {updateInProgress ? <span>Updating…</span> : null}
          </span>
          <button
            className="btn-primary btn-compact"
            type="button"
            id={`host-${id}-update-btn`}
            data-oysterun-provider-update-btn={id}
            disabled={controlsDisabled || updateInProgress}
            onClick={onUpdateProvider}
          >
            {updateInProgress ? 'Updating…' : `Update to ${updateRow.latest}`}
          </button>
        </div>
      ) : updateManual && updateRow?.latest && updateRow.manual?.prompt ? (
        <div
          className="host-provider-update-row is-manual"
          id={`host-${id}-update-row`}
          data-oysterun-provider-update-row={id}
          data-oysterun-provider-update-status="report_only"
        >
          <div className="host-provider-manual-copy">
            <span className="host-provider-update-copy">
              <strong>{`${updateRow.installed || installation?.version || 'current'} → ${updateRow.latest}`}</strong>
              <span className="host-provider-manual-badge">Manual update</span>
            </span>
            <div className="field-hint host-provider-manual-reason" id={`host-${id}-manual-reason`}>
              {updateRow.manual.reason || updateRow.reason}
            </div>
          </div>
          <button
            className="btn-ghost btn-compact host-provider-manual-copy-btn"
            type="button"
            id={`host-${id}-copy-update-prompt-btn`}
            data-oysterun-provider-copy-prompt-btn={id}
            onClick={onCopyManualPrompt}
          >
            {manualPromptCopied ? 'Copied' : 'Copy update prompt'}
          </button>
        </div>
      ) : outcomeToShow ? (
        <div
          className={`field-hint host-provider-update-outcome is-${outcomeToShow.tone}`}
          id={`host-${id}-update-outcome`}
          data-oysterun-provider-update-outcome={outcomeToShow.tone}
          role="status"
          aria-live="polite"
        >
          {outcomeToShow.text}
        </div>
      ) : null}
    </div></Field>
    {/* P812 (Owner Option A): permission/approval policy rows show only in Debug mode (policiesEditable). */}
    {!fullPermission && policiesEditable ? <Field label={id === 'claude' ? 'Claude Permission Mode' : `${name} Approval Style`}><div className="value-stack">
      <select id={policyId} aria-describedby={`${policyId}-hint`} aria-disabled={id !== 'xai' ? (policyControlDisabled ? 'true' : 'false') : undefined} data-oysterun-fixed-control-state={id !== 'xai' ? 'editable' : undefined} value={policy.selectedValue} disabled={policyControlDisabled} onChange={(event) => onPatch({ [policyKey]: event.target.value } as Partial<Draft>)}>
        {policy.options.map((value) => <option value={value} key={value}>{id === 'claude' ? permissionLabel(value) : value}</option>)}
      </select>
      <div className="field-hint fixed-control-hint hidden" id={`${policyId}-hint`} {...(id === 'xai' ? {} : { 'data-oysterun-fixed-control-hint': id === 'claude' ? 'permission-mode' : 'approval-policy' })} />
    </div></Field> : null}
  </Section>;
}

export function HostPreferencesSurface() {
  // P610: Oysterun Skills card and its one-time reminder after a Host upgrade.
  const oysterunSkills = useOysterunSkills(requestOysterunSessionSurface);
  const { ask, dialog } = useOysterunConfirmation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const location = useLocation();
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  const [draft, setDraft] = useState<Draft>(defaultDraft);
  const baselineRef = useRef<Draft | null>(null);
  const [catalog, setCatalog] = useState<ProviderCatalog>({ loaded: false, loading: false, error: '', providers: [] });
  const [debugDraft, setDebugDraft] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState(true); const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // P781: the Relay refused the Preferences read because the Oysterun traffic is used up.
  const [trafficLimited, setTrafficLimited] = useState(false);
  // P901 (Owner 1059666 A / H01): routine Pairing QR defaults to unchecked (one-time sign-in).
  // Retain all unconfirmed/replaced enrollment IDs until Host confirms invalidation.
  const [allowKey, setAllowKey] = useState(false);
  const [qrGeneratedOnce, setQrGeneratedOnce] = useState(false);
  const pendingCancelQrEnrollmentIdsRef = useRef<Set<string>>(new Set());
  const qrFlowGenRef = useRef(0);
  const qrLoadingRef = useRef(false);
  const [qr, setQr] = useState<LoginQr | null>(null); const [qrLoading, setQrLoading] = useState(false); const [qrError, setQrError] = useState('');
  const [qrRenderSeq, setQrRenderSeq] = useState(0);
  const qrImgRef = useRef<HTMLImageElement | null>(null);
  const lastScrolledQrKeyRef = useRef<string | null>(null);
  const [pendingHttpQrTargetUrl, setPendingHttpQrTargetUrl] = useState<string | null>(null);
  const [remoteAccessSaving, setRemoteAccessSaving] = useState(false);
  const [diagnostics, setDiagnostics] = useState<ManagedDiagnostics | null>(null);
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(false); const [diagnosticsError, setDiagnosticsError] = useState('');
  const [restartStatus, setRestartStatus] = useState('');
  const [update, setUpdate] = useState<UpdatePayload | null>(null);
  const [lifecycleProgressNow, setLifecycleProgressNow] = useState(() => Date.now());
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateStatus, setUpdateStatus] = useState(''); const [updateError, setUpdateError] = useState('');
  // beta.32 Latest Beta row (P021, Host config debug_host_preferences_beta_update_enabled).
  const [betaUpdate, setBetaUpdate] = useState<UpdatePayload | null>(null);
  const [betaChecking, setBetaChecking] = useState(false); const [betaRefreshing, setBetaRefreshing] = useState(false);
  const [betaStatus, setBetaStatus] = useState(''); const [betaError, setBetaError] = useState('');
  const betaCheckRef = useRef({ inFlight: false, cached: false });
  // R1027-OW15: one beta.32 restart handoff for Update & Restart and Restart Host.
  const [lifecycle, lifecycleController] = useHostRestartHandoff();
  // P437: the one source for whether this page stays signed in across a restart.
  const hostAuthReconnectState = useOysterunHostAuthReconnectState();
  const handoff = describeHostRestartHandoff(lifecycle);
  const updateRunning = handoff.updateRunning; const restartLoading = handoff.restartLoading;
  const updateConfirmation = lifecycle.confirmationVisible;
  const [restoreLoading, setRestoreLoading] = useState(false); const [restoreStatus, setRestoreStatus] = useState('');
  const [restoreListOpen, setRestoreListOpen] = useState(false);
  const [restoringSessionId, setRestoringSessionId] = useState<string | null>(null);
  const [recoveryDiagnosticLoading, setRecoveryDiagnosticLoading] = useState(false);
  const [recoveryDiagnosticStatus, setRecoveryDiagnosticStatus] = useState('');
  const [voiceToken, setVoiceToken] = useState('');
  const [customAddressDirty, setCustomAddressDirty] = useState(false);
  const customAddressDraftRef = useRef('');
  const customAddressRestoreSeqRef = useRef(0);
  const [restoredCustomAddress, setRestoredCustomAddress] = useState<{ value: string; seq: number } | null>(null);
  const handleCustomAddressDraftChange = useCallback((next: { value: string; dirty: boolean }) => {
    customAddressDraftRef.current = next.dirty ? next.value : '';
    setCustomAddressDirty(next.dirty);
  }, []);
  const [voiceTestRunning, setVoiceTestRunning] = useState(false); const [voiceTokenClearing, setVoiceTokenClearing] = useState(false);
  const [voiceTestStatus, setVoiceTestStatus] = useState(''); const [voiceTestError, setVoiceTestError] = useState('');
  const [voiceTranscript, setVoiceTranscript] = useState(''); const [voiceLatencyMs, setVoiceLatencyMs] = useState<number | null>(null);
  const [voiceSample, setVoiceSample] = useState<{ url: string; loading: boolean; error: string }>({ url: '', loading: false, error: '' });
  const [voiceUsage, setVoiceUsage] = useState<{ usage: VoiceUsage | null; loading: boolean; loaded: boolean; error: string }>({ usage: null, loading: false, loaded: false, error: '' });
  const [nativeAppVersion, setNativeAppVersion] = useState<{ loaded: boolean; version: string }>({ loaded: false, version: '' });
  const [selfHostedExpanded, setSelfHostedExpanded] = useState(false);
  const selfHostedUserToggledRef = useRef(false);
  const [selfHostedEnabledDraft, setSelfHostedEnabledDraft] = useState(false);
  const [selfHostedUrlDraft, setSelfHostedUrlDraft] = useState('');
  const [selfHostedSitesUrlDraft, setSelfHostedSitesUrlDraft] = useState('');
  const [selfHostedAgentPrefDraft, setSelfHostedAgentPrefDraft] = useState<'self_hosted' | 'managed_tunnel'>('self_hosted');
  const [selfHostedQrPrefDraft, setSelfHostedQrPrefDraft] = useState<'self_hosted' | 'managed_tunnel'>('self_hosted');
  const [selfHostedSaving, setSelfHostedSaving] = useState(false);
  const [selfHostedTesting, setSelfHostedTesting] = useState(false);
  const [selfHostedTestSlow, setSelfHostedTestSlow] = useState(false);
  const [selfHostedClearing, setSelfHostedClearing] = useState(false);
  const [selfHostedVerifiedText, setSelfHostedVerifiedText] = useState('');
  const selfHostedTestTimerRef = useRef<number | null>(null);
  const selfHostedDirtyRef = useRef(false);
  const [openInfoId, setOpenInfoId] = useState<string | null>(null);
  const closeInfo = useCallback(() => setOpenInfoId(null), []);
  const renderInfo = (sectionId: string, label: string, content: React.ReactNode) => (
    <OysterunInfoButton
      sectionId={sectionId}
      label={label}
      open={openInfoId === sectionId}
      onToggle={() => setOpenInfoId((current) => (current === sectionId ? null : sectionId))}
      onClose={closeInfo}
    >
      {content}
    </OysterunInfoButton>
  );
  const [providerUpdates, setProviderUpdates] = useState<ProviderUpdateReport | null>(null);
  const [providerUpdateSubmitting, setProviderUpdateSubmitting] = useState<Record<string, boolean>>({});
  const [providerUpdateOutcome, setProviderUpdateOutcome] = useState<Record<string, { batch: string; text: string }>>({});
  const providerUpdatesBatchRef = useRef<string | null>(null);
  const [providerManualCopied, setProviderManualCopied] = useState<Record<string, boolean>>({});
  const providerManualCopyTimersRef = useRef<Record<string, number>>({});
  const providerUpdatesRevisionRef = useRef(0);
  const trackedUpdatingProvidersRef = useRef<Set<string>>(new Set());
  useEffect(() => () => {
    for (const timer of Object.values(providerManualCopyTimersRef.current)) {
      window.clearTimeout(timer);
    }
  }, []);
  const [notificationVersion, setNotificationVersion] = useState(0);
  // P903: Per-device Cloud push targets (independent from /dev/preferences PUT).
  const [pushTargetsMode, setPushTargetsMode] = useState<PushTargetMode>('loading');
  const [pushTargetsEpoch, setPushTargetsEpoch] = useState<string | null>(null);
  const [pushTargets, setPushTargets] = useState<PushTargetItem[]>([]);
  const [pushDraftOverrides, setPushDraftOverrides] = useState<Record<string, boolean>>({});
  const [pushSavingIds, setPushSavingIds] = useState<Record<string, boolean>>({});
  const [pushUncertainIds, setPushUncertainIds] = useState<Record<string, boolean>>({});
  const pushDraftOpIdsRef = useRef<
    Record<string, { desired: boolean; version: number; operationId: string }>
  >({});
  const pushTargetsScopeRef = useRef<{
    hostId: string;
    cloudStage: string;
    epoch: string;
  } | null>(null);
  const pushTargetsLoadSeqRef = useRef(0);
  const pushTestSendSeqRef = useRef(0);
  const pushTargetsInitialNoticePendingRef = useRef(false);
  type PushTargetsLoadResult =
    | {
        outcome: 'ready';
        targets: PushTargetItem[];
        hostId: string | null;
        cloudStage: string | null;
        registrationEpoch: string | null;
      }
    | { outcome: 'update_required' }
    | { outcome: 'unavailable' }
    | { outcome: 'superseded' };
  const applyPushTargetsResponse = useCallback(
    (
      payload: PushTargetsApiResponse | null | undefined,
      options: { preserveDrafts?: boolean; suppressErrorNotice?: boolean } = {}
    ): Exclude<PushTargetsLoadResult, { outcome: 'superseded' }> => {
      const preserveDrafts = options.preserveDrafts === true;
      const hadPendingInitialNotice = pushTargetsInitialNoticePendingRef.current;
      pushTargetsInitialNoticePendingRef.current = false;
      const suppressErrorNotice =
        options.suppressErrorNotice === true && !hadPendingInitialNotice;
      if (
        payload?.update_required === true ||
        payload?.status === 'update_required'
      ) {
        setPushTargetsMode('update_required');
        setPushTargets([]);
        setPushTargetsEpoch(null);
        setPushUncertainIds({});
        // B7: Preserve same-Host/same-epoch unsaved drafts across transient update_required
        // refreshes when preserveDrafts=true (re-verified against pushTargetsScopeRef on recovery).
        if (!preserveDrafts) {
          setPushDraftOverrides({});
          pushDraftOpIdsRef.current = {};
          pushTargetsScopeRef.current = null;
        }
        return { outcome: 'update_required' };
      }
      if (
        !payload ||
        payload.status === 'unavailable' ||
        payload.sync_error === true ||
        (payload.cloud_configured !== false && payload.cloud_reachable === false)
      ) {
        setPushTargetsMode('unavailable');
        setPushTargets([]);
        setPushTargetsEpoch(null);
        if (!preserveDrafts) {
          setPushDraftOverrides({});
          pushDraftOpIdsRef.current = {};
          pushTargetsScopeRef.current = null;
        }
        if (!suppressErrorNotice) {
          showOysterunShellNotice(
            'Could not load push devices. Reopen Host Preferences to try again.',
            { error: true }
          );
        }
        return { outcome: 'unavailable' };
      }
      const nextTargets = Array.isArray(payload.targets) ? payload.targets : [];
      const serverUncertain = new Set(
        Array.isArray(payload.uncertain_ids) ? payload.uncertain_ids : []
      );
      const serverPendingRevoke = new Set(
        Array.isArray(payload.pending_revoke_ids) ? payload.pending_revoke_ids : []
      );
      const resolvedEpoch = clean(payload.registration_epoch) || null;
      const payloadHostId = clean(payload.host_id) || '';
      const payloadCloudStage = clean(payload.cloud_stage).toLowerCase() || '';
      const validPayloadCloudStage =
        payloadCloudStage === 'prod' ||
        payloadCloudStage === 'beta' ||
        payloadCloudStage === 'dev'
          ? payloadCloudStage
          : '';
      const activeHostId =
        typeof OysterunHostClient.getActiveOysterunHostId === 'function'
          ? OysterunHostClient.getActiveOysterunHostId()
          : '';
      const activeCloudStage =
        typeof OysterunHostClient.getActiveOysterunVerifiedCloudStage === 'function'
          ? clean(OysterunHostClient.getActiveOysterunVerifiedCloudStage()).toLowerCase()
          : '';
      const activeEpoch =
        typeof OysterunHostClient.getActiveOysterunRegistrationEpoch === 'function'
          ? clean(OysterunHostClient.getActiveOysterunRegistrationEpoch())
          : '';
      const requireFullNativeScope =
        isOysterunNativePushRuntime() ||
        Boolean(activeHostId) ||
        Boolean(payloadHostId) ||
        Boolean(payloadCloudStage);
      // B1 / B3 (coldScope3): NEVER treat missing registration_epoch (or missing host_id /
      // cloud_stage on native or host-scoped flows) as a wildcard match! Require complete
      // trusted scope BEFORE adopting rows as interactive toggles or diagnostics.
      const scopeMismatch =
        !resolvedEpoch ||
        Boolean(activeEpoch && resolvedEpoch !== activeEpoch) ||
        (requireFullNativeScope && (!payloadHostId || !validPayloadCloudStage)) ||
        Boolean(activeHostId && (!payloadHostId || payloadHostId !== activeHostId)) ||
        Boolean(
          activeCloudStage &&
            (!validPayloadCloudStage || validPayloadCloudStage !== activeCloudStage)
        ) ||
        Boolean(payloadCloudStage && !validPayloadCloudStage);
      if (scopeMismatch) {
        setPushTargetsMode('unavailable');
        setPushTargets([]);
        setPushTargetsEpoch(null);
        setPushUncertainIds({});
        if (!preserveDrafts) {
          setPushDraftOverrides({});
          pushDraftOpIdsRef.current = {};
          pushTargetsScopeRef.current = null;
        }
        if (!suppressErrorNotice) {
          showOysterunShellNotice(
            'Could not load push devices. Reopen Host Preferences to try again.',
            { error: true }
          );
        }
        return { outcome: 'unavailable' };
      }
      const resolvedHostId = payloadHostId || activeHostId;
      if (
        resolvedHostId &&
        typeof OysterunHostClient.setActiveOysterunHostIdentity === 'function' &&
        (validPayloadCloudStage || resolvedEpoch)
      ) {
        OysterunHostClient.setActiveOysterunHostIdentity(
          resolvedHostId,
          validPayloadCloudStage || undefined,
          resolvedEpoch ?? undefined
        );
      }
      const prevScope = pushTargetsScopeRef.current;
      const nextScope = {
        hostId: resolvedHostId,
        cloudStage: validPayloadCloudStage,
        epoch: resolvedEpoch || '',
      };
      const sameDraftScope =
        !prevScope ||
        ((!prevScope.hostId || !nextScope.hostId || prevScope.hostId === nextScope.hostId) &&
          (!prevScope.cloudStage ||
            !nextScope.cloudStage ||
            prevScope.cloudStage === nextScope.cloudStage) &&
          (!prevScope.epoch || !nextScope.epoch || prevScope.epoch === nextScope.epoch));
      pushTargetsScopeRef.current = nextScope;

      setPushTargetsMode('ready');
      setPushTargetsEpoch(resolvedEpoch);
      setPushTargets(nextTargets);
      setPushUncertainIds(() => {
        const map: Record<string, boolean> = {};
        for (const id of serverUncertain) map[id] = true;
        return map;
      });
      if (!preserveDrafts || !sameDraftScope) {
        setPushDraftOverrides({});
        pushDraftOpIdsRef.current = {};
      } else {
        const nextById = new Map(nextTargets.map((item) => [item.installation_id, item]));
        setPushDraftOverrides((current) => {
          const merged: Record<string, boolean> = {};
          for (const [id, desired] of Object.entries(current)) {
            const target = nextById.get(id);
            if (!target || serverUncertain.has(id) || serverPendingRevoke.has(id)) {
              delete pushDraftOpIdsRef.current[id];
              continue;
            }
            if (desired !== target.enabled) {
              merged[id] = desired;
            } else {
              delete pushDraftOpIdsRef.current[id];
            }
          }
          return merged;
        });
      }
      return {
        outcome: 'ready',
        targets: nextTargets,
        hostId: payloadHostId || null,
        cloudStage: payloadCloudStage || null,
        registrationEpoch: resolvedEpoch,
      };
    },
    []
  );
  const loadPushTargets = useCallback(
    async (
      options: { preserveDrafts?: boolean; suppressErrorNotice?: boolean } = {}
    ): Promise<PushTargetsLoadResult> => {
      const seq = ++pushTargetsLoadSeqRef.current;
      const authEpochAtStart =
        typeof OysterunHostClient.getOysterunHostSignInEpoch === 'function'
          ? OysterunHostClient.getOysterunHostSignInEpoch()
          : null;
      if (!options.preserveDrafts) {
        setPushTargetsMode('loading');
      }
      if (options.suppressErrorNotice !== true) {
        pushTargetsInitialNoticePendingRef.current = true;
      }
      try {
        const payload = await requestOysterunSessionSurface<PushTargetsApiResponse>(
          '/devices/push/targets',
          { method: 'GET' }
        );
        if (
          !mountedRef.current ||
          !isSameAuthEpoch(authEpochAtStart) ||
          pushTargetsLoadSeqRef.current !== seq
        ) {
          return { outcome: 'superseded' };
        }
        return applyPushTargetsResponse(payload, options);
      } catch (reason) {
        if (
          !mountedRef.current ||
          !isSameAuthEpoch(authEpochAtStart) ||
          pushTargetsLoadSeqRef.current !== seq
        ) {
          return { outcome: 'superseded' };
        }
        const reqErr = reason as { status?: number; code?: string; data?: PushTargetsApiResponse };
        if (reqErr?.status === 426 || reqErr?.code === 'update_required') {
          return applyPushTargetsResponse({ status: 'update_required', update_required: true }, options);
        }
        return applyPushTargetsResponse(
          { status: 'unavailable', cloud_configured: true, cloud_reachable: false, sync_error: true },
          options
        );
      }
    },
    [applyPushTargetsResponse]
  );
  const handlePushTargetDraftToggle = useCallback(
    (target: PushTargetItem, nextEnabled: boolean) => {
      setPushDraftOverrides((current) => {
        const next = { ...current };
        if (nextEnabled === target.enabled) {
          delete next[target.installation_id];
          delete pushDraftOpIdsRef.current[target.installation_id];
        } else {
          next[target.installation_id] = nextEnabled;
          const existingOp = pushDraftOpIdsRef.current[target.installation_id];
          if (
            !existingOp ||
            existingOp.desired !== nextEnabled ||
            existingOp.version !== target.target_policy_version
          ) {
            pushDraftOpIdsRef.current[target.installation_id] = {
              desired: nextEnabled,
              version: target.target_policy_version,
              operationId: createPushOperationUuid(),
            };
          }
        }
        return next;
      });
    },
    []
  );
  const handleAuthorizedDeviceRevoked = useCallback(
    (result: { push_revoke?: { installation_id?: string | null } | null }) => {
      const revokedInstId = clean(result?.push_revoke?.installation_id);
      if (revokedInstId) {
        setPushDraftOverrides((current) => {
          if (!(revokedInstId in current)) return current;
          const next = { ...current };
          delete next[revokedInstId];
          return next;
        });
        delete pushDraftOpIdsRef.current[revokedInstId];
      }
      void loadPushTargets({ preserveDrafts: true, suppressErrorNotice: true });
    },
    [loadPushTargets]
  );
  // beta.32 pendingHostPreferencesFolderPickerPath: the picked folder is read once, before
  // applyHostPreferencesFolderPickerHandoff removes folder_picker_path from the URL.
  const folderPickerPathRef = useRef(clean(params.get('folder_picker_path')));
  // P450: the update result notice opens this page at its Update block (?section=update).
  const openUpdateSectionRef = useRef(params.get('section') === 'update');
  const loaded = Boolean(baselineRef.current);
  const effectiveDebugDraft = pruneEqualDebugDraft(debugDraft, preferences?.debug_options?.entries);
  const generalChangesForDirty = baselineRef.current
    ? serializeChangedDraft(draft, baselineRef.current)
    : {};
  const hasGeneralDraft = Object.keys(generalChangesForDirty).length > 0;
  const hasDebugDraft = Object.keys(effectiveDebugDraft).length > 0;
  const effectivePushChanges = pushTargets.filter((target) => {
    if (pushUncertainIds[target.installation_id]) return false;
    const override = pushDraftOverrides[target.installation_id];
    return typeof override === 'boolean' && override !== target.enabled;
  });
  const pushDirty = pushTargetsMode === 'ready' && effectivePushChanges.length > 0;
  const voiceTokenDirty = Boolean(voiceToken.trim()) || voiceTestRunning || voiceTokenClearing;
  const dirty = Boolean(baselineRef.current && !loading && !saving && (hasGeneralDraft || hasDebugDraft || pushDirty));
  const selfHostedServerState = preferences?.self_hosted || null;
  const selfHostedServerUrl = clean(selfHostedServerState?.self_hosted_url);
  const selfHostedServerSitesUrl = clean(selfHostedServerState?.self_hosted_sites_url);
  const selfHostedServerEnabled = selfHostedServerState?.self_hosted_enabled === true;
  const selfHostedServerAgentPref =
    selfHostedServerState?.self_hosted_agent_url_preference === 'managed_tunnel' ? 'managed_tunnel' : 'self_hosted';
  const selfHostedServerQrPref =
    selfHostedServerState?.self_hosted_qr_target_preference === 'managed_tunnel' ? 'managed_tunnel' : 'self_hosted';
  const selfHostedDirty = Boolean(
    baselineRef.current &&
      (selfHostedEnabledDraft !== selfHostedServerEnabled ||
        selfHostedUrlDraft.trim() !== selfHostedServerUrl ||
        selfHostedSitesUrlDraft.trim() !== selfHostedServerSitesUrl ||
        selfHostedAgentPrefDraft !== selfHostedServerAgentPref ||
        selfHostedQrPrefDraft !== selfHostedServerQrPref)
  );
  selfHostedDirtyRef.current = selfHostedDirty;
  const hasUnsavedChanges = Boolean(
    baselineRef.current &&
      !loading &&
      (saving || hasGeneralDraft || hasDebugDraft || pushDirty || voiceTokenDirty || customAddressDirty || selfHostedDirty)
  );
  const patch = (next: Partial<Draft>) => setDraft((current) => ({ ...current, ...next }));
  const hostHandoffScopeKey = (data?: Preferences | null) =>
    clean(data?.config_path) || window.location.origin;
  const discardRememberedDraft = useCallback(() => {
    clearHostPreferencesDraftHandoff();
  }, []);
  const rememberDraft = (source: HostPreferencesSubRouteSource) => {
    const generalDelta = draftEditedDelta(draft, baselineRef.current);
    const debugDelta = effectiveDebugDraft;
    const customAddressDraft =
      customAddressDirty && customAddressDraftRef.current ? customAddressDraftRef.current : null;
    storeHostPreferencesDraftHandoff({
      hostKey: hostHandoffScopeKey(preferences),
      authEpoch:
        typeof OysterunHostClient.getOysterunHostSignInEpoch === 'function'
          ? OysterunHostClient.getOysterunHostSignInEpoch()
          : 0,
      source,
      generalDelta,
      debugDelta,
      voiceToken: voiceToken.trim() ? voiceToken : '',
      customAddressDraft,
      hasUnsavedChanges,
    });
  };
  const consumeRememberedDraft = useCallback(
    (
      saved: Draft,
      data: Preferences
    ): {
      draft: Draft;
      debugDraft: Record<string, unknown>;
      voiceToken: string;
      customAddressDraft: string | null;
    } => {
      let restoredDraft = saved;
      let restoredDebug: Record<string, unknown> = {};
      let restoredVoiceToken = '';
      let restoredCustomAddressDraft: string | null = null;
      const handoff = consumeHostPreferencesDraftHandoff({
        hostKey: hostHandoffScopeKey(data),
        authEpoch:
          typeof OysterunHostClient.getOysterunHostSignInEpoch === 'function'
            ? OysterunHostClient.getOysterunHostSignInEpoch()
            : 0,
      });
      if (handoff) {
        if (handoff.generalDelta && typeof handoff.generalDelta === 'object' && !Array.isArray(handoff.generalDelta)) {
          restoredDraft = { ...saved, ...(handoff.generalDelta as Partial<Draft>) };
        }
        if (handoff.debugDelta && typeof handoff.debugDelta === 'object' && !Array.isArray(handoff.debugDelta)) {
          restoredDebug = pruneEqualDebugDraft(
            handoff.debugDelta as Record<string, unknown>,
            data.debug_options?.entries
          );
        }
        if (typeof handoff.voiceToken === 'string' && handoff.voiceToken) {
          restoredVoiceToken = handoff.voiceToken;
        }
        if (typeof handoff.customAddressDraft === 'string' && handoff.customAddressDraft) {
          restoredCustomAddressDraft = handoff.customAddressDraft;
        }
      }
      if (folderPickerPathRef.current) {
        restoredDraft = { ...restoredDraft, defaultBrowsePath: folderPickerPathRef.current };
        folderPickerPathRef.current = '';
      }
      return {
        draft: restoredDraft,
        debugDraft: restoredDebug,
        voiceToken: restoredVoiceToken,
        customAddressDraft: restoredCustomAddressDraft,
      };
    },
    []
  );
  useEffect(
    () => () => {
      clearHostPreferencesDraftHandoffIfReturning();
    },
    []
  );

  const loadProviders = useCallback(async () => {
    setCatalog((current) => ({ ...current, loading: true, error: '' }));
    try {
      const data = await requestOysterunSessionSurface<{ providers?: Provider[] }>('/providers');
      setCatalog({ loaded: true, loading: false, error: '', providers: data.providers || [] });
    } catch (reason) {
      setCatalog((current) => ({ ...current, loading: false, error: errorText(reason) || 'Could not load provider availability.' }));
    }
  }, []);
  const loadProviderUpdates = useCallback(async () => {
    const request = ++providerUpdatesRevisionRef.current;
    try {
      const reply = await requestOysterunSessionSurface<{ report?: ProviderUpdateReport | null }>('/sessions/provider-updates');
      if (request !== providerUpdatesRevisionRef.current) return;
      const nextReport = reply?.report ?? null;
      const nextBatch = nextReport?.batch ?? null;
      if (providerUpdatesBatchRef.current !== null && providerUpdatesBatchRef.current !== nextBatch) {
        // P872 cross-08:00 retest: clear transient per-provider error text when batch changes.
        setProviderUpdateOutcome({});
        trackedUpdatingProvidersRef.current.clear();
      }
      providerUpdatesBatchRef.current = nextBatch;
      setProviderUpdates(nextReport);
      if (nextReport?.rows) {
        let anyUpdated = false;
        for (const row of nextReport.rows) {
          if (row.status === 'updating') {
            trackedUpdatingProvidersRef.current.add(row.id);
            continue;
          }
          if (!trackedUpdatingProvidersRef.current.has(row.id)) continue;
          trackedUpdatingProvidersRef.current.delete(row.id);
          if (row.status === 'updated') {
            anyUpdated = true;
            setProviderUpdateOutcome((current) => {
              if (!current[row.id]) return current;
              const next = { ...current };
              delete next[row.id];
              return next;
            });
            showOysterunShellNotice(`${row.name} updated to ${row.latest}.`, {
              dedupeKey: `provider-update-done:${nextReport.batch}:${row.id}:${row.latest}`,
            });
          } else if (['restored', 'restore_failed', 'incomplete', 'changed'].includes(row.status)) {
            const detail = row.status === 'restored'
              ? `Update failed. Restored ${row.installed || 'previous version'}.`
              : row.status === 'restore_failed'
                ? 'Could not verify the original version.'
                : row.status === 'changed'
                  ? 'Installation or available version changed.'
                  : 'Update incomplete.';
            setProviderUpdateOutcome((current) => ({ ...current, [row.id]: { batch: nextReport.batch, text: detail } }));
            showOysterunShellNotice(`${row.name}: ${detail}`, {
              error: true,
              dedupeKey: `provider-update-error:${nextReport.batch}:${row.id}:${row.status}`,
            });
          }
        }
        if (anyUpdated) void loadProviders();
      }
    } catch {
      // Ignore transient failures or mocked environments without /sessions/provider-updates.
    }
  }, [loadProviders]);
  const triggerProviderUpdate = useCallback(async (id: ProviderId) => {
    const batch = providerUpdates?.batch;
    const row = providerUpdates?.rows?.find((entry) => entry.id === id);
    if (!batch || !row || !isProviderRowUpdatable(row) || providerUpdateSubmitting[id]) return;
    setProviderUpdateSubmitting((current) => ({ ...current, [id]: true }));
    setProviderUpdateOutcome((current) => {
      if (!current[id]) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
    trackedUpdatingProvidersRef.current.add(id);
    try {
      const reply = await requestOysterunSessionSurface<{ report?: ProviderUpdateReport | null }>(
        '/sessions/provider-updates',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ batch, id, action: 'update' }),
        }
      );
      ++providerUpdatesRevisionRef.current;
      if (reply && 'report' in reply) {
        const nextReport = reply.report ?? null;
        const nextBatch = nextReport?.batch ?? null;
        if (providerUpdatesBatchRef.current !== null && providerUpdatesBatchRef.current !== nextBatch) {
          setProviderUpdateOutcome({});
          trackedUpdatingProvidersRef.current.clear();
        }
        providerUpdatesBatchRef.current = nextBatch;
        setProviderUpdates(nextReport);
      }
    } catch (reason) {
      trackedUpdatingProvidersRef.current.delete(id);
      showOysterunShellNotice(
        errorText(reason) || `Could not start ${row.name} update. Try again.`,
        { error: true, dedupeKey: `provider-update-start-error:${id}` }
      );
    } finally {
      setProviderUpdateSubmitting((current) => ({ ...current, [id]: false }));
    }
  }, [providerUpdates, providerUpdateSubmitting]);
  const copyProviderManualPrompt = useCallback(async (id: ProviderId) => {
    const row = providerUpdates?.rows?.find((entry) => entry.id === id);
    const prompt = row?.manual?.prompt;
    const label = row?.name || providerFallbackLabel(id);
    if (!prompt) {
      showOysterunShellNotice(`Could not copy ${label} update prompt.`, { error: true });
      return;
    }
    try {
      await navigator.clipboard.writeText(prompt);
      setProviderManualCopied((current) => ({ ...current, [id]: true }));
      if (providerManualCopyTimersRef.current[id]) {
        window.clearTimeout(providerManualCopyTimersRef.current[id]);
      }
      providerManualCopyTimersRef.current[id] = window.setTimeout(() => {
        setProviderManualCopied((current) => ({ ...current, [id]: false }));
        delete providerManualCopyTimersRef.current[id];
      }, 2200);
      showOysterunShellNotice(
        `Copied ${label} update prompt. Paste it into your AI session or terminal agent.`
      );
    } catch (reason) {
      showOysterunShellNotice(
        errorText(reason) || `Could not copy ${label} update prompt.`,
        { error: true }
      );
    }
  }, [providerUpdates]);
  const loadDiagnostics = useCallback(async (managedEndpoint: string | null) => {
    setDiagnosticsLoading(true); setDiagnosticsError('');
    const status = getManagedHostConnectionStatus() as Record<string, unknown>;
    const browser = { ...status };
    try {
      if (status.managed_transport_enabled !== true) {
        setDiagnostics({ schema: 'oysterun.connectivity.debug_info.v1', recorded_at: new Date().toISOString(), managed_endpoint: managedEndpoint, browser, host: null });
        return;
      }
      if (!status.client_instance_id) { setDiagnosticsError("Connection diagnostics aren't ready yet. Refresh the page and try again."); return; }
      const host = await requestOysterunSessionSurface<Record<string, unknown>>('/connectivity/webrtc/status', { method: 'POST', body: JSON.stringify({ client_instance_id: status.client_instance_id }) });
      setDiagnostics({ schema: 'oysterun.connectivity.debug_info.v1', recorded_at: new Date().toISOString(), managed_endpoint: managedEndpoint, browser, host });
    } catch (reason) {
      setDiagnosticsError(errorText(reason) || 'Could not load connection diagnostics.');
    } finally { setDiagnosticsLoading(false); }
  }, []);
  const mountedRef = useRef(true);
  const prefsSaveGenRef = useRef(0);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const isSameAuthEpoch = (authEpoch: number | null) => {
    if (typeof OysterunHostClient.isOysterunHostSignedOut === 'function' && OysterunHostClient.isOysterunHostSignedOut()) {
      return false;
    }
    if (authEpoch !== null && typeof OysterunHostClient.getOysterunHostSignInEpoch === 'function') {
      return OysterunHostClient.getOysterunHostSignInEpoch() === authEpoch;
    }
    return true;
  };
  const hydrateSelfHostedFromPreferences = useCallback(
    (data: Preferences | null | undefined, { initialLoad }: { initialLoad: boolean }) => {
      const shData = data?.self_hosted || null;
      if (!initialLoad && selfHostedDirtyRef.current) {
        return;
      }
      setSelfHostedEnabledDraft(shData?.self_hosted_enabled === true);
      setSelfHostedUrlDraft(clean(shData?.self_hosted_url));
      setSelfHostedSitesUrlDraft(clean(shData?.self_hosted_sites_url));
      setSelfHostedAgentPrefDraft(
        shData?.self_hosted_agent_url_preference === 'managed_tunnel'
          ? 'managed_tunnel'
          : 'self_hosted'
      );
      setSelfHostedQrPrefDraft(
        shData?.self_hosted_qr_target_preference === 'managed_tunnel'
          ? 'managed_tunnel'
          : 'self_hosted'
      );
      const lastVerified = shData?.last_verified || null;
      const verifiedSummary =
        (lastVerified?.ok && lastVerified.summary) ||
        (shData?.verified && shData?.last_verification?.summary) ||
        '';
      setSelfHostedVerifiedText(verifiedSummary ? `✓ ${verifiedSummary}` : '');
      if (!selfHostedUserToggledRef.current) {
        setSelfHostedExpanded(false);
      }
    },
    []
  );
  const reconcilePreferencesFromHost = useCallback(
    async ({
      submittedBaseline,
      forInitialLoad = false,
      attempt = 0,
    }: {
      submittedBaseline?: Draft | null;
      forInitialLoad?: boolean;
      attempt?: number;
    } = {}) => {
      if (!mountedRef.current) return;
      const genAtStart = prefsSaveGenRef.current;
      const token = OysterunNotificationRuntime.beginOysterunHostPreferencesSync?.('read');
      try {
        const fresh = await requestOysterunSessionSurface<Preferences>('/dev/preferences');
        if (!mountedRef.current || prefsSaveGenRef.current !== genAtStart) return;
        const accepted =
          token && typeof OysterunNotificationRuntime.commitOysterunHostPreferencesSync === 'function'
            ? OysterunNotificationRuntime.commitOysterunHostPreferencesSync(token, fresh, {
                broadcast: false,
              })
            : (OysterunNotificationRuntime.applyOysterunHostNotificationSoundPreferences?.(fresh, {
                broadcast: false,
              }),
              true);
        if (!accepted) {
          if (token && !isSameAuthEpoch(token.authEpoch)) return;
          if (attempt < 1) {
            await reconcilePreferencesFromHost({
              submittedBaseline,
              forInitialLoad,
              attempt: attempt + 1,
            });
          } else if (forInitialLoad && mountedRef.current) {
            setLoading(false);
          }
          return;
        }
        const saved = draftFromPreferences(fresh);
        const previousBaseline = submittedBaseline ?? baselineRef.current;
        if (forInitialLoad && !previousBaseline) {
          baselineRef.current = saved;
          const {
            draft: restored,
            debugDraft: restoredDebug,
            voiceToken: restoredVoiceToken,
            customAddressDraft: restoredCustomAddressDraft,
          } = consumeRememberedDraft(saved, fresh);
          setPreferences(fresh);
          setDraft(restored);
          setUpdate(fresh.update || null);
          setDebugDraft(restoredDebug);
          hydrateSelfHostedFromPreferences(fresh, { initialLoad: true });
          setVoiceToken(restoredVoiceToken);
          if (restoredCustomAddressDraft !== null) {
            customAddressDraftRef.current = restoredCustomAddressDraft;
            setRestoredCustomAddress({
              value: restoredCustomAddressDraft,
              seq: ++customAddressRestoreSeqRef.current,
            });
            setCustomAddressDirty(true);
          } else {
            customAddressDraftRef.current = '';
            setRestoredCustomAddress(null);
            setCustomAddressDirty(false);
          }
          setLoading(false);
          void loadDiagnostics(fresh.managed_endpoint || null);
          void loadProviders();
          void loadPushTargets({ preserveDrafts: false });
          return;
        }
        if (previousBaseline) {
          baselineRef.current = saved;
          setDraft((current) => mergeOysterunSettingsRead(current, previousBaseline, saved));
          setDebugDraft((current) => pruneEqualDebugDraft(current, fresh.debug_options?.entries));
          setPreferences(fresh);
          hydrateSelfHostedFromPreferences(fresh, { initialLoad: false });
          if (fresh.update) setUpdate(fresh.update);
          if (forInitialLoad) setLoading(false);
        }
      } catch {
        if (forInitialLoad && mountedRef.current) setLoading(false);
      }
    },
    [consumeRememberedDraft, hydrateSelfHostedFromPreferences, loadDiagnostics, loadProviders, loadPushTargets]
  );
  const refreshPreferencesPreservingDrafts = useCallback(async () => {
    if (!mountedRef.current) return;
    if (!baselineRef.current) {
      return;
    }
    const genAtStart = prefsSaveGenRef.current;
    const readToken = OysterunNotificationRuntime.beginOysterunHostPreferencesSync?.('read');
    try {
      const data = await requestOysterunSessionSurface<Preferences>('/dev/preferences');
      if (!mountedRef.current || prefsSaveGenRef.current !== genAtStart || !baselineRef.current) return;
      const accepted =
        readToken &&
        typeof OysterunNotificationRuntime.commitOysterunHostPreferencesSync === 'function'
          ? OysterunNotificationRuntime.commitOysterunHostPreferencesSync(readToken, data, {
              broadcast: false,
            })
          : (OysterunNotificationRuntime.applyOysterunHostNotificationSoundPreferences?.(data, {
              broadcast: false,
            }),
            true);
      if (!accepted) {
        if (readToken && !isSameAuthEpoch(readToken.authEpoch)) return;
        await reconcilePreferencesFromHost();
        return;
      }
      const saved = draftFromPreferences(data);
      const baseline = baselineRef.current;
      baselineRef.current = saved;
      setDraft((current) => mergeOysterunSettingsRead(current, baseline, saved));
      setDebugDraft((current) => pruneEqualDebugDraft(current, data.debug_options?.entries));
      setPreferences(data);
      if (data.update) setUpdate(data.update);
      hydrateSelfHostedFromPreferences(data, { initialLoad: false });
      if (typeof window !== 'undefined') {
        try {
          window.dispatchEvent(new window.Event('oysterun:refresh-host-origins'));
        } catch {
          // Ignore restricted/headless event environments.
        }
      }
    } catch {
      /* preserve user drafts on failed partial refresh */
    }
  }, [hydrateSelfHostedFromPreferences, reconcilePreferencesFromHost]);
  const load = useCallback(async () => {
    setLoading(true); setError(''); setTrafficLimited(false);
    const genAtStart = prefsSaveGenRef.current;
    const readToken = OysterunNotificationRuntime.beginOysterunHostPreferencesSync?.('read');
    try {
      const data = await requestOysterunSessionSurface<Preferences>('/dev/preferences');
      if (!mountedRef.current || prefsSaveGenRef.current !== genAtStart) return;
      const accepted =
        readToken &&
        typeof OysterunNotificationRuntime.commitOysterunHostPreferencesSync === 'function'
          ? OysterunNotificationRuntime.commitOysterunHostPreferencesSync(readToken, data, {
              broadcast: false,
            })
          : (OysterunNotificationRuntime.applyOysterunHostNotificationSoundPreferences?.(data, {
              broadcast: false,
            }),
            true);
      if (!accepted) {
        if (readToken && !isSameAuthEpoch(readToken.authEpoch)) {
          setLoading(false);
          return;
        }
        await reconcilePreferencesFromHost({ forInitialLoad: !baselineRef.current });
        return;
      }
      const saved = draftFromPreferences(data); baselineRef.current = saved;
      const {
        draft: restored,
        debugDraft: restoredDebug,
        voiceToken: restoredVoiceToken,
        customAddressDraft: restoredCustomAddressDraft,
      } = consumeRememberedDraft(saved, data);
      setPreferences(data); setDraft(restored); setUpdate(data.update || null); setDebugDraft(restoredDebug);
      hydrateSelfHostedFromPreferences(data, { initialLoad: true });
      setUpdateStatus(''); setUpdateError(''); lifecycleController.cancelUpdateConfirmation(); setRestoreStatus(''); setRestartStatus('');
      setRecoveryDiagnosticLoading(false); setRecoveryDiagnosticStatus('');
      setQrError(''); setVoiceToken(restoredVoiceToken); setVoiceTestStatus(''); setVoiceTestError(''); setVoiceTranscript(''); setVoiceLatencyMs(null);
      if (restoredCustomAddressDraft !== null) {
        customAddressDraftRef.current = restoredCustomAddressDraft;
        setRestoredCustomAddress({
          value: restoredCustomAddressDraft,
          seq: ++customAddressRestoreSeqRef.current,
        });
        setCustomAddressDirty(true);
      } else {
        customAddressDraftRef.current = '';
        setRestoredCustomAddress(null);
        setCustomAddressDirty(false);
      }
      setLoading(false);
      void loadDiagnostics(data.managed_endpoint || null);
      void loadProviders();
      void loadPushTargets({ preserveDrafts: false });
      if (data.debug_host_preferences_beta_update_enabled === true) void checkBetaRef.current({ quiet: true, background: true });
    } catch (reason) {
      if (!mountedRef.current) return;
      setTrafficLimited(isOysterunTrafficLimitError(reason)); setError(errorText(reason)); setLoading(false);
    }
  }, [consumeRememberedDraft, hydrateSelfHostedFromPreferences, loadDiagnostics, loadProviders, loadPushTargets, lifecycleController, reconcilePreferencesFromHost]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { void loadProviderUpdates(); }, [loadProviderUpdates]);
  const anyProviderUpdating = Boolean(providerUpdates?.rows?.some((row) => row.status === 'updating'));
  useEffect(() => {
    if (!anyProviderUpdating) return undefined;
    const timer = window.setInterval(() => { void loadProviderUpdates(); }, 1000);
    return () => window.clearInterval(timer);
  }, [anyProviderUpdating, loadProviderUpdates]);
  // P506 G7 / P776: back in the foreground, connection restored, or Host Preferences
  // saved anywhere: the page reads them again and keeps the user's unsaved edits.
  // If initial /dev/preferences or /providers failed (e.g. during wake/recovery),
  // automatically retry so the page never stays stuck on "Checking Codex..." disabled.
  const savingRef = useRef(false);
  savingRef.current = saving;
  const loadingRef = useRef(false);
  loadingRef.current = loading;
  const catalogRef = useRef(catalog);
  catalogRef.current = catalog;
  useOysterunSettingsResync('host_preferences', () => {
    OysterunNotificationRuntime.invalidateOysterunHostPreferencesSync?.();
    if (savingRef.current) return;
    void loadProviderUpdates();
    void loadPushTargets({ preserveDrafts: true, suppressErrorNotice: true });
    if (!baselineRef.current) {
      if (!loadingRef.current) void load();
      return;
    }
    const genAtStart = prefsSaveGenRef.current;
    const resyncToken = OysterunNotificationRuntime.beginOysterunHostPreferencesSync?.('read');
    requestOysterunSessionSurface<Preferences>('/dev/preferences')
      .then((data) => {
        if (!mountedRef.current || savingRef.current || !baselineRef.current || prefsSaveGenRef.current !== genAtStart) return;
        const accepted =
          resyncToken &&
          typeof OysterunNotificationRuntime.commitOysterunHostPreferencesSync === 'function'
            ? OysterunNotificationRuntime.commitOysterunHostPreferencesSync(resyncToken, data, {
                broadcast: false,
              })
            : (OysterunNotificationRuntime.applyOysterunHostNotificationSoundPreferences?.(data, {
                broadcast: false,
              }),
              true);
        if (!accepted) {
          if (resyncToken && !isSameAuthEpoch(resyncToken.authEpoch)) {
            return;
          }
          void reconcilePreferencesFromHost();
          return;
        }
        const saved = draftFromPreferences(data);
        const baseline = baselineRef.current;
        baselineRef.current = saved;
        setDraft((current) => mergeOysterunSettingsRead(current, baseline, saved));
        setDebugDraft((current) => pruneEqualDebugDraft(current, data.debug_options?.entries));
        setPreferences(data);
        if (data.update) setUpdate(data.update);
        if (!catalogRef.current.loaded && !catalogRef.current.loading) {
          void loadProviders();
        }
      })
      .catch(() => undefined);
  });
  // The lifecycle request or its update-status follow returns the Host's update payload.
  useEffect(() => { if (lifecycle.update) setUpdate(lifecycle.update); }, [lifecycle.updateRevision]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (lifecycle.betaUpdate) setBetaUpdate(lifecycle.betaUpdate); }, [lifecycle.betaUpdateRevision]); // eslint-disable-line react-hooks/exhaustive-deps
  // P450: the result the page's own action is showing in the overlay is not
  // shown again as a page notice; an exception result (Go back, manual check)
  // is shown at the top of Host Preferences until ×.
  useEffect(() => { if (lifecycle.result) markOysterunLifecycleResultSeen(lifecycle.result); }, [lifecycle.result]);
  const pageLifecycleResult = readOysterunLifecycleResult(update?.lifecycle_result);
  useEffect(() => {
    if (!pageLifecycleResult || lifecycle.running || lifecycle.result) return;
    if (pageLifecycleResult.outcome !== 'needs_action' && pageLifecycleResult.outcome !== 'needs_manual_check') return;
    showOysterunLifecycleResultNotice(pageLifecycleResult, (href) => navigate(href), { whileUnresolved: true });
  }, [pageLifecycleResult?.operation_id, pageLifecycleResult?.completed_at]); // eslint-disable-line react-hooks/exhaustive-deps
  const observedLifecycleOperation = update?.update_operation || null;
  const observedLifecycleProgress = observedLifecycleOperation?.lifecycle_progress || null;
  useEffect(() => {
    if (observedLifecycleProgress?.status !== 'running') return;
    setLifecycleProgressNow(Date.now());
    const timer = window.setInterval(() => setLifecycleProgressNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [observedLifecycleOperation?.operation_id, observedLifecycleProgress?.status]);
  useEffect(() => {
    if (!observedLifecycleOperation?.operation_id || observedLifecycleProgress?.status !== 'running') return;
    let cancelled = false;
    let timer = 0;
    const poll = async () => {
      try {
        const result = await requestHostSurface<UpdatePayload>('/admin/update-status');
        if (!cancelled) setUpdate(result);
      } catch (reason) {
        if (!cancelled && (await isOysterunHostRequestSignInRejected(reason))) expireOysterunHostSession();
      }
      if (!cancelled) timer = window.setTimeout(() => void poll(), 2000);
    };
    timer = window.setTimeout(() => void poll(), 2000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [observedLifecycleOperation?.operation_id, observedLifecycleProgress?.status]);
  useEffect(() => {
    if (!openUpdateSectionRef.current || !loaded) return;
    openUpdateSectionRef.current = false;
    document.getElementById(HOST_PREFERENCES_UPDATE_SECTION_ID)?.scrollIntoView({ block: 'start' });
    const address = new URLSearchParams(location.search);
    address.delete('section');
    navigate(`${location.pathname}${address.toString() ? `?${address}` : ''}`, { replace: true, state: location.state });
  }, [loaded, location, navigate]);
  useEffect(() => {
    const address = new URLSearchParams(location.search);
    if (!address.has('folder_picker_path')) return;
    address.delete('folder_picker_path');
    navigate(`${location.pathname}${address.toString() ? `?${address}` : ''}`, { replace: true, state: location.state });
  }, [location, navigate]);
  // beta.32 runAutomaticOysterunUpdateCheck writes its result into Host Preferences.
  useEffect(() => subscribeOysterunAutomaticUpdateResult((result) => setUpdate(result as UpdatePayload)), []);
  // Owner walk 2026-11-04 (case 2): a page that stayed open across a Host
  // restart froze its older update state into the next Update & Restart, which
  // the Host rejected as a changed update. When the Host is back (P437
  // reconnecting -> restored) the page reads the Host's update status again.
  // It is the Host's last check, not a new registry check, so a confirmed
  // update that changed since the check is still rejected.
  const previousReconnectStateRef = useRef(hostAuthReconnectState);
  useEffect(() => {
    const previous = previousReconnectStateRef.current;
    previousReconnectStateRef.current = hostAuthReconnectState;
    if (previous !== 'reconnecting' || hostAuthReconnectState !== 'restored') return undefined;
    let cancelled = false;
    void requestHostSurface<UpdatePayload>('/admin/update-status')
      .then((result) => { if (!cancelled) setUpdate(result); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [hostAuthReconnectState]);
  // A page that stays open usually sees a Host restart only as its Managed
  // connection coming back (VM-P454 2026-11-04: no P437 'reconnecting'); the
  // same read follows that.
  useEffect(() => {
    let connected: boolean | undefined;
    return subscribeManagedHostConnectionStatus((status: { connection_state?: string } | null | undefined) => {
      const now = status?.connection_state === 'connected';
      if (now && connected === false) {
        void requestHostSurface<UpdatePayload>('/admin/update-status')
          .then((result) => setUpdate(result))
          .catch(() => undefined);
      }
      connected = now;
    });
  }, []);
  // Registration can finish after the initial page render (APNs callback or a
  // background reconciliation retry). Keep the status card in sync.
  useEffect(
    () => subscribeOysterunPushReconciliation(() => setNotificationVersion((value) => value + 1)),
    []
  );
  useEffect(
    () => OysterunNotificationRuntime.subscribeOysterunNotificationSoundPreferences?.(
      () => setNotificationVersion((value) => value + 1)
    ),
    []
  );

  const isIOS = isOysterunCapacitorIOSRuntime();
  useEffect(() => {
    if (!isIOS) { setNativeAppVersion({ loaded: true, version: '' }); return; }
    void App.getInfo().then(
      (info) => setNativeAppVersion({ loaded: true, version: clean(info?.version) }),
      () => setNativeAppVersion({ loaded: true, version: '' })
    );
  }, [isIOS]);
  const sampleUrlRef = useRef('');
  const loadVoiceSample = useCallback(async () => {
    setVoiceSample((current) => ({ ...current, loading: true, error: '' }));
    try {
      const { blob } = await requestOysterunSessionSurfaceDownload('/dev/preferences/voice-input/sample');
      if (!blob.size) throw new Error('Voice Input sample audio is empty.');
      if (sampleUrlRef.current) URL.revokeObjectURL(sampleUrlRef.current);
      sampleUrlRef.current = URL.createObjectURL(blob);
      setVoiceSample({ url: sampleUrlRef.current, loading: false, error: '' });
    } catch (reason) {
      setVoiceSample({ url: '', loading: false, error: errorText(reason) || 'Could not load Voice Input sample audio.' });
    }
  }, []);
  useEffect(() => { void loadVoiceSample(); return () => { if (sampleUrlRef.current) URL.revokeObjectURL(sampleUrlRef.current); }; }, [loadVoiceSample]);
  const loadVoiceUsage = useCallback(async () => {
    setVoiceUsage((current) => ({ ...current, loading: true, error: '' }));
    try {
      const usage = await requestOysterunSessionSurface<VoiceUsage>('/dev/preferences/voice-input/usage');
      setVoiceUsage({ usage, loading: false, loaded: true, error: '' });
    } catch (reason) {
      setVoiceUsage((current) => ({ ...current, loading: false, loaded: false, error: errorText(reason) || 'Could not load Voice Input usage.' }));
    }
  }, []);
  const voiceInputEnabled = draft.voiceInputEnabled;
  useEffect(() => {
    if (voiceInputEnabled && !voiceUsage.loaded && !voiceUsage.loading && !voiceUsage.error) void loadVoiceUsage();
  }, [voiceInputEnabled, voiceUsage.loaded, voiceUsage.loading, voiceUsage.error, loadVoiceUsage]);

  const shouldBlockHostPreferencesLeave = useCallback(
    ({ nextLocation }: { nextLocation: { pathname: string } }) => {
      if (!hasUnsavedChanges) return false;
      if (isHostPreferencesSelfPath(nextLocation.pathname)) return false;
      if (
        FOLDER_PICKER_ROUTE.test(nextLocation.pathname) &&
        hasActiveHostPreferencesSubRouteHandoff('folder-picker')
      ) {
        return false;
      }
      if (
        VOICE_INPUT_USAGE_ROUTE.test(nextLocation.pathname) &&
        hasActiveHostPreferencesSubRouteHandoff('voice-input-usage')
      ) {
        return false;
      }
      return true;
    },
    [hasUnsavedChanges]
  );
  const confirmLeave = useCallback(() => ask(unsavedChangesQuestion), [ask]);
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => { if (hasUnsavedChanges) { event.preventDefault(); event.returnValue = UNSAVED_MESSAGE; } };
    window.addEventListener('beforeunload', guard); return () => window.removeEventListener('beforeunload', guard);
  }, [hasUnsavedChanges]);

  const updateConflict = (() => {
    const structured = (update as (UpdatePayload & {
      update_conflict?: {
        code?: string;
        message?: string;
        requires_app_replacement?: boolean;
        guide_url?: string | null;
      } | null;
    }) | null)?.update_conflict;
    if (structured?.message) {
      const requiresAppReplacement = structured.requires_app_replacement === true;
      return {
        code: structured.code || 'approved_conflict',
        message: structured.message,
        requiresAppReplacement,
        guideUrl: requiresAppReplacement
          ? (structured.guide_url || MACOS_FINDER_UPDATE_GUIDE_URL)
          : null,
      };
    }
    if (structured !== undefined) {
      return null;
    }
    const errText = update?.error || '';
    if (
      errText.includes('can’t replace the app in Applications') ||
      errText.includes("can't replace the app in Applications")
    ) {
      return {
        code: 'app_replace_permission_denied',
        message: errText,
        requiresAppReplacement: true,
        guideUrl: MACOS_FINDER_UPDATE_GUIDE_URL,
      };
    }
    if (errText.includes('startup setting points to a missing CLI')) {
      return {
        code: 'startup_missing_cli',
        message: errText,
        requiresAppReplacement: false,
        guideUrl: null,
      };
    }
    return null;
  })();
  const lastShownConflictRef = useRef('');
  useEffect(() => {
    const nextMsg = updateConflict?.message || '';
    if (nextMsg && nextMsg !== lastShownConflictRef.current) {
      lastShownConflictRef.current = nextMsg;
      showOysterunShellNotice(nextMsg, { error: true });
    } else if (!nextMsg) {
      lastShownConflictRef.current = '';
    }
  }, [updateConflict?.message]);

  const basicUnavailable = !loaded && Boolean(error);
  useEffect(() => { if (error) showOysterunShellNotice(error, { error: true }); }, [error]);
  useEffect(() => { if (diagnosticsError) showOysterunShellNotice(diagnosticsError, { error: true }); }, [diagnosticsError]);
  useEffect(() => { if (qrError) showOysterunShellNotice(qrError, { error: true }); }, [qrError]);
  useEffect(() => { if (voiceSample.error) showOysterunShellNotice(voiceSample.error, { error: true }); }, [voiceSample.error]);
  useEffect(() => { if (voiceTestError) showOysterunShellNotice(voiceTestError, { error: true }); }, [voiceTestError]);
  useEffect(() => { if (voiceUsage.error) showOysterunShellNotice(voiceUsage.error, { error: true }); }, [voiceUsage.error]);
  useEffect(() => { if (catalog.error) showOysterunShellNotice(catalog.error, { error: true }); }, [catalog.error]);
  const disabled = loading || saving || basicUnavailable;
  const providerControlsDisabled = disabled || catalogPending(catalog);
  const policiesEditable = policiesEditableIn(preferences);

  const save = async () => {
    if (saving || !dirty) return;
    if (!draft.defaultBrowsePath.trim()) { setError('Enter a default folder path before saving.'); return; }
    // Save the provider values the user is actually seeing (beta.32 saveHostPreferences).
    const visible = { ...draft };
    const baselineDefault = baselineRef.current?.defaultProvider;
    const defaultWasEdited = Boolean(baselineDefault && draft.defaultProvider !== baselineDefault);
    const savedDefaultInstallation = baselineDefault
      ? findProvider(catalog, baselineDefault)?.installation
      : null;
    if (
      !defaultWasEdited &&
      effectiveDefaultProvider &&
      savedDefaultInstallation?.state === 'not_installed' &&
      ['not_found', 'invalid_configured_path'].includes(savedDefaultInstallation.reason || '')
    ) {
      visible.defaultProvider = effectiveDefaultProvider;
    }
    setSaving(true); setError('');
    prefsSaveGenRef.current += 1;
    const submittedDebug = { ...effectiveDebugDraft };
    const changes = serializeChangedDraft(visible, baselineRef.current);
    const hasGeneralChangesToSend = Object.keys(changes).length > 0;
    const pushChangesToSend = effectivePushChanges.map((target) => ({
      target,
      desired: pushDraftOverrides[target.installation_id],
    }));
    const saveToken = hasGeneralChangesToSend
      ? OysterunNotificationRuntime.beginOysterunHostPreferencesSync?.('write')
      : OysterunNotificationRuntime.beginOysterunHostPreferencesSync?.('read');
    try {
      if (Object.keys(submittedDebug).length) {
        await requestOysterunSessionSurface('/dev/debug-options', { method: 'PUT', body: JSON.stringify(submittedDebug) });
        if (!mountedRef.current) return;
        setPreferences((prev) => applyConfirmedDebugDraftToPreferences(prev, submittedDebug));
        setDebugDraft((current) => reconcileDebugDraftAfterSave(current, submittedDebug));
      }
      if (hasGeneralChangesToSend) {
        const putRes = await requestOysterunSessionSurface<{ preferences?: Preferences }>('/dev/preferences', {
          method: 'PUT',
          body: JSON.stringify(changes),
        });
        const data =
          putRes?.preferences && Object.keys(putRes.preferences).length
            ? putRes.preferences
            : await requestOysterunSessionSurface<Preferences>('/dev/preferences');
        if (!mountedRef.current) return;
        const accepted =
          saveToken &&
          typeof OysterunNotificationRuntime.commitOysterunHostPreferencesSync === 'function'
            ? OysterunNotificationRuntime.commitOysterunHostPreferencesSync(saveToken, data, {
                broadcast: true,
              })
            : (OysterunNotificationRuntime.applyOysterunHostNotificationSoundPreferences?.(data),
              true);
        if (!accepted) {
          discardRememberedDraft();
          if (!saveToken || isSameAuthEpoch(saveToken.authEpoch)) {
            await reconcilePreferencesFromHost({ submittedBaseline: visible });
          }
        } else {
          const saved = draftFromPreferences(data);
          baselineRef.current = saved;
          setDraft((current) => mergeOysterunSettingsRead(current, visible, saved));
          setDebugDraft((current) => pruneEqualDebugDraft(current, data.debug_options?.entries));
          setPreferences(data);
          setUpdate(data.update || update);
          discardRememberedDraft();
        }
      } else if (Object.keys(submittedDebug).length) {
        // Debug-only save already confirmed above; best-effort refresh updates preferences
        // (e.g. policiesEditable) without rolling back or failing confirmed Debug saves.
        try {
          const data = await requestOysterunSessionSurface<Preferences>('/dev/preferences');
          if (!mountedRef.current) return;
          const accepted =
            saveToken &&
            typeof OysterunNotificationRuntime.commitOysterunHostPreferencesSync === 'function'
              ? OysterunNotificationRuntime.commitOysterunHostPreferencesSync(saveToken, data, {
                  broadcast: false,
                })
              : (OysterunNotificationRuntime.applyOysterunHostNotificationSoundPreferences?.(data, {
                  broadcast: false,
                }),
                true);
          if (accepted) {
            const saved = draftFromPreferences(data);
            baselineRef.current = saved;
            setDraft((current) => mergeOysterunSettingsRead(current, visible, saved));
            setDebugDraft((current) => pruneEqualDebugDraft(current, data.debug_options?.entries));
            setPreferences(data);
            setUpdate(data.update || update);
          }
        } catch {
          /* Debug PUT already succeeded; keep settled debug state */
        }
        discardRememberedDraft();
      }

      // P903 (Q1 B): submit ONLY changed Push Devices rows one-by-one via PATCH /devices/push/targets.
      // Never mix push targets into /dev/preferences PUT.
      if (pushChangesToSend.length > 0) {
        for (const { target, desired } of pushChangesToSend) {
          if (!mountedRef.current) return;
          const id = target.installation_id;
          const existingOp = pushDraftOpIdsRef.current[id];
          const operationId =
            existingOp &&
            existingOp.desired === desired &&
            existingOp.version === target.target_policy_version
              ? existingOp.operationId
              : createPushOperationUuid();
          pushDraftOpIdsRef.current[id] = {
            desired,
            version: target.target_policy_version,
            operationId,
          };
          setPushSavingIds((current) => ({ ...current, [id]: true }));
          try {
            const patchRes = await requestOysterunSessionSurface<PushTargetPatchResponse>(
              '/devices/push/targets',
              {
                method: 'PATCH',
                body: JSON.stringify({
                  ...(pushTargetsEpoch ? { registration_epoch: pushTargetsEpoch } : {}),
                  installation_id: id,
                  enabled: desired,
                  expected_target_policy_version: target.target_policy_version,
                  operation_id: operationId,
                }),
              }
            );
            if (!mountedRef.current) return;
            if (patchRes?.target && patchRes.target.installation_id === id) {
              setPushTargets((current) =>
                current.map((item) => (item.installation_id === id ? patchRes.target! : item))
              );
              if (patchRes.registration_epoch) {
                setPushTargetsEpoch(patchRes.registration_epoch);
              }
            }
            setPushDraftOverrides((current) => {
              if (!(id in current)) return current;
              const next = { ...current };
              delete next[id];
              return next;
            });
            delete pushDraftOpIdsRef.current[id];
          } catch (patchReason) {
            if (!mountedRef.current) return;
            const reqErr = patchReason as {
              status?: number;
              code?: string;
              data?: {
                code?: string;
                uncertain?: boolean;
                update_required?: boolean;
                refreshed?: PushTargetsApiResponse;
                error?: string;
              };
            };
            const errCode = clean(reqErr?.data?.code || reqErr?.code);
            if (
              reqErr?.status === 426 ||
              reqErr?.data?.update_required === true ||
              errCode === 'update_required'
            ) {
              applyPushTargetsResponse({ status: 'update_required', update_required: true });
              break;
            }
            if (
              reqErr?.status === 504 ||
              reqErr?.data?.uncertain === true ||
              errCode === 'sync_unavailable'
            ) {
              setPushUncertainIds((current) => ({ ...current, [id]: true }));
              setPushDraftOverrides((current) => {
                if (!(id in current)) return current;
                const next = { ...current };
                delete next[id];
                return next;
              });
              delete pushDraftOpIdsRef.current[id];
              showOysterunShellNotice(
                'Could not confirm the change. Reopen Host Preferences to check.',
                { error: true }
              );
            } else if (reqErr?.status === 409) {
              if (reqErr?.data?.refreshed) {
                applyPushTargetsResponse(reqErr.data.refreshed, {
                  preserveDrafts: true,
                  suppressErrorNotice: true,
                });
              } else {
                void loadPushTargets({ preserveDrafts: true, suppressErrorNotice: true });
              }
              setPushDraftOverrides((current) => {
                if (!(id in current)) return current;
                const next = { ...current };
                delete next[id];
                return next;
              });
              delete pushDraftOpIdsRef.current[id];
              showOysterunShellNotice(
                errorText(patchReason) ||
                  `Could not save "${target.display_label}" because its status changed. Review the latest list and try again.`,
                { error: true }
              );
            } else {
              // Keep draft & stable operation_id for this failed row so retry does not re-send succeeded rows.
              showOysterunShellNotice(
                errorText(patchReason) ||
                  `Could not save push setting for "${target.display_label}". Select Save to retry.`,
                { error: true }
              );
            }
          } finally {
            if (mountedRef.current) {
              setPushSavingIds((current) => {
                if (!(id in current)) return current;
                const next = { ...current };
                delete next[id];
                return next;
              });
            }
          }
        }
      }

      if (hasGeneralChangesToSend || Object.keys(submittedDebug).length) {
        try {
          const providers = await requestOysterunSessionSurface<{ providers?: Provider[] }>('/providers');
          setCatalog({ loaded: true, loading: false, error: '', providers: providers.providers || [] });
        } catch (providerError) {
          setCatalog((current) => ({
            ...current,
            loading: false,
            error: errorText(providerError) || 'Could not check providers. Reopen this page to check again.',
          }));
        }
      }
    } catch (reason) { setError(errorText(reason)); } finally { setSaving(false); }
  };
  const copyValue = async (value: string, label: string) => {
    if (!value) { showOysterunShellNotice(`${label} is unavailable.`, { error: true, durationMs: 3200 }); return; }
    try { await navigator.clipboard.writeText(value); showOysterunShellNotice(`Copied ${label}`); } catch (reason) {
      showOysterunShellNotice(errorText(reason) || `Could not copy ${label}.`, { error: true, durationMs: 4200 });
    }
  };

  // Connection.
  const managedStatus = ['ready', 'denied', 'pending'].includes(preferences?.managed_tunnel_status || '') ? String(preferences?.managed_tunnel_status) : 'disabled';
  const managedQuota = preferences?.managed_tunnel_quota;
  const managedStatusHint = managedStatus === 'denied'
    ? preferences?.managed_tunnel_status_detail || "Managed registration was denied. This Host's Tunnel URL is not reachable until registration succeeds."
    : managedStatus === 'pending'
      ? preferences?.managed_tunnel_status_detail || "Managed Connector is still retrying. The Host service runs locally, but its Tunnel URL is not reachable yet."
      : '';
  // P746 (Owner 2026-12-04): Oysterun and site traffic have their own monthly limits; one line each.
  const managedQuotaSplit = managedRelayUsageLines(managedQuota);
  const quotaHasUsage = Number.isFinite(managedQuota?.relay_egress_bytes) && Number.isFinite(managedQuota?.monthly_limit_bytes) && Number.isFinite(managedQuota?.percent_used);
  const managedQuotaUsage = quotaHasUsage
    ? `${formatBytes(managedQuota?.relay_egress_bytes || 0)} of ${formatBytes(managedQuota?.monthly_limit_bytes || 0)} (${(managedQuota?.percent_used || 0).toFixed(1)}%)`
    : '--';
  const managedQuotaHasAlert = ['warning', 'relay_suspended'].includes(managedQuota?.state || '')
    || ['warning', 'site_suspended'].includes(managedQuota?.site?.state || '')
    || Boolean(managedQuota?.error);
  const managedQuotaStatus = managedQuotaSplit.length
    ? (managedQuotaHasAlert ? managedRelayUsageStatus(managedQuota) : '')
    : managedQuota?.state === 'relay_suspended'
    ? 'Monthly Bootstrap and TURN egress limit reached. STUN and Direct remain available; Bootstrap and new TURN credentials resume next UTC month.'
    : managedQuota?.state === 'warning'
      ? 'Bootstrap and TURN egress has reached the 80% warning threshold.'
      : managedQuota?.error
        ? 'Bootstrap and TURN egress usage is temporarily unavailable.'
        : '';
  const diagnosticsHost = (diagnostics?.host || {}) as Record<string, any>;
  const diagnosticsBrowser = (diagnostics?.browser || {}) as Record<string, any>;
  const diagnosticsPeer = Array.isArray(diagnosticsHost.peers) ? diagnosticsHost.peers[0] || null : null;
  const transitions = Array.isArray(diagnosticsHost.recent_transitions) ? diagnosticsHost.recent_transitions : [];
  const lastTransition = transitions[transitions.length - 1] || null;
  const browserAccounting = (diagnosticsBrowser.transport_accounting || {}) as Record<string, any>;
  const hostAccounting = (diagnosticsHost.transport_accounting || {}) as Record<string, any>;
  const count = (value: unknown) => Number(value || 0).toLocaleString();
  const endpointBytes = Object.entries((hostAccounting.endpoint_response_bytes || {}) as Record<string, unknown>)
    .filter(([, bytes]) => Number(bytes) > 0).map(([endpoint, bytes]) => `${endpoint} ${formatBytes(Number(bytes))}`).join(' · ');
  const diagnosticRows: Array<[string, string, string]> = [
    ['Current path', 'path', diagnosticsPeer?.selected_path || (diagnosticsBrowser.active_path_kind === 'bootstrap' ? 'bootstrap' : diagnosticsBrowser.active_path_kind) || '--'],
    ['Connection state', 'state', diagnosticsPeer?.peer_state || diagnosticsBrowser.browser_peer_state || (diagnosticsBrowser.active_path_kind === 'bootstrap' ? 'available' : '--')],
    ['Last transition', 'transition', lastTransition?.event_type || '--'],
    ['Initiated by', 'initiator', lastTransition?.initiator || '--'],
    ['Reason', 'reason', lastTransition?.reason || '--'],
    ['Last changed', 'changed-at', lastTransition?.at || diagnostics?.recorded_at || '--'],
    ['Browser requests', 'browser-requests', diagnostics ? `Bootstrap ${count(browserAccounting.bootstrap_request_count)} · DataChannel ${count(browserAccounting.datachannel_request_count)} · Direct ${count(browserAccounting.direct_request_count)}` : '--'],
    ['Matrix sync', 'matrix-sync', diagnostics ? `Bootstrap ${count(browserAccounting.matrix_sync_bootstrap_count)} · DataChannel ${count(browserAccounting.matrix_sync_datachannel_count)} · Host DataChannel ${count(hostAccounting.matrix_sync_datachannel_count)}` : '--'],
    ['Session snapshots', 'session-snapshot', diagnostics ? `Bootstrap ${count(browserAccounting.session_snapshot_bootstrap_count)} · DataChannel ${count(browserAccounting.session_snapshot_datachannel_count)} · Host DataChannel ${count(hostAccounting.session_snapshot_datachannel_count)}` : '--'],
    ['Host DataChannel', 'host-datachannel', diagnostics ? `${count(hostAccounting.datachannel_request_count)} requests · ${formatBytes(Number(hostAccounting.datachannel_response_bytes || 0))}` : '--'],
    ['DataChannel bytes by endpoint', 'endpoint-bytes', diagnostics ? endpointBytes || 'No response bytes' : '--'],
  ];
  const persistedRemoteEnabled = preferences?.managed_tunnel_enabled === true;
  const runtimeRemoteEnabled =
    typeof preferences?.remote_runtime_enabled === 'boolean'
      ? preferences.remote_runtime_enabled
      : persistedRemoteEnabled;
  const isLocalOnly = !runtimeRemoteEnabled;
  const selfHostedActiveSaved = Boolean(
    preferences?.self_hosted?.self_hosted_enabled && clean(preferences?.self_hosted?.self_hosted_url)
  );
  const selfHostedDualModeActive = !isLocalOnly && selfHostedActiveSaved;
  const suspended = ['account_suspended', 'host_abuse_suspended', 'connectivity_route_suspended'].includes(
    preferences?.managed_tunnel_status_reason || ''
  );
  const managedQrCandidate =
    !isLocalOnly && managedStatus === 'ready' && !suspended
      ? clean(preferences?.custom_host_url) ||
        clean(preferences?.host_address) ||
        clean(preferences?.managed_endpoint)
      : '';
  const selfHostedQrCandidate = selfHostedActiveSaved
    ? clean(preferences?.self_hosted?.self_hosted_url)
    : preferences?.self_hosted
      ? ''
      : clean(preferences?.self_hosted_dashboard_url);
  const prefersRelay =
    selfHostedDualModeActive &&
    preferences?.self_hosted?.self_hosted_qr_target_preference === 'managed_tunnel';
  const pairingQrTargetUrl = resolvePhoneReachablePairingUrl(
    prefersRelay ? [managedQrCandidate] : [selfHostedQrCandidate, managedQrCandidate]
  );
  const expectedPairingQrTargetKind: 'managed_tunnel' | 'self_hosted' | undefined = prefersRelay
    ? 'managed_tunnel'
    : selfHostedQrCandidate && pairingQrTargetUrl === selfHostedQrCandidate
      ? 'self_hosted'
      : managedQrCandidate && pairingQrTargetUrl === managedQrCandidate
        ? 'managed_tunnel'
        : undefined;
  const showQrSetupHint = Boolean(
    preferences &&
      !loading &&
      !error &&
      preferences.account?.bound === false &&
      !pairingQrTargetUrl &&
      !preferences.self_hosted?.self_hosted_configured &&
      !preferences.self_hosted?.self_hosted_enabled &&
      !selfHostedDirty &&
      isLocalOnly &&
      !persistedRemoteEnabled &&
      !suspended
  );
  const qrStatus =
    pairingQrTargetUrl || showQrSetupHint || selfHostedDirty
      ? ''
      : loading
        ? 'Checking…'
        : error
          ? 'Could not load remote settings'
          : suspended
            ? 'Relay suspended'
            : managedStatus === 'pending'
              ? 'Waiting for Remote Access…'
              : isLocalOnly && preferences?.account?.bound && !persistedRemoteEnabled
                ? 'Remote access is off'
                : 'Remote access unavailable';
  useEffect(() => {
    // P852 security: if the resolved Pairing QR target changes while the HTTP confirmation overlay
    // is open (e.g. saved URL changed or toggle switched), invalidate prior consent immediately.
    if (pendingHttpQrTargetUrl && pendingHttpQrTargetUrl !== pairingQrTargetUrl) {
      setPendingHttpQrTargetUrl(null);
    }
  }, [pendingHttpQrTargetUrl, pairingQrTargetUrl]);
  const cancelPairingQrOnHost = async (enrollmentId: string) => {
    const normalizedId = clean(enrollmentId);
    if (!normalizedId) return;
    // P901 H01: Track pending cancel ID BEFORE sending the request and retain it until Host confirms HTTP 200.
    pendingCancelQrEnrollmentIdsRef.current.add(normalizedId);
    try {
      await requestOysterunSessionSurface('/auth/pairing-qr/cancel', {
        method: 'POST',
        body: JSON.stringify({ enrollment_id: normalizedId }),
      });
      pendingCancelQrEnrollmentIdsRef.current.delete(normalizedId);
    } catch (reason) {
      showOysterunShellNotice(
        errorText(reason, {
          fallback:
            'Could not invalidate the previous QR code on the Host. Check your connection and try again.',
        }),
        { error: true }
      );
    }
  };
  const handleAllowKeyToggle = (nextChecked: boolean) => {
    const previousEnrollmentId = clean(qr?.enrollment_id);
    qrFlowGenRef.current += 1;
    setAllowKey(nextChecked);
    if (qr) {
      setQrGeneratedOnce(true);
      setQr(null);
      setQrError('');
      if (previousEnrollmentId) {
        pendingCancelQrEnrollmentIdsRef.current.add(previousEnrollmentId);
        if (!nextChecked) {
          // P901 R6 / H01 (Owner 1059908 A): unchecking immediately invalidates the unused QR on Host,
          // while retaining the enrollment ID in pendingCancelQrEnrollmentIdsRef until confirmed.
          void cancelPairingQrOnHost(previousEnrollmentId);
        }
      }
    }
  };
  const performGenerateQr = async () => {
    if (qrLoadingRef.current || qrLoading) return;
    qrLoadingRef.current = true;
    const gen = (qrFlowGenRef.current += 1);
    const activeId = clean(qr?.enrollment_id);
    if (activeId) {
      pendingCancelQrEnrollmentIdsRef.current.add(activeId);
    }
    const replaceIds = Array.from(pendingCancelQrEnrollmentIdsRef.current);
    setQrLoading(true); setQrError(''); setQr(null);
    try {
      const generated = await requestOysterunSessionSurface<LoginQr>('/auth/pairing-qr', {
        method: 'POST',
        body: JSON.stringify({
          allow_device_key: allowKey,
          ...(pairingQrTargetUrl ? { expected_target_url: pairingQrTargetUrl } : {}),
          ...(expectedPairingQrTargetKind ? { expected_target_kind: expectedPairingQrTargetKind } : {}),
          ...(replaceIds.length > 0
            ? {
                replace_enrollment_id: replaceIds[0],
                replace_enrollment_ids: replaceIds,
              }
            : {}),
        }),
      });
      // Host atomically invalidated every ID in replaceIds before issuing generated.
      for (const oldId of replaceIds) {
        pendingCancelQrEnrollmentIdsRef.current.delete(oldId);
      }
      if (gen !== qrFlowGenRef.current) {
        // A newer user action (e.g. checkbox toggle or target switch) superseded this in-flight response;
        // invalidate the newly minted QR so it never becomes an orphaned active credential.
        const orphanedId = clean(generated?.enrollment_id);
        if (orphanedId) {
          void cancelPairingQrOnHost(orphanedId);
        }
        return;
      }
      setQr(generated);
      setQrRenderSeq((seq) => seq + 1);
      setQrGeneratedOnce(true);
      setRestartStatus('');
    } catch (reason) {
      if (gen === qrFlowGenRef.current) {
        setQrError(errorText(reason));
        setQr(null);
      }
    } finally {
      qrLoadingRef.current = false;
      setQrLoading(false);
    }
  };
  const generateQr = () => {
    if (qrLoading || selfHostedDirty || !pairingQrTargetUrl) return;
    if (isNonLoopbackHttpUrl(pairingQrTargetUrl)) {
      setPendingHttpQrTargetUrl(pairingQrTargetUrl);
      return;
    }
    void performGenerateQr();
  };
  const selfHostedValidation = validateSelfHostedDraftUrls(
    selfHostedUrlDraft,
    selfHostedSitesUrlDraft
  );
  const syncSelfHostedFromServer = (
    shData?: SelfHostedPreferencesState | null,
    nextPrefs?: Preferences | null
  ) => {
    if (nextPrefs) setPreferences(nextPrefs);
    if (shData) {
      setSelfHostedEnabledDraft(shData.self_hosted_enabled === true);
      setSelfHostedUrlDraft(clean(shData.self_hosted_url));
      setSelfHostedSitesUrlDraft(clean(shData.self_hosted_sites_url));
      setSelfHostedAgentPrefDraft(
        shData.self_hosted_agent_url_preference === 'managed_tunnel' ? 'managed_tunnel' : 'self_hosted'
      );
      setSelfHostedQrPrefDraft(
        shData.self_hosted_qr_target_preference === 'managed_tunnel' ? 'managed_tunnel' : 'self_hosted'
      );
    }
    if (typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new window.Event('oysterun:refresh-host-origins'));
      } catch {
        // Ignore restricted/headless event environments.
      }
    }
  };
  const saveSelfHosted = async (overrideEnabled?: boolean) => {
    if (disabled || selfHostedSaving || selfHostedClearing) return;
    if (!selfHostedValidation.valid) {
      showOysterunShellNotice(selfHostedValidation.error, { error: true });
      return;
    }
    const targetEnabled =
      typeof overrideEnabled === 'boolean'
        ? overrideEnabled
        : selfHostedValidation.normalizedUrl
          ? selfHostedEnabledDraft || !selfHostedServerState?.self_hosted_configured
          : false;
    setSelfHostedSaving(true);
    try {
      const result = await requestOysterunSessionSurface<
        SelfHostedPreferencesState & { preferences?: Preferences }
      >('/dev/self-hosted', {
        method: 'PUT',
        body: JSON.stringify({
          self_hosted_enabled: targetEnabled,
          self_hosted_url: selfHostedValidation.normalizedUrl,
          self_hosted_sites_url: selfHostedValidation.normalizedSitesUrl,
          self_hosted_agent_url_preference: selfHostedAgentPrefDraft,
          self_hosted_qr_target_preference: selfHostedQrPrefDraft,
        }),
      });
      const nextSh = result.preferences?.self_hosted || result;
      syncSelfHostedFromServer(nextSh, result.preferences || null);
      if (
        clean(nextSh?.self_hosted_url) !== selfHostedServerUrl ||
        clean(nextSh?.self_hosted_sites_url) !== selfHostedServerSitesUrl
      ) {
        setSelfHostedVerifiedText('');
      }
      const managedStateLabel = isLocalOnly ? 'disabled' : 'enabled';
      if (nextSh?.self_hosted_enabled && nextSh?.self_hosted_url) {
        const noticeText = nextSh.self_hosted_sites_url
          ? `Your domains for Oysterun (${nextSh.self_hosted_url}) and Websites (${nextSh.self_hosted_sites_url}) are available now. Managed Tunnel remains unchanged (${managedStateLabel}).`
          : `Your domain for Oysterun (${nextSh.self_hosted_url}) is available now. Managed Tunnel remains unchanged (${managedStateLabel}).`;
        showOysterunShellNotice(noticeText);
      } else {
        showOysterunShellNotice(
          `Self-hosted access disabled. Managed Tunnel remains unchanged (${managedStateLabel}).`
        );
      }
    } catch (reason) {
      showOysterunShellNotice(
        errorText(reason, { fallback: 'Could not save self-hosted configuration.' }),
        { error: true }
      );
    } finally {
      setSelfHostedSaving(false);
    }
  };
  const testSelfHosted = async () => {
    if (disabled || selfHostedTesting) return;
    if (!selfHostedValidation.valid || !selfHostedValidation.normalizedUrl) {
      showOysterunShellNotice(
        selfHostedValidation.error || 'Enter an App URL to test.',
        { error: true }
      );
      return;
    }
    setSelfHostedTesting(true);
    setSelfHostedTestSlow(false);
    if (selfHostedTestTimerRef.current !== null) {
      window.clearTimeout(selfHostedTestTimerRef.current);
    }
    selfHostedTestTimerRef.current = window.setTimeout(() => {
      setSelfHostedTestSlow(true);
    }, 5000);
    try {
      const result = await requestOysterunSessionSurface<{
        ok?: boolean;
        summary?: string;
        verified_at?: string;
        dashboard?: { ok?: boolean; message?: string; url?: string };
        websites?: { ok?: boolean; message?: string; url?: string } | null;
      }>('/dev/self-hosted/test', {
        method: 'POST',
        body: JSON.stringify({
          self_hosted_url: selfHostedValidation.normalizedUrl,
          self_hosted_sites_url: selfHostedValidation.normalizedSitesUrl,
        }),
      });
      if (result?.ok) {
        const summary = result.summary || `Verified ${selfHostedValidation.normalizedUrl}`;
        setSelfHostedVerifiedText(`✓ ${summary}`);
        showOysterunShellNotice(summary);
      } else {
        setSelfHostedVerifiedText('');
        const detail =
          result?.dashboard?.ok === false
            ? result.dashboard.message
            : result?.websites?.ok === false
              ? result.websites.message
              : result?.summary || 'Self-hosted connectivity test failed.';
        showOysterunShellNotice(detail || 'Self-hosted connectivity test failed.', { error: true });
      }
    } catch (reason) {
      setSelfHostedVerifiedText('');
      showOysterunShellNotice(
        errorText(reason, { fallback: 'Could not test self-hosted connectivity.' }),
        { error: true }
      );
    } finally {
      if (selfHostedTestTimerRef.current !== null) {
        window.clearTimeout(selfHostedTestTimerRef.current);
        selfHostedTestTimerRef.current = null;
      }
      setSelfHostedTestSlow(false);
      setSelfHostedTesting(false);
    }
  };
  const clearSelfHosted = async () => {
    if (disabled || selfHostedClearing || selfHostedSaving) return;
    setSelfHostedClearing(true);
    try {
      const result = await requestOysterunSessionSurface<
        SelfHostedPreferencesState & { preferences?: Preferences }
      >('/dev/self-hosted/clear', { method: 'POST', body: '{}' });
      setSelfHostedVerifiedText('');
      syncSelfHostedFromServer(result.preferences?.self_hosted || result, result.preferences || null);
      showOysterunShellNotice('Self-hosted URLs cleared. Local access continues normally.');
    } catch (reason) {
      showOysterunShellNotice(
        errorText(reason, { fallback: 'Could not clear self-hosted configuration.' }),
        { error: true }
      );
    } finally {
      setSelfHostedClearing(false);
    }
  };
  useEffect(
    () => () => {
      if (selfHostedTestTimerRef.current !== null) {
        window.clearTimeout(selfHostedTestTimerRef.current);
      }
    },
    []
  );
  // beta.32 restartHostFromPreferences; the shared handoff owns the request,
  // the follow, the countdown and the sign-in gate signal.
  // P450: Restart Host goes straight to the overlay's step progress. While an
  // operation needs a manual check it is disabled (final UI G3).
  const restartHost = () => {
    if (restartLoading || loading || saving || isOysterunUpdateOperationBlocking(update) || !preferences?.host_restart_supported) return;
    if (dirty) { setRestartStatus('Save Host Preferences changes before restarting Host.'); setQrError(''); return; }
    setRestartStatus(''); setQrError('');
    lifecycleController.restartHost(update);
  };

  // Voice Input.
  const voice = preferences?.voice_input || {};
  const voiceModel = clean(voice.model) || 'gpt-4o-transcribe';
  const tokenConfigured = voice.token_configured === true;
  const pendingReplacement = Boolean(voiceToken.trim());
  const canEnableVoice = voice.can_enable === true;
  const voiceBusy = disabled || voiceTestRunning || voiceTokenClearing;
  const voiceClientWarning = (() => {
    if (isIOS) {
      if (nativeAppVersion.loaded && isVersionBefore(nativeAppVersion.version, VOICE_INPUT_MINIMUM_NATIVE_APP_VERSION)) {
        return `Voice Input recording requires Oysterun App 1.6 or newer. This App is ${nativeAppVersion.version}. Update the App before using this feature.`;
      }
      return Capacitor.isPluginAvailable('OysterunVoiceRecorder') ? '' : 'This Oysterun app build does not include native voice recording. Token testing remains available here.';
    }
    // P598: the Android App records natively too; its version has no Voice Input minimum yet.
    if (isOysterunAndroidApp()) {
      return Capacitor.isPluginAvailable('OysterunVoiceRecorder') ? '' : 'This Oysterun app build does not include native voice recording. Token testing remains available here.';
    }
    if (window.isSecureContext !== true) return 'Microphone recording requires HTTPS or a supported native app. Token testing remains available here.';
    if (!navigator.mediaDevices?.getUserMedia) return 'This browser does not expose microphone recording. Token testing remains available here.';
    if (typeof MediaRecorder === 'undefined') return 'This browser does not support the required recorder. Token testing remains available here.';
    return '';
  })();
  const resetVoiceTest = () => { setVoiceTestStatus(''); setVoiceTestError(''); setVoiceTranscript(''); setVoiceLatencyMs(null); };
  const applyVoicePayload = (next?: VoiceInput) => {
    if (!next) return;
    setPreferences((current) => current ? { ...current, voice_input: next } : current);
    if (baselineRef.current) baselineRef.current = { ...baselineRef.current, voiceInputEnabled: next.enabled === true };
    patch({ voiceInputEnabled: next.enabled === true });
  };
  const testVoice = async () => {
    const candidate = voiceToken.trim();
    if (voiceTestRunning) return;
    if (candidate && candidate.length < 10) { setVoiceTestStatus(''); setVoiceTestError('Enter a complete OpenAI API token before testing.'); return; }
    if (!candidate && !tokenConfigured) return;
    setVoiceTestRunning(true); resetVoiceTest(); setVoiceTestStatus('Testing sample...'); setError('');
    try {
      const result = await requestOysterunSessionSurface<{ transcript?: string; sample_exact?: boolean; duration_ms?: number; voice_input?: VoiceInput }>(
        '/dev/preferences/voice-input/test', { method: 'POST', body: JSON.stringify(candidate ? { openai_api_token: candidate } : {}) }
      );
      let nextVoice = result.voice_input;
      // P810 item 6: when Test & Save passes sample validation, automatically check and save Enable Voice Input.
      let autoEnabled = false;
      if (nextVoice?.can_enable === true && nextVoice?.enabled !== true) {
        try {
          const saved = await requestOysterunSessionSurface<{ preferences?: Preferences }>(
            '/dev/preferences',
            { method: 'PUT', body: JSON.stringify({ voice_input: { enabled: true, token_action: 'retain' } }) }
          );
          if (saved?.preferences?.voice_input) nextVoice = saved.preferences.voice_input;
          else nextVoice = { ...nextVoice, enabled: true, available: true };
          autoEnabled = true;
        } catch {
          // Keep validated token; user can still toggle Enable Voice Input manually.
        }
      }
      applyVoicePayload(nextVoice);
      setVoiceToken('');
      setVoiceTestStatus(
        result.sample_exact === true
          ? autoEnabled
            ? 'Token saved and Voice Input enabled. Exact sample match.'
            : 'Token saved. Exact sample match.'
          : autoEnabled
            ? 'Token saved and Voice Input enabled. Sample completed; review the actual transcript.'
            : 'Token saved. Sample completed; review the actual transcript.'
      );
      setVoiceTranscript(result.transcript || '');
      setVoiceLatencyMs(Number.isFinite(Number(result.duration_ms)) ? Number(result.duration_ms) : null);
    } catch (reason) {
      setVoiceTestStatus(''); setVoiceTestError(errorText(reason) || 'Voice Input token test failed.'); setVoiceTranscript(''); setVoiceLatencyMs(null);
    } finally { setVoiceTestRunning(false); void loadVoiceUsage(); }
  };
  const removeVoiceToken = async () => {
    if (voiceBusy || !tokenConfigured) return;
    if (!(await ask({ title: 'Remove the saved OpenAI API token and disable Voice Input?', action: 'Remove token', danger: true }))) return;
    setVoiceToken(''); setVoiceTokenClearing(true); resetVoiceTest(); setVoiceTestStatus('Clearing saved token...');
    try {
      const response = await requestOysterunSessionSurface<{ preferences?: Preferences }>('/dev/preferences', { method: 'PUT', body: JSON.stringify({ voice_input: { enabled: false, token_action: 'clear' } }) });
      applyVoicePayload(response.preferences?.voice_input);
      setVoiceTestStatus('Saved token cleared.');
    } catch (reason) { setVoiceTestStatus(''); setVoiceTestError(errorText(reason) || 'Could not clear the Voice Input token.'); }
    finally { setVoiceTokenClearing(false); }
  };
  const voiceTokenStatus = pendingReplacement
    ? tokenConfigured ? 'New token entered. Test & Save Token to replace the saved token, or discard this draft.' : 'New token entered. Run Test & Save Token.'
    : tokenConfigured ? (voice.token_validated === true ? '' : 'Saved token requires validation.') : 'No token saved.';
  const voiceAvailability = voice.available
    ? ''
    : pendingReplacement
      ? voiceInputEnabled ? 'The saved token remains active. Test or discard the replacement draft.' : 'Test or discard the replacement draft before enabling Voice Input.'
      : canEnableVoice ? 'Token validation passed. Enable Voice Input and save Preferences.' : 'Test and save a valid OpenAI API token first.';
  const voiceToggleDisabled = voiceBusy || (!voiceInputEnabled && (!canEnableVoice || pendingReplacement));
  const voiceTestCopy = voiceTestError || voiceTestStatus;
  const usageLoading = voiceUsage.loading && !voiceUsage.usage;
  const usageLine = (label: string, windowId: string) => usageLoading ? `${label}: Loading usage...` : formatUsageSummary(label, voiceUsage.usage?.windows?.[windowId]);

  // Update.
  const updateNewest = update?.newest_version || update?.latest_version || '';
  const updateCanRun = update?.update_supported === true && update?.update_available === true;
  // beta.32 renderHostPreferences: a restart operation's error/phase belongs to Restart Host.
  const restartOperation = update?.update_operation?.transaction_kind === 'restart_only';
  const updateOperationBlocking = isOysterunUpdateOperationBlocking(update);
  const updateOperationRunning = isOysterunUpdateOperationRunning(update);
  const updatePhase = getOysterunUpdatePhase(update, { updateRunning, updateStatus: handoff.updateStatus });
  const recoveryAction = update?.recovery_plan?.user_action || null;
  const restartStatusCopy = handoff.restartStatus || restartStatus;
  const restartBlockedByUpdate = updateOperationBlocking;
  // P450: only the true exceptions keep an entry here: "Go back to <version>"
  // and the diagnostic summary. Interrupted operations finish by themselves.
  const lifecycleFailureDiagnosticVisible = hasOysterunLifecycleFailure(observedLifecycleOperation);
  const restartRecoveryVisible = restartOperation && recoveryAction?.kind === 'export_diagnostics';
  // P772 recovery prompt: a state Oysterun cannot recover by itself offers a prompt for the user's coding agent.
  const recoveryPromptText = recoveryAction?.kind === 'export_diagnostics' && typeof recoveryAction.recovery_prompt === 'string'
    ? recoveryAction.recovery_prompt : '';
  const copyRecoveryPrompt = () => {
    void navigator.clipboard.writeText(recoveryPromptText).then(
      () => showOysterunShellNotice(OYSTERUN_RECOVERY_PROMPT_COPIED),
      (reason) => showOysterunShellNotice(errorText(reason) || 'Could not copy the recovery prompt.', { error: true, durationMs: 4200 }));
  };
  const updateRecoveryVisible = Boolean((recoveryAction || lifecycleFailureDiagnosticVisible) && !restartOperation);
  // beta.32 betaUpdateVisible / betaUpdateCanRun and the beta confirmation (renderHostPreferences 30061-30330).
  const betaUpdateVisible = preferences?.debug_host_preferences_beta_update_enabled === true;
  const betaUpdateCanRun = betaUpdateVisible && isOysterunBetaInstallAvailable(betaUpdate);
  const betaVersion = String(betaUpdate?.beta_version || betaUpdate?.target_version || '');
  const betaConfirmation = handoff.betaConfirmation;
  const recoveryConfirmation = handoff.recoveryConfirmation;
  const confirmationCanRun = recoveryConfirmation
    ? recoveryAction?.kind === lifecycle.confirmationMode
    : betaConfirmation ? betaUpdateCanRun : updateCanRun;
  const updateConfirmationVisible = updateConfirmation && !(betaConfirmation ? betaChecking : updateChecking) && !updateRunning
    && (!updateOperationBlocking || recoveryConfirmation) && confirmationCanRun;
  const lifecycleOverlay = describeOysterunLifecycleOverlay({ state: lifecycle, update, nowMs: lifecycleProgressNow,
    reconnectState: hostAuthReconnectState });
  const betaPending = betaChecking || betaRefreshing;
  const betaStatusCopy = handoff.betaStatus || betaStatus || clean(betaUpdate?.error) || (!betaUpdateVisible ? ''
    : betaChecking ? 'Checking Beta...'
    : betaRefreshing ? 'Refreshing Beta...'
    : betaUpdate?.relation === 'installed' ? 'This beta version is already installed.'
    : betaUpdate?.relation === 'older' ? `Beta ${betaVersion} is older than the installed version.`
    : betaUpdate?.update_supported === false ? 'Beta install is unavailable on this stack.'
    : betaUpdate?.relation === 'newer' ? `Beta ${betaVersion} is available.`
    : 'Check Beta to query npm.');
  const updateStatusCopy = handoff.updateStatus || updateStatus || (!restartOperation && update?.error) || (update?.update_available === true
    ? `Oysterun ${updateNewest} is available.`
    : updateNewest ? 'Oysterun is up to date.'
    : update?.update_supported === false ? 'Update & Restart is unavailable on this stack.' : 'Click Check for updates to query npm.');
  const showUpdateError = useCallback((message: string, key: string) => {
    if (!message) return;
    const notice = message.includes(UPDATE_MEMORY_ERROR_PREFIX) ? <>{message}{' '}<a href={UPDATE_MEMORY_HELP_URL} target="_blank" rel="noreferrer">Add Linux swap</a></> : message;
    showOysterunShellNotice(notice, { error: true, dedupeKey: key });
  }, []);
  useEffect(() => { showUpdateError(handoff.updateError || updateError, 'host-update-error'); }, [handoff.updateError, showUpdateError, updateError]);
  useEffect(() => { showUpdateError(handoff.betaError || betaError, 'host-beta-update-error'); }, [betaError, handoff.betaError, showUpdateError]);
  const checkUpdate = async () => {
    if (updateChecking || updateRunning) return;
    lifecycleController.cancelUpdateConfirmation();
    setUpdateChecking(true); setUpdateStatus('Checking npm for updates...'); setUpdateError('');
    try {
      const result = await requestOysterunSessionSurface<UpdatePayload>('/admin/update-check', { method: 'POST', body: JSON.stringify({ source: 'manual' }) });
      setUpdate(result); setUpdateStatus('');
    } catch (reason) { setUpdateStatus(''); setUpdateError(errorText(reason)); } finally { setUpdateChecking(false); }
  };
  // beta.32 openOysterunUpdateConfirmation / confirmOysterunUpdateRestart through the shared handoff.
  const openUpdateConfirmation = () => {
    setUpdateStatus(''); setUpdateError('');
    lifecycleController.openUpdateConfirmation(update);
  };
  const runUpdate = () => {
    if (betaConfirmation ? betaChecking : updateChecking) return;
    setUpdateStatus(''); setUpdateError(''); setBetaStatus(''); setBetaError('');
    lifecycleController.confirmUpdate(update, betaUpdate);
  };
  // beta.32 checkOysterunBetaUpdate (index.template.html:30829-30887).
  const checkBeta = async ({ quiet = false, background = false } = {}) => {
    const guard = betaCheckRef.current;
    if (guard.inFlight || updateRunning || isOysterunUpdateOperationBlocking(update)) return;
    guard.inFlight = true;
    const cached = guard.cached;
    if (!background) lifecycleController.cancelUpdateConfirmation();
    setBetaChecking(!cached); setBetaRefreshing(cached); setBetaError('');
    setBetaStatus(quiet ? '' : cached ? 'Refreshing Beta...' : 'Checking Beta...');
    try {
      const data = await requestOysterunSessionSurface<UpdatePayload>('/admin/update-beta-check', { method: 'POST', body: '{}' });
      const result = data && typeof data === 'object' ? data : null;
      guard.cached = Boolean(result?.beta_version || result?.target_version);
      setBetaUpdate(result); setBetaStatus(''); setBetaError('');
    } catch (reason) {
      setBetaStatus(''); setBetaError('Could not check Beta.');
      console.warn('Could not check Oysterun Beta', reason);
    } finally { guard.inFlight = false; setBetaChecking(false); setBetaRefreshing(false); }
  };
  const checkBetaRef = useRef(checkBeta);
  checkBetaRef.current = checkBeta;
  // beta.32 runOysterunBetaUpdate: opens the shared confirmation for the exact beta version.
  const openBetaConfirmation = () => {
    if (!betaUpdateVisible || betaChecking) return;
    setUpdateStatus(''); setUpdateError(''); setBetaStatus(''); setBetaError('');
    lifecycleController.openBetaConfirmation(update, betaUpdate);
  };
  const downloadRecoveryDiagnostic = async () => {
    if (recoveryDiagnosticLoading || (!recoveryAction && !lifecycleFailureDiagnosticVisible)) return;
    setRecoveryDiagnosticLoading(true); setRecoveryDiagnosticStatus('Preparing a redacted diagnostic summary...');
    try {
      const { blob } = await requestOysterunSessionSurfaceDownload('/admin/lifecycle-diagnostics');
      const saved = await saveOysterunFile(blob, 'oysterun-host-recovery-diagnostic.json');
      setRecoveryDiagnosticStatus(
        saved.where === 'downloads'
          ? `Redacted diagnostic summary saved to Downloads (${saved.filename}). The current Host was not changed.`
          : 'Redacted diagnostic summary downloaded. The current Host was not changed.'
      );
    } catch (reason) {
      setRecoveryDiagnosticStatus(`Could not download the diagnostic summary: ${errorText(reason)}`);
    } finally { setRecoveryDiagnosticLoading(false); }
  };
  const runCardRecovery = () => {
    if (recoveryAction?.kind === 'export_diagnostics') { void downloadRecoveryDiagnostic(); return; }
    if (recoveryAction?.kind === 'restore_and_restart') lifecycleController.openRecoveryConfirmation(update);
  };

  // Session Workspace Restore (P808: collapsible Previous Sessions, filter out Live Sessions,
  // support Restore all + per-row Restore, keep auto-restore toggle outside).
  const desiredRestore = preferences?.desired_open_restore || {};
  const restoreSessions = Array.isArray(desiredRestore.sessions) ? desiredRestore.sessions : [];
  const pendingRestoreSessions = restoreSessions.filter((entry) => entry.is_live !== true && entry.state !== 'ready');
  const restorablePendingSessions = pendingRestoreSessions.filter((entry) => entry.state !== 'failed');
  const liveRestoreCount = typeof desiredRestore.live_count === 'number'
    ? desiredRestore.live_count
    : restoreSessions.filter((entry) => entry.is_live === true || entry.state === 'ready').length;
  const restoreFailures = pendingRestoreSessions.filter((entry) => entry.state === 'failed');
  const restoreStatusCopy = restoreStatus || (desiredRestore.running === true
    ? 'Restoring previous Sessions...'
    : restoreFailures.length > 0
      ? `${restoreFailures.length} Session restore failed.`
      : '');
  const restoreProviderLabel = (provider?: string) => {
    if (provider === 'xai') return 'Grok';
    if (provider === 'agy') return 'Antigravity';
    if (provider === 'opencode') return 'OpenCode';
    if (provider === 'codex') return 'Codex';
    if (provider === 'claude') return 'Claude';
    return clean(provider);
  };
  const restoreFolderLabel = (folder?: string) => {
    const trimmed = clean(folder).replace(/\/+$/, '');
    if (!trimmed) return '';
    return trimmed.split('/').pop() || trimmed;
  };
  const restorePrevious = async (sessionId?: string, sessionLabel?: string) => {
    if (restoreLoading || restoringSessionId) return;
    const displayName = sessionLabel || sessionId || '';
    const targetIds = sessionId
      ? [sessionId]
      : (restorablePendingSessions.length ? restorablePendingSessions : pendingRestoreSessions)
          .map((entry) => clean(entry.session_id))
          .filter(Boolean);
    if (sessionId) {
      setRestoringSessionId(sessionId);
      setRestoreStatus(`Restoring ${displayName}...`);
    } else {
      setRestoreLoading(true);
      setRestoreStatus('Restoring previous Sessions...');
    }
    try {
      const result = (await requestOysterunSessionSurface('/sessions/restore-previous', {
        method: 'POST',
        ...(sessionId
          ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: sessionId }) }
          : { body: '{}' }),
      })) as {
        restore?: Preferences['desired_open_restore'];
        skipped?: Array<{ session_id?: string; reason?: string }>;
      };
      const nextRestore = result.restore || null;
      setPreferences((current) => (current ? { ...current, desired_open_restore: nextRestore } : current));
      const nextSessions = Array.isArray(nextRestore?.sessions) ? nextRestore.sessions : [];
      const byId = new Map(nextSessions.map((entry) => [clean(entry.session_id), entry]));
      const skippedReasons = new Map(
        (Array.isArray(result.skipped) ? result.skipped : []).map((entry) => [
          clean(entry.session_id),
          clean(entry.reason),
        ])
      );
      const isLiveNow = (entry: (typeof nextSessions)[number] | undefined) =>
        Boolean(entry && entry.state !== 'failed' && (entry.is_live === true || entry.state === 'ready'));
      const formatSingleFailure = (entry: (typeof nextSessions)[number] | undefined) => {
        const rawCode = clean(entry?.restore_failed_reason || entry?.error);
        if (!rawCode) return `Couldn't restore ${displayName}. Try again.`;
        const mappedRestore = oysterunRestoreFailureReason(rawCode, entry?.oom_confirmed);
        const isUnmappedSnakeCase = mappedRestore === rawCode && /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/i.test(rawCode);
        if (mappedRestore && mappedRestore !== 'Unknown reason' && !isUnmappedSnakeCase) {
          const cleanReason = mappedRestore.replace(/\.+$/, '');
          return `Couldn't restore ${displayName} (${cleanReason}).`;
        }
        const translated = oysterunTranslateUserError(rawCode, { fallback: '' });
        if (translated && translated !== 'Something went wrong. Try again.') {
          const cleanReason = translated.replace(/\.+$/, '');
          return `Couldn't restore ${displayName} (${cleanReason}).`;
        }
        return `Couldn't restore ${displayName}. Try again.`;
      };

      if (sessionId) {
        const entry = byId.get(sessionId);
        if (skippedReasons.get(sessionId) === 'already_live') {
          setRestoreStatus('');
          showOysterunShellNotice(`${displayName} is already running.`);
        } else if (isLiveNow(entry)) {
          setRestoreStatus('');
          showOysterunShellNotice(`Restored ${displayName}.`);
        } else {
          const failureMsg = formatSingleFailure(entry);
          setRestoreStatus(failureMsg);
          showOysterunShellNotice(failureMsg, { error: true });
        }
      } else {
        let restoredCount = 0;
        let alreadyLiveCount = 0;
        let failedCount = 0;
        for (const id of targetIds) {
          if (skippedReasons.get(id) === 'already_live') {
            alreadyLiveCount += 1;
          } else if (isLiveNow(byId.get(id))) {
            restoredCount += 1;
          } else {
            failedCount += 1;
          }
        }
        if (failedCount === 0 && restoredCount > 0) {
          setRestoreStatus('');
          showOysterunShellNotice(
            `Restored ${restoredCount} previous Session${restoredCount === 1 ? '' : 's'}.`
          );
        } else if (failedCount === 0 && alreadyLiveCount > 0) {
          setRestoreStatus('');
          showOysterunShellNotice('Previous Sessions are already running.');
        } else if (restoredCount > 0 && failedCount > 0) {
          const partialMsg = `Restored ${restoredCount} previous Session${
            restoredCount === 1 ? '' : 's'
          }, but ${failedCount} couldn't be restored.`;
          setRestoreStatus(partialMsg);
          showOysterunShellNotice(partialMsg, { error: true });
        } else {
          const failedMsg =
            failedCount === 1
              ? "Couldn't restore that previous Session. Try again."
              : failedCount > 1
              ? `Couldn't restore ${failedCount} previous Sessions. Try again.`
              : "Couldn't restore previous Sessions. Try again.";
          setRestoreStatus(failedMsg);
          showOysterunShellNotice(failedMsg, { error: true });
        }
      }
    } catch (reason) {
      const message = oysterunHostActionErrorText(
        sessionId ? `Couldn't restore ${displayName}` : "Couldn't restore previous Sessions",
        reason,
        { isUpload: false }
      );
      setRestoreStatus(message);
      showOysterunShellNotice(message, { error: true });
    } finally {
      setRestoreLoading(false);
      setRestoringSessionId(null);
    }
  };

  // Browser Notifications (beta.32 renderHostNotificationPreferences).
  void notificationVersion;
  const nativePushAdapter = getOysterunNativePushAdapter();
  const isNativePush = isOysterunNativePushRuntime();
  const isAndroidFCM = nativePushAdapter?.platform === 'android';
  const pushSnapshot = getOysterunPushReconciliationSnapshot();
  const notification = isNativePush
    ? (() => {
      const registered = isOysterunNativePushRegistered();
      return {
        state: isAndroidFCM ? 'native_android' : 'native_ios', supported: true, secure: true, permission: isAndroidFCM ? 'android' : 'ios', nativeIOS: true,
        pushConfigured: preferences?.ios_push?.config?.enabled === true, remoteRegistered: registered,
        origin: window.location.origin, serviceWorkerState: 'native_app',
        deliveryMode: isAndroidFCM
          ? (registered ? 'Native FCM' : 'FCM not registered')
          : (registered ? 'Native APNs' : 'Native local notification fallback'),
        optionalSoundState: '--',
        cloudRegistrationStatus: pushSnapshot.cloudStatus || 'unknown', reconciliationState: pushSnapshot.state || 'idle',
        retryAttempt: pushSnapshot.retryAttempt || 0, lastError: pushSnapshot.lastError || '',
      };
    })()
    : {
      ...resolveBrowserNotificationCapability({
        windowObject: window,
        navigatorObject: navigator,
        serviceWorkerState: 'not_checked',
        optionalSoundEnabled: baselineRef.current
          ? baselineRef.current.notificationSoundWebEnabled
          : OysterunNotificationRuntime.getOysterunNotificationSoundPreferences?.().webSoundEnabled ?? draft.notificationSoundWebEnabled,
      }),
      nativeIOS: false, pushConfigured: false, remoteRegistered: false, cloudRegistrationStatus: 'n/a', reconciliationState: 'n/a', retryAttempt: 0, lastError: '',
    };
  const notificationCopy = ((): { label: string; summary: string } => {
    switch (notification.state) {
      case 'native_android':
        if (!notification.pushConfigured) return { label: 'FCM Missing', summary: 'Cloud FCM registration is not available.' };
        if (!notification.remoteRegistered) return { label: 'Ready to Register', summary: 'This Android device can register for Oysterun FCM notifications.' };
        return { label: 'Android Ready', summary: 'This Android device is registered for Cloud FCM notifications.' };
      case 'native_ios':
        if (!notification.pushConfigured) return { label: 'APNs Missing', summary: 'Cloud APNs registration is not available.' };
        if (!notification.remoteRegistered) return { label: 'Ready to Register', summary: 'This iPhone can register for Oysterun APNs notifications.' };
        return { label: 'iPhone Ready', summary: 'This iPhone is registered for Cloud APNs notifications.' };
      case 'unsupported': return { label: 'Unsupported', summary: 'This browser does not support Web Notifications.' };
      case 'insecure': return { label: 'Needs HTTPS/localhost', summary: 'Notifications need HTTPS or localhost.' };
      case 'blocked': return { label: 'Blocked', summary: 'Notifications are blocked for this site.' };
      case 'enabled': return { label: 'Enabled', summary: 'Notifications are allowed for this site.' };
      default: return { label: 'Ready to ask', summary: 'This browser can ask for notification permission.' };
    }
  })();
  const showNotificationStatePill =
    notification.state === 'blocked'
    || notification.state === 'insecure'
    || notification.state === 'unsupported'
    || ((notification.state === 'native_ios' || notification.state === 'native_android') && (!notification.pushConfigured || !notification.remoteRegistered));
  const localhostSettingsUrl = `http://localhost:${window.location.port || '4402'}/app/settings`;
  const secureNotice = notification.nativeIOS || notification.secure ? '' : `Open Host through HTTPS or localhost, then re-check. e.g. ${localhostSettingsUrl}`;
  const permissionNotice = notification.nativeIOS || !notification.supported ? ''
    : !notification.secure && notification.permission === 'denied' ? `Open Host through HTTPS or localhost, then re-check. e.g. ${localhostSettingsUrl}`
    : notification.state === 'blocked' ? 'Reset this site in browser notification settings, then re-check.' : '';
  const notificationDiagnosticsVisible = preferences?.debug_notification_diagnostics_ui_enabled === true;
  const managedEndpoint = clean(preferences?.managed_endpoint);
  const canOpenManagedEndpoint = notification.state === 'insecure' && /^https:\/\//i.test(managedEndpoint);
  const insecureNotificationNotice = /^https:\/\//i.test(managedEndpoint)
    ? `Browser notifications require an HTTPS address. Open ${managedEndpoint} instead.`
    : 'Browser notifications require an HTTPS address (or localhost).';
  const recheckNotifications = () => {
    if (isNativePush) {
      const deviceName = isAndroidFCM ? 'Android' : 'iPhone';
      const settingsName = isAndroidFCM ? 'Android Settings' : 'iOS Settings';
      const transportName = isAndroidFCM ? 'FCM' : 'APNs';
      const authEpochAtStart =
        typeof OysterunHostClient.getOysterunHostSignInEpoch === 'function'
          ? OysterunHostClient.getOysterunHostSignInEpoch()
          : null;
      const expectedEpochBeforeRefresh =
        pushTargetsScopeRef.current?.epoch ||
        pushTargetsEpoch ||
        (typeof OysterunHostClient.getActiveOysterunRegistrationEpoch === 'function'
          ? OysterunHostClient.getActiveOysterunRegistrationEpoch() || ''
          : '');
      void (async () => {
        const result = await reconcileOysterunNativePushWithResult({
          requestPermission: false,
          explicitUserAction: true,
        });
        if (!mountedRef.current || !isSameAuthEpoch(authEpochAtStart)) return;
        const targetsResult = await loadPushTargets({
          preserveDrafts: true,
          suppressErrorNotice: true,
        });
        if (!mountedRef.current || !isSameAuthEpoch(authEpochAtStart)) return;
        setNotificationVersion((value) => value + 1);

        if (result.outcome === 'registered') {
          if (targetsResult.outcome === 'superseded') return;
          if (targetsResult.outcome !== 'ready') {
            showOysterunShellNotice(`Couldn’t confirm this ${deviceName} in Push Devices.`, {
              error: true,
            });
            return;
          }
          // B1 / B3: Require COMPLETE non-empty host_id, cloud_stage, AND registration_epoch on
          // the Push Devices response AND exact match against active Host/stage/epoch!
          const expectedHostId =
            result.hostId ||
            (typeof OysterunHostClient.getActiveOysterunHostId === 'function'
              ? OysterunHostClient.getActiveOysterunHostId()
              : '');
          const expectedStage =
            (result.cloudStage ||
              (typeof OysterunHostClient.getActiveOysterunVerifiedCloudStage === 'function'
                ? OysterunHostClient.getActiveOysterunVerifiedCloudStage() || ''
                : '')).toLowerCase();
          const expectedEpoch = result.registrationEpoch || expectedEpochBeforeRefresh;
          if (
            !targetsResult.hostId ||
            !targetsResult.cloudStage ||
            !targetsResult.registrationEpoch ||
            (expectedHostId && targetsResult.hostId !== expectedHostId) ||
            (expectedStage && targetsResult.cloudStage !== expectedStage) ||
            (expectedEpoch && targetsResult.registrationEpoch !== expectedEpoch)
          ) {
            showOysterunShellNotice(`Couldn’t confirm this ${deviceName} in Push Devices.`, {
              error: true,
            });
            return;
          }
          let verifiedInstallId = result.installationId;
          if (
            !verifiedInstallId &&
            typeof OysterunHostClient.resolveOysterunCurrentInstallationId === 'function'
          ) {
            verifiedInstallId = await OysterunHostClient.resolveOysterunCurrentInstallationId({
              allowEnsure: false,
            }).catch(() => null);
            if (!mountedRef.current || !isSameAuthEpoch(authEpochAtStart)) return;
          }
          const matchingTarget = verifiedInstallId
            ? targetsResult.targets.find((item) => item.installation_id === verifiedInstallId)
            : null;
          if (!matchingTarget || matchingTarget.registered !== true) {
            showOysterunShellNotice(`Couldn’t confirm this ${deviceName} in Push Devices.`, {
              error: true,
            });
            return;
          }
          if (!mountedRef.current || !isSameAuthEpoch(authEpochAtStart)) return;
          showOysterunShellNotice(`${deviceName} push registration confirmed`);
          return;
        }

        if (result.outcome === 'blocked') {
          let blockedMessage: string;
          if (result.reason === 'host_pairing_revoked') {
            blockedMessage = `This ${deviceName} is no longer paired for push notifications on this Host.`;
          } else if (
            result.reason === 'host_not_paired' ||
            result.reason === 'pairing_required'
          ) {
            blockedMessage = 'Push eligibility could not be verified for this Host.';
          } else if (result.reason === 'permission_denied') {
            blockedMessage = `Notifications are turned off in ${settingsName}.`;
          } else if (result.reason === 'permission_prompt') {
            blockedMessage = `Notification permission has not been granted on this ${deviceName}.`;
          } else if (result.reason === 'invalid_token_throttled') {
            blockedMessage = `${transportName} registration is temporarily paused after an invalid token.`;
          } else {
            blockedMessage = 'Push eligibility could not be verified for this Host.';
          }
          showOysterunShellNotice(blockedMessage, { error: true });
          return;
        }

        // B1: result.lastError is strictly an allowlisted safe message from OysterunNotificationRuntime.
        showOysterunShellNotice(
          result.lastError || `Could not refresh ${deviceName} notification status.`,
          { error: true }
        );
      })();
      return;
    }
    setNotificationVersion((value) => value + 1);
    if (notification.state === 'insecure') {
      showOysterunShellNotice(insecureNotificationNotice, { error: true });
      return;
    }
    showOysterunShellNotice('Notification status refreshed');
  };
  const sendTestNotification = async () => {
    if (notification.nativeIOS) {
      const deviceTarget = isAndroidFCM ? 'Android device' : 'iPhone';
      const sendSeq = ++pushTestSendSeqRef.current;
      const authEpochAtStart =
        typeof OysterunHostClient.getOysterunHostSignInEpoch === 'function'
          ? OysterunHostClient.getOysterunHostSignInEpoch()
          : null;
      try {
        await sendOysterunNativePushTestNotification();
        await loadPushTargets({ preserveDrafts: true, suppressErrorNotice: true });
        if (
          !mountedRef.current ||
          !isSameAuthEpoch(authEpochAtStart) ||
          pushTestSendSeqRef.current !== sendSeq
        ) {
          return;
        }
        setNotificationVersion((value) => value + 1);
        showOysterunShellNotice(`Test notification submitted for this ${deviceTarget}.`);
      } catch (reason) {
        await loadPushTargets({ preserveDrafts: true, suppressErrorNotice: true });
        if (
          !mountedRef.current ||
          !isSameAuthEpoch(authEpochAtStart) ||
          pushTestSendSeqRef.current !== sendSeq
        ) {
          return;
        }
        setNotificationVersion((value) => value + 1);
        // B1: Only display strictly allowlisted local messages from sendOysterunNativePushTestNotification!
        const taggedReason = reason as { code?: unknown; safeUserMessage?: unknown } | null;
        const isSafeRuntimeMessage =
          reason instanceof Error &&
          Boolean(reason.message) &&
          (taggedReason?.safeUserMessage === true ||
            (typeof taggedReason?.code === 'string' && taggedReason.code.trim().length > 0));
        const safeTestError = isSafeRuntimeMessage
          ? reason.message
          : `Couldn't send a test notification to your ${deviceTarget}.`;
        showOysterunShellNotice(safeTestError, { error: true });
      }
      return;
    }
    const savedWebSoundEnabled = baselineRef.current
      ? baselineRef.current.notificationSoundWebEnabled
      : OysterunNotificationRuntime.getOysterunNotificationSoundPreferences?.().webSoundEnabled ?? true;
    if (notification.state !== 'enabled') {
      showOysterunShellNotice(
        notification.state === 'insecure' ? insecureNotificationNotice : notificationCopy.summary,
        { error: true }
      );
      setNotificationVersion((value) => value + 1);
      return;
    }
    const liveCapability = resolveBrowserNotificationCapability({
      windowObject: window,
      navigatorObject: navigator,
      serviceWorkerState: 'not_checked',
      optionalSoundEnabled: savedWebSoundEnabled,
    });
    if (liveCapability.state !== 'enabled') {
      const liveSummary =
        liveCapability.state === 'unsupported'
          ? 'This browser does not support Web Notifications.'
          : liveCapability.state === 'insecure'
            ? insecureNotificationNotice
            : liveCapability.state === 'blocked'
              ? 'Notifications are blocked for this site.'
              : 'This browser can ask for notification permission.';
      showOysterunShellNotice(liveSummary, { error: true });
      setNotificationVersion((value) => value + 1);
      return;
    }
    const host = window.location.host || window.location.hostname || '';
    const title = host ? `Oysterun - ${host}` : 'Oysterun';
    const body = 'This browser can display Oysterun notifications for this Host.';
    const url = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    // P870 (N03): use the Host's SAVED web sound preference (never the unsaved draft
    // and never legacy localStorage settings); perform zero preference writes.
    try {
      if (typeof OysterunNotificationRuntime.presentOysterunWebTestNotification === 'function') {
        await OysterunNotificationRuntime.presentOysterunWebTestNotification({
          title,
          body,
          icon: NOTIFICATION_ICON_PATH,
          url,
          soundEnabled: savedWebSoundEnabled,
        });
      } else {
        const options: NotificationOptions = {
          body, icon: NOTIFICATION_ICON_PATH, badge: NOTIFICATION_ICON_PATH,
          tag: `test:${Date.now()}`, data: { url },
        } as NotificationOptions;
        const registration = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration('/app/') : undefined;
        let channel = '';
        if (registration && typeof registration.showNotification === 'function') {
          try { await registration.showNotification(title, options); channel = 'service_worker'; } catch { channel = ''; }
        }
        if (!channel) {
          const shown = new window.Notification(title, options);
          shown.onclick = () => { window.focus(); shown.close(); };
          channel = 'notification_constructor';
        }
      }
      showOysterunShellNotice('Test notification sent.');
    } catch (reason) {
      showOysterunShellNotice(errorText(reason) || 'Could not send test notification.', { error: true, durationMs: 4200 });
    } finally { setNotificationVersion((value) => value + 1); }
  };
  const copyNotificationDebugInfo = async () => {
    const lastResult = getLastOysterunNativePushReconciliationResult();
    const activeHostId =
      typeof OysterunHostClient.getActiveOysterunHostId === 'function'
        ? OysterunHostClient.getActiveOysterunHostId()
        : '';
    const activeCloudStage =
      typeof OysterunHostClient.getActiveOysterunVerifiedCloudStage === 'function'
        ? clean(OysterunHostClient.getActiveOysterunVerifiedCloudStage()).toLowerCase()
        : '';
    const activeEpoch =
      typeof OysterunHostClient.getActiveOysterunRegistrationEpoch === 'function'
        ? clean(OysterunHostClient.getActiveOysterunRegistrationEpoch())
        : '';
    const targetsScope = pushTargetsScopeRef.current;
    const targetsScopeVerified =
      pushTargetsMode === 'ready' &&
      Boolean(targetsScope?.hostId) &&
      Boolean(targetsScope?.cloudStage) &&
      Boolean(targetsScope?.epoch) &&
      (!activeHostId || targetsScope?.hostId === activeHostId) &&
      (!activeCloudStage || targetsScope?.cloudStage === activeCloudStage) &&
      (!activeEpoch || targetsScope?.epoch === activeEpoch);
    const resultScopeMatches =
      Boolean(lastResult?.installationId) &&
      (!activeHostId || !lastResult?.hostId || lastResult.hostId === activeHostId) &&
      (!activeCloudStage ||
        !lastResult?.cloudStage ||
        lastResult.cloudStage.toLowerCase() === activeCloudStage) &&
      (!activeEpoch ||
        !lastResult?.registrationEpoch ||
        lastResult.registrationEpoch === activeEpoch);
    const matchedTarget =
      targetsScopeVerified && resultScopeMatches && lastResult?.installationId
        ? pushTargets.find((item) => item.installation_id === lastResult.installationId) ?? null
        : null;
    // B1: Strictly redacted diagnostics — NEVER include raw origin URL, raw exception messages,
    // bearer tokens, APNs/FCM tokens, hashes, or synthesized installation-ID substrings.
    let originScheme: string | null = null;
    if (notification.origin) {
      try {
        originScheme = new URL(notification.origin).protocol.replace(/:$/, '').toLowerCase();
      } catch {
        originScheme = null;
      }
    }
    const payload = {
      schema: 'oysterun.notification.debug_info.v1',
      recorded_at: new Date().toISOString(),
      origin_present: Boolean(notification.origin),
      origin_scheme: originScheme,
      secure_context: notification.secure === true,
      native_ios: notification.nativeIOS === true,
      notification_permission: notification.permission || 'unavailable',
      service_worker_state: notification.serviceWorkerState || 'unknown',
      delivery_mode: notification.deliveryMode || 'unavailable',
      optional_website_sound: notification.optionalSoundState || 'unknown',
      apns_registration_state: notification.cloudRegistrationStatus || 'n/a',
      reconciliation_state: notification.reconciliationState || 'n/a',
      reconciliation_outcome: lastResult?.outcome ?? pushSnapshot.outcome ?? 'idle',
      reconciliation_reason: lastResult?.reason ?? pushSnapshot.reason ?? '',
      reconciliation_stopped_at: lastResult?.stoppedAt ?? pushSnapshot.stoppedAt ?? '',
      os_permission_state: lastResult?.permissionState ?? pushSnapshot.permissionState ?? 'not_checked',
      installation_id_present:
        lastResult?.installationIdPresent ?? pushSnapshot.installationIdPresent ?? false,
      // B1: Short code comes ONLY from the matched authoritative Push Devices target row (null otherwise).
      installation_id_short_code: matchedTarget?.short_code ?? null,
      register_called: lastResult?.registerCalled ?? pushSnapshot.registerCalled ?? false,
      register_event: lastResult?.registerEvent ?? pushSnapshot.registerEvent ?? 'none',
      post_confirmed: lastResult?.postConfirmed ?? pushSnapshot.postConfirmed ?? false,
      cached_hit: lastResult?.cachedHit ?? pushSnapshot.cachedHit ?? false,
      cooldown_remaining_ms:
        lastResult?.cooldownRemainingMs ?? pushSnapshot.cooldownRemainingMs ?? 0,
      previous_attempt_error_code:
        lastResult?.previousAttemptError ?? pushSnapshot.previousAttemptError ?? '',
      retry_attempt: Number(notification.retryAttempt || 0),
      last_error_code: lastResult?.reason ?? pushSnapshot.reason ?? '',
      bridge_diagnostics:
        lastResult?.bridgeDiagnostics ??
        pushSnapshot.bridgeDiagnostics ??
        (typeof OysterunHostClient.inspectOysterunNativePushBridgeDiagnostics === 'function'
          ? OysterunHostClient.inspectOysterunNativePushBridgeDiagnostics()
          : null),
      push_targets_mode: pushTargetsMode,
      push_targets_count: pushTargets.length,
      matching_target_present: Boolean(matchedTarget),
      matching_target_registered: matchedTarget ? matchedTarget.registered === true : null,
      matching_target_enabled: matchedTarget ? matchedTarget.enabled === true : null,
      managed_endpoint_available: /^https:\/\//i.test(managedEndpoint),
    };
    try { await navigator.clipboard.writeText(JSON.stringify(payload, null, 2)); showOysterunShellNotice('Copied notification diagnostics'); }
    catch { showOysterunShellNotice('Could not copy notification diagnostics.', { error: true }); }
  };
  // Session Defaults.
  const availableProviders = PROVIDER_ORDER.filter((id) => providerAvailable(catalog, id));
  const effectiveDefaultProvider = providerAvailable(catalog, draft.defaultProvider) ? draft.defaultProvider : availableProviders[0] || null;
  const defaultProviderWarning = !draft.defaultProvider || catalogPending(catalog) || catalogFailed(catalog) || providerAvailable(catalog, draft.defaultProvider)
    ? ''
    : effectiveDefaultProvider
      ? `Saved default provider "${providerLabel(catalog, draft.defaultProvider)}" is currently unavailable on this Host. New sessions will use ${providerLabel(catalog, effectiveDefaultProvider)} until ${providerLabel(catalog, draft.defaultProvider)} is re-enabled.`
      : `Saved default provider "${providerLabel(catalog, draft.defaultProvider)}" is currently unavailable on this Host. No providers are currently available.`;
  const providerStatusVisible = catalog.loading || Boolean(catalog.error);
  const providerStatusCopy = catalog.loading
    ? catalog.loaded ? 'Refreshing provider availability...' : 'Checking provider availability...'
    : catalog.error ? catalog.loaded ? 'Could not refresh provider availability. Existing values remain available.' : 'Could not load provider availability.' : '';

  // Debug options (beta.32 renderHostDebugOptions / stageHostDebugOption).
  const debugEntries = preferences?.debug_options?.entries || [];
  const stageDebugOption = (entry: DebugEntry, field: DebugField | DebugEntry, selected: unknown) => setDebugDraft((current) => {
    const next = { ...current };
    if (entry.type === 'object') {
      const saved = (entry.value as Record<string, unknown> | undefined)?.[field.key];
      const fields = { ...((next[entry.key] as Record<string, unknown> | undefined) || {}) };
      if (selected === saved) delete fields[field.key]; else fields[field.key] = selected;
      if (Object.keys(fields).length) next[entry.key] = fields; else delete next[entry.key];
    } else if (selected === entry.value) delete next[entry.key];
    else next[entry.key] = selected;
    return next;
  });
  const renderDebugField = (entry: DebugEntry, field: DebugField | DebugEntry) => {
    const objectEntry = entry.type === 'object';
    const staged = objectEntry ? debugDraft[entry.key] as Record<string, unknown> | undefined : debugDraft;
    const stagedKey = objectEntry ? field.key : entry.key;
    const value = staged && Object.prototype.hasOwnProperty.call(staged, stagedKey)
      ? staged[stagedKey]
      : objectEntry ? (entry.value as Record<string, unknown> | undefined)?.[field.key] : entry.value;
    const controlId = `host-debug-${entry.key}${objectEntry ? `-${field.key}` : ''}`;
    return <React.Fragment key={controlId}>
      <label htmlFor={controlId}>{field.description}</label>
      {field.type === 'boolean'
        ? <OysterunSwitch id={controlId} checked={value === true} onChange={(event) => stageDebugOption(entry, field, event.target.checked)} />
        : field.type === 'number'
          ? <input id={controlId} type="number" step="1" value={String(value)} onChange={(event) => stageDebugOption(entry, field, event.target.value.trim() ? Number(event.target.value) : null)} />
          : <select id={controlId} value={String(value)} onChange={(event) => stageDebugOption(entry, field, event.target.value)}>{(field.options || []).map((item) => <option value={item} key={item}>{item}</option>)}</select>}
    </React.Fragment>;
  };

  const folderAccessVisible = preferences?.platform === 'darwin' && preferences.folder_access_settings_supported === true && preferences.debug_host_preferences_full_disk_access_block_enabled === true;
  const debugOptionsVisible = preferences?.debug_options?.enabled === true;
  const showToc = !(trafficLimited && !loaded);
  const tocItems = buildHostPreferencesTocItems({ folderAccessVisible, debugOptionsVisible });
  const tocIdsKey = tocItems.map((item) => item.id).join(',');
  const [activeSectionId, setActiveSectionId] = useState<string>('host-preferences-connection-section');
  const [tocOpen, setTocOpen] = useState<boolean>(false);
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const tocPanelRef = useRef<HTMLElement | null>(null);
  const activeSectionIdRef = useRef<string>(activeSectionId);
  activeSectionIdRef.current = activeSectionId;
  const scrollSpyLockUntilRef = useRef<number>(0);
  const pendingTocScrollTargetRef = useRef<string | null>(null);

  useEffect(() => {
    if (!tocItems.length) return;
    if (!tocItems.some((item) => item.id === activeSectionIdRef.current)) {
      setActiveSectionId(tocItems[0].id);
    }
  }, [tocIdsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const activeQrScrollKey = qr?.qr_svg_data_uri
    ? `${qrRenderSeq}:${qr.enrollment_id || ''}:${qr.qr_svg_data_uri}`
    : null;

  const ensurePairingQrVisibleOnce = useCallback(
    (qrKey: string | null) => {
      if (!qrKey || lastScrolledQrKeyRef.current === qrKey) return;
      const img = qrImgRef.current;
      if (!img || typeof img.getBoundingClientRect !== 'function' || typeof window === 'undefined') return;
      const rect = img.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const scrollBox = scrollContainerRef.current;
      let visTop = 0;
      let visBottom = window.innerHeight;
      if (scrollBox && typeof scrollBox.getBoundingClientRect === 'function') {
        const boxRect = scrollBox.getBoundingClientRect();
        visTop = Math.max(visTop, boxRect.top);
        visBottom = Math.min(visBottom, boxRect.bottom);
      }
      const tocPanel = tocPanelRef.current;
      if (tocPanel && typeof tocPanel.getBoundingClientRect === 'function') {
        const summary = tocPanel.querySelector('.hp-toc-summary') as HTMLElement | null;
        const summaryVisible = Boolean(
          summary && typeof window.getComputedStyle === 'function' && window.getComputedStyle(summary).display !== 'none'
        );
        if (summaryVisible) {
          const tocRect = tocPanel.getBoundingClientRect();
          if (tocRect.bottom > visTop && tocRect.bottom < visBottom * 0.5) {
            visTop = Math.max(visTop, tocRect.bottom);
          }
        }
      }
      const fullyVisible = rect.top >= visTop + 1 && rect.bottom <= visBottom - 1;
      if (!fullyVisible) {
        if (scrollBox && typeof scrollBox.scrollTo === 'function') {
          const available = Math.max(0, visBottom - visTop);
          const desiredTop = visTop + Math.max(4, (available - rect.height) / 2);
          const nextTop = Math.max(0, scrollBox.scrollTop + (rect.top - desiredTop));
          scrollBox.scrollTo({ top: nextTop, behavior: 'instant' as ScrollBehavior });
        } else if (typeof img.scrollIntoView === 'function') {
          img.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
        }
      }
      lastScrolledQrKeyRef.current = qrKey;
    },
    []
  );

  useEffect(() => {
    if (!activeQrScrollKey) {
      lastScrolledQrKeyRef.current = null;
      return undefined;
    }
    if (typeof requestAnimationFrame !== 'function') {
      ensurePairingQrVisibleOnce(activeQrScrollKey);
      return undefined;
    }
    let raf1 = 0;
    let raf2 = 0;
    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        ensurePairingQrVisibleOnce(activeQrScrollKey);
      });
    });
    return () => {
      if (raf1 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf1);
      if (raf2 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf2);
    };
  }, [activeQrScrollKey, ensurePairingQrVisibleOnce]);

  const hasPairingQr = Boolean(qr);
  const wideTocMinWidth = hasPairingQr ? 600 : TOC_WIDE_MIN_CONTENT_WIDTH;

  useEffect(() => {
    if (!showToc) return undefined;
    const scrollBox = scrollContainerRef.current;
    if (!scrollBox || typeof scrollBox.addEventListener !== 'function') return undefined;

    const ids = tocIdsKey ? tocIdsKey.split(',') : [];
    const resolveVisibleTargets = () => ids
      .map((id) => ({ id, el: document.getElementById(id) }))
      .filter((entry): entry is { id: string; el: HTMLElement } => Boolean(entry.el) && !entry.el.classList?.contains('hidden'));

    const updateScrollSpy = () => {
      if (Date.now() < scrollSpyLockUntilRef.current) return;
      const entries = resolveVisibleTargets();
      if (!entries.length) return;
      const boxRect = scrollBox.getBoundingClientRect();
      const markerY = boxRect.top + (scrollBox.clientWidth >= wideTocMinWidth ? 32 : 82);
      const atBottom = scrollBox.scrollHeight > scrollBox.clientHeight + 4
        && scrollBox.scrollTop + scrollBox.clientHeight >= scrollBox.scrollHeight - 4;
      let selected = entries[0].id;
      for (const entry of entries) {
        if (entry.el.getBoundingClientRect().top <= markerY) {
          selected = entry.id;
        } else {
          break;
        }
      }
      if (atBottom) selected = entries[entries.length - 1].id;
      if (selected !== activeSectionIdRef.current) {
        setActiveSectionId(selected);
      }
    };

    let rafId = 0;
    const scheduleSpy = () => {
      if (rafId) return;
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          updateScrollSpy();
        });
      } else {
        updateScrollSpy();
      }
    };

    const releaseScrollLock = () => { scrollSpyLockUntilRef.current = 0; };
    scrollBox.addEventListener('scroll', scheduleSpy, { passive: true });
    scrollBox.addEventListener('wheel', releaseScrollLock, { passive: true });
    scrollBox.addEventListener('touchstart', releaseScrollLock, { passive: true });
    window.addEventListener('resize', scheduleSpy, { passive: true });

    let intersectionObserver: IntersectionObserver | null = null;
    if (typeof IntersectionObserver === 'function') {
      intersectionObserver = new IntersectionObserver(
        () => { scheduleSpy(); },
        { root: scrollBox, rootMargin: '-10% 0px -65% 0px', threshold: [0, 0.1, 0.5] }
      );
      for (const entry of resolveVisibleTargets()) {
        intersectionObserver.observe(entry.el);
      }
    }

    updateScrollSpy();

    return () => {
      if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      scrollBox.removeEventListener('scroll', scheduleSpy);
      scrollBox.removeEventListener('wheel', releaseScrollLock);
      scrollBox.removeEventListener('touchstart', releaseScrollLock);
      window.removeEventListener('resize', scheduleSpy);
      intersectionObserver?.disconnect();
    };
  }, [showToc, tocIdsKey, wideTocMinWidth]);

  useEffect(() => {
    const panel = tocPanelRef.current;
    if (!panel || typeof panel.querySelector !== 'function' || panel.scrollHeight <= panel.clientHeight) return;
    const activeLink = panel.querySelector('.hp-toc-link[aria-current="location"]') as HTMLElement | null;
    if (!activeLink || typeof activeLink.getBoundingClientRect !== 'function') return;
    const pRect = panel.getBoundingClientRect();
    const lRect = activeLink.getBoundingClientRect();
    const lCenter = lRect.top + lRect.height / 2;
    if (lCenter < pRect.top + panel.clientHeight * 0.25 || lCenter > pRect.top + panel.clientHeight * 0.75) {
      const desired = panel.scrollTop + lCenter - (pRect.top + panel.clientHeight / 2);
      if (typeof panel.scrollTo === 'function') {
        panel.scrollTo({ top: Math.max(0, desired), behavior: 'auto' });
      }
    }
  }, [activeSectionId]);

  const scrollToTocTarget = useCallback((targetId: string) => {
    const target = document.getElementById(targetId);
    if (!target) return;
    const scrollBox = scrollContainerRef.current;
    if (
      scrollBox &&
      typeof scrollBox.scrollTo === 'function' &&
      typeof scrollBox.getBoundingClientRect === 'function' &&
      typeof target.getBoundingClientRect === 'function' &&
      scrollBox.scrollHeight > scrollBox.clientHeight
    ) {
      const isWide = scrollBox.clientWidth >= wideTocMinWidth;
      const offset = isWide ? 18 : 66;
      const boxRect = scrollBox.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const clampedTop = computeHostPreferencesTocScrollTop({
        scrollTop: scrollBox.scrollTop,
        scrollHeight: scrollBox.scrollHeight,
        clientHeight: scrollBox.clientHeight,
        boxTop: boxRect.top,
        targetTop: targetRect.top,
        offset,
      });
      scrollBox.scrollTo({ top: clampedTop, behavior: 'smooth' });
      return;
    }
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [wideTocMinWidth]);

  useEffect(() => {
    if (tocOpen || !pendingTocScrollTargetRef.current) return undefined;
    const targetId = pendingTocScrollTargetRef.current;
    pendingTocScrollTargetRef.current = null;
    if (typeof requestAnimationFrame !== 'function') {
      scrollToTocTarget(targetId);
      return undefined;
    }
    let raf1 = 0;
    let raf2 = 0;
    raf1 = requestAnimationFrame(() => {
      raf1 = 0;
      raf2 = requestAnimationFrame(() => {
        raf2 = 0;
        scrollToTocTarget(targetId);
      });
    });
    return () => {
      if (raf1 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf1);
      if (raf2 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf2);
    };
  }, [tocOpen, scrollToTocTarget]);

  const handleTocClick = (event: React.MouseEvent<HTMLAnchorElement>, targetId: string) => {
    event.preventDefault();
    setActiveSectionId(targetId);
    scrollSpyLockUntilRef.current = Date.now() + 700;
    if (tocOpen) {
      // Wait for the mobile TOC collapse to commit & paint before measuring and scrolling
      // so WebKit/iOS Safari neither computes a stale offset nor cancels smooth scroll on layout shrink.
      pendingTocScrollTargetRef.current = targetId;
      setTocOpen(false);
      return;
    }
    pendingTocScrollTargetRef.current = null;
    scrollToTocTarget(targetId);
  };

  const activeTocItem = tocItems.find((item) => item.id === activeSectionId) || tocItems[0];
  const hostManagementTocItems = tocItems.filter((item) => item.group === 'host-management');
  const advancedAiTocItems = tocItems.filter((item) => item.group === 'advanced-ai');
  const isAccountBound = preferences?.account?.bound === true;
  const macLogin = useMacLoginPreference({
    supported: preferences?.login_start_supported === true,
    hostScopeKey: clean(preferences?.config_path) || clean(preferences?.local_url) || 'default',
  });
  const hasRemoteOffPersistenceWarning =
    isAccountBound && !runtimeRemoteEnabled && persistedRemoteEnabled;
  const isRemoteSuspended = suspended;
  const lastPersistenceWarningNotifiedRef = useRef(false);
  useEffect(() => {
    if (hasRemoteOffPersistenceWarning) {
      if (!lastPersistenceWarningNotifiedRef.current) {
        lastPersistenceWarningNotifiedRef.current = true;
        showOysterunShellNotice(
          'Remote Access was stopped for this session, but the change could not be saved to Host configuration and may turn back on after restart. Check file permissions and try again.',
          { error: true }
        );
      }
    } else {
      lastPersistenceWarningNotifiedRef.current = false;
    }
  }, [hasRemoteOffPersistenceWarning]);
  const REMOTE_ACCESS_ACCOUNT_REQUIRED_NOTICE_KEY = 'host-remote-access-account-required';
  const REMOTE_ACCESS_ACCOUNT_REQUIRED_MESSAGE =
    'Bind an Apple or Google account to enable Remote Access.';
  const isAccountConfirmedUnbound = preferences?.account?.bound === false;
  const remoteAccessUnboundBlocked =
    loaded && !disabled && !remoteAccessSaving && isAccountConfirmedUnbound;
  const notifyRemoteAccessAccountRequired = () => {
    showOysterunShellNotice(REMOTE_ACCESS_ACCOUNT_REQUIRED_MESSAGE, {
      error: true,
      dedupeKey: REMOTE_ACCESS_ACCOUNT_REQUIRED_NOTICE_KEY,
      skipRemoteHistory: true,
    });
  };
  useEffect(() => {
    if (isAccountBound) resolveOysterunShellNotice?.(REMOTE_ACCESS_ACCOUNT_REQUIRED_NOTICE_KEY);
  }, [isAccountBound]);
  const openRemoteSetup = () => {
    const win =
      typeof window !== 'undefined'
        ? (window as Window & { __oysterunSetupTabSessionId?: string })
        : null;
    const rawBrowserTail =
      win?.location &&
      win.location.pathname === location.pathname &&
      win.location.search === (location.search || '') &&
      win.location.hash === (location.hash || '')
        ? win.location.href.slice(win.location.origin.length)
        : null;
    const actualOrigin =
      rawBrowserTail ?? `${location.pathname}${location.search || ''}${location.hash || ''}`;
    const hasQueryOrHash =
      Boolean(location.search) ||
      Boolean(location.hash) ||
      actualOrigin.includes('?') ||
      actualOrigin.includes('#');
    const normalizedCurrentPath = location.pathname.replace(/\/+$/, '') || '/';
    const isCleanPreferencesOrigin =
      !hasQueryOrHash &&
      (normalizedCurrentPath === '/app/settings' ||
        normalizedCurrentPath === '/app/host-preferences') &&
      (actualOrigin.replace(/\/+$/, '') || '/') === normalizedCurrentPath;
    if (!isCleanPreferencesOrigin) {
      navigate('/app/setup?step=phone');
      return;
    }
    let tabSessionId: string | undefined;
    if (win) {
      if (!win.__oysterunSetupTabSessionId) {
        win.__oysterunSetupTabSessionId = `setup-tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      }
      tabSessionId = win.__oysterunSetupTabSessionId;
    }
    const fromIdx =
      typeof win?.history?.state?.idx === 'number' ? (win.history.state.idx as number) : null;
    navigate(`/app/setup?step=phone&return_path=${encodeURIComponent(normalizedCurrentPath)}`, {
      state: {
        oysterunSetupReturn: {
          returnPath: normalizedCurrentPath,
          tabSessionId,
          fromIdx,
        },
      },
    });
  };
  const toggleRemoteAccess = async (nextEnabled: boolean) => {
    if (disabled || remoteAccessSaving) return;
    if (!isAccountBound) {
      if (remoteAccessUnboundBlocked) notifyRemoteAccessAccountRequired();
      return;
    }
    setRemoteAccessSaving(true);
    try {
      const result = await requestOysterunSessionSurface<{
        preferences?: Preferences;
        remote_enabled?: boolean;
        existing_shared_websites_count?: number;
      }>('/dev/preferences/remote-access', {
        method: 'POST',
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      if (result?.preferences) {
        setPreferences(result.preferences);
      } else {
        await refreshPreferencesPreservingDrafts();
      }
      // P901 (Owner 1059666 A): toggling Remote Access off/on clears stale QR and defaults checkbox unchecked.
      setAllowKey(false);
      setQr(null);
      setQrError('');
      const sharedWebsitesNote =
        nextEnabled && Number(result?.existing_shared_websites_count || 0) > 0
          ? ' Existing shared websites on this Host are now also reachable via Managed Tunnel.'
          : '';
      showOysterunShellNotice(
        nextEnabled
          ? `Remote Access turned on. Connecting to Oysterun Managed Tunnel…${sharedWebsitesNote}`
          : 'Remote Access turned off. Your account stays linked and local access continues normally.'
      );
    } catch (reason) {
      lastPersistenceWarningNotifiedRef.current = true;
      showOysterunShellNotice(
        errorText(reason, {
          fallback: nextEnabled
            ? "Couldn't enable Remote Access."
            : "Couldn't turn off Remote Access.",
        }),
        { error: true }
      );
      await refreshPreferencesPreservingDrafts();
    } finally {
      setRemoteAccessSaving(false);
    }
  };
  const remoteAccessStatusLabel = !isAccountBound
    ? 'Off (Account not bound)'
    : isRemoteSuspended
      ? 'Suspended'
      : isLocalOnly
        ? 'Off'
        : managedStatus === 'ready'
          ? 'On (Ready)'
          : managedStatus === 'pending'
            ? 'Connecting…'
            : 'Unavailable';
  // A1 (Owner 2026-12-25): keep Suspended and persistence/error warnings directly visible inline;
  // move the three non-error helper descriptions (Off unbound, Off local-only, Connecting…) into an ⓘ popover.
  const remoteAccessInfoHint = !isAccountBound
    ? 'Bind an Apple or Google account to enable Remote Access.'
    : isRemoteSuspended || hasRemoteOffPersistenceWarning
      ? ''
      : isLocalOnly
        ? 'Remote access is off. Your account binding stays linked and local access continues normally. Turn on Remote Access anytime without re-binding.'
        : managedStatus === 'pending'
          ? managedStatusHint || 'Connecting to Oysterun Managed Tunnel…'
          : '';
  const remoteAccessInlineHint = !isAccountBound
    ? ''
    : isRemoteSuspended
      ? preferences?.managed_tunnel_status_detail ||
        (preferences?.managed_tunnel_status_reason === 'account_suspended'
          ? 'This Oysterun account is suspended. Remote access is unavailable while local access remains available.'
          : 'Remote access is currently suspended for this Host. Local access remains available.')
      : hasRemoteOffPersistenceWarning
        ? 'Remote access is off for this session, but the change could not be saved to Host configuration and may turn back on after restart. Your account binding stays linked and local access continues normally.'
        : isLocalOnly
          ? ''
          : managedStatus === 'ready'
            ? ''
            : managedStatus === 'pending'
              ? ''
              : managedStatusHint || 'Remote access is currently unavailable.';
  const renderProviderInfo = (
    id: ProviderId,
    sectionId: string,
    title: string,
    baseContent: React.ReactNode
  ) => {
    const commandKey = `${id}Command` as keyof Draft;
    const autoChange = providerCommandAutoChange(
      String(draft[commandKey] || ''),
      String(baselineRef.current?.[commandKey] || ''),
      findProvider(catalog, id)
    );
    return renderInfo(
      sectionId,
      title,
      <>
        {baseContent}
        {autoChange ? (
          <p
            id={`host-${id}-command-auto-change`}
            data-oysterun-provider-command-auto-change={id}
            style={{ overflowWrap: 'anywhere' }}
          >
            {autoChangeLine(autoChange)}
          </p>
        ) : null}
      </>
    );
  };
  const tocUpdateSectionIds = new Set<string>();
  if (update?.update_available === true) {
    tocUpdateSectionIds.add(HOST_PREFERENCES_UPDATE_SECTION_ID);
  }
  if ((oysterunSkills?.status?.updatable ?? 0) > 0) {
    tocUpdateSectionIds.add(HOST_PREFERENCES_SKILLS_SECTION_ID);
  }
  for (const row of providerUpdates?.rows || []) {
    if (isProviderRowUpdatable(row)) {
      tocUpdateSectionIds.add(`host-preferences-provider-${row.id}-section`);
    }
  }
  const lastAppliedHashRef = useRef('');
  useEffect(() => {
    if (!loaded) return undefined;
    const hashId = clean(location.hash).replace(/^#/, '');
    const targetId = [HOST_PREFERENCES_ACCOUNT_SECTION_ID, 'host-self-hosted-section'].includes(hashId)
      ? 'host-preferences-remote-section'
      : hashId;
    if (!targetId) {
      lastAppliedHashRef.current = '';
      return undefined;
    }
    if (lastAppliedHashRef.current === hashId) return undefined;
    const target = document.getElementById(targetId);
    if (!target) return undefined;
    lastAppliedHashRef.current = hashId;
    setActiveSectionId(targetId);
    scrollSpyLockUntilRef.current = Date.now() + 900;
    let rafId = 0;
    let clearTimer = 0;
    const focusSection = () => {
      scrollToTocTarget(targetId);
      target.classList?.add?.('hp-section-highlight');
      target.setAttribute?.('data-oysterun-p807-highlight', 'true');
      clearTimer = window.setTimeout(() => {
        target.classList?.remove?.('hp-section-highlight');
        target.removeAttribute?.('data-oysterun-p807-highlight');
      }, 2200);
    };
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        focusSection();
      });
    } else {
      focusSection();
    }
    return () => {
      if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      if (clearTimer) window.clearTimeout(clearTimer);
      target.classList?.remove?.('hp-section-highlight');
      target.removeAttribute?.('data-oysterun-p807-highlight');
    };
  }, [loaded, location.hash, scrollToTocTarget]);
  const providerUpdateRowOf = (id: ProviderId) => providerUpdates?.rows?.find((row) => row.id === id) || null;

  return <SharedHostFrame title="Host Preferences" backPath="/app/sessions" chatTitle>
    <section
      id="host-preferences-view"
      ref={scrollContainerRef}
      className="view view-page-scroll active"
      data-oysterun-p75-settings-list-page="host-preferences"
      data-oysterun-host-preferences-frontend="react"
      data-oysterun-p289-phase="P289-E"
      data-oysterun-p800-layout="toc-wide"
    >
      <div className="page-screen"><section className={`panel page-form-panel settings-list-page hp-shell${showToc ? ' has-toc' : ''}${hasPairingQr ? ' has-pairing-qr' : ''}`} data-oysterun-p75-shared-settings-shell="host-preferences">
        {showToc ? (
          <aside
            ref={tocPanelRef}
            id="host-preferences-toc"
            className="hp-toc-panel"
            data-open={tocOpen ? 'true' : 'false'}
            data-oysterun-p800-toc="true"
          >
            <button
              type="button"
              id="host-preferences-toc-summary"
              className="hp-toc-summary"
              aria-expanded={tocOpen}
              aria-controls="host-preferences-toc-nav"
              onClick={() => setTocOpen((current) => !current)}
            >
              <span className="hp-toc-summary-left">
                <span className="hp-toc-summary-label">On this page</span>
              </span>
              <span className="hp-toc-current" id="host-preferences-toc-current">
                {activeTocItem?.label || 'Connection'}
              </span>
              <OysterunChevron variant="dropdown" size={16} expanded={tocOpen} className="hp-toc-chevron" />
            </button>
            <nav id="host-preferences-toc-nav" className="hp-toc-nav" aria-label="Host Preferences sections">
              <p className="hp-toc-heading">On this page</p>
              <p className="hp-toc-group-heading" data-oysterun-toc-group="host-management">Host Management</p>
              <ol className="hp-toc-list" id="host-preferences-toc-list" data-oysterun-toc-group-list="host-management">
                {hostManagementTocItems.map((item) => (
                  <li
                    key={item.id}
                    className={item.sub ? 'hp-toc-item-sub' : 'hp-toc-item-primary'}
                    data-toc-conditional={item.conditional || undefined}
                  >
                    <a
                      className="hp-toc-link"
                      href={`#${item.id}`}
                      data-toc-target={item.id}
                      aria-current={activeSectionId === item.id ? 'location' : undefined}
                      onClick={(event) => handleTocClick(event, item.id)}
                    >
                      <span>{item.label}</span>
                      {item.tag ? <span className="hp-toc-tag">{item.tag}</span> : null}
                      {tocUpdateSectionIds.has(item.id) ? <span className="hp-toc-update-dot" data-oysterun-toc-update-dot={item.id} aria-hidden="true" /> : null}
                    </a>
                  </li>
                ))}
              </ol>
              <hr className="hp-toc-group-divider" />
              <p className="hp-toc-group-heading" data-oysterun-toc-group="advanced-ai">Advanced &amp; AI</p>
              <ol className="hp-toc-list" id="host-preferences-toc-list-advanced" data-oysterun-toc-group-list="advanced-ai">
                {advancedAiTocItems.map((item) => (
                  <li
                    key={item.id}
                    className={item.sub ? 'hp-toc-item-sub' : 'hp-toc-item-primary'}
                    data-toc-conditional={item.conditional || undefined}
                  >
                    <a
                      className="hp-toc-link"
                      href={`#${item.id}`}
                      data-toc-target={item.id}
                      aria-current={activeSectionId === item.id ? 'location' : undefined}
                      onClick={(event) => handleTocClick(event, item.id)}
                    >
                      <span>{item.label}</span>
                      {item.tag ? <span className="hp-toc-tag">{item.tag}</span> : null}
                      {tocUpdateSectionIds.has(item.id) ? <span className="hp-toc-update-dot" data-oysterun-toc-update-dot={item.id} aria-hidden="true" /> : null}
                    </a>
                  </li>
                ))}
              </ol>
            </nav>
          </aside>
        ) : null}
        <div className="hp-main-col">
        {trafficLimited && !loaded ? <Section title={OYSTERUN_TRAFFIC_LIMIT_TITLE} role="alert" data-oysterun-host-preferences-traffic-limit="oysterun"><Field label="Managed Relay" full><div className="value-stack"><div id="host-preferences-traffic-limit-text">{OYSTERUN_TRAFFIC_LIMIT_TEXT}<TrafficLimitIncreaseLine bucket="oysterun" hostUrl={getOysterunTrafficLimitHostUrl()} /></div></div></Field></Section> : null}
        <div className={`host-preferences-table-stack settings-list-stack${trafficLimited && !loaded ? ' hidden' : ''}`} data-oysterun-p75-shared-settings-list="host-preferences" data-oysterun-p848-layered="true">
          <p className="hp-section-group-heading" id="host-preferences-group-host-management" data-oysterun-section-group="host-management">Host Management</p>
          <p id="host-preferences-connection-section" className="hp-section-group-heading">Connection</p>
          <AuthorizedDevicesSection
            disabled={disabled}
            onDeviceRevoked={handleAuthorizedDeviceRevoked}
            info={renderInfo(
              HOST_PREFERENCES_AUTHORIZED_DEVICES_SECTION_ID,
              'Authorized Devices',
              <p>Pair your phone under Pairing QR code. Select a device to see its details. Use the trash button to revoke access.</p>
            )}
          />
          <Section id="host-preferences-local-section" title="Local Access">
            <Field label="Local address (this computer)"><div className="settings-copy-url-control"><input id="host-preferences-local-url" type="url" readOnly disabled value={preferences?.local_url || ''} placeholder={preferences?.local_url ? '' : '--'} data-oysterun-p75-copyable-url-control="local-url" /><button className="btn-primary btn-compact settings-copy-url-btn" id="host-preferences-local-url-copy-btn" type="button" disabled={!preferences?.local_url} onClick={() => void copyValue(clean(preferences?.local_url), 'Local URL')}>Copy</button></div></Field>
          </Section>
          <Section
            id="host-preferences-remote-section"
            title="Remote Access"
            info={renderInfo(
              'host-preferences-remote-section',
              'Remote Access',
              <>
                <p>Managed Relay Usage tracks Bootstrap and TURN egress for the current UTC billing month.{' '}<a href={MANAGED_RELAY_USAGE_DOC_URL} target="_blank" rel="noreferrer">More info<ExternalLinkIcon /></a></p>
                <p>Use Oysterun Relay with a bound account, or use your own domain without an account.</p>
                <p>Local, LAN, and remote owner_only websites work without an account. Bind an Apple or Google account to share password or public websites.</p>
              </>
            )}
          >
            {isAccountBound ? (
              <Field labelId={HOST_PREFERENCES_ACCOUNT_SECTION_ID} label="Oysterun Relay" valueClass="settings-checkbox-row-value">
                <div className="value-stack" data-oysterun-remote-access-row={isAccountBound ? (isLocalOnly ? 'bound-off' : 'bound-on') : 'unbound'}>
                  <div className="toggle-row">
                    <span>
                      <span className="hp-title-with-info">
                        <strong id="host-remote-access-status">{remoteAccessStatusLabel}</strong>
                        {remoteAccessInfoHint
                          ? renderInfo(
                              'host-remote-access-status',
                              `Remote Access (${remoteAccessStatusLabel})`,
                              <p>{remoteAccessInfoHint}</p>
                            )
                          : null}
                      </span>
                      {remoteAccessInlineHint ? (
                        <div className={`field-hint${isRemoteSuspended || hasRemoteOffPersistenceWarning ? ' field-warning' : ''}`} id="host-remote-access-hint">
                          {remoteAccessInlineHint}
                        </div>
                      ) : null}
                    </span>
                    <OysterunSwitch
                      id="host-remote-access-toggle"
                      aria-label="Oysterun Relay"
                      checked={isAccountBound && !isLocalOnly}
                      disabled={disabled || remoteAccessSaving || (!isAccountBound && !remoteAccessUnboundBlocked)}
                      aria-disabled={remoteAccessUnboundBlocked ? 'true' : undefined}
                      data-oysterun-unbound-blocked={remoteAccessUnboundBlocked ? 'true' : undefined}
                      onKeyDown={
                        remoteAccessUnboundBlocked
                          ? (event) => {
                              if (event.key === 'Enter') {
                                event.preventDefault();
                                notifyRemoteAccessAccountRequired();
                              }
                            }
                          : undefined
                      }
                      onChange={(event) => void toggleRemoteAccess(event.target.checked)}
                    />
                  </div>
                </div>
              </Field>
            ) : null}
            <HostAccountSection
              account={preferences?.account ?? null}
              disabled={disabled}
              localOnly={isLocalOnly}
              selfHostedActive={selfHostedActiveSaved}
              managedEndpoint={managedEndpoint || null}
              onEnableRemote={openRemoteSetup}
              onAccountChanged={(next) => {
                const boundChanged = Boolean(preferences?.account?.bound) !== Boolean(next.bound);
                setPreferences((prev) => (prev ? { ...prev, account: next } : prev));
                if (boundChanged) void refreshPreferencesPreservingDrafts();
              }}
              checking={loading}
              readFailed={Boolean(error)}
            />
            {!isLocalOnly ? (
              <>
                <Field label="Oysterun Managed Endpoint"><div className="settings-copy-url-control"><input id="host-managed-endpoint" type="url" readOnly disabled value={preferences?.managed_endpoint || ''} placeholder={preferences?.managed_endpoint ? '' : '--'} data-oysterun-p037-managed-endpoint="host-preferences" /><button className="btn-primary btn-compact settings-copy-url-btn" id="host-managed-endpoint-copy-btn" type="button" disabled={!preferences?.managed_endpoint} onClick={() => void copyValue(managedEndpoint, 'Managed Endpoint')}>Copy</button></div></Field>
                {preferences?.managed_tunnel_enabled === true && managedStatus === 'ready' && managedEndpoint ? <Field label="Custom address"><ManagedCustomAddressField managedEndpoint={managedEndpoint} refreshKey={preferences} disabled={disabled} onCopy={(value, label) => void copyValue(value, label)} restoredDraft={restoredCustomAddress} onDraftChange={handleCustomAddressDraftChange} /></Field> : null}
                <Field label="Managed Tunnel Status"><div className="value-stack"><div id="host-managed-tunnel-status">{managedStatus === 'ready' ? 'Ready' : managedStatus === 'denied' ? 'Denied' : managedStatus === 'pending' ? 'Pending' : 'Disabled'}</div><div className="field-hint" id="host-managed-tunnel-status-hint">{managedStatusHint}</div></div></Field>
                <Field label="Managed Relay Usage"><div className="value-stack"><div id="host-managed-relay-usage">{managedQuotaSplit.length ? managedQuotaSplit.map((line) => <div key={line}>{line}</div>) : managedQuotaUsage}</div><div className={`field-hint${['warning', 'relay_suspended'].includes(managedQuota?.state || '') || ['warning', 'site_suspended'].includes(managedQuota?.site?.state || '') ? ' field-warning' : ''}`} id="host-managed-relay-usage-status">{managedQuotaStatus}</div></div></Field>
                <Field label="Diagnostics" labelId="host-managed-tunnel-diagnostics-label" valueId="host-managed-tunnel-diagnostics-value"><details className="detail-card compact-detail" data-oysterun-p037-managed-tunnel-diagnostics="owner"><summary><OysterunChevron variant="inline" size={16} /><span>Network Diagnostics</span></summary><div className="detail-content value-stack">
                  {diagnosticRows.map(([label, key, value]) => <div className="meta-text" key={key}>{label}:<strong id={`host-managed-diagnostics-${key}`}>{value}</strong></div>)}
                  <div id="host-managed-diagnostics-error" className="field-hint">{diagnosticsLoading ? 'Loading connection diagnostics...' : ''}</div>
                  <div className="toolbar">
                    <button className="btn-primary p442-primary-row-action" type="button" id="host-managed-diagnostics-refresh-btn" disabled={diagnosticsLoading} onClick={() => void loadDiagnostics(preferences?.managed_endpoint || null)}>Refresh</button>
                    <button className="btn-ghost btn-compact p442-diagnostic-row-action" type="button" id="host-managed-diagnostics-copy-btn" disabled={!diagnostics} onClick={() => { if (!diagnostics) { showOysterunShellNotice('Connection diagnostics are unavailable.', { error: true, durationMs: 3200 }); return; } void navigator.clipboard.writeText(JSON.stringify(diagnostics, null, 2)).then(() => showOysterunShellNotice('Copied connection diagnostics'), (reason) => showOysterunShellNotice(errorText(reason) || 'Could not copy connection diagnostics.', { error: true, durationMs: 4200 })); }}>Copy Debug Info</button>
                  </div>
                </div></details></Field>
              </>
            ) : null}
            <Field label="Self-Hosted Access" full>
              <div
                className="hp-self-hosted-disclosure"
                id="host-self-hosted-section"
                data-oysterun-self-hosted-expanded={String(selfHostedExpanded)}
              >
                <div className="hp-self-hosted-header">
                  <button
                    type="button"
                    id="host-self-hosted-disclosure-btn"
                    className="hp-self-hosted-toggle-btn"
                    aria-expanded={selfHostedExpanded}
                    aria-controls="host-self-hosted-panel"
                    onClick={() => {
                      selfHostedUserToggledRef.current = true;
                      setSelfHostedExpanded((current) => !current);
                    }}
                  >
                    <OysterunChevron variant="inline" size={16} expanded={selfHostedExpanded} />
                    <span>Self-Hosted Domain / Fixed IP</span>
                  </button>
                  {renderInfo(
                    'host-self-hosted-info',
                    'Self-Hosted Domain / Fixed IP',
                    <>
                      <p>
                        Use your domain or fixed IP without an Oysterun account. Turning this off immediately blocks self-hosted traffic.
                      </p>
                      <p>
                        <a href={SELF_HOSTED_GUIDE_URL} target="_blank" rel="noreferrer">
                          Setup guide<ExternalLinkIcon />
                        </a>
                      </p>
                    </>
                  )}
                </div>
                {selfHostedExpanded ? (
                  <div className="hp-self-hosted-body" id="host-self-hosted-panel">
                    <div className="toggle-row">
                      <span>
                        <strong>Enable Self-Hosted Access</strong>
                      </span>
                      <OysterunSwitch
                        id="host-self-hosted-enabled-toggle"
                        aria-label="Enable Self-Hosted Access"
                        checked={selfHostedEnabledDraft}
                        disabled={disabled || selfHostedSaving || selfHostedClearing}
                        onChange={(event) => {
                          const nextVal = event.target.checked;
                          setSelfHostedEnabledDraft(nextVal);
                          if (
                            selfHostedServerUrl &&
                            selfHostedUrlDraft.trim() === selfHostedServerUrl &&
                            selfHostedSitesUrlDraft.trim() === selfHostedServerSitesUrl
                          ) {
                            void saveSelfHosted(nextVal);
                          }
                        }}
                      />
                    </div>
                    <div className="hp-self-hosted-field">
                      <div className="hp-title-with-info">
                        <label className="hp-self-hosted-field-label" htmlFor="host-self-hosted-url-input">
                          App URL
                        </label>
                        {renderInfo(
                          'host-self-hosted-app-url-info',
                          'App URL',
                          <>
                            <p>Enter the address used by the Oysterun App and web browser. Use HTTP or HTTPS with a domain or fixed IP. HTTPS is recommended.</p>
                            <p>https://desk.example<br />http://desk.example:8080</p>
                            <p>HTTP is unencrypted. Others could steal your password or session.</p>
                            <p>Forward to http://127.0.0.1:{selfHostedServerState?.local_port || 8802}.</p>
                          </>
                        )}
                      </div>
                      {/^http:\/\//i.test(selfHostedUrlDraft.trim()) ? (
                        <div className="field-hint field-warning">Unencrypted HTTP · Password and session at risk</div>
                      ) : null}
                      <div className="settings-copy-url-control">
                        <input
                          id="host-self-hosted-url-input"
                          type="url"
                          value={selfHostedUrlDraft}
                          placeholder="https://oysterun.example.com"
                          disabled={disabled || selfHostedSaving || selfHostedClearing}
                          onChange={(event) => {
                            setSelfHostedUrlDraft(event.target.value);
                            setSelfHostedVerifiedText('');
                          }}
                        />
                        <button
                          className="btn-primary btn-compact settings-copy-url-btn"
                          id="host-self-hosted-url-copy-btn"
                          type="button"
                          disabled={!selfHostedUrlDraft.trim()}
                          onClick={() => void copyValue(selfHostedUrlDraft.trim(), 'Self-Hosted App URL')}
                        >
                          Copy
                        </button>
                      </div>
                    </div>
                    <div className="hp-self-hosted-field">
                      <div className="hp-title-with-info">
                        <label className="hp-self-hosted-field-label" htmlFor="host-self-hosted-sites-url-input">
                          Websites URL (optional)
                        </label>
                        {renderInfo(
                          'host-self-hosted-sites-url-info',
                          'Websites URL',
                          <>
                            <p>For shared websites, use a different domain or port from the App URL. HTTP and HTTPS work with a domain or fixed IP. HTTPS is recommended. HTTP traffic is unencrypted.</p>
                            <p>Forward to http://127.0.0.1:{selfHostedServerState?.site_port || 8803}.</p>
                          </>
                        )}
                      </div>
                      <div className="settings-copy-url-control">
                        <input
                          id="host-self-hosted-sites-url-input"
                          type="url"
                          value={selfHostedSitesUrlDraft}
                          placeholder="https://sites.example.com"
                          disabled={disabled || selfHostedSaving || selfHostedClearing}
                          onChange={(event) => {
                            setSelfHostedSitesUrlDraft(event.target.value);
                            setSelfHostedVerifiedText('');
                          }}
                        />
                        <button
                          className="btn-primary btn-compact settings-copy-url-btn"
                          id="host-self-hosted-sites-url-copy-btn"
                          type="button"
                          disabled={!selfHostedSitesUrlDraft.trim()}
                          onClick={() => void copyValue(selfHostedSitesUrlDraft.trim(), 'Self-Hosted Websites URL')}
                        >
                          Copy
                        </button>
                      </div>
                    </div>
                    {!isLocalOnly && selfHostedEnabledDraft && Boolean(selfHostedUrlDraft.trim()) ? (
                      <div
                        className="hp-self-hosted-dual-grid"
                        id="host-self-hosted-dual-mode-prefs"
                        data-oysterun-self-hosted-dual-mode="true"
                      >
                        <div className="hp-self-hosted-field">
                          <label className="hp-self-hosted-field-label" htmlFor="host-self-hosted-agent-url-pref">
                            Default URL for Agent links
                          </label>
                          <select
                            id="host-self-hosted-agent-url-pref"
                            value={selfHostedAgentPrefDraft}
                            disabled={disabled || selfHostedSaving || selfHostedClearing}
                            onChange={(event) =>
                              setSelfHostedAgentPrefDraft(
                                event.target.value === 'managed_tunnel' ? 'managed_tunnel' : 'self_hosted'
                              )
                            }
                          >
                            <option value="self_hosted">Self-Hosted</option>
                            <option value="managed_tunnel">Managed Tunnel</option>
                          </select>
                        </div>
                      </div>
                    ) : null}
                    <div className="hp-self-hosted-field" id="host-self-hosted-phone-notifications">
                      <span className="hp-title-with-info">
                        <span className="hp-self-hosted-field-label">Phone Notifications</span>
                        {renderInfo(
                          'host-self-hosted-phone-notifications-info',
                          'Phone Notifications',
                          <p>
                            iOS and Android push alerts are relayed through Oysterun Cloud with no Oysterun account required. Sign in with your Host password or device key, or pair with a new key to register a phone. A one-time sign-in leaves push devices unchanged.
                          </p>
                        )}
                      </span>
                      {(() => {
                        const phoneMeta = selfHostedServerState?.phone_notifications;
                        const isUpdateRequired =
                          pushTargetsMode === 'update_required' ||
                          phoneMeta?.update_required === true;
                        const isUnavailable =
                          pushTargetsMode === 'unavailable' ||
                          (pushTargetsMode !== 'ready' &&
                            (phoneMeta?.cloud_reachable === false ||
                              phoneMeta?.cloud_available === false));
                        if (isUpdateRequired) {
                          return (
                            <div className="field-hint" id="host-self-hosted-phone-notifications-status">
                              Update required
                            </div>
                          );
                        }
                        if (isUnavailable) {
                          return (
                            <div className="field-hint" id="host-self-hosted-phone-notifications-status">
                              Unavailable
                            </div>
                          );
                        }
                        const iosRegistered =
                          pushTargetsMode === 'ready'
                            ? pushTargets.some(
                                (item) => item.platform === 'ios' && item.registered === true
                              )
                            : phoneMeta?.ios_registered === true;
                        const androidRegistered =
                          pushTargetsMode === 'ready'
                            ? pushTargets.some(
                                (item) => item.platform === 'android' && item.registered === true
                              )
                            : phoneMeta?.android_registered === true;
                        return (
                          <div className="hp-self-hosted-pills">
                            <span
                              className="hp-self-hosted-pill"
                              id="host-self-hosted-ios-pill"
                              data-registered={String(iosRegistered)}
                            >
                              {iosRegistered ? '✓ iPhone: Registered' : 'iPhone: Not registered'}
                            </span>
                            <span
                              className="hp-self-hosted-pill"
                              id="host-self-hosted-android-pill"
                              data-registered={String(androidRegistered)}
                            >
                              {androidRegistered
                                ? '✓ Android: Registered'
                                : 'Android: Not registered'}
                            </span>
                          </div>
                        );
                      })()}
                    </div>
                    {!selfHostedValidation.valid ? (
                      <div className="field-hint field-warning" id="host-self-hosted-validation-error">
                        {selfHostedValidation.error}
                      </div>
                    ) : null}
                    {selfHostedTesting ? (
                      <div className="field-hint" id="host-self-hosted-test-status" role="status" aria-live="polite">
                        {selfHostedTestSlow
                          ? 'Still checking DNS, TLS, and reverse proxy routing…'
                          : 'Testing connection…'}
                      </div>
                    ) : selfHostedVerifiedText ? (
                      <div
                        className="hp-self-hosted-verified"
                        id="host-self-hosted-test-status"
                        role="status"
                        aria-live="polite"
                      >
                        {selfHostedVerifiedText}
                      </div>
                    ) : null}
                    <div className="toolbar">
                      <button
                        className="btn-primary"
                        type="button"
                        id="host-self-hosted-save-btn"
                        disabled={
                          disabled ||
                          selfHostedSaving ||
                          selfHostedClearing ||
                          !selfHostedValidation.valid ||
                          (!selfHostedUrlDraft.trim() && !selfHostedServerState?.self_hosted_configured)
                        }
                        onClick={() => void saveSelfHosted()}
                      >
                        {selfHostedSaving ? 'Saving...' : 'Save'}
                      </button>
                      <button
                        className="btn-ghost"
                        type="button"
                        id="host-self-hosted-test-btn"
                        disabled={
                          disabled ||
                          selfHostedTesting ||
                          selfHostedClearing ||
                          !selfHostedValidation.valid ||
                          !selfHostedValidation.normalizedUrl
                        }
                        onClick={() => void testSelfHosted()}
                      >
                        {selfHostedTesting ? 'Testing...' : 'Test Connection'}
                      </button>
                      <button
                        className="btn-ghost"
                        type="button"
                        id="host-self-hosted-clear-btn"
                        disabled={
                          disabled ||
                          selfHostedClearing ||
                          selfHostedSaving ||
                          (!selfHostedServerState?.self_hosted_configured &&
                            !selfHostedUrlDraft.trim() &&
                            !selfHostedSitesUrlDraft.trim())
                        }
                        onClick={() => void clearSelfHosted()}
                      >
                        {selfHostedClearing ? 'Clearing...' : 'Clear'}
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            </Field>
          </Section>
          <Section
            id="host-preferences-pairing-qr-section"
            title="Pairing QR code"
            info={renderInfo(
              'host-pairing-qr-info',
              'Pairing QR code',
              <>
                <p>Scan with the Oysterun App to sign in to this Host. Each code works once and expires in 10 minutes.</p>
                <p><strong>Use phone unlock for future sign-ins</strong></p>
                <p>This saves a device key on the phone that scans the code. To sign in again, use your phone’s unlock method or your Host password. Leave this unchecked to sign in just once.</p>
              </>
            )}
          >
            <Field label="Phone sign-in" valueId="host-pairing-qr-value" full>
              <div className="value-stack">
                {selfHostedDualModeActive && managedQrCandidate ? (
                  <div className="hp-self-hosted-field">
                    <label className="hp-self-hosted-field-label" htmlFor="host-self-hosted-qr-target-pref">
                      Pairing QR target
                    </label>
                    <select
                      id="host-self-hosted-qr-target-pref"
                      style={{ minHeight: 44 }}
                      value={selfHostedQrPrefDraft}
                      disabled={disabled || selfHostedSaving || selfHostedClearing}
                      onChange={(event) => {
                        const prevId = clean(qr?.enrollment_id);
                        qrFlowGenRef.current += 1;
                        if (prevId) pendingCancelQrEnrollmentIdsRef.current.add(prevId);
                        setQr(null);
                        setSelfHostedQrPrefDraft(
                          event.target.value === 'managed_tunnel' ? 'managed_tunnel' : 'self_hosted'
                        );
                      }}
                    >
                      <option value="self_hosted">
                        Self-Hosted ({clean(preferences?.self_hosted?.self_hosted_url) || 'configured'})
                      </option>
                      <option value="managed_tunnel">Managed Tunnel</option>
                    </select>
                  </div>
                ) : null}
                {selfHostedDirty ? (
                  <span className="field-hint" id="host-pairing-save-first-hint">
                    Save Self-Hosted changes first
                  </span>
                ) : null}
                <label
                  className="toggle-row"
                  style={{ minHeight: 44, cursor: 'pointer', justifyContent: 'flex-start', gap: 10 }}
                >
                  <input
                    type="checkbox"
                    id="host-pairing-qr-allow-key"
                    data-testid="host-pairing-qr-allow-key"
                    checked={allowKey}
                    disabled={disabled || qrLoading}
                    onChange={(event) => handleAllowKeyToggle(event.target.checked)}
                    style={{ width: 20, height: 20, flexShrink: 0, accentColor: '#903e19' }}
                  />
                  <strong>Use phone unlock for future sign-ins</strong>
                </label>
                <button
                  style={{ minHeight: 44 }}
                  className="btn-primary settings-row-action-btn"
                  type="button"
                  id="host-login-qr-btn"
                  data-testid="host-pairing-qr-btn"
                  aria-describedby={
                    showQrSetupHint
                      ? 'host-pairing-remote-hint'
                      : qrStatus || qrError
                        ? 'host-direct-access-status'
                        : undefined
                  }
                  disabled={disabled || qrLoading || !pairingQrTargetUrl || selfHostedDirty}
                  onClick={() => generateQr()}
                >
                  {qrLoading
                    ? 'Generating...'
                    : qrGeneratedOnce
                      ? 'Generate New QR Code'
                      : 'Generate Pairing QR'}
                </button>
                {showQrSetupHint ? (
                  <div
                    className="field-hint field-warning"
                    id="host-pairing-remote-hint"
                    style={{ color: '#b3261e', fontSize: 14, lineHeight: 1.4 }}
                  >
                    Set up remote access to generate a QR code.
                  </div>
                ) : null}
                {(qrError || qrStatus) && !showQrSetupHint ? (
                  <div className="field-hint field-warning" id="host-direct-access-status">
                    {qrError || qrStatus}
                  </div>
                ) : null}
                <div className={`host-login-qr-panel${qr ? '' : ' hidden'}`} id="host-login-qr-panel">
                  <img
                    ref={qrImgRef}
                    alt="Oysterun pairing QR code"
                    id="host-login-qr-image"
                    className="host-login-qr-image"
                    src={qr?.qr_svg_data_uri || undefined}
                    onLoad={() => ensurePairingQrVisibleOnce(activeQrScrollKey)}
                  />
                  <div className="field-hint" data-testid="host-login-qr-meta">
                    <strong id="host-login-qr-mode">
                      {(qr?.allow_device_key ?? allowKey)
                        ? 'Allow future sign-ins with phone unlock'
                        : 'This sign-in only'}
                    </strong>
                    <br />
                    QR expires at <span id="host-login-qr-expires">{qr?.expires_at || '--'}</span>.
                    {qr?.host_url ? ` Target: ${qr.host_url}` : ''}
                  </div>
                </div>
              </div>
            </Field>
          </Section>
          <div id="host-folder-access-card" className={`table-panel${folderAccessVisible ? '' : ' hidden'}`}>
            <div className="table-title">
              <div className="table-title-main">
                <span className="hp-title-with-info">
                  <strong>macOS Folder Permissions</strong>
                  {renderInfo(
                    'host-folder-access-card',
                    'macOS Folder Permissions',
                    <p>Optional. Enable if macOS blocks file access in Desktop, Documents, Downloads, or external disks.</p>
                  )}
                </span>
              </div>
            </div>
            <div className="kv-table"><div className="kv-label">Action</div><div className="kv-value">
              <button className="btn-primary" type="button" id="host-open-permissions-btn" disabled={disabled} onClick={() => void requestOysterunSessionSurface('/dev/open-permissions-settings', { method: 'POST', body: '{}' }).then(() => showOysterunShellNotice('System Settings opened'), (reason) => showOysterunShellNotice(errorText(reason) || 'Could not open System Settings', { error: true, durationMs: 3200 }))}>Open System Settings</button>
            </div></div>
          </div>
          <Section
            id="host-preferences-identity-section"
            title="Host Settings"
            info={renderInfo(
              'host-preferences-identity-section',
              'Host Settings',
              <>
                <p><strong>Host Display Name:</strong> Identifies this Host across your devices.</p>
                <p><strong>Default Browse Root (Project Root):</strong> Top-level folder where your projects live on this Host. Only first-level project folders directly under Project Root can use Oysterun Website, Scheduler, and one-click Skills updates.</p>
                <p>Restart Host restarts only Oysterun, and all existing Sessions will be auto-restored.</p>
              </>
            )}
          >
            <Field label="Host Display Name"><div className="value-stack"><input id="host-display-name" type="text" value={draft.displayName} disabled={disabled} placeholder="oysterun-MyHost" onChange={(event) => patch({ displayName: event.target.value })} /></div></Field>
            <Field label="Default Browse Root"><div className="value-stack"><div className="control-cell folder-path-control-cell"><input id="host-default-browse-path" type="text" value={draft.defaultBrowsePath} disabled={disabled} onChange={(event) => patch({ defaultBrowsePath: event.target.value })} /><button id="host-default-browse-path-picker" className="icon-btn folder-picker-btn" type="button" aria-label="Choose folder" title="Choose Folder" disabled={disabled} onClick={() => { rememberDraft('folder-picker'); navigate(`/app/folder-picker?${new URLSearchParams({ target: 'host-default-browse-path', path: draft.defaultBrowsePath, return_path: '/app/settings' })}`); }}>📁</button></div></div></Field>
            <Field label="Active Config File" full><div className="mono-path settings-plain-path" id="host-preferences-config-path">{preferences?.config_path || '--'}</div></Field>
            {macLogin.supported ? (
              <Field label="Mac login" valueClass="settings-checkbox-row-value">
                <div className="value-stack" data-oysterun-mac-login-row={macLogin.snapshot?.effective || 'loading'}>
                  <div className="toggle-row">
                    <span>
                      <span className="hp-title-with-info">
                        <strong id="host-mac-login-label">Start Oysterun Host when I log in to this Mac</strong>
                        {renderInfo(
                          'host-mac-login-status',
                          'Mac login',
                          <p>Saves immediately. Starts in the background without opening a browser.</p>
                        )}
                      </span>
                      {macLogin.inlineStatusText ? (
                        <div
                          className={`field-hint${macLogin.inlineStatusWarning ? ' field-warning' : ''}`}
                          id="host-mac-login-status-hint"
                          role="status"
                          aria-live="polite"
                        >
                          {macLogin.inlineStatusText}
                        </div>
                      ) : null}
                    </span>
                    <OysterunSwitch
                      id="host-mac-login-toggle"
                      aria-label="Start Oysterun Host when I log in to this Mac"
                      checked={macLogin.enabled}
                      disabled={disabled || !macLogin.loaded || macLogin.saving}
                      onChange={(event) => void macLogin.toggle(event.target.checked)}
                    />
                  </div>
                </div>
              </Field>
            ) : null}
            <Field label="Restart Host"><div className="value-stack host-restart-action"><button className="btn-primary settings-row-action-btn" type="button" id="host-restart-btn" disabled={disabled || restartLoading || lifecycle.running || updateConfirmation || Boolean(lifecycle.handoff) || restartBlockedByUpdate || !preferences?.host_restart_supported || dirty} onClick={restartHost}>Restart Host</button><div className="field-hint" id="host-restart-status" role="status" aria-live="polite">{restartStatusCopy}</div>{restartRecoveryVisible ? <><button className="btn-ghost btn-compact p442-diagnostic-row-action" type="button" id="host-restart-diagnostics-btn" disabled={disabled || recoveryDiagnosticLoading || lifecycle.running} onClick={() => void downloadRecoveryDiagnostic()}>{recoveryDiagnosticLoading ? 'Preparing summary...' : 'Download diagnostic summary'}</button>{recoveryPromptText ? <button className="btn-ghost btn-compact p442-diagnostic-row-action" type="button" id="host-restart-recovery-prompt-btn" onClick={copyRecoveryPrompt}>Copy recovery prompt</button> : null}<div className="field-hint" id="host-restart-recovery-status" role="status" aria-live="polite">{recoveryDiagnosticStatus}</div></> : null}</div></Field>
          </Section>
          <Section
            id={HOST_PREFERENCES_UPDATE_SECTION_ID}
            title="Update"
            info={renderInfo(
              HOST_PREFERENCES_UPDATE_SECTION_ID,
              'Update',
              <p>Check for new Oysterun releases and update with automatic Session restore. To restart without updating, use Restart Host under Host Settings.</p>
            )}
            pill={update?.update_available === true ? <span className="pill hp-pill-amber" id="host-update-available-pill">Update available</span> : undefined}
          >
            <Field label="Current Version"><div className="value-stack"><div className="mono-path" id="host-update-current">{update?.current_version || '--'}</div>{updateConflict ? <div className="field-hint field-warning" id="host-update-approved-conflict-error" role="alert">{updateConflict.message}</div> : null}{updateConflict?.requiresAppReplacement ? <div className="control-cell"><a className="btn-ghost btn-compact" id="host-update-open-guide-btn" href={updateConflict.guideUrl || MACOS_FINDER_UPDATE_GUIDE_URL} target="_blank" rel="noreferrer">Open update guide<ExternalLinkIcon /></a></div> : null}</div></Field>
            {(update?.update_available === true || updateRunning || updateRecoveryVisible) ? (
              <Field label="Newest Version"><div className="value-stack"><div className="mono-path" id="host-update-newest">{update?.update_available === true && update?.current_version && updateNewest ? `${update.current_version} → ${updateNewest}` : updateNewest || '--'}</div><div className="mono-path hidden" id="host-update-latest" data-oysterun-p77-legacy-latest-alias="newest_version">{updateNewest || '--'}</div><div className="field-hint" id="host-update-status">{updateStatusCopy}</div></div></Field>
            ) : null}
            {betaUpdateVisible ? <Field label="Latest Beta"><div className="value-stack" data-oysterun-p021-beta-update-gate="config-debug-only">
              <div className="mono-path" id="host-update-beta-version">{betaVersion || '--'}</div>
              <div className="field-hint host-preferences-section-status" id="host-update-beta-status-row" role="status" aria-live="polite"><span className={`host-preferences-section-spinner${betaRefreshing ? '' : ' hidden'}`} id="host-update-beta-spinner" aria-hidden="true" /><span id="host-update-beta-status">{betaStatusCopy}</span></div>
              <div className="control-cell host-update-beta-actions">
                <button className="btn-ghost" type="button" id="host-update-beta-check-btn" disabled={disabled || betaPending || updateRunning || updateOperationBlocking || updateConfirmationVisible} onClick={() => void checkBeta()}>{betaPending ? (betaRefreshing ? 'Refreshing...' : 'Checking...') : betaError ? 'Retry' : 'Check Beta'}</button>
                <button className="btn-ghost host-update-beta-run-action" type="button" id="host-update-beta-run-btn" disabled={disabled || betaChecking || updateRunning || updateOperationBlocking || updateConfirmationVisible || !betaUpdateCanRun} onClick={openBetaConfirmation}><span className={`host-preferences-section-spinner${betaChecking ? '' : ' hidden'}`} id="host-update-beta-run-spinner" aria-hidden="true" /><span id="host-update-beta-run-label">{betaChecking ? 'Checking Beta...' : updateRunning ? 'Installing...' : 'Install Beta & Restart'}</span></button>
              </div>
            </div></Field> : null}
            <Field label="Action"><div className="control-cell">
              <button className="btn-primary p442-primary-row-action" type="button" id="host-update-check-btn" disabled={disabled || updateChecking || updateRunning || updateOperationBlocking || updateConfirmationVisible} onClick={() => void checkUpdate()}>{updateChecking ? 'Checking...' : 'Check for updates'}</button>
              {(update?.update_available === true || updateCanRun || updateRunning) ? (
                <button className="btn-primary p442-primary-row-action" type="button" id="host-update-run-btn" disabled={disabled || updateChecking || updateRunning || updateConfirmationVisible || updateOperationBlocking || !updateCanRun} onClick={openUpdateConfirmation}>{updateRunning ? 'Installing...' : 'Update & Restart'}</button>
              ) : null}
              {updateOperationRunning && !lifecycleOverlay ? (
                <span className="host-update-progress-spinner" id="host-update-progress-spinner" aria-hidden="true" />
              ) : null}
              {!restartOperation && updateOperationRunning && updatePhase ? (
                <div className="field-hint host-update-phase" id="host-update-phase">{updatePhase}</div>
              ) : null}
              {updateRecoveryVisible ? <>{recoveryAction?.kind === 'restore_and_restart' && recoveryAction.web_action !== 'copy_recovery_prompt' ? <button className="btn-primary p442-primary-row-action" type="button" id="host-update-recovery-btn" disabled={disabled || updateOperationRunning || lifecycle.running} onClick={runCardRecovery}>{recoveryAction.label}</button> : null}<button className="btn-ghost btn-compact p442-diagnostic-row-action" type="button" id="host-update-card-diagnostics-btn" disabled={disabled || recoveryDiagnosticLoading || lifecycle.running} onClick={() => void downloadRecoveryDiagnostic()}>{recoveryDiagnosticLoading ? 'Preparing summary...' : 'Download diagnostic summary'}</button>{recoveryPromptText ? <button className="btn-ghost btn-compact p442-diagnostic-row-action" type="button" id="host-update-recovery-prompt-btn" onClick={copyRecoveryPrompt}>Copy recovery prompt</button> : null}<div className="field-hint host-update-recovery-status" id="host-update-recovery-status" role="status" aria-live="polite">{recoveryDiagnosticStatus}</div></> : null}
              {update?.checked_at ? (
                <div className="field-hint host-update-last-checked" id="host-update-last-checked">{formatUpdateCheckedAt(update)}</div>
              ) : null}
            </div></Field>
          </Section>
          <section className="table-panel browser-notification-card" id="host-notification-card">
            <div className="table-title">
              <div className="table-title-main">
                <span className="hp-title-with-info">
                  <strong>Notification</strong>
                  {renderInfo(
                    'host-notification-card',
                    'Notification',
                    <p>{notificationCopy.summary} Sound switches mute alert sounds only without disabling notifications.</p>
                  )}
                </span>
              </div>
              {showNotificationStatePill && notification.state !== 'blocked' ? (
                <span className={`pill browser-notification-pill browser-notification-pill-${notification.state}`} id="host-notification-state-pill">{notificationCopy.label}</span>
              ) : null}
            </div>
            <div className="kv-table">
              <div className="kv-label">
                <span className="hp-title-with-info">
                  <span>Push Devices</span>
                  {renderInfo(
                    'push-info',
                    'Push Devices',
                    <>
                      <p>Choose which phones receive notifications from this Host. Select Save at the bottom of the page to apply changes. Reset discards unsaved changes.</p>
                      <p>Sign in with a Host password or device key, or pair with a new key to add a phone. A one-time sign-in leaves this list unchanged.</p>
                      <p>Signing in again won’t turn notifications back on. Phone permissions still apply. These switches don’t affect sign-in or sound.</p>
                    </>
                  )}
                </span>
              </div>
              <div className="kv-value" id="host-notification-push-devices" data-testid="host-notification-push-devices">
                <div className="value-stack">
                  {pushTargetsMode === 'loading' ? (
                    <span id="host-push-devices-loading">Loading…</span>
                  ) : pushTargetsMode === 'update_required' ? (
                    <span id="host-push-devices-update-required">Update required</span>
                  ) : pushTargetsMode === 'unavailable' ? (
                    <span id="host-push-devices-unavailable">Unavailable</span>
                  ) : pushTargets.length === 0 ? (
                    <span id="host-push-devices-empty">No push devices</span>
                  ) : (
                    pushTargets.map((target) => {
                      const isSavingRow = pushSavingIds[target.installation_id] === true;
                      const isUncertainRow = pushUncertainIds[target.installation_id] === true;
                      const rowStatus = isSavingRow
                        ? 'Saving…'
                        : isUncertainRow
                          ? 'Sync unavailable'
                          : target.registered === false
                            ? 'Not registered'
                            : '';
                      const override = pushDraftOverrides[target.installation_id];
                      const checked =
                        isSavingRow || isUncertainRow
                          ? target.enabled
                          : typeof override === 'boolean'
                            ? override
                            : target.enabled;
                      const switchDisabled = disabled || isSavingRow || isUncertainRow;
                      const switchId = `host-push-device-toggle-${target.installation_id}`;
                      return (
                        <label
                          className="toggle-row browser-notification-sound-row"
                          key={target.installation_id}
                          data-testid={`push-device-row-${target.installation_id}`}
                          style={{ minHeight: 44 }}
                        >
                          <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                            <strong>{target.display_label}</strong>
                            {rowStatus ? <div className="field-hint">{rowStatus}</div> : null}
                          </span>
                          <OysterunSwitch
                            id={switchId}
                            aria-label={target.display_label}
                            checked={checked}
                            disabled={switchDisabled}
                            onChange={(event) =>
                              handlePushTargetDraftToggle(target, event.target.checked)
                            }
                          />
                        </label>
                      );
                    })
                  )}
                </div>
              </div>
              {([
                ['Origin', <div className="mono-path" id="host-notification-origin">{notification.origin || '--'}</div>],
                ['Secure Context', <div className="value-stack"><div className="field-hint" id="host-notification-secure">{notification.nativeIOS ? 'Native app' : notification.secure ? 'Secure' : 'Not secure'}</div><div className={`field-hint notification-inline-notice${secureNotice ? '' : ' hidden'}`} id="host-notification-secure-notice">{secureNotice}</div></div>],
                ['Browser Permission', <div className="value-stack"><div className="field-hint" id="host-notification-permission">{notification.nativeIOS ? pushSnapshot.state === 'checking' || pushSnapshot.state === 'retrying' ? 'Checking' : pushSnapshot.reason === 'permission_denied' ? 'Permission denied' : notification.remoteRegistered ? 'Registered' : 'Not registered' : notification.supported ? notification.permission : 'n/a'}</div><div className={`field-hint notification-inline-notice${permissionNotice ? '' : ' hidden'}`} id="host-notification-permission-notice">{permissionNotice}</div></div>],
                ['Service Worker', <div className="field-hint" id="host-notification-service-worker">{notification.serviceWorkerState || '--'}</div>],
                ['Delivery Mode', <div className="field-hint" id="host-notification-delivery-mode">{notification.deliveryMode || '--'}</div>],
                ['Website Sound', <div className="field-hint" id="host-notification-website-sound">{notification.optionalSoundState || '--'}</div>],
                [isAndroidFCM ? 'FCM Registration' : 'APNs Registration', <div className="field-hint" id="host-notification-apns-state">{notification.nativeIOS ? notification.cloudRegistrationStatus || 'unknown' : 'n/a'}</div>],
                ['Retry State', <div className="field-hint" id="host-notification-retry-state">{notification.nativeIOS ? `${notification.reconciliationState || 'idle'}${notification.retryAttempt ? ` (attempt ${notification.retryAttempt})` : ''}${notification.lastError ? `: ${notification.lastError}` : ''}` : notification.lastError || 'No error recorded'}</div>],
              ] as Array<[string, React.ReactNode]>).map(([label, value]) => <React.Fragment key={label}>
                <div className={`kv-label host-notification-diagnostic-row${notificationDiagnosticsVisible ? '' : ' hidden'}`}>{label}</div>
                <div className={`kv-value host-notification-diagnostic-row${notificationDiagnosticsVisible ? '' : ' hidden'}`}>{value}</div>
              </React.Fragment>)}
              <div className="kv-value settings-checkbox-row-value"><label className="toggle-row browser-notification-sound-row"><span><strong>Sound notification on web</strong></span><OysterunSwitch id="host-notification-web-sound-toggle" checked={draft.notificationSoundWebEnabled} disabled={disabled} onChange={(event) => patch({ notificationSoundWebEnabled: event.target.checked })} /></label></div>
              <div className="kv-value settings-checkbox-row-value"><label className="toggle-row browser-notification-sound-row"><span><strong>Sound notification on app</strong></span><OysterunSwitch id="host-notification-app-sound-toggle" checked={draft.notificationSoundAppEnabled} disabled={disabled} onChange={(event) => patch({ notificationSoundAppEnabled: event.target.checked })} /></label></div>
              <div className="kv-label">Actions</div>
              <div className="kv-value"><div className="toolbar browser-notification-actions">
                <button className="btn-primary p442-primary-row-action" type="button" id="host-notification-recheck-btn" style={{ minHeight: 44 }} disabled={disabled} onClick={recheckNotifications}>Re-check</button>
                <button className="btn-primary p442-primary-row-action" type="button" id="host-notification-test-btn" style={{ minHeight: 44 }} onClick={() => void sendTestNotification()}>Send test notification</button>
                <button className={`btn-primary${canOpenManagedEndpoint ? '' : ' hidden'}`} type="button" id="host-notification-open-managed-endpoint-btn" onClick={() => { if (!/^https:\/\//i.test(managedEndpoint)) { showOysterunShellNotice('A healthy HTTPS Managed Endpoint is unavailable.', { error: true }); return; } window.open(new URL(`${window.location.pathname}${window.location.search}${window.location.hash}`, `${managedEndpoint.replace(/\/+$/, '')}/`).toString(), '_blank', 'noopener'); }}>Open Managed Endpoint</button>
                <button className={`btn-ghost btn-compact p442-diagnostic-row-action host-notification-diagnostic-row${notificationDiagnosticsVisible ? '' : ' hidden'}`} type="button" id="host-notification-copy-debug-btn" onClick={() => void copyNotificationDebugInfo()}>Copy Debug Info</button>
              </div></div>
            </div>
          </section>
          <hr className="hp-section-group-divider" />
          <p className="hp-section-group-heading" id="host-preferences-group-advanced-ai" data-oysterun-section-group="advanced-ai">Advanced &amp; AI</p>
          <Section
            id="host-preferences-voice-input-section"
            title={voiceModel ? `Voice Input (${voiceModel})` : 'Voice Input'}
            titleId="host-voice-input-title"
            info={renderInfo(
              'host-preferences-voice-input-section',
              'Voice Input',
              <>
                <p>Dictate in Chat using OpenAI transcription. Test &amp; Save checks your API token on the sample clip and enables Voice Input if it passes.</p>
                <p>Need a key? Create one at <a href={OPENAI_API_KEYS_URL} target="_blank" rel="noreferrer">OpenAI API Keys<ExternalLinkIcon /></a> (starts with <code>sk-</code>, e.g. <code>sk-proj-...</code>).</p>
              </>
            )}
          >
            <Field label="OpenAI API Token"><div className="value-stack">
              <div className="control-cell">
                <input id="host-voice-input-token" type="text" className="voice-input-secret-input" inputMode="text" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                  placeholder={tokenConfigured && voice.token_masked ? voice.token_masked : 'Paste OpenAI API key (sk-...)'}
                  aria-label={tokenConfigured && !pendingReplacement ? `Saved OpenAI API token ${voice.token_masked}. Enter a new token to replace it.` : 'OpenAI API token'}
                  value={voiceToken} disabled={voiceBusy} onChange={(event) => { setVoiceToken(event.target.value); resetVoiceTest(); }} />
                <button className={`btn-primary btn-compact${pendingReplacement ? '' : ' hidden'}`} id="host-voice-input-discard-token-draft-btn" type="button" disabled={voiceBusy} onClick={() => { if (loading || saving || voiceTestRunning || voiceTokenClearing) return; setVoiceToken(''); resetVoiceTest(); }}>Discard New Token</button>
                <button className={`btn-primary btn-compact${pendingReplacement || !tokenConfigured ? ' hidden' : ''}`} id="host-voice-input-remove-saved-token-btn" type="button" disabled={voiceBusy} onClick={() => void removeVoiceToken()}>Remove Saved Token</button>
              </div>
              <div className="field-hint mono-path voice-input-token-status" id="host-voice-input-token-status">{voiceTokenStatus}</div>
              <div className="field-hint voice-input-warning" id="host-voice-input-client-warning">{voiceClientWarning}</div>
            </div></Field>
            <Field label="Sample"><div className="value-stack">
              <audio className="voice-input-sample-player" id="host-voice-input-sample-player" controls preload="metadata" src={voiceSample.url || undefined} />
              {(voiceSample.loading || voiceSample.error) ? (
                <div className="field-hint" id="host-voice-input-sample-status">{voiceSample.loading ? 'Loading sample...' : voiceSample.error}</div>
              ) : null}
              <div className="toolbar"><button className="btn-primary" id="host-voice-input-test-btn" type="button" disabled={voiceBusy || (pendingReplacement ? voiceToken.trim().length < 10 : !tokenConfigured)} onClick={() => void testVoice()}>{voiceTestRunning ? 'Testing...' : voiceToken ? 'Test & Save Token' : tokenConfigured ? 'Retest Saved Token' : <>Test &amp; Save Token</>}</button></div>
              <div className={`field-hint${voiceTestError ? ' voice-input-warning' : ''}`} id="host-voice-input-test-status">{voiceLatencyMs !== null ? `${voiceTestCopy} ${voiceLatencyMs} ms` : voiceTestCopy}</div>
              <div className="mono-path" id="host-voice-input-test-transcript">{voiceTranscript ? `Actual transcript: ${voiceTranscript}` : ''}</div>
            </div></Field>
            <Field label="Availability" valueClass="settings-checkbox-row-value">
              <div className="toggle-row"><span><strong>Enable Voice Input</strong><div className="field-hint" id="host-voice-input-availability">{voiceAvailability}</div></span>
                <button className="scheduler-row-toggle host-voice-input-toggle" id="host-voice-input-enabled-toggle" type="button" role="switch" aria-checked={voiceInputEnabled ? 'true' : 'false'} aria-disabled={voiceToggleDisabled ? 'true' : 'false'} aria-label="Enable Voice Input" disabled={voiceToggleDisabled} onClick={() => patch({ voiceInputEnabled: !voiceInputEnabled })}><span aria-hidden="true" /></button>
              </div>
              <div className={`voice-input-usage-summary${voiceInputEnabled ? '' : ' hidden'}`} id="host-voice-input-usage-summary">
                <div id="host-voice-input-usage-24h">{voiceInputEnabled ? usageLine('Last 24 hours', '24h') : ''}</div>
                <div id="host-voice-input-usage-7d">{voiceInputEnabled ? usageLine('Last 7 days', '7d') : ''}</div>
                <div id="host-voice-input-usage-30d">{voiceInputEnabled ? usageLine('Last 30 days', '30d') : ''}</div>
                <div className={`field-hint voice-input-warning${voiceUsage.error ? '' : ' hidden'}`} id="host-voice-input-usage-error">{voiceUsage.error}</div>
                <button className="btn-ghost voice-input-usage-detail-link" id="host-voice-input-usage-detail-btn" type="button" disabled={usageLoading} onClick={() => { rememberDraft('voice-input-usage'); navigate('/app/host-preferences/voice-input-usage'); }}>View Usage Stats Detail</button>
              </div>
            </Field>
          </Section>
          <OysterunSkillsSection
            skills={oysterunSkills}
            titleInfo={renderInfo(
              HOST_PREFERENCES_SKILLS_SECTION_ID,
              'Oysterun Skills',
              <>
                <p>Oysterun Skills teach AI agents how to use this Host.</p>
                <p>To install them, turn on <strong>Install/Overwrite Oysterun Skills</strong> when you start a Session.</p>
                <p><strong>Update all</strong> only updates existing Oysterun Skills in top-level project folders under Default Browse Root.{' '}<a href={OYSTERUN_SKILLS_TUTORIAL_URL} target="_blank" rel="noreferrer">More info<ExternalLinkIcon /></a></p>
              </>
            )}
          />
          <Section
            id="host-preferences-workspace-restore-section"
            title="Session Workspace Restore"
            info={renderInfo(
              'host-preferences-workspace-restore-section',
              'Session Workspace Restore',
              <p>Restore previously running Sessions after Oysterun stops.</p>
            )}
            data-oysterun-p201-workspace-restore="host-preferences"
          >
            <Field label="Automatic restore"><label className="toggle-row"><span><strong>Restore previous Sessions after restart</strong></span><OysterunSwitch id="host-restore-previous-sessions-toggle" checked={draft.restorePreviousSessionsAfterRestart} disabled={disabled} onChange={(event) => patch({ restorePreviousSessionsAfterRestart: event.target.checked })} /></label></Field>
            <Field label="Previous Sessions"><div className="value-stack">
              <div className="hp-restore-collapse" id="host-restore-previous-sessions-collapse" data-open={restoreListOpen ? 'true' : 'false'}>
                <button
                  className="hp-restore-collapse-header"
                  id="host-restore-previous-sessions-toggle-list"
                  type="button"
                  aria-expanded={restoreListOpen}
                  aria-controls="host-restore-previous-sessions-body"
                  onClick={() => setRestoreListOpen((open) => !open)}
                >
                  <OysterunChevron variant="inline" size={16} expanded={restoreListOpen} className="hp-restore-chevron" />
                  <span>{`Previous Sessions (${pendingRestoreSessions.length})`}</span>
                </button>
                {restoreListOpen ? (
                  <div className="hp-restore-collapse-body" id="host-restore-previous-sessions-body">
                    {pendingRestoreSessions.length === 0 ? (
                      <div className="hp-restore-empty" id="host-restore-previous-sessions-empty">
                        {liveRestoreCount > 0
                          ? `All previous Sessions are already running (${liveRestoreCount} live).`
                          : 'No previous Sessions are waiting to restore.'}
                      </div>
                    ) : (
                      <>
                        <div className="hp-restore-toolbar">
                          <button
                            className="btn-primary btn-compact"
                            type="button"
                            id="host-restore-previous-sessions-btn"
                            disabled={disabled || restoreLoading || Boolean(restoringSessionId) || restorablePendingSessions.length === 0}
                            onClick={() => void restorePrevious()}
                          >
                            {restoreLoading ? 'Restoring...' : `Restore all (${restorablePendingSessions.length})`}
                          </button>
                        </div>
                        <div className="hp-restore-list" id="host-restore-previous-sessions-list">
                          {pendingRestoreSessions.map((entry) => {
                            const sid = entry.session_id || '';
                            const label = entry.session_name || sid || 'Session';
                            const isFailed = entry.state === 'failed';
                            const isThisRestoring = Boolean(sid && restoringSessionId === sid);
                            const subParts = [
                              restoreProviderLabel(entry.provider),
                              restoreFolderLabel(entry.agent_folder),
                              isFailed ? oysterunRestoreFailureReason(entry.reason, entry.oom_confirmed) : '',
                            ].filter(Boolean);
                            return (
                              <div className="hp-restore-row" key={sid || label} data-restore-session-id={sid}>
                                <div className="hp-restore-row-info">
                                  <div className="hp-restore-row-name">{label}</div>
                                  {subParts.length ? (
                                    <div className={`hp-restore-row-sub${isFailed ? ' is-failed' : ''}`}>
                                      {subParts.join(' · ')}
                                    </div>
                                  ) : null}
                                </div>
                                <button
                                  className="btn-ghost btn-compact hp-restore-row-btn"
                                  type="button"
                                  data-restore-session-btn={sid}
                                  aria-label={`Restore ${label}`}
                                  disabled={disabled || restoreLoading || Boolean(restoringSessionId) || !sid || isFailed}
                                  onClick={() => void restorePrevious(sid, label)}
                                >
                                  {isThisRestoring ? 'Restoring...' : isFailed ? 'Failed' : 'Restore'}
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      </>
                    )}
                  </div>
                ) : null}
              </div>
              {restoreStatusCopy ? <div className="field-hint" id="host-restore-previous-sessions-status" role="status" aria-live="polite">{restoreStatusCopy}</div> : null}
            </div></Field>
          </Section>
          <Section
            id="host-preferences-telemetry-section"
            title="Help improve Oysterun?"
            info={renderInfo(
              'host-preferences-telemetry-section',
              'Help improve Oysterun?',
              <p>Sends one daily anonymous usage summary. Never sends chats, prompts, files, paths, terminal output, project names, or secrets.</p>
            )}
          ><Field label="Daily report"><label className="toggle-row"><span><strong>Send daily report</strong></span><OysterunSwitch id="host-daily-telemetry-toggle" checked={draft.dailyTelemetryEnabled} disabled={disabled} onChange={(event) => patch({ dailyTelemetryEnabled: event.target.checked })} /></label></Field></Section>
          <Section
            id="host-preferences-session-defaults-section"
            title="Session Defaults"
            info={renderInfo(
              'host-preferences-session-defaults-section',
              'Session Defaults',
              <p>Fresh Session Setup uses this default runtime when no folder or saved session config overrides it.</p>
            )}
          >
            <Field label="Provider Status" labelId="host-provider-section-status-label" valueId="host-provider-section-status-value" hidden={!providerStatusVisible}><div className="host-preferences-section-status" role="status" aria-live="polite"><span className={`host-preferences-section-spinner${catalog.loading ? '' : ' hidden'}`} id="host-provider-section-spinner" aria-hidden="true" /><span id="host-provider-section-status-copy">{providerStatusCopy}</span><button className={`btn-ghost${catalog.error && !catalog.loading ? '' : ' hidden'}`} type="button" id="host-provider-section-retry-btn" disabled={catalog.loading} onClick={() => void loadProviders()}>Retry</button></div></Field>
            <Field label="Default Runtime"><div className="value-stack">
              <select id="host-default-provider" value={availableProviders.length ? effectiveDefaultProvider || '' : ''} disabled={!availableProviders.length || providerControlsDisabled} onChange={(event) => patch({ defaultProvider: event.target.value as ProviderId })}>
                {availableProviders.length
                  ? availableProviders.map((id) => <option key={id} value={id}>{providerLabel(catalog, id)}</option>)
                  : <option value="" disabled>{catalogPending(catalog) ? 'Checking providers...' : catalogFailed(catalog) ? 'Provider status unavailable' : 'No available providers'}</option>}
              </select>
              <div id="host-default-provider-warning" className={`field-hint${defaultProviderWarning ? '' : ' hidden'}`}>{defaultProviderWarning}</div>
            </div></Field>
            <Field label="Notifications"><label className="toggle-row" data-oysterun-p56postfix1-host-default-notifications="notifications.enabled"><span><strong>Enable complete message notifications</strong></span><OysterunSwitch id="host-default-notifications-enabled" checked={draft.defaultNotificationsEnabled} disabled={disabled} onChange={(event) => patch({ defaultNotificationsEnabled: event.target.checked })} /></label></Field>
          </Section>
          <ProviderSection id="claude" sectionId="host-preferences-provider-claude-section" title="Claude Runtime Defaults" copy="Claude command path and update status for this Host." info={renderProviderInfo('claude', 'host-preferences-provider-claude-section', 'Claude Runtime Defaults', <p>Custom Claude CLI path. Leave blank to auto-detect from your terminal PATH.</p>)} draft={draft} savedCommand={baselineRef.current?.claudeCommand || ''} catalog={catalog} controlsDisabled={providerControlsDisabled} policiesEditable={policiesEditable} onPatch={patch} updateRow={providerUpdateRowOf('claude')} updateSubmitting={Boolean(providerUpdateSubmitting.claude)} updateOutcomeNote={providerUpdates?.batch && providerUpdateOutcome.claude?.batch === providerUpdates.batch ? providerUpdateOutcome.claude.text : ''} onUpdateProvider={() => void triggerProviderUpdate('claude')} manualPromptCopied={Boolean(providerManualCopied.claude)} onCopyManualPrompt={() => void copyProviderManualPrompt('claude')} />
          <ProviderSection id="codex" sectionId="host-preferences-provider-codex-section" title="Codex Runtime Defaults" copy="Codex command path and update status for this Host." info={renderProviderInfo('codex', 'host-preferences-provider-codex-section', 'Codex Runtime Defaults', <p>Custom Codex CLI path. Leave blank to auto-detect from your terminal PATH.</p>)} draft={draft} savedCommand={baselineRef.current?.codexCommand || ''} catalog={catalog} controlsDisabled={providerControlsDisabled} policiesEditable={policiesEditable} onPatch={patch} updateRow={providerUpdateRowOf('codex')} updateSubmitting={Boolean(providerUpdateSubmitting.codex)} updateOutcomeNote={providerUpdates?.batch && providerUpdateOutcome.codex?.batch === providerUpdates.batch ? providerUpdateOutcome.codex.text : ''} onUpdateProvider={() => void triggerProviderUpdate('codex')} manualPromptCopied={Boolean(providerManualCopied.codex)} onCopyManualPrompt={() => void copyProviderManualPrompt('codex')} />
          <ProviderSection id="xai" sectionId="host-preferences-provider-xai-section" title="Grok Runtime Defaults" copy="Official Grok CLI command path and update status for this Host." info={renderProviderInfo('xai', 'host-preferences-provider-xai-section', 'Grok Runtime Defaults', <p>Custom Grok CLI path. Leave blank to auto-detect from your terminal PATH.</p>)} draft={draft} savedCommand={baselineRef.current?.xaiCommand || ''} catalog={catalog} controlsDisabled={providerControlsDisabled} policiesEditable={policiesEditable} onPatch={patch} updateRow={providerUpdateRowOf('xai')} updateSubmitting={Boolean(providerUpdateSubmitting.xai)} updateOutcomeNote={providerUpdates?.batch && providerUpdateOutcome.xai?.batch === providerUpdates.batch ? providerUpdateOutcome.xai.text : ''} onUpdateProvider={() => void triggerProviderUpdate('xai')} manualPromptCopied={Boolean(providerManualCopied.xai)} onCopyManualPrompt={() => void copyProviderManualPrompt('xai')} />
          <ProviderSection id="agy" sectionId="host-preferences-provider-agy-section" title="Antigravity Runtime Defaults" copy="agy command path and status for this Host. Sign in by running agy in a terminal on this Host." info={renderProviderInfo('agy', 'host-preferences-provider-agy-section', 'Antigravity Runtime Defaults', <p>Custom agy CLI path (leave blank to auto-detect). Sign in by running <code>agy</code> in a terminal on this Host.</p>)} draft={draft} savedCommand={baselineRef.current?.agyCommand || ''} catalog={catalog} controlsDisabled={providerControlsDisabled} policiesEditable={policiesEditable} onPatch={patch} updateRow={providerUpdateRowOf('agy')} updateSubmitting={Boolean(providerUpdateSubmitting.agy)} updateOutcomeNote={providerUpdates?.batch && providerUpdateOutcome.agy?.batch === providerUpdates.batch ? providerUpdateOutcome.agy.text : ''} onUpdateProvider={() => void triggerProviderUpdate('agy')} manualPromptCopied={Boolean(providerManualCopied.agy)} onCopyManualPrompt={() => void copyProviderManualPrompt('agy')} />
          <ProviderSection id="opencode" sectionId="host-preferences-provider-opencode-section" title="OpenCode Runtime Defaults" copy="OpenCode command path and status for this Host. Sign in by running opencode auth login in a terminal on this Host; models of the providers you signed in to are listed in New Session." info={renderProviderInfo('opencode', 'host-preferences-provider-opencode-section', 'OpenCode Runtime Defaults', <p>Custom OpenCode CLI path (leave blank to auto-detect). Sign in with <code>opencode auth login</code> in a terminal on this Host.</p>)} draft={draft} savedCommand={baselineRef.current?.opencodeCommand || ''} catalog={catalog} controlsDisabled={providerControlsDisabled} policiesEditable={policiesEditable} onPatch={patch} updateRow={providerUpdateRowOf('opencode')} updateSubmitting={Boolean(providerUpdateSubmitting.opencode)} updateOutcomeNote={providerUpdates?.batch && providerUpdateOutcome.opencode?.batch === providerUpdates.batch ? providerUpdateOutcome.opencode.text : ''} onUpdateProvider={() => void triggerProviderUpdate('opencode')} manualPromptCopied={Boolean(providerManualCopied.opencode)} onCopyManualPrompt={() => void copyProviderManualPrompt('opencode')} />
        </div>
        <section id="host-debug-options" className={`table-panel${debugOptionsVisible ? '' : ' hidden'}`} aria-label="Debug options">
          {debugOptionsVisible ? <>
            <h3 className="hp-title-with-info">
              <span>Debug options</span>
              {renderInfo('host-debug-options', 'Debug options', <p>Developer debug flags for this Host. Press Save to apply changes.</p>)}
            </h3>
            {debugEntries.map((entry) => <div className="host-debug-option" data-debug-key={entry.key} key={entry.key}>
              <strong>{entry.description}</strong><code>{entry.key}</code>
              {(entry.restart_needed || entry.impact) ? <div className="field-hint">{(entry.restart_needed ? 'Host restart required. ' : '') + (entry.impact || '')}</div> : null}
              {(entry.type === 'object' ? entry.fields || [] : [entry]).map((field) => renderDebugField(entry, field))}
            </div>)}
          </> : null}
        </section>
        <div className="toolbar setup-actions host-preferences-table-actions">
          <button className="btn-primary" type="button" id="host-preferences-save-btn" disabled={loading || saving || !dirty} aria-disabled={loading || saving || !dirty ? 'true' : 'false'} onClick={() => void save()}>{saving ? 'Saving...' : 'Save'}</button>
          <button className="btn-primary" type="button" id="host-preferences-clear-btn" disabled={disabled} onClick={() => { if (baselineRef.current) setDraft(baselineRef.current); setDebugDraft({}); setPushDraftOverrides({}); pushDraftOpIdsRef.current = {}; discardRememberedDraft(); setError(''); }}>Reset</button>
          <button className="btn-primary" type="button" id="host-preferences-reload-btn" disabled={loading || saving} onClick={() => { setPushDraftOverrides({}); setPushUncertainIds({}); pushDraftOpIdsRef.current = {}; discardRememberedDraft(); void load(); }}>{loading ? 'Loading...' : basicUnavailable ? 'Retry' : 'Reload'}</button>
        </div>
        </div>
      </section></div>
    </section>
    <OysterunDraftBlockerGuard
      when={shouldBlockHostPreferencesLeave}
      confirmLeave={confirmLeave}
      onLeaveConfirmed={discardRememberedDraft}
    />
    <OysterunLifecycleOverlay view={lifecycleOverlay} busy={disabled} onConfirm={runUpdate} onCancel={lifecycleController.cancelUpdateConfirmation} onClose={lifecycleController.closeResult} />
    <OysterunOverlay
      open={Boolean(pendingHttpQrTargetUrl)}
      title="Pair over HTTP?"
      testId="oysterun-http-pairing-qr-confirm-overlay"
      onDialogKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setPendingHttpQrTargetUrl(null);
          return;
        }
        if (event.key === 'Tab') {
          const buttons = Array.from(
            event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
          );
          if (buttons.length === 0) return;
          event.preventDefault();
          const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const nextIdx = event.shiftKey
            ? idx <= 0
              ? buttons.length - 1
              : idx - 1
            : idx < 0 || idx >= buttons.length - 1
              ? 0
              : idx + 1;
          buttons[nextIdx]?.focus();
        }
      }}
      actions={[
        {
          label: 'Cancel',
          kind: 'secondary',
          buttonProps: {
            autoFocus: true,
            'data-testid': 'oysterun-http-pairing-qr-cancel',
          },
          onClick: () => setPendingHttpQrTargetUrl(null),
        },
        {
          label: 'Continue anyway',
          kind: 'danger',
          buttonProps: {
            'data-testid': 'oysterun-http-pairing-qr-continue',
          },
          onClick: () => {
            const expectedTarget = pendingHttpQrTargetUrl;
            setPendingHttpQrTargetUrl(null);
            if (!expectedTarget || expectedTarget !== pairingQrTargetUrl) return;
            void performGenerateQr();
          },
        },
      ]}
    >
      <p style={{ overflowWrap: 'anywhere', wordBreak: 'break-word', maxWidth: '100%' }}>
        This QR code points to{' '}
        <strong
          data-testid="oysterun-http-pairing-qr-url"
          style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}
        >
          {pendingHttpQrTargetUrl}
        </strong>
        , which uses unencrypted HTTP. Someone on the network could steal your credentials or take
        over your session when you pair or sign in.
      </p>
    </OysterunOverlay>
  {dialog}
  </SharedHostFrame>;
}
