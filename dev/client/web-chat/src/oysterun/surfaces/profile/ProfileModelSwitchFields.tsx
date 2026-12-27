// P516 / P534 (Owner D3, D5 A, 2026-11-14): inside the Session Profile's
// Provider Runtime block, Model and Reasoning Effort switch this running
// Session from its next turn, with the same fields and Save as the Chat model
// card. "Update .oysterun/config.json" also writes the folder default; ticked
// alone, Save writes the current model as the default without a switch. No
// "Default for new Sessions" line: the notice says what was saved.
import React, { ReactNode, useCallback, useEffect, useRef } from 'react';
import {
  OysterunModelSwitchPicker,
  modelSwitchPickerKey,
  useOysterunSessionModelSwitch,
} from '../../OysterunModelSwitchChip';
import { showOysterunShellNotice } from '../../OysterunShellNotice';
import { modelSelectionLabel } from '../../modelSwitchText';
import { useOysterunSettingsResync } from '../../useOysterunSettingsResync';

export function ProfileModelSwitchFields({
  sessionId,
  afterFields,
  onDraftDirtyChange,
}: {
  sessionId: string;
  afterFields?: ReactNode;
  onDraftDirtyChange?: (dirty: boolean) => void;
}) {
  const { view, setView, refresh } = useOysterunSessionModelSwitch(sessionId);
  // P825 H18: track mounted/seen async last_result IDs so we notify once when a newly applied switch persists config,
  // never replaying pre-existing last_result on mount and never falsely claiming success while pending.
  const seenAppliedPersistKeysRef = useRef<Set<string> | null>(null);
  // P506 G7: a switch made elsewhere reloads these fields.
  const resync = useCallback(() => {
    void refresh();
  }, [refresh]);
  useOysterunSettingsResync('session_profile', resync, sessionId);
  useEffect(() => {
    seenAppliedPersistKeysRef.current = null;
    onDraftDirtyChange?.(false);
  }, [sessionId, onDraftDirtyChange]);
  useEffect(() => {
    if (!view?.model_switch.supported) onDraftDirtyChange?.(false);
  }, [view?.model_switch.supported, onDraftDirtyChange]);
  useEffect(
    () => () => {
      onDraftDirtyChange?.(false);
    },
    [onDraftDirtyChange]
  );
  useEffect(() => {
    if (!view) return;
    const lastResult = view.model_switch.last_result;
    const resultKey = lastResult
      ? lastResult.request_id ||
        `${lastResult.at}|${lastResult.outcome}|${lastResult.to?.model || ''}|${lastResult.to?.reasoning_effort || ''}`
      : '';
    if (seenAppliedPersistKeysRef.current === null) {
      const initial = new Set<string>();
      if (resultKey) initial.add(resultKey);
      seenAppliedPersistKeysRef.current = initial;
      return;
    }
    if (
      lastResult &&
      resultKey &&
      !seenAppliedPersistKeysRef.current.has(resultKey) &&
      lastResult.outcome === 'applied' &&
      lastResult.persist_config?.status === 'saved' &&
      lastResult.to
    ) {
      seenAppliedPersistKeysRef.current.add(resultKey);
      showOysterunShellNotice(
        `Saved ${modelSelectionLabel(lastResult.to, view.models, view.hidden_model_labels)} as the default for new Sessions in this folder.`
      );
    }
  }, [view]);
  if (!view?.model_switch.supported) return null;
  const persist = view.model_switch.last_result?.persist_config;
  return (
    <>
      <OysterunModelSwitchPicker
        // A switch confirmed or queued elsewhere resets the fields.
        key={modelSwitchPickerKey(view.model_switch)}
        sessionId={sessionId}
        view={view}
        showPersistConfig
        afterFields={afterFields}
        onChanged={setView}
        onDraftDirtyChange={onDraftDirtyChange}
        onSaved={({ changed, persistResult, current }) => {
          if (!persistResult || changed) return;
          if (persistResult.status === 'saved') {
            showOysterunShellNotice(
              `Saved ${modelSelectionLabel(current ?? view.model_switch.current, view.models, view.hidden_model_labels)} as the default for new Sessions in this folder.`
            );
          } else {
            showOysterunShellNotice(persistResult.message ?? 'Folder settings were not saved.', { error: true });
          }
        }}
      />
      {persist?.status && persist.status !== 'saved' && persist.message ? (
        <div
          className="oysterun-profile-native-value oysterun-profile-native-hint oysterun-profile-native-warning"
          data-oysterun-profile-model-persist-result={persist.status}
        >
          {persist.message}
        </div>
      ) : null}
    </>
  );
}
