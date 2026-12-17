import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

// P502: an open Chat page treats a user message the Host wrote (CLI / Host API, another Session, callback result,
// Loop, Scheduler, Telegram) as a new turn: it reads the Host Session state at once and keeps the existing 1 s read
// while the turn runs. The shown Session's Sessions-collection row turning active (provider_lifecycle_active, pushed
// by the Host) also wakes the read. The real useOysterunRouteCRespondingState runs in react-test-renderer; only the
// Host client, the Matrix client hook, the semantic payload reader and the page visibility are replaced.
const require = createRequire(new URL('../package.json', import.meta.url));
const esbuild = require('esbuild');
const src = new URL('../src/', import.meta.url).pathname;

const stubs = {
  host: `
    export const getOysterunHostSessionRouteSearch = () => '?session_id=S1';
    export const getOysterunCommittedMatrixBootstrap = () => undefined;
    export const getOysterunHostSessionSnapshot = (args) => globalThis.__snapshot(args);
    export const subscribeOysterunRouteCOptimisticProviderResponding = (listener) => {
      globalThis.__optimistic = listener;
      return () => {};
    };
    export const getOysterunSessionDataSnapshot = () => globalThis.__sessionData;
    export const subscribeOysterunSessionData = (listener) => {
      globalThis.__sessionDataListeners.add(listener);
      return () => globalThis.__sessionDataListeners.delete(listener);
    };
    export const getOysterunHost2IntakeProof = async () => ({});
    export const recordOysterunCancelControlProof = () => {};`,
  mx: `export const useMatrixClient = () => globalThis.__mx;`,
  semantic: `
    export const getOysterunSemanticPayload = (content) => {
      const payload = content && content['org.oysterun.semantic.v1'];
      return payload && typeof payload === 'object' ? payload : undefined;
    };
    export const isOysterunProviderCompletionMarkerPayload = () => false;`,
  room: `export const RoomEvent = { Timeline: 'Room.timeline', LocalEchoUpdated: 'Room.localEchoUpdated', Redaction: 'Room.redaction' };`,
};
const entry = `
  import React from 'react';
  import TestRenderer, { act } from 'react-test-renderer';
  import { useOysterunRouteCRespondingState } from '${src}oysterun/OysterunMessageLifecycleCache.ts';
  import { selectComposerPrimaryAction } from '${src}oysterun/OysterunMessageLifecycleSelectors.ts';
  export { React, TestRenderer, act, useOysterunRouteCRespondingState, selectComposerPrimaryAction };`;
const built = await esbuild.build({
  stdin: { contents: entry, resolveDir: new URL('..', import.meta.url).pathname, loader: 'js' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  define: { 'process.env.NODE_ENV': '"development"' },
  plugins: [
    {
      name: 'p502-host-written-turn-stubs',
      setup(build) {
        const map = [
          [/\/OysterunHostClient$/, 'host'],
          [/\/hooks\/useMatrixClient$/, 'mx'],
          [/\/OysterunSemanticRenderer$/, 'semantic'],
          [/^matrix-js-sdk\/lib\/models\/room$/, 'room'],
        ];
        build.onResolve({ filter: /.*/ }, (args) => {
          const hit = map.find(([re]) => re.test(args.path));
          return hit ? { path: hit[1], namespace: 'stub' } : undefined;
        });
        build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({ contents: stubs[args.path], loader: 'js' }));
      },
    },
  ],
});

// Page visibility: hidden / visible with the real listener list, so "hidden then shown" runs the hook's own handler.
const visibilityListeners = new Set();
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window = globalThis;
globalThis.document = {
  visibilityState: 'visible',
  addEventListener: (name, listener) => name === 'visibilitychange' && visibilityListeners.add(listener),
  removeEventListener: (name, listener) => visibilityListeners.delete(listener),
};
const setVisibility = (state) => {
  globalThis.document.visibilityState = state;
  for (const listener of [...visibilityListeners]) listener();
};
const mod = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
const { React, TestRenderer, act, useOysterunRouteCRespondingState, selectComposerPrimaryAction } = mod;

globalThis.__mx = { getUserId: () => '@owner:h' };
globalThis.__sessionDataListeners = new Set();
const sessionData = (active) => ({ session_rows: [{ session_id: 'S1', provider_lifecycle_active: active }, { session_id: 'S2', provider_lifecycle_active: true }] });
globalThis.__sessionData = sessionData(false);
const pushSessionData = (view) => {
  globalThis.__sessionData = view;
  for (const listener of [...globalThis.__sessionDataListeners]) listener(view);
};

const event = (id, sender, content) => ({ getId: () => id, getType: () => 'm.room.message', getSender: () => sender, getContent: () => content });
const browserTyped = (id) => event(id, '@owner:h', { msgtype: 'm.text', body: 'typed here' });
// What the Host writes for each sender (host-service/matrix-facade.mjs: owner API / CLI, cross_session and
// callback_result deliveries, Telegram; Loop and Scheduler with the Host actor).
const SENDERS = [
  ['CLI / Host API chat send', '@oysterun-human:h', {}],
  ['another Session (cross_session)', '@oysterun-session:h', { delivery_kind: 'cross_session' }],
  ['callback result', '@oysterun-session:h', { delivery_kind: 'callback_result' }],
  ['Loop', '@oysterun-host:h', { loop_id: 'L1' }],
  ['Scheduler', '@oysterun-host:h', { scheduler_run_id: 'R1' }],
  ['Telegram', '@oysterun-human:h', { telegram: { chat_id: 1 } }],
];
const hostUser = (id, sender = SENDERS[0][1], extra = {}) =>
  event(id, sender, { msgtype: 'm.text', body: 'run the job', 'org.oysterun.semantic.v1': { semantic_type: 'message.user', ...extra } });
const toolCall = (id, source) => event(id, '@oysterun-tool:h', { msgtype: 'm.notice', body: 'tool', 'org.oysterun.semantic.v1': { semantic_type: 'tool.call', source_user_event_id: source } });
const answer = (id, source) => event(id, '@oysterun-codex:h', { msgtype: 'm.text', body: 'done', 'org.oysterun.semantic.v1': { semantic_type: 'message.assistant', source_user_event_id: source } });

function liveRoom(roomId, events) {
  const handlers = new Map();
  return {
    roomId,
    on: (name, handler) => handlers.set(name, handler),
    removeListener: (name) => handlers.delete(name),
    getLiveTimeline: () => ({ getEvents: () => events }),
    async receive(mEvent) {
      events.push(mEvent);
      await act(async () => handlers.get('Room.timeline')?.(mEvent, this, false, false, { liveEvent: true }));
    },
  };
}

const lifecycle = (displayName, source, extra = {}) => ({ display_name: displayName, active: true, terminal: false, state: 'running', cancelable: true, source_user_event_id: source, related_polling_allowed: true, ...extra });
const idle = { revision: 'rev-idle', provider_lifecycle: { active: false, terminal: false, state: 'idle', related_polling_allowed: true } };
let hostState = idle;
let reads = 0;
globalThis.__snapshot = async () => { reads += 1; return hostState; };
const running = (displayName, source) => { hostState = { revision: `rev-${source}`, provider_lifecycle: lifecycle(displayName, source) }; };
const completed = (displayName, source) => { hostState = { revision: `rev-end-${source}`, provider_lifecycle: lifecycle(displayName, source, { active: false, terminal: true, state: 'completed', cancelable: false }) }; };
const wait = (ms) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

async function mount(r) {
  const states = [];
  function Probe() {
    states.push(useOysterunRouteCRespondingState(r));
    return null;
  }
  let tree;
  await act(async () => { tree = TestRenderer.create(React.createElement(Probe)); });
  await wait(20);
  return { last: () => states.at(-1), unmount: () => act(() => tree.unmount()) };
}
const stopShown = (state) => selectComposerPrimaryAction(state.rawLifecycle, '') === 'interrupt';

// 1. Every Host-written sender wakes an open, idle page; Stop and "<provider> is typing" follow within one read.
let index = 0;
for (const [label, sender, extra] of SENDERS) {
  index += 1;
  hostState = idle;
  reads = 0;
  const r = liveRoom(`!s${index}:h`, [browserTyped(`$old${index}`), answer(`$old-answer${index}`, `$old${index}`)]);
  const view = await mount(r);
  const readsAtMount = reads;
  assert.ok(readsAtMount >= 1, `${label}: the page reads the Host when it opens`);
  assert.equal(view.last().agentResponding, false, `${label}: idle before the message`);
  await wait(1200);
  assert.equal(reads, readsAtMount, `${label}: no read while idle`);
  running('Codex', `$h${index}`);
  await r.receive(hostUser(`$h${index}`, sender, extra));
  await wait(20);
  assert.equal(reads, readsAtMount + 1, `${label}: the Host-written message reads the Host at once`);
  assert.equal(view.last().agentResponding, true, `${label}: typing shown`);
  assert.equal(view.last().displayName, 'Codex', `${label}: "<provider> is typing" names the provider`);
  assert.equal(stopShown(view.last()), true, `${label}: the composer shows the Stop square`);
  view.unmount();
}

// 2. All providers, the whole turn: the 1 s read continues while active, stops after the turn ends.
for (const provider of ['Claude', 'Codex', 'agy', 'Grok']) {
  hostState = idle;
  reads = 0;
  const r = liveRoom(`!p-${provider}:h`, []);
  const view = await mount(r);
  running(provider, `$t-${provider}`);
  await r.receive(hostUser(`$t-${provider}`));
  await wait(20);
  assert.equal(view.last().displayName, provider, `${provider}: typing names the provider`);
  const readsAtStart = reads;
  await r.receive(toolCall(`$tool-${provider}`, `$t-${provider}`));
  await wait(2150);
  assert.ok(reads >= readsAtStart + 2, `${provider}: the existing 1 s read runs while the turn is active (${reads - readsAtStart} reads in 2.15 s)`);
  assert.equal(stopShown(view.last()), true, `${provider}: Stop square during the turn`);
  completed(provider, `$t-${provider}`);
  await wait(1100);
  assert.equal(view.last().agentResponding, false, `${provider}: idle again after the turn ends`);
  assert.equal(stopShown(view.last()), false, `${provider}: send arrow again`);
  const readsAfterEnd = reads;
  await r.receive(answer(`$ans-${provider}`, `$t-${provider}`));
  await wait(2200);
  assert.equal(reads, readsAfterEnd, `${provider}: no further reads once the turn ended (no idle polling)`);
  view.unmount();
}

// 3. Race: the message arrives before the Host marks the turn active. The read says idle; the collection row of
// this Session then turns active (Host push) and wakes the read.
hostState = idle;
reads = 0;
globalThis.__sessionData = sessionData(false);
let r = liveRoom('!race:h', []);
let view = await mount(r);
let base = reads;
await r.receive(hostUser('$race'));
await wait(20);
assert.equal(reads, base + 1, 'the message reads the Host');
assert.equal(view.last().agentResponding, false, 'the Host was not active yet');
await wait(1200);
assert.equal(reads, base + 1, 'no polling while the Host said idle');
running('Codex', '$race');
await act(async () => pushSessionData(sessionData(true)));
await wait(20);
assert.equal(reads, base + 2, 'the row turning active reads the Host');
assert.equal(stopShown(view.last()), true, 'Stop square once the Host is active');
await act(async () => pushSessionData(sessionData(true)));
await wait(20);
assert.ok(reads <= base + 3, 'an unchanged active row does not wake again (at most the running 1 s read)');
completed('Codex', '$race');
await wait(1100);
await act(async () => pushSessionData(sessionData(false)));
const readsAfterRace = reads;
await wait(1200);
assert.equal(reads, readsAfterRace, 'the row turning idle does not start reads');
view.unmount();

// 4. Provider work without any user message (e.g. a Claude turn it started itself): the row alone wakes the read.
hostState = idle;
reads = 0;
globalThis.__sessionData = sessionData(false);
r = liveRoom('!row:h', []);
view = await mount(r);
base = reads;
running('Claude', '$none');
await act(async () => pushSessionData(sessionData(true)));
await wait(20);
assert.equal(reads, base + 1, 'row active → one read');
assert.equal(view.last().agentResponding, true, 'typing shown without a user message');
// Another Session's row changing does not wake this page.
completed('Claude', '$none');
await wait(1100);
const readsBeforeOther = reads;
await act(async () => pushSessionData({ session_rows: [{ session_id: 'S1', provider_lifecycle_active: true }, { session_id: 'S2', provider_lifecycle_active: false }] }));
await act(async () => pushSessionData({ session_rows: [{ session_id: 'S1', provider_lifecycle_active: true }, { session_id: 'S2', provider_lifecycle_active: true }] }));
await wait(20);
assert.equal(reads, readsBeforeOther, 'another Session turning active does not wake this page');
view.unmount();
globalThis.__sessionData = sessionData(false);

// 5. Page hidden when the message arrives: no read while hidden; showing the page reads the Host.
hostState = idle;
reads = 0;
r = liveRoom('!hidden:h', []);
view = await mount(r);
base = reads;
setVisibility('hidden');
running('Codex', '$hid');
await r.receive(hostUser('$hid'));
await wait(1200);
assert.equal(reads, base, 'no read while the page is hidden');
await act(async () => setVisibility('visible'));
await wait(20);
assert.ok(reads >= base + 1, 'showing the page reads the Host');
assert.equal(stopShown(view.last()), true, 'Stop square after the page is shown again');
completed('Codex', '$hid');
await wait(1100);
view.unmount();

// 6. Unchanged: the page's own typed message still wakes the read; other events do not; an existing Host message
// at mount is not a second read.
hostState = idle;
reads = 0;
r = liveRoom('!own:h', [hostUser('$before')]);
view = await mount(r);
assert.equal(reads, 1, 'a Host message already in the room at mount: one read only');
await r.receive(answer('$a1', '$before'));
await r.receive(event('$plain', '@oysterun-codex:h', { msgtype: 'm.text', body: 'not a user turn' }));
await wait(1200);
assert.equal(reads, 1, 'assistant and other events do not read the Host');
running('Codex', '$typed');
await r.receive(browserTyped('$typed'));
await wait(20);
assert.ok(reads >= 2, 'the page\'s own typed message still reads the Host');
assert.equal(stopShown(view.last()), true);
view.unmount();

console.log(`PASS P502 Host-written turn: ${SENDERS.length} senders wake an open page at once; Claude, Codex, agy and Grok show typing and Stop and keep the 1 s read while active; the shown Session's collection row wakes a turn the Host marked active late and provider work without a message; hidden page reads when shown; no reads while idle`);
// React's scheduler keeps a message channel open after the last unmount; the checks are done.
process.exit(0);
