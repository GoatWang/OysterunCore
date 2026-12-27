import { folderAgentId, generatedSessionName } from '../../sessionIdentity';
import { OysterunSwitch, OysterunRefreshIcon } from '../../OysterunControls';
/* eslint-disable jsx-a11y/label-has-associated-control, no-nested-ternary */
import React, { FormEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { agyUpdateRequired, sessionSetupPickerProviders } from './sessionSetupProviderPicker';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { subscribeManagedHostConnectionStatus } from '../../../../../connectivity/managed-host-browser.mjs';

import {
  forgetOysterunMatrixBootstrapForSession,
  forgetOysterunSessionStopJump,
  getOysterunBootstrappedHostSessionId,
  isOysterunCurrentChatReadOnly,
  oysterunHostPageErrorText,
  recordOysterunHostTelemetryFeature,
  requestOysterunSessionSurface,
} from '../../OysterunHostClient';
import { SessionTagPicker } from '../profile/SessionTagPicker';
import '../profile/ProfileSurface.css';
import { SharedHostFrame } from '../shared/SharedHostFrame';
import { resolveOysterunShellNotice, showOysterunShellNotice } from '../../OysterunShellNotice';
import { createSessionSetupProviderCheckDiagnostics } from '../../OysterunSessionSetupDiagnostics';
import { reopenOysterunSessionChat } from '../../OysterunInAppNavigation';
import { oysterunHostActionErrorText, oysterunTranslateUserError } from '../../oysterunUserError';
import { OYSTERUN_TRAFFIC_LIMIT_MESSAGE } from '../../oysterunTrafficLimit';

// Session Setup keeps the v1.6.0-beta.32 page (dev/client/web/src/index.template.html
// SessionSetupView and its create-form controller) as the visual and behavioural reference.

type ProviderModel = {
  id: string;
  label?: string;
  hidden?: boolean;
  reasoningEffortOptions?: string[];
  defaultReasoningEffort?: string;
  reasoning_effort_options?: string[];
  default_reasoning_effort?: string;
};
type ProviderInstallation = {
  state?: 'installed' | 'not_installed' | 'update_required';
  reason?: string | null;
  command_path?: string | null;
  source?: 'configured' | 'automatic';
  version?: string | null;
  minimum_version?: string | null;
};
type Provider = {
  id: string;
  label?: string;
  description?: string;
  commandAvailable?: boolean;
  defaultModel?: string;
  defaultModelSelectionAutomatic?: boolean;
  savedDefaultModel?: string | null;
  savedDefaultModelAvailable?: boolean;
  modelOptions?: string[];
  models?: ProviderModel[];
  reasoningEffortOptions?: string[];
  permissionModeOptions?: string[];
  approvalPolicyOptions?: string[];
  modelCatalogStatus?: { error?: string | null };
  commandStatus?: {
    status?: string;
    command?: string;
    version?: string;
    version_status?: string;
    supported_version?: boolean;
    minimum_version?: string;
    notice?: string;
    source?: string;
  };
  command_available?: boolean;
  command_status?: Provider['commandStatus'];
  installation?: ProviderInstallation | null;
  default_model?: string;
  default_model_selection_automatic?: boolean;
  saved_default_model?: string | null;
  saved_default_model_available?: boolean;
  model_options?: string[];
  reasoning_effort_options?: string[];
  permission_mode_options?: string[];
  approval_policy_options?: string[];
  model_catalog_status?: { error?: string | null };
};
type ModelRefreshState = {
  providerId: string;
  status: 'idle' | 'refreshing' | 'complete' | 'error';
  message: string;
};
type SourceRow = {
  session_id: string;
  agent_id: string;
  session_name?: string;
  tags?: string[];
  agent_folder?: string;
  runtime?: string;
  model?: string;
  reasoning_effort?: string;
  permission_mode?: string;
  approval_policy?: string;
  kind?: 'running' | 'history';
  running?: boolean;
};
type SourceStatus = SourceRow & {
  alive?: boolean;
  provider?: string;
  cwd?: string;
  notification_settings?: { notifications_enabled?: boolean };
};
type SetupForm = {
  agentId: string;
  sessionName: string;
  tags: string[];
  folder: string;
  notifications: boolean;
  provider: string;
  model: string;
  effort: string;
  policy: string;
  installSkills: boolean;
  websiteEnabled: boolean;
  websiteAccess: string;
  websitePassword: string;
  telegramEnabled: boolean;
  telegramTools: boolean;
  telegramToken: string;
  telegramUsers: string;
  telegramTestTarget: string;
  persistConfig: boolean;
  // P486 QU3: shown when a model change could not keep the chosen OpenCode effort.
  effortNote: string;
  // beta.32 createSessionNameState: manualFill leaves the name empty with a placeholder and an
  // Update session name button; autoFill (Duplicate / Resume) fills it and follows Agent ID edits.
  namePolicy: 'manualFill' | 'autoFill';
  nameTouched: boolean;
  runtimeEdited: boolean;
  websiteEdited: boolean;
};
type TelegramSettings = {
  enabled?: boolean;
  send_tool_messages?: boolean;
  bot_token?: string;
  bot_token_configured?: boolean;
  bot_token_redacted?: boolean;
  allowed_users?: string[];
  allowed_users_configured?: boolean;
  allowed_users_redacted?: boolean;
  allowed_users_allow_all?: boolean;
  allowed_users_count?: number;
};
type FolderConfig = {
  agent_folder?: string;
  hasConfig?: boolean;
  provider?: string;
  model?: string;
  reasoningEffort?: string;
  permissionMode?: string;
  approvalPolicy?: string;
  notifications?: { notifications_enabled?: boolean };
  webEnabled?: boolean;
  webAccess?: string;
  websiteEligible?: boolean;
  website?: {
    enabled?: boolean;
    access?: string;
    password?: string;
    browser_root_authorized?: boolean;
    reason_message?: string;
  };
  telegram?: TelegramSettings;
  rawConfig?: {
    notifications?: { enabled?: boolean };
    web?: { enabled?: boolean; access?: string };
    telegram?: TelegramSettings;
  };
};
type SetupConfig = {
  provider?: string;
  model?: string;
  reasoningEffort?: string;
  permissionMode?: string;
  approvalPolicy?: string;
  notifications?: { notifications_enabled?: boolean };
};
type FolderLoadOptions = {
  applyFormValues?: boolean;
  fillIdentity?: boolean;
  providerOverride?: string;
  setupConfig?: SetupConfig | null;
  modelOverride?: string;
  showError?: boolean;
};
type SkillStatus = {
  reason?: string;
  disabled?: boolean;
  can_install?: boolean;
  default_checked?: boolean;
};
type HostSetupDefaults = {
  defaultProvider: string;
  notificationsEnabled: boolean;
  webEnabled: boolean;
  webAccess: string;
  accountBound?: boolean | null;
  permissionPolicyDropdown: boolean;
  providers: Record<string, Record<string, unknown>>;
};
type FolderConfigState = {
  folder: string;
  hasConfig: boolean;
  websiteEligible: boolean;
  websiteReason: string;
} | null;

/**
 * beta.32 Scheduler setup mode (sessionSetupSchedulerModeActive): the Scheduler editor opens this
 * page with its unsaved draft; Use Setup returns the Session Setup snapshot to that draft.
 * `setupDraft` fills the form like applyHostSchedulerDraftToSessionSetupSchedulerForm (Create
 * new, the setup-card pencil, list Duplicate); `copySource` fills it like
 * fillCreateFormFromHistory(record, { resume: false }) (Copy from session).
 */
export type SchedulerSetupHandoff = {
  returnDraft: Record<string, any>;
  returnDraftBase?: Record<string, any> | null;
  returnMode: 'create' | 'copy' | 'setup' | 'edit' | 'duplicate';
  setupDraft: Record<string, any> | null;
  copySource: { label: string; record: Record<string, any> } | null;
  banner: string;
};

const schedulerEditorPath = (draft: Record<string, any>) =>
  draft.id && draft.id !== '__new__'
    ? `/app/scheduler?schedule_id=${encodeURIComponent(draft.id)}`
    : '/app/scheduler?mode=new';

const schedulerEditorState = (handoff: SchedulerSetupHandoff, draft: Record<string, any>) => ({
  schedulerDraft: draft,
  schedulerDraftBase: handoff.returnDraftBase,
  schedulerDuplicate: handoff.returnMode === 'duplicate',
});

const DRAFT_PREFIX = 'oysterun_session_setup_react_draft:';
const SCHEDULER_DRAFT_SUFFIX = ':scheduler';
// beta.32 sanitizeSchedulerSessionSetupPayload (debug-only allowed_paths / runtime_capabilities
// are not shown by this page).
const SCHEDULER_SETUP_PAYLOAD_KEYS = [
  'provider',
  'session_name',
  'interface_type',
  'model',
  'reasoning_effort',
  'permission_mode',
  'approval_policy',
  'allow_dangerously_skip_permissions',
  'dangerous_mode',
  'notifications_enabled',
  'tags',
];
const sanitizeSchedulerSetupPayload = (payload: unknown): Record<string, any> => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {};
  const source = payload as Record<string, unknown>;
  const clean: Record<string, any> = {};
  SCHEDULER_SETUP_PAYLOAD_KEYS.forEach((key) => {
    if (Object.prototype.hasOwnProperty.call(source, key) && source[key] !== undefined)
      clean[key] = source[key];
  });
  return clean;
};
const PROVIDER_CATALOG_TIMEOUT_MS = 60_000;
const PROVIDER_CHECK_CONNECTION_INTERRUPTED =
  'The Host connection was interrupted while checking providers. Retry the provider check.';
const PROVIDER_CHECK_TIMEOUT = 'Provider catalog request timed out. Retry the provider check.';

export function isSessionSetupTransportInterruption(reason: unknown): boolean {
  const candidate = (reason ?? {}) as { status?: unknown; name?: unknown; code?: unknown; message?: unknown };
  if (typeof candidate.status === 'number') return false;
  if (candidate.name === 'AbortError') return true;
  const code = typeof candidate.code === 'string' ? candidate.code : '';
  if (/^(managed_host_|logical_transport_)/.test(code)) return true;
  const message = typeof candidate.message === 'string' ? candidate.message : String(reason ?? '');
  return /User-Initiated Abort|DataChannel|Logical transport|Managed (?:Oysterun )?Host (?:is unavailable|connection)|The operation was aborted|Failed to fetch|Load failed|NetworkError/i.test(
    message
  );
}

function providerCheckConnectionRestored(status: Record<string, unknown>): boolean {
  const state = String(status.host_page_connection_state ?? status.connection_state ?? '');
  return (
    status.closed !== true &&
    status.browser_online !== false &&
    status.managed_host_unavailable !== true &&
    status.reconnect_pending !== true &&
    !['closed', 'disconnected', 'recovering', 'unavailable'].includes(state)
  );
}
const normalizeDuplicateSetupReturnPath = (
  requested: string,
  sourceSessionId: string,
  resume: boolean
): string => {
  if (!requested || !sourceSessionId || resume) return '';
  try {
    const base = new URL(window.location.origin);
    const target = new URL(requested, base);
    if (target.origin !== base.origin) return '';
    if (!/^\/app\/sessions\/[^/]+\/chat$/.test(target.pathname)) return '';
    return `${target.pathname}${target.search}${target.hash}`;
  } catch {
    return '';
  }
};
// beta.32 kept #session-setup-view mounted (hidden) between visits, so a later visit in the same
// page reopened at the scroll position the previous visit left; a new page (reload, or the
// folder-picker return, which loaded a new document) started at the top.
let sessionSetupScrollTop = 0;
const WEBSITE_ROOT_REASON = 'Website is available only for agents in the Browser Root.';
const emptyHostDefaults = (): HostSetupDefaults => ({
  defaultProvider: '',
  notificationsEnabled: true,
  webEnabled: false,
  webAccess: 'owner_only',
  permissionPolicyDropdown: false,
  providers: {},
});
const emptyForm = (): SetupForm => ({
  agentId: '',
  sessionName: '',
  tags: [],
  folder: '',
  notifications: true,
  provider: '',
  model: '',
  effort: '',
  policy: '',
  installSkills: false,
  websiteEnabled: false,
  websiteAccess: 'owner_only',
  websitePassword: '',
  telegramEnabled: false,
  telegramTools: false,
  telegramToken: '',
  telegramUsers: '',
  telegramTestTarget: '',
  persistConfig: false,
  effortNote: '',
  namePolicy: 'manualFill',
  nameTouched: false,
  runtimeEdited: false,
  websiteEdited: false,
});
const normalizeTags = (value: string[]): string[] => {
  if (value.length > 10) throw new Error('A Session may contain at most 10 tags.');
  const identities = new Set<string>();
  return value.map((raw, index) => {
    const tag = raw.trim();
    if (!tag) throw new Error(`Session tag ${index + 1} must not be empty.`);
    if (tag.includes(',')) throw new Error(`Session tag ${index + 1} must not contain a comma.`);
    if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(raw))
      throw new Error(
        `Session tag ${index + 1} must not contain line breaks or control characters.`
      );
    if ([...tag].length > 128)
      throw new Error(`Session tag ${index + 1} must be at most 128 visible Unicode characters.`);
    const identity = tag.normalize('NFKC');
    if (identities.has(identity))
      throw new Error(`Session tag ${index + 1} duplicates an earlier tag.`);
    identities.add(identity);
    return tag;
  });
};
const uniqueStrings = (values: unknown[]): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  values.forEach((value) => {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    result.push(trimmed);
  });
  return result;
};
// beta.32 parseTelegramAllowedUsersInput: a dot means every user and replaces explicit ids.
const parseTelegramAllowedUsers = (value: string): string[] => {
  const normalized = uniqueStrings(value.split(','));
  return normalized.includes('.') ? ['.'] : normalized;
};
const normalizeTelegram = (value: TelegramSettings | undefined | null) => {
  const source = value && typeof value === 'object' ? value : {};
  const botToken = typeof source.bot_token === 'string' ? source.bot_token : '';
  const allowedUsers = Array.isArray(source.allowed_users)
    ? uniqueStrings(source.allowed_users)
    : [];
  const botTokenRedacted = source.bot_token_redacted === true && !botToken;
  const allowedUsersRedacted = source.allowed_users_redacted === true && !allowedUsers.length;
  return {
    enabled: source.enabled === true,
    sendToolMessages: source.send_tool_messages === true,
    botToken,
    allowedUsersText: allowedUsers.join(','),
    botTokenConfigured:
      source.bot_token_configured === true || botTokenRedacted || botToken.length > 0,
    botTokenRedacted,
    allowedUsersRedacted,
    allowedUsersAllowAll: source.allowed_users_allow_all === true || allowedUsers.includes('.'),
  };
};
type TelegramConfigured = ReturnType<typeof normalizeTelegram>;
const telegramSettingsStatus = (config: TelegramConfigured): string => {
  const parts: string[] = [];
  if (config.botToken) parts.push('Bot token loaded');
  else if (config.botTokenRedacted) parts.push('Bot token not loaded in this Owner response');
  if (config.allowedUsersText) parts.push(`Allowed users: ${config.allowedUsersText}`);
  else if (config.allowedUsersAllowAll) parts.push('Allowed users: .');
  else if (config.allowedUsersRedacted)
    parts.push('Allowed users not loaded in this Owner response');
  return parts.join('. ');
};
const PERMISSION_MODE_LABELS: Record<string, string> = {
  bypassPermissions: 'Approve everything',
  default: 'Ask when needed',
  plan: 'Plan only (read-only)',
  acceptEdits: 'Auto-approve file edits',
};
const permissionModeLabel = (value: string) =>
  PERMISSION_MODE_LABELS[value] || 'Reported by runtime';
const providerSkillStatusText = (status: SkillStatus | null): string => {
  if (!status) return 'Provider skill status is unavailable for the selected folder.';
  switch (status.reason) {
    case 'missing_oysterun_skill_set':
      return 'Oysterun skills are missing for this provider and will be installed at session start.';
    case 'existing_owned_oysterun_skill_set':
      return 'Oysterun skills are already installed. Check to overwrite them at session start.';
    case 'existing_owned_oysterun_skill_set_requires_overwrite':
      return 'Oysterun skills are already installed. Confirm overwrite to update them.';
    case 'existing_unowned_oysterun_skill_set':
      return 'An existing Oysterun folder is missing the ownership marker; overwrite is disabled.';
    case 'unsupported_provider_skill_root':
      return 'This runtime does not expose a supported provider skill folder.';
    case 'installed_missing_oysterun_skill_set':
      return 'Oysterun skills were installed into the provider skill folder.';
    case 'overwrote_owned_oysterun_skill_set':
      return 'Oysterun skills were updated in the provider skill folder.';
    default:
      return "Installs the copy-only Oysterun aggregate skill set into this provider's skill folder.";
  }
};
const websitePasswordHint = (eligible: boolean, access: string, password: string) => {
  if (!eligible) return 'Website settings are unavailable outside the Browser Root.';
  if (access !== 'password') return 'Only used when Website Access is Password.';
  return password.trim()
    ? 'Website password loaded from .oysterun/local.json.'
    : 'Website password is required when Website Access is Password.';
};

const normalizeProvider = (provider: Provider): Provider => ({
  ...provider,
  commandAvailable: provider.commandAvailable ?? provider.command_available,
  commandStatus: provider.commandStatus || provider.command_status,
  defaultModel: provider.defaultModel || provider.default_model,
  defaultModelSelectionAutomatic:
    provider.defaultModelSelectionAutomatic ?? provider.default_model_selection_automatic,
  savedDefaultModel: provider.savedDefaultModel ?? provider.saved_default_model,
  savedDefaultModelAvailable:
    provider.savedDefaultModelAvailable ?? provider.saved_default_model_available,
  modelOptions: provider.modelOptions || provider.model_options,
  models: provider.models?.map((model) => ({
    ...model,
    reasoningEffortOptions: model.reasoningEffortOptions || model.reasoning_effort_options,
    defaultReasoningEffort: model.defaultReasoningEffort || model.default_reasoning_effort,
  })),
  reasoningEffortOptions: provider.reasoningEffortOptions || provider.reasoning_effort_options,
  permissionModeOptions: provider.permissionModeOptions || provider.permission_mode_options,
  approvalPolicyOptions: provider.approvalPolicyOptions || provider.approval_policy_options,
  modelCatalogStatus: provider.modelCatalogStatus || provider.model_catalog_status,
});

const providerInstalled = (provider?: Provider): boolean =>
  Boolean(provider) && (provider?.installation
    ? provider.installation.state === 'installed'
    : provider?.commandAvailable !== false);

const providerInstallationHint = (provider?: Provider): string => {
  const installation = provider?.installation;
  if (!installation || installation.state !== 'installed') return provider?.description || '';
  return `Installed: version ${installation.version || 'unknown'} · ${installation.command_path || 'resolved command'} (${installation.source === 'configured' ? 'set in Host Preferences' : 'found automatically'})`;
};

const providerUnavailableReason = (provider: Provider): string => {
  const installation = provider.installation;
  if (installation?.state === 'update_required' && provider.id === 'agy') {
    // P541: an Antigravity CLI older than Oysterun's minimum (1.5.1).
    return `Update required: the Antigravity CLI (agy) ${installation.version || 'on this Host'} is too old for Oysterun. Update it to ${installation.minimum_version} or newer, then retry.`;
  }
  if (installation?.state === 'update_required') {
    return `Update required: Grok ${installation.version || 'installed version'} is unsupported. Update the official Grok CLI to ${installation.minimum_version || '1.0.25'} or newer, then retry.`;
  }
  if (installation?.reason === 'invalid_configured_path')
    return 'The configured command path is invalid.';
  if (installation?.reason === 'explicitly_disabled')
    return `${provider.label || provider.id} is explicitly disabled on this Host.`;
  if (installation?.reason === 'detection_timed_out')
    return `${provider.label || provider.id} did not answer its version check within 5 seconds.`;
  if (installation?.reason === 'version_check_failed')
    return `${provider.label || provider.id} did not complete its version check.`;
  const status = provider.commandStatus;
  if (status?.status === 'invalid_configured_path')
    return `Configured path is invalid: ${status.command || 'unknown path'}.`;
  if (status?.status === 'explicitly_disabled')
    return `${provider.label || provider.id} is explicitly disabled on this Host.`;
  if (provider.id === 'xai' && status?.version_status === 'update_required') {
    const detail =
      status.notice ||
      `Grok ${
        status.version || 'installed version'
      } is unsupported. Update the official Grok CLI to ${
        status.minimum_version || '1.0.25'
      } or newer, then retry.`;
    return `Update required: ${detail}`;
  }
  if (provider.id === 'xai' && status?.supported_version === false)
    return (
      status.notice ||
      'The official Grok CLI version could not be verified, so Oysterun will not start this provider.'
    );
  return `Official ${
    provider.label || provider.id
  } command was not found in the bounded discovery paths.`;
};

// beta.32 provider catalog selection helpers (getProviderModelOptions,
// getNormalizedProviderModelSelection, getCreateDefaultModel, getCreateDefaultReasoningEffort).
// P561 (release HP B36): the same models as Session Profile (getOysterunHostSessionModelSwitch). Both read the
// Host's provider catalog (GET /providers and /session/status provider_info use the same Host serializer), and a
// model the catalog marks hidden is offered on neither page.
const providerModels = (provider?: Provider): ProviderModel[] =>
  provider?.models?.length
    ? provider.models.filter((entry) => entry.hidden !== true)
    : (provider?.modelOptions || []).map((id) => ({ id }));
const catalogModelEntry = (provider: Provider | undefined, modelId: string) => {
  // P486: no OpenCode model chosen yet means no model's effort list either.
  if (!modelId && provider?.id === 'opencode') return undefined;
  const models = provider?.models || [];
  return (
    models.find((entry) => entry.id === modelId) ||
    models.find((entry) => entry.id === provider?.defaultModel) ||
    models[0]
  );
};
const effortOptions = (provider: Provider | undefined, modelId: string): string[] =>
  uniqueStrings(catalogModelEntry(provider, modelId)?.reasoningEffortOptions || []);
const selectModel = (provider: Provider | undefined, requested: string, fallback: string) => {
  const options = providerModels(provider).map((entry) => entry.id);
  if (!options.length) return '';
  if (requested && options.includes(requested)) return requested;
  if (!requested && fallback && options.includes(fallback)) return fallback;
  if (provider?.defaultModel && options.includes(provider.defaultModel)) return provider.defaultModel;
  // P486 (Owner A, 2026-11-13): OpenCode never preselects the first listed model;
  // without its configured default or a saved model the user chooses one.
  return provider?.id === 'opencode' ? '' : options[0];
};
const selectEffort = (
  provider: Provider | undefined,
  modelId: string,
  requested: string,
  fallback: string
) => {
  const options = effortOptions(provider, modelId);
  if (!options.length) return '';
  if (requested && options.includes(requested)) return requested;
  if (fallback && options.includes(fallback)) return fallback;
  const modelDefault = catalogModelEntry(provider, modelId)?.defaultReasoningEffort || '';
  return modelDefault && options.includes(modelDefault) ? modelDefault : options[0];
};
const providerDefaults = (defaults: HostSetupDefaults, providerId: string) =>
  defaults.providers[providerId] || {};
const defaultModelFor = (provider: Provider | undefined, _defaults: HostSetupDefaults) => {
  if (!provider) return '';
  // P812 (Owner Option A): brand-new folders always use each provider's official default model
  // (ignoring legacy Host session_defaults.<provider>.model). Existing folder .oysterun/config.json
  // and explicit user selections continue to apply via folderConfig / form state.
  if (provider.id === 'opencode') {
    return provider.defaultModel && providerModels(provider).some((entry) => entry.id === provider.defaultModel)
      ? provider.defaultModel
      : '';
  }
  return selectModel(provider, provider.defaultModel || '', '');
};
const modelDefaultEffortFor = (provider: Provider | undefined, modelId: string) =>
  catalogModelEntry(provider, modelId)?.defaultReasoningEffort || '';
const defaultEffortFor = (
  provider: Provider | undefined,
  modelId: string,
  defaults: HostSetupDefaults
) => {
  if (!provider) return '';
  const targetModel = modelId || defaultModelFor(provider, defaults);
  const officialEffort = catalogModelEntry(provider, targetModel)?.defaultReasoningEffort || '';
  return selectEffort(provider, targetModel, officialEffort, '');
};
// beta.32 getProviderPermissionModeOptions / getProviderApprovalPolicyOptions: the Host product
// policy is the only option unless the Host debug dropdown is enabled.
const policyKind = (providerId: string) =>
  providerId === 'claude' ? 'permission_mode' : 'approval_policy';
const defaultPolicyFor = (providerId: string, defaults: HostSetupDefaults) =>
  String(providerDefaults(defaults, providerId)[policyKind(providerId)] || '');
const policyOptionsFor = (provider: Provider | undefined, defaults: HostSetupDefaults) => {
  if (!provider) return [];
  if (!defaults.permissionPolicyDropdown) {
    const fixed = defaultPolicyFor(provider.id, defaults);
    return fixed ? [fixed] : [];
  }
  return provider.id === 'claude'
    ? uniqueStrings(provider.permissionModeOptions || [])
    : uniqueStrings(provider.approvalPolicyOptions || []);
};
const selectPolicy = (
  provider: Provider | undefined,
  defaults: HostSetupDefaults,
  requested: string
) => {
  const options = policyOptionsFor(provider, defaults);
  if (!options.length) return '';
  if (requested && options.includes(requested)) return requested;
  const fallback = provider ? defaultPolicyFor(provider.id, defaults) : '';
  return fallback && options.includes(fallback) ? fallback : options[0];
};

// P825 H7: formatCreateStepError preserves real auth/permission/P781/step errors without rewriting 401/403 as "initializing".
const KNOWN_SETUP_VALIDATION_FIELDS = new Set([
  'agent_folder',
  'agent_id',
  'session_name',
  'tags',
  'provider',
  'model',
  'reasoning_effort',
  'permission_mode',
  'approval_policy',
  'telegram_bot_token',
  'telegram_allowed_users',
  'website_password',
]);

function formatCreateStepError(stepLabel: string, reason: unknown): string {
  const { data } = (reason ?? {}) as { status?: unknown; data?: Record<string, unknown> };
  const message = oysterunHostPageErrorText(reason);
  if (message === OYSTERUN_TRAFFIC_LIMIT_MESSAGE) return message;
  if (data?.code === 'grok_model_unavailable') return message;
  const startup = data?.provider_startup as { log_query?: string } | undefined;
  if (startup) {
    return [
      `${stepLabel}: Provider startup failed before the session was created.`,
      'See provider startup diagnostics:',
      startup.log_query ||
        "grep '\\[provider-startup\\]' ~/.oysterun/logs/oysterun-host.log | tail -n 80",
      data?.provider_error_message,
    ]
      .filter(Boolean)
      .join('\n');
  }
  const validationField =
    typeof data?.validation_field === 'string' ? data.validation_field.trim() : '';
  const validationReason =
    typeof data?.validation_reason === 'string' ? data.validation_reason.trim() : '';
  if (validationField && validationReason && KNOWN_SETUP_VALIDATION_FIELDS.has(validationField)) {
    const safeReason = oysterunTranslateUserError(validationReason, {
      fallback: 'Please check the entered value and try again.',
    });
    return `${stepLabel}: ${safeReason} (field: ${validationField})`;
  }
  const normalizedLabel = stepLabel.replace(/\.+$/, '');
  if (message.toLowerCase().startsWith(normalizedLabel.toLowerCase())) {
    return message;
  }
  return oysterunHostActionErrorText(normalizedLabel, reason, { isUpload: false });
}

// P632: Setup reads its entry parameters once per mount. A Session list Duplicate or New Session
// opened while Setup is already shown (desktop sidebar, phone drawer) only changes the query, so a
// different entry remounts the form instead of keeping the previous source's values.
export function SessionSetupSurface() {
  const [params] = useSearchParams();
  const entryKey = JSON.stringify([
    params.get('source_session_id')?.trim() || '',
    params.get('resume') === '1',
    params.get('folder')?.trim() || '',
  ]);
  return <SessionSetupForm key={entryKey} />;
}

function SessionSetupForm() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const sourceSessionId = params.get('source_session_id')?.trim() || '';
  const resume = params.get('resume') === '1';
  const duplicateReturnPath = normalizeDuplicateSetupReturnPath(
    params.get('return_path')?.trim() || '',
    sourceSessionId,
    resume
  );
  // P398 (Owner N2 B): Resume Chat from a read-only Chat returns to this message.
  const resumeFocusEventId = (resume && params.get('focus_event_id')?.trim()) || '';
  const returnedFolder = params.get('folder')?.trim() || '';
  const draftId = params.get('folder_picker_draft')?.trim() || '';
  const location = useLocation();
  // Scheduler mode arrives in the navigation state, or with the folder-picker draft it left with.
  const [schedulerSetup] = useState<SchedulerSetupHandoff | null>(() => {
    if (draftId) {
      const stored = sessionStorage.getItem(DRAFT_PREFIX + draftId + SCHEDULER_DRAFT_SUFFIX);
      return stored ? (JSON.parse(stored) as SchedulerSetupHandoff) : null;
    }
    return (
      (location.state as { oysterunSchedulerSetup?: SchedulerSetupHandoff } | null)
        ?.oysterunSchedulerSetup || null
    );
  });
  const schedulerMode = Boolean(schedulerSetup);
  const [enteredFromPicker] = useState(() => Boolean(draftId));
  const newSessionTelemetryRecordedRef = useRef(false);
  useEffect(() => {
    // P832: record new_session once on genuine New Session entry (exclude folder-picker
    // draft return, resume, duplicate, re-renders, and shared Scheduler setup form).
    if (
      newSessionTelemetryRecordedRef.current ||
      schedulerMode ||
      enteredFromPicker ||
      resume ||
      Boolean(sourceSessionId)
    ) {
      return;
    }
    newSessionTelemetryRecordedRef.current = true;
    void recordOysterunHostTelemetryFeature('new_session');
  }, [enteredFromPicker, resume, schedulerMode, sourceSessionId]);
  // beta.32 showBanner (#global-banner): Create new / Copy / Duplicate announce the loaded setup
  // (a folder-picker return reloads the page without it); Setup errors show here in red.
  const [banner, setBanner] = useState(() => ({
    message: (!draftId && schedulerSetup?.banner) || '',
    error: false,
  }));
  const [form, setForm] = useState<SetupForm>(emptyForm);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [hostDefaults, setHostDefaults] = useState<HostSetupDefaults>(emptyHostDefaults);
  const [recentTags, setRecentTags] = useState<string[]>([]);
  const [occupiedNames, setOccupiedNames] = useState<string[]>([]);
  const [resumeSource, setResumeSource] = useState<{ runtime: string; name: string } | null>(null);
  const [folderConfig, setFolderConfig] = useState<FolderConfigState>(null);
  const [telegramConfigured, setTelegramConfigured] = useState<TelegramConfigured>(() =>
    normalizeTelegram({})
  );
  const [skillStatus, setSkillStatus] = useState<SkillStatus | null>(null);
  const [telegramTest, setTelegramTest] = useState({ sending: false, status: '', error: '' });
  const [folderReady, setFolderReady] = useState(false);
  // beta.32 createFolderHydrationState.status === 'failed'.
  const [folderNotice, setFolderNotice] = useState<{ message: string; error: boolean } | null>(null);
  const [folderLoadFailed, setFolderLoadFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [providerCatalogAttempt, setProviderCatalogAttempt] = useState(0);
  const [providerCatalogStatus, setProviderCatalogStatus] = useState<
    'checking' | 'ready' | 'error'
  >('checking');
  const providerCheckNeedsRecoveryRetryRef = useRef(false);
  const providerCheckAutoRetryUsedRef = useRef(false);
  const [modelRefresh, setModelRefresh] = useState<ModelRefreshState>({
    providerId: '',
    status: 'idle',
    message: '',
  });
  const [busy, setBusy] = useState(false);
  const [, setError] = useState('');
  const [validationError, setValidationError] = useState<{
    validation_field: string;
    validation_reason: string;
  } | null>(null);
  const [status, setStatus] = useState('');
  const [tagTyped, setTagTyped] = useState('');
  const tagCommitRef = useRef<(() => string[] | null) | null>(null);
  const scrollRef = useRef<HTMLElement | null>(null);
  const scrollRestoredRef = useRef(false);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  // P765: while the Start Folder field is not being edited, show the end of a long path (its last folder).
  // Safari resets the field's scroll after blur, so it is set again on the next frame.
  const showFolderTail = () => {
    const scroll = () => {
      const input = folderInputRef.current;
      if (input && document.activeElement !== input) input.scrollLeft = input.scrollWidth;
    };
    scroll();
    window.requestAnimationFrame(scroll);
  };
  const sessionNameInputRef = useRef<HTMLInputElement | null>(null);
  const folderPathRef = useRef('');
  const folderRequestGeneration = useRef(0);
  const skillRequestGeneration = useRef(0);
  const editVersionRef = useRef(0);
  const providersRef = useRef<Provider[]>([]);
  const hostDefaultsRef = useRef<HostSetupDefaults>(emptyHostDefaults());
  const resumeRuntimeRef = useRef('');
  const currentProviderRef = useRef('');
  const modelRefreshControllerRef = useRef<AbortController | null>(null);
  const [tagResetKey, setTagResetKey] = useState(0);
  // P664: the name the Host gives a new Session of this Agent ID now (shown as the Session Name hint).
  // beta.32 create-config-toggle-row data-mode/data-folder-path: the checkbox resets whenever the
  // toggle mode or folder changes, and when the toggle is hidden.
  const configToggleKeyRef = useRef('');

  folderPathRef.current = form.folder;
  currentProviderRef.current = form.provider;
  useLayoutEffect(showFolderTail, [form.folder]);
  providersRef.current = providers;
  hostDefaultsRef.current = hostDefaults;

  const apply = (patch: Partial<SetupForm>) => setForm((current) => ({ ...current, ...patch }));
  // beta.32 showBanner(message, true) + showError("create-error", message).
  const showSetupError = (message: string) => {
    setError(message);
    setBanner({ message, error: true });
  };
  const retryProviderCheckManually = () => {
    providerCheckNeedsRecoveryRetryRef.current = false;
    setProviderCatalogAttempt((attempt) => attempt + 1);
  };

  useEffect(() => {
    const retryAfterRecovery = () => {
      if (
        !providerCheckNeedsRecoveryRetryRef.current ||
        providerCheckAutoRetryUsedRef.current ||
        document.visibilityState === 'hidden'
      )
        return;
      providerCheckNeedsRecoveryRetryRef.current = false;
      providerCheckAutoRetryUsedRef.current = true;
      setProviderCatalogAttempt((attempt) => attempt + 1);
    };
    const unsubscribe = subscribeManagedHostConnectionStatus((status: Record<string, unknown>) => {
      if (providerCheckConnectionRestored(status)) retryAfterRecovery();
    });
    const handleForeground = () => {
      if (document.visibilityState !== 'hidden') retryAfterRecovery();
    };
    document.addEventListener('visibilitychange', handleForeground);
    window.addEventListener('pageshow', handleForeground);
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', handleForeground);
      window.removeEventListener('pageshow', handleForeground);
    };
  }, []);
  // beta.32 markCreatePreferencesEdited: a folder response does not overwrite a value edited
  // while that response was in flight.
  const edit = (patch: Partial<SetupForm>) => {
    editVersionRef.current += 1;
    apply(patch);
  };
  // beta.32 hideCreateConfigToggle: the toggle row hides and its checkbox is cleared.
  const hideConfigToggle = () => {
    configToggleKeyRef.current = '';
    setFolderConfig(null);
    setForm((current) => (current.persistConfig ? { ...current, persistConfig: false } : current));
  };
  const availableProviders = providers.filter((entry) => providerInstalled(entry));
  const pickerProviders = sessionSetupPickerProviders(providers, {
    resume: Boolean(resume),
    selectedId: form.provider,
    installed: providerInstalled,
  });
  const provider = providers.find((entry) => entry.id === form.provider);
  const models: ProviderModel[] = providerModels(provider);
  const efforts = effortOptions(provider, form.model);
  const policies = policyOptionsFor(provider, hostDefaults);
  const policyFixed = !hostDefaults.permissionPolicyDropdown;
  const websiteEligible = folderConfig?.websiteEligible === true;
  const skillInstallDisabled =
    !skillStatus || skillStatus.disabled === true || skillStatus.can_install !== true;
  const nameConflict = useMemo(() => {
    const current = form.sessionName.trim().toLowerCase();
    return Boolean(current) && occupiedNames.some((name) => name.toLowerCase() === current);
  }, [form.sessionName, occupiedNames]);
  const tagError = useMemo(() => {
    try {
      normalizeTags(form.tags);
      return '';
    } catch (reason) {
      return reason instanceof Error ? reason.message : String(reason);
    }
  }, [form.tags]);

  // beta.32 getEffectiveCreateRuntime: the preferred runtime when runnable, otherwise the Host
  // default, otherwise the first runnable provider. Resume keeps the source runtime.
  const effectiveProvider = (preferred: string, catalog = providersRef.current) => {
    if (resumeRuntimeRef.current) return resumeRuntimeRef.current;
    const runnable = catalog.filter((entry) => providerInstalled(entry));
    return (
      runnable.find((entry) => entry.id === preferred)?.id ||
      runnable.find((entry) => entry.id === hostDefaultsRef.current.defaultProvider)?.id ||
      runnable[0]?.id ||
      ''
    );
  };
  const runtimeDefaults = (
    providerId: string,
    catalog = providersRef.current,
    defaults = hostDefaultsRef.current
  ) => {
    const next = catalog.find((entry) => entry.id === providerId);
    const model = defaultModelFor(next, defaults);
    return {
      provider: providerId,
      model,
      effort: selectEffort(next, model, defaultEffortFor(next, model, defaults), ''),
      policy: selectPolicy(next, defaults, ''),
    };
  };

  const chooseProvider = (id: string, catalog = providers) => {
    // P541: an update-required Antigravity CLI can be chosen to read its reason; Start stays disabled.
    const next = catalog.find((entry) => entry.id === id &&
      (providerInstalled(entry) || agyUpdateRequired(entry)));
    if (!next) return;
    // P825 H8: abort any in-flight model refresh for the previous provider so it cannot overwrite the new provider.
    modelRefreshControllerRef.current?.abort();
    modelRefreshControllerRef.current = null;
    currentProviderRef.current = next.id;
    setModelRefresh({ providerId: next.id, status: 'idle', message: '' });
    const runtime = runtimeDefaults(next.id, catalog);
    edit({
      ...runtime,
      effort: selectEffort(
        next,
        runtime.model,
        modelDefaultEffortFor(next, runtime.model),
        ''
      ),
      runtimeEdited: true,
    });
  };

  const loadFolder = async (folder: string, options: FolderLoadOptions = {}) => {
    const requestedFolder = folder.trim();
    const requestGeneration = ++folderRequestGeneration.current;
    const requestEditVersion = editVersionRef.current;
    setFolderLoadFailed(false);
    setFolderNotice(null);
    if (!requestedFolder) {
      setFolderReady(false);
      hideConfigToggle();
      return;
    }
    setFolderReady(false);
    setError('');
    try {
      const folderData = await requestOysterunSessionSurface<FolderConfig>(
        `/dev/folder-config?path=${encodeURIComponent(requestedFolder)}${
          options.providerOverride
            ? `&provider=${encodeURIComponent(options.providerOverride)}`
            : ''
        }`
      );
      if (
        requestGeneration !== folderRequestGeneration.current ||
        folderPathRef.current.trim() !== requestedFolder
      )
        return;
      const data: FolderConfig = options.setupConfig
        ? { ...folderData, ...options.setupConfig }
        : folderData;
      const resolvedFolder = data.agent_folder || requestedFolder;
      const eligible =
        data.websiteEligible === true || data.website?.browser_root_authorized === true;
      const applyValues = options.applyFormValues !== false;
      const untouched = editVersionRef.current === requestEditVersion;
      const defaults = hostDefaultsRef.current;
      // beta.32 applyCreateConfigToggleMode: a new mode or folder clears the checkbox.
      const configToggleMode = data.hasConfig === true ? 'update' : 'prevent-create';
      const configToggleKey = `${configToggleMode}\n${resolvedFolder}`;
      const resetConfigToggle = configToggleKeyRef.current !== configToggleKey;
      configToggleKeyRef.current = configToggleKey;
      setFolderConfig({
        folder: resolvedFolder,
        hasConfig: data.hasConfig === true,
        websiteEligible: eligible,
        websiteReason: data.website?.reason_message || WEBSITE_ROOT_REASON,
      });
      if (applyValues && untouched) {
        setTelegramConfigured(normalizeTelegram(data.telegram || data.rawConfig?.telegram));
      }
      setFolderReady(true);
      setFolderNotice(null);
      setForm((current) => {
        const next: SetupForm = { ...current };
        if (resetConfigToggle) next.persistConfig = false;
        if (applyValues) next.folder = resolvedFolder;
        if (options.fillIdentity) {
          const newIdentity = !schedulerMode && !sourceSessionId && next.namePolicy === 'manualFill';
          if (!next.agentId.trim() || newIdentity) next.agentId = folderAgentId(resolvedFolder);
          if (!schedulerMode && !next.sessionName.trim() && !next.nameTouched) {
            next.sessionName = generatedSessionName(resolvedFolder);
            next.nameTouched = false;
          }
        }
        if (!eligible) {
          next.websiteEnabled = false;
          next.websiteAccess = 'owner_only';
          next.websitePassword = '';
        } else if (!applyValues) {
          next.websiteEnabled = defaults.webEnabled;
          next.websiteAccess = defaults.webAccess;
        }
        if (applyValues && untouched) {
          if (eligible) {
            next.websiteEnabled =
              data.webEnabled === true ||
              data.website?.enabled === true ||
              data.rawConfig?.web?.enabled === true;
            next.websiteAccess =
              data.webAccess || data.website?.access || data.rawConfig?.web?.access || 'owner_only';
            next.websitePassword =
              typeof data.website?.password === 'string' ? data.website.password : '';
          }
          const notifications =
            data.notifications?.notifications_enabled ?? data.rawConfig?.notifications?.enabled;
          next.notifications =
            typeof notifications === 'boolean' ? notifications : defaults.notificationsEnabled;
          const telegram = normalizeTelegram(data.telegram || data.rawConfig?.telegram);
          next.telegramEnabled = telegram.enabled;
          next.telegramTools = telegram.sendToolMessages;
          next.telegramToken = telegram.botToken;
          next.telegramUsers = telegram.allowedUsersText;
          if (!current.runtimeEdited) {
            const providerId = effectiveProvider(data.provider || defaults.defaultProvider);
            const selected = providersRef.current.find((entry) => entry.id === providerId);
            const model = selectModel(
              selected,
              options.modelOverride || data.model || '',
              defaultModelFor(selected, defaults)
            );
            next.provider = providerId;
            next.model = model;
            next.effort = selectEffort(
              selected,
              model,
              data.reasoningEffort || defaultEffortFor(selected, model, defaults),
              ''
            );
            next.policy = selectPolicy(
              selected,
              defaults,
              (providerId === 'claude' ? data.permissionMode : data.approvalPolicy) || ''
            );
            next.effortNote = '';
          }
        }
        return next;
      });
    } catch (reason) {
      if (
        requestGeneration !== folderRequestGeneration.current ||
        folderPathRef.current.trim() !== requestedFolder
      )
        return;
      const data =
        reason && typeof reason === 'object' && 'data' in reason
          ? (reason.data as Record<string, unknown> | undefined)
          : undefined;
      hideConfigToggle();
      setSkillStatus(null);
      // P825 H6: branch strictly on P821 H38 backend error codes instead of blaming config.json on every failure.
      if (options.showError !== false) {
        const errorCode =
          typeof data?.code === 'string' && data.code.trim()
            ? data.code.trim()
            : typeof data?.error_code === 'string' && data.error_code.trim()
            ? data.error_code.trim()
            : '';
        const folderBase = requestedFolder.replace(/\/+$/, '');
        let message = '';
        if (errorCode === 'agent_config_invalid') {
          message = `Couldn't load settings for this folder because its config file isn't valid JSON. Fix or remove ${folderBase}/.oysterun/config.json and try again.`;
        } else if (errorCode === 'agent_local_config_invalid') {
          message = `Couldn't load settings for this folder because its local config file isn't valid JSON. Fix or remove ${folderBase}/.oysterun/local.json and try again.`;
        } else if (errorCode === 'agent_folder_missing') {
          message = resume
            ? "This Session's folder no longer exists on this Host."
            : "That folder doesn't exist on this Host. Choose an existing folder.";
        } else if (errorCode === 'agent_folder_not_directory') {
          message = resume
            ? "This Session's folder path is not a folder on this Host."
            : 'That path is not a folder. Choose an existing folder.';
        } else if (errorCode === 'agent_folder_unreadable') {
          message =
            "Oysterun doesn't have permission to open that folder. Check folder permissions and try again.";
        } else if (errorCode === 'agent_config_unreadable') {
          message =
            "Couldn't read this folder's configuration file. Check permissions and try again.";
        } else {
          message = oysterunHostActionErrorText("Couldn't load settings for this folder", reason, {
            isUpload: false,
          });
        }
        setFolderNotice({
          message,
          error: true,
        });
      }
      setFolderReady(false);
      setFolderLoadFailed(true);
      if (data?.code === 'agent_folder_missing' || data?.error_code === 'agent_folder_missing') {
        window.requestAnimationFrame(() => folderInputRef.current?.focus());
      }
    }
  };

  useEffect(() => {
    let live = true;
    let providerCatalogFailed = false;
    setLoading(true);
    setError('');
    setProviderCatalogStatus('checking');
    let providerCatalogTimedOut = false;
    const providerCatalogController = new AbortController();
    const providerCheckDiagnostics = createSessionSetupProviderCheckDiagnostics();
    const providerCatalogTimeout = window.setTimeout(() => {
      providerCatalogTimedOut = true;
      providerCatalogController.abort();
    }, PROVIDER_CATALOG_TIMEOUT_MS);
    const providerCatalogRequest = requestOysterunSessionSurface<{ providers?: Provider[] }>(
      '/providers',
      { method: 'GET', signal: providerCatalogController.signal },
      providerCheckDiagnostics
    )
      .catch((reason) => {
        providerCatalogFailed = true;
        throw reason;
      })
      .finally(() => window.clearTimeout(providerCatalogTimeout));
    const requestInProviderCheck = <T,>(path: string) =>
      requestOysterunSessionSurface<T>(
        path,
        {
          method: 'GET',
          signal: providerCatalogController.signal,
        },
        providerCheckDiagnostics
      );
    const optionalProviderCheckRequest = <T, F>(
      request: Promise<T>,
      fallback: F,
      required = false
    ): Promise<T | F> =>
      request.catch((reason) => {
        if (
          required ||
          providerCatalogController.signal.aborted ||
          isSessionSetupTransportInterruption(reason)
        )
          throw reason;
        return fallback;
      });
    Promise.all([
      providerCatalogRequest,
      requestInProviderCheck<{
        provider_permission?: { debug_mode_dropdown_enable?: boolean };
        session_defaults?: Record<string, Record<string, unknown> | string>;
      }>('/dev/preferences'),
      optionalProviderCheckRequest(
        requestInProviderCheck<{ tags?: string[] }>('/sessions/tags/recent'),
        { tags: [] }
      ),
      optionalProviderCheckRequest(
        requestInProviderCheck<{ rows?: SourceRow[] }>('/sessions/collection?view=all'),
        { rows: [] as SourceRow[] },
        Boolean(sourceSessionId)
      ),
      sourceSessionId && !resume
        ? optionalProviderCheckRequest(
            requestInProviderCheck<SourceStatus>(
              `/session/status?session_id=${encodeURIComponent(sourceSessionId)}`
            ),
            null
          )
        : Promise.resolve(null),
    ])
      .then(async ([catalog, preferences, tags, collection, sourceStatus]) => {
        if (!live) return;
        const catalogProviders = (catalog.providers || []).map(normalizeProvider);
        const available = catalogProviders.filter((entry) => providerInstalled(entry));
        const sessionDefaults = preferences.session_defaults || {};
        const objectDefaults = (key: string) => {
          const value = sessionDefaults[key];
          return value && typeof value === 'object' ? value : {};
        };
        const defaultProvider = String(
          preferences.session_defaults?.default_provider || available[0]?.id || ''
        );
        const defaults: HostSetupDefaults = {
          defaultProvider,
          notificationsEnabled: objectDefaults('notifications').enabled !== false,
          webEnabled: objectDefaults('web').enabled === true,
          webAccess: String(objectDefaults('web').access || 'owner_only'),
          accountBound:
            (preferences as { website_sharing_available?: boolean }).website_sharing_available === true ||
            Boolean(
              (preferences as { self_hosted?: { self_hosted_enabled?: boolean; self_hosted_sites_url?: string | null } })
                .self_hosted?.self_hosted_enabled &&
                (preferences as { self_hosted?: { self_hosted_sites_url?: string | null } })
                  .self_hosted?.self_hosted_sites_url
            )
              ? true
              : typeof (preferences as { account?: { bound?: boolean } | null }).account?.bound ===
                  'boolean'
                ? (preferences as { account?: { bound?: boolean } | null }).account?.bound === true
                : null,
          permissionPolicyDropdown:
            preferences.provider_permission?.debug_mode_dropdown_enable === true,
          providers: Object.fromEntries(
            catalogProviders.map((entry) => [entry.id, objectDefaults(entry.id)])
          ),
        };
        providersRef.current = catalogProviders;
        hostDefaultsRef.current = defaults;
        setProviders(catalogProviders);
        setHostDefaults(defaults);
        setProviderCatalogStatus('ready');
        providerCheckNeedsRecoveryRetryRef.current = false;
        setRecentTags(tags.tags || []);
        setOccupiedNames(
          (collection.rows || [])
            .filter((row) => !resume || row.session_id !== sourceSessionId)
            .map((row) => row.session_name || '')
            .filter(Boolean)
        );
        const collectionSource = collection.rows?.find((row) => row.session_id === sourceSessionId);
        const liveSource =
          sourceStatus?.session_id === sourceSessionId && sourceStatus.alive === true;
        const source = liveSource
          ? {
              ...collectionSource,
              ...sourceStatus,
              agent_folder:
                sourceStatus.agent_folder || sourceStatus.cwd || collectionSource?.agent_folder,
              runtime: sourceStatus.runtime || sourceStatus.provider || collectionSource?.runtime,
            }
          : collectionSource;
        if (sourceSessionId && !source) {
          setLoading(false);
          showSetupError(
            `Session ${sourceSessionId} is no longer available. Return to Sessions and choose another source.`
          );
          return;
        }
        resumeRuntimeRef.current = resume ? source?.runtime || '' : '';
        if (resume && source) {
          setResumeSource({
            runtime: source.runtime || '',
            name: source.session_name || source.agent_id || '',
          });
        }
        const storedDefaults = objectDefaults(
          available.find((entry) => entry.id === (source?.runtime || defaultProvider))?.id || ''
        );
        const defaultSettings =
          storedDefaults && typeof storedDefaults === 'object' ? storedDefaults : {};
        let next = emptyForm();
        let folderOptions: FolderLoadOptions = {};
        const stored = draftId ? sessionStorage.getItem(DRAFT_PREFIX + draftId) : null;
        if (stored) {
          next = {
            ...next,
            ...(JSON.parse(stored) as SetupForm),
            folder: returnedFolder || (JSON.parse(stored) as SetupForm).folder,
          };
          sessionStorage.removeItem(DRAFT_PREFIX + draftId);
          sessionStorage.removeItem(DRAFT_PREFIX + draftId + SCHEDULER_DRAFT_SUFFIX);
          // beta.32 consumeBrowsePickerDocumentDraft: the restored draft's id leaves the address.
          const address = new URLSearchParams(window.location.search);
          address.delete('folder_picker_draft');
          navigate(`${window.location.pathname}${address.toString() ? `?${address}` : ''}`, {
            replace: true,
            state: location.state,
          });
          // R1214 / P809 / P812: returning from Folder Picker must load and apply the picked folder's
          // .oysterun/config.json (respecting manual runtimeEdited and Duplicate/Resume sourceSessionId)
          // and must surface config read errors via P449 notice when .oysterun/config.json is broken.
          folderOptions = {
            applyFormValues: !sourceSessionId,
            fillIdentity: true,
            showError: true,
          };
        } else if (schedulerSetup?.copySource) {
          // A Scheduler copy preserves the source Session's runtime fields, then loads the folder
          // configuration only for hydration so it cannot replace those copied values.
          const { record } = schedulerSetup.copySource;
          const copyRecord = source || record;
          const providerId = effectiveProvider(
            String(copyRecord.runtime || defaultProvider),
            catalogProviders
          );
          const selected = catalogProviders.find((entry) => entry.id === providerId);
          const model = selectModel(
            selected,
            String(copyRecord.model || ''),
            defaultModelFor(selected, defaults)
          );
          const runtime = runtimeDefaults(
            providerId,
            catalogProviders,
            defaults
          );
          const agentId = String(copyRecord.agent_id || '');
          next = {
            ...next,
            agentId,
            sessionName: generatedSessionName(String(copyRecord.agent_folder || '')),
            namePolicy: 'autoFill',
            tags: Array.isArray(copyRecord.tags) ? [...copyRecord.tags] : [],
            folder: String(copyRecord.agent_folder || ''),
            notifications: defaults.notificationsEnabled,
            websiteEnabled: defaults.webEnabled,
            websiteAccess: defaults.webAccess,
            ...runtime,
            provider: providerId,
            model,
            effort: selectEffort(
              selected,
              model,
              String(copyRecord.reasoning_effort || ''),
              defaultEffortFor(selected, model, defaults)
            ),
            policy: selectPolicy(
              selected,
              defaults,
              String(
                providerId === 'claude'
                  ? copyRecord.permission_mode || ''
                  : copyRecord.approval_policy || ''
              )
            ),
          };
          folderOptions = { applyFormValues: false, showError: false };
        } else if (schedulerSetup?.setupDraft) {
          // beta.32 applyHostSchedulerDraftToSessionSetupSchedulerForm: the draft's snapshot over
          // a reset form; the folder configuration is only loaded (hydration), not applied.
          const draft = schedulerSetup.setupDraft;
          const setup = sanitizeSchedulerSetupPayload(draft.sessionSetupPayload);
          const known = (id: unknown) =>
            typeof id === 'string' && catalogProviders.some((entry) => entry.id === id);
          const providerId = known(draft.provider)
            ? String(draft.provider)
            : known(setup.provider)
            ? String(setup.provider)
            : effectiveProvider(defaultProvider, catalogProviders);
          const selected = catalogProviders.find((entry) => entry.id === providerId);
          const model = selectModel(
            selected,
            String(draft.model || setup.model || ''),
            defaultModelFor(selected, defaults)
          );
          next = {
            ...next,
            agentId: String(draft.agentId || ''),
            sessionName: String(setup.session_name || ''),
            namePolicy: 'manualFill',
            folder: String(draft.agentFolder || ''),
            notifications: defaults.notificationsEnabled,
            websiteEnabled: defaults.webEnabled,
            websiteAccess: defaults.webAccess,
            provider: providerId,
            model,
            effort: selectEffort(
              selected,
              model,
              String(setup.reasoning_effort || ''),
              defaultEffortFor(selected, model, defaults)
            ),
            policy: selectPolicy(
              selected,
              defaults,
              String(
                draft.permissionMode ||
                  (providerId === 'claude' ? setup.permission_mode : setup.approval_policy) ||
                  ''
              )
            ),
          };
          folderOptions = { applyFormValues: false, showError: false };
        } else {
          const selectedProvider = effectiveProvider(
            resume ? source?.runtime || defaultProvider : defaultProvider,
            catalogProviders
          );
          const runtime = runtimeDefaults(selectedProvider, catalogProviders, defaults);
          const agentId = source?.agent_id || (returnedFolder ? folderAgentId(returnedFolder) : '');
          next = {
            ...next,
            agentId,
            sessionName: source
              ? resume
                ? source.session_name || ''
                : generatedSessionName(source.agent_folder || returnedFolder)
              : returnedFolder
              ? generatedSessionName(returnedFolder)
              : '',
            namePolicy: source ? 'autoFill' : 'manualFill',
            tags: [...(source?.tags || [])],
            folder: source?.agent_folder || returnedFolder || '',
            notifications: defaults.notificationsEnabled,
            websiteEnabled: defaults.webEnabled,
            websiteAccess: defaults.webAccess,
            ...runtime,
            model: resume
              ? source?.model || String(defaultSettings.model || '') || runtime.model
              : runtime.model,
            effort: resume
              ? source?.reasoning_effort ||
                String(defaultSettings.reasoning_effort || '') ||
                runtime.effort
              : runtime.effort,
          };
          folderOptions = source
            ? {
                // O1 (walk R3): Duplicate copies the source Session's provider and model, stopped or running
                // (P632 acceptance: the form shows that Session's provider/model).
                providerOverride: source.runtime,
                modelOverride: source.model,
                setupConfig: liveSource
                  ? {
                      provider: source.runtime,
                      model: source.model,
                      reasoningEffort: source.reasoning_effort,
                      permissionMode: source.permission_mode,
                      approvalPolicy: source.approval_policy,
                      notifications: {
                        notifications_enabled:
                          sourceStatus?.notification_settings?.notifications_enabled !== false,
                      },
                    }
                  : null,
              }
            : returnedFolder
            ? {}
            : { applyFormValues: false, showError: false };
        }
        setTelegramConfigured(normalizeTelegram({}));
        setForm(next);
        folderPathRef.current = next.folder;
        setTagResetKey((key) => key + 1);
        setLoading(false);
        if (next.folder) await loadFolder(next.folder, folderOptions);
      })
      .catch((reason) => {
        if (live) {
          const connectionInterrupted = isSessionSetupTransportInterruption(reason);
          if (providerCatalogTimedOut || connectionInterrupted || providerCatalogFailed) {
            providerCatalogController.abort();
            setProviderCatalogStatus('error');
          }
          if (connectionInterrupted && !providerCatalogTimedOut) {
            providerCheckNeedsRecoveryRetryRef.current = true;
            showSetupError(PROVIDER_CHECK_CONNECTION_INTERRUPTED);
          } else if (providerCatalogTimedOut) {
            showSetupError(PROVIDER_CHECK_TIMEOUT);
          } else {
            showSetupError(oysterunHostPageErrorText(reason));
          }
          setLoading(false);
        }
      });
    return () => {
      live = false;
      window.clearTimeout(providerCatalogTimeout);
      providerCatalogController.abort();
    };
    // Setup consumes route parameters once per mounted route; folder-picker returns remount it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providerCatalogAttempt]);

  useEffect(
    () => () => {
      modelRefreshControllerRef.current?.abort();
    },
    []
  );

  // Once the form is shown, reopen at the previous visit's scroll position (see
  // sessionSetupScrollTop). Folder-picker returns and Chat Duplicate entries start at the top.
  useLayoutEffect(() => {
    if (loading || scrollRestoredRef.current) return;
    scrollRestoredRef.current = true;
    if (enteredFromPicker || duplicateReturnPath) {
      sessionSetupScrollTop = 0;
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
    }
    else if (scrollRef.current) scrollRef.current.scrollTop = sessionSetupScrollTop;
  }, [loading, enteredFromPicker, duplicateReturnPath]);

  // beta.32 refreshCreateProviderSkillStatus: re-read after folder hydration, Agent ID edits and
  // runtime changes; without an Agent ID and folder the status is unavailable.
  useEffect(() => {
    skillRequestGeneration.current += 1;
    const requestId = skillRequestGeneration.current;
    const agentId = form.agentId.trim();
    const folder = form.folder.trim();
    if (!agentId || !folder || !form.provider) {
      setSkillStatus(null);
      apply({ installSkills: false });
      return;
    }
    if (!folderReady) return;
    const query = new URLSearchParams({
      agent_id: agentId,
      agent_folder: folder,
      provider: form.provider,
    });
    requestOysterunSessionSurface<SkillStatus>(`/agent/provider-skill-status?${query}`)
      .then((next) => {
        if (requestId !== skillRequestGeneration.current) return;
        setSkillStatus(next);
        apply({ installSkills: next.default_checked === true });
      })
      .catch(() => {
        if (requestId !== skillRequestGeneration.current) return;
        const failed = {
          disabled: true,
          can_install: false,
          default_checked: false,
          reason: 'provider_skill_status_error',
        };
        setSkillStatus(failed);
        apply({ installSkills: false });
      });
    // Folder text edits wait for the next hydration (folderReady) like beta.32.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.agentId, form.provider, folderReady]);

  const refreshProviderModels = async () => {
    const providerId = form.provider;
    if (!providerId) return;
    const label = provider?.label || providerId;
    modelRefreshControllerRef.current?.abort();
    const controller = new AbortController();
    modelRefreshControllerRef.current = controller;
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, PROVIDER_CATALOG_TIMEOUT_MS);
    setModelRefresh({
      providerId,
      status: 'refreshing',
      message: `Loading ${label} models...`,
    });
    try {
      const data = await requestOysterunSessionSurface<{
        providers?: Provider[];
        refresh?: {
          providers?: {
            provider?: string;
            status?: string;
            error?: string;
            reason?: string;
            model_count?: number;
          }[];
        };
      }>('/providers/model-refresh', {
        method: 'POST',
        body: JSON.stringify({ provider: providerId, empty_only: false }),
        signal: controller.signal,
      });
      if (
        controller.signal.aborted ||
        modelRefreshControllerRef.current !== controller ||
        currentProviderRef.current !== providerId
      ) {
        return;
      }
      const catalog = (data.providers || []).map(normalizeProvider);
      const refreshed = catalog.find((entry) => entry.id === providerId);
      const refreshedModels = providerModels(refreshed);
      const result = (data.refresh?.providers || []).find((entry) => entry.provider === providerId);

      // P825 H8 (Owner Tweak 3 = A): inspect skipped/error BEFORE mutating form values.
      if (result?.status === 'skipped') {
        if (result.reason === 'refresh_already_running') {
          setModelRefresh({
            providerId,
            status: 'complete',
            message: 'A model list refresh is already running. Wait a moment and try again.',
          });
          return;
        }
        setModelRefresh({
          providerId,
          status: 'error',
          message:
            result.reason === 'provider_unavailable'
              ? `Couldn't refresh ${label} models because ${label} isn't available right now.`
              : `Couldn't refresh ${label} models. Try again.`,
        });
        return;
      }

      if (result?.status === 'error' || (!refreshedModels.length && result?.status !== 'success')) {
        throw new Error(result?.error || `${label} model and reasoning effort refresh failed.`);
      }

      providersRef.current = catalog;
      setProviders(catalog);
      const defaults = hostDefaultsRef.current;
      // Preserve any valid model/effort the user selected while this refresh was in flight.
      setForm((current) => {
        if (current.provider !== providerId) return current;
        const selected = refreshedModels.find((entry) => entry.id === current.model);
        const nextModel = selected
          ? current.model
          : selectModel(refreshed, '', defaultModelFor(refreshed, defaults));
        return {
          ...current,
          model: nextModel,
          effort: selectEffort(
            refreshed,
            nextModel,
            selected ? current.effort : '',
            defaultEffortFor(refreshed, nextModel, defaults)
          ),
        };
      });
      setModelRefresh({
        providerId,
        status: 'complete',
        message: Number.isInteger(result?.model_count)
          ? `${label} models and reasoning efforts refreshed (${result?.model_count} models).`
          : `${label} models and reasoning efforts refreshed.`,
      });
    } catch (reason) {
      if (
        modelRefreshControllerRef.current !== controller ||
        currentProviderRef.current !== providerId
      ) {
        return;
      }
      if (controller.signal.aborted && !timedOut) {
        return;
      }
      const message = timedOut
        ? 'Model refresh timed out. Retry to check the provider model list.'
        : oysterunHostActionErrorText(`Couldn't refresh ${label} models`, reason, {
            isUpload: false,
          });
      setModelRefresh({ providerId, status: 'error', message });
    } finally {
      window.clearTimeout(timer);
      if (modelRefreshControllerRef.current === controller)
        modelRefreshControllerRef.current = null;
    }
  };

  const openPicker = () => {
    const id = globalThis.crypto?.randomUUID?.() || String(Date.now());
    sessionStorage.setItem(DRAFT_PREFIX + id, JSON.stringify(form));
    if (schedulerSetup)
      sessionStorage.setItem(
        DRAFT_PREFIX + id + SCHEDULER_DRAFT_SUFFIX,
        JSON.stringify(schedulerSetup)
      );
    const returnPath = `/app/session-setup?folder_picker_draft=${encodeURIComponent(id)}${
      sourceSessionId ? `&source_session_id=${encodeURIComponent(sourceSessionId)}` : ''
    }${resume ? '&resume=1' : ''}${
      resumeFocusEventId ? `&focus_event_id=${encodeURIComponent(resumeFocusEventId)}` : ''
    }${
      duplicateReturnPath ? `&return_path=${encodeURIComponent(duplicateReturnPath)}` : ''
    }`;
    navigate(
      `/app/folder-picker?${new URLSearchParams({
        target: 'create-agent-folder',
        path: form.folder,
        return_path: returnPath,
      })}`
    );
  };

  // beta.32 readTelegramFieldsPayload("create").
  const telegramPayload = (): Record<string, unknown> => {
    const payload: Record<string, unknown> = {
      telegram_enabled: form.telegramEnabled,
      telegram_send_tool_messages: form.telegramTools,
    };
    const token = form.telegramToken.trim();
    if (token || telegramConfigured.botToken) payload.telegram_bot_token = token;
    const users = form.telegramUsers.trim();
    if (users || telegramConfigured.allowedUsersText)
      payload.telegram_allowed_users = parseTelegramAllowedUsers(users);
    return payload;
  };
  const telegramTokenReady = (payload: Record<string, unknown>) =>
    'telegram_bot_token' in payload
      ? String(payload.telegram_bot_token || '').trim().length > 0
      : telegramConfigured.botTokenConfigured;

  const sendTelegramTest = async () => {
    if (telegramTest.sending) return;
    const agentId = form.agentId.trim();
    const agentFolder = form.folder.trim();
    let payload: Record<string, unknown>;
    try {
      if (!agentId || !agentFolder)
        throw new Error('Agent ID and start folder are required for Telegram Test Send.');
      payload = {
        ...telegramPayload(),
        telegram_test_send_chat_id: form.telegramTestTarget.trim(),
      };
      if (!telegramTokenReady(payload))
        throw new Error('Telegram Bot Token is required for Test Send.');
      if (!payload.telegram_test_send_chat_id)
        throw new Error('Test Send User/Chat ID is required.');
      if (payload.telegram_test_send_chat_id === '.')
        throw new Error('Enter a Telegram user or chat ID to send a test message.');
    } catch (reason) {
      setTelegramTest({
        sending: false,
        status: '',
        error: reason instanceof Error ? reason.message : String(reason),
      });
      return;
    }
    setTelegramTest({ sending: true, status: '', error: '' });
    try {
      const response = await requestOysterunSessionSurface<{ status?: string }>(
        '/telegram/test-send',
        {
          method: 'POST',
          body: JSON.stringify({ agent_id: agentId, agent_folder: agentFolder, ...payload }),
        }
      );
      setTelegramTest({
        sending: false,
        status:
          response.status === 'telegram_test_send_sent'
            ? 'Telegram test message sent.'
            : 'Telegram Test Send completed.',
        error: '',
      });
    } catch (reason) {
      setTelegramTest({
        sending: false,
        status: '',
        error: oysterunHostPageErrorText(reason),
      });
    }
  };

  // beta.32 create config toggle: Update (existing config) persists when checked; for a folder
  // without config the row reads "Do not create" and persists unless checked.
  const configToggle = () => {
    const toggleMode = folderConfig ? (folderConfig.hasConfig ? 'update' : 'prevent_create') : '';
    return {
      persistConfig:
        toggleMode === 'update'
          ? form.persistConfig
          : toggleMode === 'prevent_create'
          ? !form.persistConfig
          : false,
      preventConfigCreate: toggleMode === 'prevent_create' && form.persistConfig,
    };
  };
  // beta.32 validateTelegramEnabledPayloadOrThrow, buildCreateWebsitePayload and
  // resolveCreatePersistenceDecision; returns the Website payload to save, if any.
  const checkTelegramAndWebsite = (
    payload: Record<string, unknown>,
    preventConfigCreate: boolean
  ): Record<string, unknown> | null => {
    if (payload.telegram_enabled === true) {
      if (!telegramTokenReady(payload))
        throw new Error(
          'Telegram Bot Token is required when Telegram is enabled. Disable Telegram before clearing the token.'
        );
      const usersReady =
        'telegram_allowed_users' in payload
          ? (payload.telegram_allowed_users as string[]).length > 0
          : telegramConfigured.allowedUsersText.length > 0 ||
            telegramConfigured.allowedUsersAllowAll ||
            telegramConfigured.allowedUsersRedacted;
      if (!usersReady)
        throw new Error(
          'Telegram Allowed Users are required when Telegram is enabled. Disable Telegram before clearing allowed users.'
        );
    }
    let websitePayload: Record<string, unknown> | null = null;
    if (websiteEligible && form.websiteEdited) {
      if (
        hostDefaults.accountBound === false &&
        (form.websiteAccess === 'password' || form.websiteAccess === 'public')
      ) {
        throw new Error(
          'Account binding is required to share websites with password or public access. Bind an Apple or Google account in Host Preferences → Account first.'
        );
      }
      const webPassword = form.websiteAccess === 'password' ? form.websitePassword.trim() : '';
      if (form.websiteAccess === 'password' && !webPassword)
        throw new Error(
          'Website Password is required when Website Access is Password. Switch Website Access away from Password before clearing it.'
        );
      websitePayload = {
        web_enabled: form.websiteEnabled,
        web_access: form.websiteAccess,
        ...(webPassword ? { web_password: webPassword } : {}),
      };
    }
    if (preventConfigCreate && websitePayload)
      throw new Error(
        'Website changes require .oysterun/config.json. Uncheck Do not create .oysterun/config.json, or revert the Website changes before starting the session.'
      );
    return websitePayload;
  };

  // beta.32 applySessionSetupSchedulerDraftToHostSchedulerEditor: Use Setup reads the form as a
  // Scheduler setup snapshot and returns to the unsaved Scheduler draft.
  const applySchedulerSetup = (handoff: SchedulerSetupHandoff) => {
    const committedTags = tagCommitRef.current?.() ?? form.tags;
    if (committedTags === null) return;
    try {
      const agentId = form.agentId.trim();
      const agentFolder = form.folder.trim();
      if (!agentId || !agentFolder) throw new Error('Agent ID and start folder are required.');
      if (!folderReady)
        throw new Error(
          folderLoadFailed
            ? 'Start Folder configuration could not be loaded. Correct the folder or retry before starting a session.'
            : 'Still loading folder settings — try again in a moment.'
        );
      const tags = normalizeTags(committedTags);
      checkTelegramAndWebsite(telegramPayload(), configToggle().preventConfigCreate);
      const claude = form.provider === 'claude';
      const sessionSetupPayload = sanitizeSchedulerSetupPayload({
        provider: form.provider,
        session_name: form.sessionName.trim() || undefined,
        interface_type: 'coding',
        model: form.model || undefined,
        reasoning_effort: form.effort || undefined,
        permission_mode: claude ? form.policy || undefined : undefined,
        approval_policy: claude ? undefined : form.policy || undefined,
        allow_dangerously_skip_permissions: claude && form.policy === 'bypassPermissions',
        dangerous_mode: claude && form.policy === 'bypassPermissions',
        notifications_enabled: form.notifications,
        tags,
      });
      const base = handoff.returnDraft;
      const draft = {
        ...base,
        id: base.id || '__new__',
        enabled: base.enabled !== false,
        agentId,
        provider: form.provider,
        model: form.model,
        agentFolder,
        permissionMode: form.policy,
        sessionSetupPayload,
      };
      navigate(
        schedulerEditorPath(draft),
        {
          state: schedulerEditorState(handoff, draft),
        }
      );
    } catch (reason) {
      showSetupError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setValidationError(null);
    if (schedulerSetup) {
      applySchedulerSetup(schedulerSetup);
      return;
    }
    // beta.32 beginCreateSubmitUi clears the page banner.
    setBanner({ message: '', error: false });
    // beta.32 handleCreateStartActivate, submitCreateAgent and readCreateFormRequest checks, in
    // their order and with their texts.
    if (!folderReady) {
      setFolderNotice(
        folderLoadFailed
          ? {
              message:
                'Start Folder configuration could not be loaded. Correct the folder or retry before starting a session.',
              error: true,
            }
          : {
              message: 'Still loading folder settings — try again in a moment.',
              error: false,
            }
      );
      return;
    }
    if (!schedulerMode && (!form.sessionName.trim() || nameConflict)) {
      showSetupError('Choose a unique Session Name.');
      return;
    }
    if (providerCatalogStatus !== 'ready' || !provider || !providerInstalled(provider)) {
      showSetupError(
        providerCatalogStatus === 'checking'
          ? 'Checking providers. Wait for the Host provider check to finish.'
          : providerCatalogStatus === 'error'
          ? 'Could not load provider status. Retry the provider check before starting a session.'
          : form.provider
          ? `${
              provider?.label || form.provider
            } is currently unavailable on this Host. Update Host Preferences before starting a session.`
          : 'No providers are currently available on this Host. Update Host Preferences before starting a session.'
      );
      return;
    }
    if (!form.agentId.trim() || !form.folder.trim()) {
      showSetupError('Agent ID and start folder are required.');
      return;
    }
    const committedTags = tagCommitRef.current?.() ?? form.tags;
    if (committedTags === null) return;
    const { persistConfig, preventConfigCreate } = configToggle();
    // beta.32 buildCreateSessionPayload: the same fields go to the config save and the start;
    // the danger flags are sent for every provider, true only for Claude bypassPermissions.
    const allowDanger = form.provider === 'claude' && form.policy === 'bypassPermissions';
    const sessionPayload: Record<string, unknown> = {
      session_name: form.sessionName.trim() || undefined,
      tags: normalizeTags(committedTags),
      provider: form.provider,
      model: form.model || undefined,
      reasoning_effort: form.effort || undefined,
      interface_type: 'coding',
      notifications_enabled: form.notifications,
      install_oysterun_skills: form.installSkills && !skillInstallDisabled,
      ...(form.provider === 'claude'
        ? { permission_mode: form.policy || undefined }
        : { approval_policy: form.policy || undefined }),
      allow_dangerously_skip_permissions: allowDanger,
      dangerous_mode: allowDanger,
      ...telegramPayload(),
    };
    const payload: Record<string, unknown> = {
      agent_id: form.agentId.trim(),
      agent_folder: form.folder.trim(),
      ...sessionPayload,
      update_config: persistConfig,
    };
    // beta.32 failureStep: Host failures name the step; form checks before it do not.
    let failureStep = '';
    try {
      const websitePayload = checkTelegramAndWebsite(payload, preventConfigCreate);
      const startStep = resume ? 'Could not resume session' : 'Could not start session';
      failureStep =
        persistConfig || websitePayload
          ? `Could not ${folderConfig?.hasConfig === true ? 'update' : 'create'} .oysterun/config.json`
          : startStep;
      setBusy(true);
      setStatus(resume ? 'Resuming the selected Host session.' : 'Launching runtime...');
      if (persistConfig || websitePayload) {
        await requestOysterunSessionSurface('/agent/config', {
          method: 'PUT',
          body: JSON.stringify({
            agent_id: payload.agent_id,
            agent_folder: payload.agent_folder,
            ...(persistConfig ? sessionPayload : {}),
            ...(websitePayload || {}),
          }),
        });
        failureStep = startStep;
      }
      const result = await requestOysterunSessionSurface<{ session_id?: string }>(
        resume ? '/session/resume' : '/session/start',
        {
          method: 'POST',
          body: JSON.stringify(
            resume
              ? { ...payload, session_id: sourceSessionId, source_session_id: sourceSessionId }
              : payload
          ),
        }
      );
      if (!result.session_id)
        throw new Error('The Host did not return the started Session identity.');
      // P398: a token kept from this Session's read-only Chat must not be reused.
      if (resume) {
        forgetOysterunMatrixBootstrapForSession(result.session_id);
        // P398: an unconsumed Chat-page stop of this Session no longer applies.
        forgetOysterunSessionStopJump(result.session_id);
      }
      const chatPath = `/app/sessions/${encodeURIComponent(result.session_id)}/chat${
        resumeFocusEventId ? `?focus_event_id=${encodeURIComponent(resumeFocusEventId)}` : ''
      }`;
      // P398: this page may still hold the Session's read-only Chat; reopen
      // the resumed Session with a fresh client so it is live (P463: same document).
      if (
        resume &&
        isOysterunCurrentChatReadOnly() &&
        getOysterunBootstrappedHostSessionId() === result.session_id
      ) {
        reopenOysterunSessionChat(result.session_id, chatPath);
        return;
      }
      navigate(chatPath);
    } catch (reason) {
      const data =
        reason && typeof reason === 'object' && 'data' in reason
          ? (reason.data as Record<string, unknown> | undefined)
          : undefined;
      const validationField =
        typeof data?.validation_field === 'string' ? data.validation_field.trim() : '';
      const validationReason =
        typeof data?.validation_reason === 'string' ? data.validation_reason.trim() : '';
      if (validationField && validationReason) {
        setValidationError({
          validation_field: validationField,
          validation_reason: validationReason,
        });
      }
      if (data?.code === 'agent_folder_missing') {
        window.requestAnimationFrame(() => folderInputRef.current?.focus());
      }
      showSetupError(
        failureStep
          ? formatCreateStepError(failureStep, reason)
          : oysterunHostPageErrorText(reason)
      );
      setStatus('');
      setBusy(false);
    }
  };

  const fieldValidationReason = (...fields: string[]) =>
    validationError && fields.includes(validationError.validation_field)
      ? validationError.validation_reason
      : '';

  const runtimeHint =
    providerCatalogStatus === 'checking'
      ? 'Checking providers...'
      : providerCatalogStatus === 'error'
      ? 'Could not load provider status. Retry the provider check.'
      : !availableProviders.length && !resume
      ? 'No providers are currently available on this Host. Update Host Preferences to enable a runtime.'
      : resume && provider && !providerInstalled(provider)
      ? `This Session uses ${provider.label || provider.id}, which is not installed on this Host. A resumed Session keeps its provider, so Start stays unavailable until ${provider.label || provider.id} is installed or its Command is set in Host Preferences.`
      : resume
      ? "Resume keeps the original Session's provider."
      : agyUpdateRequired(provider)
      ? providerUnavailableReason(provider as Provider)
      : provider && !providerInstalled(provider)
      ? `${
          provider.label || provider.id
        } is currently unavailable on this Host. Update Host Preferences to re-enable it.`
      : providerInstallationHint(provider);
  const modelHint =
    form.provider === 'claude'
      ? 'Claude model override for the Host session.'
      : form.provider === 'codex'
      ? 'Codex model for the session, from the provider model list.'
      : form.provider === 'xai'
      ? provider?.savedDefaultModel && provider.savedDefaultModelAvailable !== true
        ? `Saved Grok model "${provider.savedDefaultModel}" is no longer available. This draft uses "${form.model}"; the saved preference is unchanged until you save.`
        : 'Live models are supplied by structured Grok ACP metadata.'
      : '';
  const modelAvailabilityMessage =
    !models.length && providerCatalogStatus === 'ready'
      ? (provider?.modelCatalogStatus?.error
          ? oysterunHostPageErrorText(provider.modelCatalogStatus.error)
          : 'No available models. Refresh to retry.')
      : '';
  useEffect(() => {
    if (!folderNotice?.message) return undefined;
    const key = 'session-setup-folder-validation';
    showOysterunShellNotice(folderNotice.message, { error: folderNotice.error, dedupeKey: key });
    return () => resolveOysterunShellNotice(key);
  }, [folderNotice]);
  useEffect(() => {
    if (banner.message) showOysterunShellNotice(banner.message, { error: banner.error });
  }, [banner]);
  useEffect(() => {
    if (modelRefresh.message && modelRefresh.status !== 'refreshing') {
      showOysterunShellNotice(modelRefresh.message, { error: modelRefresh.status === 'error' });
    }
  }, [modelRefresh]);
  useEffect(() => {
    if (telegramTest.error) showOysterunShellNotice(telegramTest.error, { error: true });
    else if (telegramTest.status) showOysterunShellNotice(telegramTest.status);
  }, [telegramTest.error, telegramTest.status]);
  const runtimeReady = providerCatalogStatus === 'ready' && Boolean(provider);
  const effortId =
    form.provider === 'codex'
      ? 'create-reasoning-effort-codex'
      : form.provider === 'xai'
      ? 'create-reasoning-effort-xai'
      : 'create-reasoning-effort';
  const policyId =
    form.provider === 'codex'
      ? 'create-codex-approval'
      : form.provider === 'xai'
      ? 'create-xai-approval'
      : 'create-permission';
  const telegramStatusText = telegramSettingsStatus(telegramConfigured);
  // beta.32 setSessionSetupSchedulerModeActive: Agent ID and Session Name rows are hidden.
  const schedulerHidden = schedulerMode ? ' scheduler-hidden-field' : '';

  return (
    <SharedHostFrame
      title="Session Setup"
      backPath={duplicateReturnPath || '/app/sessions'}
      /* The Scheduler entry underneath this route has no durable component state. Return its
         exact unsaved snapshot explicitly instead of remounting it from defaults with -1. */
      onBack={
        schedulerSetup
          ? () =>
              navigate(schedulerEditorPath(schedulerSetup.returnDraft), {
                replace: true,
                state: schedulerEditorState(schedulerSetup, schedulerSetup.returnDraft),
              })
          : undefined
      }
    >
      <section
        id="session-setup-view"
        ref={scrollRef}
        className="view view-page-scroll active"
        data-oysterun-p75-settings-list-page="session-setup"
        data-oysterun-session-setup-frontend="react"
        onScroll={(event) => {
          if (scrollRestoredRef.current) sessionSetupScrollTop = event.currentTarget.scrollTop;
        }}
      >
        <div className="page-screen">
          <section className="panel page-form-panel settings-list-page">
            {status ? (
              <div className="status-strip">
                <strong>{busy ? 'Working...' : status}</strong>
                <div className="meta-text">{status}</div>
              </div>
            ) : null}
            {resume && resumeSource ? (
              <div id="resume-context-note" className="field-hint">
                Source session: {resumeSource.name} | Runtime:{' '}
                {provider?.label || resumeSource.runtime}
              </div>
            ) : null}
            {loading ? (
              <div className="empty-state">
                {providerCatalogStatus === 'checking'
                  ? 'Checking providers...'
                  : 'Loading Session Setup...'}
              </div>
            ) : (
              <form
                className="session-setup-table-stack settings-list-stack"
                id="session-setup-form-controls"
                onSubmit={submit}
              >
                <section className="table-panel settings-order-identity-start">
                  <div className="table-title">
                    <div className="table-title-main">
                      <strong>Session Identity</strong>
                    </div>
                  </div>
                  <div className="kv-table">
                    <label className="kv-label" htmlFor="create-agent-folder">
                      Start Folder
                    </label>
                    <div className="kv-value">
                      <div className="value-stack">
                        <div className="control-cell folder-path-control-cell start-folder-inline-actions">
                          <input
                            ref={folderInputRef}
                            id="create-agent-folder"
                            type="text"
                            value={form.folder}
                            disabled={resume || busy}
                            onChange={(event) => {
                              folderPathRef.current = event.target.value;
                              editVersionRef.current += 1;
                              apply({ folder: event.target.value, websiteEdited: false });
                              setFolderReady(false);
                              setFolderLoadFailed(false);
                              hideConfigToggle();
                            }}
                            onBlur={() => {
                              showFolderTail();
                              loadFolder(form.folder, { fillIdentity: true }).catch(() => undefined);
                            }}
                            placeholder="Choose or enter a folder"
                          />
                          <button
                            id="create-agent-folder-picker"
                            className="icon-btn folder-picker-btn"
                            type="button"
                            disabled={resume || busy}
                            aria-label="Choose folder"
                            title="Choose Folder"
                            onClick={openPicker}
                          >
                            📁
                          </button>
                        </div>
                        {fieldValidationReason('agent_folder') ? (
                          <div className="field-hint field-warning" role="alert">
                            {fieldValidationReason('agent_folder')}
                          </div>
                        ) : null}
                      </div>
                    </div>
                    <label
                      className={`kv-label${schedulerHidden}`}
                      htmlFor="create-session-name"
                      data-oysterun-session-setup-scheduler-hide="identity"
                      aria-hidden={schedulerMode}
                    >
                      Session Name
                    </label>
                    <div
                      className={`kv-value${schedulerHidden}`}
                      data-oysterun-session-setup-scheduler-hide="identity"
                      aria-hidden={schedulerMode}
                    >
                      <div className="value-stack">
                        <div className="oysterun-name-controls">
                          <input
                            ref={sessionNameInputRef}
                            id="create-session-name"
                            type="text"
                            value={form.sessionName}
                            disabled={busy}
                            required={!schedulerMode}
                            onChange={(event) => edit({ sessionName: event.target.value, nameTouched: true })}
                          />
                          <button
                            type="button"
                            className="oysterun-generate-name"
                            disabled={busy || !form.folder.trim()}
                            onClick={() => edit({ sessionName: generatedSessionName(form.folder), nameTouched: true })}
                          >
                            Generate name
                          </button>
                        </div>
                        <div className="field-hint">Choose a unique name for this Session.</div>
                        {nameConflict ? (
                          <div
                            id="create-session-name-conflict"
                            className="field-hint field-warning"
                          >
                            Name is already used by another Session.
                          </div>
                        ) : null}
                        {fieldValidationReason('session_name') ? (
                          <div className="field-hint field-warning" role="alert">
                            {fieldValidationReason('session_name')}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </section>
                <section className="table-panel settings-order-identity-start">
                  <div className="table-title"><div className="table-title-main"><strong>Session Tags</strong></div></div>
                  <div className="kv-table">
                    <div className="kv-label">Tags</div>
                    <div className="kv-value">
                      <div
                        id="create-tags-editor"
                        className="session-tags-editor"
                        data-session-tags-surface="session_setup"
                      >
                        <SessionTagPicker
                          tags={form.tags}
                          recent={recentTags}
                          normalize={normalizeTags}
                          stateError={tagError}
                          onChange={(tags) => edit({ tags })}
                          resetKey={tagResetKey}
                          onTypedChange={setTagTyped}
                          commitRef={tagCommitRef}
                          hintMarkup="field-hint"
                        />
                      </div>
                    </div>
                  </div>
                </section>
                <section className="table-panel settings-order-identity-start">
                  <div className="table-title"><div className="table-title-main"><strong>Notifications</strong></div></div>
                  <div className="kv-table">
                    <label className="kv-label" htmlFor="create-notifications-enabled">
                      Complete message notifications
                    </label>
                    <div className="kv-value settings-checkbox-row-value">
                      <div className="settings-checkbox-control">
                        <OysterunSwitch
                          id="create-notifications-enabled"
                          checked={form.notifications}
                          disabled={busy}
                          onChange={(event) => edit({ notifications: event.target.checked })}
                        />
                      </div>
                    </div>
                  </div>
                </section>
                <section className="table-panel settings-order-provider-start">
                  <div className="table-title">
                    <div className="table-title-main">
                      <strong>Provider Runtime</strong>
                    </div>
                  </div>
                  <div className="kv-table">
                    <label className="kv-label" htmlFor="create-runtime">
                      Agent Runtime
                    </label>
                    <div className="kv-value">
                      <div className="value-stack">
                        <select
                          id="create-runtime"
                          aria-label="Agent Runtime"
                          value={form.provider}
                          disabled={
                            resume ||
                            busy ||
                            providerCatalogStatus !== 'ready' ||
                            !pickerProviders.length
                          }
                          aria-describedby="runtime-hint"
                          onChange={(event) => chooseProvider(event.target.value)}
                        >
                          {pickerProviders.map((entry) => (
                            <option
                              value={entry.id}
                              key={entry.id}
                              disabled={resume && !providerInstalled(entry)}
                            >
                              {entry.label || entry.id}
                              {resume && !providerInstalled(entry)
                                ? ' (not installed)'
                                : ''}
                            </option>
                          ))}
                        </select>
                        <div className="field-hint" id="runtime-hint">
                          {runtimeHint}
                        </div>
                        {providerCatalogStatus === 'error' ? (
                          <button
                            id="create-provider-retry-btn"
                            className="btn-ghost btn-compact"
                            type="button"
                            onClick={retryProviderCheckManually}
                          >
                            Retry
                          </button>
                        ) : null}
                      </div>
                      {fieldValidationReason('provider', 'runtime') ? (
                        <div className="field-hint field-warning" role="alert">
                          {fieldValidationReason('provider', 'runtime')}
                        </div>
                      ) : null}
                    </div>
                    <label className="kv-label" htmlFor="create-model">
                      Model
                    </label>
                    <div className="kv-value">
                      <div className="value-stack">
                        <div className="control-cell">
                          <select
                            id="create-model"
                            value={form.model}
                            disabled={busy || !runtimeReady || !models.length}
                            onChange={(event) => {
                              const model = event.target.value;
                              if (form.provider === 'opencode') {
                                // P486 QU3: keep the chosen effort when the new model offers it;
                                // otherwise use the model's default and say so.
                                const offered = effortOptions(provider, model);
                                const keep = Boolean(form.effort) && offered.includes(form.effort);
                                const effort = keep
                                  ? form.effort
                                  : selectEffort(provider, model, modelDefaultEffortFor(provider, model), '');
                                edit({
                                  model,
                                  effort,
                                  effortNote:
                                    form.effort && !keep
                                      ? `${catalogModelEntry(provider, model)?.label || model} does not offer effort ${form.effort}; using its default${effort ? ` (${effort})` : ''}.`
                                      : '',
                                  runtimeEdited: true,
                                });
                                return;
                              }
                              // beta.32 syncCreateReasoningEffortForSelectedModel.
                              edit({
                                model,
                                effort: selectEffort(
                                  provider,
                                  model,
                                  modelDefaultEffortFor(provider, model),
                                  ''
                                ),
                                runtimeEdited: true,
                              });
                            }}
                          >
                            {runtimeReady && form.provider === 'opencode' && !form.model ? (
                              <option value="" disabled>
                                Choose a model
                              </option>
                            ) : null}
                            {runtimeReady
                              ? models.map((entry) => (
                                  <option value={entry.id} key={entry.id}>
                                    {entry.label || entry.id}
                                  </option>
                                ))
                              : null}
                          </select>
                          <button
                            id="create-model-refresh"
                            className="icon-btn folder-picker-btn"
                            type="button"
                            aria-label="Refresh provider models"
                            title="Refresh provider models"
                            data-oysterun-p191-provider-model-refresh="button"
                            disabled={
                              busy ||
                              providerCatalogStatus !== 'ready' ||
                              !form.provider ||
                              modelRefresh.status === 'refreshing'
                            }
                            onClick={() => refreshProviderModels().catch(() => undefined)}
                          >
                            {modelRefresh.status === 'refreshing' &&
                            modelRefresh.providerId === form.provider
                              ? '...'
                              : modelRefresh.status === 'error' &&
                                modelRefresh.providerId === form.provider
                              ? 'Retry'
                              : <OysterunRefreshIcon />}
                          </button>
                        </div>
                        <div className="field-hint" id="model-hint">
                          {modelHint}
                        </div>
                        <div className="field-hint" id="model-refresh-status">
                          {modelAvailabilityMessage}
                        </div>
                      </div>
                      {fieldValidationReason('model') ? (
                        <div className="field-hint field-warning" role="alert">
                          {fieldValidationReason('model')}
                        </div>
                      ) : null}
                    </div>
                    {runtimeReady ? (
                      <div className="kv-table-contents" id={`${form.provider}-options`}>
                        {form.provider !== 'xai' || efforts.length ? (
                          <>
                            <label
                              id={
                                form.provider === 'xai' ? 'create-xai-reasoning-label' : undefined
                              }
                              className="kv-label"
                              htmlFor={effortId}
                            >
                              Reasoning Effort
                            </label>
                            <div
                              id={
                                form.provider === 'xai' ? 'create-xai-reasoning-value' : undefined
                              }
                              className="kv-value"
                            >
                              <select
                                id={effortId}
                                value={form.effort}
                                disabled={busy || !efforts.length}
                                onChange={(event) =>
                                  edit({ effort: event.target.value, effortNote: '', runtimeEdited: true })
                                }
                              >
                                {efforts.map((value) => (
                                  <option value={value} key={value}>
                                    {value}
                                  </option>
                                ))}
                              </select>
                              {form.provider === 'opencode' && form.effortNote ? (
                                <div className="field-hint" id="create-opencode-effort-note" role="status">
                                  {form.effortNote}
                                </div>
                              ) : null}
                              {fieldValidationReason('reasoning_effort') ? (
                                <div className="field-hint field-warning" role="alert">
                                  {fieldValidationReason('reasoning_effort')}
                                </div>
                              ) : null}
                            </div>
                          </>
                        ) : null}
                        {/* P423 agy and P486 OpenCode always run with full permission: no permission setting. */}
                        {form.provider !== 'agy' && form.provider !== 'opencode' ? (
                          <>
                        <label className="kv-label" htmlFor={policyId}>
                          {form.provider === 'claude' ? 'Permission Mode' : 'Approval Style'}
                        </label>
                        <div className="kv-value">
                          <div className="value-stack">
                            <select
                              id={policyId}
                              value={form.policy}
                              disabled={policyFixed || busy || !policies.length}
                              aria-disabled={policyFixed || busy || !policies.length}
                              data-oysterun-fixed-control-state={policyFixed ? 'fixed' : 'editable'}
                              className={policyFixed ? 'fixed-control-disabled' : undefined}
                              onChange={(event) =>
                                edit({ policy: event.target.value, runtimeEdited: true })
                              }
                            >
                              {policies.map((value) => (
                                <option value={value} key={value}>
                                  {form.provider === 'claude' ? permissionModeLabel(value) : value}
                                </option>
                              ))}
                            </select>
                            {/* P534 (Owner D5 A, design v7): the disabled select shows it is
                                fixed; no "Fixed to …" line below it. */}
                            {fieldValidationReason('permission_mode', 'approval_policy') ? (
                              <div className="field-hint field-warning" role="alert">
                                {fieldValidationReason('permission_mode', 'approval_policy')}
                              </div>
                            ) : null}
                          </div>
                        </div>
                          </>
                        ) : null}
                      </div>
                    ) : null}
                    <label className="kv-label" htmlFor="create-install-oysterun-skills">
                      Install/Overwrite Oysterun Skills
                    </label>
                    <div className="kv-value settings-checkbox-row-value">
                      <div className="value-stack">
                        <div className="settings-checkbox-control">
                          <OysterunSwitch
                            id="create-install-oysterun-skills"
                            checked={form.installSkills}
                            disabled={busy || skillInstallDisabled}
                            onChange={(event) => edit({ installSkills: event.target.checked })}
                          />
                        </div>
                        <div id="create-install-oysterun-skills-hint" className="field-hint">
                          {providerSkillStatusText(skillStatus)}
                        </div>
                      </div>
                    </div>
                  </div>
                </section>
                <section className="table-panel settings-order-website">
                  <div className="table-title">
                    <div className="table-title-main">
                      <strong>Website</strong>
                    </div>
                  </div>
                  <div className="kv-table">
                    <label className="kv-label" htmlFor="create-website-enabled">
                      Website Enabled
                    </label>
                    <div className="kv-value">
                      <label className="toggle-row inline-toggle">
                        <span>
                          Create <code>.oysterun/site/index.html</code> when the session starts.
                        </span>
                        <OysterunSwitch
                          id="create-website-enabled"
                          checked={form.websiteEnabled}
                          disabled={busy || folderConfig?.websiteEligible !== true}
                          onChange={(event) =>
                            edit({ websiteEnabled: event.target.checked, websiteEdited: true })
                          }
                        />
                      </label>
                      {folderConfig?.websiteEligible !== true ? (
                        <div
                          id="create-website-authority-hint"
                          className="field-hint field-warning"
                        >
                          {folderConfig?.websiteReason ||
                            'Website is available only for agents in the Browser Root.'}
                        </div>
                      ) : null}
                    </div>
                    <label className="kv-label" htmlFor="create-website-access">
                      Website Access
                    </label>
                    <div className="kv-value">
                      <div className="value-stack">
                        <select
                          id="create-website-access"
                          value={form.websiteAccess}
                          disabled={busy || folderConfig?.websiteEligible !== true}
                          onChange={(event) =>
                            edit({ websiteAccess: event.target.value, websiteEdited: true })
                          }
                        >
                          <option value="owner_only">Owner Only</option>
                          <option value="password">Password</option>
                          <option value="public">Public</option>
                        </select>
                        {hostDefaults.accountBound === false &&
                        (form.websiteAccess === 'password' || form.websiteAccess === 'public') ? (
                          <div
                            id="create-website-account-gate"
                            className="field-hint field-warning"
                            data-oysterun-website-account-gate="session-setup"
                          >
                            <div>
                              <strong>Account required to share websites.</strong> Unbound Hosts can view <code>owner_only</code> websites locally and remotely. Bind an Apple or Google account in Host Preferences to enable <code>{form.websiteAccess}</code> sharing.
                            </div>
                            <div style={{ marginTop: 8 }}>
                              <button
                                className="btn-primary"
                                type="button"
                                id="create-website-bind-account-btn"
                                onClick={() => navigate('/app/settings#host-preferences-account-section')}
                              >
                                Open Host Preferences to Bind
                              </button>
                            </div>
                          </div>
                        ) : null}
                        <div className="field-hint">
                          Saves the Browser Root project&apos;s shared<code>web.access</code>.
                          Website settings are project-level and do not depend on the Update
                          .oysterun/config.json toggle below.
                        </div>
                      </div>
                    </div>
                    <div id="create-website-password-row" className="kv-table-contents">
                      <label className="kv-label" htmlFor="create-website-password">
                        Website Password
                      </label>
                      <div className="kv-value">
                        <div className="value-stack">
                          <input
                            id="create-website-password"
                            type="text"
                            autoComplete="off"
                            value={form.websitePassword}
                            disabled={busy || !websiteEligible || form.websiteAccess !== 'password'}
                            onChange={(event) =>
                              edit({ websitePassword: event.target.value, websiteEdited: true })
                            }
                          />
                          <div id="create-website-password-status" className="field-hint">
                            {websitePasswordHint(
                              websiteEligible,
                              form.websiteAccess,
                              form.websitePassword
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </section>
                <section className="table-panel settings-order-telegram">
                  <div className="table-title">
                    <div className="table-title-main">
                      <strong>Telegram</strong>
                    </div>
                  </div>
                  <div className="kv-table">
                    <div id="create-telegram-settings-row" className="kv-table-contents">
                      <label className="kv-label" htmlFor="create-telegram-enabled">
                        Enabled
                      </label>
                      <div className="kv-value settings-checkbox-row-value">
                        <div className="settings-checkbox-control">
                          <OysterunSwitch
                            id="create-telegram-enabled"
                            checked={form.telegramEnabled}
                            disabled={busy}
                            onChange={(event) => edit({ telegramEnabled: event.target.checked })}
                          />
                        </div>
                      </div>
                      <label className="kv-label" htmlFor="create-telegram-send-tool-messages">
                        Send tool activity
                      </label>
                      <div className="kv-value settings-checkbox-row-value">
                        <div className="settings-checkbox-control">
                          <OysterunSwitch
                            id="create-telegram-send-tool-messages"
                            checked={form.telegramTools}
                            disabled={busy}
                            onChange={(event) => edit({ telegramTools: event.target.checked })}
                          />
                        </div>
                      </div>
                      <label className="kv-label" htmlFor="create-telegram-bot-token">
                        Bot Token
                      </label>
                      <div className="kv-value">
                        <div className="value-stack">
                          <input
                            id="create-telegram-bot-token"
                            type="text"
                            autoComplete="off"
                            value={form.telegramToken}
                            disabled={busy}
                            onChange={(event) => edit({ telegramToken: event.target.value })}
                          />
                          <div id="create-telegram-bot-token-helper" className="field-hint">
                            Get a bot token from Telegram BotFather, then paste it here.
                          </div>
                        </div>
                      </div>
                      <label className="kv-label" htmlFor="create-telegram-allowed-users">
                        Allowed Users
                      </label>
                      <div className="kv-value">
                        <div className="value-stack">
                          <input
                            id="create-telegram-allowed-users"
                            type="text"
                            value={form.telegramUsers}
                            disabled={busy}
                            placeholder={
                              telegramConfigured.allowedUsersAllowAll ? '.' : '., 123456789'
                            }
                            onChange={(event) => edit({ telegramUsers: event.target.value })}
                          />
                          <div id="create-telegram-configured-status" className="field-hint">
                            {telegramStatusText}
                          </div>
                          <div
                            id="create-telegram-mock-debug-slot"
                            data-telegram-mock-debug-slot="session_setup"
                          />
                          <label
                            className="field compact-field"
                            htmlFor="create-telegram-test-send-target"
                          >
                            <span>Test Send User/Chat ID</span>
                            <input
                              id="create-telegram-test-send-target"
                              type="text"
                              autoComplete="off"
                              value={form.telegramTestTarget}
                              onChange={(event) =>
                                apply({ telegramTestTarget: event.target.value })
                              }
                            />
                          </label>
                          <div
                            className="toolbar"
                            data-oysterun-p95-telegram-test-send="session_setup"
                          >
                            <button
                              id="create-telegram-test-send-btn"
                              className="btn-secondary btn-compact"
                              type="button"
                              disabled={telegramTest.sending}
                              onClick={() => sendTelegramTest().catch(() => undefined)}
                            >
                              {telegramTest.sending ? 'Sending...' : 'Test Send'}
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </section>
                <div className="toolbar setup-actions settings-order-actions">
                  {folderConfig ? (
                    <div id="create-config-toggle-row" className="toggle-row">
                      <div>
                        <strong id="create-config-toggle-label">
                          {folderConfig.hasConfig
                            ? 'Update .oysterun/config.json'
                            : 'Do not create .oysterun/config.json'}
                        </strong>
                      </div>
                      <OysterunSwitch
                        id="create-persist-config"
                        aria-labelledby="create-config-toggle-label"
                        checked={form.persistConfig}
                        disabled={busy}
                        onChange={(event) => apply({ persistConfig: event.target.checked })}
                      />
                    </div>
                  ) : null}
                  <button
                    className="btn-primary"
                    id="create-start-btn"
                    type="submit"
                    data-oysterun-session-setup-scheduler-mode-primary-action={
                      schedulerMode ? 'use_setup' : 'start_session'
                    }
                    disabled={
                      // beta.32 canEnableCreateStartButton: Scheduler mode needs only a runnable
                      // provider, a listed model, an Agent ID and a Start Folder.
                      schedulerMode
                        ? busy ||
                          !runtimeReady ||
                          !providerInstalled(provider) ||
                          !models.some((entry) => entry.id === form.model) ||
                          (modelRefresh.providerId === form.provider &&
                            modelRefresh.status === 'refreshing') ||
                          !form.agentId.trim() ||
                          !form.folder.trim()
                        : busy ||
                          !form.sessionName.trim() || nameConflict ||
                          !folderReady ||
                          !form.agentId.trim() ||
                          !form.folder.trim() ||
                          !runtimeReady ||
                          !providerInstalled(provider) ||
                          !models.some((entry) => entry.id === form.model) ||
                          (modelRefresh.providerId === form.provider &&
                            modelRefresh.status === 'refreshing') ||
                          Boolean(tagError) ||
                          (!form.tags.length && Boolean(tagTyped.trim()) && Boolean(tagError))
                    }
                  >
                    {busy ? 'Starting...' : schedulerMode ? 'Use Setup' : 'Start Session'}
                  </button>
                </div>
              </form>
            )}
          </section>
        </div>
      </section>
    </SharedHostFrame>
  );
}
