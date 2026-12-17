// P429: the Chat sidebar Session row menu has every Sessions page row action,
// with the same names, icons, order, no confirmation step and the same Host
// requests, from one shared module; Reference stays first. A stop follows
// P400; a restart of the Session whose Chat or sub-page is open reopens its
// Chat (Owner Q10(b)).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import React from 'react';
import TestRenderer from 'react-test-renderer';
import ts from 'typescript';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, '../src/oysterun');
const read = (relative) => fs.readFileSync(path.join(src, relative), 'utf8');
// Values created inside the vm context have that context's prototypes.
const plain = (value) => JSON.parse(JSON.stringify(value));

function loadSharedActions() {
  const sourcePath = path.join(src, 'sessionRowActions.tsx');
  const compiled = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    fileName: sourcePath,
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const calls = [];
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    Error,
    JSON,
    Object,
    Promise,
    exports: module.exports,
    module,
    encodeURIComponent,
    require(id) {
      if (id === 'react') return React;
      if (id === './OysterunHostClient')
        return {
          async markOysterunSessionUnread(input) {
            calls.push(['mark_unread', input]);
            return { changed: true, disabled_reason: null };
          },
          async requestOysterunSessionSurface(requestPath, init) {
            calls.push(['request', requestPath, init.method, JSON.parse(init.body)]);
            return { session_id: 'restarted-id' };
          },
        };
      throw new Error(`unexpected import ${id}`);
    },
  });
  return { actions: module.exports, calls };
}

const row = (overrides = {}) => ({
  kind: 'running',
  session_id: 'sid-1',
  matrix_room_id: '!room:host',
  latest_completed_event_id: '$event',
  has_unread_completed_message: false,
  ...overrides,
});

test('shared row actions: Sessions page names, icons and order', () => {
  const { actions } = loadSharedActions();
  assert.deepEqual(
    plain(actions.RUNNING_SESSION_ROW_ACTIONS.map((action) => [action.id, action.label, action.icon])),
    [
      ['duplicate', 'Duplicate Setup', 'duplicate'],
      ['restart', 'Restart', 'resume'],
      ['mark_unread', 'Mark as unread', 'unread'],
      ['stop', 'Stop', 'stop'],
    ]
  );
  assert.deepEqual(
    plain(actions.RUNNING_SESSION_ROW_ACTIONS.filter((action) => action.danger).map((action) => action.id)),
    ['stop']
  );
  assert.deepEqual(
    plain(actions.HISTORY_SESSION_ROW_ACTIONS.map((action) => [action.id, action.label])),
    [
      ['duplicate', 'Duplicate Setup'],
      ['resume', 'Resume Chat'],
    ]
  );
});

test('shared row actions: Restart and Stop send the Sessions page requests without confirmation', async () => {
  const { actions, calls } = loadSharedActions();
  const restarted = await actions.runSessionLifecycleAction('restart', row());
  await actions.runSessionLifecycleAction('stop', row({ session_id: 'sid-2' }));
  assert.equal(restarted.session_id, 'restarted-id');
  assert.deepEqual(plain(calls), [
    ['request', '/session/restart', 'POST', { session_id: 'sid-1' }],
    ['request', '/session/stop', 'POST', { session_id: 'sid-2' }],
  ]);
});

test('shared row actions: Duplicate Setup and Resume Chat open the full Session Setup page', () => {
  const { actions } = loadSharedActions();
  const targets = [];
  actions.openSessionSetupForRow('duplicate', row({ session_id: 'a b' }), (target) => targets.push(target));
  actions.openSessionSetupForRow(
    'duplicate',
    row({ session_id: 'chat-source' }),
    (target) => targets.push(target),
    { returnPath: '/app/sessions/current/chat?focus=1#latest' }
  );
  actions.openSessionSetupForRow('resume', row({ session_id: 'h1', kind: 'history' }), (target) =>
    targets.push(target)
  );
  assert.deepEqual(targets, [
    '/app/session-setup?source_session_id=a%20b',
    '/app/session-setup?source_session_id=chat-source&return_path=%2Fapp%2Fsessions%2Fcurrent%2Fchat%3Ffocus%3D1%23latest',
    '/app/session-setup?source_session_id=h1&resume=1',
  ]);
});

test('shared row actions: Mark as unread uses the row room and reports why it is unavailable', async () => {
  const { actions, calls } = loadSharedActions();
  const result = await actions.markSessionRowUnread(row());
  assert.equal(result.changed, true);
  assert.deepEqual(plain(calls), [['mark_unread', { sessionId: 'sid-1', matrixRoomId: '!room:host' }]]);
  assert.throws(() => actions.markSessionRowUnread(row({ matrix_room_id: null })), /unavailable/);
  const blocker = (overrides, state = {}) =>
    actions.sessionRowMarkUnreadBlocker(row(overrides), { pending: false, unread: false, ...state });
  assert.equal(blocker({}), '');
  assert.equal(blocker({}, { pending: true }), 'Marking as unread');
  assert.equal(blocker({}, { unread: true }), 'Session is already unread');
  assert.match(blocker({ latest_completed_event_id: null }), /No completed reply/);
  assert.match(blocker({ matrix_room_id: null }), /unavailable/);
});

test('shared icon draws the Sessions page strokes without that page stylesheet', () => {
  const { actions } = loadSharedActions();
  for (const [name, pathCount] of [
    ['duplicate', 4],
    ['resume', 3],
    ['unread', 2],
    ['stop', 2],
  ]) {
    const tree = TestRenderer.create(React.createElement(actions.SessionActionIcon, { name })).toJSON();
    assert.equal(tree.props.className, 'session-row-menu-action-icon');
    const svg = tree.children[0];
    assert.equal(svg.props.fill, 'none');
    assert.equal(svg.props.stroke, 'currentColor');
    assert.equal(svg.props.strokeWidth, '1.8');
    assert.equal(svg.children.length, pathCount, name);
  }
});

// P421: the Sessions page is gone; the sidebar and Folder Sessions keep the
// one shared row-action list.
test('the sidebar renders the one shared list and keeps Reference first', () => {
  const sidebar = read('OysterunSessionSwitcher.tsx');
  assert.doesNotMatch(read('surfaces/sessions/SessionsSurface.tsx'), /RUNNING_SESSION_ROW_ACTIONS/);
  for (const source of [sidebar]) {
    for (const label of ['Duplicate Setup', '>Restart<', '>Stop<']) {
      assert.ok(!source.includes(label), `no private copy of ${label}`);
    }
  }
  const referenceAt = sidebar.indexOf('<span className={css.ActionMenuLabel}>Reference</span>');
  const sharedAt = sidebar.indexOf("rowActionMenu.row.kind === 'running' && RUNNING_SESSION_ROW_ACTIONS.map(");
  assert.ok(referenceAt > 0 && sharedAt > referenceAt, 'Reference, then the Sessions page actions');
  assert.match(read('surfaces/sessions/FolderSessionsSurface.tsx'), /from '\.\.\/\.\.\/sessionRowActions'/);
});

test('sidebar Stop follows P400 and Restart reopens the open Session Chat (Owner Q10(b))', () => {
  const sidebar = read('OysterunSessionSwitcher.tsx');
  const runner = sidebar.slice(
    sidebar.indexOf('const runRowLifecycleAction'),
    sidebar.indexOf('const markRowUnread')
  );
  assert.match(runner, /await runSessionLifecycleAction\(action, row\)/);
  assert.match(runner, /if \(action === 'stop'\) await handleSessionStopped\(row\.session_id\);/);
  assert.match(runner, /else handleSessionRestarted\(row\.session_id, response\.session_id\);/);
  assert.match(runner, /showActionNotice\(oysterunHostPageErrorText\(err\), true\)/);
  const restart = sidebar.slice(
    sidebar.indexOf('const handleSessionRestarted'),
    sidebar.indexOf('const runRowLifecycleAction')
  );
  assert.match(restart, /classifyPostStopPage\(/);
  assert.match(restart, /if \(page === 'other'\) return;/);
  assert.match(
    restart,
    /reopenOysterunSessionChat\(reopened, getOysterunHostSessionChatPathForSession\(reopened\)\);/
  );
});
