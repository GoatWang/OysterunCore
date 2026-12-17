import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { OysterunSkillsReminder, OysterunSkillsSection, useOysterunSkills, type OysterunSkillsStatus } from './OysterunSkillsSection';

const settle = async () => { await new Promise((resolve) => setTimeout(resolve, 5)); };
const row = (root: string, providers: string[], state: string, extra = {}) => ({ root, providers, target: `/r/x/${root}/Oysterun`, state, ...extra });
const folder = (name: string, skills: unknown[]) => ({ path: `/r/${name}`, name, source: 'browser_root', skills });

function baseStatus(): OysterunSkillsStatus {
  return {
    browse_root: '/r', updatable: 3, checked_at: '2026-11-19T06:20:00Z', host_version: '1.6.0-beta.44',
    totals: { up_to_date: 1, outdated: 3, not_installed: 7, not_owned: 1, modified: 0, unreadable: 0 },
    job: null, reminder: { visible: true, version: '1.6.0-beta.44' },
    folders: [
      folder('Team', [row('.claude/skills', ['claude'], 'up_to_date'), row('.codex/skills', ['codex'], 'not_installed'), row('.grok/skills', ['xai'], 'not_installed'), row('.agents/skills', ['agy', 'opencode'], 'not_installed')]),
      folder('Daily', [row('.claude/skills', ['claude'], 'outdated', { files_differ: 12 }), row('.codex/skills', ['codex'], 'outdated', { files_differ: 1 }), row('.grok/skills', ['xai'], 'not_installed'), row('.agents/skills', ['agy', 'opencode'], 'outdated', { files_differ: 9 })]),
      folder('Legacy', [row('.claude/skills', ['claude'], 'not_owned', { reason: 'missing_oysterun_ownership_marker' }), row('.codex/skills', ['codex'], 'not_installed'), row('.grok/skills', ['xai'], 'not_installed'), row('.agents/skills', ['agy', 'opencode'], 'not_installed')]),
    ] as never,
  };
}

async function mount(respond: (path: string, init?: RequestInit) => unknown) {
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  const calls: string[] = [];
  const request = async <T,>(path: string, init?: RequestInit) => { calls.push(`${init?.method || 'GET'} ${path}`); return respond(path, init) as T; };
  function Harness() {
    const skills = useOysterunSkills(request);
    return <><OysterunSkillsReminder skills={skills} /><OysterunSkillsSection skills={skills} /></>;
  }
  await act(async () => { root.render(<Harness />); await settle(); });
  const click = async (selector: string) => { const node = host.querySelector<HTMLElement>(selector); assert.ok(node, selector); await act(async () => { node.click(); await settle(); }); };
  return { host, calls, click, close: async () => { await act(async () => root.unmount()); host.remove(); } };
}
const text = (host: HTMLElement, selector: string) => host.querySelector(selector)?.textContent?.trim();

test('P610 card: summary, Update all count, one collapsed row per folder with a summary', async () => {
  const view = await mount(() => baseStatus());
  assert.equal(view.host.querySelector('#host-oysterun-skills-pill'), null, 'P820 removes title pill across all states');
  assert.equal(text(view.host, '#host-oysterun-skills-summary'), '3 project Skills are older than this Host version');
  assert.equal(text(view.host, '#host-oysterun-skills-action-btn'), 'Update all (3)');
  // Owner walk 2026-11-19: the folder list is inside the card and collapsed behind one summary row.
  const toggle = view.host.querySelector('#host-oysterun-skills-list-toggle');
  assert.ok(toggle && view.host.querySelector('#host-oysterun-skills-section .kv-table')?.contains(toggle), 'summary row is inside the card');
  assert.equal(toggle?.getAttribute('aria-expanded'), 'false');
  assert.match(text(view.host, '#host-oysterun-skills-list-toggle') || '', /^3 folders · 3 older · 1 skipped/);
  assert.equal(view.host.querySelectorAll('.oysterun-skills-folder').length, 0, 'no folder rows until expanded');
  await view.click('#host-oysterun-skills-list-toggle');
  assert.equal(view.host.querySelector('#host-oysterun-skills-list-toggle')?.getAttribute('aria-expanded'), 'true');
  const rows = [...view.host.querySelectorAll('.oysterun-skills-folder')];
  assert.deepEqual(rows.map((node) => node.getAttribute('data-skills-folder')), ['/r/Daily', '/r/Legacy', '/r/Team'], 'older first');
  assert.deepEqual(rows.map((node) => node.querySelector('.oysterun-skills-folder-summary')?.textContent), ['Claude, Codex, agy / OpenCode · older', 'Claude · skipped', 'Claude · up to date']);
  assert.equal(view.host.querySelectorAll('.oysterun-skills-ai-row').length, 0, 'collapsed by default');
  await view.click('[data-skills-folder="/r/Daily"] .oysterun-skills-folder-row');
  const ai = [...view.host.querySelectorAll('[data-skills-folder="/r/Daily"] .oysterun-skills-ai-row')].map((node) => [...node.children].map((child) => child.textContent?.trim()).join(' ').replace(/\s+/g, ' '));
  assert.deepEqual(ai, [
    'Claude .claude/skills Older version 12 files differ',
    'Codex .codex/skills Older version 1 file differs',
    'agy / OpenCode .agents/skills Older version 9 files differ',
  ]);
  await view.click('[data-skills-folder="/r/Daily"] .oysterun-skills-folder-row');
  assert.equal(view.host.querySelectorAll('.oysterun-skills-ai-row').length, 0);
  await view.close();
});

test('P610 reminder: Dismiss hides it and tells the Host; Review Skills scrolls to the card', async () => {
  const view = await mount(() => baseStatus());
  assert.match(text(view.host, '#host-oysterun-skills-reminder') || '', /Oysterun updated to 1\.6\.0-beta\.44\. 3 project Skills are older than this version\./);
  let scrolled = false;
  (view.host.querySelector('#host-oysterun-skills-section') as HTMLElement).scrollIntoView = () => { scrolled = true; };
  await view.click('#host-oysterun-skills-review-btn');
  assert.equal(scrolled, true);
  await view.click('#host-oysterun-skills-dismiss-btn');
  assert.equal(view.host.querySelector('#host-oysterun-skills-reminder'), null);
  assert.ok(view.calls.includes('POST /skills/reminder/dismiss'));
  await view.close();
});

test('P610 Update all: progress while running, then result with skipped and failed folders and Retry failed', async () => {
  const daily = '/r/Daily';
  let phase = 'idle';
  const view = await mount((path) => {
    if (path === '/skills/update-all') { if (phase === 'idle') phase = 'running'; return { status: 'oysterun_skills_update_started' }; }
    const status = baseStatus();
    if (phase === 'running') {
      status.job = { state: 'running', total: 3, done: 1, current: { folder: daily, root: '.codex/skills', providers: ['codex'] },
        updated: [{ folder: daily, root: '.claude/skills', providers: ['claude'] }], failed: [], skipped: [{ folder: '/r/Legacy', root: '.claude/skills', providers: ['claude'], state: 'not_owned' }] };
      phase = 'finished';
    } else if (phase === 'finished' || phase === 'changed') {
      status.updatable = 1; status.totals.outdated = 1;
      (status.folders[1].skills[0] as { state: string }).state = 'up_to_date';
      (status.folders[1].skills[3] as { state: string }).state = phase === 'changed' ? 'outdated' : 'up_to_date';
      status.job = { state: 'finished', total: 3, done: 3, finished_at: '2026-11-19T06:32:00Z',
        updated: [{ folder: daily, root: '.claude/skills', providers: ['claude'] }, { folder: daily, root: '.agents/skills', providers: ['agy', 'opencode'] }],
        failed: [{ folder: daily, root: '.codex/skills', providers: ['codex'], reason: 'Disk full' }],
        skipped: [{ folder: '/r/Legacy', root: '.claude/skills', providers: ['claude'], state: 'not_owned' }] };
    }
    return status;
  });
  await view.click('#host-oysterun-skills-action-btn');
  assert.ok(view.calls.includes('POST /skills/update-all'));
  assert.equal(text(view.host, '#host-oysterun-skills-summary'), 'Updating 2 of 3…');
  assert.equal((view.host.querySelector('#host-oysterun-skills-action-btn') as HTMLButtonElement).disabled, true);
  assert.equal(view.host.querySelector('#host-oysterun-skills-reminder'), null, 'no reminder while updating');
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1100)); await settle(); });
  assert.equal(text(view.host, '#host-oysterun-skills-summary'), 'Updated 2 · Skipped 1 · Failed 1');
  assert.equal(text(view.host, '#host-oysterun-skills-action-btn'), 'Retry failed (1)');
  assert.match(text(view.host, '#host-oysterun-skills-hint') || '', /Skipped: Legacy \(Claude\)\. Running Sessions use the new Skill on their next turn\./);
  // Results follow the same collapsed rule; failed and skipped counts show in the summary row.
  assert.equal(view.host.querySelectorAll('.oysterun-skills-folder').length, 0);
  assert.match(text(view.host, '#host-oysterun-skills-list-toggle') || '', /^3 folders · 1 failed · 2 updated · 1 skipped/);
  assert.ok(view.host.querySelector('#host-oysterun-skills-list-toggle span')?.classList.contains('oysterun-skills-flagged'));
  await view.click('#host-oysterun-skills-list-toggle');
  const summary = view.host.querySelector('[data-skills-folder="/r/Daily"] .oysterun-skills-folder-summary');
  assert.equal(summary?.textContent, 'Codex failed · Claude, agy / OpenCode updated');
  assert.ok(summary?.classList.contains('oysterun-skills-flagged'));
  await view.click('[data-skills-folder="/r/Daily"] .oysterun-skills-folder-row');
  assert.match(text(view.host, '[data-skills-folder="/r/Daily"] [data-skills-root=".codex/skills"]') || '', /Failed\s+Disk full — old copy kept/);
  // The Host's packaged Skill changed after the run: an updated copy is older again and must not say "Updated".
  phase = 'changed';
  await view.click('#host-oysterun-skills-action-btn');
  assert.match(text(view.host, '[data-skills-folder="/r/Daily"] [data-skills-root=".agents/skills"]') || '', /^agy \/ OpenCode .*Older version/);
  await view.close();
});

test('P610 empty and error states', async () => {
  const empty = await mount(() => ({ ...baseStatus(), updatable: 0, reminder: { visible: false, version: 'x' },
    totals: { up_to_date: 0, outdated: 0, not_installed: 4, not_owned: 0, modified: 0, unreadable: 0 },
    folders: [folder('A', [row('.claude/skills', ['claude'], 'not_installed')])] }));
  assert.equal(empty.host.querySelector('#host-oysterun-skills-pill'), null, 'P820 removes title pill in None state');
  assert.equal(text(empty.host, '#host-oysterun-skills-summary'), 'No Oysterun Skills found under this Browser Root');
  assert.equal((empty.host.querySelector('#host-oysterun-skills-action-btn') as HTMLButtonElement).disabled, true);
  assert.equal(empty.host.querySelector('#host-oysterun-skills-folders'), null);
  assert.equal(empty.host.querySelector('#host-oysterun-skills-list-toggle'), null);
  await empty.close();
  const failing = await mount(() => { throw new Error('Browser Root is not a folder: /missing'); });
  assert.equal(failing.host.querySelector('#host-oysterun-skills-pill'), null, 'P820 removes title pill in Error state');
  assert.equal(text(failing.host, '#host-oysterun-skills-action-btn'), 'Retry');
  assert.equal(text(failing.host, '#host-oysterun-skills-hint'), 'Browser Root is not a folder: /missing');
  assert.equal(failing.host.querySelector('#host-oysterun-skills-folders'), null, 'no stale list on error');
  await failing.close();
});
