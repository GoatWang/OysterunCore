#!/usr/bin/env node
import "../../../../host-service/production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit } from "playwright";

const __dirname = dirname(fileURLToPath(import.meta.url));
const webChatRoot = resolve(__dirname, "..");

const readSrc = (rel) => readFileSync(join(webChatRoot, "src", rel), "utf8");

// 1. /app/setup surface contract: 4 questions, default-ON telemetry (Override 2),
// Step 2 localhost ZERO QR, Step 2A download QR + Back/Skip ZERO Step 2B QR.
const setupSrc = readSrc("oysterun/surfaces/setup/OysterunSetupSurface.tsx");
assert.match(setupSrc, /useState\(true\)/, "Step 1 telemetry toggle must default ON (Override 2)");
assert.match(setupSrc, /setup-display-name/, "Step 1 must include Host name field");
assert.match(setupSrc, /setup-browse-root/, "Step 1 must include Default project browse root field");
assert.match(setupSrc, /sectionId="setup-project-root"/, "Step 1 question 2 must include matching Project Root info button");
assert.match(setupSrc, /first-level project folders directly under Project Root can use Oysterun[\s\S]*Website, Scheduler, and one-click Skills updates/, "Setup question 2 info must explain first-level Project Root requirement");
assert.match(setupSrc, /sectionId="setup-project-root"[\s\S]*created automatically if needed[\s\S]*<\/OysterunInfoButton>/, "A3: Setup question 2 info popover must retain 'created automatically if needed'");
assert.doesNotMatch(setupSrc, /Folder where Oysterun browses your projects \(created automatically if needed\)\./, "A3: duplicate inline helper line below setup-browse-root must be removed");
assert.match(setupSrc, /setup-password/, "Step 1 must include Host password field");
assert.match(setupSrc, /setup-telemetry-toggle/, "Step 1 must include Help improve Oysterun? toggle");
assert.match(setupSrc, /setup-choose-localhost-btn/, "Step 2 must include localhost choice");
assert.match(setupSrc, /https:\/\/oysterun\.com\/download/, "Step 2A must link to smart download URL");
assert.match(setupSrc, /setup-phone-back-btn/, "Step 2A must include Back button");
assert.match(setupSrc, /setup-phone-skip-btn/, "Step 2A must include Skip & Open Oysterun button");
assert.match(setupSrc, /\/auth\/pairing-qr/, "Step 2B must use /auth/pairing-qr when remote_ready or direct_pair (P851/P852)");
assert.doesNotMatch(setupSrc, /\/dev\/login-qr/, "Step 2B must not call nonexistent /dev/login-qr");
assert.match(setupSrc, /public\/res\/oysterun\/avatars\/oysterun\.png/, "Setup header logo must import bundled oysterun.png asset");
assert.doesNotMatch(setupSrc, /\/static\/oysterun_logo_v5\.PNG/, "Setup header logo must not reference unserved /static/oysterun_logo_v5.PNG");

// 2. Router & AuthBoundary include /app/setup cleanly.
const routerSrc = readSrc("app/pages/Router.tsx");
assert.match(routerSrc, /path="\/app\/setup"/, "Router must register /app/setup");
const authBoundarySrc = readSrc("oysterun/OysterunHostAuthBoundary.tsx");
assert.match(
  authBoundarySrc,
  /import\s*\{[^}]*\bisOysterunNativeApp\b[^}]*\}\s*from\s*['"]\.\/device\/OysterunDevice['"]/,
  "AuthBoundary must import isOysterunNativeApp from ./device/OysterunDevice (prevents unauthenticated /app/setup ReferenceError)"
);
assert.match(authBoundarySrc, /\/setup\/status/, "AuthBoundary must check /setup/status for uninitialized /app/setup");
assert.match(authBoundarySrc, /setState\('setup'\)/, "AuthBoundary must allow uninitialized /app/setup without LoginScreen");

// 3. Single layered Host Preferences (2 groups, default expanded, Local only hiding, zero Stop Host on Web).
const hpSrc = readSrc("oysterun/surfaces/settings/HostPreferencesSurface.tsx");
assert.match(hpSrc, /group: 'host-management'/, "TOC must include Host Management group");
assert.match(hpSrc, /group: 'advanced-ai'/, "TOC must include Advanced & AI group");
assert.match(hpSrc, /label: 'Connection'/, "TOC must include Connection group");
assert.match(hpSrc, /label: 'Authorized Devices'/, "TOC must include Authorized Devices");
assert.match(hpSrc, /label: 'Local Access'/, "TOC must include Local Access");
assert.match(hpSrc, /label: 'Remote Access'/, "TOC must include Remote Access");
assert.match(hpSrc, /label: 'Pairing QR code'/, "TOC must include Pairing QR code");
assert.match(hpSrc, /label: 'Host Settings'/, "TOC must rename Host Identity to Host Settings (P901)");
assert.match(hpSrc, /tocUpdateSectionIds\.add\(HOST_PREFERENCES_UPDATE_SECTION_ID\)/, "TOC must show update dot on Host Update");
assert.match(hpSrc, /isLocalOnly/, "Host Preferences must conditionally hide remote-only rows in Local only");
assert.match(hpSrc, /host-remote-access-toggle/, "Remote Access must render the Remote Access switch");
assert.match(hpSrc, /\/dev\/preferences\/remote-access/, "Remote Access switch must call POST /dev/preferences/remote-access");
assert.match(hpSrc, /Bind an Apple or Google account to enable Remote Access\./, "Unbound Host must explain account binding requirement");
assert.match(hpSrc, /Only first-level project folders directly under Project Root can use Oysterun Website, Scheduler, and one-click Skills updates\./, "Host Preferences Project Root info must explain first-level Website, Scheduler, and one-click Skills updates");
assert.doesNotMatch(hpSrc, /host-connection-enable-remote-btn/, "Redundant setup shortcut button in Connection & QR must be replaced by the Remote Access switch");
assert.doesNotMatch(hpSrc, /Stop Oysterun Host|Stop Host/, "Web Host Preferences must NOT render a Stop Host button");

// 3b. P848 §2.3.1: 3-level Host Preferences TOC indentation (0 / 11 / 23px) at every width.
const sharedFrameSrc = readSrc("oysterun/surfaces/shared/SharedHostFrame.tsx");
const subIndentMatches = [...sharedFrameSrc.matchAll(/\.hp-toc-item-sub\s*\{\s*margin-left:\s*(\d+)px;/g)];
assert.ok(subIndentMatches.length >= 4, "SharedHostFrame must define .hp-toc-item-sub margin-left across breakpoints");
for (const m of subIndentMatches) {
  assert.equal(m[1], "23", `All .hp-toc-item-sub rules must keep 23px level-3 indent (got ${m[1]}px)`);
}

// 4. HostAccountSection supports P901 integrated Remote Access actions (Setup Remote Access / Unbind this Host).
const accountSrc = readSrc("oysterun/surfaces/settings/HostAccountSection.tsx");
assert.match(accountSrc, /Setup Remote Access/, "Account section must offer clickable Setup Remote Access");
assert.match(accountSrc, /Unbind this Host/, "Account section must offer Unbind this Host when bound");

// 5. ManagedCustomAddress stays on localhost/LAN and emits P449 notice instead of redirecting to remote URL.
const customAddrSrc = readSrc("oysterun/surfaces/settings/ManagedCustomAddress.tsx");
assert.match(customAddrSrc, /isLocalOrLanBrowserOrigin/, "ManagedCustomAddress must detect localhost/LAN origins");
assert.match(customAddrSrc, /showOysterunShellNotice/, "ManagedCustomAddress must emit P449 shell notice on localhost/LAN");

// 6. Update reminder jumps directly to #host-preferences-update-section.
const updateRemSrc = readSrc("oysterun/OysterunUpdateReminder.tsx");
assert.match(updateRemSrc, /\/app\/settings#host-preferences-update-section/, "Update reminder must anchor to Host Update section");

// 7. SessionsSurface 3-state provider detection onboarding with Re-check (zero provider mutation)
// and single inline paragraph wrapper so "Re-check." never splits onto separate lines.
const sessionsSrc = readSrc("oysterun/surfaces/sessions/SessionsSurface.tsx");
assert.match(sessionsSrc, /\/provider-auth\/status\?provider=/, "SessionsSurface must query /provider-auth/status?provider=<id> for installed CLIs (P0-A)");
assert.match(sessionsSrc, /mergeProviderAuthStatus/, "SessionsSurface must use mergeProviderAuthStatus");
assert.match(sessionsSrc, /classifyProviderOnboarding/, "SessionsSurface must use classifyProviderOnboarding");
assert.match(sessionsSrc, /onboardingState[\s\S]*signed_out[\s\S]*missing/, "SessionsSurface must distinguish missing, signed_out, and ready providers");
assert.match(sessionsSrc, /Re-check/, "SessionsSurface must provide Re-check button");
assert.match(
  sessionsSrc,
  /<p style=\{\{\s*margin:\s*0\s*\}\}>[\s\S]*then click[\s\S]*<strong style=\{\{[^}]*display:\s*'inline'[^}]*\}\}>Re-check<\/strong>\.\s*<\/p>/,
  "0-CLI onboarding copy must keep 'then click Re-check.' inside one inline paragraph"
);

// 8. macOS menu bar icon script extracts monochrome cutout template alpha & ridge lines from white qlmanage canvas (S2 C1).
const macBuildScript = readFileSync(resolve(webChatRoot, "../../..", "tool_scripts/build_macos_desktop_app.sh"), "utf8");
assert.match(macBuildScript, /255 - sl/, "build_macos_desktop_app.sh must convert black-on-white silhouette luminance to alpha");
assert.match(macBuildScript, /lumGrid/, "build_macos_desktop_app.sh must compute full-color luminance grid for inner cavity cutout");
assert.match(macBuildScript, /Sobel luminance gradient/, "build_macos_desktop_app.sh must preserve crisp inner oyster ridge lines");
assert.match(macBuildScript, /isTemplate=true/, "build_macos_desktop_app.sh must preserve macOS template icon contract");
assert.doesNotMatch(macBuildScript, /ln -s[^\n]*\$\{RUNTIME_DIR\}\/bin\/npm/, "build_macos_desktop_app.sh must never symlink runtime/bin/npm");
assert.match(macBuildScript, /\$\{RUNTIME_DIR\}\/bin\/npm/, "build_macos_desktop_app.sh must forbid runtime/bin/npm");

// 9. macOS launcher treats exit 75 (EX_TEMPFAIL) as slow cold boot without false reinstall modal and auto-opens on periodic health poll.
const macMainSwift = readFileSync(resolve(webChatRoot, "../../..", "desktop/macos/OysterunHostApp/main.swift"), "utf8");
const termIdx = macMainSwift.indexOf("if finished.terminationStatus == 75");
assert.ok(termIdx > 0, "main.swift must handle exit code 75 (EX_TEMPFAIL) in terminationHandler");
const termBranch = macMainSwift.slice(termIdx, macMainSwift.indexOf("if finished.terminationStatus != 0", termIdx));
assert.doesNotMatch(termBranch, /reportRuntimeUnavailable/, "exit code 75 branch must NEVER trigger reportRuntimeUnavailable");
assert.match(termBranch, /self\.state\.runtimeUnavailable = false/, "exit code 75 branch must keep runtimeUnavailable=false");
assert.match(
  macMainSwift,
  /pollTimer = Timer\.scheduledTimer[\s\S]{0,220}openOnFirstReachable:\s*!self\.noAutoOpen && !self\.didAutoOpenBrowser/,
  "periodic health timer must keep auto-opening initial workspace once slow boot becomes reachable"
);

// 10. Case 1 c-01 rendered browser layout regression (Chromium + WebKit/Safari engine):
// Under the real app shell (html { height: 100%; overflow: hidden; }, body { height: 100%; },
// #root { height: 100%; display: flex; flex-direction: column; }, plus pinned desktop sidebar grid),
// /app/setup MUST scroll cleanly inside .oysterun-setup-page so Question 4 (default ON) and Submit
// are reachable via real scroll and directly clickable on short/narrow viewports (e.g. 1024x588
// guest Safari inside 1280x800 and 390x588 narrow mobile) as well as normal/tall layouts (1440x960).
const indexCss = readSrc("index.css");
const setupCss = readSrc("oysterun/surfaces/setup/OysterunSetupSurface.css");
const noticeCss = readFileSync(resolve(webChatRoot, "../session-data/session-notice.css"), "utf8");

function buildSetupShellHtml({ pinnedSidebar = false, warmHostWrapper = false, folderPickerOpen = false } = {}) {
  const setupMarkup = `
    <div class="oysterun-setup-page" data-oysterun-setup-page="step1">
      <header class="oysterun-setup-header">
        <div class="oysterun-setup-brand">
          <img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='34' height='34'%3E%3Crect width='34' height='34' rx='8' fill='%23b96335'/%3E%3C/svg%3E" alt="Oysterun Host" />
          <span class="oysterun-setup-brand-title">Oysterun Host</span>
        </div>
        <span class="oysterun-setup-step-badge" id="oysterun-setup-step-badge">FIRST-RUN SETUP · STEP 1 OF 2</span>
      </header>
      <main class="oysterun-setup-card">
        <form id="setup-step1-form" data-oysterun-setup-form="step1">
          <h1>Set up Oysterun Host</h1>
          <p class="oysterun-setup-lead">
            Works locally on this computer right away — no Oysterun account or remote tunnel needed.
          </p>
          <div class="oysterun-setup-field">
            <label for="setup-display-name">1. Host name</label>
            <input id="setup-display-name" type="text" value="Case1 Wave A Mac" required />
          </div>
          <div class="oysterun-setup-field">
            <label for="setup-browse-root">2. Default project browse root</label>
            <div class="oysterun-setup-input-row">
              <input id="setup-browse-root" type="text" value="~/OysterunAgents" required />
              <button type="button" class="oysterun-setup-btn-secondary" id="setup-browse-picker-btn">${folderPickerOpen ? "Hide" : "Browse…"}</button>
            </div>
            ${folderPickerOpen ? `
              <div class="oysterun-setup-folder-picker" id="setup-folder-picker">
                <div class="oysterun-setup-input-row">
                  <span class="oysterun-setup-hint" style="flex:1">~</span>
                  <button type="button" class="oysterun-setup-btn-primary">Use folder</button>
                </div>
                <ul class="oysterun-setup-folder-list">
                  <li><button type="button">Desktop</button></li>
                  <li><button type="button">Documents</button></li>
                  <li><button type="button">Downloads</button></li>
                  <li><button type="button">OysterunAgents</button></li>
                  <li><button type="button">Projects</button></li>
                </ul>
              </div>
            ` : ""}
          </div>
          <div class="oysterun-setup-field">
            <label for="setup-password">3. Host password</label>
            <input id="setup-password" type="password" value="correct-horse-battery" required />
          </div>
          <div class="oysterun-setup-field">
            <label for="setup-password-confirm">Confirm Host password</label>
            <input id="setup-password-confirm" type="password" value="correct-horse-battery" required />
            <div class="oysterun-setup-hint">
              Protects this Host on localhost and LAN. This browser stays signed in across restarts for 30 days of activity.
            </div>
          </div>
          <div class="oysterun-setup-toggle-card">
            <div>
              <div class="oysterun-setup-toggle-title">4. Help improve Oysterun?</div>
              <div class="oysterun-setup-toggle-desc">
                Send an anonymous daily summary directly to Oysterun Cloud. Never sends chats, files, or paths. You can turn this off now or anytime in Host Preferences.
              </div>
            </div>
            <button
              id="setup-telemetry-toggle"
              type="button"
              role="switch"
              aria-label="Help improve Oysterun?"
              aria-checked="true"
              class="oysterun-setup-switch"
            ></button>
          </div>
          <div class="oysterun-setup-actions">
            <button id="setup-save-start-btn" type="submit" class="oysterun-setup-btn-primary">
              Save &amp; Start Oysterun
            </button>
          </div>
        </form>
      </main>
    </div>
  `;

  const rootBody = warmHostWrapper
    ? `<div data-oysterun-session-workspace-host-page="true" style="display:flex;flex-direction:column;flex:1 1 auto;min-width:0;min-height:0;">${setupMarkup}</div>`
    : setupMarkup;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8" /><style>
    ${indexCss}
    ${noticeCss}
    ${setupCss}
    body.oysterun-session-sidebar-expanded {
      display: grid;
      grid-template-columns: 360px minmax(0, 1fr);
      grid-template-rows: minmax(0, 1fr);
    }
    @media (max-width: 924px) {
      body.oysterun-session-sidebar-expanded {
        grid-template-columns: 300px minmax(0, 1fr);
      }
    }
    body.oysterun-session-sidebar-expanded > #root {
      grid-column: 2;
      grid-row: 1;
      min-width: 0;
      width: auto;
    }
    aside#oysterun-session-switcher-drawer {
      position: relative;
      z-index: 1;
      width: 360px;
      height: 100%;
      min-height: 0;
      grid-column: 1;
      grid-row: 1;
      background: #fbf7ef;
      border-right: 1px solid #d8cec1;
    }
    @media (max-width: 924px) {
      aside#oysterun-session-switcher-drawer {
        width: 300px;
      }
    }
  </style></head><body class="${pinnedSidebar ? "oysterun-session-sidebar-expanded" : ""}">
    <div id="root">
      ${rootBody}
      <div class="oysterun-notice-rail" data-oysterun-notice-context="active"></div>
    </div>
    ${pinnedSidebar ? `<aside id="oysterun-session-switcher-drawer" aria-label="Session switcher"></aside>` : ""}
    <script>
      window.__setupState = { toggles: 0, submits: 0 };
      const toggle = document.getElementById("setup-telemetry-toggle");
      toggle.addEventListener("click", () => {
        const next = toggle.getAttribute("aria-checked") !== "true";
        toggle.setAttribute("aria-checked", next ? "true" : "false");
        window.__setupState.toggles += 1;
      });
      document.getElementById("setup-step1-form").addEventListener("submit", (event) => {
        event.preventDefault();
        window.__setupState.submits += 1;
      });
    </script>
  </body></html>`;
}

async function verifyRenderedSetupScroll(browserLabel, browserType) {
  const browser = await browserType.launch({ headless: true });
  try {
    const inspectControls = (page) =>
      page.evaluate(() => {
        const scroller = document.querySelector(".oysterun-setup-page");
        const card = document.querySelector(".oysterun-setup-card");
        const toggle = document.getElementById("setup-telemetry-toggle");
        const submit = document.getElementById("setup-save-start-btn");
        const root = document.getElementById("root");
        const htmlStyle = getComputedStyle(document.documentElement);
        const scrollerStyle = getComputedStyle(scroller);
        const sRect = scroller.getBoundingClientRect();
        const cRect = card.getBoundingClientRect();
        const tRect = toggle.getBoundingClientRect();
        const bRect = submit.getBoundingClientRect();
        const hitAt = (r) => {
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) return null;
          return document.elementFromPoint(cx, cy)?.closest("[id]")?.id ?? null;
        };
        return {
          htmlOverflow: htmlStyle.overflow,
          scrollerOverflowY: scrollerStyle.overflowY,
          viewportHeight: window.innerHeight,
          viewportWidth: window.innerWidth,
          rootRect: { left: root.getBoundingClientRect().left, width: root.getBoundingClientRect().width, height: root.getBoundingClientRect().height },
          scrollTop: scroller.scrollTop,
          clientHeight: scroller.clientHeight,
          scrollHeight: scroller.scrollHeight,
          clientWidth: scroller.clientWidth,
          scrollWidth: scroller.scrollWidth,
          cardWidth: cRect.width,
          bottomClearanceInScrollSpace: scroller.scrollHeight - (cRect.bottom - sRect.top + scroller.scrollTop),
          toggleRect: { top: tRect.top, bottom: tRect.bottom, left: tRect.left, right: tRect.right },
          submitRect: { top: bRect.top, bottom: bRect.bottom, left: bRect.left, right: bRect.right },
          toggleHit: hitAt(tRect),
          submitHit: hitAt(bRect),
          telemetryChecked: toggle.getAttribute("aria-checked"),
        };
      });

    // Scenario A: Short desktop with pinned sidebar (1024x588 — exact 1280x800 guest Safari page geometry)
    {
      const page = await browser.newPage({ viewport: { width: 1024, height: 588 } });
      await page.setContent(buildSetupShellHtml({ pinnedSidebar: true }));
      const initial = await inspectControls(page);
      assert.equal(initial.htmlOverflow, "hidden", `${browserLabel} 1024x588 must preserve global html overflow:hidden`);
      assert.equal(Math.round(initial.rootRect.left), 360, `${browserLabel} 1024x588 must preserve pinned 360px sidebar`);
      assert.equal(Math.round(initial.clientHeight), 588, `${browserLabel} 1024x588 setup scroll container must fit viewport height`);
      assert.ok(initial.scrollHeight > initial.clientHeight, `${browserLabel} 1024x588 must overflow vertically so scroll is exercised`);
      assert.ok(initial.submitRect.bottom > 588, `${browserLabel} 1024x588 submit starts below fold before scrolling`);
      assert.equal(initial.telemetryChecked, "true", `${browserLabel} Q4 telemetry toggle must default ON`);
      assert.ok(initial.scrollWidth <= initial.clientWidth + 1, `${browserLabel} 1024x588 must have zero horizontal overflow`);

      // Real mouse wheel scroll inside .oysterun-setup-page (right pane)
      await page.mouse.move(700, 300);
      for (let i = 0; i < 6; i += 1) {
        await page.mouse.wheel(0, 220);
      }
      await page.waitForFunction(() => {
        const s = document.querySelector(".oysterun-setup-page");
        return s && s.scrollTop > 0 && s.scrollTop + s.clientHeight >= s.scrollHeight - 2;
      }, { timeout: 5000 });

      const scrolled = await inspectControls(page);
      assert.ok(scrolled.scrollTop > 100, `${browserLabel} 1024x588 real wheel scroll must advance scrollTop (got ${scrolled.scrollTop})`);
      assert.ok(scrolled.toggleRect.top >= 0 && scrolled.toggleRect.bottom <= 588, `${browserLabel} 1024x588 Q4 must be fully visible after scroll`);
      assert.ok(scrolled.submitRect.top >= 0 && scrolled.submitRect.bottom <= 588, `${browserLabel} 1024x588 submit must be fully visible after scroll`);
      assert.equal(scrolled.toggleHit, "setup-telemetry-toggle", `${browserLabel} 1024x588 Q4 center must be directly hit-testable`);
      assert.equal(scrolled.submitHit, "setup-save-start-btn", `${browserLabel} 1024x588 submit center must be directly hit-testable`);
      assert.ok(scrolled.bottomClearanceInScrollSpace >= 40, `${browserLabel} 1024x588 bottom padding must not collapse (got ${scrolled.bottomClearanceInScrollSpace})`);

      await page.locator("#setup-telemetry-toggle").click({ timeout: 3000 });
      await page.locator("#setup-telemetry-toggle").click({ timeout: 3000 });
      await page.locator("#setup-save-start-btn").click({ timeout: 3000 });
      const stateAfterClicks = await page.evaluate(() => ({
        ...window.__setupState,
        checked: document.getElementById("setup-telemetry-toggle").getAttribute("aria-checked"),
      }));
      assert.equal(stateAfterClicks.toggles, 2, `${browserLabel} 1024x588 Q4 must handle real clicks`);
      assert.equal(stateAfterClicks.checked, "true", `${browserLabel} 1024x588 Q4 toggle state must round-trip`);
      assert.equal(stateAfterClicks.submits, 1, `${browserLabel} 1024x588 submit button must fire real click submit`);
      await page.close();
    }

    // Scenario B: Short desktop with expanded folder picker + warm workspace flex wrapper (1024x588)
    {
      const page = await browser.newPage({ viewport: { width: 1024, height: 588 } });
      await page.setContent(buildSetupShellHtml({ pinnedSidebar: true, warmHostWrapper: true, folderPickerOpen: true }));
      await page.mouse.move(700, 300);
      for (let i = 0; i < 10; i += 1) {
        await page.mouse.wheel(0, 260);
      }
      await page.waitForFunction(() => {
        const s = document.querySelector(".oysterun-setup-page");
        return s && s.scrollTop + s.clientHeight >= s.scrollHeight - 2;
      }, { timeout: 5000 });
      const scrolled = await inspectControls(page);
      assert.equal(scrolled.toggleHit, "setup-telemetry-toggle", `${browserLabel} warm+picker Q4 must remain reachable`);
      assert.equal(scrolled.submitHit, "setup-save-start-btn", `${browserLabel} warm+picker submit must remain reachable`);
      await page.locator("#setup-save-start-btn").click({ timeout: 3000 });
      assert.equal(await page.evaluate(() => window.__setupState.submits), 1);
      await page.close();
    }

    // Scenario C: Narrow & short mobile viewport (390x588, no pinned sidebar)
    {
      const page = await browser.newPage({ viewport: { width: 390, height: 588 } });
      await page.setContent(buildSetupShellHtml({ pinnedSidebar: false }));
      const initial = await inspectControls(page);
      assert.ok(initial.scrollWidth <= initial.clientWidth + 1, `${browserLabel} 390x588 must have zero horizontal overflow (${initial.scrollWidth} vs ${initial.clientWidth})`);
      assert.ok(initial.scrollHeight > initial.clientHeight, `${browserLabel} 390x588 must be scrollable`);
      await page.mouse.move(195, 300);
      for (let i = 0; i < 8; i += 1) {
        await page.mouse.wheel(0, 240);
      }
      await page.waitForFunction(() => {
        const s = document.querySelector(".oysterun-setup-page");
        return s && s.scrollTop + s.clientHeight >= s.scrollHeight - 2;
      }, { timeout: 5000 });
      const scrolled = await inspectControls(page);
      assert.ok(scrolled.toggleRect.top >= 0 && scrolled.toggleRect.bottom <= 588, `${browserLabel} 390x588 Q4 visible after scroll`);
      assert.ok(scrolled.submitRect.top >= 0 && scrolled.submitRect.bottom <= 588, `${browserLabel} 390x588 submit visible after scroll`);
      assert.equal(scrolled.toggleHit, "setup-telemetry-toggle");
      assert.equal(scrolled.submitHit, "setup-save-start-btn");
      await page.locator("#setup-telemetry-toggle").click({ timeout: 3000 });
      await page.locator("#setup-save-start-btn").click({ timeout: 3000 });
      assert.deepEqual(await page.evaluate(() => window.__setupState), { toggles: 1, submits: 1 });
      await page.close();
    }

    // Scenario D: Normal/tall desktop viewport (1440x960 with pinned sidebar)
    {
      const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
      await page.setContent(buildSetupShellHtml({ pinnedSidebar: true }));
      const m = await inspectControls(page);
      assert.equal(Math.round(m.clientHeight), 960, `${browserLabel} 1440x960 setup page must fill full viewport height`);
      assert.ok(m.cardWidth <= 601, `${browserLabel} 1440x960 setup card stays <= 600px centered`);
      assert.equal(m.scrollTop, 0);
      assert.ok(m.toggleRect.top >= 0 && m.toggleRect.bottom <= 960, `${browserLabel} 1440x960 Q4 immediately visible without scroll`);
      assert.ok(m.submitRect.top >= 0 && m.submitRect.bottom <= 960, `${browserLabel} 1440x960 submit immediately visible without scroll`);
      assert.equal(m.toggleHit, "setup-telemetry-toggle");
      assert.equal(m.submitHit, "setup-save-start-btn");
      await page.locator("#setup-telemetry-toggle").click({ timeout: 3000 });
      await page.locator("#setup-save-start-btn").click({ timeout: 3000 });
      assert.deepEqual(await page.evaluate(() => window.__setupState), { toggles: 1, submits: 1 });
      await page.close();
    }
  } finally {
    await browser.close();
  }
}

await verifyRenderedSetupScroll("Chromium", chromium);
await verifyRenderedSetupScroll("WebKit", webkit);

console.log("PASS test-p848-setup-and-preferences (all P848 Web UI + P0/UI/S0 + Chromium/WebKit setup scroll layout checks)");
