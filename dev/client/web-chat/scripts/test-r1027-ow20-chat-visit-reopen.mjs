// R1027-OW20 (P250 R3 / A12, P372 A10): a Chat kept mounted behind a Host page ends its
// visit there, so returning to the Session is a reopening; the Session's own pages and the
// browser opened from the Chat keep the visit (beta.32). The real OysterunChatVisitEpoch.ts
// and the real RoomTimeline visit-identity code are executed; the Host's R4 rule is P214's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import React from 'react';
import ts from 'typescript';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');
const epochSource = read('../src/oysterun/OysterunChatVisitEpoch.ts');
const timelineSource = read('../src/app/features/room/RoomTimeline.tsx');
const routerSource = read('../src/app/pages/Router.tsx');

function loadEpochModule() {
  const module = { exports: {} };
  const code = ts.transpileModule(epochSource, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports, URLSearchParams,
    require(id) { if (id === 'react') return React; throw Error(`Unexpected dependency ${id}`); },
  });
  return module.exports;
}

// Route kinds as OysterunCleanSessionWorkspaceRoute classifies them.
const CHAT = { sessionPage: true, chatVisible: true, retainedChatBrowser: false };
const SESSION_PAGE = { sessionPage: true, chatVisible: false, retainedChatBrowser: false }; // Explorer/Profile/Loop/file preview
const HOST_PAGE = { sessionPage: false, chatVisible: false, retainedChatBrowser: false }; // Sessions, Scheduler, Host Preferences...
const CHAT_BROWSER = { sessionPage: false, chatVisible: false, retainedChatBrowser: true };

test("Owner case 5: Chat -> Sessions page (mark unread) -> back to the Chat is a new visit", () => {
  const E = loadEpochModule();
  const first = E.readOysterunChatVisitEpoch(CHAT);
  E.readOysterunChatVisitEpoch(HOST_PAGE);
  assert.equal(E.readOysterunChatVisitEpoch(HOST_PAGE), first, 'nothing changes while the Host page shows');
  const reopened = E.readOysterunChatVisitEpoch(CHAT);
  assert.equal(reopened, first + 1, 'showing the Chat again after a Host page starts a new visit');
  assert.equal(E.readOysterunChatVisitEpoch(CHAT), reopened, 're-rendering the Chat keeps that visit');
});

test("P372/A10: the Session's own pages and the browser opened from the Chat keep the visit (beta.32)", () => {
  const E = loadEpochModule();
  const visit = E.readOysterunChatVisitEpoch(CHAT);
  for (const page of [SESSION_PAGE, CHAT, CHAT_BROWSER, CHAT]) {
    assert.equal(E.readOysterunChatVisitEpoch(page), visit);
  }
});

test('a Host page followed by a Session page reopens only when the Chat itself shows again', () => {
  const E = loadEpochModule();
  const visit = E.readOysterunChatVisitEpoch(CHAT);
  E.readOysterunChatVisitEpoch(HOST_PAGE);
  assert.equal(E.readOysterunChatVisitEpoch(SESSION_PAGE), visit, 'no new visit while the Chat is hidden');
  assert.equal(E.readOysterunChatVisitEpoch(CHAT), visit + 1);
  E.readOysterunChatVisitEpoch(HOST_PAGE);
  E.readOysterunChatVisitEpoch(HOST_PAGE);
  assert.equal(E.readOysterunChatVisitEpoch(CHAT), visit + 2, 'one new visit per return, not per Host-page render');
});

test('beta.32 retained-browser rule: only the browser opened from this Chat', () => {
  const E = loadEpochModule();
  const loc = (search, pathname = '/app/browser') => ({ pathname, search });
  const back = encodeURIComponent('/app/sessions/S1/chat');
  assert.equal(E.isOysterunRetainedChatBrowser(loc(`?source=chat&session_id=S1&return_path=${back}`), 'S1'), true);
  assert.equal(E.isOysterunRetainedChatBrowser(loc(`?source=chat&session_id=S2&return_path=${back}`), 'S1'), false);
  assert.equal(E.isOysterunRetainedChatBrowser(loc(`?session_id=S1&return_path=${back}`), 'S1'), false);
  assert.equal(E.isOysterunRetainedChatBrowser(loc(`?source=chat&session_id=S1&return_path=${back}`, '/app/settings'), 'S1'), false);
  assert.equal(E.isOysterunRetainedChatBrowser(loc(`?source=chat&session_id=S1&return_path=${back}`), ''), false);
});

// The render-time visit identity block of RoomTimeline, executed as written.
const identityBlock = (() => {
  const start = timelineSource.indexOf('const chatVisitEpoch = useContext(OysterunChatVisitEpochContext);');
  const end = timelineSource.indexOf('const [focusItem', start);
  assert.ok(start > 0 && end > start, 'RoomTimeline visit identity block');
  return ts.transpileModule(timelineSource.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
})();
function renderTimeline(refs, { roomId, epoch }) {
  let ids = 0;
  vm.runInNewContext(identityBlock, {
    ...refs,
    room: { roomId },
    OysterunChatVisitEpochContext: 'ctx',
    useContext: (context) => { assert.equal(context, 'ctx'); return epoch; },
    useRef: (initial) => refs.completedMessageVisitIdentityRef.current ? refs.completedMessageVisitIdentityRef : (refs.completedMessageVisitIdentityRef.current = initial, refs.completedMessageVisitIdentityRef),
    createBrowserId: () => `id-${roomId}-${epoch}-${(ids += 1)}`,
  });
  return refs.completedMessageVisitIdentityRef.current;
}

test('RoomTimeline: a new visit epoch gives a new Host visit ID and forgets the last acknowledged message', () => {
  const refs = { completedMessageVisitIdentityRef: { current: undefined }, completedMessageAckedRef: { current: undefined } };
  const first = renderTimeline(refs, { roomId: 'roomA', epoch: 0 });
  refs.completedMessageAckedRef.current = 'final-event';
  assert.equal(renderTimeline(refs, { roomId: 'roomA', epoch: 0 }).id, first.id, 'same visit keeps its ID');
  assert.equal(refs.completedMessageAckedRef.current, 'final-event', 'same visit keeps its acknowledgement (P372: no re-ACK)');
  const reopened = renderTimeline(refs, { roomId: 'roomA', epoch: 1 });
  assert.notEqual(reopened.id, first.id, 'reopening sends a new document_visit_id, so the Host records the current unread revision');
  assert.equal(refs.completedMessageAckedRef.current, undefined, 'the reopened visit may acknowledge the same latest message again');
  refs.completedMessageAckedRef.current = 'final-event';
  const otherRoom = renderTimeline(refs, { roomId: 'roomB', epoch: 1 });
  assert.notEqual(otherRoom.id, reopened.id, 'a room change is a new visit, as before');
});

test('wiring: the read effect restarts for a new visit; the retained Chat receives the epoch', () => {
  assert.match(timelineSource, /\}, \[chatVisitEpoch, eventsLength, room\.roomId, routeCChatShell\]\);/);
  assert.match(timelineSource, /const documentVisitId = completedMessageVisitIdentityRef\.current\.id;/);
  assert.match(routerSource, /<OysterunChatVisitEpochContext\.Provider value=\{chatVisitEpoch\}>\s*<Room \/>\s*<\/OysterunChatVisitEpochContext\.Provider>/);
  assert.match(routerSource, /readOysterunChatVisitEpoch\(\{\s*sessionPage: cleanWorkspace,\s*chatVisible,/);
});
