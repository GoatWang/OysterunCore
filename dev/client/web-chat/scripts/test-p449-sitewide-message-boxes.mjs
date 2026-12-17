import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';

const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('P449 page surfaces publish action results through the shared shell notice', () => {
  const cases = [
    ['src/oysterun/surfaces/settings/HostPreferencesSurface.tsx', 'showUpdateError'],
    ['src/oysterun/surfaces/settings/VoiceInputUsageSurface.tsx', "action: { label: 'Retry'"],
    ['src/oysterun/surfaces/usage/UsageSurface.tsx', 'showOysterunShellNotice(providerCheckError'],
    ['src/oysterun/surfaces/scheduler/SchedulerSurface.tsx', 'showOysterunShellNotice(status)'],
    ['src/oysterun/surfaces/sessions/SessionSetupSurface.tsx', 'showOysterunShellNotice(banner.message'],
    ['src/oysterun/surfaces/sessions/FolderSessionsSurface.tsx', 'showOysterunShellNotice(error'],
    ['src/oysterun/surfaces/loop/LoopSurface.tsx', 'showOysterunShellNotice(message)'],
    ['src/oysterun/surfaces/profile/ProfileSurface.tsx', 'showOysterunShellNotice(recentTagsError'],
    ['src/oysterun/surfaces/mail/OriginalMailConsumer.ts', 'showToast(lastPresentedError, true)'],
    ['src/oysterun/surfaces/standalone/WebsiteSurface.tsx', 'website-project-registration:'],
    ['src/oysterun/surfaces/standalone/BrowserSurface.tsx', 'showOysterunShellNotice(error'],
    ['src/oysterun/surfaces/terminal/TerminalSurface.tsx', 'showOysterunShellNotice(error'],
    ['src/oysterun/surfaces/utilities/StandaloneUtilitySurfaces.tsx', 'showOysterunShellNotice(state.error'],
    ['src/oysterun/explorer/ExplorerView.tsx', 'showOysterunShellNotice(error'],
    ['src/oysterun/preview/PreviewSurface.tsx', 'showOysterunShellNotice(notice.message'],
    ['src/oysterun/surfaces/search/OysterunMessageSearch.tsx', "Couldn't search messages right now"],
  ];
  for (const [file, expected] of cases) {
    assert.match(read(file), new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), file);
  }
});

test('Web copy has one publisher and no route-local duplicate presentation owner', () => {
  const website = read('src/oysterun/surfaces/standalone/WebsiteSurface.tsx');
  const router = read('src/app/pages/Router.tsx');
  assert.match(
    website,
    /const message = `Copied link for \$\{entry\.displayName\}`;\s*showOysterunShellNotice\(message\)/
  );
  const standaloneRoutes = router.match(
    /<Route element=\{<Outlet \/>\}>[\s\S]*?<Route path="\/app\/web" element=\{<WebsiteSurface \/>\} \/>[\s\S]*?<\/Route>/
  )?.[0];
  assert.ok(standaloneRoutes, 'Mail and Web share the route without another notice subscriber');
  assert.doesNotMatch(standaloneRoutes, /OysterunShellNoticeRegion/);
});

test('polling and project-conflict notices suppress only after explicit dismissal and resolve', () => {
  // P421: the Sessions entry (former Sessions page) keeps the stale-Session
  // notice until × and suppresses its load error after dismissal.
  const sessions = read('src/oysterun/surfaces/sessions/SessionsSurface.tsx');
  assert.match(sessions, /showOysterunShellNotice\(notice, \{ persistent: true \}\)/);
  assert.doesNotMatch(sessions, /showOysterunShellNotice\(notice, \{ error: true \}\)/);
  assert.match(sessions, /dedupeKey: `sessions-entry:\$\{message\}`,\s*suppressAfterDismiss: true/);

  for (const file of [
    'src/oysterun/surfaces/scheduler/SchedulerSurface.tsx',
    'src/oysterun/surfaces/standalone/WebsiteSurface.tsx',
  ]) {
    const source = read(file);
    assert.match(source, /suppressAfterDismiss: true/);
    assert.match(source, /resolveOysterunShellNotice\(previous\)/);
  }
});

test('Session Setup disables Start for a blank name and routes submitted failures to the page-top notice', () => {
  const setup = read('src/oysterun/surfaces/sessions/SessionSetupSurface.tsx');
  const startButton = setup.match(/id="create-start-btn"[\s\S]*?<\/button>/)?.[0] || '';
  assert.match(startButton, /type="submit"/);
  assert.match(startButton, /disabled=\{[\s\S]*?schedulerMode\s*\?[^:]*:\s*busy\s*\|\|\s*!form\.sessionName\.trim\(\)/);
  assert.match(setup, /const \[, setError\] = useState\(''\)/);
  assert.match(setup, /const showSetupError = \(message: string\) => \{[\s\S]*setBanner\(\{ message, error: true \}\)/);
  assert.match(setup, /const startStep = resume \? 'Could not resume session' : 'Could not start session'/);
  assert.match(setup, /catch \(reason\)[\s\S]*showSetupError\(/);
  assert.match(setup, /showOysterunShellNotice\(banner\.message, \{ error: banner\.error \}\)/);
});

test('immediate update rejection closes the confirmation and keeps the memory-help link in the top notice', () => {
  const controller = read('src/oysterun/OysterunHostRestartHandoff.ts');
  const preferences = read('src/oysterun/surfaces/settings/HostPreferencesSurface.tsx');
  assert.match(
    controller,
    /showFailure[\s\S]*running: false,\s*requestPending: false,\s*confirmationVisible: false/
  );
  assert.match(preferences, /showOysterunShellNotice\([\s\S]*Add Linux swap[\s\S]*dedupeKey: key/);
  assert.doesNotMatch(preferences, /id="host-update-memory-help"/);
  assert.doesNotMatch(preferences, /id="host-update-beta-memory-help"/);
});

test('chat action failures use the shared notice while field validation and persistent controls remain local', () => {
  const roomInput = read('src/app/features/room/RoomInput.tsx');
  const semantic = read('src/oysterun/OysterunSemanticRenderer.tsx');
  const message = read('src/app/features/room/message/Message.tsx');
  assert.match(roomInput, /const publishVoiceInputNotice = useCallback[\s\S]*?showOysterunShellNotice\(message, \{ error: !informational \}\);/);
  assert.match(roomInput, /const publishMediaUploadNotice = useCallback[\s\S]*?showOysterunShellNotice\(message, \{ error: isError \}\);/);
  assert.match(semantic, /showOysterunShellNotice\(controlError/);
  assert.match(message, /showOysterunShellNotice\("Couldn't delete this message\. Try again\."/);
  assert.match(message, /showOysterunShellNotice\("Couldn't report this message\. Try again\."/);
  assert.match(semantic, /validationError &&/);
  assert.match(roomInput, /voiceInputInformational|voiceInputNoticeInformational/);
});

test('persistent page-top notice does not cover the open Host menu at desktop or phone width', async (t) => {
  const sharedFrame = read('src/oysterun/surfaces/shared/SharedHostFrame.tsx');
  const legacyStyles = read('../web/src/styles.css');
  const noticeStyles = read('../session-data/session-notice.css');
  const menuStacking = sharedFrame.match(
    /const INTERACTIVE_MENU_STACKING = `([\s\S]*?)`;/
  )?.[1];
  assert.ok(menuStacking, 'the shared Host frame declares its interactive menu stacking rule');
  assert.match(menuStacking, /\.menu-drawer\s*\{\s*z-index:\s*340;/);
  assert.match(noticeStyles, /\.oysterun-notice-rail\s*\{[\s\S]*?z-index:\s*330;/);
  assert.match(read('../session-data/oysterun-overlay.css'), /z-index:\s*300;/);

  const executablePath = process.env.P449_BROWSER_EXECUTABLE_PATH;
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
  t.after(() => browser.close());
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    await page.setContent(`
      <style>
        :root { --topbar-height: 72px; --safe-area-top: 0px; --shadow: 0 8px 30px rgba(0,0,0,.2); }
        ${legacyStyles}
        ${noticeStyles}
        ${menuStacking}
      </style>
      <div class="oysterun-shared-host-shell">
        <aside class="menu-drawer">
          <div class="menu-drawer-panel"><div class="menu-nav">
            <button id="host-preferences" class="menu-item" type="button">Host Preferences</button>
            <button class="menu-item" type="button">Open Terminal</button>
          </div></div>
        </aside>
        <div class="oysterun-notice-rail">
          <div class="oysterun-notice oysterun-notice-has-action">
            <span class="oysterun-notice-message">Update complete</span>
            <span class="oysterun-notice-controls"><button type="button">Open Update</button></span>
          </div>
        </div>
      </div>
    `);
    await page.locator('#host-preferences').evaluate((button) => {
      button.addEventListener('click', () => {
        document.body.dataset.hostPreferencesClicked = 'true';
      });
    });
    const point = await page.locator('#host-preferences').evaluate((button) => {
      const box = button.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      return {
        x,
        y,
        topElementId: document.elementFromPoint(x, y)?.id || '',
        menuZ: Number(getComputedStyle(button.closest('.menu-drawer')).zIndex),
        noticeZ: Number(getComputedStyle(document.querySelector('.oysterun-notice-rail')).zIndex),
      };
    });
    assert.equal(point.topElementId, 'host-preferences', `${width}px first menu item is unobscured`);
    assert.ok(point.menuZ > point.noticeZ, `${width}px menu is above the notice rail`);
    await page.mouse.click(point.x, point.y);
    await page.waitForFunction(() => document.body.dataset.hostPreferencesClicked === 'true');
    assert.equal(
      await page.locator('body').getAttribute('data-host-preferences-clicked'),
      'true',
      `${width}px first menu item is clickable`
    );
    await page.close();
  }
});

test('persistent notice and both header prompts remain visible and clickable', async (t) => {
  const statusSource = read('src/oysterun/surfaces/SessionSurfaceStatus.tsx');
  const legacyStyles = read('../web/src/styles.css');
  const noticeStyles = read('../session-data/session-notice.css');
  assert.match(statusSource, /--oysterun-header-prompts-bottom/);
  assert.match(statusSource, /new ResizeObserver\(syncNoticeOffset\)/);
  assert.match(statusSource, /new MutationObserver\(syncNoticeOffset\)/);
  assert.match(
    noticeStyles,
    /calc\(var\(--oysterun-header-prompts-bottom, 68px\) \+ 10px\)/
  );

  const executablePath = process.env.P449_BROWSER_EXECUTABLE_PATH;
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
  t.after(() => browser.close());
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    await page.setContent(`
      <style>
        :root { --topbar-height: 72px; --safe-area-top: 0px; --shadow: 0 8px 30px rgba(0,0,0,.2); }
        ${legacyStyles}
        ${noticeStyles}
      </style>
      <div class="app-shell">
        <header class="topbar">Host Preferences</header>
        <div class="session-notification-region">
          <section class="session-notification-row update-reminder-box">
            <div class="session-notification-copy"><strong>Oysterun update available</strong><p>A newer version is available.</p></div>
            <div class="session-notification-actions"><button id="update-not-now">Not now</button></div>
          </section>
          <section class="session-notification-row notification-permission-prompt">
            <div class="session-notification-copy"><strong>Enable Oysterun notifications?</strong><p>Oysterun can notify this browser.</p></div>
            <div class="session-notification-actions"><button id="permission-not-now">Not now</button></div>
          </section>
        </div>
      </div>
      <div class="oysterun-notice-rail">
        <div class="oysterun-notice oysterun-notice-error oysterun-notice-has-action">
          <span class="oysterun-notice-message">Update did not succeed.</span>
          <span class="oysterun-notice-controls"><button id="notice-action" type="button">Copy recovery prompt</button></span>
        </div>
      </div>
    `);
    await page.evaluate(() => {
      const region = document.querySelector('.session-notification-region');
      const bottom = Math.ceil(region.getBoundingClientRect().bottom) + 12;
      document.body.style.setProperty('--oysterun-header-prompts-bottom', `${bottom}px`);
      for (const id of ['update-not-now', 'permission-not-now', 'notice-action']) {
        document.getElementById(id).addEventListener('click', () => {
          document.body.setAttribute(`data-${id}-clicked`, 'true');
        });
      }
    });
    const layout = await page.evaluate(() => {
      const region = document.querySelector('.session-notification-region').getBoundingClientRect();
      const rail = document.querySelector('.oysterun-notice-rail').getBoundingClientRect();
      return { regionBottom: region.bottom, railTop: rail.top };
    });
    assert.ok(layout.railTop > layout.regionBottom, `${width}px notice starts below both prompts`);
    for (const id of ['update-not-now', 'permission-not-now', 'notice-action']) {
      const button = page.locator(`#${id}`);
      const topElementId = await button.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.id || '';
      });
      assert.equal(topElementId, id, `${width}px ${id} is unobscured`);
      await button.click();
      await page.waitForFunction(
        (clickedId) => document.body.getAttribute(`data-${clickedId}-clicked`) === 'true',
        id
      );
    }
    await page.close();
  }
});

test('shared notices match the passed lifecycle-result notice design at phone and desktop widths', () => {
  const noticeStyles = read('../session-data/session-notice.css');
  const noticeComponent = read('src/oysterun/OysterunNotice.tsx');
  const shellComponent = read('src/oysterun/OysterunShellNotice.tsx');

  assert.match(noticeStyles, /width:\s*min\(720px, calc\(100% - 40px\)\)/);
  assert.match(noticeStyles, /border-radius:\s*16px/);
  assert.match(noticeStyles, /background:\s*#fffaf2/);
  assert.match(noticeStyles, /background:\s*#f6dcd8/);
  assert.match(noticeStyles, /box-shadow:\s*0 14px 36px rgba\(43, 27, 12, 0\.18\)/);
  assert.match(noticeStyles, /\.oysterun-notice-message strong\s*\{[\s\S]*?font-size:\s*15\.5px/);
  assert.match(noticeStyles, /\.oysterun-notice-has-action \.oysterun-notice-controls\s*\{[\s\S]*?margin-top:\s*12px/);
  assert.match(noticeStyles, /background:\s*rgba\(185, 99, 53, 0\.14\)/);
  assert.match(noticeStyles, /background:\s*rgba\(161, 60, 49, 0\.13\)/);
  assert.match(noticeStyles, /@media \(max-width: 700px\)[\s\S]*?width:\s*calc\(100% - 24px\)/);
  assert.match(noticeStyles, /env\(safe-area-inset-top, 0px\)/);
  assert.match(noticeComponent, /compact \? 'oysterun-notice-compact' : ''/);
  assert.match(shellComponent, /compact=\{notice\.compact\}/);
  assert.match(
    read('src/oysterun/OysterunLifecycleResultNotice.tsx'),
    /showOysterunShellNotice\(OYSTERUN_RECOVERY_PROMPT_COPIED, \{ compact: true \}\)/
  );
});
