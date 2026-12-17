import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { JSDOM } from 'jsdom';

// P363: after the upload (media) configuration failed to load when the Chat was created, "+" recovers. The real
// ServerConfigsLoader renders into a DOM with a fake Matrix client whose getMediaConfig() fails or succeeds on demand.
// Triggers: tap on "+" (the retry the composer calls), back to the foreground, the Host reachable again (browser online,
// Matrix sync recovered). One read at a time; none after success; a second failure keeps "+" disabled.

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://p363.test/app', pretendToBeVisual: true });
// Browser window members the loader's subscriptions touch (the Host connection module keeps a fetch reference).
Object.assign(dom.window, { setTimeout, clearTimeout, fetch: globalThis.fetch });
const globals = globalThis as Record<string, unknown>;
globals.window = dom.window;
globals.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
globals.HTMLElement = dom.window.HTMLElement;
globals.Node = dom.window.Node;
globals.IS_REACT_ACT_ENVIRONMENT = true;

const React = (await import('react')).default;
const { act } = await import('react-dom/test-utils');
const { createRoot } = await import('react-dom/client');
const { SyncState } = await import('matrix-js-sdk');
const { ServerConfigsLoader } = await import('../src/app/components/ServerConfigsLoader');
const { MatrixClientProvider } = await import('../src/app/hooks/useMatrixClient');
const { MediaConfigProvider, useMediaUploadAvailability } = await import('../src/app/hooks/useMediaConfig');
const { createOysterunMediaConfigRecovery, useOysterunMediaConfigRetry } = await import(
  '../src/oysterun/OysterunMediaConfigRecovery'
);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Pending = { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void };

let hostCount = 0;
class FakeClient extends EventEmitter {
  reads: Pending[] = [];

  // P639: the last loaded media configuration is kept per Host; each mount is its own Host unless one is named.
  constructor(readonly baseUrl = `https://host-${(hostCount += 1)}.p363.test`) {
    super();
  }

  getCapabilities = async () => ({});

  getAuthMetadata = async () => {
    throw new Error('no auth metadata');
  };

  getMediaConfig = () =>
    new Promise<Record<string, unknown>>((resolveRead, rejectRead) => {
      this.reads.push({ resolve: resolveRead, reject: rejectRead });
    });

  async answer(index: number, ok: boolean) {
    await act(async () => {
      if (ok) this.reads[index].resolve({ 'm.upload.size': 50_000_000 });
      else this.reads[index].reject(new Error('timeout'));
      await sleep(5);
    });
  }
}

let retryFromComposer: ((trigger: 'upload_button') => void) | undefined;
function Composer() {
  const availability = useMediaUploadAvailability();
  retryFromComposer = useOysterunMediaConfigRetry();
  return React.createElement('button', {
    'data-enabled': String(availability.enabled),
    'data-reason': availability.reason ?? '',
  });
}

const mount = async (baseUrl?: string) => {
  const mx = new FakeClient(baseUrl);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      React.createElement(
        MatrixClientProvider,
        { value: mx as never },
        React.createElement(ServerConfigsLoader, {
          children: (configs: { mediaConfig?: Record<string, unknown> }) =>
            React.createElement(MediaConfigProvider, { value: configs.mediaConfig ?? {} }, React.createElement(Composer)),
        })
      )
    );
    await sleep(5);
  });
  const plus = () => host.querySelector('button')!;
  return {
    mx,
    enabled: () => plus().getAttribute('data-enabled') === 'true',
    reason: () => plus().getAttribute('data-reason'),
    fire: async (fn: () => void) => {
      await act(async () => {
        fn();
        await sleep(5);
      });
    },
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
};
const failFirstRead = async () => {
  const view = await mount();
  assert.equal(view.mx.reads.length, 1, 'one read when the Chat is created');
  await view.mx.answer(0, false);
  assert.equal(view.enabled(), false);
  assert.equal(view.reason(), 'media_config_unavailable');
  return view;
};
const tapPlus = () => retryFromComposer!('upload_button');
const foreground = () => document.dispatchEvent(new dom.window.Event('visibilitychange'));
const pageShow = () => {
  const evt = new dom.window.Event('pageshow');
  Object.defineProperty(evt, 'persisted', { value: true });
  window.dispatchEvent(evt);
};
const online = () => window.dispatchEvent(new dom.window.Event('online'));

let cases = 0;
const failures: string[] = [];
const check = async (name: string, fn: () => Promise<void> | void) => {
  cases += 1;
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`FAIL ${name}: ${(error as Error).message.split('\n')[0]}`);
  }
};

// --- A. the controller -----------------------------------------------------------------------------------------
await check('controller: no read before the first read settled, one read at a time, none after success', async () => {
  let reads = 0;
  let loadedWith: unknown;
  const pending: Pending[] = [];
  const recovery = createOysterunMediaConfigRecovery({
    read: () => {
      reads += 1;
      return new Promise((res, rej) => pending.push({ resolve: res, reject: rej }));
    },
    onLoaded: (config) => {
      loadedWith = config;
    },
  });
  recovery.retry('foreground');
  assert.equal(reads, 0, 'the initial read is still running');
  recovery.settle(false);
  recovery.retry('upload_button');
  recovery.retry('foreground');
  recovery.retry('host_reachable');
  assert.equal(reads, 1, 'three triggers at once: one read');
  pending[0].reject(new Error('timeout'));
  await sleep(1);
  recovery.retry('foreground');
  assert.equal(reads, 2, 'after a failure the next trigger reads again');
  pending[1].resolve({ 'm.upload.size': 1 });
  await sleep(1);
  assert.deepEqual(loadedWith, { 'm.upload.size': 1, media_config_loaded: true });
  recovery.retry('upload_button');
  assert.equal(reads, 2, 'no read after success');
  const loadedAtStart = createOysterunMediaConfigRecovery({ read: async () => ({}), onLoaded: () => undefined });
  loadedAtStart.settle(true);
  loadedAtStart.retry('foreground');
});

// --- B. each trigger in the real loader ------------------------------------------------------------------------
for (const [name, trigger] of [
  ['tap on "+"', tapPlus],
  ['back to the foreground (visibilitychange)', foreground],
  ['back to the foreground (page restored from the back/forward cache)', pageShow],
  ['Host reachable again (browser online)', online],
] as const) {
  await check(`first read fails -> "+" disabled; ${name} reads again -> "+" available`, async () => {
    const view = await failFirstRead();
    await view.fire(trigger);
    assert.equal(view.mx.reads.length, 2, 'the trigger started one read');
    assert.equal(view.enabled(), false, 'still disabled while the read runs');
    await view.mx.answer(1, true);
    assert.equal(view.enabled(), true, '"+" available without reloading the Chat');
    await view.unmount();
  });
}
await check('Host reachable again (Matrix sync recovered from an error) reads again', async () => {
  const view = await failFirstRead();
  await view.fire(() => view.mx.emit('sync', SyncState.Reconnecting, SyncState.Syncing));
  assert.equal(view.mx.reads.length, 1, 'losing the connection is not a trigger');
  await view.fire(() => view.mx.emit('sync', SyncState.Syncing, SyncState.Error));
  assert.equal(view.mx.reads.length, 2);
  await view.mx.answer(1, true);
  assert.equal(view.enabled(), true);
  await view.unmount();
});

// --- C. repeat, single flight, no read after success -------------------------------------------------------------
await check('second read fails too -> "+" stays disabled with the same reason; the next trigger succeeds', async () => {
  const view = await failFirstRead();
  await view.fire(foreground);
  await view.mx.answer(1, false);
  assert.equal(view.enabled(), false);
  assert.equal(view.reason(), 'media_config_unavailable');
  await view.fire(tapPlus);
  assert.equal(view.mx.reads.length, 3);
  await view.mx.answer(2, true);
  assert.equal(view.enabled(), true);
  await view.unmount();
});
await check('several triggers while a read runs start one read', async () => {
  const view = await failFirstRead();
  await view.fire(() => {
    tapPlus();
    foreground();
    online();
    view.mx.emit('sync', SyncState.Syncing, SyncState.Error);
  });
  assert.equal(view.mx.reads.length, 2);
  await view.mx.answer(1, true);
  assert.equal(view.enabled(), true);
  await view.unmount();
});
await check('after success no trigger reads again', async () => {
  const view = await failFirstRead();
  await view.fire(online);
  await view.mx.answer(1, true);
  await view.fire(() => {
    tapPlus();
    foreground();
    pageShow();
    online();
    view.mx.emit('sync', SyncState.Syncing, SyncState.Error);
  });
  assert.equal(view.mx.reads.length, 2);
  await view.unmount();
});
await check('first read succeeds -> "+" available and no trigger reads again', async () => {
  const view = await mount();
  await view.mx.answer(0, true);
  assert.equal(view.enabled(), true);
  await view.fire(() => {
    tapPlus();
    foreground();
    online();
  });
  assert.equal(view.mx.reads.length, 1);
  await view.unmount();
});
await check('triggers while the first read is still running start no second read', async () => {
  const view = await mount();
  assert.equal(view.reason(), 'media_config_unavailable', 'loading: "+" disabled as before');
  await view.fire(() => {
    tapPlus();
    foreground();
    online();
  });
  assert.equal(view.mx.reads.length, 1);
  await view.mx.answer(0, true);
  assert.equal(view.enabled(), true);
  await view.unmount();
});
await check('each Chat (loader) has its own read: one failing does not touch another', async () => {
  const a = await failFirstRead();
  const b = await mount();
  await b.mx.answer(0, true);
  assert.equal(b.enabled(), true);
  await a.fire(foreground);
  assert.equal(a.mx.reads.length, 2);
  assert.equal(b.mx.reads.length, 1, 'the loaded Chat does not read again');
  await a.mx.answer(1, true);
  assert.equal(a.enabled(), true);
  await a.unmount();
  await b.unmount();
});
await check('an unmounted Chat ignores a late answer', async () => {
  const view = await failFirstRead();
  await view.fire(online);
  await view.unmount();
  await view.mx.answer(1, true);
});

// --- E. P639: switching Sessions of one Host ---------------------------------------------------------------------
await check('P639: back to a Session of the same Host -> "+" available at once while its new client reads again', async () => {
  const host = 'https://p639-same-host.test';
  const first = await mount(host);
  await first.mx.answer(0, true);
  assert.equal(first.enabled(), true);
  await first.unmount();
  const back = await mount(host);
  assert.equal(back.mx.reads.length, 1, 'the new client still reads the configuration');
  assert.equal(back.enabled(), true, 'no "loading" window after the switch');
  await back.mx.answer(0, true);
  assert.equal(back.enabled(), true);
  await back.unmount();
});
await check('P639: the read after the switch fails -> "+" stays available with the Host\'s last configuration', async () => {
  const host = 'https://p639-fail-after-switch.test';
  const first = await mount(host);
  await first.mx.answer(0, true);
  await first.unmount();
  const back = await mount(host);
  await back.mx.answer(0, false);
  assert.equal(back.enabled(), true);
  assert.equal(back.reason(), '');
  await back.unmount();
});
await check('P639: another Host does not reuse this Host\'s configuration', async () => {
  const first = await mount('https://p639-host-a.test');
  await first.mx.answer(0, true);
  await first.unmount();
  const other = await mount('https://p639-host-b.test');
  assert.equal(other.enabled(), false);
  assert.equal(other.reason(), 'media_config_unavailable');
  await other.mx.answer(0, true);
  assert.equal(other.enabled(), true);
  await other.unmount();
});
await check('P639: a configuration recovered after a failed first read is kept for the Host too', async () => {
  const host = 'https://p639-recovered.test';
  const first = await mount(host);
  await first.mx.answer(0, false);
  await first.fire(tapPlus);
  await first.mx.answer(1, true);
  assert.equal(first.enabled(), true);
  await first.unmount();
  const back = await mount(host);
  assert.equal(back.enabled(), true);
  await back.unmount();
});

// P712: the system chooser belongs to its opening composer, even after navigation.
await check('cancel keeps the draft and a late picker result stays with its opening room', async () => {
  const { createRoomFilePicker } = await import('../src/app/features/room/roomFilePicker');
  const a: File[] = [];
  const b: File[] = [];
  const first = createRoomFilePicker((files) => a.push(...files));
  first.pick();
  const canceledInput = document.querySelector<HTMLInputElement>('input[type=file]')!;
  canceledInput.dispatchEvent(new dom.window.Event('cancel'));
  assert.equal(canceledInput.isConnected, false);
  assert.deepEqual(a, []);
  first.pick();
  const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
  first.dispose();
  const second = createRoomFilePicker((files) => b.push(...files));
  assert.equal(input.isConnected, true);
  Object.defineProperty(input, 'files', { value: [new dom.window.File(['a'], 'a.txt')] });
  input.dispatchEvent(new dom.window.Event('change'));
  assert.equal(input.isConnected, false);
  assert.deepEqual(a.map((file) => file.name), ['a.txt']);
  assert.deepEqual(b, []);
  second.dispose();
  assert.equal(document.querySelector('input[type=file]'), null);
});

await check('a pre-disconnect policy reply cannot authorize a later connection', async () => {
  const { readMediaPolicy, observeMediaPolicy } = await import('../src/app/hooks/readMediaPolicy');
  const mx = new FakeClient();
  const limits: unknown[] = [];
  const stop = observeMediaPolicy(mx as never, (config) => limits.push(config['m.upload.size']));
  const stale = readMediaPolicy(mx as never);
  assert.equal(stale, readMediaPolicy(mx as never), 'cold requests share the same read');
  window.dispatchEvent(new dom.window.Event('offline'));
  const fresh = readMediaPolicy(mx as never);
  mx.reads[0].resolve({ 'm.upload.size': 512 });
  await assert.rejects(stale);
  assert.equal(readMediaPolicy(mx as never), fresh, 'late cleanup preserves the fresh read');
  mx.reads[1].resolve({ 'm.upload.size': 64 });
  await fresh;
  assert.deepEqual(limits, [64]);
  stop();
});

dom.window.close();
console.log(`# cases ${cases}`);
console.log(`# fail ${failures.length}`);
if (failures.length > 0) process.exit(1);
console.log('PASS P363 media config recovery');
process.exit(0);
