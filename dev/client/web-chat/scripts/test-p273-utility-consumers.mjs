import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';
import { oysterunSharedModules } from './p732-shared-modules.mjs';
const P732 = oysterunSharedModules(React);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const text = (node) =>
  typeof node === 'string'
    ? node
    : Array.isArray(node)
    ? node.map(text).join('')
    : node?.children
    ? node.children.map(text).join('')
    : '';
let request, params, store, nav, localCleared, livePublish, unsubscriptions, notices;
function moduleUnderTest() {
  store = new Map();
  unsubscriptions = 0;
  nav = [];
  localCleared = [];
  notices = [];
  params = new URLSearchParams();
  const navigate = (path) => nav.push(path);
  const source = readFileSync(
    resolve(root, 'src/oysterun/surfaces/utilities/StandaloneUtilitySurfaces.tsx'),
    'utf8'
  );
  const code = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText;
  const m = { exports: {} };
  vm.runInNewContext(code, {
    exports: m.exports,
    module: m,
    URLSearchParams,
    console,
    window: {
      location: {
        pathname: '/app/change-password',
        assign: (p) => nav.push(p),
        replace: (p) => nav.push(p),
      },
      history: { back: () => nav.push('back') },
      localStorage: { removeItem: (k) => localCleared.push(k) },
      sessionStorage: {
        getItem: (k) => store.get(k) || null,
        setItem: (k, v) => store.set(k, v),
        removeItem: (k) => store.delete(k),
      },
    },
    require: (id) =>
      id === 'react'
        ? React
        : id === 'react-router-dom'
        ? { useSearchParams: () => [params], useNavigate: () => navigate }
        : id === '../../OysterunHostClient'
        ? { requestOysterunSessionSurface: (...a) => request(...a) }
        : id === '../../OysterunCapacitorDashboardAuth' // R1027-OW18: browser behaviour of the App helpers
        ? {
            redirectToOysterunCapacitorBootstrapAfterLogout: () => false,
          }
        : id === '../../OysterunHostAuthBoundary' // P481: the Host confirms these rejections
        ? { isOysterunHostRequestSignInRejected: async (e) => [401, 403].includes(e?.status || 0) }
        : id === '../SessionSurfaceStatus'
        ? { SessionSurfaceStatus: () => null }
        : id === '../../OysterunSessionSwitcher' // P421: Terminal's first-level sidebar toggle
        ? { OysterunPageSidebarToggle: () => React.createElement('button', { 'aria-label': 'Open sidebar' }) }
        : id === '../../OysterunShellNotice'
        ? { showOysterunShellNotice: (message) => notices.push(message), resolveOysterunShellNotice: () => undefined }
        : id === './ToolDetailLiveAdapter'
        ? { subscribeToolDetailLiveGroup: (_, publish) => { livePublish = publish; return () => { unsubscriptions++; }; } }
        : /\/(OysterunControls|useOysterunConfirmation)$/.test(id) // P732 shared modules
        ? (id.endsWith('/OysterunControls') ? P732.controls : P732.confirmation)
        : id === './StandaloneUtilitySurfaces.css'
        ? {}
        : id === '../../OysterunPageTitle' // P526: the Chat title style
        ? { OYSTERUN_CHAT_TITLE_STYLE: {} }
        : id === '../../oysterunUserError'
          ? {
              oysterunTranslateUserError: (e, opts) => (e?.data?.error || (e instanceof Error ? e.message : opts?.fallback || String(e || ''))),
              oysterunHostActionErrorText: (a, e) => `${a}: ${e?.data?.error || (e instanceof Error ? e.message : String(e || ''))}`,
            }
          : (() => {
              throw Error(id);
            })(),
  });
  return m.exports;
}
const input = (r, id, value) => r.root.findByProps({ id }).props.onChange({ target: { value } });
const click = async (r, id) =>
  act(async () => {
    const control = r.root.findByProps({ id });
    if (control.props.type === 'submit') {
      r.root.findByType('form').props.onSubmit({ preventDefault() {} });
    } else {
      control.props.onClick();
    }
    await Promise.resolve();
    await Promise.resolve();
  });
let cases = 0;
async function test(name, fn) {
  await fn();
  cases++;
  console.log('PASS ' + name);
}
await test('actual password request pending disabled controls and successful logout', async () => {
  const m = moduleUnderTest();
  let done, call;
  request = (...a) => {
    call = a;
    return new Promise((res) => (done = res));
  };
  let r;
  await act(async () => {
    r = TestRenderer.create(React.createElement(m.ChangePasswordSurface));
  });
  for (const [id, v] of [
    ['old', ' old '],
    ['new', ' new '],
    ['confirm', ' new '],
  ])
    await act(async () => input(r, 'change-password-' + id, v));
  await click(r, 'change-password-save-btn');
  assert.equal(
    r.root.findAllByType('input').every((e) => e.props.disabled),
    true
  );
  assert.equal(r.root.findByProps({ id: 'change-password-clear-btn' }).props.disabled, true);
  assert.deepEqual(JSON.parse(call[1].body), { old_password: ' old ', new_password: ' new ' });
  await act(async () => done({ status: 'password_changed' }));
  assert.deepEqual(nav, ['/app/sessions']);
  assert.deepEqual(localCleared, ['oysterun_token']);
  assert.equal(store.get('oysterun.utility-login-notice'), 'password_changed');
  r.unmount();
});
await test('actual password Host error and original unauthorized redirect', async () => {
  for (const status of [400, 401]) {
    const m = moduleUnderTest();
    request = async () => {
      throw Object.assign(new Error('wrapper'), { status, data: { error: 'Host rejection' } });
    };
    let r;
    await act(async () => (r = TestRenderer.create(React.createElement(m.ChangePasswordSurface))));
    for (const [id, v] of [
      ['old', 'o'],
      ['new', 'n'],
      ['confirm', 'n'],
    ])
      await act(async () => input(r, 'change-password-' + id, v));
    await click(r, 'change-password-save-btn');
    if (status === 401) {
      assert.deepEqual(nav, ['/app/sessions']);
      assert.equal(store.get('oysterun.utility-login-notice'), 'expired');
    } else {
      assert.ok(notices.includes('Host rejection'));
      assert.equal(r.root.findByProps({ id: 'change-password-save-btn' }).props.disabled, false);
    }
    r.unmount();
  }
});
await test('actual ToolDetailEntry call result error stderr summary and escaped payload', async () => {
  const m = moduleUnderTest();
  for (const [event, label, payload] of [
    [{ type: 'tool.call', name: 'Read', input: { file: '<script>' } }, 'Tool Call', '<script>'],
    [{ type: 'tool.result', name: 'Read', content: 'okay' }, 'Tool Result', 'okay'],
    [{ type: 'tool.result', is_error: true, content: 'failed' }, 'Tool Error', 'failed'],
    [{ type: 'stderr', text: 'oops' }, 'stderr', 'oops'],
    [{ type: 'summary', text: 'retained' }, 'Tool Summary', 'retained'],
  ]) {
    const r = TestRenderer.create(React.createElement(m.ToolDetailEntry, { event, index: 0 }));
    assert.match(text(r.toJSON()), new RegExp(label));
    assert.ok(text(r.toJSON()).includes(payload));
    assert.equal(r.root.findAllByType('script').length, 0);
    r.unmount();
  }
});
await test('actual missing context redirect and live unavailable state', async () => {
  const m = moduleUnderTest();
  request = async () => ({ session_id: 's' });
  let r;
  await act(async () => (r = TestRenderer.create(React.createElement(m.ToolDetailSurface))));
  assert.deepEqual(nav, ['/app/sessions?notice=missing_tool_detail_context']);
  r.unmount();
  nav = [];
  params = new URLSearchParams({ session_id: 's', group_id: 'g' });
  await act(async () => (r = TestRenderer.create(React.createElement(m.ToolDetailSurface))));
  assert.match(text(r.toJSON()), /Tool Usage Unavailable/);
  assert.match(text(r.toJSON()), /Tool usage details are not available for this turn/);
  assert.match(text(r.toJSON()), /0 tool uses/);
  r.unmount();
});
await test('actual retained group identity one-use document transfer and original 100 count', async () => {
  const m = moduleUnderTest();
  params = new URLSearchParams({ session_id: 's', group_id: 'g' });
  store.set(
    'oysterun.tool-detail:s:g',
    JSON.stringify({
      id: 'g',
      sessionId: 's',
      events: Array.from({ length: 105 }, (_, i) => ({ type: 'summary', text: String(i) })),
    })
  );
  request = async () => {
    throw Error('unexpected');
  };
  let r;
  await act(async () => (r = TestRenderer.create(React.createElement(m.ToolDetailSurface))));
  assert.match(text(r.toJSON()), /100 tool uses/);
  assert.equal(store.size, 0);
  assert.equal(r.root.findAllByType('article').length, 105);
  assert.equal(m.readToolDetailGroup('s', 'wrong'), null);
  r.unmount();
});
await test('actual lazy Tool Detail pending fetched event conversion fallback and stale response', async () => {
  const m = moduleUnderTest();
  params = new URLSearchParams({ session_id: 's', group_id: 'g' });
  store.set(
    'oysterun.tool-detail:s:g',
    JSON.stringify({
      id: 'g',
      sessionId: 's',
      events: [
        {
          type: 'tool.call',
          name: 'Read',
          input: 'retained',
          detail_available: true,
          session_id: 's',
          matrix_room_id: 'r',
          matrix_event_id: 'e',
        },
      ],
    })
  );
  let finish, call;
  request = (...a) => {
    call = a;
    return new Promise((res) => (finish = res));
  };
  let r;
  await act(async () => (r = TestRenderer.create(React.createElement(m.ToolDetailSurface))));
  assert.match(text(r.toJSON()), /Loading full detail/);
  assert.match(text(r.toJSON()), /retained/);
  assert.match(call[0], /matrix_event_id=e.*page=1/);
  await act(async () =>
    finish({
      items: [{ semantic_type: 'tool.failure', content: 'real failure', tool_name: 'Read' }],
    })
  );
  assert.match(text(r.toJSON()), /Tool Error/);
  assert.match(text(r.toJSON()), /real failure/);
  assert.doesNotMatch(text(r.toJSON()), /Loading full detail|retained/);
  r.unmount();
  const m2 = moduleUnderTest();
  params = new URLSearchParams({ session_id: 's', group_id: 'g' });
  store.set(
    'oysterun.tool-detail:s:g',
    JSON.stringify({
      id: 'g',
      sessionId: 's',
      events: [
        {
          type: 'summary',
          text: 'retained',
          detail_available: true,
          session_id: 's',
          matrix_room_id: 'r',
          matrix_event_id: 'e',
        },
      ],
    })
  );
  let reject;
  request = () => new Promise((_, rej) => (reject = rej));
  await act(async () => (r = TestRenderer.create(React.createElement(m2.ToolDetailSurface))));
  await act(async () =>
    reject(Object.assign(Error('network'), { data: { error: 'Detail unavailable' } }))
  );
  assert.doesNotMatch(text(r.toJSON()), /Detail unavailable/);
  assert.match(text(r.toJSON()), /retained/);
  r.unmount();
});
await test('actual lazy generation excludes stale response after group navigation', async () => {
  const m = moduleUnderTest();
  params = new URLSearchParams({ session_id: 's', group_id: 'g' });
  store.set(
    'oysterun.tool-detail:s:g',
    JSON.stringify({
      id: 'g',
      sessionId: 's',
      events: [
        {
          type: 'summary',
          text: 'retained',
          detail_available: true,
          session_id: 's',
          matrix_room_id: 'r',
          matrix_event_id: 'e',
        },
      ],
    })
  );
  let done;
  request = (path) =>
    path.startsWith('/session/status')
      ? Promise.resolve({ session_id: 's' })
      : new Promise((res) => (done = res));
  let r;
  await act(async () => (r = TestRenderer.create(React.createElement(m.ToolDetailSurface))));
  params = new URLSearchParams({ session_id: 's', group_id: 'other' });
  await act(async () => r.update(React.createElement(m.ToolDetailSurface)));
  await act(async () => done({ items: [{ semantic_type: 'tool.result', content: 'STALE' }] }));
  assert.doesNotMatch(text(r.toJSON()), /STALE|retained/);
  assert.match(text(r.toJSON()), /Tool Usage Unavailable/);
  r.unmount();
});
await test('actual utility route classification and malformed group fail closed', async () => {
  const m = moduleUnderTest();
  assert.equal(m.isStandaloneUtilityAppPath('/app/change-password/'), true);
  assert.equal(m.isStandaloneUtilityAppPath('/app/tool-detail'), true);
  assert.equal(m.isStandaloneUtilityAppPath('/app/tool-detail/extra'), false);
  store.set(
    'oysterun.tool-detail:s:g',
    JSON.stringify({ id: 'g', sessionId: 'other', events: [] })
  );
  assert.equal(m.readToolDetailGroup('s', 'g'), null);
  assert.equal(store.size, 0);
});
await test('actual unified lazy invocation and live append consumer', async () => {
  const m = moduleUnderTest();
  params = new URLSearchParams({ session_id: 's', group_id: 'g' });
  const seed = { id: 'g', sessionId: 's', turnId: 't', events: [{ type: 'tool.call', call_id: 'c', input: { command: 'cat proof.txt' }, detail_available: true, session_id: 's', matrix_room_id: 'r', matrix_event_id: 'e' }] };
  store.set('oysterun.tool-detail:s:g', JSON.stringify(seed));
  request = async () => ({ invocations: [{ tool_call_id: 'c', tool_name: 'exec_command', call: { command: 'cat proof.txt' }, output: '', result: null, state: 'active', updates: [] }] });
  let r;
  await act(async () => (r = TestRenderer.create(React.createElement(m.ToolDetailSurface))));
  assert.doesNotMatch(text(r.toJSON()), /Tool Result/);
  await act(async () => livePublish({ ...seed, events: [...seed.events, { type: 'tool.result', call_id: 'c', content: '<REAL>&' }] }));
  assert.match(text(r.toJSON()), /Tool Result.*<REAL>&/);
  r.root.findByProps({ 'aria-label': 'Back' }).props.onClick();
  assert.equal(nav.at(-1), '/app/sessions/s/chat');
  await act(async () => r.unmount());
  assert.equal(unsubscriptions, 1);
});
console.log(`PASS ${cases} actual exported/mounted utility groups`);
