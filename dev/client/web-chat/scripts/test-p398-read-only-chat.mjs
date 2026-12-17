// P398 part D: a stopped Session's read-only Chat (final draft section 3 and
// 4; Owner Q8 A, N1 A, N2 B, Q10 a/b).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, '../src');
const read = (relative) => fs.readFileSync(path.join(src, relative), 'utf8');

function loadResume() {
  const file = path.join(src, 'oysterun/oysterunReadOnlyResume.ts');
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, { module, exports: module.exports, URLSearchParams, Array });
  return module.exports;
}
const resume = loadResume();

test('Resume returns to the searched message while in view, else the top message (N2 B)', () => {
  const messages = [
    { id: '$above', top: -200, bottom: -20 },
    { id: '$top', top: -10, bottom: 80 },
    { id: '$searched', top: 300, bottom: 360 },
    { id: '$below', top: 900, bottom: 960 },
  ];
  const view = { viewTop: 0, viewBottom: 800 };
  assert.equal(resume.chooseResumeAnchor({ messages, ...view, openedEventId: '$searched' }), '$searched');
  assert.equal(resume.chooseResumeAnchor({ messages, ...view, openedEventId: '$below' }), '$top');
  assert.equal(resume.chooseResumeAnchor({ messages, ...view, openedEventId: null }), '$top');
  assert.equal(resume.chooseResumeAnchor({ messages: [], ...view, openedEventId: null }), null);
  assert.equal(
    resume.buildOysterunResumeSetupPath('s1', '$e 1'),
    '/app/session-setup?source_session_id=s1&resume=1&focus_event_id=%24e+1'
  );
  assert.equal(resume.buildOysterunResumeSetupPath('s1', null), '/app/session-setup?source_session_id=s1&resume=1');
});

test('the bar replaces the composer; texts; too-old Sessions cannot resume', () => {
  const bar = read('oysterun/OysterunReadOnlyChatBar.tsx');
  assert.ok(bar.includes("'This Session is stopped. You are reading its history; nothing is sent to the agent.'"));
  assert.ok(bar.includes("'This Session is stopped and too old to resume.'"));
  assert.match(bar, /\{!tooOld && \(/);
  // The Host decides (History rule); Chat pages hold only running Sessions.
  assert.match(bar, /const tooOld = resume\?\.in_history !== true;/);
  // Phone (final draft phone screen): a short "Stopped" so the Session name stays readable; the time is the tooltip.
  assert.match(bar, /const phone = useScreenSizeContext\(\) === ScreenSize\.Mobile;/);
  assert.match(bar, /title=\{phone \? label : undefined\}/);
  assert.match(bar, /\{phone \? 'Stopped' : label\}/);
  assert.doesNotMatch(bar, /getOysterunSessionDataSnapshot/);
  const facade = fs.readFileSync(path.resolve(here, '../../../../host-service/matrix-facade.mjs'), 'utf8');
  assert.match(facade, /stopped_session_resume: getStoppedSessionResume\(sessionId, storedBinding\)/);
  const view = read('app/features/room/RoomView.tsx');
  assert.match(view, /\{readOnlyStoppedSessionId && \(\s*<OysterunReadOnlyChatBar sessionId=\{readOnlyStoppedSessionId\} \/>/);
  assert.match(view, /\{canMessage && !readOnlyStoppedSessionId && p222ComposerMounted && \(/);
  assert.match(view, /\{!canMessage && !readOnlyStoppedSessionId && \(/);
});

test('menus: the Chat menu keeps Search/Website (N1 A); the message menu only reads (Q8 A)', () => {
  const header = read('app/features/room/RoomViewHeader.tsx');
  assert.match(header, /\{!readOnlyStoppedChat && routeCSessionProfilePath && \(/);
  assert.match(header, /\{!readOnlyStoppedChat && routeCLoopPath && \(/);
  assert.match(header, /\{routeCChatShell && !readOnlyStoppedChat && \(\s*<>\s*<Line[\s\S]*?handleRestartRouteCSession/);
  assert.match(header, /isOysterunCurrentChatReadOnly\(\) && <OysterunReadOnlyChatLabel room=\{room\} \/>/);
  const menu = read('app/features/room/message/MessageReferenceMenu.tsx');
  assert.match(menu, /\{!readOnly && pin\}/);
  assert.match(menu, /\{!readOnly && \(\s*<MenuItem[\s\S]*?Refer Message/);
  assert.match(read('app/features/room/message/Message.tsx'), /readOnly=\{isOysterunCurrentChatReadOnly\(\)\}/);
});

test('reading sends no read receipts and records no visit', () => {
  assert.match(
    read('app/utils/notifications.ts'),
    /if \(isOysterunCurrentChatReadOnly\(\) && getOysterunBootstrappedRoomId\(\) === roomId\) return;/
  );
  assert.match(read('app/features/room/RoomTimeline.tsx'), /if \(isOysterunCurrentChatReadOnly\(\)\) return;\s*const summary = getOysterunSessionDataSnapshot\(\);/);
});

// P421: the sidebar is the Session list; the Sessions page is gone.
test('Session list: a Stopped row opens its read-only Chat; every row has "..."', () => {
  const sidebar = read('oysterun/OysterunSessionSwitcher.tsx');
  const stopped = sidebar.slice(sidebar.indexOf('shownStoppedRows.map('));
  assert.match(stopped, /<SessionRow[\s\S]*?onSelect=\{selectRow\}/);
  const row = sidebar.slice(sidebar.indexOf('function SessionRow('), sidebar.indexOf('export function OysterunSessionShellProvider'));
  assert.match(row, /onClick=\{\(\) => onSelect\(row\)\}/);
  assert.match(row, /aria-label=\{`Session actions for \$\{title\}`\}/);
  assert.doesNotMatch(row, /row\.kind === 'running' \? onSelect/);
});

test('Resume keeps the message through Setup and the folder picker; a fresh live client', () => {
  const setup = read('oysterun/surfaces/sessions/SessionSetupSurface.tsx');
  assert.match(setup, /const resumeFocusEventId = \(resume && params\.get\('focus_event_id'\)\?\.trim\(\)\) \|\| '';/);
  assert.match(setup, /resumeFocusEventId \? `&focus_event_id=\$\{encodeURIComponent\(resumeFocusEventId\)\}` : ''/);
  assert.match(setup, /if \(resume\) \{\s*forgetOysterunMatrixBootstrapForSession\(result\.session_id\);/);
  // P463: the fresh client comes without a new document.
  assert.match(setup, /reopenOysterunSessionChat\(result\.session_id, chatPath\);/);
  const root = read('app/pages/client/ClientRoot.tsx');
  assert.match(root, /sourceBootstrap\?\.read_only !== true &&/);
});

test('Q10: a Session stopped elsewhere or from a sub-page turns read-only in place; a Chat-page stop still jumps', () => {
  const root = read('app/pages/client/ClientRoot.tsx');
  const effect = root.slice(root.indexOf('P398 (Owner Q10 a/b)'));
  // A read-only Chat skips the stop handling; P493 only looks there for a resume.
  assert.match(
    effect,
    /if \(isOysterunCurrentChatReadOnly\(\)\) \{[\s\S]*?recoverMatrixClient\('p493_read_only_session_resumed'\)[\s\S]*?return;\s*\}/
  );
  // Seen-running is kept per Session in a ref, so a reconnect (roomEntryReady) does not reset it (review 7).
  assert.match(effect, /const p398SeenRunningSessionRef = useRef<string \| null>\(null\);/);
  assert.match(effect, /if \(row\?\.kind === 'running'\) \{\s*p398SeenRunningSessionRef\.current = hostSessionId;\s*return;\s*\}/);
  assert.match(effect, /if \(p398SeenRunningSessionRef\.current !== hostSessionId\) return;\s*p398SeenRunningSessionRef\.current = null;/);
  // The Chat-page stop marker is one-shot (review 2): consumed by the stop it marks, forgotten on Resume/start.
  assert.match(effect, /if \(consumeOysterunSessionStopJump\(hostSessionId\)\) return;/);
  assert.doesNotMatch(root, /isOysterunSessionStopJump/);
  const client = read('oysterun/OysterunHostClient.ts');
  assert.match(client, /export function consumeOysterunSessionStopJump\(sessionId: string\): boolean \{\s*return sessionStopJumps\.delete\(sessionId\);/);
  assert.match(
    read('oysterun/surfaces/sessions/SessionSetupSurface.tsx'),
    /if \(resume\) \{[^}]*forgetOysterunSessionStopJump\(result\.session_id\);\s*\}/
  );
  // On one of its sub-pages (Profile, Loop, Explorer, file preview, Search) the
  // page returns to that Session's Chat, by the sidebar stop's page rule (Q10 b).
  assert.match(effect, /const page = classifyPostStopPage\(\{\s*stoppedSessionId: hostSessionId,\s*currentSessionId: hostSessionId,/);
  assert.match(
    effect,
    /if \(page === 'subpage'\) navigate\(getOysterunHostSessionChatPathForSession\(hostSessionId\)\);\s*recoverMatrixClient\('p398_open_session_stopped'\)/
  );
  assert.ok(
    root.indexOf('P398 (Owner Q10 a/b)') > root.indexOf('const roomEntryReady = Boolean('),
    'the effect follows its dependencies'
  );
  assert.match(read('oysterun/OysterunSessionSwitcher.tsx'), /if \(page === 'chat'\) markOysterunSessionStopJump\(stopped\);/);
});
