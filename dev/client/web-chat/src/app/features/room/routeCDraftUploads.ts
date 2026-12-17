import { createConnectivityRandomId } from '../../../../../connectivity/random-id.mjs';

// P473: media uploads the composer starts on select. They live here, outside the
// composer, so they keep running while the user is on another screen. Memory only:
// a page reload or an App close loses them, as it loses the selected media.
export type RouteCDraftUploadState<R> =
  | { status: 'held'; message: string }
  | { status: 'uploading'; loaded: number; total: number }
  | { status: 'uploaded'; result: R }
  | { status: 'error'; message: string };

// A policy or connection hold keeps the file in the draft and lets other files take their turn.
export class DraftUploadDeferred extends Error {}

export type RouteCDraftTransfer<R> = {
  total: number;
  upload: (
    key: string,
    signal: AbortSignal,
    onProgress: (progress: { loaded: number; total: number }) => void
  ) => Promise<R>;
  remove: (key: string) => Promise<unknown>;
};

type Entry<R> = {
  key: string;
  queue: string;
  transfer: RouteCDraftTransfer<R>;
  state: RouteCDraftUploadState<R>;
  // queued: its turn has not come. running: transfer in flight. waiting: lost the
  // connection, holds its turn until the retry timer or a wake. idle: nothing to do.
  phase: 'queued' | 'running' | 'waiting' | 'held' | 'idle';
  controller?: AbortController;
  retryTimer?: ReturnType<typeof setTimeout>;
  failingSince?: number;
  failures: number;
  lostConnection: boolean;
  attemptId: number;
  // Highest progress shown so far: a retry continues from it instead of 0 (Owner walk 2026-11-08).
  shownLoaded: number;
};

// The bytes a transport has sent are not yet the Host's answer (the WebRTC path counts bytes
// queued for sending), so progress stops just below the end until the Host answers.
const ANSWER_PENDING_SHARE = 0.99;

const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 15000];
const GIVE_UP_AFTER_MS = 3 * 60 * 1000;

// The Host refused the file: trying again cannot help. Everything else is resumed
// without showing an error: a lost connection, or a Host restart, which also ends
// the chat token (401) until the page has its new client.
const refusedByHost = (error: unknown): boolean => {
  const status = (error as { httpStatus?: number })?.httpStatus;
  return (
    typeof status === 'number' && status >= 400 && status < 500 && ![401, 408, 429].includes(status)
  );
};

const errorMessage = (error: unknown): string =>
  error instanceof Error && error.message && error.name !== 'AbortError'
    ? error.message
    : 'Upload failed.';

export function createRouteCDraftUploads<R>({
  isActive = () =>
    document.visibilityState === 'visible' && window.navigator.onLine !== false,
  newKey = () => `oysterun-unsent-${createConnectivityRandomId()}`,
  retryDelaysMs = RETRY_DELAYS_MS,
  giveUpAfterMs = GIVE_UP_AFTER_MS,
}: {
  isActive?: () => boolean;
  newKey?: () => string;
  retryDelaysMs?: number[];
  giveUpAfterMs?: number;
} = {}) {
  const entries = new Map<Blob, Entry<R>>();
  const listeners = new Set<() => void>();
  let version = 0;

  const changed = () => {
    version += 1;
    listeners.forEach((listener) => listener());
  };

  /* eslint-disable no-param-reassign */
  const setState = (entry: Entry<R>, state: RouteCDraftUploadState<R>) => {
    entry.state = state;
    changed();
  };

  const stop = (entry: Entry<R>) => {
    clearTimeout(entry.retryTimer);
    entry.attemptId += 1;
    entry.controller?.abort();
  };

  const showUploading = (entry: Entry<R>, loaded = entry.shownLoaded) => {
    const { total } = entry.transfer;
    const shown = Math.max(entry.shownLoaded, Math.min(loaded, Math.floor(total * ANSWER_PENDING_SHARE)));
    entry.shownLoaded = shown;
    setState(entry, { status: 'uploading', loaded: shown, total });
  };

  const transferOnce = (entry: Entry<R>): Promise<R> => {
    const controller = new AbortController();
    entry.controller = controller;
    return entry.transfer.upload(entry.key, controller.signal, ({ loaded }) => {
      if (entry.controller === controller) showUploading(entry, loaded);
    });
  };

  // One upload at a time per room, in the order started, so a slow link gives each
  // file the whole connection as it did when Send uploaded them.
  const pump = (queue: string) => {
    const queued = [...entries].filter(([, entry]) => entry.queue === queue);
    if (queued.some(([, entry]) => entry.phase === 'running' || entry.phase === 'waiting')) return;
    const next = queued.find(([, entry]) => entry.phase === 'queued');
    if (next) attempt(next[0], next[1]);
  };

  const finish = (entry: Entry<R>, state: RouteCDraftUploadState<R>) => {
    entry.phase = 'idle';
    setState(entry, state);
    pump(entry.queue);
  };

  async function attempt(file: Blob, entry: Entry<R>): Promise<void> {
    const { attemptId } = entry;
    const stale = () => entries.get(file) !== entry || entry.attemptId !== attemptId;
    entry.phase = 'running';
    entry.lostConnection = false;
    showUploading(entry);
    try {
      const result = await transferOnce(entry);
      if (stale()) return;
      entry.failures = 0;
      entry.failingSince = undefined;
      finish(entry, { status: 'uploaded', result });
    } catch (error) {
      if (stale()) return;
      if (error instanceof DraftUploadDeferred) {
        entry.phase = 'held';
        entry.failures = 0;
        entry.failingSince = undefined;
        setState(entry, { status: 'held', message: error.message });
        entry.retryTimer = setTimeout(() => requeue(entry), RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1]);
        pump(entry.queue);
        return;
      }
      if (refusedByHost(error)) {
        finish(entry, { status: 'error', message: errorMessage(error) });
        return;
      }
      entry.lostConnection = true;
      entry.phase = 'waiting';
      // Hidden or offline: stop retrying. Coming back wakes it, with no error shown.
      if (!isActive()) {
        entry.failingSince = undefined;
        return;
      }
      entry.failingSince ??= Date.now();
      if (Date.now() - entry.failingSince >= giveUpAfterMs) {
        finish(entry, { status: 'error', message: errorMessage(error) });
        return;
      }
      const delay = retryDelaysMs[Math.min(entry.failures, retryDelaysMs.length - 1)];
      entry.failures += 1;
      entry.retryTimer = setTimeout(() => attempt(file, entry), delay);
    }
  }

  const requeue = (entry: Entry<R>) => {
    stop(entry);
    entry.failures = 0;
    entry.failingSince = undefined;
    entry.phase = 'queued';
    entry.state = { status: 'uploading', loaded: entry.shownLoaded, total: entry.transfer.total };
    changed();
    pump(entry.queue);
  };
  /* eslint-enable no-param-reassign */

  const drop = (file: Blob, entry: Entry<R>) => {
    entries.delete(file);
    stop(entry);
    changed();
    pump(entry.queue);
  };

  return {
    start(file: Blob, transfer: RouteCDraftTransfer<R>, queue: string) {
      if (entries.has(file)) return;
      entries.set(file, {
        key: newKey(),
        queue,
        transfer,
        state: { status: 'uploading', loaded: 0, total: transfer.total },
        phase: 'queued',
        failures: 0,
        lostConnection: false,
        attemptId: 0,
        shownLoaded: 0,
      });
      changed();
      pump(queue);
    },
    get: (file: Blob) => entries.get(file)?.state,
    retry(file: Blob) {
      const entry = entries.get(file);
      if (entry?.state.status === 'error') requeue(entry);
    },
    // Back on screen or back online: resume at once instead of waiting for the next delay.
    wake() {
      entries.forEach((entry) => {
        if (entry.lostConnection || entry.phase === 'held') requeue(entry);
      });
    },
    // The Host removed the upload after 24 hours: one more upload, and its failure is the caller's to show.
    async uploadAgain(file: Blob): Promise<R> {
      const entry = entries.get(file);
      if (!entry) throw new Error('Selected media is no longer available.');
      stop(entry);
      entry.phase = 'running';
      showUploading(entry);
      try {
        const result = await transferOnce(entry);
        finish(entry, { status: 'uploaded', result });
        return result;
      } catch (error) {
        finish(entry, { status: 'error', message: errorMessage(error) });
        throw error;
      }
    },
    remove(file: Blob) {
      const entry = entries.get(file);
      if (!entry) return;
      drop(file, entry);
      // A failed removal is left to the Host's 24-hour cleanup.
      entry.transfer.remove(entry.key).catch(() => undefined);
    },
    forget(file: Blob) {
      const entry = entries.get(file);
      if (entry) drop(file, entry);
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    version: () => version,
  };
}
