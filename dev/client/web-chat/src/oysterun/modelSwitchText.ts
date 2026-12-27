// P516: plain-text labels for the live model switch, shared by the Chat model
// chip and the Session Profile "Current model".
import type {
  OysterunModelCatalogEntry,
  OysterunModelSelection,
  OysterunSessionModelSwitchView,
} from './OysterunHostClient';

// P577: the model and its " · effort" apart, so a long model name can be shortened alone.
export function modelSelectionLabelParts(
  selection: OysterunModelSelection | null | undefined,
  models: readonly OysterunModelCatalogEntry[],
  hiddenLabels?: Readonly<Record<string, string>>
): { model: string; effort: string } {
  if (!selection?.model) return { model: 'Default model', effort: '' };
  const label =
    models.find((entry) => entry.id === selection.model)?.label ??
    hiddenLabels?.[selection.model] ??
    selection.model;
  return { model: label, effort: selection.reasoning_effort ? ` · ${selection.reasoning_effort}` : '' };
}

export function modelSelectionLabel(
  selection: OysterunModelSelection | null | undefined,
  models: readonly OysterunModelCatalogEntry[],
  hiddenLabels?: Readonly<Record<string, string>>
): string {
  const { model, effort } = modelSelectionLabelParts(selection, models, hiddenLabels);
  return `${model}${effort}`;
}

// The status line in parts; the model it names is shown in bold.
export function modelSwitchStatusParts(
  view: OysterunSessionModelSwitchView
): Array<{ text: string; strong?: boolean }> | null {
  const { model_switch: modelSwitch, models, hidden_model_labels: hiddenLabels } = view;
  const requested = modelSelectionLabel(modelSwitch.requested, models, hiddenLabels);
  if (modelSwitch.state === 'pending') {
    return [{ text: 'Switches to ' }, { text: requested, strong: true }, { text: ' after this turn' }];
  }
  if (modelSwitch.state === 'applying') {
    return [{ text: 'Switching to ' }, { text: requested, strong: true }, { text: '…' }];
  }
  if (modelSwitch.state === 'failed') {
    return [
      { text: 'Could not switch to ' },
      { text: requested, strong: true },
      {
        text: `: ${modelSwitch.error?.message ?? 'unknown error'}. Still on ${modelSelectionLabel(
          modelSwitch.current,
          models,
          hiddenLabels
        )}.`,
      },
    ];
  }
  return null;
}

export function modelSwitchStatusText(view: OysterunSessionModelSwitchView): string | null {
  return modelSwitchStatusParts(view)?.map((part) => part.text).join('') ?? null;
}

