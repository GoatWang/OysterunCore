import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

// P585: Scheduler 7 weekday chips + collapsible Cron expression live 2-way sync tests
// against the real SchedulerSurface.tsx draft, sync, and save logic.
const require = createRequire(new URL('../package.json', import.meta.url));
const esbuild = require('esbuild');
const webChat = path.resolve(import.meta.dirname, '..');
const repo = path.resolve(webChat, '../../..');
const stub = (contents) => ({ contents, loader: 'js' });

let bundleCount = 0;
const loadBundle = async (text) => {
  bundleCount += 1;
  const file = path.join(webChat, `.p585-test-bundle-${process.pid}-${bundleCount}.mjs`);
  writeFileSync(file, text);
  try {
    return await import(pathToFileURL(file).href);
  } finally {
    rmSync(file, { force: true });
  }
};

const built = await esbuild.build({
  entryPoints: [path.join(webChat, 'src/oysterun/surfaces/scheduler/SchedulerSurface.tsx')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  external: ['react', 'react-dom', 'react-router-dom'],
  plugins: [
    {
      name: 'p585-stubs',
      setup(builder) {
        const stubbed = {
          '../../OysterunHostClient':
            'export const oysterunHostPageErrorText = String; export const requestOysterunSessionSurface = async () => ({});',
          '../../OysterunOverlay': 'export const OysterunOverlay = () => null;',
          '../../device/OysterunDevice': "export const getOysterunLayoutTier = () => 'desktop';",
          '../shared/SharedHostFrame': 'export const SharedHostFrame = () => null;',
          '../../useOysterunSettingsResync': 'export const useOysterunSettingsResync = () => {};',
        };
        builder.onResolve({ filter: /.*/ }, (args) =>
          args.path in stubbed ? { path: args.path, namespace: 'p585' } : undefined
        );
        builder.onLoad({ filter: /.*/, namespace: 'p585' }, (args) => stub(stubbed[args.path]));
        builder.onResolve({ filter: /\.css$/ }, () => ({ path: 'css', namespace: 'p585css' }));
        builder.onLoad({ filter: /.*/, namespace: 'p585css' }, () => stub(''));
      },
    },
  ],
});

const page = await loadBundle(built.outputFiles[0].text);
const { normalizeScheduleRule } = await import(
  pathToFileURL(path.join(repo, 'host-service/scheduler-rule-model.mjs')).href
);

const row = (rule) => ({
  id: 'sched-p585',
  title: 'MWF Digest',
  command_text: 'run digest',
  enabled: true,
  run_timeout_seconds: 3600,
  editable_rule: rule,
  editable_target_binding: {
    kind: 'setup_snapshot',
    agent_id: 'agent-1',
    setup_snapshot: {
      provider: 'codex',
      model: 'gpt',
      approval_policy: 'never',
      agent_folder: '/tmp/agent',
    },
  },
});

test('P585: CLI/Agent multi-day weekly schedule preserves all selected weekdays through open -> edit -> save', () => {
  const saved = normalizeScheduleRule({
    type: 'weekly',
    weekdays: [1, 3, 5],
    time: '09:00',
    timezone: 'UTC',
  });
  const label = page.schedulerRowLabel(row(saved), 'UTC');
  assert.equal(label, 'Every Mon, Wed, Fri at 09:00 UTC');

  const draft = page.createSchedulerDraft(row(saved), 'UTC');
  assert.deepEqual(draft.weekdays, ['monday', 'wednesday', 'friday']);
  assert.equal(draft.cronExpression, '0 9 * * 1,3,5');
  assert.equal(draft.cronMode, 'synced');

  // Re-save after changing only time -> all 3 weekdays preserved (no truncation!)
  const edited = page.syncSchedulerDraftFromSimple(draft, { time: '10:15' });
  assert.equal(edited.cronExpression, '15 10 * * 1,3,5');
  const payload = page.schedulerSavePayload(edited, 'UTC');
  assert.deepEqual(payload.rule, {
    type: 'weekly',
    weekdays: [1, 3, 5],
    time: '10:15',
    timezone: 'UTC',
  });
});

test('P585: toggling weekday chips updates Cron live and blocks deselecting the last remaining day', () => {
  const base = page.createSchedulerDraft(
    row({ type: 'weekly', weekdays: [2], time: '09:00', timezone: 'UTC' }),
    'UTC'
  );
  assert.deepEqual(base.weekdays, ['tuesday']);
  assert.equal(base.cronExpression, '0 9 * * 2');

  // Cannot deselect last weekday
  const blocked = page.toggleSchedulerDraftWeekday(base, 'tuesday');
  assert.equal(blocked.blockedLastDay, true);
  assert.deepEqual(blocked.draft.weekdays, ['tuesday']);

  // Add Thursday and Sunday -> sorted Sun(0), Tue(2), Thu(4)
  const step1 = page.toggleSchedulerDraftWeekday(base, 'thursday');
  assert.equal(step1.blockedLastDay, false);
  const step2 = page.toggleSchedulerDraftWeekday(step1.draft, 'sunday');
  assert.deepEqual(step2.draft.weekdays, ['sunday', 'tuesday', 'thursday']);
  assert.equal(step2.draft.cronExpression, '0 9 * * 0,2,4');
  assert.equal(step2.draft.cronMode, 'synced');

  // Remove Tuesday -> leaves Sun, Thu
  const step3 = page.toggleSchedulerDraftWeekday(step2.draft, 'tuesday');
  assert.deepEqual(step3.draft.weekdays, ['sunday', 'thursday']);
  assert.equal(step3.draft.cronExpression, '0 9 * * 0,4');
});

test('P585: 2-way Cron -> Simple sync updates frequency, time, weekdays, and monthDay live; advanced Cron saves as type: cron; invalid blocks save', () => {
  const base = page.createSchedulerDraft(
    row({ type: 'daily', time: '09:00', timezone: 'UTC' }),
    'UTC'
  );

  // Cron -> Weekly (multi-day)
  const asWeekdays = page.syncSchedulerDraftFromCron(base, '30 8 * * 1-5');
  assert.equal(asWeekdays.cronMode, 'synced');
  assert.equal(asWeekdays.ruleType, 'weekly');
  assert.equal(asWeekdays.time, '08:30');
  assert.deepEqual(asWeekdays.weekdays, ['monday', 'tuesday', 'wednesday', 'thursday', 'friday']);
  assert.deepEqual(page.schedulerSavePayload(asWeekdays, 'UTC').rule, {
    type: 'weekly',
    weekdays: [1, 2, 3, 4, 5],
    time: '08:30',
    timezone: 'UTC',
  });

  // Cron -> Monthly
  const asMonthly = page.syncSchedulerDraftFromCron(asWeekdays, '0 9 15 * *');
  assert.equal(asMonthly.cronMode, 'synced');
  assert.equal(asMonthly.ruleType, 'monthly');
  assert.equal(asMonthly.monthDay, 15);
  assert.deepEqual(page.schedulerSavePayload(asMonthly, 'UTC').rule, {
    type: 'monthly',
    day_of_month: 15,
    time: '09:00',
    timezone: 'UTC',
  });

  // Cron -> Daily
  const asDaily = page.syncSchedulerDraftFromCron(asMonthly, '0 21 * * *');
  assert.equal(asDaily.cronMode, 'synced');
  assert.equal(asDaily.ruleType, 'daily');
  assert.equal(asDaily.time, '21:00');
  assert.deepEqual(page.schedulerSavePayload(asDaily, 'UTC').rule, {
    type: 'daily',
    time: '21:00',
    timezone: 'UTC',
  });

  // Advanced Cron -> preserves exact expression as type: 'cron'
  const asAdvanced = page.syncSchedulerDraftFromCron(asDaily, '*/30 9-18 * * 1-5');
  assert.equal(asAdvanced.cronMode, 'advanced');
  assert.equal(asAdvanced.cronError, '');
  assert.deepEqual(page.schedulerSavePayload(asAdvanced, 'UTC').rule, {
    type: 'cron',
    expression: '*/30 9-18 * * 1-5',
    timezone: 'UTC',
  });

  // Opening a saved advanced Cron schedule preserves advanced mode and expression
  const reopened = page.createSchedulerDraft(
    row({ type: 'cron', expression: '*/30 9-18 * * 1-5', timezone: 'UTC' }),
    'UTC'
  );
  assert.equal(reopened.cronMode, 'advanced');
  assert.equal(reopened.cronExpression, '*/30 9-18 * * 1-5');
  assert.equal(page.schedulerRowLabel(row({ type: 'cron', expression: '*/30 9-18 * * 1-5', timezone: 'UTC' }), 'UTC'), 'Cron */30 9-18 * * 1-5 UTC');

  // Invalid Cron -> cronMode: 'error' and blocks save
  const asInvalid = page.syncSchedulerDraftFromCron(asAdvanced, '99 9 * * *');
  assert.equal(asInvalid.cronMode, 'error');
  assert.match(asInvalid.cronError, /out of range/i);
  assert.throws(() => page.schedulerSavePayload(asInvalid, 'UTC'), /out of range/i);
});

test('P585 D1 layout: .scheduler-cron-box never crushes in definite-height scrollable .scheduler-owner-setup-page grid (1280px & 390px)', async () => {
  const stylesCss = readFileSync(path.join(repo, 'dev/client/web/src/styles.css'), 'utf8');
  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style>${stylesCss}</style>
  <style>
    html, body { margin: 0; padding: 0; height: 100%; }
    #scheduler-page-root { height: 650px; display: flex; flex-direction: column; min-height: 0; }
  </style>
</head>
<body data-current-screen="scheduler">
  <div id="scheduler-page-root">
    <section class="scheduler-owner-setup-page scheduler-editor-card">
      <div class="scheduler-setup-section-label">Schedule</div>
      <label class="scheduler-field scheduler-title-field"><span>Title</span><input data-scheduler-field="title" value="MWF Digest" /></label>
      <label class="scheduler-field scheduler-prompt-field"><span>Prompt</span><textarea rows="4">Run weekly digest summary</textarea></label>
      <div class="scheduler-field scheduler-frequency-field">
        <span>Frequency</span>
        <div class="scheduler-segmented-control">
          <button type="button">Once</button>
          <button type="button">Daily</button>
          <button type="button" class="active">Weekly</button>
          <button type="button">Monthly</button>
        </div>
      </div>
      <div class="scheduler-weekdays-field">
        <div class="scheduler-weekdays-header"><span>Weekdays</span></div>
        <div class="scheduler-weekday-chips">
          <button type="button" class="scheduler-weekday-chip" aria-pressed="false">Sun</button>
          <button type="button" class="scheduler-weekday-chip active" aria-pressed="true">Mon</button>
          <button type="button" class="scheduler-weekday-chip" aria-pressed="false">Tue</button>
          <button type="button" class="scheduler-weekday-chip active" aria-pressed="true">Wed</button>
          <button type="button" class="scheduler-weekday-chip" aria-pressed="false">Thu</button>
          <button type="button" class="scheduler-weekday-chip active" aria-pressed="true">Fri</button>
          <button type="button" class="scheduler-weekday-chip" aria-pressed="false">Sat</button>
        </div>
      </div>
      <label class="scheduler-field"><span>Time</span><input type="time" value="09:00" /></label>
      <div class="scheduler-cron-box" data-testid="cron-box">
        <button type="button" class="scheduler-cron-toggle" aria-expanded="false">
          <span class="scheduler-cron-toggle-left">
            <span>Cron</span>
            <code class="scheduler-cron-preview-pill">0 9 * * 1,3,5</code>
            <span class="scheduler-cron-badge is-synced">Synced with Weekly</span>
          </span>
          <span aria-hidden="true">▸</span>
        </button>
        <div class="scheduler-cron-body" hidden>
          <input class="scheduler-cron-input" value="0 9 * * 1,3,5" />
          <div class="scheduler-cron-columns">
            <span>min: 0</span>
            <span>hour: 9</span>
            <span>dom: *</span>
            <span>mon: *</span>
            <span>dow: 1,3,5</span>
          </div>
          <p class="scheduler-cron-help">5-field Cron expression in schedule timezone.</p>
        </div>
      </div>
      <div class="scheduler-preview">
        <strong>Every Mon, Wed, Fri at 09:00 UTC</strong>
        <div class="scheduler-preview-runs">Next runs: Mon 09:00 · Wed 09:00 · Fri 09:00</div>
      </div>
      <div class="scheduler-setup-section-label">Target</div>
      <div class="scheduler-field"><span>Session</span><span>Main Session</span></div>
      <div class="scheduler-field"><span>Timeout</span><span>3600s</span></div>
      <div class="scheduler-field"><span>Window</span><span>Any time</span></div>
      <div class="scheduler-editor-actions">
        <button type="button" class="btn-primary">Save</button>
      </div>
    </section>
  </div>
  <script>
    const box = document.querySelector('.scheduler-cron-box');
    const toggle = document.querySelector('.scheduler-cron-toggle');
    const body = document.querySelector('.scheduler-cron-body');
    toggle.addEventListener('click', () => {
      const next = toggle.getAttribute('aria-expanded') !== 'true';
      toggle.setAttribute('aria-expanded', String(next));
      box.classList.toggle('is-expanded', next);
      body.hidden = !next;
    });
  </script>
</body>
</html>`;

  const browser = await chromium.launch({ headless: true });
  try {
    for (const vp of [
      { name: 'desktop-1280', width: 1280, height: 800 },
      { name: 'mobile-390', width: 390, height: 844 },
    ]) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const p = await ctx.newPage();
      await p.setContent(html, { waitUntil: 'load' });

      const collapsed = await p.evaluate(() => {
        const card = document.querySelector('.scheduler-owner-setup-page');
        const box = document.querySelector('.scheduler-cron-box');
        const toggle = document.querySelector('.scheduler-cron-toggle');
        const prevRow = box.previousElementSibling;
        const boxRect = box.getBoundingClientRect();
        const toggleRect = toggle.getBoundingClientRect();
        const prevRect = prevRow ? prevRow.getBoundingClientRect() : null;
        return {
          cardClientH: card.clientHeight,
          cardScrollH: card.scrollHeight,
          cardClientW: card.clientWidth,
          cardScrollW: card.scrollWidth,
          docScrollW: document.documentElement.scrollWidth,
          boxH: boxRect.height,
          boxScrollH: box.scrollHeight,
          boxMarginTop: parseFloat(getComputedStyle(box).marginTop || '0'),
          boxTopGap: prevRect ? boxRect.top - prevRect.bottom : 0,
          toggleH: toggleRect.height,
        };
      });

      assert.ok(
        collapsed.boxMarginTop >= 8 && collapsed.boxTopGap >= 8,
        `${vp.name}: .scheduler-cron-box must have >= 8px top gap below Time row (marginTop=${collapsed.boxMarginTop}, gap=${collapsed.boxTopGap})`
      );
      assert.ok(
        collapsed.cardScrollH > collapsed.cardClientH,
        `${vp.name}: setup card should overflow vertically so scroll container is exercised (${JSON.stringify(collapsed)})`
      );
      assert.ok(
        collapsed.boxH >= 40,
        `${vp.name}: collapsed .scheduler-cron-box must be >= 40px, got ${collapsed.boxH}`
      );
      assert.ok(
        collapsed.toggleH >= 40,
        `${vp.name}: collapsed .scheduler-cron-toggle must be >= 40px, got ${collapsed.toggleH}`
      );
      assert.ok(
        collapsed.docScrollW <= vp.width,
        `${vp.name}: zero horizontal overflow on document (${collapsed.docScrollW} > ${vp.width})`
      );
      assert.ok(
        collapsed.cardScrollW <= collapsed.cardClientW + 1,
        `${vp.name}: zero horizontal overflow on setup card (${collapsed.cardScrollW} > ${collapsed.cardClientW})`
      );

      // Real Playwright click must succeed (would time out if crushed to 2px)
      await p.locator('.scheduler-cron-toggle').click({ timeout: 3000 });

      const expanded = await p.evaluate(() => {
        const card = document.querySelector('.scheduler-owner-setup-page');
        const box = document.querySelector('.scheduler-cron-box');
        const input = document.querySelector('.scheduler-cron-input');
        const boxRect = box.getBoundingClientRect();
        const inputRect = input.getBoundingClientRect();
        return {
          expandedAttr: document.querySelector('.scheduler-cron-toggle').getAttribute('aria-expanded'),
          boxH: boxRect.height,
          boxScrollH: box.scrollHeight,
          inputH: inputRect.height,
          cardClientW: card.clientWidth,
          cardScrollW: card.scrollWidth,
          docScrollW: document.documentElement.scrollWidth,
        };
      });

      assert.equal(expanded.expandedAttr, 'true', `${vp.name}: toggle should expand cron box`);
      assert.ok(
        expanded.boxH >= 120,
        `${vp.name}: expanded .scheduler-cron-box must be >= 120px, got ${expanded.boxH}`
      );
      assert.ok(
        expanded.boxH >= expanded.boxScrollH - 2,
        `${vp.name}: expanded .scheduler-cron-box must not clip content (boxH=${expanded.boxH}, scrollH=${expanded.boxScrollH})`
      );
      assert.ok(
        expanded.inputH >= 36,
        `${vp.name}: expanded .scheduler-cron-input must be visible (>= 36px), got ${expanded.inputH}`
      );
      assert.ok(
        expanded.docScrollW <= vp.width,
        `${vp.name}: expanded zero horizontal overflow on document (${expanded.docScrollW} > ${vp.width})`
      );
      assert.ok(
        expanded.cardScrollW <= expanded.cardClientW + 1,
        `${vp.name}: expanded zero horizontal overflow on setup card (${expanded.cardScrollW} > ${expanded.cardClientW})`
      );

      await ctx.close();
    }
  } finally {
    await browser.close();
  }
});

test('P585 Owner walk card UI: schedule time line sits on its own row below model pill without truncation, and card shows "Time limit: 60 minutes" without "(default)"', async () => {
  const { readFileSync } = await import('node:fs');
  const surfaceSrc = readFileSync(
    path.join(webChat, 'src/oysterun/surfaces/scheduler/SchedulerSurface.tsx'),
    'utf8'
  );
  assert.match(
    surfaceSrc,
    /<span className="scheduler-row-model-row">[\s\S]*?<SchedulerModelTag[\s\S]*?<\/span>\s*<span className="scheduler-row-schedule">/,
    'model badge pill and schedule time line are split into separate rows'
  );
  assert.match(
    surfaceSrc,
    /data-oysterun-host-scheduler-run-timeout="true"[^>]*>\s*Time limit:\s*\{timeoutLabel\(row\.run_timeout_seconds,\s*'explicit'\)\}/,
    'list card renders Time limit without (default)'
  );

  const { chromium } = require('playwright');
  const css = readFileSync(path.join(repo, 'dev/client/web/src/styles.css'), 'utf8');
  const cardHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>${css}</style>
</head>
<body class="host-page-body">
  <div class="scheduler-owner-list-page">
    <div class="scheduler-list" id="scheduler-list">
      <article class="scheduler-row" data-scheduler-row-id="walk-mwf">
        <div class="scheduler-row-main">
          <span class="scheduler-row-heading">
            <span class="scheduler-row-title">Walk Weekly MWF</span>
            <span class="scheduler-row-run-chip">No runs</span>
          </span>
          <span class="scheduler-row-model-row">
            <span class="oysterun-session-model-chip scheduler-row-model">
              <span class="oysterun-session-model-chip-text">gpt-6.3-astra · low</span>
            </span>
          </span>
          <span class="scheduler-row-schedule">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5v5l3.2 2" /></svg>
            <span class="scheduler-row-rule">Every Mon, Wed, Fri at 09:00 UTC</span>
          </span>
          <span class="scheduler-row-next-run">Next run (UTC): --</span>
          <span class="scheduler-row-next-run">End time: None</span>
          <span class="scheduler-row-footer">
            <span class="scheduler-row-next-run" data-oysterun-host-scheduler-run-timeout="true">Time limit: 60 minutes</span>
            <button class="scheduler-row-menu-button" type="button">...</button>
            <button class="scheduler-row-toggle" type="button" role="switch" aria-checked="false"><span></span></button>
          </span>
        </div>
      </article>
    </div>
  </div>
</body>
</html>`;

  const browser = await chromium.launch({ headless: true });
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const p = await ctx.newPage();
    await p.setContent(cardHtml, { waitUntil: 'load' });
    const metrics = await p.evaluate(() => {
      const model = document.querySelector('.scheduler-row-model');
      const schedule = document.querySelector('.scheduler-row-schedule');
      const rule = document.querySelector('.scheduler-row-rule');
      const timeout = document.querySelector('[data-oysterun-host-scheduler-run-timeout="true"]');
      const modelRect = model.getBoundingClientRect();
      const scheduleRect = schedule.getBoundingClientRect();
      return {
        modelBottom: modelRect.bottom,
        scheduleTop: scheduleRect.top,
        modelScrollW: model.scrollWidth,
        modelClientW: model.clientWidth,
        ruleScrollW: rule.scrollWidth,
        ruleClientW: rule.clientWidth,
        timeoutText: timeout.textContent.trim(),
        docScrollW: document.documentElement.scrollWidth,
      };
    });
    assert.ok(
      metrics.scheduleTop >= metrics.modelBottom - 0.5,
      `schedule row must sit below model pill (scheduleTop=${metrics.scheduleTop}, modelBottom=${metrics.modelBottom})`
    );
    assert.ok(
      metrics.modelScrollW <= metrics.modelClientW + 1,
      `model pill must not truncate at 390px (${metrics.modelScrollW} > ${metrics.modelClientW})`
    );
    assert.ok(
      metrics.ruleScrollW <= metrics.ruleClientW + 1,
      `schedule time line must not truncate at 390px (${metrics.ruleScrollW} > ${metrics.ruleClientW})`
    );
    assert.equal(metrics.timeoutText, 'Time limit: 60 minutes');
    assert.ok(!metrics.timeoutText.includes('Maximum run time'));
    assert.ok(!metrics.timeoutText.includes('(default)'));
    assert.ok(metrics.docScrollW <= 390, `zero horizontal overflow at 390px (got ${metrics.docScrollW})`);
    await ctx.close();
  } finally {
    await browser.close();
  }
});
