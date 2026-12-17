// P303 R1: the web draft store keeps valid native drafts and reports every native rejection (no UI, no silent drop).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../src/oysterun/OysterunVoiceDraftStore.ts', import.meta.url), 'utf8');
const scope = { hostIdentity: 'host', sessionId: 'session', roomId: 'room', composerScope: 'composer' };
const draft = { ...scope, version: 1, captureId: 'capture', recordingId: 'recording', segmentIndex: 1, durationMs: 100, size: 10,
  mimeType: 'audio/mp4', audioSha256: 'a'.repeat(64), generation: 1, state: 'saved_local', action: 'append', revision: '[]',
  composerRevision: 0, selection: null, createdAt: new Date().toISOString() };
const rejected = [
  { name: 'linked.json', reason: 'Invalid recording manifest path: symbolic link refused.' },
  { name: 'oysterun-voice-X.m4a', reason: 'Invalid recording file path: symbolic link refused.' },
  { name: 'bad name.json', reason: 'Invalid recording manifest path: unexpected file name.' },
];
const warnings = [];
const fakeConsole = { ...console, warn: (...args) => warnings.push(args) };
const nativePlugin = { listDrafts: async () => ({ drafts: [{ metadata: JSON.stringify(draft), fileUrl: 'file:///root/oysterun-voice-A.m4a' }], rejected }) };
const module = { exports: {} };
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, {
  module, exports: module.exports, Blob, Map, Promise, Uint8Array, TextEncoder, Error, Number, JSON, atob, globalThis, console: fakeConsole,
  require: (id) => id === '@capacitor/core' ? { Capacitor: { isNativePlatform: () => true }, registerPlugin: () => nativePlugin } :
    id === './OysterunVoiceInput' ? { readOysterunNativeVoiceRecording: () => { throw new Error('not used'); } } :
    id === './OysterunHostClient' ? { sha256OysterunBlob: async () => 'a'.repeat(64) } : (() => { throw new Error(id); })(),
});
const { VoiceDraftStore } = module.exports;
const listed = await new VoiceDraftStore(undefined).list(scope);
assert.equal(listed.length, 1);
assert.equal(listed[0].captureId, 'capture');
assert.equal(listed[0].nativeFileUrl, 'file:///root/oysterun-voice-A.m4a');
assert.deepEqual(warnings.map((w) => [w[0], w[1], w[2]]), rejected.map((r) => ['[oysterun-voice-draft] saved recording entry refused', r.name, r.reason]));
console.log('PASS native listing keeps the valid draft and reports each of the 3 refused entries with name and reason');
nativePlugin.listDrafts = async () => ({ drafts: [{ metadata: JSON.stringify(draft) }] });
warnings.length = 0;
assert.equal((await new VoiceDraftStore(undefined).list(scope)).length, 1);
assert.equal(warnings.length, 0);
console.log('PASS a native result without rejections (older App or clean folder) lists normally and logs nothing');
