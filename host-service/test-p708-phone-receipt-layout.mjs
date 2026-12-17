import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import {
  setupThrough, finishBoundaryTests, hostConfig, routeAgentFolderA, routeTestServer,
  routeTestToken, fetchDashboardPostJson, writeRouteCMatrixStorageMessage, TEST_DASHBOARD_PASSWORD,
} from "./host-boundary-test-support.mjs";

// Four consecutive received messages give three receipt/next-menu pairs, including
// collapsed sender rows. Use the built Chat so menu padding and hit targets are real.
async function seedChat() {
  hostConfig.writeConfig({ debug_fixture_provider_enabled: true });
  const { status, body } = await fetchDashboardPostJson(routeTestServer.baseURL, "/session/start", routeTestToken, {
    agent_id: "route-agent-a", agent_folder: routeAgentFolderA, session_name: "Receipt layout",
    provider: "debug-fixture", model: "0.5s",
  });
  assert.equal(status, 200, body.error);
  const binding = body.routec_matrix_binding_materialization.binding;
  const { saveRouteCIntakeReceipt } = await import("./routec-matrix-storage-adapter.mjs");
  for (const [index, text] of [
    "Please check the meeting notes and confirm the time for tomorrow.",
    "The first draft is ready for review. Please check the second paragraph.",
    "I have added the revised figures to the notes for Thursday afternoon.",
    "Please send the final version to the team after the review is complete.",
  ].entries()) {
    const event = await writeRouteCMatrixStorageMessage({
      binding, txnId: `receipt-layout-${index}`, content: { msgtype: "m.text", body: `${text} ${text} ${text}` },
    });
    assert.ok(saveRouteCIntakeReceipt(binding, {
      host_session_id: binding.host_session_id, matrix_room_id: binding.matrix_room_id,
      host2_receipt_user_id: binding.matrix_user_id, matrix_server_event_id: event,
      host2_receipt_target_event_id: event, host2_receipt_exact_user_event: true,
      double_check_host2_receipt_seen: true,
    }));
  }
  return `${routeTestServer.baseURL}/app/sessions/${body.session_id}/chat`;
}

async function measureChat(browser, url, viewport, hasTouch) {
  const context = await browser.newContext({ viewport, hasTouch });
  try {
    const page = await context.newPage();
    await page.goto(url);
    await page.locator("#oysterun-host-login-password").fill(TEST_DASHBOARD_PASSWORD);
    await page.getByRole("button", { name: "Open Oysterun" }).click();
    const ticks = page.locator('[aria-label="Agent intake received"]');
    await ticks.nth(3).waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await ticks.count(), 4);
    const rows = [];
    for (const tick of await ticks.all()) {
      const measurement = await tick.evaluate(element => {
        // A landscape screen only fits part of the conversation at a time.
        element.scrollIntoView({ block: "center", behavior: "instant" });
        const row = element.closest('[data-testid="oysterun-matrix-message-row"]');
        const menu = row.querySelector('[aria-label="Message actions"]');
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        // Compare in document order at the same scroll position.
        const receipts = [...document.querySelectorAll('[aria-label="Agent intake received"]')];
        const nextRow = receipts[receipts.indexOf(element) + 1]?.closest('[data-testid="oysterun-matrix-message-row"]');
        const nextMenu = nextRow?.querySelector('[aria-label="Message actions"]');
        return {
          tick: box.toJSON(), menu: menu.getBoundingClientRect().toJSON(),
          row: row.getBoundingClientRect().toJSON(),
          next: nextMenu?.getBoundingClientRect().toJSON(), visible: element.contains(hit),
        };
      });
      rows.push(measurement);
    }
    return rows;
  } finally {
    await context.close();
  }
}

await setupThrough(27);
let browser;
try {
  const url = await seedChat();
  browser = await chromium.launch();
  for (const [width, height, hasTouch] of [
    [1280, 900, false], [997, 448, true], [768, 900, true], [390, 844, true],
  ]) {
    const rows = await measureChat(browser, url, { width, height }, hasTouch);
    for (const [index, { tick, menu, row, next, visible }] of rows.entries()) {
      const label = `${width}×${height} receipt ${index + 1}`;
      assert.ok(tick.width > 0 && tick.height > 0 && menu.width > 0 && menu.height > 0);
      if (!hasTouch) {
        assert.equal(menu.top - row.top, -25, "desktop menu keeps its vertical offset");
        assert.equal(row.right - menu.right, 5, "desktop menu keeps its right inset");
      }
      if (next) {
        const overlap = tick.left < next.right && tick.right > next.left &&
          tick.top < next.bottom && tick.bottom > next.top;
        assert.equal(overlap, false, `${label} intersects the next actions button`);
      }
      assert.ok(visible, `${label} must be visible above neighboring controls`);
    }
  }
} finally {
  await browser?.close();
  await finishBoundaryTests();
}
