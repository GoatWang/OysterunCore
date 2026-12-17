import assert from 'node:assert/strict';
import React from 'react';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import { TerminalSurface } from '../../src/oysterun/surfaces/terminal/TerminalSurface';

export async function run() {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(React.createElement(TerminalSurface));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  assert(host.querySelector('.terminal-screen .xterm'), 'mounted surface creates xterm inside terminal-screen');
  assert.equal(globalThis.__p460Sockets.length, 1, 'mounted surface opens one terminal stream socket');
  const socket = globalThis.__p460Sockets[0];
  assert.deepEqual(
    socket.protocols,
    ['oysterun-terminal-v1', 'oysterun-dashboard-token.test-token'],
    'mounted terminal presents dashboard auth outside the WebSocket URL'
  );
  await act(async () => {
    socket.onmessage?.({ data: JSON.stringify({ type: 'seed', data: '$ ' }) });
    globalThis.__p460Terminal.type('echo mounted-echo\r');
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  assert.match(host.querySelector('.xterm')?.textContent ?? '', /mounted-echo/, 'typed input is echoed in real mounted xterm path');
  socket.drop();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 550));
  });
  assert.equal(globalThis.__p460Sockets.length, 2, 'a dropped live stream starts a fresh reconnect budget and socket');
  const reconnected = globalThis.__p460Sockets[1];
  await act(async () => {
    reconnected.onmessage?.({ data: JSON.stringify({ type: 'seed', data: '$ reconnected\r\n' }) });
    globalThis.__p460Terminal.type('echo after-reconnect\r');
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  assert.match(host.querySelector('.xterm')?.textContent ?? '', /after-reconnect/, 'reconnected mount echoes typed input');
  await act(async () => {
    reconnected.drop(4004);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  assert(host.querySelector<HTMLElement>('.terminal-card')?.hidden, 'failure state hides the mounted terminal card');
  assert(host.querySelector('.terminal-screen .xterm'), 'failure state keeps xterm mounted for Retry');
  assert.equal(host.querySelectorAll('.terminal-connect-failure').length, 1, 'failure state shows one Retry panel');
  await act(async () => {
    globalThis.__p460CollectionChange?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  assert.equal(globalThis.__p460Sockets.length, 3, 'a returning collection reconnects the same tab after fast retries ended');
  const restored = globalThis.__p460Sockets[2];
  assert.match(restored.url, /open=0/, 'restart recovery rejoins without taking shared size ownership');
  await act(async () => {
    restored.onmessage?.({ data: JSON.stringify({ type: 'seed', data: '$ restored\r\n' }) });
    globalThis.__p460Terminal.type('echo after-host-return\r');
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  assert.match(host.querySelector('.xterm')?.textContent ?? '', /after-host-return/, 'collection-driven recovery echoes typed input');
  await act(async () => {
    restored.onmessage?.({ data: JSON.stringify({ type: 'size', owner: false, cols: 120, rows: 40 }) });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  assert.match(host.textContent ?? '', /Sized by another device/, 'follower size is visible while the tab is live');
  const sentBeforeClaim = restored.sent.length;
  await act(async () => {
    globalThis.__p460Terminal.type('echo reclaim-size\r');
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  assert.equal(typeof restored.sent[sentBeforeClaim], 'string', 'follower input sends its current local resize first');
  assert.match(restored.sent[sentBeforeClaim], /"type":"resize"/, 'follower input refreshes dimensions before claiming size');
  assert(restored.sent[sentBeforeClaim + 1] instanceof Uint8Array, 'typed bytes follow the resize claim dimensions');
  await act(async () => {
    restored.onmessage?.({ data: JSON.stringify({
      type: 'state',
      terminal: { terminal_id: 't1', state: 'closed', cwd: '/', exit_code: 0, error: '', name: 'Shell 1', started_at: '2026-01-01T00:00:00Z', last_activity_at: '2026-01-01T00:00:00Z', process_running: false, process_name: '', device_count: 0, slot: 1 },
    }) });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  assert.doesNotMatch(host.textContent ?? '', /Sized by another device/, 'closed empty state clears stale shared sizing');
  const emptyCard = host.querySelector<HTMLElement>('.terminal-card');
  assert(emptyCard?.hidden, 'empty state keeps terminal-screen mounted but hides its card');
  assert(host.querySelector('.terminal-screen .xterm'), 'empty state keeps xterm mounted');
  assert.equal(host.querySelector('.xterm')?.textContent ?? '', '', 'empty state clears old terminal output');
  assert.equal(host.querySelectorAll('.terminal-empty').length, 1, 'empty state is the only visible terminal panel');
  await act(async () => root.unmount());
  host.remove();
}

