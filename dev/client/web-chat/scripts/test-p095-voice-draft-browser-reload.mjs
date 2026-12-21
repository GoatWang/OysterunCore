#!/usr/bin/env node
import '../../../../host-service/production-isolation-test-guard.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, webkit } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webChatRoot = path.resolve(__dirname, '..');
const storeEntry = path.join(webChatRoot, 'src/oysterun/OysterunVoiceDraftStore.ts');

// Bundle the REAL production OysterunVoiceDraftStore.ts for browser execution.
// Only @capacitor/core (web platform=false), native voice reader (unused on web),
// and sha256OysterunBlob (real WebCrypto SHA-256 over blob.arrayBuffer()) are shimmed.
async function bundleProductionStore() {
  const result = await build({
    stdin: {
      contents: `export * from ${JSON.stringify(storeEntry)};`,
      resolveDir: webChatRoot,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
    plugins: [
      {
        name: 'voice-draft-browser-shims',
        setup(b) {
          b.onResolve({ filter: /^@capacitor\/core$/ }, () => ({
            path: 'capacitor-shim',
            namespace: 'shim',
          }));
          b.onResolve({ filter: /^\.\/OysterunVoiceInput$/ }, () => ({
            path: 'voice-input-shim',
            namespace: 'shim',
          }));
          b.onResolve({ filter: /^\.\/OysterunHostClient$/ }, () => ({
            path: 'host-client-shim',
            namespace: 'shim',
          }));
          b.onLoad({ filter: /^capacitor-shim$/, namespace: 'shim' }, () => ({
            contents: `
              export const Capacitor = { isNativePlatform: () => false };
              export const registerPlugin = () => ({});
            `,
            loader: 'js',
          }));
          b.onLoad({ filter: /^voice-input-shim$/, namespace: 'shim' }, () => ({
            contents: `
              export function readOysterunNativeVoiceRecording() {
                throw new Error('Native reads must not run in browser web tests');
              }
            `,
            loader: 'js',
          }));
          b.onLoad({ filter: /^host-client-shim$/, namespace: 'shim' }, () => ({
            contents: `
              export async function sha256OysterunBlob(blob) {
                const buf = await blob.arrayBuffer();
                const digest = await crypto.subtle.digest('SHA-256', buf);
                return Array.from(new Uint8Array(digest))
                  .map((b) => b.toString(16).padStart(2, '0'))
                  .join('');
              }
            `,
            loader: 'js',
          }));
        },
      },
    ],
  });
  return result.outputFiles[0].text;
}

// Deterministic 138,284-byte WAV payload (matching the real Safari c-04 voice draft size).
const SAMPLE_SIZE = 138284;
function createSampleWavBytes() {
  const buf = new Uint8Array(SAMPLE_SIZE);
  const header = [
    0x52, 0x49, 0x46, 0x46, // RIFF
    0x24, 0x1c, 0x02, 0x00, // chunk size
    0x57, 0x41, 0x56, 0x45, // WAVE
    0x66, 0x6d, 0x74, 0x20, // fmt
    0x10, 0x00, 0x00, 0x00, // subchunk1 size 16
    0x01, 0x00, 0x01, 0x00, // PCM mono
    0x80, 0x3e, 0x00, 0x00, // 16000 Hz
    0x00, 0x7d, 0x00, 0x00, // byte rate
    0x02, 0x00, 0x10, 0x00, // block align, 16-bit
    0x64, 0x61, 0x74, 0x61, // data
    0x00, 0x1c, 0x02, 0x00, // data size
  ];
  buf.set(header, 0);
  for (let i = header.length; i < buf.length; i += 1) {
    buf[i] = (i * 37 + 13) & 0xff;
  }
  return buf;
}

const sampleBytes = createSampleWavBytes();
const expectedSha256 = createHash('sha256').update(sampleBytes).digest('hex');
const sampleBase64 = Buffer.from(sampleBytes).toString('base64');

const bundledStoreJs = await bundleProductionStore();

const harnessHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Oysterun VoiceDraftStore Browser Regression</title></head>
<body>
<script type="module">
import * as storeMod from '/store.js';

function base64ToUint8Array(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256Uint8(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function readBlobWithAllApis(blob) {
  const ab = await blob.arrayBuffer();
  const abBytes = new Uint8Array(ab);
  const abHash = await sha256Uint8(abBytes);

  const respBuf = await new Response(blob).arrayBuffer();
  const respHash = await sha256Uint8(new Uint8Array(respBuf));

  const frBuf = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('FileReader failed'));
    reader.readAsArrayBuffer(blob);
  });
  const frHash = await sha256Uint8(new Uint8Array(frBuf));

  return {
    size: blob.size,
    type: blob.type,
    abLen: abBytes.byteLength,
    abHash,
    respLen: respBuf.byteLength,
    respHash,
    frLen: frBuf.byteLength,
    frHash,
  };
}

async function openDb(name) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name, 1);
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains('segments')) {
        open.result.createObjectStore('segments', { keyPath: 'captureId' });
      }
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

async function inspectRawIdbRow(captureId, dbName = 'oysterun_voice_drafts_v1') {
  const db = await openDb(dbName);
  try {
    const row = await new Promise((resolve, reject) => {
      const tx = db.transaction('segments', 'readonly');
      const req = tx.objectStore('segments').get(captureId);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (!row) return null;
    return {
      keys: Object.keys(row).sort(),
      state: row.state,
      generation: row.generation,
      hasAudioProp: Object.prototype.hasOwnProperty.call(row, 'audio') && row.audio !== undefined,
      audioIsBlob: row.audio instanceof Blob,
      hasAudioBytesProp: Object.prototype.hasOwnProperty.call(row, 'audioBytes') && row.audioBytes !== undefined,
      audioBytesLen: row.audioBytes ? row.audioBytes.byteLength : null,
    };
  } finally {
    db.close();
  }
}

async function seedLegacyBlobRow(metadata, sampleB64, dbName = 'oysterun_voice_drafts_v1') {
  const bytes = base64ToUint8Array(sampleB64);
  const legacyRow = {
    ...metadata,
    audio: new Blob([bytes], { type: metadata.mimeType }),
  };
  const db = await openDb(dbName);
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction('segments', 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('seed abort'));
      tx.onerror = () => reject(tx.error);
      tx.objectStore('segments').put(legacyRow);
    });
  } finally {
    db.close();
  }
}

// Reproduces the exact pre-fix store.put(draft) IDB-Blob overwrite pattern in an isolated control DB.
async function runLegacyBlobOverwriteControl(captureId, dbName) {
  const db1 = await openDb(dbName);
  let row;
  try {
    row = await new Promise((resolve, reject) => {
      const tx = db1.transaction('segments', 'readonly');
      const req = tx.objectStore('segments').get(captureId);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db1.close();
  }
  const firstRead = await readBlobWithAllApis(row.audio);
  const updated = { ...row, state: 'uploading' };
  const db2 = await openDb(dbName);
  try {
    await new Promise((resolve, reject) => {
      const tx = db2.transaction('segments', 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('control abort'));
      tx.onerror = () => reject(tx.error);
      tx.objectStore('segments').put(updated);
    });
  } finally {
    db2.close();
  }
  let inMemoryErr = null;
  let inMemoryLen = null;
  try {
    inMemoryLen = (await updated.audio.arrayBuffer()).byteLength;
  } catch (err) {
    inMemoryErr = (err && err.name ? err.name + ': ' : '') + (err && err.message ? err.message : String(err));
  }
  let rereadErr = null;
  let rereadLen = null;
  const db3 = await openDb(dbName);
  try {
    const reread = await new Promise((resolve, reject) => {
      const tx = db3.transaction('segments', 'readonly');
      const req = tx.objectStore('segments').get(captureId);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    rereadLen = (await reread.audio.arrayBuffer()).byteLength;
  } catch (err) {
    rereadErr = (err && err.name ? err.name + ': ' : '') + (err && err.message ? err.message : String(err));
  } finally {
    db3.close();
  }
  return { firstReadLen: firstRead.abLen, inMemoryLen, inMemoryErr, rereadLen, rereadErr };
}

window.__voiceHarness = {
  store: new storeMod.VoiceDraftStore(indexedDB),
  base64ToUint8Array,
  readBlobWithAllApis,
  inspectRawIdbRow,
  seedLegacyBlobRow,
  runLegacyBlobOverwriteControl,
};
</script>
</body>
</html>`;

const server = http.createServer((req, res) => {
  if (req.url === '/store.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(bundledStoreJs);
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(harnessHtml);
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}/`;

const scope = {
  hostIdentity: 'local-c04-host',
  sessionId: 'sess-c04',
  roomId: '!c04:oysterun.local',
  composerScope: 'scope-c04',
};

function makeDraftMeta(captureId) {
  return {
    ...scope,
    version: 1,
    captureId,
    recordingId: `rec_${captureId}`,
    segmentIndex: 1,
    durationMs: 4320,
    size: SAMPLE_SIZE,
    mimeType: 'audio/wav',
    audioSha256: expectedSha256,
    generation: 1,
    state: 'saved_local',
    action: 'append',
    revision: '[]',
    composerRevision: 0,
    selection: null,
    createdAt: '2026-12-21T18:00:00.000Z',
  };
}

function assertReadback(info, label) {
  assert.equal(info.size, SAMPLE_SIZE, `${label}: blob.size`);
  assert.equal(info.type, 'audio/wav', `${label}: blob.type`);
  assert.equal(info.abLen, SAMPLE_SIZE, `${label}: arrayBuffer length`);
  assert.equal(info.abHash, expectedSha256, `${label}: arrayBuffer sha256`);
  assert.equal(info.respLen, SAMPLE_SIZE, `${label}: Response length`);
  assert.equal(info.respHash, expectedSha256, `${label}: Response sha256`);
  assert.equal(info.frLen, SAMPLE_SIZE, `${label}: FileReader length`);
  assert.equal(info.frHash, expectedSha256, `${label}: FileReader sha256`);
}

async function runEngineSuite(engineName, browserType) {
  const userDataDir = mkdtempSync(path.join(os.tmpdir(), `oysterun-voice-idb-${engineName}-`));
  let context;
  try {
    context = await browserType.launchPersistentContext(userDataDir, { headless: true });
    let page = context.pages()[0] || (await context.newPage());
    await page.goto(baseUrl, { waitUntil: 'load' });

    const ua = await page.evaluate(() => navigator.userAgent);
    console.log(`[${engineName}] UA=${ua}`);

    // =========================================================================
    // Control: verify exact old IDB-Blob overwrite pattern in an isolated control DB
    // after cold context reopen (forces disk BlobFiles read on WebKit).
    // =========================================================================
    const controlDb = 'oysterun_voice_drafts_control_legacy_v1';
    const controlCap = 'c04_control_legacy_blob';
    await page.evaluate(
      async ({ meta, b64, dbName }) => {
        await window.__voiceHarness.seedLegacyBlobRow(meta, b64, dbName);
      },
      { meta: makeDraftMeta(controlCap), b64: sampleBase64, dbName: controlDb }
    );
    await context.close();
    context = await browserType.launchPersistentContext(userDataDir, { headless: true });
    page = context.pages()[0] || (await context.newPage());
    await page.goto(baseUrl, { waitUntil: 'load' });

    const controlRes = await page.evaluate(
      async ({ captureId, dbName }) => window.__voiceHarness.runLegacyBlobOverwriteControl(captureId, dbName),
      { captureId: controlCap, dbName: controlDb }
    );
    console.log(`[${engineName}] legacy-idb-blob-overwrite-control=${JSON.stringify(controlRes)}`);
    assert.equal(controlRes.firstReadLen, SAMPLE_SIZE, `${engineName} control first read before put`);
    // Note: WebKit's async BlobFiles unlink on raw IDB-Blob overwrite is engine/timing-dependent
    // (observed reproducing NotFoundError in Playwright WebKit 26.0 and reliably in macOS Safari 26.6.2,
    // while Chromium 145 survives raw IDB-Blob re-put). We log the control observation honestly above
    // without asserting an engine race in a deterministic landing test; the production assertions below
    // prove the store never writes an IDB Blob at all and always preserves byte/hash readback.

    // =========================================================================
    // Scenario 1: Production VoiceDraftStore — save -> reload -> repeated state
    // updates & in-memory retries -> reload #2 -> cold context close+reopen ->
    // repeated state updates & in-memory retries -> guards -> text_ready -> remove
    // =========================================================================
    const cap1 = 'c04_capture_001';
    const meta1 = makeDraftMeta(cap1);

    const step1 = await page.evaluate(
      async ({ meta, b64, sc }) => {
        const h = window.__voiceHarness;
        const bytes = h.base64ToUint8Array(b64);
        const draft = { ...meta, audio: new Blob([bytes], { type: meta.mimeType }) };
        await h.store.save(draft);
        const listed = await h.store.list(sc);
        const audio = await h.store.audio(listed[0]);
        return {
          count: listed.length,
          leakedAudioBytes: Object.prototype.hasOwnProperty.call(listed[0], 'audioBytes'),
          rawRow: await h.inspectRawIdbRow(meta.captureId),
          readback: await h.readBlobWithAllApis(audio),
        };
      },
      { meta: meta1, b64: sampleBase64, sc: scope }
    );
    assert.equal(step1.count, 1, `${engineName} S1 initial list count`);
    assert.equal(step1.leakedAudioBytes, false, `${engineName} S1 must not leak audioBytes`);
    assert.equal(step1.rawRow.hasAudioProp, false, `${engineName} S1 initial row must not store IDB Blob`);
    assert.equal(step1.rawRow.hasAudioBytesProp, true, `${engineName} S1 initial row must store audioBytes`);
    assert.equal(step1.rawRow.audioBytesLen, SAMPLE_SIZE, `${engineName} S1 initial audioBytes length`);
    assertReadback(step1.readback, `${engineName} S1 initial save`);

    // Reload #1 — RoomInput list -> audio -> save(uploading) -> in-memory retries
    await page.reload({ waitUntil: 'load' });

    const step2 = await page.evaluate(
      async ({ sc, captureId }) => {
        const h = window.__voiceHarness;
        const listed = await h.store.list(sc);
        if (listed.length !== 1) throw new Error(`Expected 1 row after reload #1, got ${listed.length}`);
        let draft = listed[0];
        const leakedAudioBytes = Object.prototype.hasOwnProperty.call(draft, 'audioBytes');

        // First read after reload (RoomInput.tsx:1525)
        const audioFirst = await h.store.audio(draft);
        const readFirst = await h.readBlobWithAllApis(audioFirst);

        // State transition saved_local -> uploading using the draft returned by list()
        draft = { ...draft, state: 'uploading' };
        await h.store.save(draft);

        // In-memory retry #1 WITHOUT reloading
        const audioRetry1 = await h.store.audio(draft);
        const readRetry1 = await h.readBlobWithAllApis(audioRetry1);

        // Repeated state updates: uploading -> provider_failed -> uploading (generation 2)
        draft = { ...draft, state: 'provider_failed' };
        await h.store.save(draft);
        draft = { ...draft, state: 'uploading', generation: 2 };
        await h.store.save(draft);

        // In-memory retry #2 WITHOUT reloading
        const audioRetry2 = await h.store.audio(draft);
        const readRetry2 = await h.readBlobWithAllApis(audioRetry2);

        // Fresh list() readback in same document
        const listedAfter = await h.store.list(sc);
        const readReread = await h.readBlobWithAllApis(await h.store.audio(listedAfter[0]));
        const rawRow = await h.inspectRawIdbRow(captureId);

        return {
          leakedAudioBytes,
          readFirst,
          readRetry1,
          readRetry2,
          readReread,
          stateAfter: listedAfter[0].state,
          genAfter: listedAfter[0].generation,
          rawRow,
        };
      },
      { sc: scope, captureId: cap1 }
    );
    assert.equal(step2.leakedAudioBytes, false, `${engineName} S1 reload #1 leakedAudioBytes`);
    assertReadback(step2.readFirst, `${engineName} S1 reload #1 first read`);
    assertReadback(step2.readRetry1, `${engineName} S1 reload #1 in-memory retry #1`);
    assertReadback(step2.readRetry2, `${engineName} S1 reload #1 in-memory retry #2`);
    assertReadback(step2.readReread, `${engineName} S1 reload #1 fresh list() readback`);
    assert.equal(step2.stateAfter, 'uploading');
    assert.equal(step2.genAfter, 2);
    assert.equal(step2.rawRow.hasAudioProp, false, `${engineName} S1 IDB row must not store IDB Blob`);
    assert.equal(step2.rawRow.hasAudioBytesProp, true, `${engineName} S1 IDB row must store raw audioBytes`);
    assert.equal(step2.rawRow.audioBytesLen, SAMPLE_SIZE, `${engineName} S1 IDB audioBytes byteLength`);

    // Full persistent browser context close + reopen (cold restart -> repeated state update & retry!)
    await context.close();
    context = await browserType.launchPersistentContext(userDataDir, { headless: true });
    page = context.pages()[0] || (await context.newPage());
    await page.goto(baseUrl, { waitUntil: 'load' });

    const step3 = await page.evaluate(
      async ({ sc, captureId }) => {
        const h = window.__voiceHarness;
        const otherHost = await h.store.list({ ...sc, hostIdentity: 'other-host' });
        let draft = (await h.store.list(sc))[0];
        const readReopen = await h.readBlobWithAllApis(await h.store.audio(draft));

        // Repeated state updates after cold restart (exact trigger condition on WebKit)
        draft = { ...draft, state: 'outcome_unknown' };
        await h.store.save(draft);
        draft = { ...draft, state: 'uploading', generation: 3 };
        await h.store.save(draft);
        const readInMemAfterColdPut = await h.readBlobWithAllApis(await h.store.audio(draft));
        const readRereadAfterColdPut = await h.readBlobWithAllApis(
          await h.store.audio((await h.store.list(sc))[0])
        );

        // Guard checks: generation downgrade & hash conflict must reject without corrupting row
        let genDowngradeErr = null;
        try {
          await h.store.save({ ...draft, generation: 2 });
        } catch (err) {
          genDowngradeErr = err instanceof Error ? err.message : String(err);
        }

        let hashConflictErr = null;
        try {
          await h.store.save({ ...draft, audioSha256: '0'.repeat(64) });
        } catch (err) {
          hashConflictErr = err instanceof Error ? err.message : String(err);
        }

        const readAfterRejected = await h.readBlobWithAllApis(
          await h.store.audio((await h.store.list(sc))[0])
        );

        // Release transition (text_ready) must clear both audio and audioBytes atomically
        await h.store.save({
          ...draft,
          state: 'text_ready',
          audio: undefined,
          textCommit: { draft: [{ type: 'paragraph', children: [{ text: 'transcribed ok' }] }] },
        });
        const rawReleasedRow = await h.inspectRawIdbRow(captureId);

        let regressionErr = null;
        try {
          await h.store.save({ ...draft, state: 'uploading' });
        } catch (err) {
          regressionErr = err instanceof Error ? err.message : String(err);
        }

        await h.store.remove(captureId);
        const remainingCount = (await h.store.list(sc)).length;
        const remainingCapacity = await h.store.remainingCapacity();

        return {
          otherHostCount: otherHost.length,
          generation: draft.generation,
          readReopen,
          readInMemAfterColdPut,
          readRereadAfterColdPut,
          genDowngradeErr,
          hashConflictErr,
          readAfterRejected,
          rawReleasedRow,
          regressionErr,
          remainingCount,
          remainingCapacity,
        };
      },
      { sc: scope, captureId: cap1 }
    );
    assert.equal(step3.otherHostCount, 0, `${engineName} scope isolation`);
    assert.equal(step3.generation, 3, `${engineName} persisted generation`);
    assertReadback(step3.readReopen, `${engineName} S1 cold context close+reopen`);
    assertReadback(step3.readInMemAfterColdPut, `${engineName} S1 in-memory retry after cold state update`);
    assertReadback(step3.readRereadAfterColdPut, `${engineName} S1 IDB reread after cold state update`);
    assert.match(step3.genDowngradeErr || '', /conflicts/, `${engineName} generation downgrade rejected`);
    assert.match(step3.hashConflictErr || '', /conflicts/, `${engineName} hash conflict rejected`);
    assertReadback(step3.readAfterRejected, `${engineName} S1 intact after rejected saves`);
    assert.equal(step3.rawReleasedRow.state, 'text_ready');
    assert.equal(step3.rawReleasedRow.hasAudioProp, false, `${engineName} text_ready removes audio`);
    assert.equal(step3.rawReleasedRow.hasAudioBytesProp, false, `${engineName} text_ready removes audioBytes`);
    assert.match(step3.regressionErr || '', /conflicts/, `${engineName} lifecycle regression rejected`);
    assert.equal(step3.remainingCount, 0, `${engineName} remove deletes row`);
    assert.equal(step3.remainingCapacity, 100 * 1024 * 1024, `${engineName} full budget restored`);

    // =========================================================================
    // Scenario 2: Readable legacy pre-fix IDB Blob row -> COLD context reopen
    // (the exact WebKit on-disk BlobFiles condition!) -> list() -> save(uploading) ->
    // in-memory retry -> reload #2 -> second cold context close+reopen
    // =========================================================================
    const capLegacy = 'c04_legacy_blob_001';
    await page.evaluate(
      async ({ meta, b64 }) => {
        await window.__voiceHarness.seedLegacyBlobRow(meta, b64);
      },
      { meta: makeDraftMeta(capLegacy), b64: sampleBase64 }
    );
    const legacyPre = await page.evaluate(
      async (id) => window.__voiceHarness.inspectRawIdbRow(id),
      capLegacy
    );
    assert.equal(legacyPre.audioIsBlob, true, `${engineName} S2 seeded row is a legacy IDB Blob`);
    assert.equal(legacyPre.hasAudioBytesProp, false, `${engineName} S2 seeded row has no audioBytes`);

    // Cold close + reopen so WebKit loads the legacy IDB Blob purely from disk 1.blob!
    await context.close();
    context = await browserType.launchPersistentContext(userDataDir, { headless: true });
    page = context.pages()[0] || (await context.newPage());
    await page.goto(baseUrl, { waitUntil: 'load' });

    const legacyStep1 = await page.evaluate(
      async ({ sc, captureId }) => {
        const h = window.__voiceHarness;
        let draft = (await h.store.list(sc)).find((d) => d.captureId === captureId);
        const readBeforeSave = await h.readBlobWithAllApis(await h.store.audio(draft));
        // Overwrite state saved_local -> uploading using the hydrated draft from list()
        draft = { ...draft, state: 'uploading' };
        await h.store.save(draft);
        // Immediate in-memory retry on the SAME draft handle + fresh list() readback
        const readAfterSaveInMem = await h.readBlobWithAllApis(await h.store.audio(draft));
        const readAfterSaveReread = await h.readBlobWithAllApis(
          await h.store.audio((await h.store.list(sc)).find((d) => d.captureId === captureId))
        );
        const rawAfterUpgrade = await h.inspectRawIdbRow(captureId);
        return { readBeforeSave, readAfterSaveInMem, readAfterSaveReread, rawAfterUpgrade };
      },
      { sc: scope, captureId: capLegacy }
    );
    assertReadback(legacyStep1.readBeforeSave, `${engineName} S2 legacy row cold read`);
    assertReadback(legacyStep1.readAfterSaveInMem, `${engineName} S2 legacy row in-memory retry after save(uploading)`);
    assertReadback(legacyStep1.readAfterSaveReread, `${engineName} S2 legacy row IDB reread after save(uploading)`);
    assert.equal(legacyStep1.rawAfterUpgrade.hasAudioProp, false, `${engineName} S2 legacy row upgraded off IDB Blob`);
    assert.equal(legacyStep1.rawAfterUpgrade.hasAudioBytesProp, true, `${engineName} S2 legacy row upgraded to audioBytes`);
    assert.equal(legacyStep1.rawAfterUpgrade.audioBytesLen, SAMPLE_SIZE, `${engineName} S2 upgraded audioBytes byteLength`);

    // Reload + second cold close+reopen to confirm upgraded legacy row stays readable permanently
    await page.reload({ waitUntil: 'load' });
    const legacyReload2 = await page.evaluate(
      async ({ sc, captureId }) => {
        const h = window.__voiceHarness;
        const draft = (await h.store.list(sc)).find((d) => d.captureId === captureId);
        return h.readBlobWithAllApis(await h.store.audio(draft));
      },
      { sc: scope, captureId: capLegacy }
    );
    assertReadback(legacyReload2, `${engineName} S2 legacy row after reload #2`);

    await context.close();
    context = await browserType.launchPersistentContext(userDataDir, { headless: true });
    page = context.pages()[0] || (await context.newPage());
    await page.goto(baseUrl, { waitUntil: 'load' });

    const legacyReopen = await page.evaluate(
      async ({ sc, captureId }) => {
        const h = window.__voiceHarness;
        const draft = (await h.store.list(sc)).find((d) => d.captureId === captureId);
        const readback = await h.readBlobWithAllApis(await h.store.audio(draft));
        // Verification error must reject honestly and NOT delete the saved row
        let verifyErr = null;
        try {
          await h.store.audio({
            ...draft,
            audio: new Blob([new Uint8Array(draft.size)], { type: draft.mimeType }),
          });
        } catch (err) {
          verifyErr = err instanceof Error ? err.message : String(err);
        }
        const stillPresent = (await h.store.list(sc)).some((d) => d.captureId === captureId);
        await h.store.remove(captureId);
        return { readback, verifyErr, stillPresent };
      },
      { sc: scope, captureId: capLegacy }
    );
    assertReadback(legacyReopen.readback, `${engineName} S2 legacy row after second cold restart`);
    assert.match(legacyReopen.verifyErr || '', /verification/, `${engineName} S2 bad audio rejected honestly`);
    assert.equal(legacyReopen.stillPresent, true, `${engineName} S2 verification error must not delete saved row`);

    console.log(
      `PASS [${engineName}] control + persistent IndexedDB reload/restart + repeated save/retry + cold legacy Blob migration + guards`
    );
  } finally {
    await context?.close().catch(() => {});
    rmSync(userDataDir, { recursive: true, force: true });
  }
}

try {
  await runEngineSuite('webkit', webkit);
  await runEngineSuite('chromium', chromium);
  console.log('PASS WebKit + Chromium persistent IndexedDB voice draft reload/retry regression');
} finally {
  server.close();
}
