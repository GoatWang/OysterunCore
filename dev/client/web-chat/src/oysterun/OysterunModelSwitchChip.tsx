// P516 (Owner 2026-11-12 Q1-Q3 A): the Chat header's model chip shows the live
// Session's confirmed model and effort and opens the card that switches them
// from the next turn. The palette's "Switch model…" clicks this chip.
// P534 (Owner D1-D6 A, 2026-11-14): the card has Model, Reasoning Effort and
// Save only, styled as the Session Profile card. Save follows the shared rule:
// enabled only on a change (or a ticked "Update .oysterun/config.json" in the
// Profile). While a switch is queued the fields show the queued model; saving
// another value replaces it, and the current model cancels it. No Cancel,
// Retry or Dismiss: a failure is one line until the next Save, and the chip
// shows a red "!" until the card is opened once.
import React, { MouseEventHandler, ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { OysterunChevron, OysterunSaveButton, OysterunSwitch } from './OysterunControls';
import { OYSTERUN_SAFE_AREA_POPOUT_CLASS } from './OysterunSafeArea';
import { oysterunTranslateUserError } from './oysterunUserError';
import FocusTrap from 'focus-trap-react';
import { Chip, Icon, Icons, PopOut, RectCords, Text } from 'folds';
import {
  modelSelectionLabel,
  modelSelectionLabelParts,
  modelSwitchStatusParts,
  modelSwitchStatusText,
} from './modelSwitchText';
import {
  getOysterunHostSessionModelSwitch,
  requestOysterunHostSessionModelSwitch,
  subscribeOysterunSessionData,
  type OysterunModelSwitch,
  type OysterunModelSwitchPersistResult,
  type OysterunSessionModelSwitchView,
} from './OysterunHostClient';

const PENDING_FALLBACK_REFRESH_MS = 5_000;

type ModelSwitchPickerProps = {
  sessionId: string;
  view: OysterunSessionModelSwitchView;
  showPersistConfig?: boolean;
  // Rows shown between Reasoning Effort and the folder tick (the Profile's
  // Permission Mode and Native Sandbox).
  afterFields?: ReactNode;
  onChanged: (view: OysterunSessionModelSwitchView) => void;
  onDraftDirtyChange?: (dirty: boolean) => void;
  onSaved?: (saved: {
    changed: boolean;
    persistResult: OysterunModelSwitchPersistResult | null;
    current?: OysterunModelSelection;
  }) => void;
};

// The values the fields start from: the queued model while a switch waits,
// otherwise the confirmed one (a failed request is not kept in the fields).
export function modelSwitchBaseline(modelSwitch: OysterunModelSwitch) {
  return modelSwitch.state === 'pending' && modelSwitch.requested
    ? modelSwitch.requested
    : modelSwitch.current;
}

// Remounts the picker when the Host state it starts from changes.
export function modelSwitchPickerKey(modelSwitch: OysterunModelSwitch) {
  const baseline = modelSwitchBaseline(modelSwitch);
  return [modelSwitch.state, modelSwitch.request_id, baseline.model, baseline.reasoning_effort].join('|');
}

// Shared by the Chat card and the Session Profile Provider Runtime block.
export function OysterunModelSwitchPicker({
  sessionId,
  view,
  showPersistConfig = false,
  afterFields,
  onChanged,
  onDraftDirtyChange,
  onSaved,
}: ModelSwitchPickerProps) {
  const { model_switch: modelSwitch, models, hidden_model_labels: hiddenModelLabels } = view;
  const baseline = modelSwitchBaseline(modelSwitch);
  const effortOptionsFor = (modelId: string | null | undefined) =>
    modelSwitch.reasoning_effort_supported
      ? models.find((candidate) => candidate.id === modelId)?.reasoning_effort_options ?? []
      : [];
  const effortFor = (modelId: string | null | undefined, preferred: string | null | undefined) => {
    const options = effortOptionsFor(modelId);
    if (options.length === 0) return '';
    if (preferred && options.includes(preferred)) return preferred;
    const entry = models.find((candidate) => candidate.id === modelId);
    return entry?.default_reasoning_effort && options.includes(entry.default_reasoning_effort)
      ? entry.default_reasoning_effort
      : options[0];
  };
  const baselineModel = baseline.model ?? '';
  const baselineModelAvailable =
    Boolean(baselineModel) && models.some((candidate) => candidate.id === baselineModel);
  const baselineEffort = effortFor(baselineModel, baseline.reasoning_effort);
  const [model, setModel] = useState(baselineModel);
  const [effort, setEffort] = useState(baselineEffort);
  // P878: preserve the Session's previous (or user-selected) Reasoning Effort across model changes,
  // even when the baseline model is absent/hidden or an intermediate model has no effort options.
  const [preferredEffort, setPreferredEffort] = useState(baseline.reasoning_effort ?? '');
  const effortOptions = effortOptionsFor(model);
  const [persistConfig, setPersistConfig] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const applying = modelSwitch.state === 'applying';
  const selectedModelAvailable =
    Boolean(model) && models.some((candidate) => candidate.id === model);
  const unavailableLabelFor = (modelId: string) =>
    `${hiddenModelLabels?.[modelId] ?? modelId} (unavailable)`;
  const unavailableBaselineLabel = baselineModel
    ? unavailableLabelFor(baselineModel)
    : models.length > 0
      ? 'Select a model'
      : 'No models available';
  const changed =
    selectedModelAvailable &&
    (model !== baselineModel || (effortOptions.length > 0 && effort !== baselineEffort));
  const draftDirty = Boolean(busy || changed || persistConfig);
  useEffect(() => {
    onDraftDirtyChange?.(draftDirty);
  }, [draftDirty, onDraftDirtyChange]);
  useEffect(
    () => () => {
      onDraftDirtyChange?.(false);
    },
    [onDraftDirtyChange]
  );
  const statusParts = modelSwitchStatusParts(view);
  const save = async () => {
    if (busy || applying || !selectedModelAvailable) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await requestOysterunHostSessionModelSwitch(sessionId, {
        model,
        reasoning_effort: effortOptions.length > 0 ? effort : null,
        persist_config: persistConfig,
      });
      // Shared Save rule: after a save the folder tick clears and Save is off again.
      setPersistConfig(false);
      onSaved?.({
        changed: result.changed !== false,
        persistResult: result.persist_config_result ?? null,
        current: result.current,
      });
      onChanged(await getOysterunHostSessionModelSwitch(sessionId));
    } catch (caught) {
      setError(oysterunTranslateUserError(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="oysterun-model-switch-fields" data-oysterun-model-switch-picker="true">
      {statusParts ? (
        <div
          className={`oysterun-model-switch-status${modelSwitch.state === 'failed' ? ' failed' : ''}`}
          data-oysterun-model-switch-state={modelSwitch.state}
          role={modelSwitch.state === 'failed' ? 'alert' : undefined}
        >
          {statusParts.map((part, index) =>
            part.strong ? <strong key={index}>{part.text}</strong> : <React.Fragment key={index}>{part.text}</React.Fragment>
          )}
        </div>
      ) : null}
      <label>
        <span>Model</span>
        <select
          value={model}
          disabled={busy || applying || models.length === 0}
          onChange={(event) => {
            const nextModel = event.target.value;
            setModel(nextModel);
            setEffort(effortFor(nextModel, preferredEffort));
          }}
          data-oysterun-model-switch-model="true"
        >
          {!baselineModelAvailable ? (
            <option
              key={baselineModel ? `__unavailable__${baselineModel}` : '__empty__'}
              value={baselineModel}
              disabled
              data-oysterun-model-switch-unavailable-option="true"
            >
              {unavailableBaselineLabel}
            </option>
          ) : null}
          {!selectedModelAvailable && model && model !== baselineModel ? (
            <option
              key={`__unavailable__${model}`}
              value={model}
              disabled
              data-oysterun-model-switch-unavailable-option="true"
            >
              {unavailableLabelFor(model)}
            </option>
          ) : null}
          {models.map((candidate) => (
            <option key={candidate.id} value={candidate.id}>{candidate.label}</option>
          ))}
        </select>
      </label>
      {effortOptions.length > 0 ? (
        <label>
          <span>Reasoning Effort</span>
          <select
            value={effort}
            disabled={busy || applying}
            onChange={(event) => {
              setEffort(event.target.value);
              setPreferredEffort(event.target.value);
            }}
            data-oysterun-model-switch-effort="true"
          >
            {effortOptions.map((option) => (
              <option key={option} value={option}>{option}</option>
            ))}
          </select>
        </label>
      ) : null}
      {afterFields}
      <div className="oysterun-profile-native-value oysterun-profile-native-action-stack">
        {showPersistConfig ? (
          <label className="oysterun-profile-toggle">
            <span><strong>Update .oysterun/config.json</strong></span>
            <OysterunSwitch
              checked={persistConfig}
              disabled={busy || applying}
              onChange={(event) => setPersistConfig(event.target.checked)}
              data-oysterun-model-switch-persist-config="true"
            />
          </label>
        ) : null}
        {error ? (
          <div className="oysterun-profile-native-hint oysterun-profile-native-warning" role="alert">{error}</div>
        ) : null}
        <OysterunSaveButton
          disabled={busy || applying || !selectedModelAvailable || (!changed && !persistConfig)}
          onClick={() => void save()}
          data-oysterun-model-switch-apply="true"
        >
          Save
        </OysterunSaveButton>
      </div>
    </div>
  );
}

// The switch state arrives on the pushed Sessions collection row (P506 client
// state sync: push first). The catalog comes from one status read. A short
// poll is only a fallback while the page is visible and a switch is pending.
export function useOysterunSessionModelSwitch(sessionId: string | undefined) {
  const [view, setView] = useState<OysterunSessionModelSwitchView>();
  const refresh = useCallback(async () => {
    if (!sessionId) return;
    try {
      setView(await getOysterunHostSessionModelSwitch(sessionId));
    } catch {
      // The chip stays hidden until the Session status can be read.
    }
  }, [sessionId]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (!sessionId) return undefined;
    return subscribeOysterunSessionData((data) => {
      const row = data.session_rows.find((candidate) => candidate.session_id === sessionId) as
        | { model_switch?: OysterunModelSwitch | null }
        | undefined;
      const pushed = row?.model_switch;
      if (!pushed) return;
      setView((current) => (current ? { ...current, model_switch: pushed } : current));
    });
  }, [sessionId]);
  const state = view?.model_switch.state;
  useEffect(() => {
    if (state !== 'pending' && state !== 'applying') return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, PENDING_FALLBACK_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refresh, state]);
  return { view, setView, refresh };
}

// ROUND_20261117 walk W10C (Owner): where the focus goes when the card opens. A tap or click (detail >= 1) focuses the
// card itself: iOS opens a <select>'s native picker as soon as it takes the focus. Enter/Space (detail 0) focuses the
// Model list, as before, so keyboard use is unchanged.
export function modelSwitchCardInitialFocus(clickDetail: number): string {
  return clickDetail === 0 ? '[data-oysterun-model-switch-model]' : '[data-oysterun-model-switch-card]';
}

// D6 A: a failure turns the chip red until its card has been opened once.
const seenModelSwitchFailures = new Set<string>();

export function OysterunModelSwitchChip({ sessionId }: { sessionId: string }) {
  const { view, setView } = useOysterunSessionModelSwitch(sessionId);
  const [anchor, setAnchor] = useState<RectCords>();
  // W10C: a tap opens only the card (modelSwitchCardInitialFocus).
  const [initialFocus, setInitialFocus] = useState(modelSwitchCardInitialFocus(1));
  const [, setSeenRevision] = useState(0);
  const failedRequestId =
    view?.model_switch.state === 'failed' ? view.model_switch.request_id : null;
  // A failure that arrives while the card is open is seen there.
  if (anchor && failedRequestId) seenModelSwitchFailures.add(failedRequestId);
  const unseenFailure = Boolean(failedRequestId && !seenModelSwitchFailures.has(failedRequestId));
  const open: MouseEventHandler<HTMLButtonElement> = (event) => {
    if (failedRequestId) {
      seenModelSwitchFailures.add(failedRequestId);
      setSeenRevision((revision) => revision + 1);
    }
    setInitialFocus(modelSwitchCardInitialFocus(event.detail));
    setAnchor(event.currentTarget.getBoundingClientRect());
  };
  const label = useMemo(
    () => (view ? modelSelectionLabel(view.model_switch.current, view.models, view.hidden_model_labels) : ''),
    [view]
  );
  const labelParts = useMemo(
    () => (view ? modelSelectionLabelParts(view.model_switch.current, view.models, view.hidden_model_labels) : null),
    [view]
  );
  if (!view?.model_switch.supported) return null;
  const { state, requested } = view.model_switch;
  const queued = (state === 'pending' || state === 'applying') && requested?.model;
  const queuedLabel = queued
    ? view.models.find((entry) => entry.id === requested.model)?.label ??
      view.hidden_model_labels?.[requested.model] ??
      requested.model
    : '';
  return (
    <>
      <Chip
        variant={unseenFailure ? 'Critical' : queued ? 'Warning' : 'SurfaceVariant'}
        radii="Pill"
        onClick={open}
        after={<OysterunChevron variant="dropdown" size={14} expanded={Boolean(anchor)} />}
        aria-label={`Model: ${label}. Switch model`}
        aria-haspopup="dialog"
        title={modelSwitchStatusText(view) ?? 'Switch model'}
        data-oysterun-model-switch-chip="true"
        data-oysterun-model-switch-state={state}
        data-oysterun-model-switch-unseen-failure={unseenFailure ? 'true' : undefined}
      >
        {queued ? (
          <Text as="span" size="T200" truncate>
            {unseenFailure ? '! ' : ''}
            {label}
            {` → ${queuedLabel}`}
          </Text>
        ) : (
          // P577: a long model name is shortened; " · effort" stays.
          <Text as="span" size="T200" data-oysterun-model-switch-label="true" style={{ display: 'flex', minWidth: 0 }}>
            <Text as="span" size="Inherit" truncate style={{ minWidth: 0 }}>
              {unseenFailure ? '! ' : ''}
              {labelParts?.model}
            </Text>
            {labelParts?.effort ? (
              <Text as="span" size="Inherit" style={{ flexShrink: 0, whiteSpace: 'pre' }}>
                {labelParts.effort}
              </Text>
            ) : null}
          </Text>
        )}
      </Chip>
      <PopOut
        className={OYSTERUN_SAFE_AREA_POPOUT_CLASS}
        anchor={anchor}
        position="Bottom"
        align="Start"
        content={
          <FocusTrap
            focusTrapOptions={{
              initialFocus,
              fallbackFocus: '[data-oysterun-model-switch-card]',
              returnFocusOnDeactivate: true,
              onDeactivate: () => setAnchor(undefined),
              clickOutsideDeactivates: true,
            }}
          >
            <section
              className="oysterun-profile-card oysterun-model-switch-card"
              data-oysterun-model-switch-card="true"
              tabIndex={-1}
              aria-label="Current model"
            >
              <h2>Current model</h2>
              <div className="oysterun-profile-table">
                <OysterunModelSwitchPicker
                  key={modelSwitchPickerKey(view.model_switch)}
                  sessionId={sessionId}
                  view={view}
                  onChanged={(next) => {
                    setView(next);
                    // A queued switch (or a refusal) stays on screen in the card.
                    const { state: nextState } = next.model_switch;
                    if (nextState !== 'pending' && nextState !== 'failed') setAnchor(undefined);
                  }}
                />
              </div>
            </section>
          </FocusTrap>
        }
      />
    </>
  );
}
