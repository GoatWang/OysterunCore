// P516: chip and picker text for the live model switch; the palette's
// "Switch model…" belongs to one live Session.
import assert from 'node:assert/strict';
import test from 'node:test';
import { modelSelectionLabel, modelSelectionLabelParts, modelSwitchStatusText } from './modelSwitchText';
import {
  filterShortcutCommandsForFunctionPage,
  filterShortcutCommandsForReadOnlyChat,
} from './shortcutPalette';

const models = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5', reasoning_effort_options: ['low', 'high'] },
  { id: 'claude-fable-5-1', label: 'Fable 5.1', reasoning_effort_options: ['low', 'high'] },
];
const view = (modelSwitch: Record<string, unknown>) => ({
  provider: 'claude',
  models,
  model_switch: {
    supported: true,
    reasoning_effort_supported: true,
    state: 'stable',
    current: { model: 'claude-opus-5-5', reasoning_effort: 'high' },
    requested: null,
    request_id: null,
    persist_config: false,
    error: null,
    last_result: null,
    ...modelSwitch,
  },
}) as Parameters<typeof modelSwitchStatusText>[0];

test('P516 chip label uses the catalog label and the effort', () => {
  assert.equal(modelSelectionLabel({ model: 'claude-opus-5-5', reasoning_effort: 'high' }, models), 'Opus 5.5 · high');
  assert.equal(modelSelectionLabel({ model: 'unlisted', reasoning_effort: null }, models), 'unlisted');
  assert.equal(
    modelSelectionLabel({ model: 'gpt-5.6-sol', reasoning_effort: 'medium' }, models, { 'gpt-5.6-sol': 'GPT-5.6 Sol' }),
    'GPT-5.6 Sol · medium'
  );
  assert.equal(modelSelectionLabel(null, models), 'Default model');
});

test('P577 chip label parts: the model alone, then " · effort"', () => {
  assert.deepEqual(modelSelectionLabelParts({ model: 'claude-opus-5-5', reasoning_effort: 'high' }, models), {
    model: 'Opus 5.5',
    effort: ' · high',
  });
  assert.deepEqual(modelSelectionLabelParts({ model: 'unlisted', reasoning_effort: null }, models), {
    model: 'unlisted',
    effort: '',
  });
  assert.deepEqual(modelSelectionLabelParts(null, models), { model: 'Default model', effort: '' });
});

test('P516 status text for pending, applying, failed and stable', () => {
  const requested = { model: 'claude-fable-5-1', reasoning_effort: 'low' };
  assert.equal(modelSwitchStatusText(view({})), null);
  assert.equal(
    modelSwitchStatusText(view({ state: 'pending', requested })),
    'Switches to Fable 5.1 · low after this turn'
  );
  assert.equal(modelSwitchStatusText(view({ state: 'applying', requested })), 'Switching to Fable 5.1 · low…');
  assert.equal(
    modelSwitchStatusText(view({ state: 'failed', requested, error: { code: 'x', message: 'refused' } })),
    'Could not switch to Fable 5.1 · low: refused. Still on Opus 5.5 · high.'
  );
});

test('P516 Switch model… is listed only for a live Session', () => {
  const commands = [
    { id: 'switch-model' as const, label: 'Switch model…', glyph: '⇄' },
    { id: 'open-full-text-search' as const, label: 'Open Full Text Search', glyph: '⌕' },
  ];
  assert.deepEqual(
    filterShortcutCommandsForFunctionPage(commands, { hasSession: true }).map((command) => command.id),
    ['open-full-text-search']
  );
  assert.deepEqual(
    filterShortcutCommandsForReadOnlyChat(commands).map((command) => command.id),
    ['open-full-text-search']
  );
});
