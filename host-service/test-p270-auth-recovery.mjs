// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const root = process.env.P270_SOURCE_ROOT || resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
const ts = require(resolve(root, 'dev/client/web-chat/node_modules/typescript/lib/typescript.js'));
const { isTrustedManagedCloudApiOrigin } = await import(
  new URL('../dev/client/connectivity/managed-host-browser.mjs', import.meta.url)
);
const bootstrap = readFileSync(
  resolve(root, 'dev/client/web-chat/capacitor-bootstrap/index.html'),
  'utf8'
);
const auth = readFileSync(
  resolve(root, 'dev/client/web-chat/src/oysterun/OysterunHostAuthBoundary.tsx'),
  'utf8'
);

test('P270 native restore remains bounded to the bootstrap and one-time handoff', () => {
  assert.match(bootstrap, /restoreSavedDashboardSession/);
  assert.match(bootstrap, /temporarily_unavailable/);
  assert.match(bootstrap, /bridge_unavailable/);
  assert.match(bootstrap, /unexpected_error/);
  assert.match(bootstrap, /item_not_found/);
  assert.match(bootstrap, /logOutFromSavedRestoreCheck/);
  assert.match(bootstrap, /oysterun_app_handoff/);
  assert.doesNotMatch(bootstrap, /oysterun_token=/);
});

test('P270 retained source guards and runtime proof: only trusted Cloud login and Managed Web revocation exit may navigate', () => {
  assert.match(auth, /fetch\('\/auth\/login'/);
  assert.match(auth, /credentials: 'same-origin'/);
  // Strict navigation inventory: ONLY the P827 Cloud account-login redirect and the narrowly scoped
  // P849/Case-1 Managed Web revocation exit to trusted Cloud My Hosts (/account/status).
  // Password login, native Capacitor restore, and regular auth expiry/recovery NEVER reload/redirect.
  assert.doesNotMatch(auth, /window\.location\.reload\s*\(/);
  assert.deepEqual(
    auth.match(/window\.location\.(?:assign|replace)\([^)]*\)/g) || [],
    [
      'window.location.replace(targetUrl)',
      'window.location.assign(payload.login_url)',
    ]
  );

  // Extract and execute the real redirect helper + expireOysterunHostSession to prove actual
  // redirect / no-redirect behavior across Managed Web, Direct/Local, Capacitor, and regular expiry.
  const ast = ts.createSourceFile('OysterunHostAuthBoundary.tsx', auth, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const decl = (name) => {
    for (const stmt of ast.statements) {
      if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === name) {
        return stmt.getText(ast).replace(/^export\s+/, '');
      }
      if (ts.isVariableStatement(stmt)) {
        const hit = stmt.declarationList.declarations.find((d) => ts.isIdentifier(d.name) && d.name.text === name);
        if (hit) return stmt.getText(ast).replace(/^export\s+/, '');
      }
    }
    throw new Error(`Missing declaration ${name}`);
  };

  // Confirm window.location.replace(targetUrl) lives exclusively inside redirectManagedWebToTrustedMyHostsAfterRevocation.
  const redirectFnSrc = decl('redirectManagedWebToTrustedMyHostsAfterRevocation');
  assert.match(redirectFnSrc, /if \(isOysterunCapacitorAppRuntime\(\)\) return false;/);
  assert.match(redirectFnSrc, /window\.location\.replace\(targetUrl\)/);

  const runAuthHarness = ({ locationHref, isCapacitor = false, configuredCloudApiUrl = '', token = 'tok-1' }) => {
    const navCalls = [];
    const expiredCalls = [];
    const capRedirectCalls = [];
    let feedStopped = 0;
    let transportClosed = 0;
    const storage = new Map(token ? [['oysterun_token', token]] : []);
    const ctx = {
      URL,
      URLSearchParams,
      document: {
        getElementById: (id) =>
          id === 'host-cloud-api-url-json' && configuredCloudApiUrl
            ? { textContent: JSON.stringify(configuredCloudApiUrl) }
            : null,
      },
      window: {
        location: {
          href: locationHref,
          replace: (url) => navCalls.push(['replace', url]),
          assign: (url) => navCalls.push(['assign', url]),
          reload: () => navCalls.push(['reload']),
        },
        localStorage: {
          getItem: (k) => (storage.has(k) ? storage.get(k) : null),
          setItem: (k, v) => storage.set(k, String(v)),
          removeItem: (k) => storage.delete(k),
        },
      },
      isOysterunCapacitorAppRuntime: () => isCapacitor,
      redirectToOysterunCapacitorBootstrapAfterLogout: (opts) => {
        capRedirectCalls.push(opts || null);
        return isCapacitor;
      },
      setOysterunHostSignedIn: (signedIn) => {
        if (!signedIn) feedStopped += 1;
      },
      isTrustedManagedCloudApiOrigin,
      closeManagedHostBrowserConnection: () => {
        transportClosed += 1;
        return Promise.resolve();
      },
      setHostSignInExpiredMark: () => {},
      storedToken: () => storage.get('oysterun_token') || '',
      showExpiredOysterunHostSignIn: (reason, code) => expiredCalls.push({ reason, code }),
    };
    const snippet = [
      'let hostSignInCheck = null;',
      decl('HOST_SESSION_ACCOUNT_SUSPENDED_NOTICE_COPY'),
      decl('DEFAULT_MANAGED_TUNNEL_DOMAIN'),
      decl('DEFAULT_TRUSTED_CLOUD_API_ORIGIN'),
      decl('isTrustedManagedCloudOrigin'),
      decl('isManagedWebBrowserHostname'),
      decl('readTrustedHostDocumentJsonString'),
      decl('resolveTrustedWebMyHostsExitUrl'),
      decl('redirectManagedWebToTrustedMyHostsAfterRevocation'),
      decl('hostAuthBoundarySessionEpoch'),
      decl('bumpHostAuthBoundarySessionEpoch'),
      decl('stopHostFeedsAndTransportForRevocation'),
      decl('expireOysterunHostSession'),
      'globalThis.expireOysterunHostSession = expireOysterunHostSession;',
    ].join('\n');
    vm.runInNewContext(
      ts.transpileModule(snippet, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText,
      ctx
    );
    return {
      expire: ctx.expireOysterunHostSession,
      navCalls,
      expiredCalls,
      capRedirectCalls,
      getFeedStopped: () => feedStopped,
      getTransportClosed: () => transportClosed,
    };
  };

  // 1. Regular auth expiry on Managed Web -> NO window.location redirect/reload!
  const regularManaged = runAuthHarness({ locationHref: 'https://h-p270test00000001.tunnel.oysterun.com/app/sessions' });
  regularManaged.expire(undefined);
  assert.deepEqual(regularManaged.navCalls, [], 'Regular expiry must never call window.location.assign/replace/reload');
  assert.equal(regularManaged.expiredCalls.length, 1);

  // 2. Direct/local (localhost & LAN) remote_revoked -> NO window.location redirect/reload!
  const localHost = runAuthHarness({ locationHref: 'http://127.0.0.1:8802/app/sessions' });
  localHost.expire('remote_revoked', 'connectivity_credential_revoked');
  assert.deepEqual(localHost.navCalls, [], 'Direct/localhost must never redirect off-origin');
  assert.equal(localHost.expiredCalls.length, 1);

  // 3. Native Capacitor runtime -> hands off to Capacitor bootstrap, NEVER calls window.location.replace(My Hosts)!
  const capApp = runAuthHarness({
    locationHref: 'https://h-p270test00000001.tunnel.oysterun.com/app/sessions',
    isCapacitor: true,
  });
  capApp.expire('remote_revoked', 'connectivity_credential_revoked');
  assert.deepEqual(capApp.navCalls, [], 'Native Capacitor App must use bootstrap handoff, not web window.location.replace');
  assert.equal(capApp.capRedirectCalls.length, 1);
  assert.equal(capApp.getFeedStopped(), 1);
  assert.equal(capApp.getTransportClosed(), 1);

  // 4. Untrusted Cloud origins (external, tenant tunnel, --sites) on Managed Web -> NO redirect!
  for (const deniedOrigin of [
    'https://evil.example',
    'https://h-attacker00000001.tunnel.oysterun.com',
    'https://evil--sites.tunnel.oysterun.com',
    'https://custom.tunnel.oysterun.com',
  ]) {
    const untrustedCloud = runAuthHarness({
      locationHref: 'https://h-p270test00000001.tunnel.oysterun.com/app/sessions',
      configuredCloudApiUrl: deniedOrigin,
    });
    untrustedCloud.expire('remote_revoked', 'connectivity_credential_revoked');
    assert.deepEqual(untrustedCloud.navCalls, [], `Untrusted Cloud origin ${deniedOrigin} must never be redirected to`);
    assert.equal(untrustedCloud.expiredCalls.length, 1);
  }

  // 5. Plain Managed Web remote_revoked -> stops feeds/transport and redirects ONLY to trusted Cloud /account/status!
  const managedWeb = runAuthHarness({ locationHref: 'https://h-p270test00000001.tunnel.oysterun.com/app/sessions' });
  managedWeb.expire('remote_revoked', 'connectivity_credential_revoked');
  assert.deepEqual(managedWeb.navCalls, [['replace', 'https://api.oysterun.com/account/status']]);
  assert.equal(managedWeb.getFeedStopped(), 1);
  assert.equal(managedWeb.getTransportClosed(), 1);
});
