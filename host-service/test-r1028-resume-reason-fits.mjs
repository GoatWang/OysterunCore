// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

// ROUND_20261028 (Owner decision B, Manager layout decision): "No conversation to resume: this
// Session was stopped before its first message." is read in full at 1280 and 390 px, in the
// Sessions page History menu (the disabled Resume item wraps inside the unchanged menu width) and
// in the stopped Session's read-only Chat bar (the disabled button grows to hold it). Other
// reasons, the other menu items and the resumable button keep their look. Vite builds a page from
// the real components with the real styles (vanilla-extract, folds, the Host page styles); only
// the committed bootstrap read is replaced so the bar can be shown for each state. Not HP evidence.
// P421: the Sessions page and its History menu are gone; the menu drawn here only supplies the
// shared reason wording, and the read-only Chat bar is measured.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webChatRoot = path.join(repoRoot, 'dev/client/web-chat');
const webChatRequire = createRequire(path.join(webChatRoot, 'package.json'));
// These packages resolve to their CommonJS builds from here; their exports sit on the default object too.
const load = async (name) => {
  const module = await import(pathToFileURL(webChatRequire.resolve(name)).href);
  return { ...(module.default || {}), ...module };
};
const { build } = await load('vite');
const reactModule = await load('@vitejs/plugin-react');
const react = typeof reactModule.default === 'function' ? reactModule.default : reactModule.default.default;
const { vanillaExtractPlugin } = await load('@vanilla-extract/vite-plugin');
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SENTENCE = 'No conversation to resume: this Session was stopped before its first message.';

const hostClient = path.join(webChatRoot, 'src/oysterun/OysterunHostClient.ts');
// Generated next to the web client so its dependencies resolve (untracked).
const pageDir = path.join(webChatRoot, '.r1028-resume-reason-fits');
rmSync(pageDir, { recursive: true, force: true });
mkdirSync(pageDir);
writeFileSync(path.join(pageDir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="./main.tsx"></script></body></html>');
writeFileSync(path.join(pageDir, 'main.tsx'), `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import 'folds/dist/style.css';
import '../../session-data/session-action-menu-contract.css';
import { configClass, varsClass, lightTheme } from 'folds';
import { onLightFontWeight } from '../src/config.css';
import { OysterunReadOnlyChatBar } from '../src/oysterun/OysterunReadOnlyChatBar';
import * as sessions from '../src/oysterun/surfaces/sessions/SessionsSurface';
import { SHARED_HOST_SCOPED_STYLES } from '../src/oysterun/surfaces/shared/SharedHostFrame';
import { SessionActionIcon } from '../src/oysterun/sessionRowActions';

document.body.classList.add(configClass, varsClass, lightTheme, onLightFontWeight);
const params = new URLSearchParams(location.search);
const reason = params.get('reason');
window.__r1028Bootstrap = { stopped_session_resume: { in_history: true, resume_supported: !reason, resume_unavailable_reason: reason || null } };
// The menu item as SessionsSurface renders it (Beta before R1028 had no wrap option).
const Copy = sessions.SessionActionCopy || (({ children }) => <span className="session-row-menu-action-copy">{children}</span>);
const wrap = (value) => (sessions.resumeReasonShownInFull ? sessions.resumeReasonShownInFull(value) : false);
const label = reason ? sessions.resumeUnavailableReason({ resume_unavailable_reason: reason }) : 'Resume Chat';
const style = document.createElement('style');
style.textContent = SHARED_HOST_SCOPED_STYLES;
document.head.appendChild(style);
createRoot(document.getElementById('root')).render(
  <MemoryRouter>
    <div className="oysterun-shared-host-shell">
      <div className="session-action-menu-panel" role="menu" style={{ left: innerWidth - 202, top: 12 }}>
        <button className="session-row-menu-action" type="button" role="menuitem" data-r1028-item="duplicate">
          <SessionActionIcon name="duplicate" /><Copy>Duplicate Setup</Copy>
        </button>
        <button className="session-row-menu-action" type="button" role="menuitem" disabled={Boolean(reason)} data-r1028-item="resume">
          <SessionActionIcon name="resume" /><Copy wrap={Boolean(reason) && wrap(reason)}>{label}</Copy>
        </button>
      </div>
    </div>
    <div style={{ position: 'fixed', left: 0, right: 0, bottom: 0 }} data-r1028-bar>
      <OysterunReadOnlyChatBar sessionId="r1028-session" />
    </div>
  </MemoryRouter>
);
`);

const outDir = mkdtempSync(path.join(os.tmpdir(), 'r1028-resume-reason-fits-'));
await build({
  configFile: false,
  root: pageDir,
  base: './',
  logLevel: 'error',
  plugins: [
    react(),
    vanillaExtractPlugin(),
    {
      // Only the committed-bootstrap read is replaced; every other Host client export is real.
      name: 'r1028-committed-bootstrap',
      enforce: 'pre',
      async resolveId(source, importer, options) {
        if (source.endsWith('?r1028-real') || !/OysterunHostClient$/.test(source)) return null;
        const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
        return resolved && resolved.id === hostClient ? '\0r1028-host-client' : null;
      },
      load(id) {
        if (id !== '\0r1028-host-client') return null;
        return `export * from ${JSON.stringify(`${hostClient}?r1028-real`)};
export function getOysterunCommittedMatrixBootstrap() { return window.__r1028Bootstrap; }`;
      },
    },
  ],
  build: { outDir, emptyOutDir: true, minify: false, target: 'es2022' },
});

const server = createServer((request, response) => {
  const file = path.join(outDir, decodeURIComponent(new URL(request.url, 'http://x').pathname));
  if (!file.startsWith(outDir) || !existsSync(file) || file === outDir + '/') {
    response.writeHead(404).end();
    return;
  }
  const type = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.html') ? 'text/html' : 'application/octet-stream';
  response.writeHead(200, { 'content-type': type }).end(readFileSync(file));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: existsSync(chromePath) ? chromePath : undefined });
test.after(async () => {
  await browser.close();
  server.close();
  rmSync(outDir, { recursive: true, force: true });
});

async function measure(width, reason) {
  const tab = await browser.newPage({ viewport: { width, height: 700 } });
  await tab.goto(`${origin}/index.html${reason ? `?reason=${reason}` : ''}`);
  await tab.waitForSelector('[data-oysterun-read-only-resume-chat]');
  const result = await tab.evaluate(() => {
    const box = (element) => element.getBoundingClientRect();
    const inside = (inner, outer) => inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5 && inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5;
    const fits = (element) => element.scrollWidth <= element.clientWidth + 1 && element.scrollHeight <= element.clientHeight + 1;
    const panel = document.querySelector('.session-action-menu-panel');
    const item = (name) => {
      const button = document.querySelector(`[data-r1028-item="${name}"]`);
      const copy = button.querySelector('.session-row-menu-action-copy');
      return { text: copy.textContent, height: Math.round(box(button).height), whiteSpace: getComputedStyle(copy).whiteSpace, copyFits: fits(copy), copyInButton: inside(box(copy), box(button)), buttonInPanel: inside(box(button), box(panel)) };
    };
    const barButton = document.querySelector('[data-oysterun-read-only-resume-chat]');
    const barText = barButton.querySelector('p, span') || barButton;
    return {
      panelWidth: Math.round(box(panel).width),
      duplicate: item('duplicate'),
      resume: item('resume'),
      bar: { text: barButton.textContent, disabled: barButton.disabled, height: Math.round(box(barButton).height), buttonFits: fits(barButton), textInButton: inside(box(barText), box(barButton)), inViewport: box(barButton).left >= 0 && box(barButton).right <= innerWidth },
    };
  });
  await tab.close();
  return result;
}

const baseline = {};
for (const width of [1280, 390]) {
  baseline[width] = await measure(width, null);
  test(`${width}px: the "stopped before its first message" reason is read in full in the read-only Chat bar`, async () => {
    const result = await measure(width, 'provider_resume_metadata_missing');
    const detail = JSON.stringify(result);
    assert.equal(result.resume.text, SENTENCE);
    assert.equal(result.bar.text, SENTENCE);
    assert.equal(result.bar.disabled, true, 'Resume stays disabled');
    assert.ok(result.bar.buttonFits && result.bar.textInButton && result.bar.inViewport, `the bar button shows the whole sentence (${detail})`);
  });
  test(`${width}px: other reasons and the resumable button look as before`, async () => {
    const other = await measure(width, 'agent_folder_missing');
    const resumable = baseline[width];
    assert.equal(resumable.bar.text, 'Resume Chat');
    assert.equal(resumable.bar.disabled, false);
    const plainHeight = resumable.bar.height;
    assert.ok(plainHeight > 0 && plainHeight <= 40, `the Resume Chat button keeps its size (${plainHeight})`);
    assert.equal(other.bar.height, plainHeight, `another reason keeps the bar button size (${JSON.stringify(other.bar)})`);
  });
}
