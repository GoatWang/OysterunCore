import assert from 'node:assert/strict';
import type { MatrixClient } from 'matrix-js-sdk';
import { sessionPhotoReads } from './sessionPhotoReads';

async function run() {
  const view = sessionPhotoReads({} as MatrixClient);
  const starts: { image: number; signal: AbortSignal; finish: () => void }[] = [];
  const withdraw = Array.from({ length: 6 }, (_, image) =>
    view.request((signal) => new Promise<void>((finish) => {
      starts.push({ image, signal, finish });
    }))
  );
  assert.equal(starts.length, 3);
  view.setPaused(true);
  assert.ok(starts.every(({ signal }) => signal.aborted));
  // One unmounted active image and one unmounted waiting image lose demand.
  withdraw[0]();
  withdraw[5]();
  view.setPaused(true);
  view.setPaused(false);
  for (const old of starts.slice()) old.finish();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  assert.equal(starts.length, 6);
  for (const current of starts.slice(3)) current.finish();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(starts.slice(3).map(({ image }) => image).sort(), [1, 2, 3, 4]);
  assert.ok(starts.slice(3).every(({ signal }) => !signal.aborted));
}
run().catch((error) => { console.error(error); process.exitCode = 1; });
