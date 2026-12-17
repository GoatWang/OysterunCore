// P450: the update / restart overlay view (confirm, progress, countdown,
// reconnecting, result). The real modules are compiled; no Host is reached.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import React from 'react';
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
const overlay = load(compile('../src/oysterun/OysterunLifecycleOverlay.tsx'), {
  react: () => React, './OysterunHostRestartHandoff': () => handoff, './OysterunOverlay': () => ({ OysterunOverlay: () => null }),
  '../../../session-data/oysterun-lifecycle-overlay.css': () => ({}),
});
const idle = handoff.IDLE_HOST_RESTART_HANDOFF_STATE;
const now = Date.parse('2026-11-01T08:00:35.000Z');
// Plain JSON so views from the compiled module compare across realms.
const describe = (state, update = null) => JSON.parse(JSON.stringify(overlay.describeOysterunLifecycleOverlay({ state: { ...idle, ...state }, update, nowMs: now })));
const progress = (step) => ({ update_operation: { operation_id: 'op', running: true, lifecycle_progress: {
  schema: 'oysterun.lifecycle_progress.v1', kind: 'update', current_step: step, total_steps: 6, stage: 's', status: 'running',
  stage_started_at: '2026-11-01T08:00:00.000Z' } } });

test('P450 the confirmation overlay names the versions and keeps the action names (Owner: Confirm Update & Restart)', () => {
  const view = describe({ confirmationVisible: true, confirmationMode: 'latest', confirmationCurrentVersion: '1.6.0-beta.43', confirmationTargetVersion: '1.6.0-beta.44' });
  assert.equal(view.phase, 'confirm');
  assert.equal(view.title, 'Update Oysterun?');
  assert.match(view.lead, /stays signed in and shows the result here/);
  assert.deepEqual(view.versions, [['Current version', '1.6.0-beta.43'], ['New version', '1.6.0-beta.44']]);
  assert.deepEqual(view.actions.map((action) => action.label), ['Confirm Update & Restart', 'Cancel']);
  const beta = describe({ confirmationVisible: true, confirmationMode: 'beta', confirmationCurrentVersion: 'a', confirmationTargetVersion: 'b' });
  assert.equal(beta.actions[0].label, 'Confirm Beta Install & Restart');
  assert.match(beta.warning, /Beta builds may be unstable/);
});

test('P450 Go back to <version> is confirmed in the same overlay with its own action name', () => {
  const view = describe({ confirmationVisible: true, confirmationMode: 'restore_and_restart', confirmationCurrentVersion: '1.6.0-beta.44',
    confirmationRecoveryAction: { kind: 'restore_and_restart', label: 'Go back to 1.6.0-beta.43', title: 'Go back to 1.6.0-beta.43?',
      confirmation: 'Oysterun goes back to 1.6.0-beta.43 and restarts the Host once.', target_version: '1.6.0-beta.43' } });
  assert.equal(view.title, 'Go back to 1.6.0-beta.43?');
  assert.equal(view.actions[0].label, 'Go back to 1.6.0-beta.43');
  assert.deepEqual(view.versions, [['Current version', '1.6.0-beta.44'], ['Go back to', '1.6.0-beta.43']]);
});

test('P450 a new action never shows the previous operation\'s steps before the Host reports its own operation', () => {
  // VM-P450 2026-11-02: after Confirm, the latest status still carried the
  // previous Restart Host ("All 3 steps finished") for about 4 seconds.
  const previous = { update_operation: { operation_id: 'previous', running: false, status: 'restart_complete', lifecycle_progress: {
    schema: 'oysterun.lifecycle_progress.v1', kind: 'restart', current_step: 3, total_steps: 3, stage: 's', status: 'complete',
    stage_started_at: '2026-11-01T07:00:00.000Z' } } };
  for (const state of [
    { mode: 'latest', running: true, requestPending: true, ownOperationId: '' },
    { mode: 'latest', running: true, requestPending: true, ownOperationId: '', update: previous },
    { mode: 'latest', running: true, ownOperationId: 'new-op', update: previous },
  ]) {
    const view = describe({ confirmationCurrentVersion: '1.6.0-beta.43', confirmationTargetVersion: '1.6.0-beta.44', ...state }, previous);
    assert.equal(view.phase, 'progress');
    assert.equal(view.title, 'Updating Oysterun');
    assert.equal(view.steps, null, 'no steps from another operation');
  }
  const own = describe({ mode: 'latest', running: true, ownOperationId: 'op', update: previous }, progress(1));
  assert.equal(own.steps.headline, 'Step 1 of 6 · Checking and preparing · 35 s');
});

test('P450 step progress, countdown and reconnecting stay in one overlay', () => {
  const running = describe({ mode: 'latest', running: true, ownOperationId: 'op', confirmationCurrentVersion: '1.6.0-beta.43', confirmationTargetVersion: '1.6.0-beta.44' }, progress(3));
  assert.equal(running.phase, 'progress');
  assert.equal(running.title, 'Updating Oysterun');
  assert.equal(running.steps.headline, 'Step 3 of 6 · Installing the new version · 35 s');
  assert.equal(running.actions.length, 0, 'no button while the Host works');
  const countdown = describe({ mode: 'latest', running: true, confirmationTargetVersion: '1.6.0-beta.44',
    handoff: { mode: 'latest', countdownSeconds: 8, deadlineMs: now + 8000, executeNotBefore: 'x', handoffStartedAt: 'y', handoffSeconds: 10 } });
  assert.equal(countdown.phase, 'countdown');
  assert.equal(countdown.countdown, 'The Host restarts in 8 seconds.');
  assert.equal(countdown.steps.headline, 'Step 5 of 6 · Restart countdown');
  assert.match(countdown.notes[0], /You stay signed in/);
  const reconnecting = describe({ mode: 'latest', running: true, reconnecting: true });
  assert.equal(reconnecting.phase, 'reconnecting');
  assert.equal(reconnecting.steps.steps[5].label, 'Restarting and reconnecting');
  assert.equal(reconnecting.steps.steps[5].state, 'running');
  const restart = describe({ mode: 'restart', running: true, reconnecting: true });
  assert.equal(restart.steps.steps.length, 3);
});

test('P450 the result replaces the progress: success has Done, a failure has its reason box and Close', () => {
  const success = describe({ result: { schema: 'oysterun.lifecycle_result.v1', operation_id: 'op', kind: 'update', outcome: 'succeeded',
    severity: 'success', headline: 'Update complete', summary: 'Oysterun 1.6.0-beta.44 is running.', details: ['Your Sessions were restored.'],
    failed_step: null, problems: [], restart_attempted: true } });
  assert.equal(success.title, 'Update complete');
  assert.equal(success.lead, 'Oysterun 1.6.0-beta.44 is running. Your Sessions were restored. You stayed signed in.');
  assert.equal(success.steps.headline, 'All 6 steps finished');
  assert.deepEqual(success.actions.map((action) => action.label), ['Done']);
  const failed = describe({ result: { schema: 'oysterun.lifecycle_result.v1', operation_id: 'op', kind: 'restart', outcome: 'not_started',
    severity: 'error', headline: 'Host restart did not start', summary: 'Nothing was changed. The Host is still running and ready to use.',
    details: ['Stopped at step 1 of 3: Saving Session restore state.', 'Reason: x.'],
    failed_step: { number: 1, total: 3, stage: 's', label: 'Saving Session restore state' }, problems: [], restart_attempted: false } });
  assert.equal(failed.box.title, 'Stopped at step 1 of 3: Saving Session restore state.');
  assert.deepEqual(failed.box.lines, ['Reason: x.']);
  assert.deepEqual(failed.steps.steps.map((step) => step.state), ['failed', 'pending', 'pending']);
  assert.deepEqual(failed.actions.map((action) => action.label), ['Close']);
});

test('P450 an automatic return: the overlay title is the outcome and the next line names the version once (final UI)', () => {
  const rolledBack = (extra) => describe({ result: { schema: 'oysterun.lifecycle_result.v1', operation_id: 'op', kind: 'update',
    outcome: 'rolled_back', severity: 'error', headline: 'Update did not succeed. Oysterun went back to 1.6.0-beta.43.',
    summary: 'Oysterun went back to 1.6.0-beta.43.',
    details: ['Stopped at step 6 of 6: 1.6.0-beta.44 did not start correctly after the restart.', 'Your Sessions were restored. The Host is ready to use.'],
    failed_step: { number: 6, total: 6, stage: 's', label: 'Restarting and reconnecting' }, problems: [], restart_attempted: true, ...extra } });
  const view = rolledBack({});
  assert.equal(view.title, 'Update did not succeed');
  assert.equal(view.lead, 'Oysterun went back to 1.6.0-beta.43.');
  assert.equal(view.box.title, 'Stopped at step 6 of 6: 1.6.0-beta.44 did not start correctly after the restart.');
  const withProblem = rolledBack({ summary: 'Oysterun went back to 1.6.0-beta.43. Your other Sessions were restored.' });
  assert.equal(withProblem.title, 'Update did not succeed');
  const notStarted = rolledBack({ headline: 'Update did not succeed', summary: 'Nothing was changed. Oysterun 1.6.0-beta.43 is still running.', restart_attempted: false });
  assert.equal(notStarted.title, 'Update did not succeed');
  const cannotGoBack = rolledBack({ outcome: 'needs_action', headline: 'Update did not succeed, and Oysterun could not go back to 1.6.0-beta.43 automatically.', summary: 'x' });
  assert.equal(cannotGoBack.title, 'Update did not succeed, and Oysterun could not go back to 1.6.0-beta.43 automatically.');
});

test('P450 every other Host result keeps its overlay title and lead unchanged', () => {
  // The headlines host-service/lifecycle-result.mjs writes besides the automatic return.
  const cases = [
    ['succeeded', 'success', 'Update complete', 'Oysterun 1.6.0-beta.44 is running.'],
    ['succeeded', 'success', 'Host restarted', 'The Host restarted and is running Oysterun 1.6.0-beta.44.'],
    ['succeeded_with_problem', 'warning', 'Update complete, with a problem', 'Oysterun 1.6.0-beta.44 is running.'],
    ['succeeded_with_problem', 'warning', 'Host restarted, with a problem', 'The Host restarted.'],
    ['rolled_back', 'error', 'Update did not succeed', 'Nothing was changed. Oysterun 1.6.0-beta.43 is still running.'],
    ['not_started', 'error', 'Host restart did not start', 'Nothing was changed. The Host is still running and ready to use.'],
    ['needs_action', 'error', 'Update did not succeed, and Oysterun could not go back to 1.6.0-beta.43 automatically.', 'Oysterun 1.6.0-beta.44 is running.'],
    ['needs_manual_check', 'error', 'Update needs a manual check.', 'x.'],
    ['needs_manual_check', 'error', 'Host restart needs a manual check.', 'x.'],
    ['needs_manual_check', 'error', 'Update did not finish as expected', 'x.'],
  ];
  for (const [outcome, severity, headline, summary] of cases) {
    const view = describe({ result: { schema: 'oysterun.lifecycle_result.v1', operation_id: 'op', kind: 'update', outcome, severity,
      headline, summary, details: ['d.'], failed_step: null, problems: [], restart_attempted: true } });
    assert.equal(view.title, headline, headline);
    assert.ok(view.lead.startsWith(summary), headline);
  }
});

test('P450 the overlay is closed when nothing runs', () => {
  assert.equal(describe({}), null);
});

test('P450 with P437: an expired sign-in closes the overlay; reconnecting keeps the reconnecting view', () => {
  const expired = JSON.parse(JSON.stringify(overlay.describeOysterunLifecycleOverlay({ state: { ...idle, mode: 'latest', running: true, reconnecting: true },
    update: null, nowMs: now, reconnectState: 'expired' })));
  assert.equal(expired, null);
  const reconnecting = JSON.parse(JSON.stringify(overlay.describeOysterunLifecycleOverlay({ state: { ...idle, mode: 'restart', running: true },
    update: null, nowMs: now, reconnectState: 'reconnecting' })));
  assert.equal(reconnecting.phase, 'reconnecting');
});

test('P450 sign-in wording: names the update or restart only for the current Host restart this page saw blocking', () => {
  const boundary = fs.readFileSync(path.resolve(here, '../src/oysterun/OysterunHostAuthBoundary.tsx'), 'utf8');
  assert.match(boundary, /kind \? `Oysterun is ready\. Sign in to see the result of the \$\{kind\}\.` : HOST_RESTART_LOGIN_READY_COPY/);
  assert.match(boundary, /const kind = pageSawBlockedGate && status\.current_host_restart === true \? restartGateKind\(status\.mode\) : undefined;/);
  assert.match(boundary, /if \(status\.login_blocked === true\) \{\n\s*pageSawBlockedGate = true;/);
  assert.match(boundary, /HOST_RESTART_LOGIN_READY_COPY = 'Oysterun is ready\. Sign in again\.'/);
  assert.match(boundary, /hostRestartLoginExpiredDetail/, "P437's expiry card is unchanged");
});
