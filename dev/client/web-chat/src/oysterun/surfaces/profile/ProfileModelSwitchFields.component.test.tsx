// Not a standalone test: it runs inside dev/client/web-chat/scripts/test-component-suite.mjs
// (landing tier), which bundles it with the Host-client fake
// ProfileModelSwitchFields.test-support.tsx and the jsdom window from
// scripts/component-test-env.mjs. Run that suite file through the isolation runner.
// P534 (Owner D1-D6 A, 2026-11-14): the Session Profile Provider Runtime model
// fields and the Chat model card share one Save rule (enabled only on a change
// or a ticked folder save); while a switch is queued the fields show the queued
// model, and saving another value replaces it (the current model cancels it);
// no Cancel, Retry or Dismiss; a failure is one line, and the chip is red with
// "!" until its card is opened once. No "Default for new Sessions" line.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { createRoot } from 'react-dom/client';
import TestRenderer, { act } from 'react-test-renderer';
import { ProfileModelSwitchFields } from './ProfileModelSwitchFields';
import { OysterunModelSwitchChip, modelSwitchCardInitialFocus } from '../../OysterunModelSwitchChip';

// The chip's popover and focus trap use these browser globals; the shared jsdom
// environment only exposes window and document.
Object.assign(globalThis, {
  MutationObserver: window.MutationObserver,
  getComputedStyle: window.getComputedStyle.bind(window),
  HTMLSelectElement: window.HTMLSelectElement,
  HTMLInputElement: window.HTMLInputElement,
  requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 0),
  cancelAnimationFrame: (handle: number) => clearTimeout(handle),
});

const sessionId = 'session-1';
const models = [
  { id: 'sonnet', label: 'Sonnet 5.5', reasoning_effort_options: ['low', 'high'] },
  { id: 'opus', label: 'Opus 5.5', reasoning_effort_options: ['low', 'high'] },
  { id: 'fable', label: 'Fable 5.1', reasoning_effort_options: ['low', 'high'] },
];
const current = { model: 'sonnet', reasoning_effort: 'high' };
const base = {
  supported: true,
  reasoning_effort_supported: true,
  current,
  persist_config: false,
  last_result: null,
};
const stable = { ...base, state: 'stable', requested: null, request_id: null, error: null };
const pending = { ...base, state: 'pending', requested: { model: 'opus', reasoning_effort: 'high' }, request_id: 'req-b', error: null };
const failed = {
  ...base,
  state: 'failed',
  requested: { model: 'opus', reasoning_effort: 'high' },
  request_id: 'req-f',
  error: { code: 'refused', message: 'the provider refused the model' },
};
const settle = async () => {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
};

const install = (modelSwitch: Record<string, unknown>, onRequest?: (body: Record<string, unknown>) => unknown) => {
  const runtime = {
    view: { provider: 'claude', models, model_switch: modelSwitch } as Record<string, unknown>,
    requests: [] as Array<{ kind: string; body?: Record<string, unknown> }>,
    notices: [] as Array<{ text: string; error: boolean }>,
    onRequest: onRequest ?? (() => ({ ...stable, changed: true })),
    listeners: new Set<(data: { session_rows: unknown[] }) => void>(),
  };
  globalThis.__p516ModelSwitchTestRuntime = runtime as never;
  return runtime;
};

const mountFields = async (modelSwitch: Record<string, unknown>, onRequest?: (body: Record<string, unknown>) => unknown) => {
  const runtime = install(modelSwitch, onRequest);
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(<ProfileModelSwitchFields sessionId={sessionId} />);
    await settle();
  });
  return { tree, runtime };
};
const text = (tree: TestRenderer.ReactTestRenderer) => JSON.stringify(tree.toJSON());
const marked = (tree: TestRenderer.ReactTestRenderer, marker: string) =>
  tree.root.find((node) => typeof node.type === 'string' && node.props[marker] === 'true');
const save = (tree: TestRenderer.ReactTestRenderer) => marked(tree, 'data-oysterun-model-switch-apply');
const choose = async (tree: TestRenderer.ReactTestRenderer, marker: string, value: string) => {
  await act(async () => {
    marked(tree, marker).props.onChange({ target: { value } });
    await settle();
  });
};
const tick = async (tree: TestRenderer.ReactTestRenderer, checked: boolean) => {
  await act(async () => {
    marked(tree, 'data-oysterun-model-switch-persist-config').props.onChange({ target: { checked } });
    await settle();
  });
};
const press = async (tree: TestRenderer.ReactTestRenderer) => {
  await act(async () => {
    save(tree).props.onClick();
    await settle();
  });
};

test('D2/D4: Save is enabled only by a change or the folder tick, and is named Save', async () => {
  const { tree } = await mountFields(stable);
  assert.equal(save(tree).props.disabled, true, 'nothing changed');
  assert.deepEqual(save(tree).children, ['Save']);
  await choose(tree, 'data-oysterun-model-switch-model', 'opus');
  assert.equal(save(tree).props.disabled, false, 'model changed');
  await choose(tree, 'data-oysterun-model-switch-model', 'sonnet');
  assert.equal(save(tree).props.disabled, true, 'changed back');
  await choose(tree, 'data-oysterun-model-switch-effort', 'low');
  assert.equal(save(tree).props.disabled, false, 'effort changed');
  await choose(tree, 'data-oysterun-model-switch-effort', 'high');
  await tick(tree, true);
  assert.equal(save(tree).props.disabled, false, 'folder tick alone');
  await tick(tree, false);
  assert.equal(save(tree).props.disabled, true, 'tick cleared');
  tree.unmount();
});

test('D2: a tick alone saves the current model as the folder default and says so', async () => {
  const { tree, runtime } = await mountFields(stable, () => ({
    ...stable,
    changed: false,
    persist_config_result: { status: 'saved', folder_provider: 'claude' },
  }));
  const folderSwitch = () => marked(tree, 'data-oysterun-model-switch-persist-config').props;
  assert.equal(folderSwitch().role, 'switch');
  assert.equal(folderSwitch().checked, false);
  assert.equal(folderSwitch()['aria-checked'], false);
  await tick(tree, true);
  assert.equal(folderSwitch().checked, true);
  assert.equal(folderSwitch()['aria-checked'], true);
  await press(tree);
  assert.deepEqual(runtime.requests.at(-1), {
    kind: 'request',
    body: { model: 'sonnet', reasoning_effort: 'high', persist_config: true },
  });
  assert.deepEqual(runtime.notices, [
    { text: 'Saved Sonnet 5.5 · high as the default for new Sessions in this folder.', error: false },
  ]);
  assert.equal(folderSwitch().checked, false, 'the tick clears');
  assert.equal(folderSwitch()['aria-checked'], false);
  assert.equal(save(tree).props.disabled, true, 'Save is off again');
  tree.unmount();
});

test('D6: while queued the fields show the queued model; C replaces it, the current model cancels it', async () => {
  const { tree, runtime } = await mountFields(pending);
  assert.match(text(tree), /Switches to .*Opus 5.5 · high.* after this turn/);
  assert.equal(marked(tree, 'data-oysterun-model-switch-model').props.value, 'opus', 'the queued model');
  assert.equal(save(tree).props.disabled, true, 'nothing changed from the queue');
  await choose(tree, 'data-oysterun-model-switch-model', 'fable');
  assert.equal(save(tree).props.disabled, false, 'a third model C is a change');
  await press(tree);
  assert.deepEqual(runtime.requests.at(-1)?.body, { model: 'fable', reasoning_effort: 'high', persist_config: false });
  await choose(tree, 'data-oysterun-model-switch-model', 'sonnet');
  assert.equal(save(tree).props.disabled, false, 'the current model A is a change from the queue');
  await press(tree);
  assert.deepEqual(runtime.requests.at(-1)?.body, { model: 'sonnet', reasoning_effort: 'high', persist_config: false });
  tree.unmount();
});

test('D6: no Cancel switch, Retry or Dismiss; a failure is one line and the fields show the current model', async () => {
  const queued = await mountFields(pending);
  assert.doesNotMatch(text(queued.tree), /Cancel switch|Retry|Dismiss/);
  queued.tree.unmount();
  const { tree } = await mountFields(failed);
  assert.match(text(tree), /Could not switch to .*Opus 5.5 · high.*: the provider refused the model. Still on Sonnet 5.5 · high./);
  assert.doesNotMatch(text(tree), /Cancel switch|Retry|Dismiss/);
  assert.equal(tree.root.findAll((node) => node.type === 'button').length, 1, 'Save is the only button');
  assert.equal(marked(tree, 'data-oysterun-model-switch-model').props.value, 'sonnet');
  assert.equal(save(tree).props.disabled, true);
  tree.unmount();
});

test('D3: no "Default for new Sessions" line', async () => {
  const { tree } = await mountFields(stable);
  assert.doesNotMatch(text(tree), /Default for new Sessions/);
  tree.unmount();
});

test('the fields are locked while a switch is applying', async () => {
  const { tree } = await mountFields({ ...pending, state: 'applying' });
  assert.equal(marked(tree, 'data-oysterun-model-switch-model').props.disabled, true);
  assert.equal(save(tree).props.disabled, true);
  tree.unmount();
});

const mountChip = async (modelSwitch: Record<string, unknown>) => {
  install(modelSwitch);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<OysterunModelSwitchChip sessionId={sessionId} />);
    await settle();
  });
  const chip = () => host.querySelector('[data-oysterun-model-switch-chip="true"]') as HTMLElement;
  return {
    chip,
    card: () => document.querySelector('[data-oysterun-model-switch-card="true"]') as HTMLElement | null,
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
};

test('D1: the Chat card has Model, Reasoning Effort and Save only', async () => {
  const mounted = await mountChip(stable);
  await act(async () => {
    mounted.chip().click();
    await settle();
  });
  const card = mounted.card();
  assert.ok(card, 'the card opens');
  assert.equal(card.querySelectorAll('select').length, 2);
  assert.deepEqual([...card.querySelectorAll('button')].map((button) => button.textContent), ['Save']);
  assert.equal(card.querySelector('input[type="checkbox"]'), null, 'no folder tick in Chat');
  assert.doesNotMatch(card.textContent ?? '', /Now:|Applies from the next turn/);
  await mounted.unmount();
});

test('D6: a queued switch shows "→ model" on the chip', async () => {
  const mounted = await mountChip(pending);
  assert.match(mounted.chip().textContent ?? '', /Sonnet 5.5 · high → Opus 5.5/);
  await mounted.unmount();
});

test('D6: a failure shows a red "!" chip until its card is opened once', async () => {
  const mounted = await mountChip(failed);
  assert.match(mounted.chip().textContent ?? '', /^! Sonnet 5.5 · high/);
  assert.equal(mounted.chip().getAttribute('data-oysterun-model-switch-unseen-failure'), 'true');
  await act(async () => {
    mounted.chip().click();
    await settle();
  });
  assert.match(mounted.card()?.textContent ?? '', /Could not switch to Opus 5.5 · high/);
  assert.doesNotMatch(mounted.chip().textContent ?? '', /^!/);
  assert.equal(mounted.chip().getAttribute('data-oysterun-model-switch-unseen-failure'), null);
  await mounted.unmount();
});

// ROUND_20261117 walk W10C (Owner): tapping the header model label opens only the card. iOS opens its native picker
// when a <select> takes the focus, so a tap must not focus the Model or Reasoning list; the keyboard keeps the Model list.
const focusSettled = async (done: () => boolean) => {
  // focus-trap moves the initial focus on a timer; wait for it (bounded).
  for (let index = 0; index < 20 && !done(); index += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }
};
const tap = (element: HTMLElement) =>
  element.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));

test('W10C: Enter/Space (click detail 0) focuses the Model list; a tap or click focuses the card', () => {
  assert.equal(modelSwitchCardInitialFocus(0), '[data-oysterun-model-switch-model]');
  assert.equal(modelSwitchCardInitialFocus(1), '[data-oysterun-model-switch-card]');
  assert.equal(modelSwitchCardInitialFocus(2), '[data-oysterun-model-switch-card]');
});

test('W10C: a tap on the model label opens the card with the focus on the card, not on a list', async () => {
  // iOS opens a list's native picker when the list takes the focus, so record every focus() a list receives.
  const selectFocus = window.HTMLSelectElement.prototype.focus;
  const focusedLists: string[] = [];
  window.HTMLSelectElement.prototype.focus = function recordFocus(this: HTMLSelectElement) {
    focusedLists.push(this.getAttribute('aria-label') ?? this.outerHTML.slice(0, 60));
  };
  const mounted = await mountChip(stable);
  await act(async () => { tap(mounted.chip()); await settle(); });
  const card = mounted.card();
  assert.ok(card, 'the card opens');
  await focusSettled(() => document.activeElement === card || focusedLists.length > 0);
  window.HTMLSelectElement.prototype.focus = selectFocus;
  assert.deepEqual(focusedLists, [], 'opening the card focuses no list, so iOS opens no picker');
  assert.equal(document.activeElement, card, 'the card holds the focus');
  assert.notEqual(document.activeElement?.tagName, 'SELECT', 'no list is focused, so iOS opens no picker');
  assert.equal(card.querySelector('[data-oysterun-model-switch-model]') === document.activeElement, false);
  assert.equal(card.querySelector('[data-oysterun-model-switch-effort]') === document.activeElement, false);
  await mounted.unmount();
});

test('W10C: after a tap the card is open with both lists unchanged and nothing to save', async () => {
  const mounted = await mountChip(stable);
  await act(async () => { tap(mounted.chip()); await settle(); });
  const card = mounted.card()!;
  await focusSettled(() => document.activeElement === card);
  const model = card.querySelector('[data-oysterun-model-switch-model]') as HTMLSelectElement;
  const effort = card.querySelector('[data-oysterun-model-switch-effort]') as HTMLSelectElement;
  assert.equal(model.value, 'sonnet');
  assert.equal(effort.value, 'high');
  assert.equal(model.disabled || effort.disabled, false, 'both lists can still be opened by the person');
  const save = [...card.querySelectorAll('button')].find((button) => button.textContent === 'Save') as HTMLButtonElement;
  assert.equal(save.disabled, true, 'opening the card changed nothing');
  await mounted.unmount();
});

// P878: current model removed, hidden, or empty list across Chat and Session Profile.
const p878Models = [
  { id: 'gpt-6.3-astra', label: 'gpt-6.3-astra', default_reasoning_effort: 'low', reasoning_effort_options: ['low', 'medium', 'high', 'max'] },
  { id: 'gpt-6.2-astra', label: 'gpt-6.2-astra', default_reasoning_effort: 'low', reasoning_effort_options: ['low', 'medium', 'high', 'max'] },
  { id: 'only-low-high-default-high', label: 'Only Low/High (default high)', default_reasoning_effort: 'high', reasoning_effort_options: ['low', 'high'] },
  { id: 'only-low-high-no-default', label: 'Only Low/High (no default)', reasoning_effort_options: ['low', 'high'] },
  { id: 'no-effort-model', label: 'No Effort Model', reasoning_effort_options: [] },
];
const installCustomView = (
  view: Record<string, unknown>,
  onRequest?: (body: Record<string, unknown>) => unknown
) => {
  const runtime = {
    view,
    requests: [] as Array<{ kind: string; body?: Record<string, unknown> }>,
    notices: [] as Array<{ text: string; error: boolean }>,
    onRequest: onRequest ?? ((body) => ({
      ...(view.model_switch as Record<string, unknown>),
      state: 'stable',
      current: { model: body.model, reasoning_effort: body.reasoning_effort ?? null },
      changed: true,
    })),
    listeners: new Set<(data: { session_rows: unknown[] }) => void>(),
  };
  globalThis.__p516ModelSwitchTestRuntime = runtime as never;
  return runtime;
};

test('P878 Profile: removed current model shows unavailable disabled option, blocks tick-only save, preserves medium on direct first pick', async () => {
  const view = {
    provider: 'codex',
    models: p878Models,
    model_switch: {
      ...stable,
      current: { model: 'gpt-5.6-sol', reasoning_effort: 'medium' },
    },
  };
  const runtime = installCustomView(view);
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(<ProfileModelSwitchFields sessionId={sessionId} />);
    await settle();
  });
  const modelSelect = marked(tree, 'data-oysterun-model-switch-model');
  assert.equal(modelSelect.props.value, 'gpt-5.6-sol', 'react value stays on unavailable current model');
  const options = modelSelect.findAllByType('option');
  assert.equal(options[0].props.value, 'gpt-5.6-sol');
  assert.equal(options[0].props.disabled, true, 'unavailable current option is disabled');
  assert.equal(options[0].children.join(''), 'gpt-5.6-sol (unavailable)');
  assert.equal(options[1].props.value, 'gpt-6.3-astra', 'first available model follows at index 1');
  assert.equal(options[1].props.disabled, undefined);
  assert.equal(save(tree).props.disabled, true, 'Save disabled on open');

  // Checking ONLY Update .oysterun/config.json MUST keep Save disabled and send 0 requests.
  await tick(tree, true);
  assert.equal(save(tree).props.disabled, true, 'tick-only on unavailable current model must keep Save disabled');
  await press(tree);
  assert.equal(runtime.requests.length, 0, 'defensive save guard sends 0 requests when model is unavailable');

  // Selecting first available model preserves medium and enables Save.
  await choose(tree, 'data-oysterun-model-switch-model', 'gpt-6.3-astra');
  assert.equal(marked(tree, 'data-oysterun-model-switch-effort').props.value, 'medium', 'medium preserved');
  assert.equal(save(tree).props.disabled, false, 'Save enabled after picking valid model');
  await press(tree);
  assert.equal(runtime.requests.length, 1);
  assert.deepEqual(runtime.requests[0].body, {
    model: 'gpt-6.3-astra',
    reasoning_effort: 'medium',
    persist_config: true,
  });
  tree.unmount();
});

test('P878 Chat & Profile: hidden current model uses display label as disabled option and never enters selectable options', async () => {
  const view = {
    provider: 'codex',
    models: p878Models,
    hidden_model_labels: { 'gpt-5.6-sol': 'GPT-5.6 Sol' },
    model_switch: {
      ...stable,
      current: { model: 'gpt-5.6-sol', reasoning_effort: 'medium' },
    },
  };
  installCustomView(view);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<OysterunModelSwitchChip sessionId={sessionId} />);
    await settle();
  });
  const chip = host.querySelector('[data-oysterun-model-switch-chip="true"]') as HTMLElement;
  assert.match(chip.textContent ?? '', /GPT-5\.6 Sol · medium/);
  await act(async () => {
    chip.click();
    await settle();
  });
  const card = document.querySelector('[data-oysterun-model-switch-card="true"]') as HTMLElement;
  const select = card.querySelector('[data-oysterun-model-switch-model="true"]') as HTMLSelectElement;
  assert.equal(select.value, 'gpt-5.6-sol');
  assert.equal(select.options[0].value, 'gpt-5.6-sol');
  assert.equal(select.options[0].disabled, true);
  assert.equal(select.options[0].textContent, 'GPT-5.6 Sol (unavailable)');
  assert.equal(select.options[1].value, 'gpt-6.3-astra');
  assert.equal(select.options[1].disabled, false);
  const selectableValues = [...select.options].filter((o) => !o.disabled).map((o) => o.value);
  assert.equal(selectableValues.includes('gpt-5.6-sol'), false, 'hidden model is never selectable');
  await act(async () => root.unmount());
  host.remove();
});

test('P878 Reasoning Effort: unsupported fallback to default or first, no-effort round-trip preserves baseline, explicit user choice wins', async () => {
  const view = {
    provider: 'codex',
    models: p878Models,
    model_switch: {
      ...stable,
      current: { model: 'gpt-5.6-sol', reasoning_effort: 'medium' },
    },
  };
  const runtime = installCustomView(view);
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(<ProfileModelSwitchFields sessionId={sessionId} />);
    await settle();
  });
  // Unsupported medium -> falls back to valid default_reasoning_effort ('high').
  await choose(tree, 'data-oysterun-model-switch-model', 'only-low-high-default-high');
  assert.equal(marked(tree, 'data-oysterun-model-switch-effort').props.value, 'high');
  // Unsupported medium with no default -> falls back to options[0] ('low').
  await choose(tree, 'data-oysterun-model-switch-model', 'only-low-high-no-default');
  assert.equal(marked(tree, 'data-oysterun-model-switch-effort').props.value, 'low');
  // Model with no effort options -> effort select disappears.
  await choose(tree, 'data-oysterun-model-switch-model', 'no-effort-model');
  assert.equal(
    tree.root.findAll((node) => typeof node.type === 'string' && node.props['data-oysterun-model-switch-effort'] === 'true').length,
    0
  );
  // Switching back to a model that supports medium still preserves baseline medium!
  await choose(tree, 'data-oysterun-model-switch-model', 'gpt-6.3-astra');
  assert.equal(marked(tree, 'data-oysterun-model-switch-effort').props.value, 'medium');
  // Explicit user selection ('max') takes precedence when switching to another model supporting 'max'.
  await choose(tree, 'data-oysterun-model-switch-effort', 'max');
  await choose(tree, 'data-oysterun-model-switch-model', 'gpt-6.2-astra');
  assert.equal(marked(tree, 'data-oysterun-model-switch-effort').props.value, 'max');
  await press(tree);
  assert.deepEqual(runtime.requests.at(-1)?.body, {
    model: 'gpt-6.2-astra',
    reasoning_effort: 'max',
    persist_config: false,
  });
  tree.unmount();
});

test('P878 Empty model list & failed/pending unavailable states never submit invalid values', async () => {
  // Empty catalog with unavailable current model
  const emptyRuntime = installCustomView({
    provider: 'codex',
    models: [],
    model_switch: { ...stable, current: { model: 'gpt-5.6-sol', reasoning_effort: 'medium' } },
  });
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(<ProfileModelSwitchFields sessionId={sessionId} />);
    await settle();
  });
  assert.equal(marked(tree, 'data-oysterun-model-switch-model').props.disabled, true);
  assert.equal(save(tree).props.disabled, true);
  await tick(tree, true);
  assert.equal(save(tree).props.disabled, true, 'Save stays disabled on empty list even with folder tick');
  await press(tree);
  assert.equal(emptyRuntime.requests.length, 0);
  tree.unmount();

  // Failed state with unavailable current model keeps failure line & disables Save until valid pick
  installCustomView({
    provider: 'codex',
    models: p878Models,
    model_switch: {
      ...failed,
      current: { model: 'gpt-5.6-sol', reasoning_effort: 'medium' },
      requested: { model: 'gpt-6.3-astra', reasoning_effort: 'medium' },
    },
  });
  await act(async () => {
    tree = TestRenderer.create(<ProfileModelSwitchFields sessionId={sessionId} />);
    await settle();
  });
  assert.match(text(tree), /Could not switch to .*gpt-6\.3-astra · medium.*Still on gpt-5\.6-sol · medium\./);
  assert.equal(marked(tree, 'data-oysterun-model-switch-model').props.value, 'gpt-5.6-sol');
  assert.equal(save(tree).props.disabled, true);
  tree.unmount();
});
