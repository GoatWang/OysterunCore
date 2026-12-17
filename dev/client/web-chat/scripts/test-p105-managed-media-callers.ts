import assert from 'node:assert/strict';

const calls: Array<{ url: string; method: string; body: BodyInit | null | undefined }> = [];
const fetchImpl = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
  const url = String(input);
  calls.push({ url, method: init.method ?? 'GET', body: init.body });
  if (url.includes('/_matrix/media/v3/upload')) {
    return Response.json({ content_uri: 'mxc://p105/runtime-upload' });
  }
  return new Response(new Blob(['p105-download'], { type: 'application/octet-stream' }));
};

Object.assign(globalThis, {
  fetch: async () => {
    throw new Error('P105 caller bypassed the managed transport');
  },
  window: {
    location: {
      href: 'https://h-abcdefghijklmnop.tunnel.oysterun.com/app/sessions',
      origin: 'https://h-abcdefghijklmnop.tunnel.oysterun.com',
    },
    fetch: async () => {
      throw new Error('P105 caller bypassed the managed transport through window.fetch');
    },
  },
  document: {
    visibilityState: 'visible',
    addEventListener() {},
    removeEventListener() {},
  },
  addEventListener() {},
  removeEventListener() {},
});
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    onLine: true,
    connection: { addEventListener() {}, removeEventListener() {} },
  },
});

const transport = await import('../../connectivity/managed-host-browser.mjs');
const matrix = await import('../src/app/utils/matrix.ts');
const managedConnection = transport.getManagedHostBrowserConnection();
managedConnection.fetch = fetchImpl;

await transport.managedRequest('/p105/request', { method: 'POST' });
assert.equal(calls.at(-1)?.url, '/p105/request');
assert.equal(calls.at(-1)?.method, 'POST');

const directUpload = new Blob(['direct-wrapper']);
await transport.managedBlobUpload('/p105/direct-upload', {
  method: 'POST',
  body: directUpload,
});
assert.equal(calls.at(-1)?.url, '/p105/direct-upload');
assert.equal(calls.at(-1)?.body, directUpload);

await transport.managedBlobDownload('/p105/direct-download');
assert.equal(calls.at(-1)?.url, '/p105/direct-download');
assert.equal(calls.at(-1)?.method, 'GET');

const mediaObject = await transport.managedMediaObjectUrl('/p105/object-url');
assert.equal(await mediaObject.blob.text(), 'p105-download');
assert.match(mediaObject.url, /^blob:/);
mediaObject.revoke();

const mx = {
  getHomeserverUrl: () => 'http://127.0.0.1:9475',
  getAccessToken: () => 'p105-access-token',
  cancelUpload: () => false,
};
let uploadedMxc = '';
let uploadError: unknown = null;
await matrix.uploadContent(
  mx as never,
  new Blob(['matrix-upload'], { type: 'image/png' }),
  {
    name: 'p105.png',
    onSuccess: (mxc: string) => {
      uploadedMxc = mxc;
    },
    onError: (error: unknown) => {
      uploadError = error;
    },
  } as never
);
assert.equal(uploadError, null);
assert.equal(uploadedMxc, 'mxc://p105/runtime-upload');
const matrixUpload = calls.find(({ url }) => url.includes('/_matrix/media/v3/upload'));
assert.ok(matrixUpload, 'Matrix upload runs through the managed upload wrapper');
assert.equal(matrixUpload.method, 'POST');
assert.ok(matrixUpload.body instanceof Blob);

const unsentUpload = await matrix.uploadUnsentContent(
  mx as never,
  new Blob(['matrix-unsent-upload'], { type: 'image/png' }),
  {
    name: 'p105-unsent.png',
    type: 'image/png',
    key: 'p105-unsent-key',
    signal: new AbortController().signal,
    onProgress: () => {},
  }
);
assert.equal(unsentUpload.content_uri, 'mxc://p105/runtime-upload');
const matrixUnsentUpload = calls.find(({ url }) => url.includes('oysterun_unsent=1'));
assert.ok(matrixUnsentUpload, 'Matrix unsent upload runs through the managed upload wrapper');
assert.equal(matrixUnsentUpload.method, 'POST');
assert.ok(matrixUnsentUpload.body instanceof Blob);

const downloaded = await matrix.downloadMedia(
  'http://127.0.0.1:9475/_matrix/media/v3/download/p105/file',
  'p105-access-token'
);
assert.equal(await downloaded.text(), 'p105-download');
assert.equal(calls.at(-1)?.method, 'GET');
assert.match(calls.at(-1)?.url ?? '', /\/_matrix\/media\/v3\/download\/p105\/file$/);

await managedConnection.close();
console.log('ok - P105 managed wrappers and Matrix media callers execute through one transport');
