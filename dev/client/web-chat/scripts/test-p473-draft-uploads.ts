import assert from 'node:assert/strict';
import { createRouteCDraftUploads, DraftUploadDeferred } from '../src/app/features/room/routeCDraftUploads';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i += 1) await sleep(5);
  assert.ok(check(), 'condition not reached');
};

type Call = {
  key: string;
  signal: AbortSignal;
  resolve: (value: string) => void;
  reject: (error: unknown) => void;
};
const harness = (options: { active?: () => boolean; giveUpAfterMs?: number } = {}) => {
  const calls: Call[] = [];
  const removed: string[] = [];
  let serial = 0;
  const uploads = createRouteCDraftUploads<string>({
    isActive: options.active ?? (() => true),
    newKey: () => `key-${(serial += 1)}`,
    retryDelaysMs: [5],
    giveUpAfterMs: options.giveUpAfterMs ?? 60_000,
  });
  const transfer = {
    total: 10,
    upload: (key: string, signal: AbortSignal) =>
      new Promise<string>((resolve, reject) => {
        calls.push({ key, signal, resolve, reject });
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      }),
    remove: async (key: string) => {
      removed.push(key);
    },
  };
  return { uploads, transfer, calls, removed };
};
const lost = () => new TypeError('Failed to fetch');
const refused = Object.assign(new Error('File too large'), { httpStatus: 413 });
const file = () => new Blob(['x']);

{
  // Upload starts on select, once, and Send data arrives with it.
  const { uploads, transfer, calls } = harness();
  const f = file();
  uploads.start(f, transfer, 'room');
  uploads.start(f, transfer, 'room');
  await until(() => calls.length === 1);
  assert.equal(uploads.get(f)?.status, 'uploading');
  calls[0].resolve('mxc');
  await until(() => uploads.get(f)?.status === 'uploaded');
}
{
  // A lost connection resumes with the same key and never shows an error.
  const { uploads, transfer, calls } = harness();
  const f = file();
  uploads.start(f, transfer, 'room');
  await until(() => calls.length === 1);
  calls[0].reject(lost());
  await until(() => calls.length === 2);
  assert.equal(uploads.get(f)?.status, 'uploading');
  assert.equal(calls[1].key, calls[0].key);
  calls[1].resolve('mxc');
  await until(() => uploads.get(f)?.status === 'uploaded');
}
{
  // The Host refusing the file shows the error at once; Retry uses the same key.
  const { uploads, transfer, calls } = harness();
  const f = file();
  uploads.start(f, transfer, 'room');
  await until(() => calls.length === 1);
  calls[0].reject(refused);
  await until(() => uploads.get(f)?.status === 'error');
  await sleep(20);
  assert.equal(calls.length, 1, 'a refused file is not retried by itself');
  uploads.wake();
  await sleep(10);
  assert.equal(calls.length, 1, 'coming back does not retry a refused file');
  uploads.retry(f);
  await until(() => calls.length === 2);
  assert.equal(calls[1].key, calls[0].key);
}
{
  // A Host restart ends the chat token: 401 resumes without an error, and waking retries at once.
  const { uploads, transfer, calls } = harness();
  const f = file();
  uploads.start(f, transfer, 'room');
  await until(() => calls.length === 1);
  calls[0].reject(Object.assign(new Error('expired token'), { httpStatus: 401 }));
  await sleep(0);
  assert.equal(uploads.get(f)?.status, 'uploading');
  uploads.wake();
  await until(() => calls.length === 2);
  assert.equal(calls[1].key, calls[0].key);
}
{
  // On screen and failing for too long: show the error. Coming back resumes it.
  const { uploads, transfer, calls } = harness({ giveUpAfterMs: 0 });
  const f = file();
  uploads.start(f, transfer, 'room');
  await until(() => calls.length === 1);
  calls[0].reject(lost());
  await until(() => uploads.get(f)?.status === 'error');
  uploads.wake();
  await until(() => calls.length === 2);
  assert.equal(uploads.get(f)?.status, 'uploading');
}
{
  // Hidden or offline: it stops retrying, shows no error, and resumes on return.
  let active = false;
  const { uploads, transfer, calls } = harness({ active: () => active, giveUpAfterMs: 0 });
  const f = file();
  uploads.start(f, transfer, 'room');
  await until(() => calls.length === 1);
  calls[0].reject(lost());
  await sleep(40);
  assert.equal(calls.length, 1, 'no retry loop while hidden');
  assert.equal(uploads.get(f)?.status, 'uploading');
  active = true;
  uploads.wake();
  await until(() => calls.length === 2);
  assert.equal(calls[1].key, calls[0].key);
}
{
  // A slow upload is never cut: nothing aborts it however long it runs.
  const { uploads, transfer, calls } = harness();
  const f = file();
  uploads.start(f, transfer, 'room');
  await until(() => calls.length === 1);
  await sleep(50);
  assert.equal(calls[0].signal.aborted, false);
  assert.equal(calls.length, 1);
}
{
  // An abort from below the manager never shows its raw text.
  const { uploads, transfer, calls } = harness({ giveUpAfterMs: 0 });
  const f = file();
  uploads.start(f, transfer, 'room');
  await until(() => calls.length === 1);
  calls[0].reject(new DOMException('The operation was aborted.', 'AbortError'));
  await until(() => uploads.get(f)?.status === 'error');
  assert.deepEqual(uploads.get(f), { status: 'error', message: 'Upload failed.' });
}
{
  // One at a time in selection order; another room is not held up.
  const { uploads, transfer, calls } = harness();
  const [a, b, c, other] = [file(), file(), file(), file()];
  uploads.start(a, transfer, 'room');
  uploads.start(b, transfer, 'room');
  uploads.start(c, transfer, 'room');
  uploads.start(other, transfer, 'other-room');
  await until(() => calls.length === 2);
  assert.deepEqual(calls.map((call) => call.key), ['key-1', 'key-4']);
  assert.equal(uploads.get(b)?.status, 'uploading');
  calls[0].resolve('a');
  await until(() => calls.length === 3);
  assert.equal(calls[2].key, 'key-2');
  // A file waiting on the connection keeps its turn.
  calls[2].reject(lost());
  await until(() => calls.length === 4);
  assert.equal(calls[3].key, 'key-2');
  // Removing the running file moves on to the next.
  uploads.remove(b);
  await until(() => calls.length === 5);
  assert.equal(calls[4].key, 'key-3');
}
{
  // A refused file gives up its turn so the rest still upload; Retry queues it again.
  const { uploads, transfer, calls } = harness();
  const [a, b] = [file(), file()];
  uploads.start(a, transfer, 'room');
  uploads.start(b, transfer, 'room');
  await until(() => calls.length === 1);
  calls[0].reject(refused);
  await until(() => calls.length === 2);
  assert.equal(uploads.get(a)?.status, 'error');
  uploads.retry(a);
  await sleep(10);
  assert.equal(calls.length, 2, 'Retry waits for the running file');
  calls[1].resolve('b');
  await until(() => calls.length === 3);
  assert.equal(calls[2].key, 'key-1');
}
{
  // Waking does not disturb an upload that is running.
  const { uploads, transfer, calls } = harness();
  const f = file();
  uploads.start(f, transfer, 'room');
  await until(() => calls.length === 1);
  uploads.wake();
  uploads.wake();
  await sleep(10);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, false);
}
{
  // Waking during the retry delay retries once, not twice.
  const { uploads, transfer, calls } = harness();
  const f = file();
  uploads.start(f, transfer, 'room');
  await until(() => calls.length === 1);
  calls[0].reject(lost());
  await sleep(0);
  uploads.wake();
  await sleep(30);
  assert.equal(calls.length, 2);
}
{
  // Removal aborts the upload, tells the Host, and a late result is ignored.
  const { uploads, transfer, calls, removed } = harness();
  const f = file();
  uploads.start(f, transfer, 'room');
  await until(() => calls.length === 1);
  uploads.remove(f);
  assert.equal(calls[0].signal.aborted, true);
  assert.deepEqual(removed, ['key-1']);
  assert.equal(uploads.get(f), undefined);
  await sleep(20);
  assert.equal(calls.length, 1, 'a removed upload never restarts');
}
{
  // A sent file is forgotten without any removal request.
  const { uploads, transfer, calls, removed } = harness();
  const f = file();
  uploads.start(f, transfer, 'room');
  await until(() => calls.length === 1);
  calls[0].resolve('mxc');
  await until(() => uploads.get(f)?.status === 'uploaded');
  uploads.forget(f);
  assert.equal(uploads.get(f), undefined);
  assert.deepEqual(removed, []);
}
{
  // Expired on the Host: one more upload with the same key; its failure reaches the caller.
  const { uploads, transfer, calls } = harness();
  const f = file();
  uploads.start(f, transfer, 'room');
  await until(() => calls.length === 1);
  calls[0].resolve('first');
  await until(() => uploads.get(f)?.status === 'uploaded');
  const again = uploads.uploadAgain(f);
  await until(() => calls.length === 2);
  assert.equal(calls[1].key, calls[0].key);
  calls[1].resolve('second');
  assert.equal(await again, 'second');
  const failing = uploads.uploadAgain(f);
  await until(() => calls.length === 3);
  calls[2].reject(lost());
  await assert.rejects(failing);
  assert.equal(uploads.get(f)?.status, 'error');
}
{
  // Subscribers hear every change.
  const { uploads, transfer, calls } = harness();
  let changes = 0;
  const stop = uploads.subscribe(() => {
    changes += 1;
  });
  const f = file();
  uploads.start(f, transfer, 'room');
  await until(() => calls.length === 1);
  calls[0].resolve('f');
  await until(() => uploads.get(f)?.status === 'uploaded');
  assert.ok(changes > 0);
  stop();
}
console.log('PASS P473 draft uploads');
{
  // Owner walk 2026-11-08: progress stops below 100% until the Host answers, and a retry
  // continues from the last shown progress instead of 0.
  const { uploads } = harness();
  const calls: Array<{ progress: (p: { loaded: number; total: number }) => void } & Call> = [];
  const transfer = {
    total: 1000,
    upload: (key: string, signal: AbortSignal, progress: (p: { loaded: number; total: number }) => void) =>
      new Promise<string>((resolve, reject) => {
        calls.push({ key, signal, resolve, reject, progress });
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      }),
    remove: async () => undefined,
  };
  const f = file();
  const loaded = () => {
    const state = uploads.get(f);
    return state?.status === 'uploading' ? state.loaded : -1;
  };
  uploads.start(f, transfer, 'room');
  await until(() => calls.length === 1);
  calls[0].progress({ loaded: 400, total: 1000 });
  assert.equal(loaded(), 400);
  calls[0].progress({ loaded: 1000, total: 1000 });
  assert.equal(loaded(), 990, 'all bytes sent is not yet the Host answer');
  calls[0].reject(lost());
  await until(() => calls.length === 2);
  assert.equal(loaded(), 990, 'a retry keeps the last progress');
  calls[1].progress({ loaded: 100, total: 1000 });
  assert.equal(loaded(), 990, 'progress never goes back');
  calls[1].resolve('mxc');
  await until(() => uploads.get(f)?.status === 'uploaded');
}

{
  // The limit can change while files wait. A held large file cannot stall
  // another eligible file, and a completed upload is never replayed by wake.
  const { uploads, transfer, calls } = harness();
  const big = file();
  const small = file();
  let allowed = false;
  const limited = {
    ...transfer,
    upload: async (...args: Parameters<typeof transfer.upload>) => {
      if (!allowed) throw new DraftUploadDeferred('over limit');
      return transfer.upload(...args);
    },
  };
  uploads.start(big, limited, 'A');
  uploads.start(small, transfer, 'A');
  await until(() => uploads.get(big)?.status === 'held' && calls.length === 1);
  calls[0].resolve('small');
  await until(() => uploads.get(small)?.status === 'uploaded');
  allowed = true;
  uploads.wake();
  await until(() => calls.length === 2);
  calls[1].resolve('big');
  await until(() => uploads.get(big)?.status === 'uploaded');
  uploads.wake();
  assert.deepEqual(calls.map((call) => call.key), ['key-2', 'key-1']);
  console.log('PASS P712 current policy and queue ownership');
}

process.exit(0);
