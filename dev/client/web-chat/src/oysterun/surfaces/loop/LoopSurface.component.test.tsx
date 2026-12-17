import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { LoopSurface } from './LoopSurface';
import { loopTestNotices, p506SettingsResync } from './LoopSurface.test-support';

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: Error) => void;
};

const deferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, reject, resolve };
};

const row = (id: string, enabled = false) => ({
  id,
  interval_token: '1h',
  command_text: `command ${id}`,
  enabled,
});

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

// P573: the Host's time zone, as the Host injects it into the page (#host-system-timezone-json).
const setHostZone = (zone: string) => {
  document.getElementById('host-system-timezone-json')?.remove();
  const field = document.createElement('script');
  field.id = 'host-system-timezone-json';
  field.type = 'application/json';
  field.textContent = JSON.stringify(zone);
  document.head.append(field);
};
// A Host zone that differs from this machine's (browser) zone, without daylight saving.
const OTHER_HOST_ZONE =
  Intl.DateTimeFormat().resolvedOptions().timeZone === 'Pacific/Honolulu' ? 'Asia/Tokyo' : 'Pacific/Honolulu';

const mount = async (overrides: Record<string, unknown> = {}) => {
  if (!document.getElementById('host-system-timezone-json')) setHostZone('UTC');
  let rows = [row('a'), row('b')];
  const toggles: Array<{ id: string; enabled: boolean; pending: Deferred<unknown> }> = [];
  const runtime = {
    chatPath: '/app/sessions/session-1/chat',
    create: async () => ({}),
    delete: async () => undefined,
    list: async () => rows,
    toggle: (id: string, enabled: boolean) => {
      const pending = deferred<unknown>();
      toggles.push({ id, enabled, pending });
      return pending.promise;
    },
    update: async () => ({}),
    ...overrides,
  };
  Object.assign(globalThis.window, { confirm: () => true });
  Object.assign(globalThis, { __p273LoopTestRuntime: runtime });
  loopTestNotices.length = 0;
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <MemoryRouter>
        <LoopSurface />
      </MemoryRouter>
    );
    await settle();
  });
  return { runtime, setRows: (next: typeof rows) => (rows = next), toggles, tree };
};

const toggleButtons = (tree: TestRenderer.ReactTestRenderer) =>
  tree.root.findAll((node) => node.type === 'button' && node.props.role === 'switch');

test('distinct Loop rows may update concurrently while the same row stays guarded', async () => {
  const mounted = await mount();
  await act(async () => {
    toggleButtons(mounted.tree)[0].props.onClick();
    await settle();
  });
  await act(async () => {
    // Calling the already-pending row handler proves the guard independently
    // of the disabled presentation; the other row must still start.
    toggleButtons(mounted.tree)[0].props.onClick();
    toggleButtons(mounted.tree)[1].props.onClick();
    await settle();
  });
  assert.deepEqual(
    mounted.toggles.map(({ id, enabled }) => ({ id, enabled })),
    [
      { id: 'a', enabled: true },
      { id: 'b', enabled: true },
    ]
  );
  await act(async () => {
    mounted.toggles[0].pending.resolve(row('a', true));
    mounted.toggles[1].pending.resolve(row('b', true));
    await Promise.all(mounted.toggles.map(({ pending }) => pending.promise));
    await settle();
  });
  mounted.tree.unmount();
});

test('toggle failure reloads backend truth and retains the mutation error', async () => {
  const mounted = await mount();
  await act(async () => {
    toggleButtons(mounted.tree)[0].props.onClick();
    await settle();
    mounted.toggles[0].pending.reject(new Error('toggle rejected'));
    try {
      await mounted.toggles[0].pending.promise;
    } catch {}
    await settle();
  });
  assert.deepEqual(loopTestNotices.at(-1), { message: 'toggle rejected', error: true });
  mounted.tree.unmount();
});

test('canceling a Loop editor clears its local validation error', async () => {
  const mounted = await mount();
  const newButton = mounted.tree.root.findByProps({ 'aria-label': 'New loop' });
  await act(async () => {
    newButton.props.onClick();
    await settle();
  });
  const editor = mounted.tree.root.findByProps({ 'data-oysterun-session-loop-editor': 'new' });
  await act(async () => {
    editor.findByType('form').props.onSubmit({ preventDefault: () => undefined });
    await settle();
  });
  assert.equal(loopTestNotices.at(-1)?.error, true);
  await act(async () => {
    editor
      .findAll((node) => node.type === 'button' && node.children.join('') === 'Cancel')[0]
      .props.onClick();
    await settle();
  });
  assert.equal(mounted.tree.root.findAllByProps({ 'data-oysterun-session-loop-editor': 'new' }).length, 0);
  mounted.tree.unmount();
});

test('normal disabled reasons do not render the unavailable-definition label', async () => {
  const mounted = await mount({
    list: async () => [{ ...row('a'), suspension_reason: 'owner_disabled' }],
  });
  assert.equal(mounted.tree.root.findAllByProps({ className: 'oysterun-loop-reason' }).length, 0);
  mounted.tree.unmount();
});

test('P573: Loop Last and Next show the Host time zone, named, also when the browser is in another zone', async () => {
  const last = '2026-11-14T01:02:00.000Z';
  const next = '2026-11-14T03:04:00.000Z';
  const hostZone = OTHER_HOST_ZONE;
  setHostZone(hostZone);
  const format = (value: string) =>
    `${new Intl.DateTimeFormat('en-US', {
      timeZone: hostZone,
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(value))} (${hostZone})`;
  const mounted = await mount({
    list: async () => [{ ...row('a'), last_run_at: last, next_run_at: next }],
  });
  const readText = (value: unknown): string => {
    if (typeof value === 'string' || typeof value === 'number') return String(value);
    if (Array.isArray(value)) return value.map(readText).join('');
    if (value && typeof value === 'object' && 'children' in value) {
      return readText((value as { children?: unknown }).children);
    }
    return '';
  };
  const text = readText(mounted.tree.toJSON());
  assert.ok(text.includes(`Last ${format(last)}`));
  assert.ok(text.includes(`Next ${format(next)}`));
  assert.doesNotMatch(text, /2026-11-14T0[13]:0[24]:00\.000Z/);
  setHostZone('UTC');
  mounted.tree.unmount();
});

test('failed Refresh retains the error without a false success message', async () => {
  let calls = 0;
  const mounted = await mount({
    list: async () => {
      calls += 1;
      if (calls === 1) return [row('a')];
      throw new Error('refresh rejected');
    },
  });
  await act(async () => {
    mounted.tree.root.findByProps({ 'aria-label': 'Refresh loops' }).props.onClick();
    await settle();
  });
  assert.deepEqual(loopTestNotices, [{ message: 'refresh rejected', error: true }]);
  mounted.tree.unmount();
});

test('successful Refresh reports success only after the list resolves', async () => {
  const mounted = await mount();
  await act(async () => {
    mounted.tree.root.findByProps({ 'aria-label': 'Refresh loops' }).props.onClick();
    await settle();
  });
  assert.deepEqual(loopTestNotices.at(-1), {
    message: 'Loops refreshed.',
    error: false,
  });
  mounted.tree.unmount();
});

test('New clears a stale list error before opening the editor', async () => {
  const mounted = await mount({ list: async () => Promise.reject(new Error('stale list error')) });
  assert.deepEqual(loopTestNotices.at(-1), { message: 'stale list error', error: true });
  await act(async () => {
    mounted.tree.root.findByProps({ 'aria-label': 'New loop' }).props.onClick();
    await settle();
  });
  assert.equal(
    mounted.tree.root.findAllByProps({ 'data-oysterun-session-loop-editor': 'new' }).length,
    1
  );
  mounted.tree.unmount();
});

test('P506 G7: a settings change elsewhere reads the list again and keeps an open editor', async () => {
  let reads = 0;
  let rows = [row('a')];
  const mounted = await mount({
    list: async () => {
      reads += 1;
      return rows;
    },
  });
  assert.equal(p506SettingsResync.scope, 'loops');
  assert.equal(reads, 1);
  await act(async () => {
    mounted.tree.root.findByProps({ 'aria-label': 'New loop' }).props.onClick();
    await settle();
  });
  rows = [row('a'), row('made-elsewhere')];
  await act(async () => {
    p506SettingsResync.reload?.();
    await settle();
  });
  assert.equal(reads, 2, 'one read for the push');
  assert.equal(mounted.tree.root.findAllByProps({ 'data-oysterun-session-loop-editor': 'new' }).length, 1, 'the editor stays open');
  await act(async () => {
    mounted.tree.root
      .findAll((node) => node.type === 'button' && node.children.join('') === 'Cancel')[0]
      .props.onClick();
    await settle();
  });
  const text = JSON.stringify(mounted.tree.toJSON());
  assert.match(text, /command made-elsewhere/, 'the Loop made elsewhere is listed');
  mounted.tree.unmount();
});

test('P573: the Loop editor shows and saves Start/End in the Host time zone, named, not the browser zone', async () => {
  const hostZone = OTHER_HOST_ZONE;
  setHostZone(hostZone);
  const created: unknown[] = [];
  const mounted = await mount({
    create: async (payload: unknown) => {
      created.push(payload);
      return {};
    },
  });
  await act(async () => {
    mounted.tree.root.findByProps({ 'aria-label': 'New loop' }).props.onClick();
    await settle();
  });
  const editor = () => mounted.tree.root.findByProps({ 'data-oysterun-session-loop-editor': 'new' });
  const field = (name: string) =>
    editor().find((node) => node.type === 'input' && String(node.props.id).endsWith(`-${name}`));
  const labels = editor()
    .findAll((node) => node.type === 'span')
    .map((node) => node.children.filter((child) => typeof child === 'string').join(''));
  assert.ok(labels.includes(`Start time (${hostZone})`), `the zone is named: ${labels.join(' | ')}`);
  assert.ok(labels.includes(`End time (${hostZone})`));
  // The default Start is now as the Host's clock shows it.
  const hostNow = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: hostZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit' })
      .formatToParts(new Date())
      .map((part) => [part.type, part.value])
  );
  assert.ok(
    String(field('start').props.value).startsWith(`${hostNow.year}-${hostNow.month}-${hostNow.day}T${hostNow.hour}:`),
    `default Start ${field('start').props.value} is the Host's now`
  );
  const command = editor().find((node) => node.type === 'textarea');
  await act(async () => command.props.onChange({ target: { value: 'summarize' } }));
  await act(async () => field('start').props.onChange({ target: { value: '2026-11-20T09:00' } }));
  await act(async () => field('end').props.onChange({ target: { value: '2026-11-20T21:00' } }));
  await act(async () => {
    editor().findByType('form').props.onSubmit({ preventDefault: () => undefined });
    await settle();
  });
  const expected = (wall: string) => {
    // The Host-zone wall time as an instant (fixed-offset zone: Honolulu -10:00, Tokyo +09:00).
    const offsetHours = hostZone === 'Pacific/Honolulu' ? -10 : 9;
    return new Date(Date.parse(`${wall}:00.000Z`) - offsetHours * 3600_000).toISOString();
  };
  assert.equal(created.length, 1);
  assert.equal((created[0] as { start_at: string }).start_at, expected('2026-11-20T09:00'));
  assert.equal((created[0] as { end_at: string }).end_at, expected('2026-11-20T21:00'));
  setHostZone('UTC');
  mounted.tree.unmount();
});
