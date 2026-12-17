import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";
import {
  setupThrough,
  finishBoundaryTests,
  routeTestServer,
  TEST_DASHBOARD_PASSWORD,
} from "./host-boundary-test-support.mjs";

await setupThrough(27);

let browser;
try {
  // 1. Backend contract check: /dev/preferences returns desired_open_restore with live_count & P076 flags,
  //    and POST /sessions/restore-previous validates session_ids / session_id cleanly.
  const loginRes = await fetch(`${routeTestServer.baseURL}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: TEST_DASHBOARD_PASSWORD }),
  });
  assert.equal(loginRes.status, 200);
  const cookie = loginRes.headers.get("set-cookie")?.split(";")[0] || "";
  assert.ok(cookie, "dashboard auth cookie required");

  const prefsRes = await fetch(`${routeTestServer.baseURL}/dev/preferences`, {
    headers: { Cookie: cookie },
  });
  assert.equal(prefsRes.status, 200);
  const prefsBody = await prefsRes.json();
  assert.equal(prefsBody.desired_open_restore.prompt_replay, false);
  assert.equal(prefsBody.desired_open_restore.terminal_command_replay, false);
  assert.equal(typeof prefsBody.desired_open_restore.live_count, "number");

  // Validation on session_ids: empty array -> 400, unknown id -> 404.
  const badIdsRes = await fetch(`${routeTestServer.baseURL}/sessions/restore-previous`, {
    method: "POST",
    headers: { Cookie: cookie, Origin: routeTestServer.baseURL, "Content-Type": "application/json" },
    body: JSON.stringify({ session_ids: [] }),
  });
  assert.equal(badIdsRes.status, 400);

  const missingIdRes = await fetch(`${routeTestServer.baseURL}/sessions/restore-previous`, {
    method: "POST",
    headers: { Cookie: cookie, Origin: routeTestServer.baseURL, "Content-Type": "application/json" },
    body: JSON.stringify({ session_ids: ["nonexistent-session-id"] }),
  });
  assert.equal(missingIdRes.status, 404);

  // 2. Browser UI verification (all 4 P808 specs on desktop 1280px & mobile 390px).
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();

  const restoreState = {
    running: false,
    prompt_replay: false,
    terminal_command_replay: false,
    sessions: [
      {
        session_id: "live-assistant",
        session_name: "Assistant-agy1212",
        provider: "agy",
        agent_folder: "/Users/you/OysterunAgents/OysterunTeam",
        state: "pending",
        is_live: true,
      },
      {
        session_id: "live-p100",
        session_name: "P100 Lead (Neon)",
        provider: "agy",
        agent_folder: "/Users/you/OysterunAgents/OysterunTeam",
        state: "ready",
        is_live: true,
      },
      {
        session_id: "screenmark-0e596",
        session_name: "screenmark-0e596",
        provider: "codex",
        agent_folder: "/Users/you/Projects/ScreenMark",
        state: "pending",
        is_live: false,
      },
      {
        session_id: "dinosaur-08468",
        session_name: "DinosaurMigration-08468",
        provider: "claude",
        agent_folder: "/Users/you/Projects/DinosaurMigration",
        state: "pending",
        is_live: false,
      },
    ],
  };

  const restoreRequests = [];
  const buildRestorePayload = () => ({
    ...restoreState,
    live_count: restoreState.sessions.filter((s) => s.is_live || s.state === "ready").length,
  });

  await page.route("**/dev/preferences", async (route) => {
    if (route.request().method() === "GET") {
      const response = await route.fetch();
      const json = await response.json();
      json.desired_open_restore = buildRestorePayload();
      return route.fulfill({ status: response.status(), json });
    }
    return route.continue();
  });

  await page.route("**/sessions/restore-previous", async (route) => {
    const body = route.request().postDataJSON() || {};
    restoreRequests.push(body);
    if (body.session_id) {
      const target = restoreState.sessions.find((s) => s.session_id === body.session_id);
      if (target) {
        target.state = "ready";
        target.is_live = true;
      }
    } else {
      for (const entry of restoreState.sessions) {
        entry.state = "ready";
        entry.is_live = true;
      }
    }
    return route.fulfill({
      status: 200,
      json: {
        status: "restore_previous_sessions_complete",
        session_id: body.session_id || null,
        restore: buildRestorePayload(),
      },
    });
  });

  await page.goto(routeTestServer.baseURL + "/app/settings");
  await page.locator("#oysterun-host-login-password").fill(TEST_DASHBOARD_PASSWORD);
  await page.getByRole("button", { name: "Open Oysterun" }).click();

  // Spec 4: auto-restore switch is ALWAYS visible outside the collapsible list.
  await expect(page.locator("#host-restore-previous-sessions-toggle")).toBeVisible();

  // Spec 1 + P818: Previous Sessions is collapsed by default as a clean borderless single-line "Previous Sessions (2)" with Type 1 left SVG chevron (no pill, no Show & restore).
  const toggleBtn = page.locator("#host-restore-previous-sessions-toggle-list");
  await expect(toggleBtn).toBeVisible();
  await expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
  await expect(toggleBtn).toHaveText("Previous Sessions (2)");
  await expect(page.locator("#host-restore-previous-sessions-count")).toHaveCount(0);
  await expect(toggleBtn.locator('svg[data-oysterun-chevron="inline"]')).toHaveCount(1);
  await expect(page.locator("#host-restore-previous-sessions-body")).toHaveCount(0);

  // Expand: verify Spec 3 (live sessions filtered out) and Spec 2 (Restore all + per-row Restore, no redundant waiting-to-restore summary note).
  await toggleBtn.click();
  await expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#host-restore-previous-sessions-body")).toBeVisible();
  await expect(page.locator(".hp-restore-toolbar-note")).toHaveCount(0);
  await expect(page.locator(".hp-restore-row")).toHaveCount(2);
  await expect(page.locator('[data-restore-session-id="live-assistant"]')).toHaveCount(0);
  await expect(page.locator('[data-restore-session-id="live-p100"]')).toHaveCount(0);
  await expect(page.locator('[data-restore-session-id="screenmark-0e596"]')).toBeVisible();
  await expect(page.locator('[data-restore-session-id="dinosaur-08468"]')).toBeVisible();
  await expect(page.locator("#host-restore-previous-sessions-btn")).toHaveText("Restore all (2)");

  // Spec 2 (individual Restore): restore only screenmark-0e596.
  await page.locator('[data-restore-session-btn="screenmark-0e596"]').click();
  await expect(page.locator(".oysterun-notice").filter({ hasText: "Restored screenmark-0e596." })).toBeVisible();
  await expect(page.locator(".hp-restore-row")).toHaveCount(1);
  await expect(toggleBtn).toHaveText("Previous Sessions (1)");
  await expect(page.locator("#host-restore-previous-sessions-btn")).toHaveText("Restore all (1)");

  // Mobile 390px: verify single-line toggle & row Restore button, plus Restore all -> empty/all-running state.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator("#host-restore-previous-sessions-toggle")).toBeVisible();
  const [toggleBox, rowBtnBox, rowBtnWs] = await Promise.all([
    toggleBtn.boundingBox(),
    page.locator('[data-restore-session-btn="dinosaur-08468"]').boundingBox(),
    page.locator('[data-restore-session-btn="dinosaur-08468"]').evaluate((el) => getComputedStyle(el).whiteSpace),
  ]);
  assert.equal(rowBtnWs, "nowrap", "Mobile row Restore/Failed button must use white-space: nowrap");
  assert.ok(toggleBox && toggleBox.height <= 44, `Mobile Previous Sessions toggle must stay single-line (height=${toggleBox?.height}px)`);
  assert.ok(rowBtnBox && rowBtnBox.height <= 38, `Mobile row Restore button must stay single-line (height=${rowBtnBox?.height}px)`);
  await page.locator("#host-restore-previous-sessions-btn").click();
  await expect(toggleBtn).toHaveText("Previous Sessions (0)");
  await expect(page.locator("#host-restore-previous-sessions-empty")).toHaveText(
    "All previous Sessions are already running (4 live)."
  );

  assert.deepEqual(restoreRequests, [{ session_id: "screenmark-0e596" }, {}]);
} finally {
  await browser?.close();
  await finishBoundaryTests();
}
