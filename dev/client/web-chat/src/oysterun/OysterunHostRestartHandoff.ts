import { useEffect, useRef, useState } from 'react';

import { oysterunHostPageErrorText, requestOysterunSessionSurface } from './OysterunHostClient';
import {
  enterOysterunHostRestartGate,
  expireOysterunHostSession,
  isOysterunHostRequestSignInRejected,
} from './OysterunHostAuthBoundary';
import { claimOysterunLifecycleResultForOverlay, readOysterunLifecycleResult, type OysterunLifecycleResult } from './OysterunLifecycleResult';
import { showOysterunShellNotice } from './OysterunShellNotice';

// R1027-OW15 (Owner decision A): the v1.6.0-beta.32 Host restart handoff,
// shared by Host Preferences "Update & Restart", "Install Beta & Restart" and
// "Restart Host".
// beta.32 dev/client/web/src/index.template.html:
//   normalizeHostRestartHandoff / startHostRestartHandoff     7051-7151
//   followOysterunUpdateAfterUnansweredConfirm              31091-31201
//   confirmOysterunUpdateRestart                            31203-31338
//   restartHostFromPreferences                              30685-30742
//   runOysterunBetaUpdate / showOysterunUpdateConfirmFailure 31024-31060, 31101-31114
//   renderHostPreferences restart/update handoff copy        30004-30023, 30196-30396
// The restart sign-in gate itself belongs to OysterunHostAuthBoundary; this
// controller only signals it (enterRestartGate) after the countdown, on a
// 401/403 while following the operation, or after sustained unreachability.

export const HOST_RESTART_HANDOFF_COPY =
  'Please wait while Oysterun restarts. This usually takes about 30 seconds.';
export const HOST_RESTART_PREPARING_COPY =
  'Preparing existing Sessions for restore. Enabled Loops resume on a fresh schedule after Session restore; prompts will not replay...';
export const HOST_UPDATE_PREPARING_COPY = 'Preparing update and restart...';
export const HOST_RESTART_SCHEDULED_COPY = 'Restart scheduled.';
export const HOST_UPDATE_CONFIRM_STATUS_COPY = 'Confirm Update & Restart to continue.';
export const HOST_UPDATE_SCHEDULE_FAILED_COPY = 'Could not schedule update.';
// beta.32 Install Beta & Restart copy (runOysterunBetaUpdate, showOysterunUpdateConfirmFailure).
export const HOST_BETA_CONFIRM_STATUS_COPY = 'Confirm Beta Install & Restart to continue.';
export const HOST_BETA_SCHEDULE_FAILED_COPY = 'Could not schedule beta install.';
export const HOST_RECOVERY_SCHEDULE_FAILED_COPY = 'Could not schedule the selected recovery action.';
// beta.32 restartHostFromPreferences showed the raw request error and had no
// default; a request without any HTTP response is now followed instead, and
// this copy is shown only when that follow ends without a Host operation.
export const HOST_RESTART_SCHEDULE_FAILED_COPY = 'Could not schedule Host restart.';
export const HOST_CONNECTION_FAILED_COPY = 'Could not connect to Host. Check the connection and retry.';
// The Host's memory refusal links to its help page (Owner Q5 B: top notice).
export const OYSTERUN_UPDATE_HELP_LINK_LABEL = 'Add Linux swap';

// beta.32 OYSTERUN_UPDATE_CONFIRM_FOLLOW_* (index.template.html:31097-31099).
export const OYSTERUN_UPDATE_CONFIRM_FOLLOW_POLL_MS = 2000;
export const OYSTERUN_UPDATE_CONFIRM_FOLLOW_START_WAIT_MS = 60000;
export const OYSTERUN_UPDATE_CONFIRM_FOLLOW_UNREACHABLE_MS = 15000;
export const OYSTERUN_LIFECYCLE_RESULT_GRACE_MS = 6000;
export const OYSTERUN_LIFECYCLE_REQUEST_PENDING_MS = 15000;
// beta.32 startHostRestartHandoff tick cadence.
export const HOST_RESTART_HANDOFF_TICK_MS = 200;

export type OysterunUpdateOperation = {
  operation_id?: string;
  status?: string;
  phase?: string;
  lifecycle_progress?: OysterunLifecycleProgress | null;
  running?: boolean;
  blocking?: boolean;
  transaction_kind?: string;
  execute_not_before?: string;
  handoff_started_at?: string;
  handoff_seconds?: number;
  root_failure?: { check?: string; stage?: string; safe_message?: string; observed_at?: string } | null;
  latest_failure?: { check?: string; stage?: string; safe_message?: string; observed_at?: string } | null;
  restart_attempted?: boolean;
  user_path_verification?: unknown;
  final_observed_version?: string;
  superseded_by_version?: string;
  rollback_result?: { safe_message?: string } | null;
  recovery_result?: { safe_message?: string } | null;
  cleanup_result?: { safe_message?: string } | null;
  [key: string]: unknown;
};
export type OysterunLifecycleProgress = {
  schema?: string;
  kind?: 'update' | 'restart';
  current_step?: number;
  total_steps?: number;
  stage?: string;
  status?: 'running' | 'failed' | 'complete';
  stage_started_at?: string;
  failed_at?: string | null;
  completed_at?: string | null;
};

// P450 final UI (with P437): the last step reads "Restarting and reconnecting".
export const LIFECYCLE_PROGRESS_LABELS = {
  update: [
    'Checking and preparing',
    'Saving Session restore state',
    'Installing the new version',
    'Verifying the new version',
    'Restart countdown',
    'Restarting and reconnecting',
  ],
  restart: [
    'Saving Session restore state',
    'Restart countdown',
    'Restarting and reconnecting',
  ],
} as const;

export type OysterunLifecycleProgressDescription = {
  kind: 'update' | 'restart';
  currentStep: number;
  totalSteps: number;
  status: 'running' | 'failed';
  elapsedSeconds: number;
  headline: string;
  steps: Array<{ number: number; label: string; state: 'complete' | 'running' | 'failed' | 'pending' }>;
};

export function describeOysterunLifecycleProgress(
  operation: OysterunUpdateOperation | null | undefined,
  nowMs = Date.now(),
): OysterunLifecycleProgressDescription | null {
  const progress = operation?.lifecycle_progress;
  const kind = progress?.kind;
  if (!kind || !(kind in LIFECYCLE_PROGRESS_LABELS) || progress?.status === 'complete') return null;
  const labels = LIFECYCLE_PROGRESS_LABELS[kind];
  const currentStep = Number(progress.current_step);
  const startedAtMs = Date.parse(String(progress.stage_started_at || ''));
  if (
    progress.schema !== 'oysterun.lifecycle_progress.v1'
    || !Number.isInteger(currentStep)
    || currentStep < 1
    || currentStep > labels.length
    || progress.total_steps !== labels.length
    || !['running', 'failed'].includes(String(progress.status))
    || !Number.isFinite(startedAtMs)
  ) return null;
  const status = progress.status as 'running' | 'failed';
  const elapsedSeconds = Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
  const label = labels[currentStep - 1];
  return {
    kind,
    currentStep,
    totalSteps: labels.length,
    status,
    elapsedSeconds,
    headline: status === 'failed'
      ? `Stopped at step ${currentStep} of ${labels.length}: ${label} did not finish.`
      : `Step ${currentStep} of ${labels.length} · ${label} · ${elapsedSeconds} s`,
    steps: labels.map((stepLabel, index) => {
      const number = index + 1;
      return {
        number,
        label: stepLabel,
        state: number < currentStep
          ? 'complete'
          : number > currentStep
            ? 'pending'
            : status,
      };
    }),
  };
}
export type OysterunUpdateStatusPayload = {
  current_version?: string;
  newest_version?: string | null;
  latest_version?: string | null;
  update_supported?: boolean;
  update_available?: boolean;
  source?: string;
  checked_at?: string | null;
  error?: string | null;
  execute_not_before?: string;
  handoff_started_at?: string;
  handoff_seconds?: number;
  update_operation?: OysterunUpdateOperation | null;
  recovery_plan?: { user_action?: OysterunHostLifecycleRecoveryAction | null } | null;
  // P450: the plain-language result of the latest update or Host restart.
  lifecycle_result?: unknown;
  restart_restore?: unknown;
  [key: string]: unknown;
};

export const HOST_LIFECYCLE_RECOVERY_MODES = [
  'restart_only', 'complete_update_and_restart', 'repair_and_restart', 'restore_and_restart',
] as const;
export type HostLifecycleRecoveryMode = (typeof HOST_LIFECYCLE_RECOVERY_MODES)[number];
export type OysterunHostLifecycleRecoveryAction = {
  kind?: string;
  label?: string;
  title?: string;
  description?: string;
  confirmation?: string;
  target_version?: string;
  new_sessions?: Array<{ session_id: string; session_name: string }>;
  // P450 with P436: the page offers "Copy recovery prompt" instead of Go back.
  web_action?: string;
  recovery_prompt?: string;
};
export type HostRestartHandoffMode = 'latest' | 'beta' | 'restart' | HostLifecycleRecoveryMode;
// The two update entries share one confirmation card (beta.32 updateConfirmationMode).
export type HostUpdateConfirmationMode = 'latest' | 'beta' | HostLifecycleRecoveryMode;
export const isHostLifecycleRecoveryMode = (mode: string): mode is HostLifecycleRecoveryMode =>
  HOST_LIFECYCLE_RECOVERY_MODES.includes(mode as HostLifecycleRecoveryMode);
const isUpdateMode = (mode: string): mode is HostUpdateConfirmationMode =>
  mode === 'latest' || mode === 'beta' || isHostLifecycleRecoveryMode(mode);
export type HostRestartHandoff = {
  mode: HostRestartHandoffMode;
  handoffStartedAt: string;
  executeNotBefore: string;
  deadlineMs: number;
  handoffSeconds: number;
  countdownSeconds: number;
};
export type HostRestartHandoffState = {
  // Which lifecycle action owns the state ('' when idle).
  mode: HostRestartHandoffMode | '';
  // Update & Restart confirmation card (beta.32 updateConfirmationVisible).
  confirmationVisible: boolean;
  // Which update entry opened the card ('' when none).
  confirmationMode: HostUpdateConfirmationMode | '';
  confirmationCurrentVersion: string;
  confirmationTargetVersion: string;
  confirmationRecoveryAction: OysterunHostLifecycleRecoveryAction | null;
  // beta.32 updateRunning / restartLoading.
  running: boolean;
  // beta.32 updateRequestPending: the lifecycle request has no answer yet.
  requestPending: boolean;
  handoff: HostRestartHandoff | null;
  // beta.32 updateStatus/updateError (latest), betaUpdateStatus/betaUpdateError
  // (beta) or restartStatus (restart).
  status: string;
  error: string;
  // Newest Host update payload learned from the lifecycle request or follow.
  update: OysterunUpdateStatusPayload | null;
  updateRevision: number;
  // beta.32 betaUpdate: the /admin/update-beta-run answer.
  betaUpdate: OysterunUpdateStatusPayload | null;
  betaUpdateRevision: number;
  // P450: the countdown ended; the page waits for the Host to come back.
  reconnecting: boolean;
  // P450: the Host's result for the operation this page started.
  result: OysterunLifecycleResult | null;
  // P450: the operation this page's action started, once the Host reports it
  // ('' before that). The overlay shows progress only for this operation, never
  // the previous operation still in the latest update status.
  ownOperationId: string;
};

export const IDLE_HOST_RESTART_HANDOFF_STATE: HostRestartHandoffState = {
  mode: '',
  confirmationVisible: false,
  confirmationMode: '',
  confirmationCurrentVersion: '',
  confirmationTargetVersion: '',
  confirmationRecoveryAction: null,
  running: false,
  requestPending: false,
  handoff: null,
  status: '',
  error: '',
  update: null,
  updateRevision: 0,
  betaUpdate: null,
  betaUpdateRevision: 0,
  reconnecting: false,
  result: null,
  ownOperationId: '',
};

// beta.32 normalizeOysterunUpdatePayload (index.template.html:15275).
export function normalizeOysterunUpdatePayload(update: unknown): OysterunUpdateStatusPayload {
  if (!update || typeof update !== 'object') return {};
  const payload = update as OysterunUpdateStatusPayload;
  return {
    ...payload,
    newest_version: payload.newest_version || payload.latest_version || '',
    latest_version: payload.newest_version || payload.latest_version || '',
  };
}

// beta.32 isOysterunUpdateOperationBlocking (index.template.html:20019).
export function isOysterunUpdateOperationBlocking(update: { update_operation?: OysterunUpdateOperation | null } | null | undefined): boolean {
  const operation = update?.update_operation || null;
  if (!operation) return false;
  if (typeof operation.blocking === 'boolean') return operation.blocking;
  if (operation.running === true) return true;
  const status = String(operation.status || '').trim();
  if (!status) return true;
  return ![
    'update_complete', 'rolled_back', 'rollback_failed', 'runtime_identity_failed', 'npm_identity_failed',
    'disk_preflight_failed', 'staging_install_failed', 'native_abi_mismatch', 'runtime_validation_failed',
    'config_compatibility_failed', 'activation_failed', 'preparation_failed', 'failed', 'install_failed',
    'update_check_failed', 'version_mismatch', 'restart_complete', 'restart_rejected', 'superseded_reconciled',
  ].includes(status);
}

function terminalResultFallback(
  payload: OysterunUpdateStatusPayload,
  operationId: string,
  nowMs: number,
): OysterunLifecycleResult | null {
  const operation = payload.update_operation || null;
  if (!operation || operation.running !== false || isOysterunUpdateOperationBlocking(payload) ||
      String(operation.operation_id || '') !== operationId) return null;
  const restart = operation.transaction_kind === 'restart_only';
  const status = String(operation.status || '');
  if (status === 'superseded_reconciled') return null;
  const progress = describeOysterunLifecycleProgress(operation, nowMs);
  const progressLabel = progress?.steps[progress.currentStep - 1]?.label || '';
  const reason = String(operation.root_failure?.safe_message || operation.latest_failure?.safe_message ||
    operation.error || '').trim();
  const currentVersion = String(payload.current_version || operation.final_observed_version || '').trim();
  const reasonSentence = reason ? (/[.!?]$/.test(reason) ? reason : `${reason}.`) : '';
  const details = [progress?.status === 'failed'
    ? `Stopped at step ${progress.currentStep} of ${progress.totalSteps}: ${reasonSentence || `${progressLabel} did not finish.`}`
    : reasonSentence].filter(Boolean);
  const succeeded = status === 'update_complete' || status === 'restart_complete';
  const returned = status === 'rolled_back' && operation.restart_attempted === true;
  const unchanged = status === 'restart_rejected' || status === 'rolled_back' || [
    'runtime_identity_failed', 'npm_identity_failed', 'disk_preflight_failed', 'staging_install_failed',
    'native_abi_mismatch', 'runtime_validation_failed', 'config_compatibility_failed', 'activation_failed',
    'preparation_failed', 'failed', 'install_failed', 'update_check_failed',
  ].includes(status);
  const outcome: OysterunLifecycleResult['outcome'] = succeeded ? 'succeeded'
    : unchanged ? (restart ? 'not_started' : 'rolled_back') : 'needs_manual_check';
  const headline = succeeded ? (restart ? 'Host restarted' : 'Update complete')
    : returned ? `Update did not succeed. Oysterun went back to ${currentVersion}.`
      : unchanged ? (restart ? 'Host restart did not start' : 'Update did not succeed')
        : restart ? 'Host restart needs a manual check.' : 'Update needs a manual check.';
  const summary = succeeded ? (restart ? `The Host restarted and is running Oysterun ${currentVersion}.`
    : `Oysterun ${currentVersion} is running.`)
    : returned ? `Oysterun went back to ${currentVersion}.`
      : unchanged ? (restart ? 'Nothing was changed. The Host is still running and ready to use.'
        : `Nothing was changed. Oysterun ${currentVersion} is still running.`)
        : `Oysterun ${currentVersion} is running.`;
  return {
    schema: 'oysterun.lifecycle_result.v1', operation_id: operationId,
    kind: restart ? 'restart' : 'update', outcome,
    severity: succeeded ? 'success' : 'error', headline, summary,
    details, failed_step: progress?.status === 'failed' ? {
      number: progress.currentStep, total: progress.totalSteps,
      stage: operation.lifecycle_progress?.stage || null, label: progressLabel,
    } : null,
    reason: reason || null, problems: [], action: null,
    from_version: currentVersion || null,
    target_version: String(operation.target_version || '') || null,
    current_version: currentVersion || null,
    restart_attempted: operation.restart_attempted === true,
    notice_after_sign_in: false,
    completed_at: String(operation.updated_at || '') || null,
  };
}

// beta.32 isOysterunUpdateOperationRunning (index.template.html:20049).
export function isOysterunUpdateOperationRunning(update: { update_operation?: OysterunUpdateOperation | null } | null | undefined): boolean {
  const operation = update?.update_operation || null;
  if (typeof operation?.running === 'boolean') {
    return operation.running === true
      && operation.status !== 'update_recovery_required'
      && operation.status !== 'restart_recovery_required'
      && operation.transaction_kind !== 'restart_only';
  }
  if (!operation || operation.running !== true) return false;
  return operation.status !== 'update_recovery_required';
}

export function hasOysterunLifecycleFailure(operation: OysterunUpdateOperation | null | undefined): boolean {
  if (!operation) return false;
  if (operation.lifecycle_progress?.status === 'failed') return true;
  const status = String(operation.status || '').trim();
  return status === 'rolled_back'
    || status === 'rollback_failed'
    || status === 'update_recovery_required'
    || status === 'restart_recovery_required'
    || status.endsWith('_failed')
    || status === 'failed';
}

// beta.32 getOysterunUpdatePhase (index.template.html:15300-15380).
export function getOysterunUpdatePhase(
  update: OysterunUpdateStatusPayload | null | undefined,
  { updateRunning, updateStatus }: { updateRunning: boolean; updateStatus: string }
): string {
  const operation = update?.update_operation || null;
  if (!operation?.root_failure && (operation?.status === 'update_recovery_required' || operation?.status === 'restart_recovery_required')) {
    return update?.recovery_plan?.user_action?.title || 'The previous Host action did not finish';
  }
  if (updateRunning) return updateStatus || 'Installing...';
  if (!operation || typeof operation !== 'object') return '';
  if (operation.running === true) return operation.phase || 'Installing...';
  const rootFailure = operation.root_failure;
  const hasRootFailure = Boolean(rootFailure && typeof rootFailure === 'object' && rootFailure.check && rootFailure.safe_message);
  if (['update_complete', 'rolled_back', 'restart_complete'].includes(String(operation.status)) && operation.user_path_verification) {
    if (operation.status === 'rolled_back' && hasRootFailure && operation.restart_attempted === false) {
      return `Failed check: ${rootFailure?.check} (stage: ${rootFailure?.stage || 'lifecycle'}). ${rootFailure?.safe_message} Host restart was not attempted. ${operation.phase}`;
    }
    return String(operation.phase ?? '');
  }
  if (operation.status === 'update_complete') {
    return operation.final_observed_version ? `Oysterun updated to ${operation.final_observed_version}.` : 'Oysterun update completed.';
  }
  if (operation.status === 'restart_complete') {
    return operation.recovery_result?.safe_message || 'Host restart completed; all Sessions, history and route verified.';
  }
  if (operation.status === 'superseded_reconciled') {
    return operation.superseded_by_version
      ? `An earlier unfinished update was safely closed after Oysterun ${operation.superseded_by_version} became healthy. Its diagnostic record was kept.`
      : 'An earlier unfinished update was safely closed. Its diagnostic record was kept.';
  }
  if (hasRootFailure && rootFailure) {
    const restartText = operation.restart_attempted ? 'Host restart was attempted.' : 'Host restart was not attempted.';
    const rollbackText = operation.rollback_result?.safe_message || '';
    const recoveryText = operation.recovery_result?.safe_message || '';
    const cleanupText = operation.cleanup_result?.safe_message || '';
    const latestFailure = operation.latest_failure;
    const latestIsLater = Boolean(latestFailure?.check && latestFailure?.safe_message
      && Date.parse(latestFailure.observed_at || '') > Date.parse(rootFailure.observed_at || ''));
    const failureText = latestIsLater && latestFailure
      ? `Latest attempt failed${(() => {
        const at = new Date(String(latestFailure.observed_at));
        return Number.isNaN(at.getTime()) ? '' : ` at ${at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
      })()}: ${latestFailure.check} (stage: ${latestFailure.stage || 'lifecycle'}). ${String(latestFailure.safe_message).trim().replace(/([^.!?])$/, '$1.')} First failure: ${rootFailure.check} (stage: ${rootFailure.stage || 'lifecycle'}).`
      : `Failed check: ${rootFailure.check} (stage: ${rootFailure.stage || 'lifecycle'}). ${rootFailure.safe_message}`;
    return `${failureText} ${restartText}${rollbackText ? ` ${rollbackText}` : ''}${recoveryText ? ` ${recoveryText}` : ''}${cleanupText ? ` ${cleanupText}` : ''}`;
  }
  if (operation.status === 'rolled_back') {
    return operation.final_observed_version
      ? `Update failed safely. Oysterun ${operation.final_observed_version} was restored.`
      : 'Update failed safely. The prior Oysterun package was restored.';
  }
  if (operation.status === 'rollback_failed') return 'The new version could not start. Oysterun can restore the last working version.';
  if (operation.status === 'version_mismatch') return 'Host restarted, but the requested Oysterun version is not running.';
  return String(operation.phase || '');
}

// beta.32 betaUpdateCanRun (index.template.html:30196-30200).
export function isOysterunBetaInstallAvailable(betaUpdate: OysterunUpdateStatusPayload | null | undefined): boolean {
  return betaUpdate?.update_supported === true && betaUpdate?.install_available === true && betaUpdate?.relation === 'newer';
}

// beta.32 normalizeHostRestartHandoff (index.template.html:7051-7085).
export function normalizeHostRestartHandoff(payload: OysterunUpdateStatusPayload, mode: HostRestartHandoffMode, nowMs: number): HostRestartHandoff {
  const operation = payload?.update_operation && typeof payload.update_operation === 'object' ? payload.update_operation : {} as OysterunUpdateOperation;
  const executeNotBefore = String(payload?.execute_not_before || operation.execute_not_before || '').trim();
  const deadlineMs = Date.parse(executeNotBefore);
  if (!executeNotBefore || !Number.isFinite(deadlineMs)) {
    throw new Error('Host restart response is missing a valid execute_not_before value.');
  }
  const handoffStartedAt = String(payload?.handoff_started_at || operation.handoff_started_at || '').trim();
  const configuredSeconds = Number(payload?.handoff_seconds || operation.handoff_seconds);
  return {
    mode,
    handoffStartedAt,
    executeNotBefore,
    deadlineMs,
    handoffSeconds: Number.isInteger(configuredSeconds) ? configuredSeconds : 10,
    countdownSeconds: Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000)),
  };
}

// The visible copy beta.32 renderHostPreferences derived from this state.
export function describeHostRestartHandoff(state: HostRestartHandoffState) {
  const updateHandoffActive = isUpdateMode(state.handoff?.mode || '');
  const restartHandoffActive = state.handoff?.mode === 'restart';
  const updateMode = isUpdateMode(state.mode);
  const updateRequestPending = updateMode && state.requestPending && !updateHandoffActive;
  const activeMode = updateHandoffActive ? state.handoff?.mode : state.confirmationMode;
  const beta = activeMode === 'beta';
  const recoveryConfirmation = isHostLifecycleRecoveryMode(String(activeMode || ''));
  const recoveryAction = state.confirmationRecoveryAction;
  const countdown = state.handoff ? `The Host restarts in ${state.handoff.countdownSeconds} seconds.` : '';
  return {
    updateHandoffActive,
    restartHandoffActive,
    updateRequestPending,
    // beta.32 updateConfirmationMode === "beta".
    betaConfirmation: beta,
    updateConfirmationSurfaceVisible: state.confirmationVisible || updateRequestPending || updateHandoffActive,
    updateConfirmationProgressVisible: updateRequestPending || updateHandoffActive,
    updateConfirmationTitle: updateHandoffActive
      ? 'Restart scheduled'
      : updateRequestPending ? recoveryConfirmation ? 'Preparing recovery and restart' : 'Preparing update and restart'
      : recoveryConfirmation ? recoveryAction?.title || 'Confirm Host recovery'
      : beta ? 'Confirm beta install and restart' : 'Confirm update and restart',
    updateConfirmationCopy(currentVersion: string, targetVersion: string): string {
      return updateHandoffActive
        ? HOST_RESTART_HANDOFF_COPY
        : updateRequestPending
          ? recoveryConfirmation
            ? 'Validating the retained package evidence and preparing Session restore state.'
            : 'Validating the exact package target and preparing restore state.'
          : recoveryConfirmation
            ? recoveryAction?.confirmation || ''
          : beta
            ? `Install Oysterun beta ${targetVersion} over ${currentVersion}, then restart Host.`
            : `Update Oysterun from ${currentVersion} to ${targetVersion}, then restart Host.`;
    },
    updateConfirmRunLabel: recoveryConfirmation
      ? recoveryAction?.kind === 'restart_only' ? 'Restart Host'
        : recoveryAction?.kind === 'restore_and_restart' ? 'Restore and restart' : 'Update & Restart'
      : beta ? 'Confirm Beta Install & Restart' : 'Confirm Update & Restart',
    updateProgressCopy: updateHandoffActive ? HOST_RESTART_SCHEDULED_COPY
      : updateRequestPending ? recoveryConfirmation ? 'Preparing recovery and restart...' : HOST_UPDATE_PREPARING_COPY : '',
    updateCountdownCopy: updateHandoffActive ? countdown : '',
    restartLoading: state.mode === 'restart' && state.running,
    restartHandoffCopy: restartHandoffActive ? HOST_RESTART_HANDOFF_COPY : '',
    restartCountdownCopy: restartHandoffActive ? countdown : '',
    // beta.32 updateRunning: either update entry.
    updateRunning: updateMode && state.running,
    // beta.32 updateStatus: both update entries while running; a beta confirmation clears it.
    updateStatus: updateMode || (state.confirmationVisible && !beta) ? state.status : '',
    updateError: (updateMode || state.confirmationVisible) && !beta ? state.error : '',
    // beta.32 betaUpdateStatus / betaUpdateError.
    betaStatus: beta && (updateMode || state.confirmationVisible) ? state.status : '',
    betaError: beta && (updateMode || state.confirmationVisible) ? state.error : '',
    restartStatus: state.mode === 'restart' ? state.status : '',
    recoveryConfirmation,
  };
}

type TimerHandle = ReturnType<typeof setTimeout> | number;
export type HostRestartHandoffDependencies = {
  request: <T>(path: string, init: RequestInit) => Promise<T>;
  errorText: (reason: unknown) => string;
  enterRestartGate: () => void;
  // beta.32 handleHostPreferencesAuthFailure on the lifecycle request itself; P481: true
  // only when the Host confirms the sign-in ended.
  isSignInRejected: (reason: unknown) => Promise<boolean>;
  expireSession: () => void;
  setTimeout: (fn: () => void, ms: number) => TimerHandle;
  clearTimeout: (handle: TimerHandle) => void;
  now: () => number;
  isPageHidden: () => boolean;
  // P450: a request refused before any step started (for example not enough
  // memory) closes the overlay and is shown at the top of the page.
  notifyRefusal: (message: string, helpUrl: string | null) => void;
};

type RequestError = {
  status?: unknown;
  httpStatus?: unknown;
  nonJsonResponse?: unknown;
  data?: { update_operation?: unknown } & Record<string, unknown>;
};
const rawHttpStatusOf = (reason: unknown): number | null => {
  const err = reason as RequestError | null;
  const status = Number.isInteger(err?.status)
    ? Number(err?.status)
    : Number.isInteger(err?.httpStatus)
      ? Number(err?.httpStatus)
      : null;
  return status !== null && status >= 100 && status <= 599 ? status : null;
};
// P821 H2: Only non-JSON 502/503/504 gateway responses (and non-JSON 200 on lifecycle POST)
// count as temporary unreachability during restart handoff tracking. Valid JSON 502 (even `{}`)
// remains an explicit HTTP refusal.
const isTransientNonJsonRestartError = (reason: unknown): boolean => {
  const err = reason as RequestError | null;
  if (!err || err.nonJsonResponse !== true) return false;
  const status = rawHttpStatusOf(err);
  return status === 502 || status === 503 || status === 504 || status === 200;
};
const httpStatusOf = (reason: unknown): number | null => {
  if (isTransientNonJsonRestartError(reason)) return null;
  return rawHttpStatusOf(reason);
};

export function createHostRestartHandoffController(deps: HostRestartHandoffDependencies) {
  let state: HostRestartHandoffState = IDLE_HOST_RESTART_HANDOFF_STATE;
  const listeners = new Set<() => void>();
  let generation = 0;
  let handoffTimer: TimerHandle | null = null;
  let requestPendingTimer: TimerHandle | null = null;

  const set = (patch: Partial<HostRestartHandoffState>) => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  };
  const publishUpdate = (update: OysterunUpdateStatusPayload) => ({ update, updateRevision: state.updateRevision + 1 });
  const publishBetaUpdate = (betaUpdate: OysterunUpdateStatusPayload) => ({ betaUpdate, betaUpdateRevision: state.betaUpdateRevision + 1 });
  const learnedPayloads = () => ({
    update: state.update, updateRevision: state.updateRevision,
    betaUpdate: state.betaUpdate, betaUpdateRevision: state.betaUpdateRevision,
  });
  const clearHandoffTimer = () => {
    if (handoffTimer !== null) deps.clearTimeout(handoffTimer);
    handoffTimer = null;
  };
  const clearRequestPendingTimer = () => {
    if (requestPendingTimer !== null) deps.clearTimeout(requestPendingTimer);
    requestPendingTimer = null;
  };
  const sleep = (ms: number) => new Promise<void>((resolve) => { deps.setTimeout(resolve, ms); });

  // beta.32 enterHostRestartLoginGateAfterUpdate: the boundary owns logout and
  // the sign-in gate; this page's transient lifecycle state is cleared.
  const enterGate = () => {
    generation += 1;
    clearHandoffTimer();
    clearRequestPendingTimer();
    state = { ...IDLE_HOST_RESTART_HANDOFF_STATE, ...learnedPayloads() };
    listeners.forEach((listener) => listener());
    deps.enterRestartGate();
  };

  // beta.32 startHostRestartHandoff (index.template.html:7103-7151).
  const startHandoff = (payload: OysterunUpdateStatusPayload, mode: HostRestartHandoffMode) => {
    clearHandoffTimer();
    clearRequestPendingTimer();
    const handoff = normalizeHostRestartHandoff(payload, mode, deps.now());
    set({
      mode, handoff, running: true, requestPending: false, confirmationVisible: false,
      status: HOST_RESTART_SCHEDULED_COPY, error: '',
    });
    const tick = () => {
      handoffTimer = null;
      const active = state.handoff;
      if (!active || active.executeNotBefore !== handoff.executeNotBefore) return;
      const countdownSeconds = Math.max(0, Math.ceil((handoff.deadlineMs - deps.now()) / 1000));
      if (active.countdownSeconds !== countdownSeconds) set({ handoff: { ...active, countdownSeconds } });
      if (countdownSeconds <= 0) {
        handoffTimer = deps.setTimeout(() => {
          handoffTimer = null;
          if (state.handoff?.executeNotBefore !== handoff.executeNotBefore) return;
          startReconnect();
        }, 0);
        return;
      }
      handoffTimer = deps.setTimeout(tick, HOST_RESTART_HANDOFF_TICK_MS);
    };
    handoffTimer = deps.setTimeout(tick, 0);
  };

  // P450: a request refused before any step started closes the overlay; the
  // reason is shown at the top of the page (deps.notifyRefusal).
  const showFailure = (mode: HostRestartHandoffMode, message: string, helpUrl: string | null = null) => {
    clearRequestPendingTimer();
    const text = message || (mode === 'beta' ? HOST_BETA_SCHEDULE_FAILED_COPY
      : mode === 'restart' ? HOST_RESTART_SCHEDULE_FAILED_COPY
      : isHostLifecycleRecoveryMode(mode) ? HOST_RECOVERY_SCHEDULE_FAILED_COPY : HOST_UPDATE_SCHEDULE_FAILED_COPY);
    set({ mode: '', running: false, requestPending: false, confirmationVisible: false, handoff: null,
      reconnecting: false, status: '', error: '' });
    deps.notifyRefusal(text, helpUrl);
  };

  const operationIdOf = (payload: OysterunUpdateStatusPayload | null | undefined) =>
    String(payload?.update_operation?.operation_id || '');
  let followingOperation = '';

  // P450: once the page's own operation exists, the overlay stays open until
  // the Host publishes its result: a failure before the restart, an automatic
  // return to the previous version, or the result after the Host is back.
  const followResult = async (operationId: string, ownGeneration: number) => {
    if (followingOperation === `${ownGeneration}:${operationId}`) return;
    followingOperation = `${ownGeneration}:${operationId}`;
    let terminalWithoutResultSince = 0;
    while (ownGeneration === generation) {
      let payload: OysterunUpdateStatusPayload;
      try {
        payload = await deps.request<OysterunUpdateStatusPayload>('/admin/update-status', { method: 'GET' });
      } catch {
        // P437 owns whether the sign-in survives the restart
        // (useOysterunHostAuthReconnectState): an unreachable Host or a
        // rejected request is not judged here. When the sign-in expires the
        // boundary replaces this page and disposes the controller.
        if (ownGeneration !== generation) return;
        await sleep(OYSTERUN_UPDATE_CONFIRM_FOLLOW_POLL_MS);
        continue;
      }
      if (ownGeneration !== generation) return;
      const normalized = normalizeOysterunUpdatePayload(payload);
      const result = readOysterunLifecycleResult(payload?.lifecycle_result);
      if (result && (!operationId || result.operation_id === operationId)) {
        clearHandoffTimer();
        set({ ...publishUpdate(normalized), result, running: false, requestPending: false, reconnecting: false,
          handoff: null, confirmationVisible: false, status: '', error: '' });
        return;
      }
      const operation = payload?.update_operation || null;
      const terminalWithoutResult = operation?.running === false &&
        String(operation.operation_id || '') === operationId && !isOysterunUpdateOperationBlocking(payload);
      if (terminalWithoutResult) {
        terminalWithoutResultSince ||= deps.now();
        if (deps.now() - terminalWithoutResultSince >= OYSTERUN_LIFECYCLE_RESULT_GRACE_MS) {
          const fallback = terminalResultFallback(payload, operationId, deps.now());
          if (fallback) {
            clearHandoffTimer();
            set({ ...publishUpdate(normalized), result: fallback, running: false, requestPending: false,
              reconnecting: false, handoff: null, confirmationVisible: false, status: '', error: '' });
            return;
          }
        }
      } else {
        terminalWithoutResultSince = 0;
      }
      set({ ...publishUpdate(normalized) });
      // An automatic return to the previous version restarts the Host again
      // with its own countdown; the page follows it the same way.
      if (!state.reconnecting && !state.handoff && operation?.running && operation.execute_not_before &&
          String(operation.operation_id || '') === operationId && Date.parse(operation.execute_not_before) > deps.now()) {
        startHandoff(normalized, state.mode || 'latest');
      }
      await sleep(OYSTERUN_UPDATE_CONFIRM_FOLLOW_POLL_MS);
    }
  };

  // P450 with P437: the countdown ended. The page does not sign out; it keeps
  // the overlay ("Restarting and reconnecting") until the Host's result.
  const startReconnect = () => {
    clearHandoffTimer();
    const operationId = operationIdOf(state.update) || operationIdOf(state.betaUpdate);
    // The page that started the action shows its result in this overlay only.
    claimOysterunLifecycleResultForOverlay(operationId);
    set({ handoff: null, reconnecting: true, running: true });
    deps.enterRestartGate();
    void followResult(operationId, generation);
  };

  const showRecordedFailure = (
    mode: HostRestartHandoffMode,
    payload: OysterunUpdateStatusPayload,
  ) => {
    clearRequestPendingTimer();
    const normalized = normalizeOysterunUpdatePayload(payload);
    set({ mode, confirmationVisible: false, requestPending: false, running: true, handoff: null,
      status: '', error: '', ...publishUpdate(normalized), ownOperationId: operationIdOf(normalized) });
    void followResult(operationIdOf(normalized), generation);
  };

  // beta.32 followOysterunUpdateAfterUnansweredConfirm (index.template.html:31127-31201).
  // P825 H32 (Owner Q1 = 60s): share startedAt and a single failureShown flag across observeWhilePending
  // and follow(), formally stop the 2s loop once 60s elapses without observing the operation, and never
  // apply the 60s start-wait cap after the operation is observed.
  const follow = async (
    mode: HostRestartHandoffMode,
    previousOperationIds: string[],
    ownGeneration: number,
    initialObservedRequest = false,
    matchOperation?: (operation: OysterunUpdateOperation | null) => boolean,
    sharedStartedAt?: number,
    failureTracker: { shown: boolean } = { shown: false },
  ) => {
    const startedAt = typeof sharedStartedAt === 'number' ? sharedStartedAt : deps.now();
    let unreachableSince: number | null = null;
    let observedRequest = initialObservedRequest;
    const emitFailureOnce = (message: string) => {
      if (failureTracker.shown) return;
      failureTracker.shown = true;
      showFailure(mode, message);
    };
    while (ownGeneration === generation) {
      await sleep(OYSTERUN_UPDATE_CONFIRM_FOLLOW_POLL_MS);
      if (ownGeneration !== generation || state.handoff) return;
      let payload: OysterunUpdateStatusPayload;
      try {
        payload = await deps.request<OysterunUpdateStatusPayload>('/admin/update-status', { method: 'GET' });
        unreachableSince = null;
      } catch (reason) {
        if (ownGeneration !== generation || state.handoff) return;
        const status = httpStatusOf(reason);
        if (status === 401 || status === 403) { enterGate(); return; }
        if (status !== null) { emitFailureOnce(deps.errorText(reason)); return; }
        unreachableSince ??= deps.now();
        if (observedRequest) {
          if (deps.now() - unreachableSince >= OYSTERUN_UPDATE_CONFIRM_FOLLOW_UNREACHABLE_MS) {
            enterGate();
            return;
          }
          continue;
        }
        if (deps.now() - unreachableSince >= OYSTERUN_UPDATE_CONFIRM_FOLLOW_UNREACHABLE_MS) {
          emitFailureOnce(HOST_CONNECTION_FAILED_COPY);
        }
        if (deps.now() - startedAt >= OYSTERUN_UPDATE_CONFIRM_FOLLOW_START_WAIT_MS) {
          emitFailureOnce(HOST_CONNECTION_FAILED_COPY);
          return;
        }
        continue;
      }
      if (ownGeneration !== generation || state.handoff) return;
      const operation = payload?.update_operation || null;
      const operationMatchesRequest = matchOperation
        ? matchOperation(operation)
        : Boolean(operation?.operation_id && (
            isHostLifecycleRecoveryMode(mode) || !previousOperationIds.includes(String(operation.operation_id))
          ));
      if (!operationMatchesRequest || !operation) {
        if (!observedRequest && deps.now() - startedAt >= OYSTERUN_UPDATE_CONFIRM_FOLLOW_START_WAIT_MS) {
          emitFailureOnce('');
          return;
        }
        continue;
      }
      observedRequest = true;
      const normalized = normalizeOysterunUpdatePayload(payload);
      set({
        ...publishUpdate(normalized), running: true, requestPending: false,
        confirmationVisible: false, status: operation.phase || state.status, error: '',
        ownOperationId: String(operation.operation_id),
      });
      if ((operation.lifecycle_progress?.status === 'failed' && operation.running !== true)
        || (operation.status === 'rolled_back' && hasOysterunLifecycleFailure(operation))) {
        showRecordedFailure(mode, normalized);
        return;
      }
      if (operation.execute_not_before) {
        // R1027-OW15b: the observer below may already have started this countdown.
        if (state.handoff) return;
        startHandoff(normalized, mode);
        return;
      }
      if (!isOysterunUpdateOperationBlocking({ update_operation: operation })) {
        void followResult(String(operation.operation_id), ownGeneration);
        return;
      }
    }
  };

  const run = async (
    mode: HostRestartHandoffMode,
    path: string,
    body: string,
    previousOperationIds: string[],
    currentUpdate: OysterunUpdateStatusPayload | null,
  ) => {
    generation += 1;
    const ownGeneration = generation;
    const runStartedAt = deps.now();
    const failureTracker = { shown: false };
    const emitFailureOnce = (message: string, helpUrl?: string | null) => {
      if (failureTracker.shown) return;
      failureTracker.shown = true;
      showFailure(mode, message, helpUrl);
    };
    // R1027-OW15b: the lifecycle POST can stay unanswered until the transport closes
    // with the restart, after the Host's ten-second handoff began. Watch the Host's
    // own operation while the POST is pending so the countdown starts from its
    // execute_not_before; the POST's HTTP answer, or the follow after a POST without
    // one, keeps its existing meaning.
    let postSettled = false;
    let postAnswered = false;
    let observedSchedule = false;
    let observedRequest = false;
    const initialOperation = currentUpdate?.update_operation || null;
    const operationMatchesRequest = (operation: OysterunUpdateOperation | null) => {
      if (!operation?.operation_id) return false;
      if (!isHostLifecycleRecoveryMode(mode)) {
        return !previousOperationIds.includes(String(operation.operation_id));
      }
      if (!initialOperation || String(operation.operation_id) !== String(initialOperation.operation_id || '')) return true;
      return String(operation.status || '') !== String(initialOperation.status || '')
        || String(operation.updated_at || '') !== String(initialOperation.updated_at || '')
        || String(operation.execute_not_before || '') !== String(initialOperation.execute_not_before || '')
        || operation.running !== initialOperation.running;
    };
    const ownRequestPendingTimer = deps.setTimeout(() => {
      if (requestPendingTimer === ownRequestPendingTimer) requestPendingTimer = null;
      if (postSettled || observedRequest || ownGeneration !== generation) return;
      emitFailureOnce(HOST_CONNECTION_FAILED_COPY);
    }, OYSTERUN_LIFECYCLE_REQUEST_PENDING_MS);
    requestPendingTimer = ownRequestPendingTimer;
    const clearOwnRequestPendingTimer = () => {
      deps.clearTimeout(ownRequestPendingTimer);
      if (requestPendingTimer === ownRequestPendingTimer) requestPendingTimer = null;
    };
    const observeWhilePending = async () => {
      let unreachableSince: number | null = null;
      while (!postSettled && ownGeneration === generation) {
        await sleep(OYSTERUN_UPDATE_CONFIRM_FOLLOW_POLL_MS);
        if (postSettled || ownGeneration !== generation) return;
        let payload: OysterunUpdateStatusPayload;
        try {
          payload = await deps.request<OysterunUpdateStatusPayload>('/admin/update-status', { method: 'GET' });
          unreachableSince = null;
        } catch (reason) {
          if (postSettled || ownGeneration !== generation || state.handoff || state.reconnecting) return;
          if (observedRequest && httpStatusOf(reason) === null) {
            unreachableSince ??= deps.now();
            if (deps.now() - unreachableSince >= OYSTERUN_UPDATE_CONFIRM_FOLLOW_UNREACHABLE_MS) {
              enterGate();
              return;
            }
          }
          if (!observedRequest && deps.now() - runStartedAt >= OYSTERUN_UPDATE_CONFIRM_FOLLOW_START_WAIT_MS) {
            emitFailureOnce(HOST_CONNECTION_FAILED_COPY);
            return;
          }
          // Before an operation is observed, the pending timer presents a
          // retryable error while this observer stays alive until the 60s start-wait cap.
          continue;
        }
        if (
          postAnswered ||
          ownGeneration !== generation ||
          state.handoff ||
          state.reconnecting ||
          followingOperation.startsWith(`${ownGeneration}:`)
        ) {
          return;
        }
        const operation = payload?.update_operation || null;
        const isNewOperation = operationMatchesRequest(operation);
        if (!isNewOperation || !operation) {
          if (!observedRequest && deps.now() - runStartedAt >= OYSTERUN_UPDATE_CONFIRM_FOLLOW_START_WAIT_MS) {
            emitFailureOnce('');
            return;
          }
          continue;
        }
        observedRequest = true;
        clearOwnRequestPendingTimer();
        const normalized = normalizeOysterunUpdatePayload(payload);
        set({
          ...publishUpdate(normalized), running: true, requestPending: false,
          confirmationVisible: false, status: operation.phase || state.status, error: '',
          ownOperationId: String(operation.operation_id),
        });
        if ((operation.lifecycle_progress?.status === 'failed' && operation.running !== true)
          || (operation.status === 'rolled_back' && hasOysterunLifecycleFailure(operation))) {
          showRecordedFailure(mode, normalized);
          return;
        }
        const scheduled = Boolean(operation.execute_not_before);
        if (!scheduled) continue;
        observedSchedule = true;
        startHandoff(normalized, mode);
        return;
      }
    };
    void observeWhilePending();
    try {
      const data = await deps.request<OysterunUpdateStatusPayload>(path, { method: 'POST', body });
      postSettled = true;
      postAnswered = true;
      clearOwnRequestPendingTimer();
      if (ownGeneration !== generation) return;
      const normalized = mode === 'beta' ? data : normalizeOysterunUpdatePayload(data);
      const answeredOperation = (normalized as OysterunUpdateStatusPayload)?.update_operation || null;
      const ownOperationId = operationMatchesRequest(answeredOperation) ? String(answeredOperation?.operation_id) : state.ownOperationId;
      if (mode !== 'beta') set({ ...publishUpdate(normalized), status: HOST_RESTART_SCHEDULED_COPY, error: '', ownOperationId });
      // beta.32 confirmOysterunUpdateRestart keeps the beta answer as betaUpdate.
      if (mode === 'beta') set({ ...publishBetaUpdate(normalized), status: HOST_RESTART_SCHEDULED_COPY, error: '', ownOperationId });
      if (observedSchedule && state.handoff) return;
      startHandoff(normalized, mode);
    } catch (reason) {
      postSettled = true;
      postAnswered = httpStatusOf(reason) !== null;
      clearOwnRequestPendingTimer();
      if (ownGeneration !== generation) return;
      // The countdown already runs from the Host's operation; it ends at the sign-in gate.
      if (observedSchedule) return;
      // P450: the page's own operation already exists; its result comes from the Host.
      if (observedRequest && httpStatusOf(reason) !== null) {
        void followResult(operationIdOf(state.update), ownGeneration);
        return;
      }
      const signInRejected = await deps.isSignInRejected(reason);
      if (ownGeneration !== generation) return;
      if (signInRejected) {
        state = { ...IDLE_HOST_RESTART_HANDOFF_STATE, ...learnedPayloads() };
        listeners.forEach((listener) => listener());
        deps.expireSession();
        return;
      }
      if (httpStatusOf(reason) === null) {
        // No HTTP response (or non-JSON 502/503/504/200): keep the preparation state
        // and follow the Host's own lifecycle operation (beta.32 index.template.html:31306-31314).
        if (!observedRequest && deps.now() - runStartedAt >= OYSTERUN_UPDATE_CONFIRM_FOLLOW_START_WAIT_MS) {
          emitFailureOnce(HOST_CONNECTION_FAILED_COPY);
          return;
        }
        void follow(
          mode,
          previousOperationIds,
          ownGeneration,
          observedRequest,
          operationMatchesRequest,
          runStartedAt,
          failureTracker
        );
        return;
      }
      const data = (reason as RequestError).data;
      const helpUrl = typeof data?.help_url === 'string' ? data.help_url : null;
      // P450: a Host restart that failed before the Host stopped answers with
      // its result ("Host restart did not start"); it is shown in the overlay.
      const recorded = readOysterunLifecycleResult(data?.lifecycle_result);
      const failedOperation = data?.update_operation as OysterunUpdateOperation | undefined;
      if (recorded && !previousOperationIds.includes(recorded.operation_id)) {
        set({ ...publishUpdate(normalizeOysterunUpdatePayload(data as OysterunUpdateStatusPayload)), result: recorded,
          running: false, requestPending: false, handoff: null, confirmationVisible: false, status: '', error: '' });
        return;
      }
      if (failedOperation?.lifecycle_progress?.status === 'failed' &&
          !previousOperationIds.includes(String(failedOperation.operation_id || ''))) {
        showRecordedFailure(mode, data as OysterunUpdateStatusPayload);
        return;
      }
      showFailure(mode, deps.errorText(reason), helpUrl);
    }
  };

  const cancelUpdateConfirmation = () => {
    if (state.running) return;
    set({ ...IDLE_HOST_RESTART_HANDOFF_STATE, ...learnedPayloads() });
  };
  // P450: Done / Close on the result overlay.
  const closeResult = () => {
    if (!state.result) return;
    set({ ...IDLE_HOST_RESTART_HANDOFF_STATE, ...learnedPayloads() });
  };

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    // beta.32 openOysterunUpdateConfirmation (index.template.html:30985-31021).
    openUpdateConfirmation(update: OysterunUpdateStatusPayload | null) {
      if (state.running || isOysterunUpdateOperationBlocking(update)) return;
      if (update?.update_supported !== true || update?.update_available !== true) return;
      set({
        mode: '', confirmationVisible: true, confirmationMode: 'latest', handoff: null,
        confirmationCurrentVersion: update.current_version || 'the current version',
        confirmationTargetVersion: update.newest_version || update.latest_version || 'the newest version',
        confirmationRecoveryAction: null,
        status: HOST_UPDATE_CONFIRM_STATUS_COPY, error: '',
      });
    },
    // P439: unfinished lifecycle operations continue through the same visible
    // confirmation and restart handoff as ordinary updates. The action is
    // frozen here so a background status refresh cannot change what is being
    // confirmed.
    openRecoveryConfirmation(update: OysterunUpdateStatusPayload | null) {
      if (state.running) return;
      const action = update?.recovery_plan?.user_action;
      const kind = String(action?.kind || '');
      if (!action || !isHostLifecycleRecoveryMode(kind)) return;
      set({
        mode: '', confirmationVisible: true, confirmationMode: kind, handoff: null,
        confirmationCurrentVersion: update?.current_version || 'the current version',
        confirmationTargetVersion: action.target_version || String(update?.update_operation?.target_version || update?.update_operation?.last_working_version || 'the retained version'),
        confirmationRecoveryAction: { ...action },
        status: '', error: '',
      });
    },
    // beta.32 cancelOysterunUpdateConfirmation.
    cancelUpdateConfirmation,
    closeResult,
    // beta.32 runOysterunBetaUpdate (index.template.html:31024-31060): Install Beta & Restart
    // opens the same confirmation card for the exact npm beta version.
    openBetaConfirmation(update: OysterunUpdateStatusPayload | null, betaUpdate: OysterunUpdateStatusPayload | null) {
      if (state.running || isOysterunUpdateOperationBlocking(update)) return;
      if (!isOysterunBetaInstallAvailable(betaUpdate)) return;
      const targetVersion = String(betaUpdate?.beta_version || betaUpdate?.target_version || '');
      if (!targetVersion) return;
      set({
        mode: '', confirmationVisible: true, confirmationMode: 'beta', handoff: null,
        confirmationCurrentVersion: betaUpdate?.current_version || 'the current version',
        confirmationTargetVersion: targetVersion,
        confirmationRecoveryAction: null,
        status: HOST_BETA_CONFIRM_STATUS_COPY, error: '',
      });
    },
    // beta.32 confirmOysterunUpdateRestart (index.template.html:31203-31338).
    confirmUpdate(update: OysterunUpdateStatusPayload | null, betaUpdate: OysterunUpdateStatusPayload | null = null) {
      if (!state.confirmationVisible || state.running) return;
      const mode: HostUpdateConfirmationMode = state.confirmationMode === 'beta' ? 'beta'
        : isHostLifecycleRecoveryMode(state.confirmationMode) ? state.confirmationMode : 'latest';
      const recoveryConfirmation = isHostLifecycleRecoveryMode(mode);
      if (isOysterunUpdateOperationBlocking(update) && !recoveryConfirmation) return;
      const canRun = recoveryConfirmation
        ? update?.recovery_plan?.user_action?.kind === mode
        : mode === 'beta'
        ? isOysterunBetaInstallAvailable(betaUpdate)
        : update?.update_supported === true && update?.update_available === true;
      if (!canRun) {
        cancelUpdateConfirmation();
        return;
      }
      const previousOperationIds = [update?.update_operation?.operation_id, betaUpdate?.update_operation?.operation_id]
        .filter(Boolean).map(String);
      set({
        mode, confirmationVisible: false, running: true, requestPending: true, handoff: null, ownOperationId: '',
        status: recoveryConfirmation ? 'Preparing recovery and restart...' : HOST_UPDATE_PREPARING_COPY, error: '',
      });
      void run(
        mode,
        recoveryConfirmation ? '/admin/lifecycle-run' : mode === 'beta' ? '/admin/update-beta-run' : '/admin/update-run',
        recoveryConfirmation ? JSON.stringify({ kind: mode }) : JSON.stringify({
          expected_current_version: state.confirmationCurrentVersion,
          expected_target_version: state.confirmationTargetVersion,
        }),
        previousOperationIds,
        update,
      );
    },
    // beta.32 restartHostFromPreferences (index.template.html:30685-30742).
    restartHost(update: OysterunUpdateStatusPayload | null) {
      if (state.mode === 'restart' && state.running) return;
      const previousOperationIds = [update?.update_operation?.operation_id].filter(Boolean).map(String);
      set({
        mode: 'restart', confirmationVisible: false, running: true, requestPending: true, handoff: null, ownOperationId: '',
        status: HOST_RESTART_PREPARING_COPY, error: '',
      });
      void run('restart', '/dev/restart-host', '{}', previousOperationIds, update);
    },
    // Unmount (or the sign-in gate replacing the page) stops every timer and
    // ignores late answers; a remount starts from the idle state.
    dispose() {
      generation += 1;
      clearHandoffTimer();
      clearRequestPendingTimer();
      state = IDLE_HOST_RESTART_HANDOFF_STATE;
    },
  };
}

export type HostRestartHandoffController = ReturnType<typeof createHostRestartHandoffController>;

// Host Preferences owns one controller for both lifecycle actions.
export function useHostRestartHandoff(): [HostRestartHandoffState, HostRestartHandoffController] {
  const controllerRef = useRef<HostRestartHandoffController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createHostRestartHandoffController({
      request: requestOysterunSessionSurface,
      errorText: oysterunHostPageErrorText,
      enterRestartGate: enterOysterunHostRestartGate,
      isSignInRejected: isOysterunHostRequestSignInRejected,
      expireSession: expireOysterunHostSession,
      setTimeout: (fn, ms) => window.setTimeout(fn, ms),
      clearTimeout: (handle) => window.clearTimeout(handle as number),
      now: () => Date.now(),
      isPageHidden: () => document.visibilityState === 'hidden',
      notifyRefusal: (message, helpUrl) => showOysterunShellNotice(message, {
        error: true,
        dedupeKey: `lifecycle-refusal:${message}`,
        // A real link: iPhone Safari followed window.open in the same page and
        // left Host Preferences (Owner walk 2026-11-04, F1).
        ...(helpUrl ? { action: { label: OYSTERUN_UPDATE_HELP_LINK_LABEL, href: helpUrl } } : {}),
      }),
    });
  }
  const controller = controllerRef.current;
  const [state, setState] = useState(controller.getState());
  useEffect(() => {
    const unsubscribe = controller.subscribe(() => setState(controller.getState()));
    setState(controller.getState());
    return unsubscribe;
  }, [controller]);
  useEffect(() => () => controller.dispose(), [controller]);
  return [state, controller];
}
