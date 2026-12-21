import { Capacitor, registerPlugin } from '@capacitor/core';
import type { BaseRange } from 'slate';
import { sha256OysterunBlob } from './OysterunHostClient';
import { readOysterunNativeVoiceRecording } from './OysterunVoiceInput';

export const VOICE_DRAFT_MAX_BYTES = 20 * 1024 * 1024;
export const VOICE_DRAFT_BUDGET_BYTES = 100 * 1024 * 1024;
export const VOICE_DRAFT_PRE_RECORD_STORAGE_UNAVAILABLE_NOTICE =
  "Couldn't start voice recording because browser storage isn't available.";
export const VOICE_DRAFT_UNSAFE_NOTICE =
  "Couldn't save this recording locally. Keep this page open and tap Retry.";
export type VoiceDraftScope = {
  hostIdentity: string;
  sessionId: string;
  roomId: string;
  composerScope: string;
};
export type VoiceDraft = VoiceDraftScope & {
  version: 1;
  captureId: string;
  recordingId: string;
  segmentIndex: number;
  durationMs: number;
  size: number;
  mimeType: string;
  audioSha256: string;
  generation: number;
  state:
    | 'saved_local'
    | 'uploading'
    | 'provider_processing'
    | 'waiting_for_host'
    | 'provider_failed'
    | 'outcome_unknown'
    | 'text_ready'
    | 'released';
  action: 'append' | 'send';
  revision: string;
  composerDraft?: string;
  composerRevision: number;
  selection: BaseRange | null;
  createdAt: string;
  audio?: Blob;
  nativeFileUrl?: string;
  textCommit?: unknown;
};
const native = registerPlugin<{
  saveDraft(o: { captureId: string; metadata: string; fileUrl?: string }): Promise<void>;
  listDrafts(): Promise<{
    drafts: { metadata: string; fileUrl?: string }[];
    rejected?: { name: string; reason: string }[];
  }>;
  removeDraft(o: { captureId: string }): Promise<void>;
  remove(o: { fileUrl: string }): Promise<void>;
  readChunk(o: {
    fileUrl: string;
    offset: number;
    length: number;
  }): Promise<{ dataBase64: string; byteLength: number }>;
}>('OysterunVoiceRecorder');
type StoredVoiceDraft = VoiceDraft & {
  audioBytes?: Uint8Array | ArrayBuffer;
};
const toUint8Array = (value: unknown): Uint8Array | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (Object.prototype.toString.call(value) === '[object ArrayBuffer]') {
    return new Uint8Array(value as ArrayBuffer);
  }
  return undefined;
};
const toOwnedBytes = (bytes: Uint8Array): Uint8Array => {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
};
async function hydrateStoredVoiceDraft(row: StoredVoiceDraft): Promise<VoiceDraft> {
  const { audioBytes: rawAudioBytes, ...rest } = row;
  if (['text_ready', 'released'].includes(rest.state)) {
    return rest;
  }
  const storedBytes = toUint8Array(rawAudioBytes);
  if (storedBytes) {
    return {
      ...rest,
      audio: new Blob([toOwnedBytes(storedBytes)], { type: rest.mimeType }),
    };
  }
  if (rest.audio) {
    try {
      const legacyBytes = new Uint8Array(await rest.audio.arrayBuffer());
      return {
        ...rest,
        audio: new Blob([toOwnedBytes(legacyBytes)], { type: rest.audio.type || rest.mimeType }),
      };
    } catch {
      // Preserve an unreadable legacy handle so audio()/save() surfaces the real error
      // rather than silently deleting or hiding the saved draft.
      return rest;
    }
  }
  return rest;
}
const metadataBytes = (draft: StoredVoiceDraft) => {
  const { audio: _audio, audioBytes: _audioBytes, ...metadata } = draft;
  return new TextEncoder().encode(JSON.stringify(metadata)).byteLength;
};
const storageBytes = (draft: StoredVoiceDraft) =>
  metadataBytes(draft) + (['text_ready', 'released'].includes(draft.state) ? 0 : draft.size);
const sameScope = (a: VoiceDraftScope, b: VoiceDraftScope) =>
  ['hostIdentity', 'sessionId', 'roomId', 'composerScope'].every(
    (k) => a[k as keyof VoiceDraftScope] === b[k as keyof VoiceDraftScope]
  );
export function assertVoiceDraft(draft: VoiceDraft) {
  if (
    metadataBytes(draft) > 2 * 1024 * 1024 ||
    draft.version !== 1 ||
    ![
      draft.hostIdentity,
      draft.sessionId,
      draft.roomId,
      draft.composerScope,
      draft.captureId,
      draft.recordingId,
    ].every((v) => typeof v === 'string' && v.length > 0 && v.length <= 4096) ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(draft.captureId) ||
    !/^[a-f0-9]{64}$/.test(draft.audioSha256) ||
    !Number.isSafeInteger(draft.segmentIndex) ||
    draft.segmentIndex < 1 ||
    draft.segmentIndex > 1000 ||
    !Number.isSafeInteger(draft.generation) ||
    draft.generation < 1 ||
    !(draft.size > 0 && draft.size <= VOICE_DRAFT_MAX_BYTES) ||
    !(draft.durationMs > 0 && draft.durationMs <= 600000) ||
    !/^audio\/(webm|mp4|wav|x-wav|mpeg|ogg)(;.*)?$/i.test(draft.mimeType) ||
    ![
      'saved_local',
      'uploading',
      'provider_processing',
      'waiting_for_host',
      'provider_failed',
      'outcome_unknown',
      'text_ready',
      'released',
    ].includes(draft.state) ||
    !['append', 'send'].includes(draft.action) ||
    !Number.isSafeInteger(draft.composerRevision) ||
    draft.composerRevision < 0 ||
    typeof draft.revision !== 'string' ||
    draft.revision.length > 2 * 1024 * 1024 ||
    (draft.composerDraft !== undefined &&
      (typeof draft.composerDraft !== 'string' || draft.composerDraft.length > 2 * 1024 * 1024)) ||
    (draft.selection !== null &&
      ![draft.selection?.anchor, draft.selection?.focus].every(
        (p) =>
          p &&
          Array.isArray(p.path) &&
          p.path.length > 0 &&
          p.path.every((n) => Number.isSafeInteger(n) && n >= 0) &&
          Number.isSafeInteger(p.offset) &&
          p.offset >= 0
      ))
  )
    throw new Error('Saved recording metadata is invalid.');
}
const request = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
const completed = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error('Recording storage transaction aborted.'));
    tx.onerror = () => reject(tx.error);
  });
export class VoiceDraftStore {
  private captureQueues = new Map<string, Promise<void>>();
  constructor(private factory: IDBFactory = globalThis.indexedDB) {}
  private enqueueCaptureMutation<T>(captureId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.captureQueues.get(captureId) ?? Promise.resolve();
    const result = previous.then(work, work);
    const settled = result.then(
      () => undefined,
      () => undefined
    );
    this.captureQueues.set(captureId, settled);
    void settled.then(() => {
      if (this.captureQueues.get(captureId) === settled) {
        this.captureQueues.delete(captureId);
      }
    });
    return result;
  }
  private async db(stage: 'pre_record' | 'post_record' = 'post_record') {
    const unavailableMessage =
      stage === 'pre_record'
        ? VOICE_DRAFT_PRE_RECORD_STORAGE_UNAVAILABLE_NOTICE
        : VOICE_DRAFT_UNSAFE_NOTICE;
    if (!this.factory) throw new Error(unavailableMessage);
    try {
      const open = this.factory.open('oysterun_voice_drafts_v1', 1);
      open.onupgradeneeded = () =>
        open.result.createObjectStore('segments', { keyPath: 'captureId' });
      return await request(open);
    } catch {
      throw new Error(unavailableMessage);
    }
  }
  async list(scope: VoiceDraftScope): Promise<VoiceDraft[]> {
    let rows: StoredVoiceDraft[];
    if (Capacitor.isNativePlatform()) {
      const listing = await native.listDrafts();
      // P303: an entry that breaks the native path rule is refused individually with its reason;
      // valid drafts are still returned. Report every refusal; never hide it.
      for (const entry of listing.rejected ?? [])
        console.warn('[oysterun-voice-draft] saved recording entry refused', entry.name, entry.reason);
      rows = listing.drafts.map((d) => ({
        ...JSON.parse(d.metadata),
        nativeFileUrl: d.fileUrl,
      }));
      return rows
        .filter((d) => sameScope(d, scope))
        .map((d) => {
          assertVoiceDraft(d);
          return d;
        })
        .sort((a, b) => a.segmentIndex - b.segmentIndex);
    }
    const db = await this.db();
    try {
      const tx = db.transaction('segments', 'readonly');
      rows = await request(tx.objectStore('segments').getAll());
    } finally {
      db.close();
    }
    const scoped = rows.filter((d) => sameScope(d, scope));
    const hydrated = await Promise.all(scoped.map((d) => hydrateStoredVoiceDraft(d)));
    return hydrated
      .map((d) => {
        assertVoiceDraft(d);
        return d;
      })
      .sort((a, b) => a.segmentIndex - b.segmentIndex);
  }
  async save(draft: VoiceDraft) {
    assertVoiceDraft(draft);
    const isReleased = ['text_ready', 'released'].includes(draft.state);
    if (isReleased && draft.audio)
      throw new Error('Released recording metadata must not retain audio.');
    if (Capacitor.isNativePlatform()) {
      const { audio, ...metadata } = draft;
      await native.saveDraft({
        captureId: draft.captureId,
        metadata: JSON.stringify(metadata),
        fileUrl: draft.nativeFileUrl,
      });
      return;
    }
    return this.enqueueCaptureMutation(draft.captureId, async () => {
      let audioBytes: Uint8Array | undefined;
      if (!isReleased) {
        if (
          !draft.audio ||
          draft.audio.size !== draft.size ||
          draft.audio.type.split(';')[0].toLowerCase() !== draft.mimeType.split(';')[0].toLowerCase()
        )
          throw new Error('Recording bytes do not match their metadata.');
        // Materialize raw bytes before starting the IndexedDB transaction so WebKit
        // never overwrites a segments row with an IDB-backed Blob handle.
        audioBytes = toOwnedBytes(new Uint8Array(await draft.audio.arrayBuffer()));
        if (audioBytes.byteLength !== draft.size)
          throw new Error('Recording bytes do not match their metadata.');
      }
      const {
        audio: _audio,
        audioBytes: _existingAudioBytes,
        ...metadata
      } = draft as StoredVoiceDraft;
      const record: StoredVoiceDraft = isReleased ? metadata : { ...metadata, audioBytes };
      const db = await this.db();
      try {
        const tx = db.transaction('segments', 'readwrite');
        const done = completed(tx);
        const store = tx.objectStore('segments');
        const rows: StoredVoiceDraft[] = await request(store.getAll());
        const existing = rows.find((row) => row.captureId === draft.captureId);
        if (
          existing &&
          (!sameScope(existing, draft) ||
            existing.audioSha256 !== draft.audioSha256 ||
            existing.recordingId !== draft.recordingId ||
            existing.segmentIndex !== draft.segmentIndex ||
            draft.generation < existing.generation ||
            (['text_ready', 'released'].includes(existing.state) &&
              existing.state !== draft.state &&
              draft.state !== 'released'))
        ) {
          tx.abort();
          await done.catch(() => {});
          throw new Error('Saved recording identity or lifecycle conflicts with this update.');
        }
        const bytes =
          rows
            .filter((d) => d.captureId !== draft.captureId)
            .reduce((n, d) => n + storageBytes(d), 0) + storageBytes(record);
        if (bytes > VOICE_DRAFT_BUDGET_BYTES) {
          tx.abort();
          await done.catch(() => {});
          throw new Error(
            'Recording storage is full. Remove a saved recording before recording again.'
          );
        }
        store.put(record);
        await done;
      } finally {
        db.close();
      }
    });
  }
  async audio(draft: VoiceDraft): Promise<Blob> {
    assertVoiceDraft(draft);
    let audio = draft.audio;
    if (Capacitor.isNativePlatform() && draft.nativeFileUrl) {
      // Revalidate the native manifest/file hash before bounded chunk reads;
      // native HTTP origins need not expose WebCrypto. The Host hashes again.
      await this.save(draft);
      audio = await readOysterunNativeVoiceRecording({
        fileUrl: draft.nativeFileUrl,
        filename: draft.captureId,
        size: draft.size,
        mimeType: draft.mimeType,
        durationMs: draft.durationMs,
        audioSha256: draft.audioSha256,
      });
    }
    if (!audio || audio.size !== draft.size)
      throw new Error('Saved recording bytes failed verification.');
    if (!draft.nativeFileUrl) {
      const bytes = toOwnedBytes(new Uint8Array(await audio.arrayBuffer()));
      if (bytes.byteLength !== draft.size)
        throw new Error('Saved recording bytes failed verification.');
      const materialized = new Blob([bytes], { type: audio.type || draft.mimeType });
      if ((await sha256OysterunBlob(materialized)) !== draft.audioSha256)
        throw new Error('Saved recording bytes failed verification.');
      return materialized;
    }
    return audio;
  }
  async discardUnsaved(draft: VoiceDraft) {
    if (Capacitor.isNativePlatform() && draft.nativeFileUrl)
      await native.remove({ fileUrl: draft.nativeFileUrl });
  }
  async remainingCapacity() {
    if (Capacitor.isNativePlatform()) return VOICE_DRAFT_BUDGET_BYTES; // Native finalization checks all owned files/manifest bytes.
    const db = await this.db('pre_record');
    try {
      const rows: StoredVoiceDraft[] = await request(
        db.transaction('segments', 'readonly').objectStore('segments').getAll()
      );
      return VOICE_DRAFT_BUDGET_BYTES - rows.reduce((n, d) => n + storageBytes(d), 0);
    } catch {
      throw new Error(VOICE_DRAFT_PRE_RECORD_STORAGE_UNAVAILABLE_NOTICE);
    } finally {
      db.close();
    }
  }
  async remove(captureId: string) {
    if (Capacitor.isNativePlatform()) {
      await native.removeDraft({ captureId });
      return;
    }
    return this.enqueueCaptureMutation(captureId, async () => {
      const db = await this.db();
      try {
        const tx = db.transaction('segments', 'readwrite');
        const done = completed(tx);
        tx.objectStore('segments').delete(captureId);
        await done;
      } finally {
        db.close();
      }
    });
  }
}
export const voiceDraftStore = new VoiceDraftStore();
// No polling or automatic second paid attempt. Events share one promise per capture.
const inFlight = new Map<string, { promise: Promise<unknown>; owner?: object }>();
export const isVoiceRecoveryOwnedElsewhere = (captureId: string, owner: object) => {
  const entry = inFlight.get(captureId);
  return !!entry && entry.owner !== owner;
};
export function coalesceVoiceRecovery<T>(
  captureId: string,
  recover: () => Promise<T>,
  owner?: object
): Promise<T> {
  const existing = inFlight.get(captureId);
  if (existing) return existing.promise as Promise<T>;
  const promise = recover().finally(() => {
    if (inFlight.get(captureId)?.promise === promise) inFlight.delete(captureId);
  });
  inFlight.set(captureId, { promise, owner });
  return promise;
}

export async function prepareVoiceDraftStorage(): Promise<string | undefined> {
  if (Capacitor.isNativePlatform()) return undefined;
  if (!globalThis.indexedDB) throw new Error(VOICE_DRAFT_PRE_RECORD_STORAGE_UNAVAILABLE_NOTICE);
  if ((await voiceDraftStore.remainingCapacity()) < VOICE_DRAFT_MAX_BYTES)
    throw new Error('Recording storage is full. Remove a saved recording before recording again.');
  const storage = navigator.storage;
  const estimate = await storage?.estimate?.();
  if (
    estimate?.quota !== undefined &&
    estimate.usage !== undefined &&
    estimate.quota - estimate.usage < VOICE_DRAFT_MAX_BYTES
  )
    throw new Error('Recording storage is full. Remove a saved recording before recording again.');
  // P809 #11 (Owner Option A): request persistent storage best-effort, stay silent if denied or unavailable.
  if (storage?.persist) {
    await storage.persist().catch(() => false);
  }
  return undefined;
}
