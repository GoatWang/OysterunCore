import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { ManagedCustomAddressField, CUSTOM_ADDRESS_UNAVAILABLE, CUSTOM_ADDRESS_WARNING } from './ManagedCustomAddress';

// P484: the Host Preferences "Custom address" field, rendered with a stand-in Host (Cloud answers through it).
const MANAGED = 'https://h-abcd2345efgh5672.tunnel.oysterun.com';
const state = (extra: Record<string, unknown> = {}) => ({
  managed_endpoint: MANAGED,
  custom_name: null,
  custom_hostname: null,
  custom_endpoint: null,
  public_endpoint: MANAGED,
  next_change_at: null,
  ...extra,
});
const hostError = (status: number, error: string) => Object.assign(new Error(error), { status, data: { error } });
const settle = async () => {
  for (let i = 0; i < 6; i += 1) await act(async () => { await Promise.resolve(); });
};

async function mount(
  request: (path: string, init?: RequestInit) => Promise<unknown>,
  onCopy: (value: string, label: string) => void = () => undefined
) {
  const calls: Array<[string, string]> = [];
  (globalThis as any).__p484Runtime = {
    request: (path: string, init?: RequestInit) => {
      calls.push([init?.method || 'GET', path]);
      return request(path, init);
    },
  };
  let view!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    view = TestRenderer.create(
      <ManagedCustomAddressField managedEndpoint={MANAGED} refreshKey={1} disabled={false} onCopy={onCopy} />
    );
  });
  await settle();
  const byId = (id: string) => view.root.findAll((node) => node.props.id === id)[0];
  const text = (id: string) => {
    const node = byId(id);
    return node ? [node.children].flat(3).join('') : null;
  };
  const type = async (value: string) => {
    await act(async () => byId('host-custom-name-input').props.onChange({ target: { value } }));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 450)); });
    await settle();
  };
  return { view, calls, byId, text, type };
}

test('no custom name: no permanent warning line (P820), live preview, availability, then Save enabled', async () => {
  const m = await mount(async (path) => {
    if (path === '/dev/preferences/custom-name') return { state: state() };
    if (path.startsWith('/dev/preferences/custom-name/availability')) {
      return { name: 'my-mac', endpoint: 'https://my-mac.tunnel.oysterun.com', available: true, code: null, current: false, held_by_this_host: false };
    }
    throw new Error(path);
  });
  assert.equal(m.byId('host-custom-name-warning'), undefined, 'P820 removes permanent 4-line warning under Save');
  assert.equal(m.byId('host-custom-name-save-btn').props.disabled, true);
  assert.equal(m.byId('host-custom-name-remove-btn'), undefined, 'no Remove without a custom name');
  await m.type('My-Mac ');
  assert.match(m.text('host-custom-name-preview') || '', /^https:\/\/my-mac\.tunnel\.oysterun\.com — Available\.$/);
  assert.equal(m.byId('host-custom-name-save-btn').props.disabled, false);
  assert.deepEqual(m.calls.at(-1), ['GET', '/dev/preferences/custom-name/availability?name=my-mac']);
});

test('format errors are explained at once without asking Cloud; a taken name says "Name already taken."', async () => {
  const m = await mount(async (path) => {
    if (path === '/dev/preferences/custom-name') return { state: state() };
    return { name: 'admin', endpoint: '', available: false, code: 'custom_name_taken', current: false, held_by_this_host: false };
  });
  await m.type('my--mac');
  assert.match(m.text('host-custom-name-preview') || '', /Do not use two hyphens in a row\.$/);
  assert.equal(m.calls.filter(([, p]) => p.includes('availability')).length, 0);
  await m.type('admin');
  assert.match(m.text('host-custom-name-preview') || '', /Name already taken\.$/);
  assert.equal(m.byId('host-custom-name-save-btn').props.disabled, true);
});

test('with a custom name: the full-address line shows it with the only custom-address Copy, and Remove; change limit shows when it can change again', async () => {
  const next = new Date(Date.now() + 3_600_000).toISOString();
  const m = await mount(async () => ({
    state: state({ custom_name: 'my-mac', custom_hostname: 'my-mac.tunnel.oysterun.com', custom_endpoint: 'https://my-mac.tunnel.oysterun.com', public_endpoint: 'https://my-mac.tunnel.oysterun.com', next_change_at: next }),
  }));
  // P584 (Owner 2026-11-15, design state 3): no separate read-only custom endpoint row.
  assert.equal(Boolean(m.byId('host-custom-endpoint')), false, 'no separate custom endpoint row');
  assert.equal(m.view.root.findAll((node) => node.type === 'button' && [node.props.children].flat().join('') === 'Copy').length, 1);
  assert.equal(m.byId('host-custom-name-copy-btn').props.disabled, false);
  assert.ok(m.byId('host-custom-name-remove-btn'));
  assert.equal(m.byId('host-custom-name-input').props.disabled, true);
  assert.match(m.text('host-custom-name-preview') || '', /^You can change it again after .+\.$/);
});

test('Cloud unreachable: the field is disabled with the notice', async () => {
  const m = await mount(async () => { throw hostError(503, 'cloud_unreachable'); });
  assert.equal(m.byId('host-custom-name-input').props.disabled, true);
  assert.equal(m.text('host-custom-name-preview'), CUSTOM_ADDRESS_UNAVAILABLE);
});

// P574: a Cloud without the custom-name API answers 404 (FastAPI "Not Found"); the Host passes it on.
test('Cloud without custom names (404): the field is disabled and says the service does not offer it yet', async () => {
  const m = await mount(async () => { throw hostError(404, 'Not Found'); });
  assert.equal(m.byId('host-custom-name-input').props.disabled, true);
  assert.equal(m.byId('host-custom-name-save-btn').props.disabled, true);
  assert.equal(m.text('host-custom-name-preview'), 'Custom addresses are not available on this Oysterun service yet.');
});

test('P825 H22: a network error (no Host answer) shows translated Host connection error instead of blaming Cloud', async () => {
  const m = await mount(async () => { throw new TypeError('Failed to fetch'); });
  assert.equal(m.byId('host-custom-name-input').props.disabled, true);
  assert.equal(
    m.text('host-custom-name-preview'),
    "Couldn't reach the Host (Failed to fetch). Check your connection and try again."
  );
});

// P574 (Verifier 1 note): Cloud's own 404 connectivity_route_not_found is not "Cloud lacks the feature".
test('a 404 connectivity_route_not_found keeps its own message, not the "not available yet" text', async () => {
  const notYet = 'Custom addresses are not available on this Oysterun service yet.';
  const onLoad = await mount(async () => { throw hostError(404, 'connectivity_route_not_found'); });
  assert.equal(onLoad.text('host-custom-name-preview'), 'A custom address needs a Ready Oysterun Managed Endpoint.');
  const onSave = await mount(async (path, init) => {
    if (path === '/dev/preferences/custom-name' && init?.method === 'PUT') throw hostError(404, 'connectivity_route_not_found');
    if (path === '/dev/preferences/custom-name') return { state: state() };
    return { name: 'my-mac', endpoint: '', available: true, code: null, current: false, held_by_this_host: false };
  });
  await onSave.type('my-mac');
  await act(async () => onSave.byId('host-custom-name-save-btn').props.onClick());
  await settle();
  assert.equal(onSave.text('host-custom-name-status'), 'A custom address needs a Ready Oysterun Managed Endpoint.');
  assert.notEqual(onSave.text('host-custom-name-status'), notYet);
});

// P584 (Owner 2026-11-15): the full-address line and its Copy, in the three states of the Owner's design.
const textOf = (node: unknown): string =>
  typeof node === 'string' ? node : Array.isArray(node) ? node.map(textOf).join('') : (node as { children?: unknown[] })?.children ? textOf((node as { children: unknown[] }).children) : '';
const fullLine = (m: Awaited<ReturnType<typeof mount>>) => textOf(m.byId('host-custom-name-full')).replace(/\s+/g, ' ').trim();

test('P584 unavailable (Cloud without custom names): example name greyed, Copy disabled', async () => {
  const m = await mount(async () => { throw hostError(404, 'Not Found'); });
  assert.equal(fullLine(m), 'Full address: my-host.tunnel.oysterun.com');
  assert.equal(m.view.root.findAll((node) => node.props.className === 'p584-custom-address-example').length, 1);
  assert.equal(m.byId('host-custom-name-copy-btn').props.disabled, true);
  assert.equal(m.text('host-custom-name-preview'), 'Custom addresses are not available on this Oysterun service yet.');
});

test('P584 typing an unsaved name: the line follows each keystroke and Copy stays disabled', async () => {
  const m = await mount(async (path) => {
    if (path === '/dev/preferences/custom-name') {
      return { state: state({ custom_name: 'old-mac', custom_hostname: 'old-mac.tunnel.oysterun.com', custom_endpoint: 'https://old-mac.tunnel.oysterun.com', public_endpoint: 'https://old-mac.tunnel.oysterun.com' }) };
    }
    return { name: 'jeremy-mac', endpoint: 'https://jeremy-mac.tunnel.oysterun.com', available: true, code: null, current: false, held_by_this_host: false };
  });
  await m.type('jeremy');
  assert.equal(fullLine(m), 'Full address: jeremy.tunnel.oysterun.com');
  await m.type('jeremy-mac');
  assert.equal(fullLine(m), 'Full address: jeremy-mac.tunnel.oysterun.com');
  assert.equal(m.byId('host-custom-name-save-btn').props.disabled, false, 'the new name can be saved');
  assert.equal(m.byId('host-custom-name-copy-btn').props.disabled, true, 'an unsaved name cannot be copied');
});

test('P584 saved and active: Copy is enabled and copies the exact https address', async () => {
  const copied: Array<[string, string]> = [];
  const active = 'https://jeremy-mac.tunnel.oysterun.com';
  const m = await mount(async (path) => {
    if (path === '/dev/preferences/custom-name') {
      return { state: state({ custom_name: 'jeremy-mac', custom_hostname: 'jeremy-mac.tunnel.oysterun.com', custom_endpoint: active, public_endpoint: active }) };
    }
    throw new Error(path);
  }, (value, label) => copied.push([value, label]));
  assert.equal(fullLine(m), 'Full address: jeremy-mac.tunnel.oysterun.com');
  assert.equal(Boolean(m.byId('host-custom-endpoint')), false, 'the full-address line is the only place the custom address shows');
  assert.equal(m.byId('host-custom-name-copy-btn').props.disabled, false);
  await act(async () => m.byId('host-custom-name-copy-btn').props.onClick());
  assert.deepEqual(copied, [[active, 'Custom address']]);
});

test('a refused Save shows the reason and keeps the page', async () => {
  const m = await mount(async (path, init) => {
    if (path === '/dev/preferences/custom-name' && init?.method === 'PUT') throw hostError(409, 'custom_name_taken');
    if (path === '/dev/preferences/custom-name') return { state: state() };
    return { name: 'my-mac', endpoint: '', available: true, code: null, current: false, held_by_this_host: false };
  });
  await m.type('my-mac');
  await act(async () => m.byId('host-custom-name-save-btn').props.onClick());
  await settle();
  assert.equal(m.text('host-custom-name-status'), 'Name already taken.');
  assert.deepEqual(m.calls.find(([method]) => method === 'PUT'), ['PUT', '/dev/preferences/custom-name']);
});
