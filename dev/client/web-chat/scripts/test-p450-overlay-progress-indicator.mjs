// P450 (Owner 2026-11-03): every step still in progress in the update /
// restart overlay shows the Host's progress spinner, from Preparing to
// "Restarting and reconnecting"; a result shows none. The real modules are
// compiled and rendered to markup; no Host is reached.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const here = path.dirname(fileURLToPath(import.meta.url));
const compile = (relative) => {
  const file = path.resolve(here, relative);
  return ts.transpileModule(fs.readFileSync(file, 'utf8'), { fileName: file, compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
};
const load = (source, requireMap) => {
  const module = { exports: {} };
  vm.runInNewContext(source, { module, exports: module.exports, JSON, Date, Math, require: (id) => {
    if (id in requireMap) return requireMap[id]();
    throw Error(`Unexpected dependency ${id}`);
  } });
  return module.exports;
};
const result = load(compile('../src/oysterun/OysterunLifecycleResult.ts'), {});
const handoff = load(compile('../src/oysterun/OysterunHostRestartHandoff.ts'), {
  react: () => React, './OysterunHostClient': () => ({}), './OysterunHostAuthBoundary': () => ({}),
  './OysterunCapacitorDashboardAuth': () => ({}), './OysterunLifecycleResult': () => result, './OysterunShellNotice': () => ({}),
});
const overlayShell = load(compile('../src/oysterun/OysterunOverlay.tsx'), {
  react: () => React, 'react-dom': () => ({ createPortal: (node) => node }), '../../../session-data/oysterun-overlay.css': () => ({}),
});
const overlay = load(compile('../src/oysterun/OysterunLifecycleOverlay.tsx'), {
  react: () => React, './OysterunHostRestartHandoff': () => handoff, './OysterunOverlay': () => overlayShell,
  '../../../session-data/oysterun-lifecycle-overlay.css': () => ({}),
});
const idle = handoff.IDLE_HOST_RESTART_HANDOFF_STATE;
const now = Date.parse('2026-11-03T08:00:35.000Z');
const progress = (kind, step) => ({ update_operation: { operation_id: 'op', running: true, lifecycle_progress: {
  schema: 'oysterun.lifecycle_progress.v1', kind, current_step: step, total_steps: kind === 'restart' ? 3 : 6, stage: 's',
  status: 'running', stage_started_at: '2026-11-03T08:00:00.000Z' } } });

export function overlayViews() {
  const view = (state, update = null) => overlay.describeOysterunLifecycleOverlay({ state: { ...idle, ...state }, update, nowMs: now });
  const versions = { confirmationCurrentVersion: '1.6.0-beta.43', confirmationTargetVersion: '1.6.0-beta.44' };
  return {
    restartPreparing: view({ mode: 'restart', running: true, requestPending: true, ownOperationId: '' }),
    updatePreparing: view({ mode: 'latest', running: true, requestPending: true, ownOperationId: '', ...versions }),
    betaPreparing: view({ mode: 'beta', running: true, requestPending: true, ownOperationId: '', ...versions }),
    goBackPreparing: view({ mode: 'restore_and_restart', running: true, requestPending: true, ownOperationId: '', ...versions,
      confirmationRecoveryAction: { kind: 'restore_and_restart', label: 'Go back to 1.6.0-beta.43', target_version: '1.6.0-beta.43' } }),
    updateStep3: view({ mode: 'latest', running: true, ownOperationId: 'op', ...versions }, progress('update', 3)),
    restartStep1: view({ mode: 'restart', running: true, ownOperationId: 'op' }, progress('restart', 1)),
    updateReconnecting: view({ mode: 'latest', running: true, reconnecting: true }),
    restartReconnecting: view({ mode: 'restart', running: true, reconnecting: true }),
    succeeded: view({ result: { schema: 'oysterun.lifecycle_result.v1', operation_id: 'op', kind: 'update', outcome: 'succeeded',
      severity: 'success', headline: 'Update complete', summary: 'Oysterun 1.6.0-beta.44 is running.', details: ['Your Sessions were restored.'],
      failed_step: null, problems: [], restart_attempted: true } }),
    failed: view({ result: { schema: 'oysterun.lifecycle_result.v1', operation_id: 'op', kind: 'update', outcome: 'rolled_back',
      severity: 'error', headline: 'Update did not succeed. Oysterun went back to 1.6.0-beta.43.', summary: 'Oysterun went back to 1.6.0-beta.43.',
      details: ['Stopped at step 6 of 6: 1.6.0-beta.44 did not start correctly after the restart.', 'Your Sessions were restored. The Host is ready to use.'],
      failed_step: { number: 6, total: 6, stage: 's', label: 'Restarting and reconnecting' }, problems: [], restart_attempted: true } }),
  };
}

export function renderOverlay(view) {
  return renderToStaticMarkup(React.createElement(overlay.OysterunLifecycleOverlay,
    { view, onConfirm() {}, onCancel() {}, onClose() {} }));
}

const spinners = (markup) => (markup.match(/host-update-progress-spinner/g) || []).length;

test('P450 Preparing shows the progress spinner for Restart Host, Update, Install Beta and Go back', () => {
  const views = overlayViews();
  for (const [name, title] of [['restartPreparing', 'Restarting the Host'], ['updatePreparing', 'Updating Oysterun'],
    ['betaPreparing', null], ['goBackPreparing', null]]) {
    const view = views[name];
    assert.equal(view.phase, 'progress', name);
    if (title) assert.equal(view.title, title);
    const markup = renderOverlay(view);
    assert.equal(spinners(markup), 1, `${name}: one spinner beside Preparing`);
    assert.match(markup, /<p class="host-lifecycle-overlay-note"><span class="host-update-progress-spinner" aria-hidden="true"><\/span> Preparing\.\.\.<\/p>/);
  }
});

test('P450 the running step, including the long Restarting and reconnecting wait, shows the spinner; finished and later steps do not', () => {
  const views = overlayViews();
  for (const [name, running] of [['updateStep3', 'Installing the new version'], ['restartStep1', 'Saving Session restore state'],
    ['updateReconnecting', 'Restarting and reconnecting'], ['restartReconnecting', 'Restarting and reconnecting']]) {
    const markup = renderOverlay(views[name]);
    assert.equal(spinners(markup), 1, `${name}: exactly one spinner`);
    assert.match(markup, new RegExp(`lifecycle-stage-progress-step-running"><span class="lifecycle-stage-progress-icon" aria-hidden="true"><span class="host-update-progress-spinner"></span></span><span>${running}</span>`));
  }
});

test('P450 a result shows no spinner and keeps its text', () => {
  const views = overlayViews();
  const succeeded = renderOverlay(views.succeeded);
  assert.equal(spinners(succeeded), 0);
  assert.match(succeeded, />Update complete</);
  assert.match(succeeded, /All 6 steps finished/);
  const failed = renderOverlay(views.failed);
  assert.equal(spinners(failed), 0);
  assert.match(failed, />Update did not succeed</);
  assert.match(failed, /Stopped at step 6 of 6: 1\.6\.0-beta\.44 did not start correctly after the restart\./);
});

test('P450 the spinner beside Preparing gets its own box inside the overlay text', () => {
  const css = fs.readFileSync(path.resolve(here, '../../session-data/oysterun-lifecycle-overlay.css'), 'utf8');
  const rule = css.match(/\.host-lifecycle-overlay \.host-update-progress-spinner\s*\{([^}]*)\}/)?.[1] || '';
  assert.match(rule, /display:\s*inline-block/);
  assert.match(rule, /box-sizing:\s*border-box/);
  // The ring itself is the Host's existing progress spinner (no new component).
  const host = fs.readFileSync(path.resolve(here, '../../web/src/styles.css'), 'utf8');
  assert.match(host, /\.host-update-progress-spinner \{[^}]*border-radius: 999px;[^}]*animation: oysterun-auth-spin 900ms linear infinite;/);
});
