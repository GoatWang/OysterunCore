// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { createWebRtcHostRequestDispatcher } from './connectivity/webrtc-host-dispatcher.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const auth = readFileSync(
  join(root, 'dev/client/web-chat/src/oysterun/OysterunHostAuthBoundary.tsx'),
  'utf8'
);
const transport = readFileSync(
  join(root, 'dev/client/connectivity/managed-host-browser.mjs'),
  'utf8'
);

test('P900 React login waits for Managed connection authentication renewal', () => {
  assert.match(auth, /refreshManagedHostAuthentication/);
  assert.match(auth, /localStorage\.setItem\('oysterun_token',[^]*await refreshManagedHostAuthentication\(\)/);
});

test('P900 Managed transport still owns bounded authentication renewal', () => {
  assert.match(
    transport,
    /await connection\.restartWebRtc\("dashboard_login", \{ initiator: "browser" \}\)/
  );
});

test('P900 Host dispatcher pins authorization to the refreshed connection', async () => {
  const dispatch = (bound) =>
    createWebRtcHostRequestDispatcher({
      loopbackOrigin: 'http://127.0.0.1:12900',
      authenticatedHostOrigin: 'https://h-p900.tunnel.oysterun.com',
      connectionAuthHeaders: { Authorization: `Bearer ${bound}` },
      fetchImpl: async (_url, init) =>
        new Response(
          JSON.stringify({ authenticated: init.headers.get('authorization') === 'Bearer fresh' }),
          {
            status: init.headers.get('authorization') === 'Bearer fresh' ? 200 : 401,
            headers: { 'Content-Type': 'application/json' },
          }
        ),
    });
  const request = {
    method: 'GET',
    path: '/dev/preferences',
    headers: { Authorization: 'Bearer fresh' },
  };
  assert.equal((await dispatch('old')(request, { requestId: 'p900-old' })).status, 401);
  assert.equal((await dispatch('fresh')(request, { requestId: 'p900-new' })).status, 200);
});
