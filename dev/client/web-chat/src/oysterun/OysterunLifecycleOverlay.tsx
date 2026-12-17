import React from 'react';

import {
  LIFECYCLE_PROGRESS_LABELS,
  isHostLifecycleRecoveryMode,
  type HostRestartHandoffState,
  type OysterunUpdateOperation,
  type OysterunUpdateStatusPayload,
} from './OysterunHostRestartHandoff';
import type { OysterunLifecycleResult } from './OysterunLifecycleResult';
import { OysterunOverlay, type OysterunOverlayAction } from './OysterunOverlay';
import '../../../session-data/oysterun-lifecycle-overlay.css';

// P450 final UI (Owner 2026-11-01, with P437): Update & Restart, Install Beta
// & Restart, Restart Host and "Go back to <version>" run in one overlay:
// confirm -> step progress -> restart countdown -> reconnecting -> result.
// All wording is here so an Owner wording change touches one place.
export const P450_LIFECYCLE_OVERLAY_COPY = {
  confirmUpdateTitle: 'Update Oysterun?',
  confirmBetaTitle: 'Install Oysterun beta?',
  // Manager suggestion pending Owner Q2 (P437 keeps this page signed in).
  confirmLead: 'Oysterun updates and then restarts the Host, which takes about a minute. This page stays signed in and shows the result here. If you come back after more than 10 minutes, you will need to sign in again.',
  confirmBetaLead: 'Oysterun installs this beta and then restarts the Host, which takes about a minute. This page stays signed in and shows the result here. If you come back after more than 10 minutes, you will need to sign in again.',
  confirmNote: 'Existing Sessions are restored after the restart. Active replies, terminal commands, loop turns and scheduler work may be interrupted and are not replayed.',
  confirmBetaWarning: 'Beta builds may be unstable. This installs the exact npm beta version shown above.',
  currentVersionLabel: 'Current version',
  newVersionLabel: 'New version',
  goBackVersionLabel: 'Go back to',
  targetVersionLabel: 'Target version',
  confirmUpdateAction: 'Confirm Update & Restart',
  confirmBetaAction: 'Confirm Beta Install & Restart',
  cancelAction: 'Cancel',
  updatingTitle: 'Updating Oysterun',
  installingBetaTitle: 'Installing Oysterun beta',
  restartingHostTitle: 'Restarting the Host',
  repairingTitle: 'Repairing Oysterun',
  completingUpdateTitle: (version: string) =>
    version ? `Completing update to ${version}` : 'Completing update',
  goingBackTitle: (version: string) =>
    version ? `Going back to ${version}` : 'Going back to the previous version',
  progressLead: (from: string, to: string) =>
    from && to && from === to
      ? `Reinstalling ${to}. Keep this page open; you do not need to do anything.`
      : `From ${from} to ${to}. Keep this page open; you do not need to do anything.`,
  restartProgressLead: 'Keep this page open; you do not need to do anything.',
  // P772: once a step shows ✕ the page no longer says nothing is needed.
  failedStepLead: 'A step did not finish. Oysterun is still checking the Host; this page shows the result and what to do when that check ends.',
  preparing: 'Preparing...',
  progressNext: 'Next: the Host restarts. This page stays signed in and reconnects by itself.',
  countdownTitle: 'Restarting Oysterun',
  countdownLeadUpdate: (target: string) => `${target} is installed and checked. The Host restarts now.`,
  countdownLeadRestart: 'Your Sessions are saved. The Host restarts now.',
  countdownNote: 'You stay signed in. Keep this page open; it reconnects by itself when the Host is back, usually within a minute.',
  reconnectingLead: 'The Host is restarting. Keep this page open; it reconnects by itself and shows the result here.',
  reconnectingNote: 'If the Host takes longer than 10 minutes to come back, you will need to sign in again.',
  stayedSignedIn: 'You stayed signed in.',
  allStepsFinished: (total: number) => `All ${total} steps finished`,
  doneAction: 'Done',
  closeAction: 'Close',
} as const;

type StepState = 'complete' | 'running' | 'failed' | 'pending';
export type LifecycleOverlaySteps = {
  headline: string;
  status: 'running' | 'failed' | 'complete';
  kind: 'update' | 'restart';
  steps: Array<{ number: number; label: string; state: StepState }>;
};

export type LifecycleOverlayView = {
  phase: 'confirm' | 'progress' | 'countdown' | 'reconnecting' | 'result';
  title: string;
  lead: React.ReactNode;
  versions: Array<[string, string]>;
  notes: string[];
  warning: string;
  countdown: string;
  box: { title: string; lines: string[] } | null;
  steps: LifecycleOverlaySteps | null;
  actions: Array<{ id: string; label: string; kind: 'primary' | 'secondary'; run: 'confirm' | 'cancel' | 'close' }>;
};

// P450 final UI: the overlay title is the outcome alone ("Update did not
// succeed"); the notice headline also says which version is running, which
// the overlay's next line already says.
function overlayResultTitle(result: OysterunLifecycleResult): string {
  const [first, ...rest] = result.headline.split(/(?<=\.)\s+/);
  const restated = rest.join(' ');
  return restated && result.summary.startsWith(restated) ? first.replace(/\.$/, '') : result.headline;
}

function staticSteps(kind: 'update' | 'restart', current: number, status: 'running' | 'failed' | 'complete', headline: string): LifecycleOverlaySteps {
  const labels = LIFECYCLE_PROGRESS_LABELS[kind];
  return {
    kind,
    status,
    headline,
    steps: labels.map((label, index) => {
      const number = index + 1;
      const state: StepState = status === 'complete' || number < current ? 'complete'
        : number > current ? 'pending' : status === 'failed' ? 'failed' : 'running';
      return { number, label, state };
    }),
  };
}

function operationSteps(operation: OysterunUpdateOperation | null | undefined, nowMs: number): LifecycleOverlaySteps | null {
  const progress = operation?.lifecycle_progress;
  const kind = progress?.kind;
  if (!kind || !(kind in LIFECYCLE_PROGRESS_LABELS) || !Number.isInteger(progress?.current_step)) return null;
  const labels = LIFECYCLE_PROGRESS_LABELS[kind];
  const current = Math.min(Math.max(Number(progress.current_step), 1), labels.length);
  const startedAt = Date.parse(String(progress.stage_started_at || ''));
  const seconds = Number.isFinite(startedAt) ? Math.max(0, Math.floor((nowMs - startedAt) / 1000)) : 0;
  const status = progress.status === 'failed' ? 'failed' : progress.status === 'complete' ? 'complete' : 'running';
  return staticSteps(kind, current, status, status === 'complete' ? P450_LIFECYCLE_OVERLAY_COPY.allStepsFinished(labels.length)
    : `Step ${current} of ${labels.length} · ${labels[current - 1]}${status === 'running' ? ` · ${seconds} s` : ''}`);
}

function resultSteps(result: OysterunLifecycleResult): LifecycleOverlaySteps | null {
  const total = LIFECYCLE_PROGRESS_LABELS[result.kind].length;
  if (result.failed_step) {
    const step = result.failed_step;
    return staticSteps(result.kind, step.number, 'failed', `Stopped at step ${step.number} of ${step.total}: ${step.label}`);
  }
  if (result.outcome === 'succeeded' || result.outcome === 'succeeded_with_problem') {
    return staticSteps(result.kind, total, 'complete', P450_LIFECYCLE_OVERLAY_COPY.allStepsFinished(total));
  }
  return null;
}

/** The overlay for the page's own lifecycle action, or null when closed. */
export function describeOysterunLifecycleOverlay({
  state,
  update,
  nowMs,
  reconnectState = 'restored',
}: {
  state: HostRestartHandoffState;
  update: OysterunUpdateStatusPayload | null;
  nowMs: number;
  // P437 useOysterunHostAuthReconnectState: the only source for whether this
  // page is still signed in across the restart.
  reconnectState?: 'reconnecting' | 'restored' | 'expired';
}): LifecycleOverlayView | null {
  if (reconnectState === 'expired') return null;
  const copy = P450_LIFECYCLE_OVERLAY_COPY;
  const mode = state.handoff?.mode || state.mode || state.confirmationMode;
  const restart = mode === 'restart';
  const restartOnlyRecovery = mode === 'restart_only';
  const isRestartKind = restart || restartOnlyRecovery;
  const beta = mode === 'beta';
  const recovery = isHostLifecycleRecoveryMode(String(mode || ''));
  const recoveryAction = state.confirmationRecoveryAction;
  const from = state.confirmationCurrentVersion || String(update?.current_version || '');
  const to = state.confirmationTargetVersion || String(update?.newest_version || '');
  const recoveryTarget = recoveryAction?.target_version || to;
  const base = { versions: [] as Array<[string, string]>, notes: [] as string[], warning: '', countdown: '', box: null, steps: null, actions: [] };
  const result = state.result;
  if (result) {
    const success = result.severity === 'success';
    const lead = [result.summary, ...(success ? result.details : []),
      ...(success && result.restart_attempted ? [copy.stayedSignedIn] : [])].join(' ');
    return { ...base, phase: 'result', title: overlayResultTitle(result), lead,
      box: success ? null : { title: result.details[0] || result.reason || '', lines: result.details.slice(1) },
      steps: resultSteps(result),
      actions: [{ id: 'host-lifecycle-result-close-btn', label: success ? copy.doneAction : copy.closeAction, kind: 'primary', run: 'close' }] };
  }
  if (state.confirmationVisible) {
    if (recovery && recoveryAction) {
      // P825 H33: accurately distinguish all 4 HostLifecycleRecoveryMode values.
      const recoveryVersions: Array<[string, string]> = restartOnlyRecovery
        ? (from ? [[copy.currentVersionLabel, from]] : [])
        : [
            [copy.currentVersionLabel, from],
            [
              mode === 'restore_and_restart' ? copy.goBackVersionLabel : copy.targetVersionLabel,
              recoveryTarget,
            ],
          ];
      return { ...base, phase: 'confirm', title: recoveryAction.title || recoveryAction.label || '',
        lead: recoveryAction.confirmation || '',
        versions: recoveryVersions,
        actions: [
          { id: 'host-update-confirm-run-btn', label: recoveryAction.label || '', kind: 'primary', run: 'confirm' },
          { id: 'host-update-confirm-cancel-btn', label: copy.cancelAction, kind: 'secondary', run: 'cancel' },
        ] };
    }
    return { ...base, phase: 'confirm', title: beta ? copy.confirmBetaTitle : copy.confirmUpdateTitle,
      lead: beta ? copy.confirmBetaLead : copy.confirmLead,
      versions: [[copy.currentVersionLabel, from], [copy.newVersionLabel, to]],
      notes: [copy.confirmNote], warning: beta ? copy.confirmBetaWarning : '',
      actions: [
        { id: 'host-update-confirm-run-btn', label: beta ? copy.confirmBetaAction : copy.confirmUpdateAction, kind: 'primary', run: 'confirm' },
        { id: 'host-update-confirm-cancel-btn', label: copy.cancelAction, kind: 'secondary', run: 'cancel' },
      ] };
  }
  if (!state.running) return null;
  // Progress belongs only to the operation this page started; until the Host
  // reports it, the latest status still carries the previous operation.
  const ownOperation = (payload: OysterunUpdateStatusPayload | null) => {
    const operation = payload?.update_operation || null;
    return state.ownOperationId && String(operation?.operation_id || '') === state.ownOperationId ? operation : null;
  };
  const operation = ownOperation(state.update) || ownOperation(update);
  const kind: 'update' | 'restart' = isRestartKind ? 'restart' : 'update';
  if (state.reconnecting || (reconnectState === 'reconnecting' && state.running)) {
    const total = LIFECYCLE_PROGRESS_LABELS[kind].length;
    return { ...base, phase: 'reconnecting', title: copy.countdownTitle, lead: copy.reconnectingLead,
      notes: [copy.reconnectingNote],
      steps: staticSteps(kind, total, 'running', `Step ${total} of ${total} · ${LIFECYCLE_PROGRESS_LABELS[kind][total - 1]}`) };
  }
  if (state.handoff) {
    const total = LIFECYCLE_PROGRESS_LABELS[kind].length;
    return { ...base, phase: 'countdown', title: copy.countdownTitle,
      lead: isRestartKind ? copy.countdownLeadRestart : copy.countdownLeadUpdate(recovery ? recoveryTarget : to),
      countdown: `The Host restarts in ${state.handoff.countdownSeconds} seconds.`, notes: [copy.countdownNote],
      steps: staticSteps(kind, total - 1, 'running', `Step ${total - 1} of ${total} · ${LIFECYCLE_PROGRESS_LABELS[kind][total - 2]}`) };
  }
  const title = isRestartKind
    ? copy.restartingHostTitle
    : mode === 'repair_and_restart'
    ? copy.repairingTitle
    : mode === 'complete_update_and_restart'
    ? copy.completingUpdateTitle(recoveryTarget)
    : mode === 'restore_and_restart'
    ? copy.goingBackTitle(recoveryTarget)
    : beta
    ? copy.installingBetaTitle
    : copy.updatingTitle;
  const steps = operationSteps(operation, nowMs);
  return { ...base, phase: 'progress', title,
    lead: steps?.status === 'failed' ? copy.failedStepLead
      : isRestartKind ? copy.restartProgressLead : copy.progressLead(from, recovery ? recoveryTarget : to),
    notes: steps?.status === 'failed' ? [] : [copy.progressNext], steps };
}

function Steps({ steps }: { steps: LifecycleOverlaySteps }) {
  return <div className={`lifecycle-stage-progress lifecycle-stage-progress-${steps.status === 'complete' ? 'running' : steps.status}`} id="host-lifecycle-overlay-steps" data-progress-kind={steps.kind}>
    <div className="lifecycle-stage-progress-headline">{steps.headline}</div>
    <div className="usage-track lifecycle-stage-progress-track" aria-hidden="true" style={{ gridTemplateColumns: `repeat(${steps.steps.length}, minmax(0, 1fr))` }}>
      {steps.steps.map((step) => <i className={`lifecycle-stage-progress-segment lifecycle-stage-progress-segment-${step.state}`} key={step.number} />)}
    </div>
    <ol className="lifecycle-stage-progress-list">
      {steps.steps.map((step) => <li className={`lifecycle-stage-progress-step lifecycle-stage-progress-step-${step.state}`} key={step.number}>
        <span className="lifecycle-stage-progress-icon" aria-hidden="true">{step.state === 'complete' ? '✓' : step.state === 'failed' ? '✕' : step.state === 'pending' ? '○' : <span className="host-update-progress-spinner" />}</span>
        <span>{step.label}</span>
      </li>)}
    </ol>
  </div>;
}

export function OysterunLifecycleOverlay({ view, onConfirm, onCancel, onClose, busy = false }: {
  view: LifecycleOverlayView | null;
  onConfirm: () => void;
  onCancel: () => void;
  onClose: () => void;
  busy?: boolean;
}) {
  if (!view) return null;
  const actions: OysterunOverlayAction[] = view.actions.map((action) => ({
    label: action.label,
    kind: action.kind,
    disabled: busy && action.run === 'confirm',
    onClick: action.run === 'confirm' ? onConfirm : action.run === 'cancel' ? onCancel : onClose,
    buttonProps: { id: action.id },
  }));
  return <OysterunOverlay open title={view.title} actions={actions} labelledBy="host-lifecycle-overlay-title" testId="host-lifecycle-overlay">
    <div className="host-lifecycle-overlay" data-phase={view.phase} id="host-lifecycle-overlay-body">
      <p className="host-lifecycle-overlay-lead" id="host-lifecycle-overlay-lead">{view.lead}</p>
      {view.versions.length ? <dl className="host-lifecycle-overlay-versions">{view.versions.map(([label, value]) => <React.Fragment key={label}><dt>{label}</dt><dd className="mono-path">{value}</dd></React.Fragment>)}</dl> : null}
      {view.box ? <div className="host-lifecycle-overlay-problem" role="alert" id="host-lifecycle-overlay-problem"><strong>{view.box.title}</strong>{view.box.lines.map((line) => <span key={line}>{line}</span>)}</div> : null}
      {view.steps ? <Steps steps={view.steps} /> : view.phase === 'progress' ? <p className="host-lifecycle-overlay-note"><span className="host-update-progress-spinner" aria-hidden="true" /> {P450_LIFECYCLE_OVERLAY_COPY.preparing}</p> : null}
      {view.countdown ? <p className="host-lifecycle-overlay-countdown" id="host-lifecycle-overlay-countdown">{view.countdown}</p> : null}
      {view.warning ? <p className="host-lifecycle-overlay-note">{view.warning}</p> : null}
      {view.notes.map((note) => <p className="host-lifecycle-overlay-note" key={note}>{note}</p>)}
    </div>
  </OysterunOverlay>;
}
