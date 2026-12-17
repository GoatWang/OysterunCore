import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const webChatSrc = path.resolve(here, '../src/oysterun');
const readSrc = (rel) => fs.readFileSync(path.resolve(webChatSrc, rel), 'utf8');

test('P818 replaces legacy Unicode triangles, CSS border hacks, and Cinny chevrons across all 7 surfaces', () => {
  // 1. Host Preferences: TOC (Type 2b), Diagnostics (Type 1), Previous Sessions (Type 1 + cleanup)
  const hp = readSrc('surfaces/settings/HostPreferencesSurface.tsx');
  assert.match(hp, /<OysterunChevron variant="dropdown" size=\{16\} expanded=\{tocOpen\} className="hp-toc-chevron"/);
  assert.match(hp, /<summary><OysterunChevron variant="inline" size=\{16\} \/><span>Connection Diagnostics<\/span><\/summary>/);
  assert.match(hp, /<OysterunChevron variant="inline" size=\{16\} expanded=\{restoreListOpen\} className="hp-restore-chevron"/);
  assert.match(hp, /`Previous Sessions \(\$\{pendingRestoreSessions\.length\}\)`/);
  assert.doesNotMatch(hp, /hp-restore-count-pill|Show & restore|hp-restore-toolbar-note|already live, hidden/);
  assert.doesNotMatch(hp, /hp-toc-chevron[^>]*>▾/);

  // 2. Oysterun Skills: Folders toggle (Type 1), Folder cards (Type 2a), Show all (E1=A Type 1)
  const skills = readSrc('surfaces/settings/OysterunSkillsSection.tsx');
  assert.match(skills, /<OysterunChevron variant="inline" size=\{16\} expanded=\{listOpen\} className="oysterun-skills-chevron"/);
  assert.match(skills, /<OysterunChevron variant="dropdown" size=\{16\} expanded=\{expanded\} className="oysterun-skills-chevron"/);
  assert.match(skills, /<OysterunChevron variant="inline" size=\{16\} expanded=\{showAll\} \/>/);
  assert.doesNotMatch(skills, /[▾▴▸▲]/);

  // 3. Chat Sidebar: OYSTERUN block + Tag groups + Stopped group (Type 1 14px SVG)
  const sidebarBlock = readSrc('OysterunSidebarFunctionBlock.tsx');
  assert.match(sidebarBlock, /<OysterunChevron variant="inline" size=\{14\} expanded=\{expanded\}/);
  assert.doesNotMatch(sidebarBlock, /[▾▴▸▲]/);
  const switcher = readSrc('OysterunSessionSwitcher.tsx');
  assert.match(switcher, /<OysterunChevron variant="inline" size=\{14\} expanded=\{expanded\}/);
  assert.match(switcher, /<OysterunChevron variant="inline" size=\{14\} expanded=\{stoppedExpanded\}/);
  assert.doesNotMatch(switcher, /\{(?:expanded|stoppedExpanded)\s*\?\s*'▾'\s*:\s*'▸'\}/);

  // 4. Chat Background Work + Model Switch + Message Search
  const bgWork = readSrc('OysterunBackgroundWorkPanel.tsx');
  assert.match(bgWork, /<OysterunChevron variant="inline" size=\{14\} expanded=\{mobileOpen\}/);
  assert.match(bgWork, /<OysterunChevron variant="dropdown" size=\{14\} expanded=\{open\}/);
  assert.match(bgWork, /<OysterunChevron variant="inline" size=\{14\} expanded=\{showAll\}/);
  assert.doesNotMatch(bgWork, /Icons\.Chevron/);

  const modelChip = readSrc('OysterunModelSwitchChip.tsx');
  assert.match(modelChip, /after=\{<OysterunChevron variant="dropdown" size=\{14\} expanded=\{Boolean\(anchor\)\}/);
  assert.doesNotMatch(modelChip, /Icons\.Chevron/);

  const search = readSrc('surfaces/search/OysterunMessageSearch.tsx');
  assert.match(search, /after=\{<OysterunChevron variant="dropdown" size=\{14\} expanded=\{Boolean\(anchor\)\}/);
  assert.doesNotMatch(search, /Icons\.Chevron/);

  // 5. Scheduler: Cron expression (Type 1) + DateTime picker (Type 2b)
  const scheduler = readSrc('surfaces/scheduler/SchedulerSurface.tsx');
  assert.match(scheduler, /<OysterunChevron variant="inline" size=\{16\} expanded=\{isCronExpanded\} className="scheduler-cron-caret"/);
  assert.match(scheduler, /<OysterunChevron variant="dropdown" size=\{16\} expanded=\{open\} className="scheduler-picker-chevron"/);
  assert.doesNotMatch(scheduler, /isCronExpanded\s*\?\s*'▾'\s*:\s*'▸'/);

  // 6. Usage: Top-5 cards (Type 2a) + Tunnel Traffic Daily list (Type 1)
  const usage = readSrc('surfaces/usage/UsageSurface.tsx');
  assert.match(usage, /<OysterunChevron variant="dropdown" size=\{16\} expanded=\{expanded\} className="usage-rank-chevron"/);
  const tunnel = readSrc('surfaces/usage/TunnelTraffic.tsx');
  assert.match(tunnel, /<OysterunChevron variant="inline" size=\{16\} expanded=\{listOpen\} \/>/);
  assert.match(tunnel, /<span>Daily list<\/span>/);
  assert.doesNotMatch(tunnel, /Show daily list|Hide daily list/);

  // 7. Profile Test Send (Type 1) + Auth More options (Type 1) + Global SELECT_ARROW without exclusions
  const profile = readSrc('surfaces/profile/ProfileSurface.tsx');
  assert.match(profile, /<summary><OysterunChevron variant="inline" size=\{16\} \/><span>Test Send<\/span><\/summary>/);
  const auth = readSrc('OysterunHostAuthBoundary.tsx');
  assert.match(auth, /<summary><OysterunChevron variant="inline" size=\{16\} \/><span>More options<\/span><\/summary>/);
  const sharedFrame = readSrc('surfaces/shared/SharedHostFrame.tsx');
  assert.doesNotMatch(sharedFrame, /:not\(\.scheduler-field select\)|:not\(\.usage-per select\)/);
});

test('P818 shared SVG chevron keeps 100% identical dimensions between collapsed and expanded states and rotates cleanly', async (t) => {
  const controlsCss = readSrc('OysterunControls.css');
  const profileCss = readSrc('surfaces/profile/ProfileSurface.css');
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });

  await page.setContent(`
    <style>
      body { margin: 16px; font-family: system-ui, sans-serif; }
      ${controlsCss}
      ${profileCss}
    </style>
    <div id="stage">
      <svg id="t1-col-16" class="oysterun-chevron oysterun-chevron-inline" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>
      <svg id="t1-exp-16" class="oysterun-chevron oysterun-chevron-inline is-expanded" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>
      <svg id="t1-col-14" class="oysterun-chevron oysterun-chevron-inline" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>
      <svg id="t1-exp-14" class="oysterun-chevron oysterun-chevron-inline is-expanded" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>
      <svg id="t2-col-16" class="oysterun-chevron oysterun-chevron-dropdown" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>
      <svg id="t2-exp-16" class="oysterun-chevron oysterun-chevron-dropdown is-expanded" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>
      <details id="det">
        <summary><svg id="det-chev" class="oysterun-chevron oysterun-chevron-inline" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg><span>Connection Diagnostics</span></summary>
        <div>Body</div>
      </details>
      <select id="sel"><option>Codex</option></select>
      <div class="oysterun-profile-card">
        <div class="oysterun-profile-native-stack">
          <div class="oysterun-profile-native-value">
            <select id="profile-sel-enabled"><option>Owner only</option></select>
            <select id="profile-sel-disabled" disabled><option>Approve everything</option></select>
          </div>
        </div>
      </div>
    </div>
  `);

  const m = await page.evaluate(() => {
    const read = (id) => {
      const el = document.getElementById(id);
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return { width: Math.round(r.width), height: Math.round(r.height), transform: s.transform, color: s.color };
    };
    const readSel = (id) => {
      const s = getComputedStyle(document.getElementById(id));
      return { appearance: s.appearance, bgImage: s.backgroundImage, bgSize: s.backgroundSize, bgColor: s.backgroundColor };
    };
    return {
      t1Col16: read('t1-col-16'),
      t1Exp16: read('t1-exp-16'),
      t1Col14: read('t1-col-14'),
      t1Exp14: read('t1-exp-14'),
      t2Col16: read('t2-col-16'),
      t2Exp16: read('t2-exp-16'),
      detClosed: read('det-chev'),
      sel: readSel('sel'),
      profileSelEnabled: readSel('profile-sel-enabled'),
      profileSelDisabled: readSel('profile-sel-disabled'),
    };
  });

  // 100% identical dimensions between collapsed and expanded states
  assert.deepEqual([m.t1Col16.width, m.t1Col16.height], [16, 16]);
  assert.deepEqual([m.t1Exp16.width, m.t1Exp16.height], [16, 16]);
  assert.deepEqual([m.t1Col14.width, m.t1Col14.height], [14, 14]);
  assert.deepEqual([m.t1Exp14.width, m.t1Exp14.height], [14, 14]);
  assert.deepEqual([m.t2Col16.width, m.t2Col16.height], [16, 16]);
  assert.deepEqual([m.t2Exp16.width, m.t2Exp16.height], [16, 16]);

  // Rotation matrices differ cleanly between collapsed/expanded
  assert.notEqual(m.t1Col16.transform, m.t1Exp16.transform, 'Type 1 rotates -90deg -> 0deg');
  assert.notEqual(m.t2Col16.transform, m.t2Exp16.transform, 'Type 2 rotates 0deg -> 180deg');

  // Native <details> open toggles inline chevron rotation
  await page.click('#det summary span');
  await page.waitForFunction(
    (closedTransform) =>
      document.getElementById('det')?.open === true &&
      getComputedStyle(document.getElementById('det-chev')).transform !== closedTransform,
    m.detClosed.transform,
    { timeout: 3000 }
  );
  const detOpenTransform = await page.evaluate(() => getComputedStyle(document.getElementById('det-chev')).transform);
  assert.notEqual(detOpenTransform, m.detClosed.transform, 'details[open] rotates inline chevron');

  // Unified <select> arrow (including enabled & disabled Profile selects — P818 D1 regression)
  for (const [label, sel] of [
    ['global select', m.sel],
    ['Profile enabled select', m.profileSelEnabled],
    ['Profile disabled select', m.profileSelDisabled],
  ]) {
    assert.equal(sel.appearance, 'none', `${label} must keep appearance: none`);
    assert.match(sel.bgImage, /data:image\/svg\+xml/, `${label} must preserve unified SVG chevron`);
    assert.equal(sel.bgSize, '16px 16px', `${label} must keep 16px chevron size`);
  }
  assert.equal(m.profileSelDisabled.bgColor, 'rgb(236, 230, 221)', 'Profile disabled select keeps #ece6dd background-color');
});
