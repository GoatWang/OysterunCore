// P793 (Owner 2026-12-10 "both A"): signing in again with two tabs of the site open no longer shows a stray pink
// "Authentication required". (1) a page with no stored sign-in recognises the Host's restart-recovery expiry;
// (2) an expired page leaves before its address changes, and the Sessions entry shows nothing after it left;
// (3) a request refused for an earlier sign-in while the current one is valid is retried, never shown;
// (4) signed out, the Session list feed and the unread reads stop asking the Host, and start again after sign-in;
// (5) tabs follow each other's sign-out and sign-in. Real functions from the source, run with fakes.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const read = (path) => readFileSync(new URL(`../src/oysterun/${path}`, import.meta.url), 'utf8');
const boundarySource = read('OysterunHostAuthBoundary.tsx');
const clientSource = read('OysterunHostClient.ts');
const sessionsSource = read('surfaces/sessions/SessionsSurface.tsx');
const preferencesSource = read('surfaces/settings/HostPreferencesSurface.tsx');
const boundaryAst = ts.createSourceFile('auth.tsx', boundarySource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const fn = (name) => {
  const node = boundaryAst.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === name);
  assert.ok(node, name);
  return node.getText(boundaryAst).replace(/^export /, '');
};
const varDecl = (name) => {
  const node = boundaryAst.statements.find(
    (n) =>
      ts.isVariableStatement(n) &&
      n.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name)
  );
  assert.ok(node, name);
  return node.getText(boundaryAst).replace(/^export /, '');
};
const revocationHelpers = () =>
  `${varDecl('OYSTERUN_REMOTE_REVOCATION_ERROR_CODES')}\n${fn('extractRemoteRevocationCode')}`;
const run = (code, ctx) => {
  const plain = code.replace(/^export /gm, '');
  vm.runInNewContext(ts.transpileModule(plain, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText, ctx);
  return ctx;
};

test('1: no stored sign-in left + the Host says the restart recovery expired = signed out', () => {
  const ctx = run(`${revocationHelpers()}\n${fn('decideOysterunDashboardAuthentication')}\nglobalThis.decide = decideOysterunDashboardAuthentication;`, {});
  const expired = { error: 'Dashboard sign-in recovery expired after Host restart', code: 'dashboard_restart_recovery_expired' };
  const decide = (sentToken, currentToken) =>
    ctx.decide({ sentToken, currentToken, responseStatus: 401, responseOk: false, payload: expired });
  assert.deepEqual({ ...decide('', '') }, { status: 'really_expired', reason: 'restart_recovery_expired' });
  assert.deepEqual({ ...decide('old', 'old') }, { status: 'really_expired', reason: 'restart_recovery_expired' });
  assert.equal(decide('old', 'new').status, 'unknown', 'an answer about an earlier sign-in never ends a new one');
  assert.equal(decide('', 'new').status, 'unknown');
});

test('2: an expired page leaves first, then its address changes; the Sessions entry stays quiet after it left', () => {
  const calls = [];
  const window = {
    location: { pathname: '/app/sessions/chat-a/chat', search: '?x=1' },
    sessionStorage: { setItem: (key, value) => calls.push(['session', key, value]) },
    history: { replaceState: (_state, _title, url) => calls.push(['replace', url]) },
    dispatchEvent: (event) => calls.push(['event', event.type]),
  };
  const ctx = run(`${fn('showExpiredOysterunHostSignIn')}\nglobalThis.show = showExpiredOysterunHostSignIn;`, {
    window,
    OYSTERUN_UTILITY_LOGIN_NOTICE_STORAGE_KEY: 'notice',
    HOST_EXPIRED_LOGIN_RETURN_STORAGE_KEY: 'return',
    OYSTERUN_HOST_SESSION_EXPIRED_EVENT: 'oysterun-host-session-expired',
    CustomEvent: class { constructor(type) { this.type = type; } },
    PopStateEvent: class { constructor(type) { this.type = type; } },
  });
  ctx.show();
  const order = calls.filter(([kind]) => kind !== 'session').map((call) => call.join(':'));
  assert.deepEqual(order, ['event:oysterun-host-session-expired', 'replace:/app/sessions', 'event:popstate']);
  assert.ok(calls.some(([kind, key, value]) => kind === 'session' && key === 'return' && value === '/app/sessions/chat-a/chat?x=1'));

  const catchBlock = sessionsSource.slice(sessionsSource.indexOf('} catch (reason) {'), sessionsSource.indexOf('return false;', sessionsSource.indexOf('} catch (reason) {')));
  assert.ok(catchBlock.indexOf('if (!mountedRef.current) return true;') > 0);
  assert.ok(catchBlock.indexOf('if (!mountedRef.current) return true;') < catchBlock.indexOf('showOysterunShellNotice('), 'checked before the notice');
  assert.match(sessionsSource, /return \(\) => \{\s*mountedRef\.current = false;\s*\};/);
});

function classifier({ token, statusAnswer, changeTokenDuringCheck = null }) {
  let current = token;
  const asked = [];
  const ctx = run(
    `let hostSignInCheck = null;\n${revocationHelpers()}\n${fn('decideOysterunDashboardAuthentication')}\n${fn('askSharedHostSignInDecision')}\n` +
      `${fn('askHostSignInDecision')}\n${fn('classifyOysterunHostRequestAuthRejection')}\n` +
      'globalThis.classify = classifyOysterunHostRequestAuthRejection;',
    {
      storedToken: () => current,
      authHeaders: () => ({}),
      isOysterunHostAuthRejection: (error) => [401, 403].includes(error?.status),
      fetchAuthenticationStatus: async () => {
        asked.push(current);
        if (changeTokenDuringCheck !== null) current = changeTokenDuringCheck;
        if (statusAnswer === 'throw') throw new Error('offline');
        const [status, body] = statusAnswer;
        return { ok: status === 200, status, json: async () => body };
      },
    }
  );
  return { classify: ctx.classify, asked };
}

test('3: refused with an earlier sign-in while the current one is valid = stale (retry, no notice)', async () => {
  const refused = { status: 401, message: 'Authentication required' };
  assert.equal(await classifier({ token: 'new', statusAnswer: [200, {}] }).classify(refused), 'stale_sign_in');
  assert.equal(
    await classifier({ token: 'old', statusAnswer: [401, { error: 'Authentication required' }] }).classify(refused),
    'signed_out'
  );
  assert.equal(
    await classifier({ token: 'old', statusAnswer: [401, { error: 'Authentication required' }], changeTokenDuringCheck: 'new' })
      .classify(refused),
    'stale_sign_in',
    'another tab signed in during the check'
  );
  assert.equal(await classifier({ token: 'old', statusAnswer: [502, {}] }).classify(refused), 'other');
  assert.equal(await classifier({ token: 'old', statusAnswer: 'throw' }).classify(refused), 'other');
  const notAuth = classifier({ token: 'old', statusAnswer: [200, {}] });
  assert.equal(await notAuth.classify({ status: 500 }), 'other');
  assert.deepEqual(notAuth.asked, [], 'a non-auth failure asks nothing');
  // The two pages that showed it: the Sessions entry retries once, Host Preferences resends once.
  assert.match(sessionsSource, /if \(authOutcome === 'stale_sign_in'\) return retryStaleSignIn \? read\(false\) : false;/);
  assert.match(preferencesSource, /if \(outcome === 'stale_sign_in'\) return requestHostSurface<T>\(path, init\)\.catch\(signOutOnAuthRejection\);/);
});

test('4: signed out, the Session list feed closes and stays closed; the reads ask nothing; signed in, both start', async () => {
  const { createHostNotificationFeedController } = await import('../../web/src/host-notification-feed.mjs');
  const sockets = [];
  class FakeSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 3;
    constructor(url) { this.url = url; this.readyState = 0; sockets.push(this); }
    close() { this.readyState = 3; this.onclose?.({ code: 1000 }); }
    send() {}
  }
  const feed = createHostNotificationFeedController({
    pathname: '/sessions/collection/stream',
    payloadType: 'sessions.collection.changed',
    onPayload: () => {},
    getToken: () => 'token',
    WebSocketCtor: FakeSocket,
    getLocation: () => ({ protocol: 'https:', host: 'h.test' }),
    setTimeoutImpl: () => 0,
    clearTimeoutImpl: () => {},
  });
  // The client's switch, taken from the source, with this feed and a counting Session data store.
  const switchCode = clientSource.slice(clientSource.indexOf('let oysterunHostSignedOut = false;'), clientSource.indexOf('// P654: coming back to the page checks'));
  const readsStart = clientSource.indexOf('export async function refreshOysterunSessionMetadata');
  const readsCode = clientSource.slice(readsStart, clientSource.indexOf('export function invalidateOysterunSessionDecoration'));
  const reconcileCode = clientSource.slice(clientSource.indexOf('export async function reconcileOysterunSessionCollection'), readsStart);
  const resumeCode = clientSource.slice(clientSource.indexOf('const resumeOysterunSessionCollectionFeed'), clientSource.indexOf('};', clientSource.indexOf('const resumeOysterunSessionCollectionFeed')) + 2);
  const hostReads = [];
  const snapshot = { core_status: 'ready', decoration_status: 'ready', generation: 1 };
  const ctx = run(
    `${switchCode}\n${resumeCode}\n${reconcileCode}\n${readsCode}\nlet metadataReadAt = -Infinity; let decorationReadAt = -Infinity;\n` +
      'globalThis.api = { setOysterunHostSignedIn, isOysterunHostSignedOut, resumeOysterunSessionCollectionFeed, ' +
      'reconcileOysterunSessionCollection, refreshOysterunSessionMetadata, refreshOysterunSessionDecoration };',
    {
      oysterunSessionCollectionFeed: feed,
      document: { visibilityState: 'visible' },
      performance: { now: () => 0 },
      ensureOysterunSessionDataScope: () => {},
      reuseSessionRead: () => false,
      oysterunSessionDataView: (value) => value,
      oysterunSessionDataController: {
        getSnapshot: () => snapshot,
        refreshMetadata: async () => { hostReads.push('metadata'); return snapshot; },
        refreshDecoration: async () => { hostReads.push('decoration'); return snapshot; },
        reconcileCollection: async () => { hostReads.push('reconcile'); return snapshot; },
      },
    }
  );
  const api = ctx.api;
  feed.connect();
  assert.equal(sockets.length, 1);
  api.setOysterunHostSignedIn(false);
  assert.equal(api.isOysterunHostSignedOut(), true);
  assert.equal(feed.status().enabled, false);
  feed.handleManagedHostStatus({ managed_host_unavailable: false });
  api.resumeOysterunSessionCollectionFeed();
  assert.equal(sockets.length, 1, 'no new socket while signed out (Managed status, tab visible)');
  await api.refreshOysterunSessionDecoration();
  await api.refreshOysterunSessionMetadata(true);
  await api.reconcileOysterunSessionCollection();
  assert.deepEqual(hostReads, [], 'the unread icon and Sessions reads ask nothing');
  api.setOysterunHostSignedIn(true);
  assert.equal(feed.status().enabled, true);
  assert.equal(sockets.length, 2, 'the feed opens again at once');
  await api.refreshOysterunSessionDecoration();
  assert.deepEqual(hostReads, ['metadata', 'decoration']);
  // The sign-in boundary drives it from its own state.
  assert.match(boundarySource, /if \(state !== 'checking'\) setOysterunHostSignedIn\(state === 'authenticated'\);/);
});

test('5: another tab signing out shows the login here at once; another tab signing in brings this tab back', async () => {
  const handlerStart = boundarySource.indexOf('const onSignInChangedInAnotherTab');
  const handlerCode = boundarySource.slice(handlerStart, boundarySource.indexOf("window.addEventListener('storage', onSignInChangedInAnotherTab);"));
  assert.ok(handlerStart > 0);
  const make = ({ token, state, expiredMark = false, app = false }) => {
    const calls = [];
    const localStorage = {};
    const notices = {};
    const ctx = run(`${handlerCode}\nglobalThis.handler = onSignInChangedInAnotherTab;`, {
      window: { localStorage, sessionStorage: { setItem: (key, value) => { notices[key] = value; } } },
      storedToken: () => token,
      stateRef: { current: state },
      check: () => calls.push('check'),
      refreshManagedHostAuthentication: async () => { calls.push('webrtc'); },
      returnToPageAfterExpiredSignIn: () => calls.push('return'),
      enterExpiredSignIn: () => calls.push('login'),
      isOysterunCapacitorAppRuntime: () => app,
      hasHostSignInExpiredMark: () => expiredMark,
      OYSTERUN_UTILITY_LOGIN_NOTICE_STORAGE_KEY: 'notice',
    });
    return { fire: (key = 'oysterun_token', area = localStorage) => ctx.handler({ key, storageArea: area }), calls, notices };
  };
  let tab = make({ token: '', state: 'authenticated' });
  tab.fire();
  assert.deepEqual(tab.calls, ['login'], 'Logout in another tab: login here, no expiry notice');
  assert.deepEqual(tab.notices, {});
  tab = make({ token: '', state: 'authenticated', expiredMark: true });
  tab.fire(null);
  assert.deepEqual(tab.calls, ['login']);
  assert.equal(tab.notices.notice, 'expired', 'expired in another tab: the expired-login notice');
  tab = make({ token: 'new', state: 'unauthenticated' });
  tab.fire();
  await new Promise((done) => setTimeout(done, 0));
  assert.deepEqual(tab.calls, ['webrtc', 'return', 'check'],
    'signed in in another tab: the WebRTC connection is replaced, the page returns, then this tab checks and comes back');
  for (const [label, options, key] of [
    ['already on the login', { token: '', state: 'unauthenticated' }, 'oysterun_token'],
    ['still signed in here', { token: 'new', state: 'authenticated' }, 'oysterun_token'],
    ['another key', { token: '', state: 'authenticated' }, 'other_key'],
    ['the App', { token: '', state: 'authenticated', app: true }, 'oysterun_token'],
  ]) {
    tab = make(options);
    tab.fire(key);
    assert.deepEqual(tab.calls, [], label);
  }
  tab = make({ token: '', state: 'authenticated' });
  tab.fire('oysterun_token', {});
  assert.deepEqual(tab.calls, [], 'sessionStorage events are not sign-in changes');
  // The same page stays (no address change), so the Chat and its draft come back after the other tab signs in.
  assert.doesNotMatch(handlerCode, /replaceState|popstate/);
});

test('5: Mail in another tab: no queued error after a sign-out elsewhere; a stale refusal is resent once', () => {
  const mail = read('surfaces/mail/MailSurface.tsx');
  assert.match(mail, /notice: \(message: string, error = false, durationMs\?: number\) => \{\s*if \(error && isOysterunHostSignedOut\(\)\) return;\s*showOysterunShellNotice\(message, \{ error, durationMs \}\);/);
  assert.match(mail, /if \(\(await classifyOysterunHostRequestAuthRejection\(reason\)\) === 'stale_sign_in'\) \{\s*return requestOysterunSessionSurface<T>\(path, init\);/);
  assert.match(mail, /request: requestMail,/);
});
