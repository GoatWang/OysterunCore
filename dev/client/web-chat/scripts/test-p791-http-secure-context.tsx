import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRouteCDraftUploads } from '../src/app/features/room/routeCDraftUploads';
import { sha256Hex, sha256HexSync } from '../../connectivity/sha256.mjs';
import { createConnectivityRandomId } from '../../connectivity/random-id.mjs';

// P791 (Owner 2026-12-10 A): simulate non-secure HTTP origin (no crypto.randomUUID, no crypto.subtle)
// and verify draft upload queueing, SHA-256 fallback, search client ID, and notification handling.

const webRoot = resolve(import.meta.dirname, '..');

// 1. Simulate insecure HTTP crypto object (only getRandomValues present, no randomUUID or subtle).
const realCrypto = globalThis.crypto;
const insecureCrypto = {
  getRandomValues: (arr: ArrayBufferView) => realCrypto.getRandomValues(arr),
  randomUUID: undefined,
  subtle: undefined,
};
Object.defineProperty(globalThis, 'crypto', {
  configurable: true,
  value: insecureCrypto,
});
(globalThis as unknown as { document?: unknown }).document = { visibilityState: 'visible' };
(globalThis as unknown as { window?: unknown }).window = {
  crypto: insecureCrypto,
  navigator: { onLine: true },
  isSecureContext: false,
};

try {
  // 1a. createConnectivityRandomId produces valid UUIDv4 without randomUUID.
  const id1 = createConnectivityRandomId();
  const id2 = createConnectivityRandomId();
  assert.match(id1, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(id1, id2);

  // 1b. createRouteCDraftUploads with default newKey queues and completes upload without randomUUID.
  const uploads = createRouteCDraftUploads<{ mxc: string }>();
  const file = new Blob(['p791-image-bytes'], { type: 'image/png' });
  let uploadKey = '';
  uploads.start(
    file,
    {
      total: file.size,
      upload: async (key, _signal, onProgress) => {
        uploadKey = key;
        onProgress({ loaded: file.size, total: file.size });
        return { mxc: 'mxc://oysterun.local/p791-ok' };
      },
      remove: async () => {},
    },
    'p791-queue'
  );
  await new Promise((r) => setTimeout(r, 20));
  assert.match(
    uploadKey,
    /^oysterun-unsent-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  );
  const state = uploads.get(file);
  assert.deepEqual(state, { status: 'uploaded', result: { mxc: 'mxc://oysterun.local/p791-ok' } });

  // 1c. sha256Hex works without crypto.subtle and matches sha256HexSync.
  const hex = await sha256Hex('oysterun-apns-token-sample');
  assert.equal(hex, sha256HexSync('oysterun-apns-token-sample'));
  assert.match(hex, /^[0-9a-f]{64}$/);
  const emptyHex = await sha256Hex('');
  assert.equal(emptyHex, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');

  // 1d. Source wiring checks: full-text search, notification runtime, HostClient, and HTTP notices.
  const searchSrc = readFileSync(
    resolve(webRoot, 'src/oysterun/surfaces/search/OysterunMessageSearch.tsx'),
    'utf8'
  );
  assert.ok(searchSrc.includes('createConnectivityRandomId()'));
  assert.equal(searchSrc.includes('randomUUID'), false);

  const notifSrc = readFileSync(
    resolve(webRoot, 'src/oysterun/OysterunNotificationRuntime.ts'),
    'utf8'
  );
  assert.ok(notifSrc.includes('sha256Hex('));
  assert.equal(notifSrc.includes('crypto.subtle'), false);

  const hostClientSrc = readFileSync(
    resolve(webRoot, 'src/oysterun/OysterunHostClient.ts'),
    'utf8'
  );
  assert.equal(hostClientSrc.includes('crypto.subtle'), false);
  assert.equal(hostClientSrc.includes('crypto?.subtle'), false);

  const hostPrefsSrc = readFileSync(
    resolve(webRoot, 'src/oysterun/surfaces/settings/HostPreferencesSurface.tsx'),
    'utf8'
  );
  assert.ok(hostPrefsSrc.includes('Browser notifications require an HTTPS address. Open ${managedEndpoint} instead.'));

  const statusSrc = readFileSync(
    resolve(webRoot, 'src/oysterun/surfaces/SessionSurfaceStatus.tsx'),
    'utf8'
  );
  assert.ok(statusSrc.includes('window.isSecureContext === false'));
  assert.ok(statusSrc.includes('Browser notifications require an HTTPS address. Open ${managedOrigin} instead.'));

  console.log('PASS P791 web-chat insecure-HTTP secure-context API tests');
} finally {
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: realCrypto,
  });
}
