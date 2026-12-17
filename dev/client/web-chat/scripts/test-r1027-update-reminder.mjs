// R1027 owner-todo: the Host page "Oysterun update available" reminder (beta.32 UpdateReminderBox).
// The real OysterunUpdateReminder.tsx is compiled and mounted inside a real MemoryRouter; only the
// Host request and the browser timer are replaced (harness pattern of test-p317-telegram-reminder.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import * as router from 'react-router-dom';
import ts from 'typescript';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const file = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../src/oysterun/OysterunUpdateReminder.tsx'
);
const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  fileName: file,
  compilerOptions: {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.React,
    esModuleInterop: true,
  },
}).outputText;

// One fresh module instance per case: the reminder version is module state.
function mount(updateResult, initialPath = '/app/sessions') {
  const timers = [];
  const requests = [];
  const results = [];
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module,
    exports: module.exports,
    console,
    window: {
      setTimeout(fn, ms) {
        timers.push({ fn, ms, cleared: false });
        return timers.length;
      },
      clearTimeout(id) {
        if (timers[id - 1]) timers[id - 1].cleared = true;
      },
    },
    require(id) {
      if (id === 'react') return React;
      if (id === 'react-router-dom') return router;
      if (id === './OysterunHostClient')
        return {
          async requestOysterunSessionSurface(requestPath, init) {
            requests.push({ path: requestPath, method: init?.method, body: init?.body });
            return updateResult;
          },
        };
      throw Error(`Unexpected dependency ${id}`);
    },
  });
  const reminder = module.exports;
  reminder.subscribeOysterunAutomaticUpdateResult((result) => results.push(result));
  let location = '';
  function LocationProbe() {
    location = router.useLocation().pathname;
    return null;
  }
  let renderer;
  act(() => {
    renderer = TestRenderer.create(
      React.createElement(
        router.MemoryRouter,
        { initialEntries: [initialPath] },
        React.createElement(reminder.OysterunAutomaticUpdateCheck),
        React.createElement(reminder.OysterunUpdateReminderBox),
        React.createElement(LocationProbe)
      )
    );
  });
  const box = () => renderer.root.findAll((node) => node.props.id === 'update-reminder-box');
  const text = () =>
    box().length
      ? box()[0]
          .findAll((node) => typeof node.type === 'string' && typeof node.props.children === 'string')
          .map((node) => node.props.children)
          .join(' | ')
      : '';
  return {
    timers,
    requests,
    results,
    box,
    text,
    location: () => location,
    async runAutomaticCheck() {
      const pending = timers.filter((timer) => !timer.cleared);
      assert.equal(pending.length, 1, 'one automatic check is scheduled');
      assert.equal(pending[0].ms, 7000, 'beta.32 OYSTERUN_UPDATE_AUTOMATIC_CHECK_DELAY_MS');
      await act(async () => {
        pending[0].fn();
        pending[0].cleared = true;
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
    },
    async click(id) {
      const [button] = renderer.root.findAll((node) => node.type === 'button' && node.props.id === id);
      assert.ok(button, id);
      await act(async () => {
        button.props.onClick();
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
    },
    unmount() {
      act(() => renderer.unmount());
    },
  };
}

const newer = { should_notify: true, newest_version: '1.6.0-beta.40', latest_version: '1.6.0-beta.39' };

test('a newer version shows the reminder after the automatic check; Not now hides it', async () => {
  const view = mount(newer);
  assert.equal(view.box().length, 0, 'nothing before the automatic check');
  await view.runAutomaticCheck();
  assert.deepEqual(view.requests, [
    { path: '/admin/update-check', method: 'POST', body: JSON.stringify({ source: 'automatic' }) },
  ]);
  assert.equal(view.results.length, 1, 'Host Preferences receives the automatic result');
  assert.equal(view.box().length, 1, 'reminder shown for should_notify true');
  assert.equal(
    view.text(),
    'Oysterun update available | Oysterun 1.6.0-beta.40 is available. | Not now | Host Preferences | ×'
  );
  const [row] = view.box();
  assert.equal(row.props.className, 'session-notification-row update-reminder-box');
  assert.equal(row.props['data-session-notification-kind'], 'update_available');
  await view.click('update-reminder-not-now-btn');
  assert.equal(view.box().length, 0, 'hidden after Not now');
  assert.equal(view.location(), '/app/sessions', 'Not now does not navigate');
  view.unmount();
});

test('the × button hides the reminder', async () => {
  const view = mount(newer, '/app/scheduler');
  await view.runAutomaticCheck();
  assert.equal(view.box().length, 1);
  await view.click('update-reminder-close-btn');
  assert.equal(view.box().length, 0, 'hidden after ×');
  assert.equal(view.location(), '/app/scheduler');
  view.unmount();
});

test('Host Preferences opens /app/settings and hides the reminder', async () => {
  const view = mount(newer);
  await view.runAutomaticCheck();
  assert.equal(view.box().length, 1);
  await view.click('update-reminder-host-preferences-btn');
  assert.equal(view.location(), '/app/settings');
  assert.equal(view.box().length, 0, 'hidden after Host Preferences');
  assert.equal(view.timers.filter((timer) => !timer.cleared).length, 0, 'no second check is scheduled');
  view.unmount();
});

test('should_notify false shows no reminder', async () => {
  const view = mount({ should_notify: false, newest_version: '1.6.0-beta.40' });
  await view.runAutomaticCheck();
  assert.equal(view.requests.length, 1);
  assert.equal(view.results.length, 1, 'the result still reaches Host Preferences');
  assert.equal(view.box().length, 0, 'no reminder for should_notify false');
  view.unmount();
});
