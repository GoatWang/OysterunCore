// R1027-OW15 (Owner decision A): the v1.6.0-beta.32 Host restart handoff and restart sign-in gate.
// The real OysterunHostRestartHandoff.ts controller and the real OysterunHostAuthBoundary.tsx are
// compiled and run; only Host requests, fetch and timers are faked (pattern of
// test-r1027-update-reminder.mjs). No request reaches a Host.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';
import { isManagedHostUnavailableResponse } from '../../connectivity/managed-host-unavailable-response.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const here = path.dirname(fileURLToPath(import.meta.url));
const compile = (relative) => {
  const file = path.resolve(here, relative);
  return ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
};
const handoffSource = compile('../src/oysterun/OysterunHostRestartHandoff.ts');
// P450: the handoff reads the Host's lifecycle result through the real module.
const lifecycleResultSource = compile('../src/oysterun/OysterunLifecycleResult.ts');
const loadLifecycleResult = () => {
  const module = { exports: {} };
  vm.runInNewContext(lifecycleResultSource, { module, exports: module.exports, JSON });
  return module.exports;
};
const boundarySource = compile('../src/oysterun/OysterunHostAuthBoundary.tsx');
// P681: the boundary's checking screen is the shared loading card.
const loadingCardSource = compile('../src/oysterun/OysterunPageLoadingCard.tsx');
const loadingCardModule = (React) => { const module = { exports: {} }; vm.runInNewContext(loadingCardSource, { module, exports: module.exports, require: (id) => { if (id === 'react') return React; throw new Error(`unexpected ${id}`); } }); return module.exports; };
const lifecycleResultTriggerSource = compile('../src/oysterun/OysterunLifecycleResultTrigger.ts');
// R1027-OW18: the boundary's App sign-in helpers (no-ops here: this window has no Capacitor).
const capacitorAuthSource = compile('../src/oysterun/OysterunCapacitorDashboardAuth.ts');

// One fake clock shared by timers and Date.now()-style reads.
function fakeClock(start = Date.parse('2026-10-29T08:00:00.000Z')) {
  let now = start;
  let nextId = 1;
  const timers = new Map();
  const flush = async () => {
    for (let index = 0; index < 8; index += 1) await new Promise((resolve) => setImmediate(resolve));
  };
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, due: now + Math.max(0, Number(ms) || 0), ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    pending: () => [...timers.values()],
    flush,
    // Runs every timer due within `ms`, in due order, letting promises settle.
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        await flush();
        const due = [...timers.entries()].filter(([, timer]) => timer.due <= end).sort((a, b) => a[1].due - b[1].due)[0];
        if (!due) break;
        const [id, timer] = due;
        timers.delete(id);
        now = Math.max(now, timer.due);
        timer.fn();
      }
      now = end;
      await flush();
    },
  };
}

// beta.32 api() error text, as oysterunHostPageErrorText.
const errorText = (reason) => {
  const { status, data } = reason ?? {};
  if (typeof status === 'number' && data && typeof data === 'object') {
    return typeof data.error === 'string' && data.error ? data.error : `HTTP ${status}`;
  }
  return reason instanceof Error ? reason.message : String(reason);
};
const httpError = (status, data) => Object.assign(new Error(`Route C Host request failed ${status}`), { status, data });
const transportClosed = () => new Error('Logical transport closed');

function loadHandoff() {
  const module = { exports: {} };
  vm.runInNewContext(handoffSource, {
    module,
    exports: module.exports,
    console,
    require(id) {
      if (id === 'react') return React;
      if (id === './OysterunHostClient') return { requestOysterunSessionSurface() { throw Error('unused'); }, oysterunHostPageErrorText: errorText, setOysterunHostSignedIn() {} };
      if (id === './OysterunHostAuthBoundary') return { enterOysterunHostRestartGate() { throw Error('unused'); }, expireOysterunHostSession() { throw Error('unused'); }, isOysterunHostRequestSignInRejected() { throw Error('unused'); } };
      if (id === './OysterunLifecycleResult') return loadLifecycleResult();
      if (id === './OysterunShellNotice') return { showOysterunShellNotice() { throw Error('unused'); } };
      throw Error(`Unexpected dependency ${id}`);
    },
  });
  return module.exports;
}
const H = loadHandoff();

function loadLifecycleResultTrigger() {
  const module = { exports: {} };
  vm.runInNewContext(lifecycleResultTriggerSource, { module, exports: module.exports });
  return module.exports;
}
const lifecycleResultTrigger = loadLifecycleResultTrigger();

test('P437 forwards each signed-in load and reconnect restore to the P450 result presenter', async () => {
  const result = {
    schema: 'oysterun.lifecycle_result.v1',
    operation_id: 'restart-1',
    completed_at: '2026-11-02T01:00:00.000Z',
    notice_after_sign_in: true,
  };
  const shown = [];
  const request = async () => ({ lifecycle_result: result });
  const showNotice = (value) => shown.push(value.operation_id);

  assert.equal(await lifecycleResultTrigger.showLatestOysterunLifecycleResultNotice({ request, showNotice }), true);
  assert.equal(await lifecycleResultTrigger.showLatestOysterunLifecycleResultNotice({ request, showNotice }), true);
  assert.deepEqual(shown, ['restart-1', 'restart-1']);
});

test('P437 does not call the P450 presenter when the result opts out after sign-in', async () => {
  let shown = 0;
  const displayed = await lifecycleResultTrigger.showLatestOysterunLifecycleResultNotice({
    request: async () => ({ lifecycle_result: { notice_after_sign_in: false } }),
    showNotice: () => { shown += 1; },
  });
  assert.equal(displayed, false);
  assert.equal(shown, 0);
});

// Host request fake: every lifecycle request is answered by the test script, never by a Host.
function controllerHarness({ enterRestartGate, expireSession, hidden = () => false, hostEndsSignIn = true } = {}) {
  const clock = fakeClock();
  const requests = [];
  const answers = new Map();
  const gates = [];
  const expired = [];
  const refusals = [];
  const controller = H.createHostRestartHandoffController({
    request(requestPath, init) {
      return new Promise((resolve, reject) => {
        requests.push({ path: requestPath, method: init?.method, body: init?.body, at: clock.now(), resolve, reject });
        const answer = answers.get(requestPath);
        if (answer) answer({ resolve, reject, count: requests.filter((entry) => entry.path === requestPath).length });
      });
    },
    errorText,
    enterRestartGate: () => {
      gates.push(clock.now());
      enterRestartGate?.();
    },
    // P481: a 401/403 ends the sign-in only when the Host confirms it.
    isSignInRejected: async (reason) => [401, 403].includes(reason?.status || 0) && hostEndsSignIn,
    expireSession: () => {
      expired.push(clock.now());
      expireSession?.();
    },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    now: clock.now,
    isPageHidden: hidden,
    notifyRefusal: (message, helpUrl) => refusals.push({ message, helpUrl }),
  });
  const view = () => H.describeHostRestartHandoff(controller.getState());
  const visibleText = () => {
    const state = controller.getState();
    const described = view();
    return [
      described.updateConfirmationTitle,
      described.updateConfirmationCopy('1.6.0-beta.33', '1.6.0-beta.34'),
      described.updateProgressCopy,
      described.updateCountdownCopy,
      described.updateStatus,
      described.updateError,
      described.restartStatus,
      described.restartHandoffCopy,
      described.restartCountdownCopy,
      described.betaStatus,
      described.betaError,
      state.status,
      state.error,
    ].join(' | ');
  };
  return { clock, requests, answers, gates, expired, refusals, controller, view, visibleText };
}

const update = {
  current_version: '1.6.0-beta.33',
  newest_version: '1.6.0-beta.34',
  update_supported: true,
  update_available: true,
  update_operation: { operation_id: 'op-previous', status: 'update_complete', running: false, blocking: false },
};
const scheduled = (clock, operationId = 'op-new', seconds = 10) => ({
  ...update,
  execute_not_before: new Date(clock.now() + seconds * 1000).toISOString(),
  update_operation: {
    operation_id: operationId,
    status: 'restart_scheduled',
    running: true,
    blocking: true,
    execute_not_before: new Date(clock.now() + seconds * 1000).toISOString(),
  },
});

const lifecycleResult = (operationId, extra = {}) => ({ schema: 'oysterun.lifecycle_result.v1', operation_id: operationId,
  kind: 'update', outcome: 'rolled_back', severity: 'error', headline: 'Update did not succeed', summary: 'Nothing was changed.',
  details: ['Stopped at step 4 of 6: the new version did not pass its check.'], failed_step: null, reason: null, problems: [],
  action: null, from_version: '1.6.0-beta.33', target_version: '1.6.0-beta.34', current_version: '1.6.0-beta.33',
  restart_attempted: false, notice_after_sign_in: false, completed_at: '2026-10-29T08:01:00.000Z', ...extra });
const refusalText = (h) => h.refusals.map((entry) => entry.message);

async function confirmUpdate(h) {
  h.controller.openUpdateConfirmation(update);
  assert.equal(h.view().updateConfirmationSurfaceVisible, true);
  assert.equal(h.view().updateConfirmationTitle, 'Confirm update and restart');
  assert.equal(h.view().updateStatus, 'Confirm Update & Restart to continue.');
  h.controller.confirmUpdate(update);
  await h.clock.flush();
  assert.equal(h.requests.at(-1).path, '/admin/update-run');
  assert.equal(h.requests.at(-1).method, 'POST');
  assert.deepEqual(JSON.parse(h.requests.at(-1).body), {
    expected_current_version: '1.6.0-beta.33',
    expected_target_version: '1.6.0-beta.34',
  });
  // beta.32: the confirmation card stays as the progress region.
  const v = h.view();
  assert.equal(v.updateConfirmationSurfaceVisible, true);
  assert.equal(v.updateConfirmationProgressVisible, true);
  assert.equal(v.updateRequestPending, true);
  assert.equal(v.updateConfirmationTitle, 'Preparing update and restart');
  assert.equal(v.updateConfirmationCopy('a', 'b'), 'Validating the exact package target and preparing restore state.');
  assert.equal(v.updateProgressCopy, 'Preparing update and restart...');
  assert.equal(v.updateStatus, 'Preparing update and restart...');
  assert.equal(v.updateRunning, true);
  return h.requests.at(-1);
}

async function expectCountdownThenGate(h, mode, startSeconds) {
  const v = h.view();
  if (mode !== 'restart') {
    assert.equal(v.updateHandoffActive, true);
    assert.equal(v.updateConfirmationTitle, 'Restart scheduled');
    assert.equal(v.updateConfirmationCopy('a', 'b'), H.HOST_RESTART_HANDOFF_COPY);
    assert.equal(v.updateProgressCopy, 'Restart scheduled.');
    assert.equal(v.updateStatus, 'Restart scheduled.');
    assert.equal(v.updateRunning, true, 'Update controls stay disabled during the countdown');
  } else {
    assert.equal(v.restartHandoffActive, true);
    assert.equal(v.restartStatus, 'Restart scheduled.');
    assert.equal(v.restartHandoffCopy, 'Please wait while Oysterun restarts. This usually takes about 30 seconds.');
    assert.equal(v.restartLoading, true, 'Restart Host stays disabled during the countdown');
  }
  await h.clock.advance(0);
  const countdown = () => (mode !== 'restart' ? h.view().updateCountdownCopy : h.view().restartCountdownCopy);
  assert.equal(countdown(), `The Host restarts in ${startSeconds} seconds.`);
  await h.clock.advance(3000);
  assert.equal(countdown(), `The Host restarts in ${startSeconds - 3} seconds.`);
  assert.equal(h.gates.length, 0, 'no sign-in gate before the countdown ends');
  const statusBefore = h.requests.filter((entry) => entry.path === '/admin/update-status').length;
  await h.clock.advance((startSeconds - 3) * 1000);
  assert.equal(h.gates.length, 1, 'the countdown end signals the boundary once (P437 keeps the page signed in)');
  // P450: the page keeps its overlay and follows the Host until the result.
  assert.equal(h.controller.getState().reconnecting, true, 'the overlay shows Restarting and reconnecting');
  assert.equal(h.controller.getState().running, true);
  await h.clock.advance(30000);
  assert.equal(h.gates.length, 1);
  assert.ok(h.requests.filter((entry) => entry.path === '/admin/update-status').length > statusBefore,
    'the page follows the Host status after the countdown');
}

test('(a) the scheduling response wins the race: Restart scheduled + countdown, then the sign-in gate', async () => {
  const h = controllerHarness();
  const post = await confirmUpdate(h);
  post.resolve(scheduled(h.clock));
  await h.clock.flush();
  assert.equal(h.controller.getState().update.update_operation.operation_id, 'op-new', 'Host Preferences receives the operation');
  assert.equal(h.controller.getState().ownOperationId, 'op-new', 'P450: the overlay follows the answered operation');
  await expectCountdownThenGate(h, 'latest', 10);
  assert.equal(h.requests[0].path, '/admin/update-run', 'no status follow before the countdown');
  assert.doesNotMatch(h.visibleText(), /Logical transport closed/);
});

test('(b) the transport closes before the POST answers: stays running, follows update-status by operation identity', async () => {
  const h = controllerHarness();
  let statusCalls = 0;
  h.answers.set('/admin/update-status', ({ resolve, reject }) => {
    statusCalls += 1;
    if (statusCalls === 1) reject(transportClosed()); // Host busy preparing; transport not back yet
    else if (statusCalls === 2) resolve(update); // only the previous operation is visible
    else if (statusCalls === 3) resolve({ ...update, update_operation: { operation_id: 'op-new', status: 'preparing', running: true, blocking: true, phase: 'Installing package' } });
    else resolve(scheduled(h.clock, 'op-new', 10));
  });
  const post = await confirmUpdate(h);
  post.reject(transportClosed());
  await h.clock.flush();
  for (let poll = 1; poll <= 3; poll += 1) {
    const v = h.view();
    assert.equal(h.controller.getState().ownOperationId, '',
      `P450: the overlay shows no steps until the Host reports the new operation (before poll ${poll})`);
    assert.equal(v.updateRunning, true, `still running before poll ${poll}`);
    assert.equal(v.updateProgressCopy, 'Preparing update and restart...');
    assert.equal(v.updateError, '');
    assert.doesNotMatch(h.visibleText(), /Logical transport closed/);
    await h.clock.advance(2000);
  }
  await h.clock.advance(2000);
  const follows = h.requests.filter((entry) => entry.path === '/admin/update-status');
  assert.equal(follows.length, 4);
  assert.deepEqual(follows.map((entry) => entry.at - post.at), [2000, 4000, 6000, 8000], 'beta.32 polls every 2 s');
  assert.equal(follows[0].method, 'GET');
  assert.equal(h.controller.getState().update.update_operation.operation_id, 'op-new');
  assert.equal(h.controller.getState().ownOperationId, 'op-new');
  await expectCountdownThenGate(h, 'latest', 10);
  assert.doesNotMatch(h.visibleText(), /Logical transport closed/);
});

test('a previous operation with execute_not_before is not mistaken for the new one', async () => {
  const h = controllerHarness();
  const stale = { ...scheduled(h.clock, 'op-previous', 5) };
  h.answers.set('/admin/update-status', ({ resolve }) => resolve(stale));
  const post = await confirmUpdate(h);
  post.reject(transportClosed());
  await h.clock.advance(10000);
  assert.equal(h.view().updateHandoffActive, false, 'the operation identity guard ignores op-previous');
  assert.equal(h.view().updateRunning, true);
});

test('a real HTTP refusal closes the overlay and shows the Host error at the top of the page', async () => {
  const h = controllerHarness();
  const post = await confirmUpdate(h);
  post.reject(httpError(409, { error: 'Expected target version changed.' }));
  await h.clock.flush();
  const v = h.view();
  assert.equal(v.updateRunning, false);
  // P450 (Owner Q5 B): refused before any step: the overlay closes, the reason is at the top.
  assert.deepEqual(refusalText(h), ['Expected target version changed.']);
  assert.equal(h.controller.getState().confirmationVisible, false);
  await h.clock.advance(60000);
  assert.equal(h.requests.filter((entry) => entry.path === '/admin/update-status').length, 0, 'no follow after an HTTP answer');
  assert.equal(h.gates.length, 0);
});

test('P481: a 401 on the lifecycle request signs out only when the Host confirms the sign-in ended', async () => {
  let h = controllerHarness({ hostEndsSignIn: true });
  let post = await confirmUpdate(h);
  post.reject(httpError(401, { error: 'Authentication required' }));
  await h.clock.flush();
  assert.equal(h.expired.length, 1, 'confirmed: signed out');
  assert.deepEqual(refusalText(h), []);
  h = controllerHarness({ hostEndsSignIn: false });
  post = await confirmUpdate(h);
  post.reject(httpError(403, { error: 'Debug options are disabled' }));
  await h.clock.flush();
  assert.equal(h.expired.length, 0, 'still signed in: no sign-out');
  assert.deepEqual(refusalText(h), ['Debug options are disabled'], 'the Host error is shown instead');
});

test('an HTTP failure without Host text shows beta.32 HTTP <status>', async () => {
  const h = controllerHarness();
  const post = await confirmUpdate(h);
  post.reject(httpError(502, {}));
  await h.clock.flush();
  assert.deepEqual(refusalText(h), ['HTTP 502']);
});

test('P450 a terminal failed operation found by the follow shows the Host result in the overlay', async () => {
  const h = controllerHarness();
  let calls = 0;
  h.answers.set('/admin/update-status', ({ resolve }) => {
    calls += 1;
    resolve({
      ...update,
      update_operation: {
        operation_id: 'op-new', status: 'preparation_failed', running: false,
        root_failure: { check: 'disk', safe_message: 'Not enough free disk space for the update.' },
      },
      ...(calls >= 3 ? { lifecycle_result: lifecycleResult('op-new') } : {}),
    });
  });
  const post = await confirmUpdate(h);
  post.reject(transportClosed());
  await h.clock.advance(2000);
  assert.equal(h.view().updateRunning, true, 'the overlay waits for the Host result');
  await h.clock.advance(4000);
  assert.equal(h.view().updateRunning, false);
  assert.equal(h.controller.getState().result.headline, 'Update did not succeed');
  assert.deepEqual(h.refusals, [], 'a failure seen in the overlay is not a page notice');
  assert.equal(h.gates.length, 0);
});

test('P450 a terminal operation missing its result ends the overlay after the bounded grace period', async () => {
  const h = controllerHarness();
  h.answers.set('/admin/update-status', ({ resolve }) => resolve({
    ...update,
    current_version: '1.6.0-beta.33',
    update_operation: {
      operation_id: 'op-new', status: 'update_check_failed', running: false, blocking: false,
      transaction_kind: 'update_latest_and_restart', restart_attempted: false,
      updated_at: '2026-11-03T00:00:00Z',
      lifecycle_progress: {
        schema: 'oysterun.lifecycle_progress.v1', kind: 'update', current_step: 1, total_steps: 6,
        stage: 'checking_and_preparing', status: 'failed', stage_started_at: '2026-11-03T00:00:00Z',
      },
      root_failure: { check: 'stale_target', safe_message: 'The confirmed update changed. Check for updates and confirm the exact version again.' },
    },
    lifecycle_result: null,
  }));
  (await confirmUpdate(h)).reject(transportClosed());
  await h.clock.advance(6000);
  assert.equal(h.view().updateRunning, true, 'the Host receives a bounded chance to publish its result');
  await h.clock.advance(4000);
  assert.equal(h.view().updateRunning, false);
  const result = h.controller.getState().result;
  assert.equal(result.headline, 'Update did not succeed');
  assert.equal(result.summary, 'Nothing was changed. Oysterun 1.6.0-beta.33 is still running.');
  assert.match(result.details.join(' '), /The confirmed update changed/);
  assert.deepEqual(h.refusals, [], 'the terminal result remains in the existing overlay');
});

test('an HTTP failure while following is shown; 401/403 while following enters the gate', async () => {
  const failed = controllerHarness();
  failed.answers.set('/admin/update-status', ({ reject }) => reject(httpError(500, { error: 'Update status unavailable.' })));
  (await confirmUpdate(failed)).reject(transportClosed());
  await failed.clock.advance(2000);
  assert.deepEqual(refusalText(failed), ['Update status unavailable.']);

  for (const status of [401, 403]) {
    const h = controllerHarness();
    h.answers.set('/admin/update-status', ({ reject }) => reject(httpError(status, { error: 'Authentication required' })));
    (await confirmUpdate(h)).reject(transportClosed());
    await h.clock.advance(2000);
    assert.equal(h.gates.length, 1, `${status} means the restart already ended this dashboard session`);
    assert.doesNotMatch(h.visibleText(), /Authentication required|Logical transport closed/);
  }
});

test('sustained follow unreachability reports a retryable error but keeps following in the background', async () => {
  for (const hidden of [false, true]) {
    const h = controllerHarness({ hidden: () => hidden });
    h.answers.set('/admin/update-status', ({ reject }) => reject(transportClosed()));
    (await confirmUpdate(h)).reject(transportClosed());
    await h.clock.advance(14000);
    assert.equal(h.view().updateRunning, true, `not before the retry deadline (hidden=${hidden})`);
    await h.clock.advance(4000);
    assert.equal(h.gates.length, 0);
    assert.equal(h.view().updateRunning, false);
    assert.equal(h.controller.getState().confirmationVisible, false);
    assert.deepEqual(refusalText(h), ['Could not connect to Host. Check the connection and retry.']);
    assert.doesNotMatch(h.visibleText(), /Logical transport closed/);
    const pollsAtError = h.requests.filter((entry) => entry.path === '/admin/update-status').length;
    await h.clock.advance(4000);
    assert.ok(
      h.requests.filter((entry) => entry.path === '/admin/update-status').length > pollsAtError,
      'status tracking continues after the retryable error'
    );
  }
});

test('walk fix: a lifecycle POST that never reaches Host reports connectivity after 15 s and permits an explained retry', async () => {
  for (const hidden of [false, true]) {
    const h = controllerHarness({ hidden: () => hidden });
    h.answers.set('/admin/update-status', ({ reject }) => reject(transportClosed()));
    await confirmUpdate(h);
    await h.clock.advance(14000);
    assert.equal(h.view().updateRunning, true, `pending before deadline (hidden=${hidden})`);
    await h.clock.advance(1000);
    assert.equal(h.view().updateRunning, false, `released at deadline (hidden=${hidden})`);
    assert.equal(h.controller.getState().confirmationVisible, false);
    assert.deepEqual(refusalText(h), ['Could not connect to Host. Check the connection and retry.']);
    assert.equal(h.gates.length, 0);
    const firstPost = h.requests.find((entry) => entry.path === '/admin/update-run');
    h.controller.openUpdateConfirmation(update);
    h.controller.confirmUpdate(update);
    await h.clock.flush();
    const posts = h.requests.filter((entry) => entry.path === '/admin/update-run');
    assert.equal(posts.length, 2, 'Retry sends one new guarded request after the first had no answer');
    assert.notEqual(posts[1], firstPost);
    posts[1].reject(httpError(409, { error: 'An update operation is already running.' }));
    await h.clock.flush();
    assert.equal(refusalText(h).at(-1), 'An update operation is already running.');
  }
});

test('walk review: a lost POST response can recover after more than 15 s when the Host operation appears', async () => {
  const h = controllerHarness();
  let statusCalls = 0;
  h.answers.set('/admin/update-status', ({ resolve, reject }) => {
    statusCalls += 1;
    if (statusCalls <= 8) reject(transportClosed());
    else resolve(scheduled(h.clock, 'op-late', 10));
  });
  await confirmUpdate(h); // POST intentionally remains unanswered.
  await h.clock.advance(15000);
  assert.deepEqual(refusalText(h), ['Could not connect to Host. Check the connection and retry.']);
  assert.equal(h.view().updateRunning, false);
  await h.clock.advance(3000);
  assert.equal(h.view().updateRunning, true, 'the late Host operation reopens the progress overlay');
  assert.equal(h.controller.getState().update.update_operation.operation_id, 'op-late');
  await expectCountdownThenGate(h, 'latest', 10);
});

test('walk review: once the request operation was observed, a restart outage enters the sign-in gate', async () => {
  const h = controllerHarness();
  let statusCalls = 0;
  h.answers.set('/admin/update-status', ({ resolve, reject }) => {
    statusCalls += 1;
    if (statusCalls === 1) {
      resolve({
        ...update,
        update_operation: { operation_id: 'op-seen', status: 'preparing', running: true, blocking: true },
      });
    } else reject(transportClosed());
  });
  const post = await confirmUpdate(h);
  await h.clock.advance(2000);
  post.reject(transportClosed()); // observer -> follow must retain that the operation was seen.
  await h.clock.flush();
  await h.clock.advance(18000);
  assert.equal(h.gates.length, 1);
  assert.doesNotMatch(h.visibleText(), /Could not connect to Host/);
});

test('walk review: a failed step does not stop polling while its operation is still finishing', async () => {
  const h = controllerHarness();
  let statusCalls = 0;
  h.answers.set('/admin/update-status', ({ resolve }) => {
    statusCalls += 1;
    const lifecycle_progress = {
      schema: 'oysterun.lifecycle_progress.v1', kind: 'update', current_step: 4, total_steps: 6,
      stage: 'verify', status: 'failed', stage_started_at: new Date(h.clock.now()).toISOString(),
    };
    if (statusCalls === 1) {
      resolve({
        ...update,
        update_operation: {
          operation_id: 'op-finishing', status: 'rolling_back', running: true, blocking: true,
          lifecycle_progress,
        },
      });
    } else {
      resolve({
        ...update,
        update_operation: {
          operation_id: 'op-finishing', status: 'rolled_back', running: false, blocking: false,
          lifecycle_progress,
          root_failure: { check: 'verify', safe_message: 'Verification failed.' },
        },
        lifecycle_result: lifecycleResult('op-finishing'),
      });
    }
  });
  await confirmUpdate(h);
  await h.clock.advance(2000);
  assert.equal(h.view().updateRunning, true, 'the controller keeps following the still-blocking rollback');
  await h.clock.advance(4000);
  assert.equal(h.view().updateRunning, false);
  assert.equal(h.controller.getState().update.update_operation.status, 'rolled_back');
  assert.equal(h.controller.getState().result.operation_id, 'op-finishing');
});

test('walk fix: terminal rolled_back status stops Preparing update without a reload', async () => {
  const h = controllerHarness();
  h.answers.set('/admin/update-status', ({ resolve }) => resolve({
    ...update,
    update_operation: {
      operation_id: 'op-new',
      status: 'rolled_back',
      running: false,
      blocking: false,
      phase: 'Update failed; prior Host and Sessions are restored and usable.',
      root_failure: {
        check: 'runtime_validation_failed',
        stage: 'package_preparation',
        safe_message: 'The candidate package did not pass runtime validation.',
      },
    },
    lifecycle_result: lifecycleResult('op-new'),
  }));
  await confirmUpdate(h);
  await h.clock.advance(4000);
  assert.equal(h.view().updateRunning, false);
  assert.equal(h.controller.getState().confirmationVisible, false);
  assert.equal(h.controller.getState().update.update_operation.status, 'rolled_back');
  assert.equal(h.controller.getState().result.outcome, 'rolled_back', 'the overlay shows the result');
});

test('walk fix: rolled_back with a recorded failure remains diagnostic-worthy after reload', () => {
  assert.equal(H.hasOysterunLifecycleFailure({
    status: 'rolled_back',
    running: false,
    root_failure: { check: 'runtime_validation_failed', safe_message: 'Validation failed.' },
  }), true);
  assert.equal(H.hasOysterunLifecycleFailure({
    status: 'update_complete',
    running: false,
  }), false);
});

test('no new operation within 60 s shows the beta.32 default copy, never the raw transport error', async () => {
  const h = controllerHarness();
  h.answers.set('/admin/update-status', ({ resolve }) => resolve(update));
  (await confirmUpdate(h)).reject(transportClosed());
  await h.clock.advance(58000);
  assert.equal(h.view().updateRunning, true);
  await h.clock.advance(4000);
  assert.equal(h.view().updateRunning, false);
  assert.deepEqual(refusalText(h), ['Could not schedule update.']);
  assert.doesNotMatch(h.visibleText(), /Logical transport closed/);
});

test('Restart Host uses the same controller: Restart scheduled + countdown, then the sign-in gate', async () => {
  const h = controllerHarness();
  h.controller.restartHost(update);
  await h.clock.flush();
  const post = h.requests.at(-1);
  assert.equal(post.path, '/dev/restart-host');
  assert.equal(post.method, 'POST');
  assert.equal(post.body, '{}');
  assert.equal(h.view().restartStatus, H.HOST_RESTART_PREPARING_COPY);
  assert.equal(h.view().restartLoading, true);
  assert.equal(h.view().restartHandoffActive, false);
  post.resolve({ ...scheduled(h.clock, 'op-restart', 10), update_operation: { ...scheduled(h.clock, 'op-restart', 10).update_operation, transaction_kind: 'restart_only' } });
  await h.clock.flush();
  await expectCountdownThenGate(h, 'restart', 10);
});

test('Restart Host with the transport closing first follows update-status and reaches the gate', async () => {
  const h = controllerHarness();
  h.answers.set('/admin/update-status', ({ resolve, count }) => resolve(count < 2 ? update : scheduled(h.clock, 'op-restart', 10)));
  h.controller.restartHost(update);
  await h.clock.flush();
  h.requests.at(-1).reject(transportClosed());
  await h.clock.advance(2000);
  assert.equal(h.view().restartStatus, H.HOST_RESTART_PREPARING_COPY, 'still preparing, raw error not shown');
  await h.clock.advance(2000);
  await expectCountdownThenGate(h, 'restart', 10);
  assert.doesNotMatch(h.visibleText(), /Logical transport closed/);
});

test('Restart Host refused before any step shows the Host error at the top of the page', async () => {
  const h = controllerHarness();
  h.controller.restartHost(update);
  await h.clock.flush();
  h.requests.at(-1).reject(httpError(409, { error: 'Host restart is unavailable on this stack.' }));
  await h.clock.flush();
  assert.equal(h.view().restartLoading, false);
  assert.deepEqual(refusalText(h), ['Host restart is unavailable on this stack.']);
});

test('beta.32 normalizeHostRestartHandoff rejects a payload without execute_not_before (followed, not shown raw)', async () => {
  assert.throws(() => H.normalizeHostRestartHandoff({}, 'latest', 0), /missing a valid execute_not_before/);
  const h = controllerHarness();
  h.answers.set('/admin/update-status', ({ resolve }) => resolve(scheduled(h.clock, 'op-new', 10)));
  (await confirmUpdate(h)).resolve({ ...update, update_operation: { operation_id: 'op-new', running: true } });
  await h.clock.advance(2000);
  assert.equal(h.view().updateHandoffActive, true, 'the follow found the handoff');
});

test('beta.32 operation phase and blocking rules', () => {
  assert.equal(H.isOysterunUpdateOperationBlocking({ update_operation: { status: 'update_complete' } }), false);
  assert.equal(H.isOysterunUpdateOperationBlocking({ update_operation: { status: 'preparing' } }), true);
  assert.equal(H.isOysterunUpdateOperationBlocking({ update_operation: { blocking: false, running: true } }), false);
  assert.equal(H.getOysterunUpdatePhase({ update_operation: { status: 'update_complete', final_observed_version: '1.6.0-beta.34' } }, { updateRunning: false, updateStatus: '' }), 'Oysterun updated to 1.6.0-beta.34.');
  assert.equal(H.getOysterunUpdatePhase(update, { updateRunning: true, updateStatus: 'Restart scheduled.' }), 'Restart scheduled.');
});

const recoveryActions = [
  ['restart_only', 'Restart Host', 'Restart did not finish'],
  ['complete_update_and_restart', 'Update & Restart', 'Update is ready to finish'],
  ['repair_and_restart', 'Update & Restart', 'Update did not finish'],
  ['restore_and_restart', 'Restore and restart', 'The new version could not start'],
];
const recoveryUpdate = (kind = 'repair_and_restart') => {
  const [, label, title] = recoveryActions.find(([candidate]) => candidate === kind);
  return {
    ...update,
    update_operation: {
      operation_id: 'op-recovery', status: 'update_recovery_required', running: false,
      blocking: true, transaction_kind: kind === 'restart_only' ? 'restart_only' : 'update_latest_and_restart',
      target_version: '1.6.0-beta.34', last_working_version: '1.6.0-beta.32',
    },
    recovery_plan: { user_action: {
      kind, label, title, target_version: kind === 'restore_and_restart' ? '1.6.0-beta.32' : '1.6.0-beta.34',
      description: `${title} description`, confirmation: `${title} confirmation`,
    } },
  };
};

test('P439 exposes all four restart-bearing recovery confirmations with their exact primary actions', () => {
  for (const [kind, primary, title] of recoveryActions) {
    const h = controllerHarness();
    h.controller.openRecoveryConfirmation(recoveryUpdate(kind));
    const v = h.view();
    assert.equal(v.updateConfirmationSurfaceVisible, true, kind);
    assert.equal(v.recoveryConfirmation, true, kind);
    assert.equal(v.updateConfirmationTitle, title, kind);
    assert.equal(v.updateConfirmationCopy('ignored', 'ignored'), `${title} confirmation`, kind);
    assert.equal(v.updateConfirmRunLabel, primary, kind);
  }
});

test('P439 recovery posts the selected kind; an immediate refusal is shown at the top of the page', async () => {
  const h = controllerHarness();
  const current = recoveryUpdate('repair_and_restart');
  h.controller.openRecoveryConfirmation(current);
  h.controller.confirmUpdate(current);
  await h.clock.flush();
  const post = h.requests.at(-1);
  assert.equal(post.path, '/admin/lifecycle-run');
  assert.equal(post.method, 'POST');
  assert.deepEqual(JSON.parse(post.body), { kind: 'repair_and_restart' });
  assert.equal(h.view().updateConfirmationTitle, 'Preparing recovery and restart');
  assert.equal(h.view().updateProgressCopy, 'Preparing recovery and restart...');
  post.reject(httpError(409, { error: 'Recovery evidence changed.' }));
  await h.clock.flush();
  assert.equal(h.controller.getState().confirmationVisible, false);
  assert.deepEqual(refusalText(h), ['Recovery evidence changed.']);
});

test('P439 recovery accepts a reused operation id once that operation has a restart schedule', async () => {
  const h = controllerHarness();
  const current = recoveryUpdate('repair_and_restart');
  h.answers.set('/admin/update-status', ({ resolve }) => resolve({
    ...current,
    execute_not_before: new Date(h.clock.now() + 10000).toISOString(),
    update_operation: {
      ...current.update_operation, status: 'restart_scheduled', running: true,
      execute_not_before: new Date(h.clock.now() + 10000).toISOString(),
    },
  }));
  h.controller.openRecoveryConfirmation(current);
  h.controller.confirmUpdate(current);
  await h.clock.flush();
  assert.equal(h.requests.at(-1).path, '/admin/lifecycle-run');
  await h.clock.advance(2000);
  assert.equal(h.controller.getState().update.update_operation.operation_id, 'op-recovery');
  await expectCountdownThenGate(h, 'repair_and_restart', 10);
});

test('P439 recovery follows a no-response request by the reused operation id', async () => {
  const h = controllerHarness();
  const current = recoveryUpdate('restore_and_restart');
  h.answers.set('/admin/update-status', ({ resolve }) => resolve({
    ...current,
    execute_not_before: new Date(h.clock.now() + 10000).toISOString(),
    update_operation: {
      ...current.update_operation, status: 'restart_scheduled', running: true,
      execute_not_before: new Date(h.clock.now() + 10000).toISOString(),
    },
  }));
  h.controller.openRecoveryConfirmation(current);
  h.controller.confirmUpdate(current);
  await h.clock.flush();
  const post = h.requests.at(-1);
  post.reject(transportClosed());
  await h.clock.advance(2000);
  assert.equal(h.view().updateHandoffActive, true);
  assert.equal(h.view().updateError, '');
  assert.doesNotMatch(h.visibleText(), /Logical transport closed/);
});

// ---------------------------------------------------------------- boundary

function boundaryHarness({ path: initialPath = '/app/settings', token = 'dash-token', sessionSeed = [], status, restartStatus, login, lifecycleResult = null } = {}) {
  const clock = fakeClock();
  const fetches = [];
  const events = new EventTarget();
  const local = new Map(token ? [['oysterun_token', token]] : []);
  const session = new Map(sessionSeed);
  const shellNotices = [];
  const lifecycleReads = [];
  const lifecycleNotices = [];
  const signedInTransitions = [];
  const location = { pathname: initialPath, search: '' };
  const storage = (map) => ({
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  });
  class PopStateEvent extends Event {}
  const window = {
    localStorage: storage(local),
    sessionStorage: storage(session),
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    location,
    history: { replaceState(_state, _title, url) { const parsed = new URL(url, 'https://host.test'); location.pathname = parsed.pathname; location.search = parsed.search; } },
    addEventListener: (...args) => events.addEventListener(...args),
    removeEventListener: (...args) => events.removeEventListener(...args),
    dispatchEvent: (event) => events.dispatchEvent(event),
  };
  const json = (code, body) => ({ ok: code >= 200 && code < 300, status: code, json: async () => body });
  const fakeFetch = async (url, init = {}) => {
    const entry = { url, method: init.method || 'GET', headers: init.headers, body: init.body, at: clock.now() };
    fetches.push(entry);
    if (url === '/auth/status') return status(entry);
    if (url === '/auth/restart-status') return restartStatus(entry, fetches.filter((item) => item.url === url).length);
    if (url === '/auth/login') return login(entry);
    if (url === '/auth/logout') return json(200, {});
    if (url.startsWith('/session/status')) return json(200, {});
    throw new Error(`unexpected fetch ${url}`);
  };
  const capacitorAuth = { exports: {} };
  vm.runInNewContext(capacitorAuthSource, {
    module: capacitorAuth,
    exports: capacitorAuth.exports,
    window,
    URL,
    URLSearchParams,
    console,
    require(id) {
      if (id === './device/OysterunDevice') return {
        isOysterunNativeApp: () => window.Capacitor?.isNativePlatform?.() === true,
        getOysterunAppStartPageUrl: () =>
          window.Capacitor?.getPlatform?.() === 'android' ? 'https://localhost/index.html' : 'capacitor://localhost/index.html',
      };
      throw Error(`Unexpected Capacitor auth dependency ${id}`);
    },
  });
  const module = { exports: {} };
  vm.runInNewContext(boundarySource, {
    module, exports: module.exports, console, window, fetch: fakeFetch, AbortController, CustomEvent, PopStateEvent, URL, URLSearchParams, FormData: class {
      constructor(form) { this.form = form; }
      get(name) { return this.form.values[name]; }
    },
    require(id) {
      if (id === 'react') return React;
      if (id === '../../../connectivity/managed-host-browser.mjs') return {
        managedHostFetch: fakeFetch,
        async refreshManagedHostAuthentication() {},
        async closeManagedHostBrowserConnection() {},
      };
      if (id === '../../../connectivity/managed-host-unavailable-response.mjs') return { isManagedHostUnavailableResponse };
      if (id === './OysterunHostAuthBoundary.css') return {};
      if (id === './device/OysterunDevice') return {
        isOysterunNativeApp: () => window.Capacitor?.isNativePlatform?.() === true,
        getOysterunAppStartPageUrl: () =>
          window.Capacitor?.getPlatform?.() === 'android' ? 'https://localhost/index.html' : 'capacitor://localhost/index.html',
      };
      if (id === './OysterunPageLoadingCard') return loadingCardModule(React);
      if (id === './OysterunStaleSessionNotice') return { OYSTERUN_STALE_SESSION_NOTICE_PARAM: 'stale_clean_chat', queueOysterunStaleSessionNotice() {} };
      if (id === './OysterunCapacitorDashboardAuth') return capacitorAuth.exports;
      if (id === './OysterunNotificationRuntime') return { ensureOysterunIOSPushRegistered: async () => undefined };
      if (id === './OysterunHostClient') return {
        OYSTERUN_HOST_REQUEST_REJECTED_EVENT: 'oysterun-host-request-rejected',
        requestOysterunSessionSurface: async (path) => {
          lifecycleReads.push(path);
          return { lifecycle_result: lifecycleResult };
        },
        setOysterunHostSignedIn(signedIn) {
          signedInTransitions.push(Boolean(signedIn));
        },
      };
      if (id === './OysterunLifecycleResult') return loadLifecycleResult();
      if (id === './OysterunLifecycleResultNotice') return {
        showOysterunLifecycleResultNotice: (result) => {
          if (result) lifecycleNotices.push(result);
          return Boolean(result);
        },
      };
      if (id === './OysterunLifecycleResultTrigger') return lifecycleResultTrigger;
      if (id === './OysterunShellNotice') return {
        OysterunShellNoticeRegion: () => null,
        showOysterunShellNotice: (content, options) => { shellNotices.push({ content, options }); },
        resolveOysterunShellNotice: () => undefined,
      };
      if (id === './OysterunControls') return { OysterunChevron: () => null, OysterunRefreshIcon: () => null };
      if (id === './OysterunAccountLoginHelpers') return {
        HOST_ACCOUNT_LOGIN_AUTO_PARAM: 'auto_account_login',
        HOST_ACCOUNT_LOGIN_CODE_PARAM: 'host_login_code',
        HOST_ACCOUNT_LOGIN_ERROR_PARAM: 'account_login_error',
        HOST_AUTO_ACCOUNT_LOGIN_GUARD_STORAGE_KEY: 'oysterun.auto-account-login-attempted',
        HOST_AUTO_ACCOUNT_LOGIN_GUARD_WINDOW_MS: 30_000,
        isAllowedHostAccountLoginOrigin: () => false,
        formatAccountLoginErrorMessage: (code) => code || '',
        consumeAccountLoginParamsFromUrl: () => ({ autoAccountLogin: false, hostLoginCode: null, accountLoginError: null, cleanedUrl: null }),
      };
      throw Error(`Unexpected dependency ${id}`);
    },
  });
  const boundary = module.exports;
  let mounts = 0;
  function MailProbe() {
    React.useEffect(() => { mounts += 1; }, []);
    return React.createElement('div', { id: 'mail-probe' }, 'Mail');
  }
  let renderer;
  act(() => {
    renderer = TestRenderer.create(React.createElement(boundary.OysterunHostAuthBoundary, null, React.createElement(MailProbe)));
  });
  const all = (predicate) => renderer.root.findAll(predicate);
  const textOf = (node) => (typeof node === 'string' ? node : (node.children || []).map(textOf).join(''));
  return {
    clock, fetches, local, session, location, boundary, shellNotices, lifecycleReads, lifecycleNotices, signedInTransitions,
    async settle(ms = 0) { await act(async () => { await clock.advance(ms); }); },
    authChanged() { window.dispatchEvent(new CustomEvent('oysterun-host-auth-changed')); },
    restartGate() { window.dispatchEvent(new CustomEvent('oysterun-host-restart-gate')); },
    requestRejected(detail) { window.dispatchEvent(new CustomEvent('oysterun-host-request-rejected', { detail })); },
    app: () => all((node) => node.props.id === 'mail-probe').length === 1,
    mounts: () => mounts,
    reconnectScreen() {
      const [screen] = all((node) => node.props['data-oysterun-host-auth-check'] === 'true');
      if (!screen) return null;
      const headings = all((node) => node.type === 'h1');
      const paragraphs = all((node) => node.type === 'p');
      const details = all((node) => node.type === 'details');
      const buttons = all((node) => node.type === 'button');
      return {
        heading: headings.length ? textOf(headings[0]) : '',
        paragraphs: paragraphs.map(textOf),
        options: details.length ? textOf(details[0]) : '',
        optionsOpen: details.length ? details[0].props.open === true : false,
        async logout() {
          const button = buttons.find((node) => textOf(node) === 'Log out and open login');
          assert.ok(button, 'explicit logout button is present');
          await act(async () => {
            button.props.onClick();
            await clock.advance(0);
          });
        },
      };
    },
    login() {
      const [card] = all((node) => node.props['data-oysterun-react-login'] === 'true');
      if (!card) return null;
      const [input] = all((node) => node.type === 'input');
      const [button] = all((node) => node.type === 'button');
      const notice = all((node) => node.type === 'div' && typeof node.props.className === 'string' && node.props.className.split(' ')[0] === 'oysterun-host-login-notice');
      const error = all((node) => node.props.className === 'oysterun-host-login-error');
      return {
        inputDisabled: input.props.disabled === true,
        buttonDisabled: button.props.disabled === true,
        button: textOf(button),
        notice: notice.length ? textOf(notice[0]) : '',
        noticeIsError: notice.length ? notice[0].props.className.split(' ').includes('is-error') : false,
        error: error.length ? textOf(error[0]) : '',
        async submit(password) {
          const [form] = all((node) => node.type === 'form');
          await act(async () => {
            form.props.onSubmit({ preventDefault() {}, currentTarget: { values: { password }, reset() {} } });
            await clock.advance(0);
          });
        },
      };
    },
    unmount() { act(() => renderer.unmount()); },
  };
}
const response = (code, body) => ({ ok: code >= 200 && code < 300, status: code, json: async () => body });
const READY = { status: 'ready', login_blocked: false, code: null, retry_after_seconds: 0 };
const BLOCKED = { status: 'restart_in_progress', login_blocked: true, code: 'host_restart_in_progress', retry_after_seconds: 1 };

test('boundary: signed-in load and reconnect restore call the shared P450 lifecycle presenter', async () => {
  const lifecycleResult = {
    schema: 'oysterun.lifecycle_result.v1',
    operation_id: 'terminal-restart-1',
    completed_at: '2026-11-02T01:00:00.000Z',
    notice_after_sign_in: true,
    headline: 'Host restarted.',
    details: [],
  };
  const b = boundaryHarness({
    lifecycleResult,
    status: () => response(200, { authenticated: true }),
    restartStatus: () => response(200, READY),
  });
  assert.equal(b.lifecycleReads.length, 0, 'page-load notice waits until the child shell has mounted');
  await b.settle();
  await b.settle();
  assert.ok(b.lifecycleReads.includes('/admin/lifecycle-status'));
  assert.equal(b.lifecycleNotices.at(-1).operation_id, 'terminal-restart-1');

  const shownAfterLoad = b.lifecycleNotices.length;
  b.restartGate();
  await b.settle();
  assert.equal(b.boundary.getOysterunHostAuthReconnectState(), 'restored');
  assert.ok(b.lifecycleNotices.length > shownAfterLoad);
  assert.equal(b.lifecycleNotices.at(-1).operation_id, 'terminal-restart-1');
  b.unmount();
});

test('boundary: a cold page return after the restart recovery window explains expiry inside the login card', async () => {
  let statusChecks = 0;
  const b = boundaryHarness({
    status: () => {
      statusChecks += 1;
      return statusChecks === 1
        ? response(401, {
            error: 'Dashboard sign-in recovery expired after Host restart',
            code: 'dashboard_restart_recovery_expired',
          })
        : response(401, { error: 'Authentication required' });
    },
    restartStatus: () => response(200, { ...READY, current_host_restart: true, mode: 'restart' }),
  });
  await b.settle();
  // React development remounts and overlapping auth-change checks can make a
  // second request after the first one has consumed the Host recovery hash.
  // That generic rejection must not erase the specific cold-return reason.
  b.authChanged();
  await b.settle();
  assert.equal(b.app(), false);
  assert.equal(b.local.has('oysterun_token'), false);
  assert.equal(b.boundary.getOysterunHostAuthReconnectState(), 'expired');
  assert.equal(
    b.login().notice,
    'Oysterun restarted more than 10 minutes ago.For safety, this browser needs to sign in again. The restart result appears at the top of the Sessions page after you sign in.'
  );
  assert.equal(b.login().noticeIsError, true);
  assert.equal(b.shellNotices.length, 0);
  const persistedReason = b.session.get(b.boundary.HOST_RESTART_LOGIN_EXPIRED_KIND_STORAGE_KEY);
  b.unmount();

  const remounted = boundaryHarness({
    token: '',
    sessionSeed: [[b.boundary.HOST_RESTART_LOGIN_EXPIRED_KIND_STORAGE_KEY, persistedReason]],
    status: () => response(401, { error: 'Authentication required' }),
    restartStatus: () => response(200, READY),
  });
  await remounted.settle();
  assert.match(remounted.login().notice, /The restart result appears/);
  remounted.unmount();
});

test('boundary: a cold return keeps the token through a transport failure, then explains the Host expiry', async () => {
  let statusChecks = 0;
  const b = boundaryHarness({
    status: () => {
      statusChecks += 1;
      // One browser-auth cycle tries bootstrap HTTP, then Managed transport.
      // Both may be unavailable while the Host returns; the next direct
      // bootstrap request must still carry the specific expiry payload.
      if (statusChecks <= 2) throw new TypeError('Failed to fetch');
      return response(401, {
        error: 'Dashboard sign-in recovery expired after Host restart',
        code: 'dashboard_restart_recovery_expired',
      });
    },
    restartStatus: () => response(200, { ...READY, current_host_restart: true, mode: 'latest' }),
  });
  await b.settle();
  assert.equal(b.local.has('oysterun_token'), true);
  assert.equal(b.login(), null);

  await b.settle(3500);
  assert.equal(b.local.has('oysterun_token'), false);
  assert.equal(
    b.login().notice,
    'Oysterun restarted more than 10 minutes ago.For safety, this browser needs to sign in again. The update result appears at the top of the Sessions page after you sign in.'
  );
  b.unmount();
});

test('boundary: an expired login uses neutral copy when restart status is stale', async () => {
  const b = boundaryHarness({
    status: () => response(401, {
      error: 'Dashboard sign-in recovery expired after Host restart',
      code: 'dashboard_restart_recovery_expired',
    }),
    restartStatus: () => response(200, { ...READY, current_host_restart: false, mode: 'restart' }),
  });
  await b.settle();
  assert.equal(
    b.login().notice,
    'Oysterun restarted more than 10 minutes ago.For safety, this browser needs to sign in again.'
  );
  assert.doesNotMatch(b.login().notice, /result appears/);
  b.unmount();
});

test('boundary: a logged-out entry during a restart starts blocked, stays disabled across fetch failures, then shows ready', async () => {
  const b = boundaryHarness({
    token: '',
    status: () => response(401, { error: 'Authentication required' }),
    restartStatus: (_entry, count) => {
      if (count === 1) return response(200, BLOCKED);
      if (count <= 3) throw new TypeError('Failed to fetch');
      if (count === 4) return response(503, { status: 'restart_state_unavailable', login_blocked: true, code: 'host_restart_state_unavailable' });
      if (count === 5) return response(200, BLOCKED);
      return response(200, READY);
    },
  });
  await b.settle();
  let login = b.login();
  assert.equal(login.notice, 'Oysterun is restarting. Sign in will be available when the Host is ready.');
  assert.equal(login.inputDisabled, true);
  assert.equal(login.buttonDisabled, true);
  assert.equal(login.button, 'Restarting...');
  for (let second = 0; second < 3; second += 1) {
    await b.settle(1000);
    login = b.login();
    assert.equal(login.buttonDisabled, true, 'login stays disabled while the Host is unreachable or blocked');
    assert.equal(login.error, '');
  }
  await b.settle(1000);
  login = b.login();
  assert.equal(login.notice, 'Oysterun is ready. Sign in again.');
  assert.equal(login.inputDisabled, false);
  assert.equal(login.buttonDisabled, false);
  assert.equal(login.button, 'Open Oysterun');
  const polls = b.fetches.filter((entry) => entry.url === '/auth/restart-status');
  assert.deepEqual(polls.slice(1).map((entry, index) => entry.at - polls[1].at - index * 1000), [0, 0, 0, 0, 0], 'beta.32 polls every 1 s');
  const settledPolls = polls.length;
  await b.settle(5000);
  assert.equal(b.fetches.filter((entry) => entry.url === '/auth/restart-status').length, settledPolls, 'polling stops at ready');
  assert.equal(b.session.get('oysterun_host_restart_login_return'), '1');
  b.unmount();
});

test('boundary: an unreachable Host at logged-out entry waits fail-closed, then enables login', async () => {
  const b = boundaryHarness({
    token: '',
    status: () => { throw new TypeError('Failed to fetch'); },
    restartStatus: (_entry, count) => {
      if (count <= 2) throw new TypeError('Failed to fetch');
      return response(200, READY);
    },
  });
  await b.settle();
  assert.equal(b.login().notice, 'Waiting for the Host to become available before signing in.');
  assert.equal(b.login().buttonDisabled, true);
  await b.settle(2000);
  assert.equal(b.login().notice, 'Oysterun is ready. Sign in again.');
  assert.equal(b.login().buttonDisabled, false);
  b.unmount();
});


test('boundary: a restart-gate 503 from /auth/login enters the gate instead of showing the server string', async () => {
  let blocked = false;
  const b = boundaryHarness({
    token: '',
    status: () => response(401, {}),
    restartStatus: () => response(200, blocked ? BLOCKED : READY),
    login: () => response(503, { ...BLOCKED, error: 'Oysterun is restarting. Please wait until the Host is ready before signing in.' }),
  });
  await b.settle();
  assert.equal(b.login().buttonDisabled, false);
  assert.equal(b.login().notice, '');
  blocked = true;
  await b.login().submit('secret');
  let login = b.login();
  assert.equal(login.error, '');
  assert.equal(login.notice, 'Oysterun is restarting. Sign in will be available when the Host is ready.');
  assert.equal(login.button, 'Restarting...');
  blocked = false;
  await b.settle(1000);
  login = b.login();
  assert.equal(login.notice, 'Oysterun is ready. Sign in again.');
  b.unmount();
});

test('boundary: ordinary login and ordinary login failure are unchanged', async () => {
  let accept = false;
  const b = boundaryHarness({
    path: '/app/mail',
    token: '',
    status: (entry) => response(entry.headers?.Authorization ? 200 : 401, {}),
    restartStatus: () => response(200, READY),
    login: () => (accept ? response(200, { token: 'ok-token' }) : response(401, { error: 'Invalid password' })),
  });
  await b.settle();
  let login = b.login();
  assert.equal(login.notice, '');
  assert.equal(login.button, 'Open Oysterun');
  assert.equal(login.buttonDisabled, false);
  assert.equal(login.inputDisabled, false);
  await b.login().submit('wrong');
  login = b.login();
  assert.equal(login.error, 'Invalid password');
  assert.equal(login.buttonDisabled, false);
  accept = true;
  await b.login().submit('right');
  await b.settle();
  assert.equal(b.app(), true);
  assert.equal(b.location.pathname, '/app/mail', 'no restart return: the route is kept');
  assert.equal(b.fetches.filter((entry) => entry.url === '/auth/restart-status').length, 1, 'one readiness check, no poll');
  b.unmount();
});


test('P437 boundary: lifecycle signal keeps the mounted route and token through reconnect', async () => {
  let available = true;
  const b = boundaryHarness({
    status: () => available ? response(200, {}) : (() => { throw new TypeError('Host restarting'); })(),
  });
  await b.settle();
  assert.equal(b.app(), true);
  available = false;
  act(() => b.boundary.enterOysterunHostRestartGate());
  await b.settle();
  assert.equal(b.app(), true);
  assert.equal(b.local.get('oysterun_token'), 'dash-token');
  assert.equal(b.fetches.some((entry) => entry.url === '/auth/logout'), false);
  available = true;
  await b.settle(1000);
  assert.equal(b.app(), true);
  assert.equal(b.location.pathname, '/app/settings');
  assert.equal(b.boundary.getOysterunHostAuthReconnectState(), 'restored');
  b.unmount();
});

test('P463 auth decision distinguishes only the two proven expiry responses', async () => {
  const b = boundaryHarness({ status: () => response(200, {}) });
  await b.settle();
  const decide = b.boundary.decideOysterunDashboardAuthentication;
  const base = { sentToken: 'dash-token', currentToken: 'dash-token' };
  assert.equal(decide({ ...base, responseStatus: 200, responseOk: true }).status, 'valid');
  let result = decide({ ...base, responseStatus: 401, responseOk: false, payload: { error: 'Authentication required' } });
  assert.equal(result.status, 'really_expired');
  assert.equal(result.reason, 'authentication_required');
  result = decide({ ...base, responseStatus: 401, responseOk: false, payload: { code: 'dashboard_restart_recovery_expired', error: 'different message' } });
  assert.equal(result.status, 'really_expired');
  assert.equal(result.reason, 'restart_recovery_expired');
  result = decide({ ...base, responseStatus: 401, responseOk: false, payload: { error: 'Dashboard-only endpoint' } });
  assert.equal(result.status, 'unknown');
  assert.equal(result.showLogoutOption, true);
  result = decide({ ...base, currentToken: 'newer-token', responseStatus: 401, responseOk: false, payload: { error: 'Authentication required' } });
  assert.equal(result.status, 'unknown', 'a reply for an older token cannot log out the newer sign-in');
  assert.equal(result.showLogoutOption, true);
  result = decide({ ...base, currentToken: '', responseStatus: 401, responseOk: false, payload: { error: 'Authentication required' } });
  assert.equal(result.status, 'really_expired', 'another tab already removed this sign-in');
  assert.equal(result.reason, 'authentication_required');
  b.unmount();
});

test('P463 another-tab logout plus Authentication required opens login during reconnect', async () => {
  let reconnecting = false;
  const b = boundaryHarness({
    status: () => {
      if (!reconnecting) return response(200, { authenticated: true });
      b.local.delete('oysterun_token');
      return response(401, { error: 'Authentication required' });
    },
  });
  await b.settle();
  reconnecting = true;
  b.restartGate();
  await b.settle();
  assert.equal(b.login() !== null, true);
  assert.equal(b.reconnectScreen(), null);
  assert.equal(b.boundary.getOysterunHostAuthReconnectState(), 'expired');
  b.unmount();
});

test('P463 restart unknown stays signed in, shows stable approved copy after 10 s, then clears itself', async () => {
  let status = response(200, { authenticated: true });
  const b = boundaryHarness({ status: () => status });
  await b.settle();
  status = response(401, { error: 'Dashboard-only endpoint' });
  b.restartGate();
  await b.settle(9999);
  assert.equal(b.app(), true, 'the current page stays visible before the stable-message threshold');
  assert.equal(b.local.get('oysterun_token'), 'dash-token');
  await b.settle(1);
  const screen = b.reconnectScreen();
  assert.equal(screen.heading, "Can't reach the Host right now");
  assert.deepEqual(screen.paragraphs, [
    'Your sign-in is kept, and we keep trying. This usually clears when the Host finishes restarting.',
    'We suggest waiting about 30 more seconds first before clicking the button below.',
  ]);
  assert.match(screen.options, /Log out and open login/);
  assert.match(screen.options, /You can sign in again only after the Host is back/);
  assert.equal(screen.optionsOpen, false, 'logout section is collapsed by default');
  status = response(200, { authenticated: true });
  await b.settle(1000);
  assert.equal(b.app(), true);
  assert.equal(b.reconnectScreen(), null);
  assert.equal(b.local.get('oysterun_token'), 'dash-token');
  b.unmount();
});

test('P463 restart network failure shows no logout option and explicit logout uses the normal clear path', async () => {
  let mode = 'ready';
  const b = boundaryHarness({
    status: () => {
      if (mode === 'ready') return response(200, { authenticated: true });
      if (mode === 'network') throw new TypeError('Host restarting');
      return response(403, { error: 'Unknown authorization response' });
    },
  });
  await b.settle();
  mode = 'network';
  b.restartGate();
  await b.settle(10000);
  assert.equal(b.reconnectScreen().heading, "Can't reach the Host right now");
  assert.equal(b.reconnectScreen().options, '', 'no-answer state has no logout option');
  mode = 'unknown-auth';
  await b.settle(1000);
  assert.match(b.reconnectScreen().options, /Log out and open login/);
  await b.reconnectScreen().logout();
  assert.equal(b.local.has('oysterun_token'), false);
  assert.equal(b.login() !== null, true);
  b.unmount();
});

test('P463 a never-answering status shows at 10 s and gate re-entry keeps the screen', async () => {
  let mode = 'ready';
  const b = boundaryHarness({
    status: () => mode === 'ready'
      ? response(200, { authenticated: true })
      : new Promise(() => {}),
  });
  await b.settle();
  mode = 'pending';
  b.restartGate();
  await b.settle(9999);
  assert.equal(b.app(), true);
  await b.settle(1);
  assert.equal(b.reconnectScreen().heading, "Can't reach the Host right now");
  b.restartGate();
  await b.settle();
  assert.equal(b.reconnectScreen().heading, "Can't reach the Host right now", 're-entry does not return to Opening Oysterun');
  await b.settle(3000);
  assert.equal(b.reconnectScreen().heading, "Can't reach the Host right now", 'the visible screen stays stable');
  mode = 'ready';
  await b.settle(4000);
  assert.equal(b.app(), true);
  assert.equal(b.reconnectScreen(), null);
  b.unmount();
});

test('P463 both proven expiry payloads log out immediately during reconnect', async () => {
  for (const body of [
    { error: 'Authentication required' },
    { error: 'Dashboard sign-in recovery expired after Host restart', code: 'dashboard_restart_recovery_expired' },
  ]) {
    let restarting = false;
    const b = boundaryHarness({ status: () => restarting ? response(401, body) : response(200, {}) });
    await b.settle();
    restarting = true;
    b.restartGate();
    await b.settle();
    assert.equal(b.local.has('oysterun_token'), false);
    assert.equal(b.boundary.getOysterunHostAuthReconnectState(), 'expired');
    b.unmount();
  }
});

// R1027 Manager item 1: Install Beta & Restart through the same handoff (beta.32
// runOysterunBetaUpdate / confirmOysterunUpdateRestart mode "beta", index.template.html:31024-31338).
const betaUpdate = {
  current_version: '1.6.0-beta.33',
  beta_version: '1.6.0-beta.35',
  relation: 'newer',
  update_supported: true,
  install_available: true,
  update_operation: { operation_id: 'op-beta-previous', status: 'update_complete', running: false, blocking: false },
};

async function confirmBeta(h) {
  h.controller.openBetaConfirmation(update, betaUpdate);
  let v = h.view();
  assert.equal(v.updateConfirmationSurfaceVisible, true);
  assert.equal(v.betaConfirmation, true);
  assert.equal(v.updateConfirmationTitle, 'Confirm beta install and restart');
  assert.equal(v.updateConfirmationCopy('1.6.0-beta.33', '1.6.0-beta.35'), 'Install Oysterun beta 1.6.0-beta.35 over 1.6.0-beta.33, then restart Host.');
  assert.equal(v.updateConfirmRunLabel, 'Confirm Beta Install & Restart');
  assert.equal(v.betaStatus, 'Confirm Beta Install & Restart to continue.');
  assert.equal(v.updateStatus, '', 'beta.32 clears the Update status for a beta confirmation');
  h.controller.confirmUpdate(update, betaUpdate);
  await h.clock.flush();
  assert.equal(h.requests.at(-1).path, '/admin/update-beta-run');
  assert.equal(h.requests.at(-1).method, 'POST');
  assert.deepEqual(JSON.parse(h.requests.at(-1).body), {
    expected_current_version: '1.6.0-beta.33',
    expected_target_version: '1.6.0-beta.35',
  });
  v = h.view();
  assert.equal(v.updateConfirmationProgressVisible, true);
  assert.equal(v.updateConfirmationTitle, 'Preparing update and restart');
  assert.equal(v.updateProgressCopy, 'Preparing update and restart...');
  assert.equal(v.updateStatus, 'Preparing update and restart...');
  assert.equal(v.betaStatus, 'Preparing update and restart...');
  assert.equal(v.updateRunning, true, 'Update & Restart and Install Beta & Restart show Installing...');
  return h.requests.at(-1);
}

test('Install Beta & Restart: confirmation, progress, Restart scheduled + countdown, then the sign-in gate', async () => {
  const h = controllerHarness();
  const post = await confirmBeta(h);
  post.resolve({ ...scheduled(h.clock, 'op-beta', 10), beta_version: '1.6.0-beta.35', relation: 'newer' });
  await h.clock.flush();
  assert.equal(h.controller.getState().betaUpdate.update_operation.operation_id, 'op-beta', 'the beta answer is kept as betaUpdate');
  assert.equal(h.view().betaStatus, 'Restart scheduled.');
  await expectCountdownThenGate(h, 'latest', 10);
  assert.equal(h.requests[0].path, '/admin/update-beta-run');
});

test('Install Beta & Restart: transport closes first -> follows update-status past both previous operations', async () => {
  const h = controllerHarness();
  let calls = 0;
  h.answers.set('/admin/update-status', ({ resolve }) => {
    calls += 1;
    if (calls === 1) resolve(scheduled(h.clock, 'op-beta-previous', 5)); // previous beta operation: ignored
    else resolve(scheduled(h.clock, 'op-beta', 10));
  });
  const post = await confirmBeta(h);
  post.reject(transportClosed());
  await h.clock.advance(2000);
  assert.equal(h.view().updateHandoffActive, false, 'op-beta-previous is not the new operation');
  assert.equal(h.view().updateRunning, true);
  await h.clock.advance(2000);
  assert.equal(h.view().updateHandoffActive, true);
  assert.equal(h.view().betaConfirmation, true);
  await expectCountdownThenGate(h, 'latest', 10);
  assert.doesNotMatch(h.visibleText(), /Logical transport closed/);
});

test('Install Beta & Restart failures use the beta row and beta.32 copy', async () => {
  const http = controllerHarness();
  (await confirmBeta(http)).reject(httpError(409, { error: 'Expected beta version changed.' }));
  await http.clock.flush();
  assert.deepEqual(refusalText(http), ['Expected beta version changed.']);
  assert.equal(http.controller.getState().confirmationVisible, false);

  const none = controllerHarness();
  none.answers.set('/admin/update-status', ({ resolve }) => resolve(update));
  (await confirmBeta(none)).reject(transportClosed());
  await none.clock.advance(60000);
  assert.deepEqual(refusalText(none), ['Could not schedule beta install.']);
  assert.doesNotMatch(none.visibleText(), /Logical transport closed/);
});

test('Install Beta & Restart opens only for an installable newer beta (beta.32 betaUpdateCanRun)', () => {
  for (const blocked of [
    { relation: 'installed' }, { relation: 'older' }, { install_available: false }, { update_supported: false },
  ]) {
    const h = controllerHarness();
    h.controller.openBetaConfirmation(update, { ...betaUpdate, ...blocked });
    assert.equal(h.controller.getState().confirmationVisible, false, JSON.stringify(blocked));
  }
  const busy = controllerHarness();
  busy.controller.openBetaConfirmation({ ...update, update_operation: { operation_id: 'x', status: 'preparing', running: true, blocking: true } }, betaUpdate);
  assert.equal(busy.controller.getState().confirmationVisible, false, 'a blocking operation keeps it closed');
});

// R1027 Manager item 2: beta.32 handleHostPreferencesAuthFailure on the lifecycle request itself.
test('a rejected dashboard sign-in on Update, Install Beta or Restart signs out with the expired notice, not the gate', async () => {
  for (const start of ['latest', 'beta', 'restart']) {
    const h = controllerHarness();
    let post;
    if (start === 'latest') post = await confirmUpdate(h);
    else if (start === 'beta') post = await confirmBeta(h);
    else { h.controller.restartHost(update); await h.clock.flush(); post = h.requests.at(-1); }
    post.reject(httpError(401, { error: 'Authentication required' }));
    await h.clock.advance(60000);
    assert.equal(h.expired.length, 1, `${start}: signs out once`);
    assert.equal(h.gates.length, 0, `${start}: not the restart gate`);
    assert.equal(h.view().updateConfirmationSurfaceVisible, false);
    assert.equal(h.requests.filter((entry) => entry.path === '/admin/update-status').length, 0);
  }
});

test('boundary: an expired dashboard sign-in opens Sessions sign-in with the red beta.32 notice', async () => {
  const b = boundaryHarness({
    // A still-accepted Host cookie must not reopen the app: beta.32 shows the sign-in page directly.
    status: () => response(200, {}),
    restartStatus: () => response(200, READY),
    login: () => response(200, { token: 'new-token' }),
  });
  await b.settle();
  assert.equal(b.app(), true);
  act(() => b.boundary.expireOysterunHostSession());
  await b.settle();
  assert.equal(b.app(), false);
  assert.equal(b.local.has('oysterun_token'), false);
  assert.equal(b.location.pathname, '/app/sessions', 'beta.32 buildExpiredSessionLogoutOptions route: Sessions');
  const login = b.login();
  assert.equal(login.notice, 'Your dashboard session expired. Please log in again.');
  assert.equal(login.noticeIsError, true);
  assert.equal(login.button, 'Open Oysterun');
  assert.equal(b.session.has('oysterun.utility-login-notice'), false, 'the notice is consumed once');
  // Already signed out: a second rejection does nothing more.
  act(() => b.boundary.expireOysterunHostSession());
  await b.settle();
  assert.equal(b.login().notice, 'Your dashboard session expired. Please log in again.');
  assert.equal(b.fetches.filter((entry) => entry.url === '/auth/logout').length, 0, 'beta.32 skipApi: no logout request');
  await b.login().submit('right');
  await b.settle();
  assert.equal(b.app(), true);
  b.unmount();
});

test('boundary: Change Password and Tool Detail notices are shown on the sign-in page (beta.32 consumeUtilityLoginNotice)', async () => {
  for (const [stored, text, isError] of [
    ['password_changed', 'Password changed. Please log in again.', false],
    ['expired', 'Your dashboard session expired. Please log in again.', true],
  ]) {
    const b = boundaryHarness({
      path: '/app/sessions',
      token: '',
      status: () => response(401, {}),
      restartStatus: () => response(200, READY),
    });
    b.session.set('oysterun.utility-login-notice', stored);
    // Stored before the first auth answer: the logged-out sign-in page reads it when it initialises.
    await b.settle();
    const login = b.login();
    assert.equal(login.notice, text);
    assert.equal(login.noticeIsError, isError);
    b.unmount();
  }
});

test('boundary: a restart in progress replaces the expired notice with the restart gate (beta.32 order)', async () => {
  const b = boundaryHarness({
    path: '/app/sessions',
    token: '',
    status: () => response(401, {}),
    restartStatus: () => response(200, BLOCKED),
  });
  b.session.set('oysterun.utility-login-notice', 'expired');
  await b.settle();
  assert.equal(b.login().notice, 'Oysterun is restarting. Sign in will be available when the Host is ready.');
  assert.equal(b.login().noticeIsError, false);
  b.unmount();
});

// P578: the Managed relay answers a stopped Host with its host-unavailable page.
const hostUnavailable = () => new Response(
  '<html><head><meta name="oysterun-route-state" content="host-unavailable"></head></html>',
  { status: 404, headers: { 'content-type': 'text/html' } }
);
const HOST_UNAVAILABLE = 'The Host is unavailable right now. Start the Host, then try again.';
const SESSION_EXPIRED = 'Your dashboard session expired. Please log in again.';

test('P578: Host stopped after the expired notice -> only the Host-unavailable notice', async () => {
  let hostUp = false;
  const b = boundaryHarness({
    path: '/app/sessions',
    token: '',
    status: () => (hostUp ? response(200, { authenticated: true }) : response(401, {})),
    restartStatus: () => response(200, READY),
    login: () => (hostUp ? response(200, { token: 'new-token' }) : hostUnavailable()),
  });
  b.session.set('oysterun.utility-login-notice', 'expired');
  await b.settle();
  assert.equal(b.login().notice, SESSION_EXPIRED, 'Host reachable and sign-in expired: P539 notice');
  await b.login().submit('right');
  await b.settle();
  assert.equal(b.login().error, HOST_UNAVAILABLE);
  assert.equal(b.login().notice, '', 'the expired notice is not shown beside Host unavailable');
  // The Host starts again: the same password signs in.
  hostUp = true;
  await b.login().submit('right');
  await b.settle();
  assert.equal(b.app(), true);
  b.unmount();
});

test('P578: Host reachable and sign-in expired -> only the expired notice', async () => {
  const b = boundaryHarness({
    path: '/app/sessions',
    token: '',
    status: () => response(401, {}),
    restartStatus: () => response(200, READY),
  });
  b.session.set('oysterun.utility-login-notice', 'expired');
  await b.settle();
  assert.equal(b.login().notice, SESSION_EXPIRED);
  assert.equal(b.login().noticeIsError, true);
  assert.equal(b.login().error, '');
  b.unmount();
});

test('P578: neither -> no notice; Host stopped without an expired sign-in -> Host unavailable only', async () => {
  const b = boundaryHarness({
    path: '/app/sessions',
    token: '',
    status: () => response(401, {}),
    restartStatus: () => response(200, READY),
    login: () => hostUnavailable(),
  });
  await b.settle();
  assert.equal(b.login().notice, '');
  assert.equal(b.login().error, '');
  await b.login().submit('right');
  await b.settle();
  assert.equal(b.login().notice, '');
  assert.equal(b.login().error, HOST_UNAVAILABLE);
  b.unmount();
});

// R1027-OW15b (Owner final case 10): the lifecycle POST stays pending until the transport
// closes with the restart. The Host's operation is watched while the POST is pending, so the
// countdown starts from its execute_not_before before the transport closes.
async function startLifecycle(h, kind) {
  if (kind === 'latest') return confirmUpdate(h);
  if (kind === 'beta') return confirmBeta(h);
  h.controller.restartHost(update);
  await h.clock.flush();
  assert.equal(h.requests.at(-1).path, '/dev/restart-host');
  return h.requests.at(-1);
}
const statusRequests = (h) => h.requests.filter((entry) => entry.path === '/admin/update-status');

for (const kind of ['latest', 'beta', 'restart']) {
  test(`OW15b ${kind}: POST pending through the handoff -> status gives the schedule -> countdown -> transport closes -> gate`, async () => {
    const h = controllerHarness();
    let polls = 0;
    h.answers.set('/admin/update-status', ({ resolve }) => {
      polls += 1;
      if (polls === 1) resolve(update); // only the previous operation yet
      else if (polls === 2) resolve({ ...update, update_operation: { operation_id: 'op-new', status: 'preparing', running: true, blocking: true, phase: 'Installing package' } });
      else resolve(scheduled(h.clock, 'op-new', 10));
    });
    const post = await startLifecycle(h, kind);
    await h.clock.advance(2000);
    await h.clock.advance(2000);
    assert.equal(h.view().updateHandoffActive || h.view().restartHandoffActive, false, 'no countdown before the Host schedules');
    assert.equal(h.gates.length, 0);
    await h.clock.advance(2000);
    assert.deepEqual(statusRequests(h).map((entry) => entry.at - post.at), [2000, 4000, 6000], 'watched every 2 s while the POST is pending');
    assert.equal(h.controller.getState().handoff?.mode, kind, 'the countdown started while the POST was still pending');
    // Now the transport closes with the restart: the pending POST fails without an HTTP answer.
    post.reject(transportClosed());
    await h.clock.flush();
    assert.equal(h.controller.getState().handoff?.mode, kind, 'the countdown continues');
    const beforeCountdownEnd = statusRequests(h).length;
    assert.equal(beforeCountdownEnd, 3, 'no follow while the countdown runs');
    await expectCountdownThenGate(h, kind === 'restart' ? 'restart' : 'latest', 10);
    assert.doesNotMatch(h.visibleText(), /Logical transport closed/);
  });
}

test('OW15b: a POST answer before the first status read keeps the existing path (no status request)', async () => {
  const h = controllerHarness();
  const post = await confirmUpdate(h);
  await h.clock.advance(1000);
  post.resolve(scheduled(h.clock, 'op-new', 10));
  await h.clock.flush();
  assert.equal(statusRequests(h).length, 0, 'no status request before the countdown ends');
  await expectCountdownThenGate(h, 'latest', 10);
});

test('OW15b: status failures while the POST is pending change nothing; the POST HTTP failure is shown', async () => {
  const h = controllerHarness();
  let polls = 0;
  h.answers.set('/admin/update-status', ({ reject }) => {
    polls += 1;
    reject(polls === 1 ? httpError(401, { error: 'Authentication required' }) : transportClosed());
  });
  const post = await confirmUpdate(h);
  await h.clock.advance(4000);
  assert.equal(h.gates.length, 0, 'a status failure while pending does not enter the gate');
  assert.equal(h.expired.length, 0);
  assert.equal(h.view().updateRunning, true);
  post.reject(httpError(409, { error: 'Expected target version changed.' }));
  await h.clock.flush();
  assert.deepEqual(refusalText(h), ['Expected target version changed.']);
  assert.equal(h.controller.getState().confirmationVisible, false);
  const after = statusRequests(h).length;
  await h.clock.advance(20000);
  assert.equal(statusRequests(h).length, after, 'watching stops with the POST answer');
  assert.equal(h.gates.length, 0);
});

test('OW15b: a status answer that arrives after the POST HTTP answer is ignored', async () => {
  const h = controllerHarness();
  let pendingStatus;
  h.answers.set('/admin/update-status', ({ resolve }) => { pendingStatus = resolve; });
  const post = await confirmUpdate(h);
  await h.clock.advance(2000);
  assert.ok(pendingStatus, 'one status read in flight');
  post.reject(httpError(409, { error: 'Expected target version changed.' }));
  await h.clock.flush();
  pendingStatus(scheduled(h.clock, 'op-new', 10));
  await h.clock.flush();
  assert.equal(h.view().updateHandoffActive, false);
  assert.deepEqual(refusalText(h), ['Expected target version changed.']);
});

test('P441 describes the Host-recorded update stage, elapsed time and checklist', () => {
  const started = Date.parse('2026-11-01T08:00:00.000Z');
  const description = H.describeOysterunLifecycleProgress({
    lifecycle_progress: {
      schema: 'oysterun.lifecycle_progress.v1',
      kind: 'update',
      current_step: 3,
      total_steps: 6,
      stage: 'installing_new_version',
      status: 'running',
      stage_started_at: new Date(started).toISOString(),
    },
  }, started + 35_900);
  assert.equal(description.headline, 'Step 3 of 6 · Installing the new version · 35 s');
  assert.deepEqual(Array.from(description.steps, (step) => step.state), [
    'complete', 'complete', 'running', 'pending', 'pending', 'pending',
  ]);
});

test('P441 keeps the real failed stage after relogin', () => {
  const description = H.describeOysterunLifecycleProgress({
    lifecycle_progress: {
      schema: 'oysterun.lifecycle_progress.v1',
      kind: 'restart',
      current_step: 3,
      total_steps: 3,
      stage: 'restarting_and_signing_in',
      status: 'failed',
      stage_started_at: '2026-11-01T08:00:00.000Z',
      failed_at: '2026-11-01T08:00:12.000Z',
    },
  }, Date.parse('2026-11-01T08:00:20.000Z'));
  assert.equal(description.headline, 'Stopped at step 3 of 3: Restarting and reconnecting did not finish.');
  assert.deepEqual(Array.from(description.steps, (step) => step.state), ['complete', 'complete', 'failed']);
});

test('P441 recorded validation failure stays on the progress card instead of reopening confirmation', async () => {
  const h = controllerHarness();
  h.answers.set('/admin/update-status', ({ resolve }) => resolve({
    ...update,
    update_operation: {
      operation_id: 'op-new',
      status: 'update_recovery_required',
      running: false,
      blocking: true,
      phase: 'runtime validation failed',
      lifecycle_progress: {
        schema: 'oysterun.lifecycle_progress.v1',
        kind: 'update',
        current_step: 4,
        total_steps: 6,
        stage: 'verifying_new_version',
        status: 'failed',
        stage_started_at: '2026-11-01T08:00:00.000Z',
        failed_at: '2026-11-01T08:00:03.000Z',
      },
    },
  }));
  await confirmUpdate(h);
  await h.clock.advance(2000);
  const state = h.controller.getState();
  assert.equal(state.confirmationVisible, false);
  // P450: the overlay keeps the failed step and waits for the Host result.
  assert.equal(state.running, true);
  assert.equal(state.result, null);
  assert.equal(state.update.update_operation.lifecycle_progress.current_step, 4);
  assert.equal(state.update.update_operation.lifecycle_progress.status, 'failed');
});

// P450 (with P437): after the countdown the page keeps the overlay, rides out
// the Host restart and shows the Host's result; it never re-signs in by itself.
test('P450 countdown end -> reconnecting through the outage -> the Host result in the same overlay', async () => {
  const h = controllerHarness();
  let polls = 0;
  h.answers.set('/admin/update-status', ({ resolve, reject }) => {
    polls += 1;
    if (polls <= 20) reject(transportClosed()); // the Host is restarting
    else resolve({ ...update, current_version: '1.6.0-beta.34',
      update_operation: { operation_id: 'op-new', status: 'update_complete', running: false, blocking: false },
      lifecycle_result: lifecycleResult('op-new', { outcome: 'succeeded', severity: 'success', headline: 'Update complete',
        restart_attempted: true, notice_after_sign_in: true }) });
  });
  const post = await confirmUpdate(h);
  post.resolve(scheduled(h.clock, 'op-new', 10));
  await h.clock.flush();
  await h.clock.advance(10000);
  assert.equal(h.controller.getState().reconnecting, true);
  await h.clock.advance(30000);
  assert.equal(h.controller.getState().reconnecting, true, 'a 30 s outage keeps reconnecting, no sign-in page');
  assert.equal(h.gates.length, 1);
  await h.clock.advance(14000);
  const state = h.controller.getState();
  assert.equal(state.reconnecting, false);
  assert.equal(state.running, false);
  assert.equal(state.result.headline, 'Update complete');
  h.controller.closeResult();
  assert.equal(h.controller.getState().result, null);
});

test('P450 with P437: the overlay does not judge the sign-in itself; a rejected status read keeps following', async () => {
  const h = controllerHarness();
  let polls = 0;
  h.answers.set('/admin/update-status', ({ resolve, reject }) => {
    polls += 1;
    if (polls <= 3) reject(httpError(401, { error: 'Authentication required' }));
    else resolve({ ...update, update_operation: { operation_id: 'op-new', status: 'update_complete', running: false },
      lifecycle_result: lifecycleResult('op-new', { outcome: 'succeeded', severity: 'success', headline: 'Update complete' }) });
  });
  const post = await confirmUpdate(h);
  post.resolve(scheduled(h.clock, 'op-new', 10));
  await h.clock.flush();
  await h.clock.advance(10000);
  assert.equal(h.gates.length, 1, 'only the countdown end signals the boundary');
  await h.clock.advance(20000);
  assert.equal(h.gates.length, 1, 'useOysterunHostAuthReconnectState decides expiry; the overlay never signs out');
  assert.equal(h.controller.getState().result.headline, 'Update complete');
});

test('P450 a Host restart that did not start answers with its result: shown in the overlay, not as a page notice', async () => {
  const h = controllerHarness();
  h.controller.restartHost(update);
  await h.clock.flush();
  h.requests.at(-1).reject(httpError(409, { error: 'Session snapshot failed.',
    update_operation: { operation_id: 'op-restart', status: 'restart_rejected', running: false, transaction_kind: 'restart_only' },
    lifecycle_result: lifecycleResult('op-restart', { kind: 'restart', outcome: 'not_started', headline: 'Host restart did not start' }) }));
  await h.clock.flush();
  assert.equal(h.controller.getState().result.headline, 'Host restart did not start');
  assert.deepEqual(h.refusals, []);
});

test('P450 a memory refusal at confirm carries the Host help link to the top notice (Owner Q5 B)', async () => {
  const h = controllerHarness();
  const post = await confirmUpdate(h);
  post.reject(httpError(409, { error: 'This machine does not have enough free memory to update Oysterun safely.',
    help_url: 'https://oysterun.com/getting-started/en/index.html#add-linux-swap' }));
  await h.clock.flush();
  assert.deepEqual(h.refusals, [{ message: 'This machine does not have enough free memory to update Oysterun safely.',
    helpUrl: 'https://oysterun.com/getting-started/en/index.html#add-linux-swap' }]);
  assert.equal(h.controller.getState().confirmationVisible, false);
  assert.equal(h.controller.getState().running, false);
});

test('P821 H2: non-JSON 502/503/504 gateway response keeps restart tracking alive while valid JSON 502 {} refuses immediately', async () => {
  for (const status of [502, 503, 504]) {
    let statusCalls = 0;
    const h = controllerHarness();
    h.answers.set('/admin/update-status', ({ resolve }) => {
      statusCalls += 1;
      resolve(scheduled(h.clock, `op-nonjson-${status}`, 10));
    });
    const post = await confirmUpdate(h);
    post.reject(Object.assign(new Error(`Route C Host request failed ${status}: non-JSON response`), {
      status,
      data: {},
      nonJsonResponse: true,
    }));
    await h.clock.flush();
    assert.deepEqual(h.refusals, [], `non-JSON ${status} must not immediately refuse`);
    await h.clock.advance(2000);
    assert.ok(statusCalls >= 1, `non-JSON ${status} must keep polling /admin/update-status`);
    assert.ok(h.controller.getState().handoff, `non-JSON ${status} must hand off cleanly when Host reports scheduled operation`);
    h.controller.dispose();
  }

  // Valid JSON 502 {} remains an immediate refusal
  const hJson = controllerHarness();
  const postJson = await confirmUpdate(hJson);
  postJson.reject(httpError(502, {}));
  await hJson.clock.flush();
  assert.deepEqual(refusalText(hJson), ['HTTP 502']);
  hJson.controller.dispose();
});

test('P825 H32 (Owner Q1 = 60s): stops polling at 60s with at most one failure notice when operation is never observed', async () => {
  // Case A: POST rejects with transport close, /admin/update-status keeps returning previous op -> stops polling at 60s with 1 failure.
  let statusCallsA = 0;
  const hA = controllerHarness();
  hA.answers.set('/admin/update-status', ({ resolve }) => {
    statusCallsA += 1;
    resolve(update);
  });
  const postA = await confirmUpdate(hA);
  postA.reject(transportClosed());
  await hA.clock.flush();
  await hA.clock.advance(60_000);
  const callsAt60s = statusCallsA;
  assert.equal(hA.refusals.length, 1, 'emits exactly 1 failure notice at 60s');
  await hA.clock.advance(20_000);
  assert.equal(statusCallsA, callsAt60s, 'must stop 2s polling completely after 60s');
  hA.controller.dispose();

  // Case B: POST stays pending forever & /admin/update-status stays unreachable -> 15s timer notifies once, 60s stops polling without a 2nd notice.
  let statusCallsB = 0;
  const hB = controllerHarness();
  hB.answers.set('/admin/update-status', ({ reject }) => {
    statusCallsB += 1;
    reject(transportClosed());
  });
  await confirmUpdate(hB);
  await hB.clock.advance(16_000);
  assert.equal(hB.refusals.length, 1, '15s pending timer emits 1st failure');
  await hB.clock.advance(46_000);
  const callsBAt62s = statusCallsB;
  assert.equal(hB.refusals.length, 1, '60s cap must not emit a duplicate 2nd failure notice');
  await hB.clock.advance(20_000);
  assert.equal(statusCallsB, callsBAt62s, 'observeWhilePending must stop polling after 60s');
  hB.controller.dispose();
});

function loadRealDirectCollectionOnPayload({ managedTransportEnabled = false, onRejected, onRemoteRevoked }) {
  const clientFile = path.resolve(here, '../src/oysterun/OysterunHostClient.ts');
  const clientSrc = fs.readFileSync(clientFile, 'utf8');
  const start = clientSrc.indexOf('  onPayload: (payload: unknown) => {');
  const end = clientSrc.indexOf('    const settingsChange = readOysterunHostSettingsChange(payload);', start);
  assert.ok(start > 0 && end > start, 'OysterunHostClient onPayload block must exist');
  const fnTs = `const handler = ${clientSrc.slice(start + '  onPayload: '.length, end)}\n  }; export default handler;`;
  const fnJs = ts.transpileModule(fnTs, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(fnJs, {
    module: mod,
    exports: mod.exports,
    classifyManagedHostBrowserOrigin: () => ({ managed_transport_enabled: managedTransportEnabled }),
    announceRemoteRevoked: (code, source) => onRemoteRevoked(code, source),
    announceRejectedHostRequest: (err) => onRejected(err),
  });
  return mod.exports.default;
}

test('P849 Case 1 c-13: direct browser cookie-only account session exits workspace promptly on Host unbind with zero prior cross-tab expired mark', async () => {
  let accountSessionValid = true;
  const b = boundaryHarness({
    path: '/app/sessions',
    token: '',
    status: () =>
      accountSessionValid
        ? response(200, { authenticated: true })
        : response(401, { error: 'Authentication required' }),
    restartStatus: () => response(200, READY),
    login: () => response(200, { token: 'relogin-tok' }),
  });
  await b.settle();
  assert.equal(b.app(), true, 'cookie-only account session enters /app/sessions workspace');
  assert.equal(b.local.has('oysterun_token'), false, 'P847 single-hop web account session is HttpOnly cookie-only');
  assert.equal(b.local.has('oysterun.sign-in-expired'), false, 'no prior cross-tab expired mark');
  assert.equal(b.signedInTransitions.at(-1), true);

  // Exercise real OysterunHostClient.ts onPayload (direct/local non-managed branch) -> announceRejectedHostRequest -> AuthBoundary onRequestRejected
  const remoteRevokedCalls = [];
  const onPayload = loadRealDirectCollectionOnPayload({
    managedTransportEnabled: false,
    onRemoteRevoked: (code, source) => remoteRevokedCalls.push({ code, source }),
    onRejected: (err) => b.requestRejected({ status: err.status, path: err.path }),
  });

  // Host unbind revokes account session and broadcasts remote_revoked on local WS feed.
  accountSessionValid = false;
  onPayload({ change_kinds: ['remote_revoked'], revocation_code: 'account_required_for_managed_tunnel' });
  await b.settle();

  assert.deepEqual(remoteRevokedCalls, [], 'direct/local origin must verify via /auth/status instead of unconditional managed revoke');
  assert.equal(b.app(), false, 'revoked cookie-only direct account session MUST exit /app/sessions immediately');
  assert.equal(b.signedInTransitions.at(-1), false, 'must notify client feeds signed-out to stop showing Connected');
  const login = b.login();
  assert.ok(login, 'must render sign-in screen');
  assert.equal(login.notice, 'Your dashboard session expired. Please log in again.');
  assert.equal(login.noticeIsError, true);
  assert.equal(b.local.get('oysterun.sign-in-expired'), '1');

  // Re-authenticating via cookie-only session clears any stale expired mark on confirmed 200.
  accountSessionValid = true;
  b.authChanged();
  await b.settle();
  assert.equal(b.app(), true);
  assert.equal(b.local.has('oysterun.sign-in-expired'), false, 'confirmed cookie-only sign-in clears stale expired mark');

  // Cookie-only inactivity_expired also exits with the inactivity notice.
  accountSessionValid = false;
  const bInact = boundaryHarness({
    path: '/app/sessions',
    token: '',
    status: (_entry) =>
      bInactExpired
        ? response(401, { code: 'dashboard_session_inactivity_expired', error: 'Inactivity expired' })
        : response(200, { authenticated: true }),
    restartStatus: () => response(200, READY),
    login: () => response(200, { token: 'x' }),
  });
  let bInactExpired = false;
  await bInact.settle();
  assert.equal(bInact.app(), true);
  bInactExpired = true;
  bInact.requestRejected({ status: 401, path: '/sessions/collection/stream' });
  await bInact.settle();
  assert.equal(bInact.app(), false);
  assert.equal(bInact.login().notice, 'You were signed out after 30 days of inactivity. Sign in again.');

  b.unmount();
  bInact.unmount();
});

test('P849 Case 1 c-13 negative controls: preserves local password session, logged-out reload, existing login, user logout, newer sign-in/epoch change, offline/ambiguous status, and managed revocation', async () => {
  // (a) Local Host password session on direct/local origin stays Connected when Host broadcasts remote_revoked (Host only revoked account sessions, so /auth/status returns 200)
  for (const pwdToken of ['local-password-token', '']) {
    const bPwd = boundaryHarness({
      path: '/app/sessions',
      token: pwdToken,
      status: () => response(200, { authenticated: true }),
      restartStatus: () => response(200, READY),
      login: () => response(200, { token: 'unused' }),
    });
    await bPwd.settle();
    assert.equal(bPwd.app(), true);
    const onPayload = loadRealDirectCollectionOnPayload({
      managedTransportEnabled: false,
      onRemoteRevoked: () => { throw new Error('must not remote-revoke direct local password session'); },
      onRejected: (err) => bPwd.requestRejected({ status: err.status, path: err.path }),
    });
    onPayload({ change_kinds: ['remote_revoked'], revocation_code: 'account_required_for_managed_tunnel' });
    await bPwd.settle();
    assert.equal(bPwd.app(), true, `local password session (token=${Boolean(pwdToken)}) must stay Connected on Host unbind`);
    assert.equal(bPwd.login(), null);
    assert.equal(bPwd.signedInTransitions.at(-1), true);
    bPwd.unmount();
  }

  // (b) Deliberate Logout -> reload (state === 'checking', token === '', no expired mark): early 401 rejection must NOT show expired notice
  {
    let resolveInitialStatus;
    let statusCalls = 0;
    const bReload = boundaryHarness({
      path: '/app/sessions',
      token: '',
      status: () => {
        statusCalls += 1;
        if (statusCalls === 1) {
          return new Promise((resolve) => { resolveInitialStatus = resolve; });
        }
        return response(401, { error: 'Authentication required' });
      },
      restartStatus: () => response(200, READY),
      login: () => response(200, { token: 'unused' }),
    });
    await bReload.settle();
    assert.equal(bReload.app(), false);
    assert.equal(bReload.login(), null, 'still checking on logged-out reload');
    // Refused request arrives during checking with no expired mark -> must NOT mark or show expired notice
    bReload.requestRejected({ status: 401, path: '/sessions/collection' });
    await bReload.settle();
    resolveInitialStatus(response(401, { error: 'Authentication required' }));
    await bReload.settle();
    assert.ok(bReload.login(), 'transitions cleanly to login screen');
    assert.equal(bReload.login().notice, '', 'deliberate Logout reload must NEVER show expired notice');
    assert.equal(bReload.local.has('oysterun.sign-in-expired'), false);
    bReload.unmount();
  }

  // (c) Already on existing Login screen (state === 'unauthenticated'): refused request must NOT reopen login or re-poll /auth/restart-status
  {
    const bLogin = boundaryHarness({
      path: '/app/sessions',
      token: '',
      status: () => response(401, { error: 'Authentication required' }),
      restartStatus: () => response(200, READY),
      login: () => response(200, { token: 'unused' }),
    });
    await bLogin.settle();
    assert.ok(bLogin.login());
    const restartCallsBefore = bLogin.fetches.filter((f) => f.url === '/auth/restart-status').length;
    bLogin.requestRejected({ status: 401, path: '/sessions/collection' });
    await bLogin.settle();
    assert.equal(
      bLogin.fetches.filter((f) => f.url === '/auth/restart-status').length,
      restartCallsBefore,
      'already on login screen: must not reopen login or re-run restart-status check'
    );
    assert.equal(bLogin.login().inputDisabled, false);
    assert.equal(bLogin.login().buttonDisabled, false);
    assert.equal(bLogin.login().notice, '');
    bLogin.unmount();
  }

  // (d) User clicks deliberate Logout while in-flight /auth/status check from rejection is pending -> NO expired notice or mark
  {
    let statusCalls = 0;
    let resolveDeferredStatus;
    const bLogout = boundaryHarness({
      path: '/app/sessions',
      token: '',
      status: () => {
        statusCalls += 1;
        if (statusCalls === 1) return response(200, { authenticated: true });
        if (statusCalls === 2) return new Promise((resolve) => { resolveDeferredStatus = resolve; });
        return response(401, { error: 'Authentication required' });
      },
      restartStatus: () => response(200, READY),
      login: () => response(200, { token: 'unused' }),
    });
    await bLogout.settle();
    assert.equal(bLogout.app(), true);
    bLogout.requestRejected({ status: 401, path: '/sessions/collection/stream' });
    await bLogout.settle();
    assert.equal(typeof resolveDeferredStatus, 'function');
    await act(async () => {
      await bLogout.boundary.logoutOysterunHost();
    });
    await bLogout.settle();
    resolveDeferredStatus(response(401, { error: 'Authentication required' }));
    await bLogout.settle();
    assert.ok(bLogout.login());
    assert.equal(bLogout.login().notice, '', 'deliberate Logout must win over stale rejection without expired notice');
    assert.equal(bLogout.local.has('oysterun.sign-in-expired'), false);
    bLogout.unmount();
  }

  // (e) Concurrent newer sign-in / epoch change while /auth/status rejection check is in flight -> newer session preserved
  {
    let statusCalls = 0;
    let resolveStaleStatus;
    const bEpoch = boundaryHarness({
      path: '/app/sessions',
      token: '',
      status: () => {
        statusCalls += 1;
        if (statusCalls === 1) return response(200, { authenticated: true });
        if (statusCalls === 2) return new Promise((resolve) => { resolveStaleStatus = resolve; });
        return response(200, { authenticated: true });
      },
      restartStatus: () => response(200, READY),
      login: () => response(200, { token: 'unused' }),
    });
    await bEpoch.settle();
    assert.equal(bEpoch.app(), true);
    bEpoch.requestRejected({ status: 401, path: '/sessions/collection/stream' });
    await bEpoch.settle();
    assert.equal(typeof resolveStaleStatus, 'function');
    // Newer sign-in bumps epoch and authenticates cleanly before stale 401 resolves
    bEpoch.authChanged();
    await bEpoch.settle();
    assert.equal(bEpoch.app(), true);
    resolveStaleStatus(response(401, { error: 'Authentication required' }));
    await bEpoch.settle();
    assert.equal(bEpoch.app(), true, 'stale rejection must NEVER sign out a newer session/epoch');
    assert.equal(bEpoch.login(), null);
    bEpoch.unmount();
  }

  // (f) Ambiguous / offline / 503 responses on /auth/status never sign out active cookie-only workspace
  for (const [label, responder] of [
    ['offline network error', () => { throw new TypeError('Failed to fetch'); }],
    ['503 service unavailable', () => response(503, { error: 'Service Unavailable' })],
    ['ambiguous 401 body', () => response(401, { error: 'Unexpected upstream gateway text' })],
  ]) {
    let first = true;
    const bAmb = boundaryHarness({
      path: '/app/sessions',
      token: '',
      status: () => {
        if (first) {
          first = false;
          return response(200, { authenticated: true });
        }
        return responder();
      },
      restartStatus: () => response(200, READY),
      login: () => response(200, { token: 'unused' }),
    });
    await bAmb.settle();
    assert.equal(bAmb.app(), true);
    bAmb.requestRejected({ status: 401, path: '/sessions/collection/stream' });
    await bAmb.settle();
    assert.equal(bAmb.app(), true, `active cookie-only session must stay connected on ${label}`);
    assert.equal(bAmb.login(), null);
    assert.equal(bAmb.local.has('oysterun.sign-in-expired'), false);
    bAmb.unmount();
  }

  // (g) Managed revocation (403 with explicit revocation code) preserves remote_revoked exit & notice
  {
    let revoked = false;
    const bRev = boundaryHarness({
      path: '/app/sessions',
      token: '',
      status: () =>
        revoked
          ? {
              ok: false,
              status: 403,
              headers: new Headers({ 'X-Oysterun-Error-Code': 'account_suspended' }),
              text: async () => JSON.stringify({ detail: 'account_suspended' }),
              json: async () => ({ detail: 'account_suspended' }),
            }
          : response(200, { authenticated: true }),
      restartStatus: () => response(200, READY),
      login: () => response(200, { token: 'unused' }),
    });
    await bRev.settle();
    assert.equal(bRev.app(), true);
    revoked = true;
    bRev.requestRejected({ status: 403, path: '/sessions/collection/stream' });
    await bRev.settle();
    assert.equal(bRev.app(), false);
    assert.match(bRev.login().notice, /account has been suspended/i);
    assert.equal(bRev.login().noticeIsError, true);
    bRev.unmount();
  }
});
