import { OysterunChevron, OysterunMoreButton, OysterunEmptyState } from '../../OysterunControls';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Chip, Text } from 'folds';
import type { OysterunModelCatalogEntry } from '../../OysterunHostClient';
import { modelSelectionLabelParts } from '../../modelSwitchText';

import { REFRESH_ICON_PATH } from '../../../../../icons/refresh-icon.mjs';
import { oysterunHostPageErrorText, requestOysterunSessionSurface } from '../../OysterunHostClient';
import { OysterunOverlay } from '../../OysterunOverlay';
import { getOysterunLayoutTier } from '../../device/OysterunDevice';
import { resolveOysterunShellNotice, showOysterunShellNotice } from '../../OysterunShellNotice';
import { formatOysterunHostTime, readOysterunHostTimezone } from '../../OysterunHostTime';
import {
  clearSchedulerSaveValidationNotice,
  showSchedulerSaveSuccess,
  showSchedulerSaveValidationNotice,
  shownSchedulerSaveValidationNotice,
} from './SchedulerNotices';
import type { SchedulerSetupHandoff } from '../sessions/SessionSetupSurface';
import { SharedHostFrame } from '../shared/SharedHostFrame';
import * as dt from './schedulerDateTime.mjs';
import { useOysterunSettingsResync } from '../../useOysterunSettingsResync';
import {
  formatSchedulerWeekdaysSummary,
  SCHEDULER_WEEKDAY_CHIPS,
  SCHEDULER_WEEKDAYS,
  schedulerWeekdayFromRule,
  schedulerWeekdayIndexToName,
  schedulerWeekdaysFromRule,
  schedulerWeekdayToIndex,
  type SchedulerWeekday,
} from './schedulerWeekday';
import { changedOysterunSettingsFields } from '../../OysterunSettingsSync';

// Markup, classes, texts and conditions follow the v1.6.0-beta.32 Host Scheduler page
// (dev/client/web/src/index.template.html, renderHostScheduler*); React owns state and requests.

type Json = Record<string, any>;
type RuleType = 'daily' | 'weekly' | 'monthly' | 'once';
type CronSyncMode = 'synced' | 'advanced' | 'error';
type Page = 'list' | 'editor' | 'runs' | 'log';
type PickerField = 'end_at' | 'once_at' | 'time';
type Parts = { y: number; m: number; d: number; h: number; min: number };
type SaveErrors = Partial<Record<PickerField, { value: string; problem: string }>>;
type Draft = {
  id: string;
  selectionIdentity?: string;
  title: string;
  standInTitle: string;
  commandText: string;
  enabled: boolean;
  ruleType: RuleType;
  time: string;
  weekday: SchedulerWeekday;
  weekdays: SchedulerWeekday[];
  monthDay: number;
  onceAt: string;
  cronExpression: string;
  cronMode: CronSyncMode;
  cronError: string;
  endAt: string;
  savedEndAt: string;
  scheduleStatus: string;
  startAt: string;
  timezone: string;
  runTimeoutPreset: string;
  runTimeoutCustomValue: string;
  runTimeoutCustomUnit: string;
  agentId: string;
  provider: string;
  model: string;
  agentFolder: string;
  permissionMode: string;
  sessionSetupPayload: Json | null;
};

const WEEKDAYS = SCHEDULER_WEEKDAYS;
const TIMEOUTS = [
  [900, '15 minutes'],
  [1800, '30 minutes'],
  [3600, '60 minutes (default)'],
  [7200, '2 hours'],
  [14400, '4 hours'],
] as const;
const TIMEOUT_ERROR = 'Maximum run time must be a whole duration from 1 minute through 24 hours.';
const DATETIME_FIELDS: Record<PickerField, { label: string; mode: 'datetime' | 'time' }> = {
  end_at: { label: 'End time', mode: 'datetime' },
  once_at: { label: 'Once at', mode: 'datetime' },
  time: { label: 'Time', mode: 'time' },
};
const PROVIDER_LABELS: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  xai: 'Grok',
  agy: 'Antigravity',
  opencode: 'OpenCode',
};

function selectedSchedulePath(id: string, identity?: string) {
  const path = `/scheduler/schedules/${encodeURIComponent(id)}`;
  return identity ? `${path}?selected_identity=${encodeURIComponent(identity)}` : path;
}

function hostApi(method: string, path: string, body?: unknown): Promise<Json> {
  return requestOysterunSessionSurface<Json>(path, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
/** beta.32 api(): the Host's own error text. */
const messageOf = oysterunHostPageErrorText;
const sessionChip = (id: string) => (id ? id.slice(0, 8) : 'unknown');
const parseTime = (value: string) => {
  const match = String(value || '').match(/^([01]?[0-9]|2[0-3]):([0-5][0-9])$/);
  if (!match) return '09:00';
  return `${match[1].padStart(2, '0')}:${match[2]}`;
};
const weekdayLabel = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
// P573: End time and run times in the Host's time zone, named (were the browser's zone).
const formatRunTimestamp = (value: unknown) => formatOysterunHostTime(value);
const formatPreviewDate = (value: unknown, zone: string) => {
  if (!value) return '--';
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) return value instanceof Date ? '--' : String(value);
  return new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
};
const formatDuration = (ms: unknown) => {
  const value = Number(ms);
  if (ms === null || ms === undefined || !Number.isFinite(value) || value < 0) return '';
  if (value < 1000) return `${Math.round(value)}ms`;
  return `${(value / 1000).toFixed(value < 10000 ? 1 : 0)}s`;
};
const timeoutLabel = (seconds: unknown, source = 'explicit') => {
  const value = Number(seconds || 3600);
  const label =
    value === 3600
      ? '60 minutes'
      : value % 3600 === 0
      ? `${value / 3600} ${value === 3600 ? 'hour' : 'hours'}`
      : `${value / 60} minutes`;
  return source === 'explicit' ? label : `${label} (default)`;
};
const outcome = (value: unknown) => {
  const token = String(value || '')
    .trim()
    .toLowerCase();
  if (['success', 'dispatched'].includes(token)) return 'success';
  // P605 (Owner walk 2026-11-19): a timed-out run is a failed run on the card, not 'No runs'.
  if (['failed', 'error', 'timed_out'].includes(token)) return 'failed';
  if (['skipped', 'canceled'].includes(token)) return 'skipped';
  return token || 'none';
};
const outcomeLabel = (value: unknown) =>
  ({ success: 'Pass', failed: 'Fail', skipped: 'Skipped' }[outcome(value)] || 'No runs');
const running = (value: unknown) =>
  ['planned', 'claimed', 'running', 'in_progress'].includes(
    String(value || '')
      .trim()
      .toLowerCase()
  );
const triggerLabel = (value: unknown) =>
  value === 'manual_test'
    ? 'Manual test'
    : value === 'scheduled'
    ? 'Scheduled'
    : value
    ? String(value).replace(/_/g, ' ')
    : 'Run';
const isObject = (value: unknown): value is Json =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function buildCronFromSimpleDraft(
  draft: Pick<Draft, 'ruleType' | 'time' | 'weekday' | 'weekdays' | 'monthDay'>
): string {
  if (draft.ruleType === 'once') return '';
  const time = parseTime(draft.time);
  if (draft.ruleType === 'weekly') {
    const days = draft.weekdays?.length ? draft.weekdays : [draft.weekday];
    return dt.cronExpressionFromSimpleRule({
      type: 'weekly',
      weekdays: days.map(schedulerWeekdayToIndex),
      time,
    }) || '0 9 * * 2';
  }
  if (draft.ruleType === 'monthly') {
    return dt.cronExpressionFromSimpleRule({
      type: 'monthly',
      day_of_month: Math.min(31, Math.max(1, Number(draft.monthDay) || 1)),
      time,
    }) || '0 9 1 * *';
  }
  return dt.cronExpressionFromSimpleRule({ type: 'daily', time }) || '0 9 * * *';
}

function syncSchedulerDraftFromSimple(draft: Draft, patch: Partial<Draft> = {}): Draft {
  const next: Draft = { ...draft, ...patch };
  if (patch.weekdays && patch.weekdays.length > 0) {
    next.weekday = patch.weekdays[0];
  } else if (patch.weekday && !patch.weekdays) {
    next.weekdays = [patch.weekday];
  }
  if (next.ruleType !== 'once') {
    next.cronExpression = buildCronFromSimpleDraft(next);
    next.cronMode = 'synced';
    next.cronError = '';
  }
  return next;
}

function toggleSchedulerDraftWeekday(
  draft: Draft,
  day: SchedulerWeekday
): { draft: Draft; blockedLastDay: boolean } {
  const current = draft.weekdays?.length ? draft.weekdays : [draft.weekday];
  const exists = current.includes(day);
  if (exists && current.length <= 1) {
    return { draft, blockedLastDay: true };
  }
  const nextDays = (exists ? current.filter((d) => d !== day) : [...current, day]).sort(
    (a, b) => schedulerWeekdayToIndex(a) - schedulerWeekdayToIndex(b)
  );
  return {
    draft: syncSchedulerDraftFromSimple(draft, {
      ruleType: 'weekly',
      weekdays: nextDays,
      weekday: nextDays[0],
    }),
    blockedLastDay: false,
  };
}

function syncSchedulerDraftFromCron(draft: Draft, rawExpression: string): Draft {
  try {
    const parsed = dt.parseCronExpression(rawExpression);
    const simple = dt.matchSimpleRuleFromCron(parsed);
    if (simple) {
      const next: Draft = {
        ...draft,
        ruleType: simple.type as RuleType,
        time: simple.time,
        cronExpression: rawExpression,
        cronMode: 'synced',
        cronError: '',
      };
      if (simple.type === 'weekly' && Array.isArray(simple.weekdays)) {
        const names = simple.weekdays.map((index: number) => schedulerWeekdayIndexToName(index));
        next.weekdays = names;
        next.weekday = names[0];
      } else if (simple.type === 'monthly' && Number.isInteger(simple.day_of_month)) {
        next.monthDay = simple.day_of_month;
      }
      return next;
    }
    return {
      ...draft,
      cronExpression: rawExpression,
      cronMode: 'advanced',
      cronError: '',
    };
  } catch (err) {
    return {
      ...draft,
      cronExpression: rawExpression,
      cronMode: 'error',
      cronError: messageOf(err),
    };
  }
}

/** beta.32 createHostSchedulerDraft. */
function createDraft(row: Json | null, timezone: string, overrides: Partial<Draft> = {}): Draft {
  const rule = row?.editable_rule || {};
  const target = row?.editable_target_binding || {};
  const setup = isObject(target.setup_snapshot) ? target.setup_snapshot : null;
  const seconds = Number(row?.run_timeout_seconds || 3600);
  const preset = [900, 1800, 3600, 7200, 14400].includes(seconds) ? String(seconds) : 'custom';

  let ruleType: RuleType = rule.type === 'every_tuesday' ? 'weekly' : (rule.type || 'daily');
  let time = rule.time || '09:00';
  let weekdays: SchedulerWeekday[] = ['tuesday'];
  let monthDay = Number(rule.day_of_month || rule.day || 1);
  let cronExpression = '';
  let cronMode: CronSyncMode = 'synced';
  let cronError = '';

  if (rule.type === 'cron') {
    const expr = String(rule.expression || rule.cron || '').trim();
    cronExpression = expr;
    try {
      const parsed = dt.parseCronExpression(expr);
      const simple = dt.matchSimpleRuleFromCron(parsed);
      if (simple) {
        ruleType = simple.type as RuleType;
        time = simple.time;
        if (simple.type === 'weekly' && Array.isArray(simple.weekdays)) {
          weekdays = simple.weekdays.map((index: number) => schedulerWeekdayIndexToName(index));
        } else if (simple.type === 'monthly' && Number.isInteger(simple.day_of_month)) {
          monthDay = simple.day_of_month;
        }
        cronMode = 'synced';
      } else {
        ruleType = 'weekly';
        cronMode = 'advanced';
      }
    } catch (err) {
      ruleType = 'weekly';
      cronMode = 'error';
      cronError = messageOf(err);
    }
  } else {
    weekdays = schedulerWeekdaysFromRule(rule);
    if (ruleType !== 'once') {
      cronExpression = buildCronFromSimpleDraft({
        ruleType,
        time,
        weekday: weekdays[0],
        weekdays,
        monthDay,
      });
    } else {
      cronExpression = '0 9 * * *';
    }
  }

  return {
    id: row?.id || '__new__',
    selectionIdentity: row?.selection_identity,
    // P607: an untitled schedule opens with an empty title; its stand-in is only shown, never saved.
    title: row?.title || '',
    standInTitle: row?.title ? '' : row?.display_title || '',
    commandText: row?.command_text || '',
    enabled: row ? row.enabled === true : true,
    ruleType,
    time,
    weekday: weekdays[0],
    weekdays,
    monthDay,
    onceAt: rule.at || '',
    cronExpression,
    cronMode,
    cronError,
    endAt: row?.end_at || '',
    savedEndAt: row?.end_at || '',
    scheduleStatus: row?.status || '',
    startAt: row?.start_at || '',
    timezone: rule.timezone || timezone,
    runTimeoutPreset: preset,
    runTimeoutCustomValue: String(preset === 'custom' ? seconds / 60 : 60),
    runTimeoutCustomUnit: 'minutes',
    agentId: target.agent_id || '',
    sessionSetupPayload: setup || target.session_setup_payload || null,
    provider:
      setup?.provider ||
      target.session_setup_payload?.provider ||
      target.session_setup_fields?.provider ||
      '',
    model:
      setup?.model ||
      target.session_setup_payload?.model ||
      target.session_setup_fields?.model ||
      '',
    agentFolder: setup?.agent_folder || target.session_setup_fields?.agent_folder || '',
    permissionMode:
      setup?.permission_mode ||
      setup?.approval_policy ||
      target.session_setup_payload?.permission_mode ||
      target.session_setup_payload?.approval_policy ||
      target.session_setup_fields?.permission_mode ||
      '',
    ...overrides,
  };
}
function rulePayload(
  draft: Pick<
    Draft,
    'ruleType' | 'onceAt' | 'weekday' | 'weekdays' | 'monthDay' | 'time' | 'timezone' | 'cronExpression' | 'cronMode' | 'cronError'
  >
) {
  if (draft.ruleType === 'once') {
    if (!draft.onceAt) throw new Error('Once schedules require a date');
    return { type: 'once', at: draft.onceAt, timezone: draft.timezone };
  }
  if (draft.cronMode === 'error') {
    throw new Error(draft.cronError || 'Invalid cron expression');
  }
  if (draft.cronMode === 'advanced') {
    const parsed = dt.parseCronExpression(draft.cronExpression);
    return {
      type: 'cron',
      expression: parsed.expression,
      timezone: draft.timezone,
    };
  }
  if (draft.ruleType === 'weekly') {
    const days = draft.weekdays?.length ? draft.weekdays : [draft.weekday];
    return {
      type: 'weekly',
      weekdays: days.map(schedulerWeekdayToIndex),
      time: draft.time,
      timezone: draft.timezone,
    };
  }
  if (draft.ruleType === 'monthly') {
    return {
      type: 'monthly',
      day_of_month: Math.min(31, Math.max(1, Number(draft.monthDay) || 1)),
      time: draft.time,
      timezone: draft.timezone,
    };
  }
  return { type: 'daily', time: draft.time, timezone: draft.timezone };
}
/** beta.32 buildHostSchedulerSummary / computeHostSchedulerNextPreview. */
function summary(draft: Draft) {
  const zone = draft.timezone;
  let next = '--';
  let nextRuns: string[] = [];
  if (draft.ruleType === 'once') {
    const once = new Date(draft.onceAt || '');
    next = !Number.isFinite(once.getTime())
      ? '--'
      : once.getTime() > Date.now()
      ? formatPreviewDate(once, zone)
      : 'not scheduled';
    if (Number.isFinite(once.getTime()) && once.getTime() > Date.now()) {
      nextRuns = [formatPreviewDate(once, zone)];
    }
  } else if (draft.cronMode === 'error') {
    next = '--';
    nextRuns = [];
  } else {
    try {
      const rule = rulePayload(draft);
      const runsIso = dt.nextRunsIso(rule, { now: new Date().toISOString(), count: 3 });
      nextRuns = runsIso.map((iso: string) => formatPreviewDate(iso, zone));
      next = nextRuns[0] || '--';
    } catch {
      next = '--';
      nextRuns = [];
    }
  }
  const time = parseTime(draft.time);
  const text =
    draft.ruleType === 'once'
      ? draft.onceAt
        ? `Once at ${formatPreviewDate(draft.onceAt, zone)}`
        : 'Once at --'
      : draft.cronMode === 'error'
      ? 'Fix the cron expression to preview next runs'
      : draft.cronMode === 'advanced'
      ? `Cron ${draft.cronExpression.trim()} ${zone}`
      : draft.ruleType === 'weekly'
      ? `Every ${formatSchedulerWeekdaysSummary(
          draft.weekdays?.length ? draft.weekdays : [draft.weekday]
        )} at ${time} ${zone}`
      : draft.ruleType === 'monthly'
      ? `Monthly on day ${Math.min(
          31,
          Math.max(1, Number(draft.monthDay) || 1)
        )} at ${time} ${zone}`
      : `Daily at ${time} ${zone}`;
  return { summary: text, next, nextRuns };
}
const rowTimezone = (row: Json | undefined, timezone: string) =>
  String(row?.timezone || row?.rule?.timezone || row?.editable_rule?.timezone || timezone).trim() ||
  'UTC';
const scheduleLabel = (row: Json, timezone: string) => summary(createDraft(row, timezone)).summary;
function lastOutcome(row: Json) {
  const history = Array.isArray(row.run_history) ? row.run_history : [];
  const settled = [...history].reverse().find((run: Json) => run?.id && !running(run.status));
  if (settled) return settled.outcome || settled.status || '';
  if (running(row?.last_status)) return '';
  return row?.last_outcome || row?.last_status || '';
}
/** beta.32 HOST_DEFAULT_SESSION_DEFAULTS: the Host injects its Session defaults into the page. */
function readHostPermissionDefault(provider: 'claude' | 'codex' | 'xai'): string {
  const script = document.getElementById('host-default-session-defaults-json');
  if (!script) throw new Error('Missing host default session defaults payload');
  const defaults = JSON.parse(script.textContent || '');
  const value =
    provider === 'claude'
      ? defaults?.claude?.permission_mode
      : defaults?.[provider]?.approval_policy;
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Invalid host default ${provider} permission policy`);
  }
  return value.trim();
}
/** beta.32 buildHostSchedulerSessionSetupPayload (getEffectiveProviderPermissionPolicyValue). */
function setupPayload(draft: Draft) {
  const payload: Json = isObject(draft.sessionSetupPayload) ? { ...draft.sessionSetupPayload } : {};
  const provider = draft.provider || payload.provider || '';
  if (provider) payload.provider = provider;
  if (draft.model) payload.model = draft.model;
  if (provider === 'codex' || provider === 'xai') {
    payload.approval_policy =
      String(draft.permissionMode || payload.approval_policy || '').trim() ||
      readHostPermissionDefault(provider);
  } else if (provider === 'claude') {
    payload.permission_mode =
      String(draft.permissionMode || payload.permission_mode || '').trim() ||
      readHostPermissionDefault('claude');
  }
  return payload;
}
function timeoutSeconds(draft: Draft) {
  if (draft.runTimeoutPreset !== 'custom') return Number(draft.runTimeoutPreset);
  return Number(draft.runTimeoutCustomValue) * (draft.runTimeoutCustomUnit === 'hours' ? 3600 : 60);
}
const timeoutValid = (seconds: number) =>
  Number.isInteger(seconds) && seconds >= 60 && seconds <= 86400;
/** The page's save checks in the beta.32 order; each one throws its own reason. */
// P607 (Owner 2026-11-19): a title of at most 80 characters is required to save.
export const SCHEDULER_TITLE_MAX_LENGTH = 80;
function titleCheck(draft: Draft) {
  const title = draft.title.trim();
  if (!title) throw new Error('Title is required');
  if ([...title].length > SCHEDULER_TITLE_MAX_LENGTH)
    throw new Error(`Title must be at most ${SCHEDULER_TITLE_MAX_LENGTH} characters`);
}
const SAVE_CHECKS: Array<(draft: Draft, timezone: string) => void> = [
  titleCheck,
  (draft) => {
    if (!draft.commandText.trim()) throw new Error('Prompt to run is required');
  },
  (draft) => {
    if (!timeoutValid(timeoutSeconds(draft))) throw new Error(TIMEOUT_ERROR);
  },
  (draft, timezone) => {
    rulePayload({ ...draft, timezone });
  },
  (draft) => {
    if (!draft.agentId) throw new Error('Session Setup scheduler targets require an Agent ID');
  },
  (draft) => {
    if (!(draft.agentFolder || setupPayload(draft).agent_folder))
      throw new Error('Session Setup scheduler targets require a start folder');
  },
];
/** P580: every reason the draft fails the save checks, not only the first. */
function saveCheckProblems(draft: Draft, timezone: string): string[] {
  const problems: string[] = [];
  for (const check of SAVE_CHECKS) {
    try {
      check(draft, timezone);
    } catch (reason) {
      problems.push(messageOf(reason));
    }
  }
  return problems;
}
/** beta.32 readHostSchedulerEditorDraft + buildHostSchedulerPayloadFromDraft, in the same order. */
function payload(draft: Draft, timezone: string, checks = SAVE_CHECKS) {
  for (const check of checks) check(draft, timezone);
  const commandText = draft.commandText.trim();
  const seconds = timeoutSeconds(draft);
  const rule = rulePayload({ ...draft, timezone });
  const setup = setupPayload(draft);
  setup.agent_folder = draft.agentFolder || setup.agent_folder || '';
  return {
    title: draft.title.trim(),
    command_text: commandText,
    enabled: draft.enabled === true,
    timezone,
    run_timeout_seconds: seconds,
    end_at: draft.endAt || null,
    rule,
    target: { kind: 'setup_snapshot', agent_id: draft.agentId, setup_snapshot: setup },
  };
}
/**
 * P506 G7: an edit sends only the fields the user changed since the editor
 * opened (the Host keeps every field left out), so a change made elsewhere to
 * another field is kept. Without the opening state every field is sent.
 */
function changedPayload(draft: Draft, base: Draft | null, timezone: string): Json {
  const next: Json = payload(draft, timezone);
  if (!base) return next;
  let before: Json;
  try {
    // P607: an untitled schedule's opening state has no title; compare it without the title check.
    before = payload(base, timezone, SAVE_CHECKS.filter((check) => check !== titleCheck));
  } catch {
    return next;
  }
  return changedOysterunSettingsFields(next, before);
}
// P538 & P585: the draft, save, and 2-way Cron sync rules, for unit tests.
export {
  createDraft as createSchedulerDraft,
  payload as schedulerSavePayload,
  scheduleLabel as schedulerRowLabel,
  outcomeLabel as schedulerOutcomeLabel,
  syncSchedulerDraftFromCron,
  syncSchedulerDraftFromSimple,
  toggleSchedulerDraftWeekday,
};
function dateTimeParts(field: PickerField, raw: string, timezone: string): Parts | null {
  const value = String(raw || '').trim();
  if (!value) return null;
  if (field === 'time') return { y: 2000, m: 1, d: 1, ...dt.timeTokenToParts(value) };
  return dt.zonedParts(value, timezone);
}
function formatParts(field: PickerField, parts: Parts, timezone: string) {
  if (field === 'time') return dt.formatTimeLabel(parts);
  return dt.formatFullLabel(parts, dt.zonedParts(new Date(), timezone));
}
/** beta.32 checkHostSchedulerDateTimeValue. */
function checkDateTime(field: PickerField, iso: string, draft: Draft, timezone: string) {
  const now = new Date().toISOString();
  if (!iso || field === 'time') return { problem: '', message: '' };
  if (field === 'once_at') {
    const problem = dt.onceAtProblem(iso, { now });
    return { problem, message: problem ? dt.ONCE_AT_ERROR_PAST : '' };
  }
  const rule =
    draft.ruleType === 'once' && !draft.onceAt ? null : rulePayload({ ...draft, timezone });
  const firstRun = rule
    ? dt.firstRunIso(rule, { now, startAt: (draft.startAt || null) as any })
    : null;
  const problem = dt.endAtProblem(iso, { now, firstRun });
  if (problem === 'past') return { problem, message: dt.END_TIME_ERROR_PAST };
  if (problem === 'before_first_run' && firstRun) {
    return {
      problem,
      message: dt.endTimeErrorBeforeFirstRun(
        formatParts('end_at', dt.zonedParts(firstRun, timezone), timezone)
      ),
    };
  }
  return { problem: '', message: '' };
}

function ActionIcon({ name }: { name: string }) {
  if (name === 'play')
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M8 5.8v12.4L18 12 8 5.8Z" />
      </svg>
    );
  if (name === 'edit')
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M4 20h4L19 9l-4-4L4 16v4Z" />
        <path d="M13.5 6.5l4 4" />
      </svg>
    );
  if (name === 'logs')
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M6 5h12" />
        <path d="M6 12h12" />
        <path d="M6 19h7" />
      </svg>
    );
  if (name === 'trash')
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M5 7h14" />
        <path d="M9 7V5.8c0-1 .8-1.8 1.8-1.8h2.4c1 0 1.8.8 1.8 1.8V7" />
        <path d="m7 7 1 12c.1 1 1 1.8 2 1.8h4c1 0 1.9-.8 2-1.8l1-12" />
        <path d="M10.5 11v6M13.5 11v6" />
      </svg>
    );
  if (name === 'duplicate')
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M8 7.5V5.8c0-1 .8-1.8 1.8-1.8h6.4c1 0 1.8.8 1.8 1.8v8.4c0 1-.8 1.8-1.8 1.8h-1.7" />
        <path d="M5.8 8h6.4c1 0 1.8.8 1.8 1.8v8.4c0 1-.8 1.8-1.8 1.8H5.8c-1 0-1.8-.8-1.8-1.8V9.8C4 8.8 4.8 8 5.8 8Z" />
        <path d="M9 11.5v5" />
        <path d="M6.5 14h5" />
      </svg>
    );
  return null;
}
// P607: the model the schedule runs with, in the Chat header's model chip style ("model · effort",
// no Provider); "Default model" when the setup names none.
// The display name comes from the Host's provider model catalog (GET /providers), the catalog the
// Chat header chip resolves its label from; until it loads, or for a model it does not list, the id.
export type SchedulerModelCatalog = Record<string, OysterunModelCatalogEntry[]>;
function SchedulerModelTag({ row, catalog }: { row: Json; catalog: SchedulerModelCatalog }) {
  const setup = isObject(row?.editable_target_binding?.setup_snapshot)
    ? row.editable_target_binding.setup_snapshot
    : {};
  const { model, effort } = modelSelectionLabelParts(
    { model: setup.model || null, reasoning_effort: setup.reasoning_effort || null },
    catalog[setup.provider] || []
  );
  return (
    <Chip
      as="span"
      variant="SurfaceVariant"
      radii="Pill"
      className="scheduler-row-model"
      data-oysterun-scheduler-model="true"
      title={`Model: ${model}${effort}`}
    >
      <Text as="span" size="T200" truncate>
        {model}
        {effort}
      </Text>
    </Chip>
  );
}
function RunChip({ value }: { value: unknown }) {
  return <span className={`scheduler-row-run-chip ${outcome(value)}`}>{outcomeLabel(value)}</span>;
}
function Running({ label = 'Running' }: { label?: string }) {
  return (
    <span
      className="scheduler-row-running-indicator"
      data-oysterun-host-scheduler-running-indicator="true"
    >
      <span className="scheduler-row-spinner" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

/** beta.32 renderHostSchedulerDateTimeRow + refreshHostSchedulerDateTimeRows. */
function DateTimeField({
  field,
  draft,
  timezone,
  saveErrors,
  open,
  onOpen,
}: {
  field: PickerField;
  draft: Draft;
  timezone: string;
  saveErrors: SaveErrors;
  open: boolean;
  onOpen: (field: PickerField, button: HTMLButtonElement) => void;
}) {
  const config = DATETIME_FIELDS[field];
  const value = field === 'time' ? draft.time : field === 'once_at' ? draft.onceAt : draft.endAt;
  const parts = dateTimeParts(field, value, timezone);
  const check = checkDateTime(field, value, draft, timezone);
  const saveError = saveErrors[field];
  const rejectedOnSave =
    Boolean(saveError) && Boolean(value) && Date.parse(saveError!.value) === Date.parse(value);
  const message =
    check.problem === 'before_first_run' || (rejectedOnSave && check.problem) ? check.message : '';
  const button = (
    <button
      type="button"
      className={`scheduler-field scheduler-picker-field${open ? ' is-open' : ''}${
        message ? ' has-error' : ''
      }`}
      aria-haspopup="dialog"
      aria-expanded={open}
      data-scheduler-action="open-datetime-picker"
      data-scheduler-picker-field={field}
      data-oysterun-scheduler-date-time-picker="react"
      onClick={(event) => onOpen(field, event.currentTarget)}
    >
      <span>{config.label}</span>
      <span className={`scheduler-picker-value${parts ? '' : ' is-empty'}`}>
        <span data-scheduler-picker-value-text="">
          {parts ? formatParts(field, parts, timezone) : field === 'end_at' ? 'None' : 'Choose'}
        </span>
        <OysterunChevron variant="dropdown" size={16} expanded={open} className="scheduler-picker-chevron" />
      </span>
    </button>
  );
  const error = (
    <p
      className={`field-error${message ? '' : ' hidden'}`}
      role="alert"
      data-scheduler-datetime-error=""
    >
      {message}
    </p>
  );
  if (field === 'end_at') {
    const expired =
      draft.id !== '__new__' && draft.scheduleStatus === 'expired' && value === draft.savedEndAt;
    return (
      <div
        className={`scheduler-end-time${message ? ' has-error' : ''}`}
        data-oysterun-scheduler-end-time-field="picker"
        data-scheduler-datetime-row="end_at"
      >
        {button}
        <p className="meta-text" data-scheduler-datetime-hint="">
          {expired
            ? 'Ended · end time reached'
            : value
            ? dt.END_TIME_HINT_SET
            : dt.END_TIME_HINT_EMPTY}
        </p>
        {error}
      </div>
    );
  }
  return (
    <div
      className={`scheduler-datetime-row${message ? ' has-error' : ''}`}
      data-scheduler-rule-scope={field === 'time' ? 'time' : 'once'}
      data-scheduler-datetime-row={field}
    >
      {button}
      {error}
    </div>
  );
}

type PickerState = {
  field: PickerField;
  anchor: HTMLButtonElement;
};
/** beta.32 renderHostSchedulerDateTimePicker and its click / keyboard handlers. */
function DateTimePicker({
  picker,
  draft,
  timezone,
  onCommit,
  onClose,
}: {
  picker: PickerState;
  draft: Draft;
  timezone: string;
  onCommit: (value: string) => void;
  onClose: () => void;
}) {
  const { field, anchor } = picker;
  const config = DATETIME_FIELDS[field];
  const timeOnly = config.mode === 'time';
  const original = field === 'time' ? draft.time : field === 'once_at' ? draft.onceAt : draft.endAt;
  const originalParts = useMemo(
    () => dateTimeParts(field, original, timezone),
    [field, original, timezone]
  );
  const [parts, setParts] = useState<Parts | null>(originalParts);
  const [tab, setTab] = useState<'date' | 'time'>(timeOnly ? 'time' : 'date');
  const [view, setView] = useState(() => {
    const anchorParts = originalParts || dt.zonedParts(new Date(), timezone);
    return { y: anchorParts.y, m: anchorParts.m };
  });
  const panelRef = useRef<HTMLDivElement>(null);
  const twelve = dt.uses12HourClock();
  const check =
    parts && !timeOnly
      ? checkDateTime(field, dt.zonedPartsToIso(parts, timezone), draft, timezone)
      : { problem: '', message: '' };

  const commit = (clear: boolean) => {
    if (clear) return onCommit('');
    const unchanged = originalParts && parts && dt.partsKey(originalParts) === dt.partsKey(parts);
    onCommit(
      unchanged
        ? original
        : timeOnly
        ? dt.partsToTimeToken(parts)
        : dt.zonedPartsToIso(parts, timezone)
    );
  };
  // Desktop popover under (or above) the opened row; phone sheet keeps the row visible.
  const position = useCallback(() => {
    const panel = panelRef.current;
    if (!panel) return;
    if (getOysterunLayoutTier(window.innerWidth, window.innerHeight) === 'phone') {
      const page = anchor.closest('.scheduler-owner-setup-page');
      const gap = panel.getBoundingClientRect().top - 12 - anchor.getBoundingClientRect().bottom;
      if (page && gap < 0) page.scrollTop -= gap;
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const height = panel.offsetHeight;
    const top =
      rect.bottom + 6 + height <= window.innerHeight - 12
        ? rect.bottom + 6
        : Math.max(12, rect.top - 6 - height);
    panel.style.setProperty('--picker-top', `${Math.round(top)}px`);
    panel.style.setProperty(
      '--picker-right',
      `${Math.max(12, Math.round(window.innerWidth - rect.right + 12))}px`
    );
  }, [anchor]);
  // Every draw centres the selected time options, as beta.32 re-renders the picker.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    position();
    panel.querySelectorAll<HTMLElement>('.scheduler-time-list').forEach((list) => {
      const selected = list.querySelector<HTMLElement>('.is-selected');
      if (selected) {
        list.scrollTop +=
          selected.getBoundingClientRect().top -
          list.getBoundingClientRect().top -
          list.clientHeight / 2 +
          selected.offsetHeight / 2;
      }
    });
  }, [parts, tab, view, position]);
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const selectors =
      tab === 'date'
        ? [
            '.scheduler-calendar-day.is-selected',
            '.scheduler-calendar-day.is-today:not(:disabled)',
            '.scheduler-calendar-day:not(:disabled)',
          ]
        : ['.scheduler-time-list .is-selected', '.scheduler-time-list button'];
    const target =
      selectors.map((selector) => panel.querySelector<HTMLElement>(selector)).find(Boolean) ||
      panel.querySelector<HTMLElement>('button:not(:disabled)');
    target?.focus({ preventScroll: true });
    // Initial focus only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A time picked before a date applies to today.
  const base = () => parts || dt.selectDay(null, dt.zonedParts(new Date(), timezone));
  const today = dt.zonedParts(new Date(), timezone);
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    const target = event.target as HTMLElement;
    const day = target.closest<HTMLElement>('[data-day]');
    const deltas: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
    };
    if (day && deltas[event.key]) {
      event.preventDefault();
      const [y, m, d] = String(day.dataset.day).split('-').map(Number);
      const next = dt.addDays({ y, m, d, h: 0, min: 0 }, deltas[event.key]);
      if (dt.dayKey(next) < dt.dayKey(today)) return;
      setView({ y: next.y, m: next.m });
      window.setTimeout(() =>
        panelRef.current
          ?.querySelector<HTMLElement>(`[data-day="${next.y}-${next.m}-${next.d}"]`)
          ?.focus()
      );
      return;
    }
    const option = target.closest<HTMLElement>('.scheduler-time-list button');
    if (option && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      const sibling =
        event.key === 'ArrowUp' ? option.previousElementSibling : option.nextElementSibling;
      (sibling as HTMLElement | null)?.focus();
      return;
    }
    if (option && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      const columns = Array.from(event.currentTarget.querySelectorAll('.scheduler-time-list'));
      const index = columns.indexOf(option.closest('.scheduler-time-list') as Element);
      const column = columns[index + (event.key === 'ArrowLeft' ? -1 : 1)];
      if (column) {
        (
          (column.querySelector('.is-selected') ||
            column.querySelector('button')) as HTMLElement | null
        )?.focus();
      } else if (event.key === 'ArrowLeft') {
        event.currentTarget
          .querySelector<HTMLElement>(
            '.scheduler-calendar-day.is-selected, .scheduler-calendar-day:not(:disabled)'
          )
          ?.focus();
      }
    }
  };

  const option = (
    key: string,
    label: React.ReactNode,
    selected: boolean,
    onPick: () => void,
    data: Json
  ) => (
    <button
      type="button"
      role="option"
      key={key}
      className={selected ? 'is-selected' : ''}
      aria-selected={selected}
      onClick={onPick}
      {...data}
    >
      {label}
    </button>
  );
  const hours = twelve
    ? [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((h) =>
        option(
          `h${h}`,
          h,
          Boolean(parts && ((parts.h + 11) % 12) + 1 === h),
          () => setParts(dt.setHour12(base(), h)),
          { 'data-hour12': h }
        )
      )
    : Array.from({ length: 24 }, (_, h) =>
        option(
          `h${h}`,
          String(h).padStart(2, '0'),
          Boolean(parts && parts.h === h),
          () => setParts(dt.setHour24(base(), h)),
          { 'data-hour24': h }
        )
      );
  const minutes = Array.from({ length: 60 }, (_, mm) =>
    option(
      `m${mm}`,
      String(mm).padStart(2, '0'),
      Boolean(parts && parts.min === mm),
      () => setParts(dt.setMinute(base(), mm)),
      { 'data-minute': mm }
    )
  );
  const column = (label: React.ReactNode, aria: string, items: React.ReactNode[]) => (
    <div className="scheduler-time-column">
      <span>{label}</span>
      <div className="scheduler-time-list" role="listbox" aria-label={aria}>
        {items}
      </div>
    </div>
  );
  const timeColumns = (
    <div className={`scheduler-time-columns${twelve ? '' : ' is-24-hour'}`}>
      {column('Hour', 'Hour', hours)}
      {column('Minute', 'Minute', minutes)}
      {twelve &&
        column(' ', 'AM or PM', [
          option(
            'AM',
            'AM',
            Boolean(parts && parts.h < 12),
            () => setParts(dt.setMeridiem(base(), 'AM')),
            {
              'data-meridiem': 'AM',
            }
          ),
          option(
            'PM',
            'PM',
            Boolean(parts && parts.h >= 12),
            () => setParts(dt.setMeridiem(base(), 'PM')),
            {
              'data-meridiem': 'PM',
            }
          ),
        ])}
    </div>
  );
  const grid = dt.monthGrid(view);
  const atTodayMonth = view.y * 12 + view.m <= today.y * 12 + today.m;
  const calendar = (
    <div className="scheduler-calendar">
      <div className="scheduler-calendar-head">
        <strong>{dt.formatMonthLabel(view)}</strong>
        <div className="scheduler-calendar-nav">
          <button
            type="button"
            className="icon-btn"
            data-month="-1"
            aria-label="Previous month"
            disabled={atTodayMonth}
            onClick={() => setView(dt.addMonths(view, -1))}
          >
            ‹
          </button>
          <button
            type="button"
            className="icon-btn"
            data-month="1"
            aria-label="Next month"
            onClick={() => setView(dt.addMonths(view, 1))}
          >
            ›
          </button>
        </div>
      </div>
      <div className="scheduler-calendar-grid">
        {dt.weekdayInitials().map((initial: string, index: number) => (
          <span className="scheduler-calendar-dow" aria-hidden="true" key={`dow${index}`}>
            {initial}
          </span>
        ))}
        {Array.from({ length: grid.leading }, (_, index) => (
          <span key={`blank${index}`} />
        ))}
        {grid.days.map((day: { y: number; m: number; d: number }) => {
          const past = dt.dayKey(day) < dt.dayKey(today);
          const isToday = dt.dayKey(day) === dt.dayKey(today);
          const selected = Boolean(parts && dt.dayKey(day) === dt.dayKey(parts));
          return (
            <button
              type="button"
              key={day.d}
              className={`scheduler-calendar-day${isToday ? ' is-today' : ''}${
                selected ? ' is-selected' : ''
              }`}
              data-day={`${day.y}-${day.m}-${day.d}`}
              disabled={past}
              aria-pressed={selected}
              aria-label={dt.formatDayAccessibleLabel(day) + (isToday ? ', today' : '')}
              onClick={() => setParts(dt.selectDay(parts, day))}
            >
              {day.d}
            </button>
          );
        })}
      </div>
    </div>
  );
  return (
    <>
      <div
        className="scheduler-picker-backdrop"
        data-scheduler-picker-act="dismiss"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        className="scheduler-picker"
        role="dialog"
        aria-modal="true"
        aria-label={config.label}
        data-scheduler-picker={field}
        onKeyDown={onKeyDown}
      >
        <div className="scheduler-picker-grabber" aria-hidden="true" />
        <div className="scheduler-picker-head">
          <strong>{config.label}</strong>
          <span className="meta-text">{timezone} time</span>
        </div>
        {!timeOnly && (
          <div className="scheduler-segmented-control" role="tablist" aria-label="Date or time">
            <button
              type="button"
              role="tab"
              className={tab === 'date' ? 'active' : ''}
              aria-selected={tab === 'date'}
              data-tab="date"
              onClick={() => setTab('date')}
            >
              <small>Date</small>
              {parts ? dt.formatDateLabel(parts) : 'Choose'}
            </button>
            <button
              type="button"
              role="tab"
              className={tab === 'time' ? 'active' : ''}
              aria-selected={tab === 'time'}
              data-tab="time"
              onClick={() => setTab('time')}
            >
              <small>Time</small>
              {parts ? dt.formatTimeLabel(parts) : '--:--'}
            </button>
          </div>
        )}
        <div className={`scheduler-picker-body${timeOnly ? ' is-time-only' : ''}`}>
          {!timeOnly && (
            <div className="scheduler-picker-pane" data-pane="date" hidden={tab !== 'date'}>
              {calendar}
            </div>
          )}
          <div
            className="scheduler-picker-pane"
            data-pane="time"
            hidden={!timeOnly && tab !== 'time'}
          >
            {timeColumns}
          </div>
        </div>
        {check.message && (
          <p className="scheduler-picker-error" role="alert">
            {check.message}
          </p>
        )}
        <div className="scheduler-picker-actions">
          {field === 'end_at' ? (
            <button
              type="button"
              className="btn-ghost"
              data-scheduler-picker-act="clear"
              disabled={!(original || parts)}
              onClick={() => commit(true)}
            >
              Clear end time
            </button>
          ) : (
            <button
              type="button"
              className="btn-ghost"
              data-scheduler-picker-act="dismiss"
              onClick={onClose}
            >
              Cancel
            </button>
          )}
          <button
            type="button"
            className="btn-primary"
            data-scheduler-picker-act="done"
            disabled={!parts || Boolean(check.problem)}
            onClick={() => commit(false)}
          >
            Done
          </button>
        </div>
      </div>
    </>
  );
}

type MenuState = { row: Json; anchor: HTMLButtonElement };
function unavailableModelReason(row?: Json): string {
  const reason = row?.portable_scheduler_validation_error;
  return row?.portable_scheduler_validation_failed && typeof reason === 'string' &&
    /^Model ".*" is not in the current .+ provider catalog$/.test(reason) ? reason : '';
}

function ScheduleList({
  rows,
  loaded,
  loading,
  timezone,
  togglingId,
  testingId,
  menu,
  onMenu,
  onToggle,
  onAction,
  modelCatalog,
}: {
  modelCatalog: SchedulerModelCatalog;
  rows: Json[];
  loaded: boolean;
  loading: boolean;
  timezone: string;
  togglingId: string;
  testingId: string;
  menu: MenuState | null;
  onMenu: (menu: MenuState | null) => void;
  onToggle: (row: Json) => void;
  onAction: (action: string, row: Json) => void;
}) {
  const enabledCount = rows.filter((row) => row?.enabled === true).length;
  // beta.32 positionRowActionMenu: right-aligned under the button, kept inside the window.
  const placeMenu = useCallback(
    (panel: HTMLDivElement | null) => {
      if (!panel || !menu) return;
      const rect = menu.anchor.getBoundingClientRect();
      const width = panel.offsetWidth || 190;
      const height = panel.offsetHeight || 160;
      const inset = 12;
      const left = Math.max(inset, Math.min(rect.right - width, window.innerWidth - width - inset));
      let top = rect.bottom + 6;
      if (top + height > window.innerHeight - inset) top = rect.top - height - 6;
      top = Math.max(inset, Math.min(top, window.innerHeight - height - inset));
      panel.style.left = `${Math.round(left)}px`;
      panel.style.top = `${Math.round(top)}px`;
    },
    [menu]
  );
  useEffect(() => {
    if (!menu) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onMenu(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menu, onMenu]);
  const menuRow = menu && rows.find((row) => row.id === menu.row.id);
  return (
    <div
      className="scheduler-owner-list-page"
      data-oysterun-host-scheduler-page="list"
      data-oysterun-host-scheduler-owner-list="scheduler_rows_menu_toggle"
      data-oysterun-host-scheduler-list-visual="owner_html_flat_list"
      data-oysterun-scheduler-renderer="react"
    >
      <div className="scheduler-list-head">
        <strong>SCHEDULES</strong>
        <span className="meta-text">
          {enabledCount} ENABLED · {rows.length} TOTAL
        </span>
      </div>
      <div
        className="scheduler-list"
        id="scheduler-list"
        data-oysterun-host-scheduler-list="host_schedule"
      >
        {loading && !loaded ? (
          <div className="empty-state">Loading Host schedules...</div>
        ) : !rows.length ? (
          <OysterunEmptyState title="No Host schedules yet.">Create a schedule to see it here.</OysterunEmptyState>
        ) : (
          rows.map((row) => {
            const modelReason = unavailableModelReason(row);
            const enabled = row.enabled === true;
            const label = scheduleLabel(row, timezone);
            const zone = rowTimezone(row, timezone);
            const isRunning =
              testingId === row.id ||
              running(row.last_status) ||
              (Array.isArray(row.run_history) ? row.run_history : []).some((run: Json) =>
                running(run?.status)
              );
            return (
              <article
                className="scheduler-row"
                key={row.id}
                data-scheduler-row-id={row.id}
                data-oysterun-host-scheduler-row-kind="host_schedule"
                data-oysterun-host-scheduler-enabled={String(enabled)}
                data-oysterun-host-scheduler-row-running={String(isRunning)}
                data-oysterun-host-scheduler-row-layout="owner_title_model_footer_menu_toggle"
                data-oysterun-host-scheduler-row-visual="flat_owner_html_row"
              >
                <div className="scheduler-row-main" data-scheduler-id={row.id}>
                  {/* P607: title with the run status at its right end; the prompt is no longer shown. */}
                  <span className="scheduler-row-heading">
                    <span className="scheduler-row-title" data-oysterun-scheduler-title="true">
                      {row.display_title || '--'}
                    </span>
                    {isRunning && <Running label={testingId === row.id ? 'Testing' : 'Running'} />}
                    <RunChip value={lastOutcome(row)} />
                  </span>
                  {/* P585 Owner walk: model badge pill on its own row, schedule time line on a new row below so neither truncates. */}
                  <span className="scheduler-row-model-row">
                    <SchedulerModelTag row={row} catalog={modelCatalog} />
                  </span>
                  <span className="scheduler-row-schedule">
                    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                      <circle cx="12" cy="12" r="8.5" />
                      <path d="M12 7.5v5l3.2 2" />
                    </svg>
                    <span className="scheduler-row-rule">{label || '--'}</span>
                  </span>
                  <span
                    className="scheduler-row-next-run"
                    data-oysterun-host-scheduler-next-run="host_timezone"
                    data-oysterun-host-scheduler-timezone={zone}
                  >
                    {`Next run (${zone}): ${formatPreviewDate(row.next_run_at, zone)}`}
                  </span>
                  <span className="scheduler-row-next-run" data-oysterun-scheduler-end-time="true">
                    End time: {row.end_at ? formatRunTimestamp(row.end_at) : 'None'}
                    {row.status === 'expired' ? ' · Ended (end time reached)' : ''}
                  </span>
                  {row.portable_scheduler_validation_failed && (
                    <span className="scheduler-row-next-run" role="note">
                      Can't run: {row.portable_scheduler_validation_error || 'Invalid schedule'}.
                      {modelReason && ' Choose an available model in Edit, or delete this schedule.'}
                    </span>
                  )}
                  {/* P607 / P585 Owner walk: ⋯ and the switch sit at the bottom right, on the Time limit line (without "(default)"). */}
                  <span className="scheduler-row-footer">
                    <span
                      className="scheduler-row-next-run"
                      data-oysterun-host-scheduler-run-timeout="true"
                    >
                      Time limit: {timeoutLabel(row.run_timeout_seconds, 'explicit')}
                    </span>
                    <OysterunMoreButton
                      className="scheduler-row-menu-button"
                      type="button"
                      data-scheduler-action="open-menu"
                      data-scheduler-id={row.id}
                      aria-label={`Schedule actions for ${row.display_title || label || row.id}`}
                      title="Schedule actions"
                      onClick={(event) => onMenu({ row, anchor: event.currentTarget })}
                     />
                    <button
                      className="scheduler-row-toggle"
                      type="button"
                      role="switch"
                      aria-checked={enabled}
                      title={enabled ? 'Enabled' : 'Disabled'}
                      data-scheduler-action="toggle-row"
                      data-scheduler-id={row.id}
                      data-oysterun-host-scheduler-row-toggle={row.id}
                      disabled={togglingId === row.id}
                      onClick={() => onToggle(row)}
                    >
                      <span aria-hidden="true" />
                    </button>
                  </span>
                </div>
              </article>
            );
          })
        )}
      </div>
      {menu && menuRow && (
        <div
          className="scheduler-row-menu-layer"
          id="scheduler-row-menu-layer"
          data-oysterun-host-scheduler-row-menu-layer="true"
          onClick={(event) => {
            if (event.target === event.currentTarget) onMenu(null);
          }}
        >
          <div
            ref={placeMenu}
            className="scheduler-row-menu-panel"
            role="menu"
            data-oysterun-host-scheduler-row-menu={menuRow.id}
          >
            {[
              ['test-run', 'Test Run', 'play'],
              ['runs', 'Runs / Logs', 'logs'],
              ['edit', 'Edit', 'edit'],
              ['duplicate', 'Duplicate', 'duplicate'],
              ['delete', 'Delete', 'trash'],
            ].map(([action, label, icon]) => (
              <button
                key={action}
                className={`scheduler-row-menu-action${action === 'delete' ? ' danger' : ''}`}
                type="button"
                data-scheduler-menu-action={action}
                role="menuitem"
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onMenu(null);
                  onAction(action, action === 'delete' || action === 'edit' ? menu.row : menuRow);
                }}
              >
                <span className="scheduler-row-menu-action-icon">
                  <ActionIcon name={icon} />
                </span>
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

type CopySource = {
  key: string;
  kind: 'live' | 'history';
  id: string;
  label: string;
  meta: string;
  record: Json;
};

function Editor({
  draft,
  setDraft,
  timezone,
  saveErrors,
  setSaveErrors,
  timeoutError,
  modelWarning,
  onSave,
  onOpenCopy,
  onEnterSetup,
}: {
  draft: Draft;
  setDraft: (draft: Draft) => void;
  timezone: string;
  saveErrors: SaveErrors;
  setSaveErrors: (errors: SaveErrors) => void;
  timeoutError: string;
  modelWarning: string;
  onSave: () => void;
  onOpenCopy: () => void;
  onEnterSetup: (handoff: SchedulerSetupHandoff) => void;
}) {
  const [copyOpen, setCopyOpen] = useState(false);
  const [copySources, setCopySources] = useState<CopySource[]>([]);
  const [picker, setPicker] = useState<PickerState | null>(null);
  const [cronExpanded, setCronExpanded] = useState(
    draft.cronMode === 'advanced' || draft.cronMode === 'error'
  );
  useEffect(() => {
    setCronExpanded(draft.cronMode === 'advanced' || draft.cronMode === 'error');
  }, [draft.id]);
  const isCronExpanded =
    cronExpanded || draft.cronMode === 'advanced' || draft.cronMode === 'error';
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft({ ...draft, [key]: value });
  const setFrequency = (nextType: RuleType) => {
    setDraft(syncSchedulerDraftFromSimple(draft, { ruleType: nextType }));
  };
  const setMonthDay = (nextDay: number) => {
    setDraft(syncSchedulerDraftFromSimple(draft, { ruleType: 'monthly', monthDay: nextDay }));
  };
  const onToggleWeekday = (day: SchedulerWeekday) => {
    const result = toggleSchedulerDraftWeekday(draft, day);
    if (result.blockedLastDay) {
      showOysterunShellNotice('Select at least one day of the week.', { error: false });
      return;
    }
    setDraft(result.draft);
  };
  const onCronInputChange = (rawValue: string) => {
    const nextDraft = syncSchedulerDraftFromCron(draft, rawValue);
    if (nextDraft.cronMode === 'advanced' || nextDraft.cronMode === 'error') {
      setCronExpanded(true);
    }
    setDraft(nextDraft);
  };
  const preview = summary(draft);
  useEffect(() => {
    if (!copyOpen) return undefined;
    let live = true;
    void hostApi('GET', '/sessions/collection?view=all')
      .then((data) => {
        if (!live) return;
        const rows: Json[] = Array.isArray(data.rows) ? data.rows : [];
        const toSource = (row: Json, kind: 'live' | 'history'): CopySource => ({
          key: `${kind}:${row.session_id}`,
          kind,
          id: row.session_id,
          label: row.session_name || row.agent_id || row.session_id,
          meta: `${kind === 'live' ? 'Live' : 'Saved'} · ${row.runtime || 'runtime'} · ${
            row.model || 'model'
          }`,
          record: row,
        });
        // beta.32 getSchedulerSetupCopySources: live Sessions first, then saved history, each in
        // the Sessions collection order.
        setCopySources([
          ...rows.filter((row) => row.kind === 'running').map((row) => toSource(row, 'live')),
          ...rows.filter((row) => row.kind === 'history').map((row) => toSource(row, 'history')),
        ]);
      })
      .catch(() => {
        if (live) setCopySources([]);
      });
    return () => {
      live = false;
    };
  }, [copyOpen]);
  // beta.32 applySchedulerSetupCopySelection: Session Setup opens with the source's setup.
  const applyCopySource = (source: CopySource) => {
    setCopyOpen(false);
    onEnterSetup({
      returnDraft: draft,
      returnMode: 'copy',
      setupDraft: null,
      copySource: { label: source.label, record: source.record },
      banner: `Copied setup from ${source.label}.`,
    });
  };
  const commitPicker = (field: PickerField, value: string) => {
    const next = { ...saveErrors };
    delete next[field];
    setSaveErrors(next);
    if (field === 'time') {
      setDraft(syncSchedulerDraftFromSimple(draft, { time: value }));
    } else {
      setDraft({
        ...draft,
        ...(field === 'once_at' ? { onceAt: value } : { endAt: value }),
      });
    }
    closePicker();
  };
  const closePicker = () => {
    const anchor = picker?.anchor;
    setPicker(null);
    anchor?.focus();
  };
  const payloadPreview = isObject(draft.sessionSetupPayload) ? draft.sessionSetupPayload : {};
  const providerId = draft.provider || payloadPreview.provider || '';
  const setupLabel = payloadPreview.session_name || draft.agentId || 'Session Setup';
  const startFolder = draft.agentFolder || '--';
  return (
    <div
      className="scheduler-owner-setup-page scheduler-editor-card"
      data-scheduler-editor-id={draft.id}
      data-oysterun-host-scheduler-page="setup"
      data-oysterun-host-scheduler-editor-mode={draft.id === '__new__' ? 'new' : 'edit'}
      data-oysterun-host-scheduler-target-contract="session_setup_snapshot_only"
      data-oysterun-host-scheduler-setup-visual="owner_html_setup_sections_previous_page_topbar"
      data-oysterun-scheduler-renderer="react"
    >
      <div className="scheduler-setup-section-label">Title</div>
      <label className="scheduler-field scheduler-command-field scheduler-title-field">
        <input
          type="text"
          data-scheduler-field="title"
          maxLength={SCHEDULER_TITLE_MAX_LENGTH}
          placeholder={draft.id === '__new__' ? 'Name this schedule' : draft.standInTitle || 'Name this schedule'}
          value={draft.title}
          onChange={(event) => set('title', event.target.value)}
        />
      </label>

      <div className="scheduler-setup-section-label">Prompt to run</div>
      <label className="scheduler-field scheduler-command-field scheduler-prompt-field">
        <textarea
          data-scheduler-field="command_text"
          data-oysterun-scheduler-prompt-textarea="full_width"
          rows={3}
          placeholder="Run the standing scheduler task"
          value={draft.commandText}
          onChange={(event) => set('commandText', event.target.value)}
        />
      </label>

      <div className="scheduler-setup-section-label">Schedule</div>
      <div className="scheduler-rule-grid scheduler-setup-field-list">
        <div
          className="scheduler-field scheduler-command-field scheduler-frequency-field"
          data-oysterun-host-scheduler-frequency="daily_weekly_monthly_once"
        >
          <span>Schedule</span>
          <div className="scheduler-segmented-control" role="group" aria-label="Schedule frequency">
            {(['daily', 'weekly', 'monthly', 'once'] as RuleType[]).map((value) => {
              const active = draft.ruleType === value && draft.cronMode !== 'advanced';
              return (
                <button
                  key={value}
                  type="button"
                  className={active ? 'active' : ''}
                  data-scheduler-action="set-rule-type"
                  data-scheduler-rule-type={value}
                  aria-pressed={active}
                  onClick={() => setFrequency(value)}
                >
                  {value[0].toUpperCase() + value.slice(1)}
                </button>
              );
            })}
          </div>
        </div>
        <label className="scheduler-field">
          <span>Timezone</span>
          <input type="text" data-scheduler-field="timezone" value={draft.timezone} readOnly />
        </label>
        <div
          className={`scheduler-field scheduler-command-field scheduler-weekdays-field${
            draft.ruleType === 'weekly' && draft.cronMode !== 'advanced' ? '' : ' hidden'
          }`}
          data-scheduler-rule-scope="weekly"
        >
          <div className="scheduler-weekdays-header">
            <span>Weekdays</span>
            <span className="meta-text" data-scheduler-weekday-count="true">
              {draft.weekdays.length === 1
                ? '1 day selected'
                : `${draft.weekdays.length} days selected`}
            </span>
          </div>
          <div
            className="scheduler-weekday-chips"
            role="group"
            aria-label="Weekdays"
            data-scheduler-field="weekdays"
          >
            {SCHEDULER_WEEKDAY_CHIPS.map((chip) => {
              const selected = draft.weekdays.includes(chip.value);
              return (
                <button
                  key={chip.value}
                  type="button"
                  className={`scheduler-weekday-chip${selected ? ' active' : ''}`}
                  data-scheduler-weekday={chip.value}
                  data-scheduler-weekday-index={chip.index}
                  aria-pressed={selected}
                  onClick={() => onToggleWeekday(chip.value)}
                >
                  {chip.short}
                </button>
              );
            })}
          </div>
        </div>
        <label
          className={`scheduler-field${
            draft.ruleType === 'monthly' && draft.cronMode !== 'advanced' ? '' : ' hidden'
          }`}
          data-scheduler-rule-scope="monthly"
        >
          <span>Day of month</span>
          <select
            data-scheduler-field="month_day"
            value={Math.min(31, Math.max(1, Number(draft.monthDay) || 1))}
            onChange={(event) => setMonthDay(Number(event.target.value))}
          >
            {Array.from({ length: 31 }, (_, index) => (
              <option key={index + 1} value={index + 1}>
                {index + 1}
              </option>
            ))}
          </select>
        </label>
        {draft.ruleType !== 'once' && (
          <DateTimeField
            field="time"
            draft={draft}
            timezone={timezone}
            saveErrors={saveErrors}
            open={picker?.field === 'time'}
            onOpen={(field, anchor) => setPicker({ field, anchor })}
          />
        )}
        {draft.ruleType === 'once' && (
          <DateTimeField
            field="once_at"
            draft={draft}
            timezone={timezone}
            saveErrors={saveErrors}
            open={picker?.field === 'once_at'}
            onOpen={(field, anchor) => setPicker({ field, anchor })}
          />
        )}
      </div>
      {draft.ruleType !== 'once' && (
        <div
          className={`scheduler-cron-box${isCronExpanded ? ' is-expanded' : ''}${
            draft.cronMode === 'advanced'
              ? ' is-advanced'
              : draft.cronMode === 'error'
              ? ' is-error'
              : ''
          }`}
          data-oysterun-scheduler-cron-section="true"
          data-scheduler-cron-mode={draft.cronMode}
        >
          <button
            type="button"
            className="scheduler-cron-toggle"
            data-scheduler-action="toggle-cron"
            aria-expanded={isCronExpanded}
            aria-controls="scheduler-cron-body"
            onClick={() => {
              if (draft.cronMode === 'advanced' || draft.cronMode === 'error') {
                setCronExpanded(true);
                return;
              }
              setCronExpanded((open) => !open);
            }}
          >
            <span className="scheduler-cron-toggle-left">
              <OysterunChevron variant="inline" size={16} expanded={isCronExpanded} className="scheduler-cron-caret" />
              <span>Cron expression</span>
              {!isCronExpanded && (
                <code className="scheduler-cron-preview-pill" data-scheduler-cron-preview="true">
                  {draft.cronExpression.trim() || '—'}
                </code>
              )}
            </span>
            <span
              className={`scheduler-cron-badge is-${draft.cronMode}`}
              data-scheduler-cron-badge="true"
            >
              {draft.cronMode === 'error'
                ? 'Syntax error'
                : draft.cronMode === 'advanced'
                ? 'Advanced Cron'
                : `Synced with ${draft.ruleType[0].toUpperCase() + draft.ruleType.slice(1)}`}
            </span>
          </button>
          {isCronExpanded && (
            <div id="scheduler-cron-body" className="scheduler-cron-body">
              <input
                type="text"
                className={`scheduler-cron-input${draft.cronMode === 'error' ? ' is-invalid' : ''}`}
                data-scheduler-field="cron_expression"
                spellCheck={false}
                autoComplete="off"
                aria-label="Cron expression (5 fields, Host timezone)"
                placeholder="e.g. 0 9 * * 1,3,5"
                value={draft.cronExpression}
                onChange={(event) => onCronInputChange(event.target.value)}
              />
              <div className="scheduler-cron-columns" aria-label="Cron fields breakdown">
                {(['min', 'hour', 'dom', 'mon', 'dow'] as const).map((col, idx) => {
                  const token = draft.cronExpression.trim().split(/\s+/)[idx] || '—';
                  return (
                    <span key={col}>
                      {col}: {token}
                    </span>
                  );
                })}
              </div>
              {draft.cronMode === 'error' && draft.cronError && (
                <p
                  className="field-error"
                  role="alert"
                  aria-live="polite"
                  data-scheduler-cron-error="true"
                >
                  {draft.cronError}
                </p>
              )}
              {draft.cronMode === 'advanced' && (
                <div className="scheduler-cron-advanced-note" data-scheduler-cron-advanced="true">
                  <span>
                    Advanced Cron expression saved verbatim without losing precision.
                  </span>
                  <button
                    type="button"
                    className="scheduler-cron-reset-btn"
                    data-scheduler-action="reset-simple-schedule"
                    onClick={() => setDraft(syncSchedulerDraftFromSimple(draft, { ruleType: 'weekly' }))}
                  >
                    Switch to simple schedule
                  </button>
                </div>
              )}
              <p className="meta-text scheduler-cron-help">
                5 fields: min hour dom month dow ({draft.timezone}; Sun=0/7, Mon=1…Sat=6; supports
                *, , , -, /).
              </p>
            </div>
          )}
        </div>
      )}
      <DateTimeField
        field="end_at"
        draft={draft}
        timezone={timezone}
        saveErrors={saveErrors}
        open={picker?.field === 'end_at'}
        onOpen={(field, anchor) => setPicker({ field, anchor })}
      />
      <div className="scheduler-setup-section-label">Run policy</div>
      <div
        className="scheduler-timeout-control"
        data-oysterun-scheduler-run-timeout-control="finite_only"
      >
        <label className="scheduler-field">
          <span>Maximum run time</span>
          <select
            data-scheduler-field="run_timeout_preset"
            aria-describedby="scheduler-run-timeout-help scheduler-run-timeout-error"
            value={draft.runTimeoutPreset}
            onChange={(event) => set('runTimeoutPreset', event.target.value)}
          >
            {TIMEOUTS.map(([value, label]) => (
              <option key={value} value={String(value)}>
                {label}
              </option>
            ))}
            <option value="custom">Custom</option>
          </select>
        </label>
        <div
          className={`scheduler-timeout-custom${
            draft.runTimeoutPreset === 'custom' ? '' : ' hidden'
          }`}
          data-scheduler-timeout-custom="true"
        >
          <label className="scheduler-field">
            <span>Custom value</span>
            <input
              type="number"
              min={1}
              step={1}
              inputMode="numeric"
              data-scheduler-field="run_timeout_custom_value"
              aria-describedby="scheduler-run-timeout-help scheduler-run-timeout-error"
              value={draft.runTimeoutCustomValue}
              onChange={(event) => set('runTimeoutCustomValue', event.target.value)}
            />
          </label>
          <label className="scheduler-field">
            <span>Unit</span>
            <select
              data-scheduler-field="run_timeout_custom_unit"
              aria-label="Custom maximum run time unit"
              value={draft.runTimeoutCustomUnit}
              onChange={(event) => set('runTimeoutCustomUnit', event.target.value)}
            >
              <option value="minutes">Minutes</option>
              <option value="hours">Hours</option>
            </select>
          </label>
        </div>
        <p id="scheduler-run-timeout-help" className="meta-text">
          Finite duration from 1 minute through 24 hours.
        </p>
        <p
          id="scheduler-run-timeout-error"
          className={`field-error${timeoutError ? '' : ' hidden'}`}
          role="alert"
          aria-live="polite"
        >
          {timeoutError}
        </p>
      </div>
      <div className="scheduler-preview" data-oysterun-host-scheduler-preview="owner_setup">
        <strong>{preview.summary}</strong>
        <span>
          Next run ({draft.timezone}): {preview.next}
        </span>
        {preview.nextRuns.length > 1 && (
          <ul className="scheduler-preview-runs" data-scheduler-preview-runs="true">
            {preview.nextRuns.map((runLabel, index) => (
              <li key={`${runLabel}-${index}`}>
                {runLabel} ({draft.timezone})
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="scheduler-setup-section-label">Session Setup</div>
      <div className="scheduler-setup-actions" data-oysterun-scheduler-setup-actions="copy_create">
        <button
          className="btn-soft"
          type="button"
          data-scheduler-action="open-copy-setup"
          data-oysterun-scheduler-copy-setup-entry="true"
          onClick={() => {
            setCopyOpen(true);
            onOpenCopy();
          }}
        >
          Copy from session
        </button>
        <button
          className="btn-soft"
          type="button"
          data-scheduler-action="create-new-setup"
          data-oysterun-scheduler-create-new-setup-entry="true"
          onClick={() => {
            // beta.32 createNewSchedulerSetup.
            const baseDraft: Draft = {
              ...draft,
              agentId: '',
              provider: '',
              model: '',
              agentFolder: '',
              permissionMode: '',
              sessionSetupPayload: null,
            };
            setCopyOpen(false);
            onOpenCopy();
            onEnterSetup({
              // Back restores the Scheduler form exactly; only the snapshot that seeds the new
              // Session Setup clears the previous setup fields.
              returnDraft: draft,
              returnMode: 'create',
              setupDraft: baseDraft,
              copySource: null,
              banner: 'Create new setup selected.',
            });
          }}
        >
          Create new
        </button>
      </div>
      {copyOpen && (
        <div
          id="scheduler-copy-picker"
          className="scheduler-copy-picker"
          data-oysterun-scheduler-copy-picker="existing_session_list_select_no_search"
        >
          <div className="scheduler-copy-picker-head">
            <strong>Copy setup from existing session</strong>
            <button
              className="icon-btn scheduler-copy-close-btn"
              type="button"
              aria-label="Close copy setup"
              title="Close"
              data-scheduler-action="close-copy-setup"
              onClick={() => setCopyOpen(false)}
            >
              ×
            </button>
          </div>
          <div
            className="scheduler-copy-source-list"
            data-oysterun-scheduler-copy-source-ui="sessions_page_style_no_search"
            data-oysterun-scheduler-copy-row-click="direct_session_setup"
            data-oysterun-scheduler-copy-source-list="true"
          >
            {copySources.length ? (
              copySources.map((source) => (
                <button
                  className="collection-row scheduler-copy-source-row"
                  type="button"
                  key={source.key}
                  data-scheduler-action="select-copy-source"
                  data-scheduler-copy-key={source.key}
                  data-oysterun-scheduler-copy-source-kind={source.kind}
                  data-oysterun-scheduler-copy-row-direct-session-setup="true"
                  onClick={() => applyCopySource(source)}
                >
                  <span className="collection-row-main scheduler-copy-row-main">
                    <span
                      className={`collection-row-avatar scheduler-copy-row-avatar ${
                        source.kind === 'live' ? '' : 'runtime-matrix'
                      }`}
                      aria-hidden="true"
                    >
                      {String(source.label || source.id || 'S')
                        .slice(0, 1)
                        .toUpperCase()}
                    </span>
                    <span className="collection-row-copy scheduler-copy-row-copy">
                      <span className="collection-row-title-line scheduler-copy-row-title-line">
                        <strong>{source.label}</strong>
                        <span>{source.kind === 'live' ? 'Live' : 'Saved'}</span>
                      </span>
                      <span className="collection-row-preview scheduler-copy-row-preview">
                        {source.meta.replace(/^(Live|Saved)\s*·\s*/, '') || source.meta}
                      </span>
                      <span className="collection-row-details scheduler-copy-row-details">
                        <span>{sessionChip(source.id)}</span>
                      </span>
                    </span>
                  </span>
                </button>
              ))
            ) : (
              <div className="empty-state">No sessions available to copy.</div>
            )}
          </div>
        </div>
      )}
      <div
        className="scheduler-setup-preview-card"
        data-oysterun-scheduler-setup-preview="session_setup_payload"
        data-oysterun-scheduler-setup-preview-contract="provider_model_effort_permission_start_folder_no_runtime_ids"
        data-oysterun-scheduler-setup-preview-rows="provider_effort_permission_start_folder"
      >
        <div className="scheduler-setup-preview-head">
          <div className="scheduler-setup-preview-title">
            <span className="scheduler-setup-preview-avatar" aria-hidden="true">
              {setupLabel.slice(0, 1).toUpperCase() || 'S'}
            </span>
            <strong>{setupLabel}</strong>
          </div>
          <button
            className="icon-btn scheduler-setup-preview-edit"
            type="button"
            title="Edit setup"
            aria-label="Edit setup"
            data-scheduler-action="edit-setup"
            onClick={() => {
              // beta.32 editHostSchedulerSetupSnapshot.
              setCopyOpen(false);
              onEnterSetup({
                returnDraft: draft,
                returnMode: draft.id === '__new__' ? 'setup' : 'edit',
                setupDraft: draft,
                copySource: null,
                banner: '',
              });
            }}
          >
            <ActionIcon name="edit" />
          </button>
        </div>
        <div className="scheduler-setup-preview-row">
          <span>Provider</span>
          <strong>
            {providerId ? PROVIDER_LABELS[providerId] || providerId : 'Provider'} ·{' '}
            {draft.model || payloadPreview.model || '--'}
          </strong>
        </div>
        <div className="scheduler-setup-preview-row">
          <span>Effort</span>
          <strong>{payloadPreview.reasoning_effort || '--'}</strong>
        </div>
        <div className="scheduler-setup-preview-row">
          <span>Permission</span>
          <strong>
            {draft.permissionMode ||
              payloadPreview.permission_mode ||
              payloadPreview.approval_policy ||
              '--'}
          </strong>
        </div>
        <div className="scheduler-setup-preview-row">
          <span>Start Folder</span>
          {/* P765: the whole path; when it does not fit, the start is cut so the last folder stays visible. */}
          <strong className="scheduler-setup-preview-path" title={startFolder}>
            <bdi>{startFolder}</bdi>
          </strong>
        </div>
      </div>
      {modelWarning && <p className="field-error" role="alert">{modelWarning}</p>}
      <div className="scheduler-editor-actions">
        <button
          className="btn-primary"
          type="button"
          data-scheduler-action="save"
          data-scheduler-id={draft.id}
          onClick={onSave}
        >
          Save schedule
        </button>
      </div>
      {picker && (
        <DateTimePicker
          picker={picker}
          draft={draft}
          timezone={timezone}
          onCommit={(value) => commitPicker(picker.field, value)}
          onClose={closePicker}
        />
      )}
    </div>
  );
}

function Runs({
  scheduleId,
  row,
  rows,
  loading,
  timezone,
  open,
}: {
  scheduleId: string;
  row?: Json;
  rows: Json[];
  loading: boolean;
  timezone: string;
  open: (run: Json) => void;
}) {
  const title = row ? scheduleLabel(row, timezone) : sessionChip(scheduleId);
  return (
    <div
      className="scheduler-owner-list-page scheduler-run-list-page"
      data-oysterun-host-scheduler-page="runs"
      data-oysterun-host-scheduler-runs-page="true"
      data-oysterun-scheduler-renderer="react"
    >
      <div className="scheduler-list-head">
        <strong>RUNS</strong>
        <span className="meta-text">
          {title} · Maximum run time:{' '}
          {timeoutLabel(row?.run_timeout_seconds, row?.run_timeout_source)}
        </span>
      </div>
      <p className="meta-text">
        End time: {row?.end_at ? formatRunTimestamp(row.end_at) : 'None'}
        {row?.status === 'expired' ? ' · Ended (end time reached)' : ''}
      </p>
      <div className="scheduler-run-list">
        {loading ? (
          <div className="empty-state">Loading Scheduler runs...</div>
        ) : !rows.length ? (
          <div className="empty-state">No runs recorded yet.</div>
        ) : (
          rows.map((run) => (
            <button
              className="scheduler-run-row"
              type="button"
              key={run.id}
              data-scheduler-action="view-run-log"
              data-scheduler-id={scheduleId}
              data-scheduler-run-id={run.id}
              disabled={!run.has_log}
              onClick={() => open(run)}
            >
              <span className="scheduler-run-row-main">
                <span className="scheduler-run-row-title">
                  <RunChip value={run.outcome || run.status} />
                  {running(run.status) && <Running />}
                  <strong>{triggerLabel(run.trigger_type)}</strong>
                </span>
                <span className="scheduler-run-row-summary">
                  {run.error_summary || run.log_summary || 'No run summary'}
                </span>
                <span className="scheduler-run-row-meta">
                  {[
                    formatRunTimestamp(run.completed_at || run.started_at || run.claimed_at || ''),
                    formatDuration(run.duration_ms),
                    Number.isInteger(run.exit_code) ? `exit ${run.exit_code}` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
              <span className="scheduler-run-row-open">{run.has_log ? 'Log' : 'No log'}</span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}

function RunLog({
  runId,
  run,
  log,
  loading,
}: {
  runId: string;
  run?: Json;
  log: Json | null;
  loading: boolean;
}) {
  const trigger = run?.trigger_type || log?.trigger_type;
  return (
    <div
      className="scheduler-owner-list-page scheduler-run-log-page"
      data-oysterun-host-scheduler-page="run-log"
      data-oysterun-host-scheduler-run-log={runId}
      data-oysterun-host-scheduler-run-log-owner="raw_log_dashboard_auth_only"
      data-oysterun-scheduler-renderer="react"
    >
      <div className="scheduler-list-head">
        <strong>{trigger ? triggerLabel(trigger) : 'Run log'}</strong>
        <span className="meta-text">{sessionChip(runId)}</span>
      </div>
      {loading ? (
        <div className="empty-state">Loading run log...</div>
      ) : !log ? (
        <div className="empty-state">Run log is unavailable.</div>
      ) : (
        <>
          <div className="scheduler-run-log-summary">
            <RunChip value={log.outcome || run?.outcome || run?.status} />
            <span>
              {[
                formatRunTimestamp(log.completed_at || log.started_at || log.claimed_at),
                formatDuration(log.duration_ms),
                `Maximum ${timeoutLabel(
                  log.run_timeout_seconds || run?.run_timeout_seconds,
                  log.run_timeout_source || run?.run_timeout_source
                )}`,
                Number.isInteger(log.exit_code) ? `exit ${log.exit_code}` : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
          <section className="scheduler-run-log-block">
            <div className="scheduler-run-log-head">
              <strong>stdout</strong>
              {log.stdout_truncated && (
                <span className="scheduler-run-log-truncated">truncated</span>
              )}
            </div>
            <pre>{log.stdout || '(empty)'}</pre>
          </section>
          <section className="scheduler-run-log-block">
            <div className="scheduler-run-log-head">
              <strong>stderr</strong>
              {log.stderr_truncated && (
                <span className="scheduler-run-log-truncated">truncated</span>
              )}
            </div>
            <pre>{log.stderr || '(empty)'}</pre>
          </section>
        </>
      )}
    </div>
  );
}

function formatRegistrationIssues(issues: unknown) {
  if (!Array.isArray(issues) || !issues.length) return '';
  return issues
    .filter((issue: Json) => issue?.code === 'project_id_collision')
    .map((issue: Json) => {
      const projectId = String(issue.project_id || '').trim() || 'unknown';
      const folders = Array.isArray(issue.folders)
        ? issue.folders.map((folder: unknown) => String(folder || '').trim()).filter(Boolean)
        : [];
      const folderText = folders.length
        ? `\n${folders.map((f: string) => `- ${f}`).join('\n')}`
        : '';
      return `Project registration conflict: multiple Browser Root folders resolve to ${projectId}.${folderText}\nRename one folder to create a unique project ID.`;
    })
    .join('\n\n');
}

/** React owns Scheduler state, requests, forms, polling, actions, and subpage navigation. */
export function SchedulerSurface() {
  const location = useLocation(),
    navigate = useNavigate();
  const timezone = useMemo(() => readOysterunHostTimezone(), []);
  const params = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const scheduleId = params.get('schedule_id') || '',
    runId = params.get('run_id') || '';
  const view = params.get('view') || '',
    mode = params.get('mode') || '';
  const page: Page =
    view === 'log' && scheduleId && runId
      ? 'log'
      : view === 'runs' && scheduleId
      ? 'runs'
      : !view && (scheduleId || mode === 'new')
      ? 'editor'
      : 'list';
  const [rows, setRows] = useState<Json[]>([]),
    [runs, setRuns] = useState<Json[]>([]);
  const [registrationIssues, setRegistrationIssues] = useState<Json[]>([]);
  // beta.32 hostSchedulerState.draftPrefill: Use Setup returns from Session Setup with the
  // Scheduler draft in the navigation state of the editor entry.
  const routeState = location.state as {
    selectedSchedule?: Json;
    schedulerDraft?: Draft;
    schedulerDraftBase?: Draft | null;
    schedulerDuplicate?: boolean;
  } | null;
  const routeDraft = page === 'editor' ? routeState?.schedulerDraft || null : null;
  const [log, setLog] = useState<Json | null>(null),
    [draft, setDraftState] = useState<Draft>(() => routeDraft || createDraft(null, timezone));
  const [draftTouched, setDraftTouched] = useState(Boolean(routeDraft));
  // The edited schedule as the editor showed it before the first change (P506 G7).
  const draftBaseRef = useRef<Draft | null>(routeDraft ? routeState?.schedulerDraftBase ?? null : null);
  const [duplicate, setDuplicate] = useState(
    Boolean(routeDraft) && routeState?.schedulerDuplicate === true
  );
  const [loaded, setLoaded] = useState(false),
    [loading, setLoading] = useState(true),
    [saving, setSaving] = useState(false),
    [refreshing, setRefreshing] = useState(false);
  const [runsLoading, setRunsLoading] = useState(false),
    [logLoading, setLogLoading] = useState(false);
  const [togglingId, setTogglingId] = useState(''),
    [testingId, setTestingId] = useState(''),
    [menu, setMenu] = useState<MenuState | null>(null),
    [deleteConfirm, setDeleteConfirm] = useState<{ id: string; label: string; identity?: string } | null>(null),
    [deletingId, setDeletingId] = useState(''),
    [error, setError] = useState(''),
    [status, setStatus] = useState('');
  const [saveErrors, setSaveErrors] = useState<SaveErrors>({});
  const [timeoutError, setTimeoutError] = useState('');
  const refreshGeneration = useRef(0);
  const saveValidationNotice = useRef<{ key: string; message: string } | null>(null);
  const listUrl = '/app/scheduler';
  const setDraft = useCallback((next: Draft) => {
    setDraftState(next);
    setDraftTouched(true);
  }, []);
  // P607: model display names for the card's model tag (the Chat header's catalog).
  const [modelCatalog, setModelCatalog] = useState<SchedulerModelCatalog>({});
  useEffect(() => {
    let cancelled = false;
    requestOysterunSessionSurface<{ providers?: Array<{ id?: string; models?: OysterunModelCatalogEntry[] }> }>(
      '/providers',
      { method: 'GET' }
    )
      .then((data) => {
        if (cancelled) return;
        const next: SchedulerModelCatalog = {};
        for (const provider of data?.providers || []) {
          if (provider?.id && Array.isArray(provider.models)) next[provider.id] = provider.models;
        }
        setModelCatalog(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  const lastBgListErrorRef = useRef('');
  const lastBgRunsErrorRef = useRef<Map<string, string>>(new Map());
  const runsRequestGeneration = useRef(0);
  const loadRows = useCallback(
    async (refreshBrowserRoot = false, options: { background?: boolean } = {}) => {
      const generation = refreshGeneration.current;
      const isBg = options.background === true;
      setLoading(true);
      if (!isBg) {
        setError('');
        setStatus('');
      }
      try {
        const data = await hostApi(
          'GET',
          `/scheduler/schedules${refreshBrowserRoot ? '?refresh_browser_root=1' : ''}`
        );
        // A refresh started or ended during this reload; keep its result.
        if (refreshGeneration.current !== generation) return;
        setRows(Array.isArray(data.schedules) ? data.schedules : []);
        setRegistrationIssues(
          Array.isArray(data.project_registration_issues) ? data.project_registration_issues : []
        );
        setLoaded(true);
        lastBgListErrorRef.current = '';
      } catch (reason) {
        if (refreshGeneration.current !== generation) return;
        const msg = messageOf(reason);
        if (isBg) {
          if (lastBgListErrorRef.current === msg) return;
          lastBgListErrorRef.current = msg;
        } else {
          lastBgListErrorRef.current = '';
        }
        setError(msg);
      } finally {
        setLoading(false);
      }
    },
    []
  );
  const refresh = useCallback(async () => {
    if (refreshing) return;
    refreshGeneration.current += 1;
    setRefreshing(true);
    setError('');
    setStatus('Refreshing schedules...');
    try {
      const data = await hostApi('POST', '/scheduler/schedules/refresh-browser-root', {});
      const count = Number(data.project_count || 0);
      const corrected = Number(data.timezone_correction_count || 0);
      const plural = count === 1 ? '' : 's';
      setRows(Array.isArray(data.schedules) ? data.schedules : []);
      setRegistrationIssues(
        Array.isArray(data.project_registration_issues) ? data.project_registration_issues : []
      );
      setLoaded(true);
      const tzSuffix = timezone ? ` to ${timezone}` : '';
      setStatus(
        corrected > 0
          ? `Schedules refreshed (${count} project${plural}). Updated ${corrected} schedule time zone${
              corrected === 1 ? '' : 's'
            }${tzSuffix}.`
          : `Schedules refreshed (${count} project${plural}).`
      );
    } catch (reason) {
      setError(messageOf(reason));
      setStatus('');
    } finally {
      refreshGeneration.current += 1;
      setRefreshing(false);
    }
  }, [refreshing, timezone]);
  useEffect(() => void loadRows(true), [loadRows]);
  // P506 G7: back in the foreground, connection restored, or a schedule changed
  // anywhere: the list is read again (an editor with changes keeps them).
  useOysterunSettingsResync('scheduler', () => {
    void loadRows();
  });
  useEffect(() => {
    if (!routeDraft) return;
    setDraftState(routeDraft);
    draftBaseRef.current = routeState?.schedulerDraftBase ?? null;
    setDraftTouched(true);
    setDuplicate(routeState?.schedulerDuplicate === true);
    // Adopt the state once per history entry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);
  // beta.32 enterSharedSessionSetupSchedulerModeFromDraft: Session Setup opens in Scheduler mode.
  const enterSetup = (handoff: SchedulerSetupHandoff) => {
    setError('');
    setStatus('');
    navigate('/app/session-setup', { state: { oysterunSchedulerSetup: { ...handoff, returnDraftBase: draftBaseRef.current } } });
  };
  // beta.32 openSchedulerSetupCopyPicker keeps the current draft (draftPrefill) for a return.
  const keepDraftForReturn = () =>
    navigate(`${location.pathname}${location.search}`, {
      replace: true,
      state: { schedulerDraft: draft, schedulerDraftBase: draftBaseRef.current, schedulerDuplicate: duplicate },
    });
  // The editor shows the selected row (or a new draft) until the user changes it.
  useEffect(() => {
    if (page !== 'editor') {
      setDraftTouched(false);
      setDuplicate(false);
      setSaveErrors({});
      setTimeoutError('');
      return;
    }
    if (draftTouched) return;
    const current = rows.find((item) => item.id === scheduleId);
    const selected = routeState?.selectedSchedule;
    const row = selected && selected.selection_identity !== current?.selection_identity ? selected : current;
    const shown = row ? createDraft(row, timezone) : createDraft(null, timezone);
    draftBaseRef.current = row ? shown : null;
    setDraftState(shown);
  }, [draftTouched, page, rows, scheduleId, timezone, routeState?.selectedSchedule]);
  const loadRuns = useCallback(
    async (options: { background?: boolean } = {}) => {
      if (!scheduleId) return;
      const isBg = options.background === true;
      const requestId = ++runsRequestGeneration.current;
      const requestedScheduleId = scheduleId;
      setRunsLoading(true);
      if (!isBg) {
        setError('');
        setStatus('');
      }
      try {
        const data = await hostApi(
          'GET',
          `/scheduler/schedules/${encodeURIComponent(requestedScheduleId)}/runs?limit=25`
        );
        if (runsRequestGeneration.current !== requestId) return;
        setRuns(Array.isArray(data.runs) ? data.runs : []);
        lastBgRunsErrorRef.current.delete(requestedScheduleId);
      } catch (reason) {
        if (runsRequestGeneration.current !== requestId) return;
        const msg = messageOf(reason);
        if (isBg) {
          if (lastBgRunsErrorRef.current.get(requestedScheduleId) === msg) return;
          lastBgRunsErrorRef.current.set(requestedScheduleId, msg);
        } else {
          lastBgRunsErrorRef.current.delete(requestedScheduleId);
        }
        setError(msg);
      } finally {
        if (runsRequestGeneration.current === requestId) setRunsLoading(false);
      }
    },
    [scheduleId]
  );
  useEffect(() => {
    if (!scheduleId || !['runs', 'log'].includes(page)) return;
    void loadRuns();
  }, [loadRuns, page, scheduleId]);
  useEffect(() => {
    if (page !== 'log' || !scheduleId || !runId) return;
    setLogLoading(true);
    setError('');
    setStatus('');
    void hostApi(
      'GET',
      `/scheduler/schedules/${encodeURIComponent(scheduleId)}/runs/${encodeURIComponent(runId)}/log`
    )
      .then((data) => setLog(data.log || null))
      .catch((reason) => setError(messageOf(reason)))
      .finally(() => setLogLoading(false));
  }, [page, runId, scheduleId]);
  // beta.32 syncHostSchedulerAutoRefresh: list and runs pages reload every 10 s (2 s while a row runs).
  useEffect(() => {
    if (!['list', 'runs'].includes(page) || loading || runsLoading) return undefined;
    const hasRunning = rows.some(
      (row) =>
        running(row.last_status) ||
        (Array.isArray(row.run_history) ? row.run_history : []).some((run: Json) =>
          running(run?.status)
        )
    );
    const timer = window.setTimeout(
      async () => {
        if (document.visibilityState !== 'visible') return;
        await loadRows(false, { background: true });
        if (page === 'runs') await loadRuns({ background: true });
      },
      hasRunning || testingId ? 2000 : 10000
    );
    return () => window.clearTimeout(timer);
  }, [loadRows, loadRuns, loading, page, rows, runsLoading, testingId]);
  const savePayload = useCallback(
    (draft: Draft) =>
      draft.id === '__new__'
        ? payload(draft, timezone)
        : changedPayload(draft, draftBaseRef.current, timezone),
    [timezone]
  );
  // P580: once the draft passes the save check whose notice is shown (for example after Use Setup
  // supplied the Agent ID), that notice goes; another check failing does not clear it. A refusal by
  // the Host stays until the next Save.
  useEffect(() => {
    if (page !== 'editor') return;
    const shown = shownSchedulerSaveValidationNotice();
    if (!shown || shown.source !== 'form') return;
    if (saveCheckProblems(draft, timezone).includes(shown.message)) return;
    clearSchedulerSaveValidationNotice();
    saveValidationNotice.current = null;
    setError((current) => (current === shown.message ? '' : current));
  }, [draft, page, timezone]);
  // P580: a refused save is a save notice too, so the next refusal replaces it and a successful
  // save clears it.
  const showHostRefusal = (message: string) => {
    const key = showSchedulerSaveValidationNotice(message, 'host');
    saveValidationNotice.current = { key, message };
    setError(message);
  };
  const editedRow = page === 'editor' ? rows.find((row) => row.id === draft.id) : undefined;
  const modelReason = unavailableModelReason(editedRow);
  const original = draftBaseRef.current;
  const modelWarning = modelReason && original && original.model === draft.model && original.provider === draft.provider
    ? `${modelReason}. Choose an available model with Edit setup before saving.`
    : '';
  const save = useCallback(async () => {
    if (modelWarning) {
      showHostRefusal(modelWarning);
      return;
    }
    setTimeoutError(timeoutValid(timeoutSeconds(draft)) ? '' : TIMEOUT_ERROR);
    let body: Json;
    try {
      body = savePayload(draft);
    } catch (reason) {
      const message = messageOf(reason);
      const key = showSchedulerSaveValidationNotice(message);
      saveValidationNotice.current = { key, message };
      setError(message);
      return;
    }
    // P538: the form passed its own checks, so an earlier validation notice no longer applies.
    clearSchedulerSaveValidationNotice();
    saveValidationNotice.current = null;
    if (draft.id !== '__new__' && Object.keys(body).length === 0) {
      navigate(listUrl, { replace: true });
      saveValidationNotice.current = null;
      showSchedulerSaveSuccess('Saved.');
      return;
    }
    setSaving(true);
    setError('');
    setStatus('');
    setSaveErrors({});
    try {
      await hostApi(
        draft.id === '__new__' ? 'POST' : 'PATCH',
        draft.id === '__new__'
          ? '/scheduler/schedules'
          : selectedSchedulePath(draft.id, draft.selectionIdentity),
        body
      );
      const savedStatus = draft.id === '__new__' ? 'Schedule created.' : 'Saved.';
      navigate(listUrl, { replace: true });
      await loadRows();
      saveValidationNotice.current = null;
      showSchedulerSaveSuccess(savedStatus);
    } catch (reason) {
      const message = messageOf(reason);
      // P404: an End time or Once at rejection is explained under that row.
      const fieldError = dt.dateTimeFieldForHostError(message, draft.ruleType);
      const rejected = fieldError
        ? fieldError.field === 'end_at'
          ? draft.endAt
          : draft.onceAt
        : '';
      if (fieldError && rejected) {
        setSaveErrors({ [fieldError.field]: { value: rejected, problem: fieldError.problem } });
        // The row shows the reason only while it still holds the rejected value.
        const check = checkDateTime(fieldError.field as PickerField, rejected, draft, timezone);
        if (!check.problem) showHostRefusal(message);
      } else {
        showHostRefusal(message);
      }
    } finally {
      setSaving(false);
    }
  }, [draft, loadRows, navigate, savePayload, modelWarning, timezone]);
  const toggle = async (row: Json) => {
    setTogglingId(row.id);
    setError('');
    setStatus('');
    try {
      await hostApi(
        'PATCH',
        selectedSchedulePath(row.id, row.selection_identity),
        // P506 G7: the switch changes only "enabled".
        { enabled: row.enabled !== true }
      );
      await loadRows();
      setStatus(`Schedule ${row.enabled !== true ? 'enabled' : 'disabled'}.`);
    } catch (reason) {
      const message = messageOf(reason);
      const modelReason = unavailableModelReason(row);
      setError(!row.enabled && modelReason && message.includes(modelReason)
        ? `Can't turn on: ${message}. Choose an available model in Edit.`
        : message);
    } finally {
      setTogglingId('');
    }
  };
  const confirmDelete = async (id: string, identity?: string) => {
    setDeletingId(id);
    setError('');
    setStatus('');
    try {
      await hostApi('DELETE', selectedSchedulePath(id, identity));
      setDeleteConfirm(null);
      await loadRows();
      setStatus('Schedule deleted.');
    } catch (reason) {
      setDeleteConfirm(null);
      setError(messageOf(reason));
    } finally {
      setDeletingId('');
    }
  };
  const action = async (name: string, row: Json) => {
    if (name === 'edit') {
      setError('');
      return navigate(`${listUrl}?schedule_id=${encodeURIComponent(row.id)}`, { replace: true, state: { selectedSchedule: row } });
    }
    if (name === 'runs')
      return navigate(`${listUrl}?schedule_id=${encodeURIComponent(row.id)}&view=runs`);
    if (name === 'duplicate') {
      // beta.32 duplicateHostSchedulerRow / getHostSchedulerSourceSetupSnapshot.
      const target = row.editable_target_binding || row.target_binding || {};
      const source = createDraft(row, timezone);
      if (
        !['setup_snapshot', 'session_setup_record'].includes(target.kind) ||
        (!source.provider && !source.model && !source.agentFolder && !source.agentId)
      ) {
        setError("This schedule can't be duplicated because its original setup details are missing.");
        return undefined;
      }
      const duplicateDraft: Draft = {
        ...source,
        id: '__new__',
        enabled: true,
        savedEndAt: '',
        scheduleStatus: '',
        startAt: '',
      };
      enterSetup({
        returnDraft: duplicateDraft,
        returnMode: 'duplicate',
        setupDraft: duplicateDraft,
        copySource: null,
        banner: 'Duplicated setup loaded. Use Setup returns to an unsaved Scheduler draft.',
      });
      return undefined;
    }
    if (name === 'delete') {
      setError('');
      setStatus('');
      // P764: name the schedule by its card title (an untitled schedule's stand-in), not its prompt.
      setDeleteConfirm({ id: row.id, label: row.display_title || row.id, identity: row.selection_identity });
      return undefined;
    }
    if (name === 'test-run') {
      if (testingId === row.id) return undefined;
      setTestingId(row.id);
      setError('');
      setStatus('');
      try {
        const result = await hostApi(
          'POST',
          `/scheduler/schedules/${encodeURIComponent(row.id)}/test-run`
        );
        const rawRunStatus = String(result?.run?.status || result?.status || '').trim();
        const normalizedRunStatus = rawRunStatus.toLowerCase();
        await loadRows();
        const isKnownHealthyStatus = [
          'complete',
          'completed',
          'succeeded',
          'success',
          'running',
          'queued',
          'pending',
        ].includes(normalizedRunStatus);
        if (
          !normalizedRunStatus ||
          !isKnownHealthyStatus ||
          normalizedRunStatus === 'failed' ||
          normalizedRunStatus === 'error' ||
          normalizedRunStatus === 'timed_out' ||
          normalizedRunStatus === 'test_run_failed' ||
          normalizedRunStatus === 'test_run_timed_out'
        ) {
          setError('Test run failed. Open Runs to see details.');
        } else {
          setStatus(`Test run ${rawRunStatus}.`);
        }
      } catch (reason) {
        setError(messageOf(reason));
      } finally {
        setTestingId('');
      }
    }
    return undefined;
  };
  const selected = rows.find((row) => row.id === scheduleId);
  const backPath =
    page === 'log' ? `${listUrl}?schedule_id=${encodeURIComponent(scheduleId)}&view=runs` : listUrl;
  const title =
    page === 'log'
      ? 'Run Log'
      : page === 'runs'
      ? 'Schedule Runs'
      : page === 'editor'
      ? duplicate
        ? 'Duplicate Schedule'
        : draft.id && draft.id !== '__new__'
        ? 'Edit Schedule'
        : 'New Schedule'
      : 'Scheduler';
  const subtitle =
    page === 'log'
      ? 'Raw provider stdout and stderr for this Scheduler run.'
      : page === 'runs'
      ? 'Recent manual test and scheduled run outcomes.'
      : '';
  const issuesText = formatRegistrationIssues(registrationIssues);
  const registrationIssueKey = issuesText ? `scheduler-project-registration:${issuesText}` : '';
  const previousRegistrationIssueKey = useRef('');
  useEffect(() => {
    if (error && error !== saveValidationNotice.current?.message)
      showOysterunShellNotice(error, { error: true });
  }, [error]);
  useEffect(() => {
    if (status && status !== 'Refreshing schedules...') showOysterunShellNotice(status);
  }, [status]);
  useEffect(() => {
    const previous = previousRegistrationIssueKey.current;
    if (previous && previous !== registrationIssueKey) resolveOysterunShellNotice(previous);
    previousRegistrationIssueKey.current = registrationIssueKey;
    if (registrationIssueKey) {
      showOysterunShellNotice(issuesText, {
        error: true,
        dedupeKey: registrationIssueKey,
        suppressAfterDismiss: true,
      });
    }
  }, [issuesText, registrationIssueKey]);
  const topbarActions =
    page === 'list' ? (
      <>
        <button
          className="scheduler-new-icon-btn topbar-scheduler-refresh"
          id="topbar-scheduler-refresh-btn"
          type="button"
          aria-label="Refresh schedules"
          title="Refresh schedules"
          data-scheduler-action="refresh-browser-root"
          disabled={refreshing || (loading && !loaded)}
          onClick={() => void refresh()}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path fill="currentColor" stroke="none" d={REFRESH_ICON_PATH} />
          </svg>
        </button>
        <button
          className="scheduler-new-icon-btn topbar-scheduler-new"
          id="topbar-scheduler-new-btn"
          type="button"
          aria-label="New schedule"
          title="New schedule"
          data-scheduler-action="new"
          onClick={() => {
            setError('');
            setStatus('');
            navigate(`${listUrl}?mode=new`);
          }}
        >
          +
        </button>
      </>
    ) : page === 'editor' ? (
      <button
        className="topbar-scheduler-save"
        id="topbar-scheduler-save-btn"
        type="button"
        aria-label="Save schedule"
        title="Save schedule"
        data-scheduler-action="save"
        data-scheduler-id={draft.id}
        disabled={saving}
        onClick={() => void save()}
      >
        {saving ? 'Saving...' : 'Save'}
      </button>
    ) : null;
  return (
    <SharedHostFrame
      title={title}
      subtitle={subtitle}
      backPath={backPath}
      onBack={() => navigate(backPath, { replace: true })}
      root={page === 'list'}
      rootTopbarMode={page === 'list' ? 'scheduler' : 'scheduler-setup'}
      screen="scheduler"
      topbarActions={topbarActions}
    >
      <section
        id="scheduler-view"
        className={`view view-page-scroll${
          location.pathname === '/app/scheduler' ? ' active' : ''
        }`}
        data-oysterun-host-scheduler-ui="react"
      >
        <div className="page-screen scheduler-screen">
          <section className="panel page-form-panel scheduler-panel">
            <div
              id="scheduler-page-root"
              data-oysterun-host-scheduler-two-page-root="true"
              data-oysterun-scheduler-renderer="react"
            >
              {page === 'list' && (
                <ScheduleList
                  modelCatalog={modelCatalog}
                  rows={rows}
                  loaded={loaded}
                  loading={loading}
                  timezone={timezone}
                  togglingId={togglingId}
                  testingId={testingId}
                  menu={menu}
                  onMenu={setMenu}
                  onToggle={(row) => void toggle(row)}
                  onAction={(name, row) => void action(name, row)}
                />
              )}
              {page === 'editor' && (
                <Editor
                  draft={draft}
                  setDraft={setDraft}
                  timezone={timezone}
                  saveErrors={saveErrors}
                  setSaveErrors={setSaveErrors}
                  modelWarning={modelWarning}
                  timeoutError={timeoutError}
                  onSave={() => void save()}
                  onOpenCopy={keepDraftForReturn}
                  onEnterSetup={enterSetup}
                />
              )}
              {page === 'runs' && (
                <Runs
                  scheduleId={scheduleId}
                  row={selected}
                  rows={runs}
                  loading={runsLoading}
                  timezone={timezone}
                  open={(run) =>
                    navigate(
                      `${listUrl}?schedule_id=${encodeURIComponent(
                        scheduleId
                      )}&view=log&run_id=${encodeURIComponent(run.id)}`
                    )
                  }
                />
              )}
              {page === 'log' && (
                <RunLog
                  runId={runId}
                  run={runs.find((entry) => entry.id === runId)}
                  log={log}
                  loading={logLoading}
                />
              )}
            </div>
          </section>
        </div>
      </section>
      {deleteConfirm && (
        <OysterunOverlay
          open
          title="Delete Host schedule?"
          labelledBy="host-scheduler-delete-confirm-title"
          testId="host-scheduler-delete-confirm"
          actions={[
            {
              label: deletingId === deleteConfirm.id ? 'Deleting...' : 'Delete schedule',
              kind: 'danger',
              disabled: deletingId === deleteConfirm.id,
              buttonProps: {
                'data-scheduler-confirm-action': 'confirm-delete',
                'data-scheduler-id': deleteConfirm.id,
              },
              onClick: () => void confirmDelete(deleteConfirm.id, deleteConfirm.identity),
            },
            {
              label: 'Cancel',
              buttonProps: { 'data-scheduler-confirm-action': 'cancel-delete' },
              onClick: () => {
                setDeleteConfirm(null);
                setDeletingId('');
              },
            },
          ]}
        >
          <p
            className="login-copy"
            data-oysterun-host-scheduler-delete-confirm="open"
            data-scheduler-delete-confirm-id={deleteConfirm.id}
          >
            This removes the Host-owned schedule for <strong>{deleteConfirm.label}</strong>. The
            target session is not deleted.
          </p>
        </OysterunOverlay>
      )}
    </SharedHostFrame>
  );
}
