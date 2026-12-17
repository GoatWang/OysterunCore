import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';

import {
  buildNormalizedSessionChatPath,
  parseSessionChatNavigationIntent,
} from '../../connectivity/session-navigation-intent.mjs';
import { resolveInPageNotificationPath } from '../../notifications/notification-open-target.mjs';

const root = process.env.P289_WEB_ROOT
  ? resolve(process.env.P289_WEB_ROOT)
  : resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = (path) => readFileSync(resolve(root, path), 'utf8');

const roomSource = source('src/app/features/room/Room.tsx');
const roomAst = ts.createSourceFile(
  'Room.tsx',
  roomSource,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);
let canonicalLayoutEffect;
function findCanonicalLayoutEffect(node) {
  if (
    ts.isCallExpression(node) &&
    node.expression.getText(roomAst) === 'useLayoutEffect' &&
    node.arguments[0]?.getText(roomAst).includes('cleanChatPath')
  ) {
    canonicalLayoutEffect = node.arguments[0].getText(roomAst);
  }
  ts.forEachChild(node, findCanonicalLayoutEffect);
}
findCanonicalLayoutEffect(roomAst);
assert.ok(canonicalLayoutEffect, 'Room must own the before-paint canonical URL invariant');

function runRoomCanonicalEffect({ pathname, search = '', eventId, routeCChatShell = true }) {
  const replacements = [];
  const context = {
    eventId,
    routeCChatShell,
    getOysterunHostSessionChatPath: () => '/app/sessions/session-a/chat',
    getOysterunHostSessionChatFocusPath: (id) =>
      buildNormalizedSessionChatPath('session-a', { focusEventId: id }),
    // Same rule as OysterunHostClient (unit-tested in test-p613-desktop-same-page-links.mjs).
    isOysterunChatAddressOwnedByAnotherPage: (path) =>
      path === '/app/browser' ||
      /^\/app\/sessions\/[^/]+\/(loop|explorer|profile|file-preview)\/?$/.test(path),
    window: {
      location: { pathname, search },
      history: {
        state: { key: 'retained' },
        replaceState: (...args) => replacements.push(args),
      },
    },
  };
  vm.runInNewContext(
    ts.transpileModule(`globalThis.run = ${canonicalLayoutEffect}`, {
      compilerOptions: { target: ts.ScriptTarget.ES2020 },
    }).outputText,
    context
  );
  context.run();
  return replacements;
}

[
  'Sessions row',
  'sidebar All Sessions then row',
  'notification Session switch',
  'History Resume',
  'Session Setup Start',
  'Explorer Resume',
  'browser Back',
  'browser Forward',
].forEach((transition) => {
  const replacements = runRoomCanonicalEffect({
    pathname: '/home/!matrix-room:oysterun.local',
    search: '?session_id=session-a',
  });
  assert.equal(replacements.length, 1, `${transition} must repair an internal Matrix URL`);
  assert.equal(replacements[0][2], '/app/sessions/session-a/chat', transition);
  const reloadIntent = parseSessionChatNavigationIntent(replacements[0][2]);
  assert.equal(reloadIntent.valid, true, `${transition} reload must retain a valid app route`);
  assert.equal(reloadIntent.sessionId, 'session-a', transition);
  assert.equal(reloadIntent.page, 'chat', transition);
});

assert.deepEqual(
  runRoomCanonicalEffect({ pathname: '/app/sessions/session-a/chat' }),
  [],
  'an already canonical Chat URL is stable'
);
// R1027-OW11: the Room stays mounted behind the Session's other pages; a
// reload of those pages keeps their own URL.
['explorer', 'profile', 'loop', 'file-preview'].forEach((page) => {
  assert.deepEqual(
    runRoomCanonicalEffect({ pathname: `/app/sessions/session-a/${page}` }),
    [],
    `the Session ${page} page keeps its URL`
  );
});
// P613 F1: a /sites link in a Search result opened while the Chat showed Session B; the website view names
// Session A, A's Room mounts behind it and must leave the website view's address alone (reload, Close, Back).
assert.deepEqual(
  runRoomCanonicalEffect({
    pathname: '/app/browser',
    search:
      '?target=%2Fsites%2Fagents%2F&session_id=session-a&source=chat&return_path=%2Fapp%2Fsessions%2Fsession-a%2Fchat',
  }),
  [],
  'the website view keeps its URL when its Session becomes current behind it'
);
assert.deepEqual(
  runRoomCanonicalEffect({
    pathname: '/home/!matrix-room:oysterun.local',
    search: '?session_id=session-a',
    routeCChatShell: false,
  }),
  [],
  'ordinary Cinny room URLs remain unchanged outside a Host Session shell'
);
assert.equal(
  runRoomCanonicalEffect({
    pathname: '/home/!matrix-room:oysterun.local/$event',
    search: '?session_id=session-a',
    eventId: '$event',
  })[0][2],
  '/app/sessions/session-a/chat?focus_event_id=%24event',
  'Matrix event routes retain focus semantics on the canonical Chat URL'
);

const clientRootSource = source('src/app/pages/client/ClientRoot.tsx');
assert.doesNotMatch(
  clientRootSource,
  /getHomeRoomPath\(matrixRoomId\)/,
  'ready Host bindings must never publish a Matrix /home room URL'
);
assert.match(
  clientRootSource,
  /getOysterunHostSessionChatPathForSession\(\s*hostSessionId\s*\)/,
  'ready Host bindings must target the canonical Session Chat route'
);
assert.match(
  clientRootSource,
  /const targetParams = new URLSearchParams\(\);/,
  'canonical handoff search must not copy session_id onto the clean path'
);

const sessionsSource = source('src/oysterun/surfaces/sessions/SessionsSurface.tsx');
const setupSource = source('src/oysterun/surfaces/sessions/SessionSetupSurface.tsx');
const folderSessionsSource = source('src/oysterun/surfaces/sessions/FolderSessionsSurface.tsx');
const explorerSource = source('src/oysterun/surfaces/explorer/StandaloneBrowseSurfaces.tsx');
// P421: the Sessions list page is gone; its entry opens the canonical Chat.
assert.match(
  sessionsSource,
  /navigate\(getOysterunHostSessionChatPathForSession\(destination\.sessionId\), \{\s*replace: true,/,
  'the Sessions entry enters canonical Chat'
);
// P398: Resume from a read-only Chat may add focus_event_id to the same canonical path.
assert.match(
  setupSource,
  /const chatPath = `\/app\/sessions\/\$\{encodeURIComponent\(result\.session_id\)\}\/chat\$\{[\s\S]*?navigate\(chatPath\);/,
  'Setup Start, History Resume, and Duplicate then Start enter canonical Chat'
);
assert.match(
  folderSessionsSource,
  /\/app\/session-setup\?source_session_id=.*&resume=1/s,
  'folder History Resume enters the shared Setup owner'
);
assert.match(
  explorerSource,
  /openSessionSetup\(path\)[\s\S]*navigate\(buildSessionSetupUrl\(path\)\)/,
  'Explorer Start/Resume enters the shared Setup owner'
);
assert.match(
  clientRootSource,
  // P400: the post-stop jump passes its own source; the default stays 'switcher'.
  /onSelectSession=\{\(sessionId, options\) =>\s+transitionToSession\(sessionId, options\?\.source \?\? 'switcher', \{/,
  'the Chat sidebar uses the canonical Session transition owner'
);

assert.equal(
  resolveInPageNotificationPath({
    currentSessionId: 'session-a',
    sessionId: 'session-b',
    focusEventId: '$event',
  }),
  '/app/sessions/session-b/chat',
  'notification Session switches enter canonical Chat'
);

const serverSource = source('../../../host-service/server.mjs');
assert.match(
  serverSource,
  // P398 also serves Message Search (/home/search/) from the same document.
  /req\.method === "GET"\s*&&\s*\(path === "\/app" \|\| path\.startsWith\("\/app\/"\)[\s\S]*return serveWebChatAppDocument\(req, res\)/,
  'canonical Chat deep links and reloads must serve the React document'
);

console.log('PASS P289 canonical Session Chat URLs for every transition and reload');
