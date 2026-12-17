import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { MachineStats, formatUptime, type MachineSample } from './MachineStats';

const settle = async (ms = 5) => { await new Promise((resolve) => setTimeout(resolve, ms)); };
const GB = 1024 ** 3;

function sample(over: Partial<MachineSample> = {}): MachineSample {
  return {
    sampled_at: '2026-11-19T06:20:00Z', interval_ms: 2000, platform: 'darwin', os_name: 'Darwin', cpu_model: 'Apple M4',
    core_count: 2, uptime_s: 4 * 86400 + 19 * 3600, load: [3.58, 3.66, 4.12], total_memory: 16 * GB, session_count: 1,
    cpu: { total_percent: 40, cores: [{ user_percent: 50, system_percent: 10 }, { user_percent: 15, system_percent: 5 }] },
    memory: { total: 16 * GB, used: 10 * GB, app: 6 * GB, wired: 2 * GB, compressed: 2 * GB, cache: 4 * GB, free: 0.1 * GB, available: 5 * GB },
    swap: { total: 5 * GB, used: 4 * GB },
    processes: { total: 690, sort: 'cpu', rows: [
      { pid: 400, ppid: 1, name: 'Safari', cpu_percent: 40, rss_bytes: 500 * 1024 ** 2, oysterun: null },
      { pid: 200, ppid: 100, name: 'claude', cpu_percent: 30, rss_bytes: 300 * 1024 ** 2, oysterun: { kind: 'session', session_id: 's1', session_name: 'Daily', provider: 'claude' } },
      { pid: 201, ppid: 200, name: 'zsh', cpu_percent: 50, rss_bytes: 20 * 1024 ** 2, oysterun: { kind: 'session_tool', session_id: 's1', session_name: 'Daily', provider: 'claude' } },
      { pid: 100, ppid: 1, name: 'node', cpu_percent: 2, rss_bytes: 90 * 1024 ** 2, oysterun: { kind: 'host', session_id: null, session_name: null, provider: null } },
    ] },
    ...over,
  };
}

async function mount(respond: (path: string) => unknown, width = 1280) {
  window.innerWidth = width;
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  const calls: string[] = [];
  const request = async <T,>(path: string) => { calls.push(path); return respond(path) as T; };
  await act(async () => { root.render(<MachineStats request={request} />); await settle(); });
  const click = async (selector: string) => { const node = host.querySelector<HTMLElement>(selector); assert.ok(node, selector); await act(async () => { node.click(); await settle(); }); };
  return { host, calls, click, close: async () => { await act(async () => root.unmount()); host.remove(); } };
}
const text = (host: HTMLElement, selector: string) => host.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim();

test('P602 Machine: first read says Measuring, the next read fills the cores', async () => {
  let reads = 0;
  const view = await mount(() => (++reads === 1 ? sample({ cpu: null }) : sample()));
  assert.equal(text(view.host, '[data-machine-cpu="measuring"]'), 'Measuring…');
  await act(async () => { await settle(1100); });
  assert.equal(view.host.querySelectorAll('.machine-core').length, 2);
  assert.equal(text(view.host, '[data-machine-card="cpu"] .machine-card-total'), '40%');
  assert.match(text(view.host, '.machine-load') || '', /Load 3\.58 · 3\.66 · 4\.12 \(1 \/ 5 \/ 15 min, 2 cores\)/);
  assert.match(text(view.host, '[data-machine-summary]') || '', /Apple M4 · 2 cores · .* · Darwin · up 4 d 19 h/);
  assert.ok(view.calls.every((path) => path === '/usage/machine?sort=cpu&limit=15'));
  await view.close();
});

test('P602 Machine: memory breakdown, swap, Session labels, tools under their Session, name only', async () => {
  const view = await mount(() => sample());
  assert.match(text(view.host, '[data-machine-card="memory"]') || '', /Apps.*Wired.*Compressed.*Cache.*Free.*Available for new work/);
  assert.match(text(view.host, '[data-machine-swap]') || '', /^Swap .* of /);
  const rows = [...view.host.querySelectorAll('.machine-process-table tbody tr')];
  assert.deepEqual(rows.map((row) => row.getAttribute('data-machine-pid')), ['400', '200', '201', '100']);
  assert.match(text(view.host, '[data-machine-pid="200"]') || '', /claude Claude · Daily/);
  assert.match(text(view.host, '[data-machine-pid="201"]') || '', /zsh tool of Daily/);
  assert.ok(view.host.querySelector('[data-machine-pid="201"]')?.classList.contains('machine-row-tool'));
  assert.match(text(view.host, '[data-machine-pid="100"]') || '', /node Oysterun Host/);
  assert.equal(view.host.querySelector('[data-machine-pid="400"]')?.classList.contains('machine-row-oysterun'), false);
  assert.equal(text(view.host, '.machine-show-all'), 'Show all (690)');
  await view.close();
});

test('P602 Machine: sort by Memory, Show all, Pause stops updates and Resume continues', async () => {
  const view = await mount(() => sample());
  await view.click('[aria-label="Sort processes"] button:last-child');
  assert.equal(view.calls.at(-1), '/usage/machine?sort=memory&limit=15');
  await view.click('.machine-show-all');
  assert.equal(view.calls.at(-1), '/usage/machine?sort=memory&limit=all');
  await view.click('[data-machine-pause]');
  assert.match(text(view.host, '[data-machine-status]') || '', /^Paused · showing /);
  const count = view.calls.length;
  await act(async () => { await settle(2300); });
  assert.equal(view.calls.length, count, 'no reads while paused');
  await view.click('[data-machine-pause]');
  assert.ok(view.calls.length > count);
  assert.match(text(view.host, '[data-machine-status]') || '', /^Live · every 2 s · updated /);
  await view.close();
});

test('P602 Machine: no Session note, partial failure, all failed, Linux without compressed, no swap', async () => {
  const partial = await mount(() => sample({ session_count: 0, processes: { error: 'timeout' } }));
  assert.match(text(partial.host, '[data-machine-processes="error"]') || '', /process list could not be read \(timeout\)\. CPU and memory are still current/);
  assert.ok(partial.host.querySelector('[data-machine-card="memory"]'));
  await partial.close();
  const none = await mount(() => sample({ session_count: 0 }));
  assert.match(text(none.host, '[data-machine-no-session]') || '', /No Session is running now/);
  await none.close();
  const linux = await mount(() => sample({ platform: 'linux', os_name: 'Linux', memory: { total: 8 * GB, used: 5 * GB, app: null, wired: null, compressed: null, cache: 2 * GB, free: 0.5 * GB, available: 3 * GB }, swap: { total: 0, used: 0 } }));
  assert.doesNotMatch(text(linux.host, '[data-machine-card="memory"]') || '', /Compressed|Wired|Apps/);
  assert.equal(text(linux.host, '[data-machine-swap]'), 'No swap');
  await linux.close();
  const broken = await mount(() => ({ ...sample(), cpu: { error: 'unsupported_platform:win32' }, memory: { error: 'unsupported_platform:win32' }, swap: { error: 'unsupported_platform:win32' }, processes: { error: 'unsupported_platform:win32' } }));
  assert.match(text(broken.host, '[data-machine-state="error"]') || '', /Machine status could not be read\. unsupported_platform:win32 No change was made to this machine\.\s*Try again/);
  await broken.close();
  const offline = await mount(() => { throw new Error('Host unreachable'); });
  assert.match(text(offline.host, '[data-machine-state="error"]') || '', /Host unreachable/);
  await offline.close();
});

test('P602 Machine: phone width hides the PID column and asks for 12 rows', async () => {
  const view = await mount(() => sample(), 390);
  assert.deepEqual([...view.host.querySelectorAll('.machine-process-table th')].map((th) => th.textContent), ['Program', 'CPU', 'Memory']);
  assert.equal(view.calls[0], '/usage/machine?sort=cpu&limit=12');
  await view.close();
  window.innerWidth = 1280;
  assert.equal(formatUptime(125), '2 min');
  assert.equal(formatUptime(3 * 3600 + 60), '3 h 1 min');
});
