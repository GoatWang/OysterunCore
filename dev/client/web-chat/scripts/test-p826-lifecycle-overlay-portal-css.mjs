import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const overlayCssPath = path.resolve(here, '../../session-data/oysterun-overlay.css');
const lifecycleOverlayCssPath = path.resolve(here, '../../session-data/oysterun-lifecycle-overlay.css');
const sharedFramePath = path.resolve(here, '../src/oysterun/surfaces/shared/SharedHostFrame.tsx');

test('P826 defines lifecycle progress & spinner styles globally in oysterun-lifecycle-overlay.css without SharedHostFrame duplication', () => {
  const lifecycleCss = fs.readFileSync(lifecycleOverlayCssPath, 'utf8');
  const sharedFrameSource = fs.readFileSync(sharedFramePath, 'utf8');

  for (const required of [
    /\.lifecycle-stage-progress\s*\{/,
    /\.lifecycle-stage-progress-headline\s*\{/,
    /\.lifecycle-stage-progress-track\.usage-track\s*\{/,
    /\.lifecycle-stage-progress-segment\s*\{[^}]*height:\s*7px;/s,
    /\.lifecycle-stage-progress-segment-complete\s*\{[^}]*var\(--accent,\s*#a65423\)/s,
    /\.lifecycle-stage-progress-segment-running\s*\{[^}]*color-mix\(/s,
    /\.lifecycle-stage-progress-segment-failed\s*\{[^}]*var\(--danger,\s*#a44736\)/s,
    /\.lifecycle-stage-progress-segment-pending\s*\{/,
    /\.lifecycle-stage-progress-list\s*\{[^}]*list-style:\s*none;/s,
    /\.lifecycle-stage-progress-step\s*\{[^}]*grid-template-columns:\s*18px minmax\(0,\s*1fr\);/s,
    /\.lifecycle-stage-progress-step\s*\{[^}]*gap:\s*7px;/s,
    /\.lifecycle-stage-progress-icon\s*\{[^}]*width:\s*18px;[^}]*height:\s*18px;/s,
    /@keyframes\s+oysterun-auth-spin\s*\{/,
    /\.host-lifecycle-overlay\s+\.host-update-progress-spinner\s*\{[^}]*animation:\s*oysterun-auth-spin\s+900ms\s+linear\s+infinite;/s,
    /var\(--ink,\s*#2c2118\)/,
    /var\(--ink-soft,\s*#7a6553\)/,
  ]) {
    assert.match(lifecycleCss, required, `oysterun-lifecycle-overlay.css must match ${required}`);
  }

  assert.doesNotMatch(
    sharedFrameSource,
    /const LIFECYCLE_STAGE_PROGRESS\s*=/,
    'SharedHostFrame.tsx must not retain duplicate .oysterun-shared-host-shell-scoped LIFECYCLE_STAGE_PROGRESS'
  );
});

test('P826 document.body Portal (outside .oysterun-shared-host-shell) renders 6-segment bar, unnumbered 18px-icon steps, rotating spinner, and alert box', async (t) => {
  const overlayCss = fs.readFileSync(overlayCssPath, 'utf8');
  const lifecycleCss = fs.readFileSync(lifecycleOverlayCssPath, 'utf8');

  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });

  // Mount directly under document.body with NO .oysterun-shared-host-shell and NO :root variables.
  await page.setContent(`
    <style>
      body { margin: 0; font-family: system-ui, -apple-system, sans-serif; }
      ${overlayCss}
      ${lifecycleCss}
    </style>
    <div class="oysterun-overlay-backdrop" data-oysterun-overlay="host-lifecycle-overlay">
      <div class="oysterun-overlay" role="dialog" aria-modal="true" aria-labelledby="host-lifecycle-overlay-title">
        <div class="oysterun-overlay-content">
          <h2 id="host-lifecycle-overlay-title">Updating Oysterun</h2>
          <div class="host-lifecycle-overlay" data-phase="progress" id="host-lifecycle-overlay-body">
            <p class="host-lifecycle-overlay-lead" id="host-lifecycle-overlay-lead">From 1.6.0-beta.56 to 1.6.0-beta.58. Keep this page open; you do not need to do anything.</p>
            <div class="host-lifecycle-overlay-problem" role="alert" id="host-lifecycle-overlay-problem">
              <strong>Sample problem alert</strong>
            </div>
            <div class="lifecycle-stage-progress lifecycle-stage-progress-running" id="host-lifecycle-overlay-steps" data-progress-kind="update">
              <div class="lifecycle-stage-progress-headline">Step 3 of 6 · Installing the new version · 4 s</div>
              <div class="usage-track lifecycle-stage-progress-track" aria-hidden="true" style="grid-template-columns: repeat(6, minmax(0, 1fr));">
                <i class="lifecycle-stage-progress-segment lifecycle-stage-progress-segment-complete"></i>
                <i class="lifecycle-stage-progress-segment lifecycle-stage-progress-segment-complete"></i>
                <i class="lifecycle-stage-progress-segment lifecycle-stage-progress-segment-running"></i>
                <i class="lifecycle-stage-progress-segment lifecycle-stage-progress-segment-failed"></i>
                <i class="lifecycle-stage-progress-segment lifecycle-stage-progress-segment-pending"></i>
                <i class="lifecycle-stage-progress-segment lifecycle-stage-progress-segment-pending"></i>
              </div>
              <ol class="lifecycle-stage-progress-list">
                <li class="lifecycle-stage-progress-step lifecycle-stage-progress-step-complete">
                  <span class="lifecycle-stage-progress-icon" aria-hidden="true">✓</span>
                  <span>Checking and preparing</span>
                </li>
                <li class="lifecycle-stage-progress-step lifecycle-stage-progress-step-complete">
                  <span class="lifecycle-stage-progress-icon" aria-hidden="true">✓</span>
                  <span>Saving Session restore state</span>
                </li>
                <li class="lifecycle-stage-progress-step lifecycle-stage-progress-step-running">
                  <span class="lifecycle-stage-progress-icon" aria-hidden="true"><span class="host-update-progress-spinner" id="step-spinner"></span></span>
                  <span>Installing the new version</span>
                </li>
                <li class="lifecycle-stage-progress-step lifecycle-stage-progress-step-failed">
                  <span class="lifecycle-stage-progress-icon" aria-hidden="true">✕</span>
                  <span>Verifying the new version</span>
                </li>
                <li class="lifecycle-stage-progress-step lifecycle-stage-progress-step-pending">
                  <span class="lifecycle-stage-progress-icon" aria-hidden="true">○</span>
                  <span>Restart countdown</span>
                </li>
                <li class="lifecycle-stage-progress-step lifecycle-stage-progress-step-pending">
                  <span class="lifecycle-stage-progress-icon" aria-hidden="true">○</span>
                  <span>Restarting and reconnecting</span>
                </li>
              </ol>
            </div>
            <p class="host-lifecycle-overlay-note"><span class="host-update-progress-spinner" id="preparing-spinner" aria-hidden="true"></span> Preparing...</p>
          </div>
        </div>
        <div class="oysterun-overlay-actions">
          <button type="button" class="btn-primary" id="host-lifecycle-result-close-btn">Close</button>
        </div>
      </div>
    </div>
  `);

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1280, height: 860 },
  ]) {
    await page.setViewportSize(viewport);
    const metrics = await page.evaluate(() => {
      const shell = document.querySelector('.oysterun-shared-host-shell');
      const list = document.querySelector('.lifecycle-stage-progress-list');
      const track = document.querySelector('.lifecycle-stage-progress-track');
      const segments = Array.from(document.querySelectorAll('.lifecycle-stage-progress-segment')).map((el) => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return {
          className: el.className,
          height: s.height,
          rectHeight: Math.round(r.height),
          rectWidth: Math.round(r.width),
          backgroundColor: s.backgroundColor,
          borderRadius: s.borderRadius,
        };
      });
      const step = document.querySelector('.lifecycle-stage-progress-step-running');
      const icon = step.querySelector('.lifecycle-stage-progress-icon');
      const stepSpinner = document.getElementById('step-spinner');
      const prepSpinner = document.getElementById('preparing-spinner');
      const problem = document.getElementById('host-lifecycle-overlay-problem');
      const closeBtn = document.getElementById('host-lifecycle-result-close-btn');
      const listStyle = getComputedStyle(list);
      const stepStyle = getComputedStyle(step);
      const stepSpinnerStyle = getComputedStyle(stepSpinner);
      const prepSpinnerStyle = getComputedStyle(prepSpinner);
      return {
        hasSharedHostShell: Boolean(shell),
        listStyleType: listStyle.listStyleType,
        listPaddingLeft: listStyle.paddingLeft,
        listDisplay: listStyle.display,
        trackColumns: getComputedStyle(track).gridTemplateColumns.split(' ').length,
        segments,
        stepColumnGap: stepStyle.columnGap,
        stepFontWeight: stepStyle.fontWeight,
        iconWidth: Math.round(icon.getBoundingClientRect().width),
        iconHeight: Math.round(icon.getBoundingClientRect().height),
        stepSpinnerWidth: Math.round(stepSpinner.getBoundingClientRect().width),
        stepSpinnerHeight: Math.round(stepSpinner.getBoundingClientRect().height),
        stepSpinnerAnimation: stepSpinnerStyle.animationName,
        stepSpinnerBorderTopColor: stepSpinnerStyle.borderTopColor,
        prepSpinnerWidth: Math.round(prepSpinner.getBoundingClientRect().width),
        prepSpinnerHeight: Math.round(prepSpinner.getBoundingClientRect().height),
        prepSpinnerAnimation: prepSpinnerStyle.animationName,
        problemBg: getComputedStyle(problem).backgroundColor,
        problemColor: getComputedStyle(problem).color,
        closeBtnWidth: Math.round(closeBtn.getBoundingClientRect().width),
        actionsWidth: Math.round(closeBtn.parentElement.getBoundingClientRect().width),
      };
    });

    assert.equal(metrics.hasSharedHostShell, false, 'Portal test must run outside .oysterun-shared-host-shell');
    assert.equal(metrics.listStyleType, 'none', `${viewport.width}px: progress list must have list-style: none`);
    assert.equal(metrics.listPaddingLeft, '0px', `${viewport.width}px: progress list must have 0px left padding`);
    assert.equal(metrics.listDisplay, 'grid');
    assert.equal(metrics.trackColumns, 6, `${viewport.width}px: track must render 6 horizontal columns`);
    assert.equal(metrics.segments.length, 6);
    for (const seg of metrics.segments) {
      assert.equal(seg.height, '7px', `${viewport.width}px: segment height must be 7px (${seg.className})`);
      assert.equal(seg.rectHeight, 7);
      assert.ok(seg.rectWidth >= 20, `${viewport.width}px: segment width must be visible (${seg.rectWidth}px)`);
      assert.notEqual(seg.backgroundColor, 'rgba(0, 0, 0, 0)', `${viewport.width}px: segment must have visible background (${seg.className})`);
      assert.equal(seg.borderRadius, '999px');
    }
    assert.equal(metrics.segments[0].backgroundColor, 'rgb(166, 84, 35)', 'complete segment uses #a65423 fallback');
    assert.equal(metrics.segments[3].backgroundColor, 'rgb(164, 71, 54)', 'failed segment uses #a44736 fallback');
    assert.equal(metrics.stepColumnGap, '7px');
    assert.equal(metrics.stepFontWeight, '700');
    assert.equal(metrics.iconWidth, 18);
    assert.equal(metrics.iconHeight, 18);
    assert.equal(metrics.stepSpinnerWidth, 18);
    assert.equal(metrics.stepSpinnerHeight, 18);
    assert.equal(metrics.stepSpinnerAnimation, 'oysterun-auth-spin');
    assert.equal(metrics.stepSpinnerBorderTopColor, 'rgb(166, 84, 35)');
    assert.equal(metrics.prepSpinnerWidth, 18);
    assert.equal(metrics.prepSpinnerHeight, 18);
    assert.equal(metrics.prepSpinnerAnimation, 'oysterun-auth-spin');
    assert.equal(metrics.problemBg, 'rgb(242, 207, 207)');
    assert.equal(metrics.problemColor, 'rgb(122, 20, 20)');
    assert.ok(Math.abs(metrics.closeBtnWidth - metrics.actionsWidth) <= 2, 'Close button fills overlay actions width');
  }
});
