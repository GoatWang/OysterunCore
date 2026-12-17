import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

// P408 follow-up (Owner check R1025, case 9): switching back to a warm Session while it is still answering must show
// "<agent> is typing" at once. A switch renders the new Session's Chat before the address bar changes, so the Session
// of the room must come from the committed binding, not from the route that still names the previous Session. The real useOysterunRouteCRespondingState runs in react-test-renderer; only the Host
// client, the Matrix client hook and the semantic payload reader are replaced. The Session's Chat view mounts, sees
// an active Host lifecycle, unmounts (switch away) and mounts again while the next Host snapshot has not arrived
// (a slow network): the first render must already be responding. A remembered lifecycle is not used when the
// timeline shows the final answer for that message, a newer user message, or when it had already ended.
const require = createRequire(new URL('../package.json', import.meta.url));
const esbuild = require('esbuild');
const src = new URL('../src/', import.meta.url).pathname;

const stubs = {
  host: `
    export const getOysterunHostSessionRouteSearch = () => globalThis.__route ?? '?session_id=S1';
    export const getOysterunCommittedMatrixBootstrap = () => globalThis.__committed;
    export const getOysterunHostSessionSnapshot = (args) => globalThis.__snapshot(args);
    export const subscribeOysterunRouteCOptimisticProviderResponding = () => () => {};
    export const getOysterunSessionDataSnapshot = () => ({ session_rows: [] });
    export const subscribeOysterunSessionData = () => () => {};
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
  export { React, TestRenderer, act, useOysterunRouteCRespondingState };`;
const built = await esbuild.build({
  stdin: { contents: entry, resolveDir: new URL('..', import.meta.url).pathname, loader: 'js' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  define: { 'process.env.NODE_ENV': '"development"' },
  plugins: [
    {
      name: 'p408-warm-typing-stubs',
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
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window = globalThis;
globalThis.document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
const mod = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
const { React, TestRenderer, act, useOysterunRouteCRespondingState } = mod;

globalThis.__mx = { getUserId: () => '@me:h' };
const event = (id, sender, content) => ({ getId: () => id, getType: () => 'm.room.message', getSender: () => sender, getContent: () => content });
const userMessage = (id) => event(id, '@me:h', { msgtype: 'm.text', body: 'Write 500 lines' });
const finalAnswer = (source) => event(`$final-${source}`, '@agent:h', { msgtype: 'm.text', body: 'READY 1', 'org.oysterun.semantic.v1': { semantic_type: 'message.assistant', source_user_event_id: source } });
const room = (roomId, events) => ({ roomId, on() {}, removeListener() {}, getLiveTimeline: () => ({ getEvents: () => events }) });
const lifecycle = (source, extra = {}) => ({ display_name: 'Claude', active: true, terminal: false, state: 'running', source_user_event_id: source, related_polling_allowed: true, ...extra });
const answering = (source) => async () => ({ revision: `rev-${source}`, provider_lifecycle: lifecycle(source) });
const ended = (source) => async () => ({ revision: `rev-end-${source}`, provider_lifecycle: lifecycle(source, { active: false, terminal: true, state: 'completed' }) });
const slowNetwork = () => new Promise(() => {});
const asked = [];
const recording = (inner) => (args) => { asked.push(args.sessionId); return inner(args); };

async function mount(r) {
  const renders = [];
  function Probe() {
    renders.push(useOysterunRouteCRespondingState(r).agentResponding);
    return null;
  }
  let tree;
  await act(async () => { tree = TestRenderer.create(React.createElement(Probe)); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  return { renders, unmount: () => act(() => tree.unmount()) };
}

// The switch moment: the new Session's room is committed (S-NEW, room !c) while the route still names S-OLD.
// The Chat must ask the Host about S-NEW and show its turn as running.
globalThis.__route = '?session_id=S-OLD';
globalThis.__committed = { binding: { host_session_id: 'S-NEW', matrix_room_id: '!c:h' } };
globalThis.__snapshot = recording(async ({ sessionId }) => ({ revision: `rev-${sessionId}`, provider_lifecycle: sessionId === 'S-NEW' ? lifecycle('$c1') : lifecycle('$old', { active: false, terminal: true, state: 'completed' }) }));
let view = await mount(room('!c:h', [userMessage('$c1')]));
assert.deepEqual([...new Set(asked)], ['S-NEW'], 'the Host is asked about the Session that owns the room, not the previous one');
assert.equal(view.renders.at(-1), true, 'the new Session\'s running turn shows typing right after the switch');
view.unmount();
globalThis.__route = undefined;
globalThis.__committed = undefined;

// No remembered lifecycle and no Host answer yet: nothing is invented.
globalThis.__snapshot = slowNetwork;
view = await mount(room('!fresh:h', [userMessage('$u0')]));
assert.equal(view.renders[0], false, 'a first-ever view does not claim typing before the Host answers');
view.unmount();

// The Session answers while its Chat is open; switch away; switch back while the next snapshot is slow.
const events = [userMessage('$u1')];
globalThis.__snapshot = answering('$u1');
view = await mount(room('!a:h', events));
assert.equal(view.renders.at(-1), true, 'typing while the Host reports the turn as running');
view.unmount();
globalThis.__snapshot = slowNetwork;
view = await mount(room('!a:h', events));
assert.equal(view.renders[0], true, 'switching back to a Session that is still answering shows typing at once');
view.unmount();

// The warm client already received the final answer while away: no stale typing.
view = await mount(room('!a:h', [...events, finalAnswer('$u1')]));
assert.equal(view.renders[0], false, 'the final answer in the timeline wins over the remembered lifecycle');
view.unmount();

// A newer user message than the remembered turn: the remembered lifecycle is about an older message.
view = await mount(room('!a:h', [...events, userMessage('$u2')]));
assert.equal(view.renders[0], false, 'a remembered lifecycle for an older message is not restored');
view.unmount();

// The turn had ended when the view was left: nothing to restore.
const bEvents = [userMessage('$b1')];
globalThis.__snapshot = ended('$b1');
view = await mount(room('!b:h', bEvents));
assert.equal(view.renders.at(-1), false);
view.unmount();
globalThis.__snapshot = slowNetwork;
view = await mount(room('!b:h', bEvents));
assert.equal(view.renders[0], false, 'an ended turn is not shown as typing after a switch back');
view.unmount();

console.log('PASS P408 warm switch typing state: the room\'s own Session during a switch, typing at once on return, no stale typing after the final answer, a newer message or an ended turn');
// React's scheduler keeps a message channel open after the last unmount; the checks are done.
process.exit(0);
