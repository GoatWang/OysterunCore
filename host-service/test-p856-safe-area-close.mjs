// P856: Top safe-area clearance & clickable Close (×) buttons in Pinned Messages popover,
// expanded DesktopSidebar (>= 660px foldables/tablets), PhoneDrawer, and sibling overlays.
// Real isolated Host process, real built dev/client/web-chat/dist, real Chromium.
// P452: production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const __dirname = dirname(fileURLToPath(import.meta.url));
assert.ok(
  existsSync(join(__dirname, "../dev/client/web-chat/dist/index.html")),
  "build the web chat first (the Host serves its dist)"
);

const EVIDENCE_DIR = process.env.P856_EVIDENCE_DIR || "";
if (EVIDENCE_DIR) mkdirSync(EVIDENCE_DIR, { recursive: true });

const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p856-safe-area-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
mkdirSync(browseRoot, { recursive: true });
const password = "p856-safe-area-password";

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p856=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p856=${Date.now()}`);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(password),
  default_browse_path: browseRoot,
  device_id: "p856-safe-area-host",
  device_token: ["p856", "safe", "area", "credential"].join("-"),
  cloud_registration_state: "registered",
  debug_fixture_provider_enabled: true,
});
if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;

const port = await new Promise((resolve, reject) => {
  const server = createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const { port: free } = server.address();
    server.close((err) => (err ? reject(err) : resolve(free)));
  });
});
assert.notEqual(port, 8802);
const baseUrl = `http://127.0.0.1:${port}`;
const childEnv = { ...process.env };
for (const key of Object.keys(childEnv)) if (key.startsWith("OYSTERUN_")) delete childEnv[key];
Object.assign(childEnv, {
  HOME: testRoot,
  CODEX_HOME: join(testRoot, ".codex"),
  OYSTERUN_CONFIG_DIR: configDir,
  OYSTERUN_PORT: String(port),
  OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.db"),
  OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(configDir, "matrix", "media"),
  OYSTERUN_BOUNDARY_TEST: "1",
  OYSTERUN_REPO_ROOT: join(__dirname, ".."),
});

const logs = [];
const host = spawn(process.execPath, ["server.mjs"], {
  cwd: __dirname,
  env: childEnv,
  stdio: ["ignore", "pipe", "pipe"],
});
host.stdout.on("data", (chunk) => logs.push(chunk.toString()));
host.stderr.on("data", (chunk) => logs.push(chunk.toString()));

async function waitFor(label, fn, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn().catch(() => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}\n${logs.slice(-20).join("")}`);
}

const api = async (path, { method = "GET", body, token } = {}) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
};

const LOGIN = "#oysterun-host-login-password";

async function signIn(page, path) {
  await page.goto(`${baseUrl}${path}`);
  const loginField = page.locator(LOGIN);
  try {
    await loginField.waitFor({ timeout: 5_000 });
    await loginField.fill(password);
    await loginField.press("Enter");
  } catch {
    // Already signed in on this context.
  }
  await page.waitForURL((url) => url.pathname === path, { timeout: 20_000 });
}

async function setSafeAreaInsets(page, { top = 0, bottom = 0, left = 0, right = 0 }) {
  await page.evaluate(
    ({ top, bottom, left, right }) => {
      const root = document.documentElement.style;
      root.setProperty("--oysterun-safe-area-top", `${top}px`);
      root.setProperty("--oysterun-safe-area-bottom", `${bottom}px`);
      root.setProperty("--oysterun-safe-area-left", `${left}px`);
      root.setProperty("--oysterun-safe-area-right", `${right}px`);
    },
    { top, bottom, left, right }
  );
  await page.waitForTimeout(120);
}

async function maybeShot(page, name) {
  if (!EVIDENCE_DIR) return;
  await page.screenshot({ path: join(EVIDENCE_DIR, `${name}.png`), fullPage: false });
}

test.after(async () => {
  const exited = new Promise((resolve) => host.once("exit", resolve));
  host.kill("SIGTERM");
  await exited;
  rmSync(testRoot, { recursive: true, force: true });
});

let token = "";
let sessionId = "";
let roomId = "";

test.before(async () => {
  await waitFor("Host health", async () => (await fetch(`${baseUrl}/health`)).ok);
  const login = await api("/auth/login", {
    method: "POST",
    body: { username: "admin", password },
  });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  token = login.body.token;

  const started = await api("/session/start", {
    method: "POST",
    token,
    body: {
      agent_id: "p856-chat",
      agent_folder: browseRoot,
      session_name: "P856 Safe Area Session",
      provider: "debug-fixture",
      model: "fast-text",
      permission_mode: "default",
    },
  });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  sessionId = started.body.session_id;

  // Bootstrap Matrix room binding + access token for this Session, then post & pin 12 messages (>= 10).
  const matrixBootstrap = await api("/routec/matrix/host-scoped-cinny-session-bootstrap", {
    method: "POST",
    token,
    body: {
      route: "oysterun_host_scoped_cinny_session_bootstrap",
      session_id: sessionId,
      session_route_source: "clean_session_path",
    },
  });
  assert.equal(matrixBootstrap.status, 200, JSON.stringify(matrixBootstrap.body));
  roomId = matrixBootstrap.body?.binding?.matrix_room_id || matrixBootstrap.body?.room?.roomId || "";
  assert.ok(roomId, `expected matrix_room_id: ${JSON.stringify(matrixBootstrap.body)}`);
  const matrixToken =
    matrixBootstrap.body?.session?.accessToken ||
    matrixBootstrap.body?.session?.access_token ||
    "";
  assert.ok(matrixToken, `expected Matrix accessToken: ${JSON.stringify(matrixBootstrap.body)}`);
  const encodedRoom = encodeURIComponent(roomId);
  const pinnedEventIds = [];
  for (let i = 1; i <= 12; i += 1) {
    const sent = await api(`/_matrix/client/v3/rooms/${encodedRoom}/send/m.room.message/p856-txn-${i}`, {
      method: "PUT",
      token: matrixToken,
      body: {
        msgtype: "m.text",
        body: `Pinned message #${i} — safe-area regression payload line A\nLine B with enough height to make the pinned messages popover tall on mobile and foldable screens.`,
      },
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    pinnedEventIds.push(sent.body.event_id);
  }
  const pinState = await api(`/_matrix/client/v3/rooms/${encodedRoom}/state/m.room.pinned_events/`, {
    method: "PUT",
    token: matrixToken,
    body: { pinned: pinnedEventIds },
  });
  assert.equal(pinState.status, 200, JSON.stringify(pinState.body));
});

test("1. Narrow Pixel phone (390x844, safe-area-top=48px, bottom=24px): Pinned Messages (>=10 pins) clears status bar, >=44px × tap + outside tap + Escape close without scroll shift", async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await signIn(page, `/app/sessions/${sessionId}/chat`);
    const pinBtn = page.locator('[data-testid="oysterun-routec-room-header-pinned-messages"]');
    await pinBtn.waitFor({ timeout: 20_000 });
    await page.waitForFunction(
      () => /12/.test(document.querySelector('[data-testid="oysterun-routec-room-header-pinned-messages"]')?.textContent || ""),
      undefined,
      { timeout: 15_000 }
    );

    await setSafeAreaInsets(page, { top: 48, bottom: 24 });

    const scrollBefore = await page.evaluate(() => {
      const scroller = document.querySelector('[data-oysterun-routec-timeline-scroll="true"]') || document.scrollingElement;
      return scroller ? scroller.scrollTop : 0;
    });

    await pinBtn.click();
    const menu = page.locator('[data-testid="oysterun-pinned-messages-menu"]');
    const closeBtn = page.locator('[data-testid="oysterun-pinned-messages-close"]');
    await menu.waitFor({ timeout: 10_000 });
    await page.waitForTimeout(200);
    await maybeShot(page, "phone-390-pinned-open");

    const metrics = await page.evaluate(() => {
      const m = document.querySelector('[data-testid="oysterun-pinned-messages-menu"]').getBoundingClientRect();
      const c = document.querySelector('[data-testid="oysterun-pinned-messages-close"]').getBoundingClientRect();
      const cx = c.left + c.width / 2;
      const cy = c.top + c.height / 2;
      const hit = document.elementFromPoint(cx, cy);
      const closeEl = document.querySelector('[data-testid="oysterun-pinned-messages-close"]');
      return {
        menu: { top: m.top, bottom: m.bottom, left: m.left, right: m.right, width: m.width, height: m.height },
        close: { top: c.top, bottom: c.bottom, width: c.width, height: c.height },
        closeHitDirect: Boolean(hit && closeEl && (hit === closeEl || closeEl.contains(hit))),
      };
    });

    assert.ok(metrics.menu.top >= 56, `menu top must clear 48px status bar + >=8px margin: ${JSON.stringify(metrics)}`);
    assert.ok(metrics.menu.bottom <= 844 - 24, `menu bottom must clear 24px bottom safe area: ${JSON.stringify(metrics)}`);
    assert.ok(metrics.menu.left >= 7 && metrics.menu.right <= 383, `narrow phone must leave tappable side backdrop margins: ${JSON.stringify(metrics)}`);
    assert.ok(metrics.close.top >= 56, `close × must sit below status bar: ${JSON.stringify(metrics)}`);
    assert.ok(metrics.close.width >= 44 && metrics.close.height >= 44, `close × hit target must be >= 44x44: ${JSON.stringify(metrics)}`);
    assert.equal(metrics.closeHitDirect, true, `close × must be directly tappable at center: ${JSON.stringify(metrics)}`);

    // 1a: Click × closes Pinned Messages cleanly without shifting scroll position.
    await closeBtn.click();
    await menu.waitFor({ state: "detached", timeout: 10_000 });
    const scrollAfterClose = await page.evaluate(() => {
      const scroller = document.querySelector('[data-oysterun-routec-timeline-scroll="true"]') || document.scrollingElement;
      return scroller ? scroller.scrollTop : 0;
    });
    assert.equal(scrollAfterClose, scrollBefore, "closing Pinned Messages must not shift scroll position");

    // 1b: Reopen and close via outside-backdrop tap (left of menu or above menu in header area).
    await pinBtn.click();
    await menu.waitFor({ timeout: 10_000 });
    await page.mouse.click(24, Math.max(54, metrics.menu.top - 12));
    await menu.waitFor({ state: "detached", timeout: 10_000 });

    // 1c: Reopen and close via Escape (Android Back key path).
    await pinBtn.click();
    await menu.waitFor({ timeout: 10_000 });
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached", timeout: 10_000 });

    // 1d: PhoneDrawer top controls sit below 48px status bar and close via ×.
    const sidebarToggle = page.locator('button[aria-controls="oysterun-session-switcher-drawer"]').first();
    await sidebarToggle.click();
    const drawer = page.locator('[data-testid="oysterun-session-switcher-drawer"]');
    await drawer.waitFor({ timeout: 10_000 });
    await maybeShot(page, "phone-390-sidebar-open");
    const phoneClose = drawer.locator('button[aria-label="Close Session switcher"]');
    const phoneCloseBox = await phoneClose.boundingBox();
    assert.ok(phoneCloseBox && phoneCloseBox.y >= 48, `phone sidebar × must clear 48px status bar: ${JSON.stringify(phoneCloseBox)}`);
    await phoneClose.click();
    await drawer.waitFor({ state: "detached", timeout: 10_000 });

    await context.close();
  } finally {
    await browser.close();
  }
});

test("2. Pixel Fold unfolded / tablet (820x1180, safe-area-top=48px, bottom=24px): expanded DesktopSidebar & Pinned Messages & sibling overlays all clear status bar", async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 820, height: 1180 } });
    const page = await context.newPage();
    await signIn(page, `/app/sessions/${sessionId}/chat`);
    const pinBtn = page.locator('[data-testid="oysterun-routec-room-header-pinned-messages"]');
    await pinBtn.waitFor({ timeout: 20_000 });
    await page.waitForFunction(
      () => /12/.test(document.querySelector('[data-testid="oysterun-routec-room-header-pinned-messages"]')?.textContent || ""),
      undefined,
      { timeout: 15_000 }
    );

    await setSafeAreaInsets(page, { top: 48, bottom: 24 });

    // Ensure expanded DesktopSidebar is open (>= 660px pinned sidebar).
    const drawer = page.locator('[data-testid="oysterun-session-switcher-drawer"]');
    if ((await drawer.count()) === 0) {
      await page.locator('button[aria-controls="oysterun-session-switcher-drawer"]').first().click();
      await drawer.waitFor({ timeout: 10_000 });
    }
    assert.equal(await drawer.getAttribute("data-oysterun-session-switcher-presentation"), "desktop-sidebar");
    await maybeShot(page, "fold-820-sidebar-open");

    const sidebarMetrics = await page.evaluate(() => {
      const aside = document.querySelector('[data-testid="oysterun-session-switcher-drawer"]');
      const heading = aside?.firstElementChild;
      const buttons = [...(heading?.querySelectorAll("button") || [])].map((b) => {
        const r = b.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return {
          label: b.getAttribute("aria-label") || b.textContent?.trim() || "",
          top: r.top,
          bottom: r.bottom,
          directHit: Boolean(hit && (hit === b || b.contains(hit))),
        };
      });
      const chatHeader = document.querySelector("header[data-oysterun-routec-chat-shell='true']") || document.querySelector("header");
      return {
        paddingTop: aside ? getComputedStyle(aside).paddingTop : null,
        headingTop: heading?.getBoundingClientRect().top ?? null,
        headingBottom: heading?.getBoundingClientRect().bottom ?? null,
        chatHeaderBottom: chatHeader?.getBoundingClientRect().bottom ?? null,
        buttons,
      };
    });

    assert.equal(sidebarMetrics.paddingTop, "48px", JSON.stringify(sidebarMetrics));
    assert.ok(sidebarMetrics.headingTop >= 48, `sidebar top toolbar must start at/below 48px: ${JSON.stringify(sidebarMetrics)}`);
    assert.ok(sidebarMetrics.buttons.length >= 3, `expected sidebar top toolbar buttons: ${JSON.stringify(sidebarMetrics)}`);
    for (const btn of sidebarMetrics.buttons) {
      assert.ok(btn.top >= 48, `sidebar button ${btn.label} must clear 48px status bar: ${JSON.stringify(btn)}`);
      assert.equal(btn.directHit, true, `sidebar button ${btn.label} must be directly clickable: ${JSON.stringify(btn)}`);
    }
    if (sidebarMetrics.chatHeaderBottom !== null && sidebarMetrics.headingBottom !== null) {
      assert.ok(
        Math.abs(sidebarMetrics.headingBottom - sidebarMetrics.chatHeaderBottom) <= 2,
        `sidebar heading should align with right-hand chat header: ${JSON.stringify(sidebarMetrics)}`
      );
    }

    // Open Pinned Messages (>= 10 pins) while sidebar is expanded on foldable 820px viewport.
    await pinBtn.click();
    const menu = page.locator('[data-testid="oysterun-pinned-messages-menu"]');
    const closeBtn = page.locator('[data-testid="oysterun-pinned-messages-close"]');
    await menu.waitFor({ timeout: 10_000 });
    await page.waitForTimeout(200);
    await maybeShot(page, "fold-820-pinned-open");

    const pinMetrics = await page.evaluate(() => {
      const m = document.querySelector('[data-testid="oysterun-pinned-messages-menu"]').getBoundingClientRect();
      const c = document.querySelector('[data-testid="oysterun-pinned-messages-close"]').getBoundingClientRect();
      const hit = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2);
      const closeEl = document.querySelector('[data-testid="oysterun-pinned-messages-close"]');
      return {
        menuTop: m.top,
        menuBottom: m.bottom,
        closeTop: c.top,
        closeWidth: c.width,
        closeHeight: c.height,
        closeDirectHit: Boolean(hit && closeEl && (hit === closeEl || closeEl.contains(hit))),
      };
    });
    assert.ok(pinMetrics.menuTop >= 64, `foldable pinned popover must clear 48px status bar + multi-window handle: ${JSON.stringify(pinMetrics)}`);
    assert.ok(pinMetrics.menuBottom <= 1180 - 24, `foldable pinned popover must clear bottom safe area: ${JSON.stringify(pinMetrics)}`);
    assert.ok(pinMetrics.closeWidth >= 44 && pinMetrics.closeHeight >= 44, JSON.stringify(pinMetrics));
    assert.equal(pinMetrics.closeDirectHit, true, JSON.stringify(pinMetrics));
    await closeBtn.click();
    await menu.waitFor({ state: "detached", timeout: 10_000 });

    // Audit sibling overlay (Notification History modal via Bell button) on foldable 820px + 48px inset.
    const bellBtn = drawer.locator('button[aria-label*="Notification"]').first();
    if ((await bellBtn.count()) > 0) {
      await bellBtn.click();
      const dialog = page.locator('[role="dialog"]').first();
      await dialog.waitFor({ timeout: 10_000 });
      const dialogBox = await dialog.boundingBox();
      assert.ok(dialogBox && dialogBox.y >= 48 + 16, `OysterunOverlay dialog must clear 48px status bar: ${JSON.stringify(dialogBox)}`);
      await dialog.locator("button.oysterun-overlay-close").click();
      await dialog.waitFor({ state: "detached", timeout: 10_000 });
    }

    // Finally click DesktopSidebar × close button and verify it actually collapses the sidebar!
    await drawer.locator('button[aria-label="Close Session switcher"]').click();
    await drawer.waitFor({ state: "detached", timeout: 10_000 });

    await context.close();
  } finally {
    await browser.close();
  }
});

test("3. Desktop (1280x800, safe-area-top=0px): zero regression — DesktopSidebar paddingTop=0px, Pinned Messages opens & closes cleanly", async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await signIn(page, `/app/sessions/${sessionId}/chat`);
    const pinBtn = page.locator('[data-testid="oysterun-routec-room-header-pinned-messages"]');
    await pinBtn.waitFor({ timeout: 20_000 });
    await page.waitForFunction(
      () => /12/.test(document.querySelector('[data-testid="oysterun-routec-room-header-pinned-messages"]')?.textContent || ""),
      undefined,
      { timeout: 15_000 }
    );

    const drawer = page.locator('[data-testid="oysterun-session-switcher-drawer"]');
    if ((await drawer.count()) === 0) {
      await page.locator('button[aria-controls="oysterun-session-switcher-drawer"]').first().click();
      await drawer.waitFor({ timeout: 10_000 });
    }
    const desktopMetrics = await page.evaluate(() => {
      const aside = document.querySelector('[data-testid="oysterun-session-switcher-drawer"]');
      return {
        paddingTop: aside ? getComputedStyle(aside).paddingTop : null,
        headingTop: aside?.firstElementChild?.getBoundingClientRect().top ?? null,
      };
    });
    assert.equal(desktopMetrics.paddingTop, "0px", "desktop sidebar must remain a 0px no-op");
    assert.equal(desktopMetrics.headingTop, 0, "desktop sidebar heading must remain flush at y=0");

    await pinBtn.click();
    const menu = page.locator('[data-testid="oysterun-pinned-messages-menu"]');
    await menu.waitFor({ timeout: 10_000 });
    await maybeShot(page, "desktop-1280-pinned-open");
    await page.locator('[data-testid="oysterun-pinned-messages-close"]').click();
    await menu.waitFor({ state: "detached", timeout: 10_000 });

    await context.close();
  } finally {
    await browser.close();
  }
});
