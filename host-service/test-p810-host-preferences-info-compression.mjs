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
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.addInitScript(() => {
    class FakeNotification {
      static permission = "granted";
      static requestPermission() {
        return Promise.resolve("granted");
      }
      constructor() {}
    }
    window.Notification = FakeNotification;
  });

  let updateAvailable = false;
  let updateCheckedAt = null;
  let voiceEnabled = false;
  let dailyTelemetryEnabled = false;
  let accountState = {
    bound: true,
    bound_provider: "google",
    bound_email_display: "owner@example.com",
    claimed_at: "2026-12-14T08:00:00Z",
    cloud_registered: true,
  };
  const preferencePutPayloads = [];

  await page.route("**/skills/status", async (route) => {
    await route.fulfill({
      status: 200,
      json: {
        status: "oysterun_skills_status",
        browse_root: "/Users/you/OysterunAgents",
        folders: [
          {
            path: "/Users/you/OysterunAgents/Team",
            name: "Team",
            source: "browser_root",
            skills: [{ root: ".claude/skills", providers: ["claude"], target: "/r/Team/.claude/skills/Oysterun", state: "up_to_date" }],
          },
        ],
        updatable: 0,
        totals: { up_to_date: 1, outdated: 0, not_installed: 0, not_owned: 0, modified: 0, unreadable: 0 },
        checked_at: "2026-12-14T08:00:00Z",
        host_version: "1.6.0-beta.56",
        job: null,
        reminder: { visible: false, version: "1.6.0-beta.56" },
      },
    });
  });

  await page.route("**/dev/preferences/voice-input/test", async (route) => {
    await route.fulfill({
      status: 200,
      json: {
        status: "voice_input_test_completed",
        transcript: "How much money can I withdraw per day from the ATM?",
        sample_exact: true,
        duration_ms: 412,
        voice_input: {
          enabled: false,
          available: false,
          can_enable: true,
          token_configured: true,
          token_validated: true,
          token_masked: "sk-...1234",
          model: "gpt-4o-transcribe",
        },
      },
    });
  });

  await page.route("**/dev/preferences/account*", async (route) => {
    await route.fulfill({
      status: 200,
      json: {
        account: accountState,
      },
    });
  });

  await page.route("**/dev/preferences", async (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON();
      preferencePutPayloads.push(body);
      if (body?.voice_input?.enabled === true) {
        voiceEnabled = true;
        return route.fulfill({
          status: 200,
          json: {
            status: "preferences_updated",
            preferences: {
              voice_input: {
                enabled: true,
                available: true,
                can_enable: true,
                token_configured: true,
                token_validated: true,
                token_masked: "sk-...1234",
                model: "gpt-4o-transcribe",
              },
            },
          },
        });
      }
      return route.continue();
    }
    const response = await route.fetch();
    const json = await response.json();
    json.platform = "darwin";
    json.folder_access_settings_supported = true;
    json.debug_host_preferences_full_disk_access_block_enabled = true;
    json.debug_options = {
      enabled: true,
      entries: [{ key: "sample_flag", description: "Sample flag", type: "boolean", value: false }],
    };
    json.daily_telemetry_enabled = dailyTelemetryEnabled;
    json.daily_telemetry_consent_recorded_at = dailyTelemetryEnabled ? "2026-12-17T01:00:00Z" : null;
    json.daily_telemetry = dailyTelemetryEnabled ? { last_completed_report_date: "2026-12-16" } : null;
    json.account = accountState;
    json.update = updateAvailable
      ? {
          current_version: "1.6.0-beta.56",
          newest_version: "1.6.0-beta.57",
          update_available: true,
          update_supported: true,
          checked_at: updateCheckedAt || "2026-12-14T08:00:00Z",
        }
      : {
          current_version: "1.6.0-beta.56",
          newest_version: "1.6.0-beta.56",
          update_available: false,
          update_supported: true,
          checked_at: updateCheckedAt,
        };
    json.voice_input = {
      enabled: voiceEnabled,
      available: voiceEnabled,
      can_enable: false,
      token_configured: false,
      token_validated: false,
      model: "gpt-4o-transcribe",
    };
    return route.fulfill({ status: response.status(), json });
  });

  await page.goto(routeTestServer.baseURL + "/app/settings");
  await page.locator("#oysterun-host-login-password").fill(TEST_DASHBOARD_PASSWORD);
  await page.getByRole("button", { name: "Open Oysterun" }).click();
  await expect(page.locator("#host-preferences-account-section")).toBeVisible();

  // 1. All 18 info buttons (17 sections + A1 Remote Access status in Off (Local only)) have crisp P819 Option A 15px info.circle SVG buttons (no 24px gray circle, no Unicode ⓘ).
  const infoButtons = page.locator("[data-oysterun-info-btn]");
  await expect(infoButtons).toHaveCount(18);
  const allIconMetrics = await infoButtons.evaluateAll((buttons) =>
    buttons.map((btn) => {
      const svg = btn.querySelector("svg.hp-info-icon");
      const btnStyle = getComputedStyle(btn);
      const beforeStyle = getComputedStyle(btn, "::before");
      const btnRect = btn.getBoundingClientRect();
      const svgRect = svg?.getBoundingClientRect();
      return {
        sectionId: btn.getAttribute("data-oysterun-info-btn"),
        hasUnicodeInfo: (btn.textContent || "").includes("ⓘ"),
        hasSvg: Boolean(svg),
        viewBox: svg?.getAttribute("viewBox"),
        hasOuterCircle: Boolean(svg?.querySelector('circle[cx="8"][cy="8"][r="6.25"]')),
        hasStemPath: Boolean(svg?.querySelector('path[d="M8 7.2v3.6"]')),
        hasDotCircle: Boolean(svg?.querySelector('circle[cx="8"][cy="4.9"][r="0.65"]')),
        btnWidth: Math.round(btnRect.width),
        btnHeight: Math.round(btnRect.height),
        svgWidth: svgRect ? Math.round(svgRect.width) : 0,
        svgHeight: svgRect ? Math.round(svgRect.height) : 0,
        dx: svgRect ? Math.abs((svgRect.x + svgRect.width / 2) - (btnRect.x + btnRect.width / 2)) : 999,
        dy: svgRect ? Math.abs((svgRect.y + svgRect.height / 2) - (btnRect.y + btnRect.height / 2)) : 999,
        backgroundColor: btnStyle.backgroundColor,
        borderTopWidth: btnStyle.borderTopWidth,
        color: btnStyle.color,
        beforeWidth: parseFloat(beforeStyle.width),
        beforeHeight: parseFloat(beforeStyle.height),
        beforeTop: beforeStyle.top,
        beforeLeft: beforeStyle.left,
      };
    })
  );
  assert.equal(allIconMetrics.length, 18);
  for (const m of allIconMetrics) {
    assert.equal(m.hasUnicodeInfo, false, `${m.sectionId}: must not render Unicode ⓘ`);
    assert.equal(m.hasSvg, true, `${m.sectionId}: must render svg.hp-info-icon`);
    assert.equal(m.viewBox, "0 0 16 16", `${m.sectionId}: SVG viewBox must be 0 0 16 16`);
    assert.equal(m.hasOuterCircle && m.hasStemPath && m.hasDotCircle, true, `${m.sectionId}: must use Option A info.circle paths`);
    assert.equal(m.btnWidth, 20, `${m.sectionId}: button layout box width must be 20px`);
    assert.equal(m.btnHeight, 20, `${m.sectionId}: button layout box height must be 20px`);
    assert.equal(m.svgWidth, 15, `${m.sectionId}: SVG width must be 15px`);
    assert.equal(m.svgHeight, 15, `${m.sectionId}: SVG height must be 15px`);
    assert.ok(m.dx <= 1.5 && m.dy <= 1.5, `${m.sectionId}: SVG must be centered in button (dx=${m.dx}, dy=${m.dy})`);
    assert.equal(m.backgroundColor, "rgba(0, 0, 0, 0)", `${m.sectionId}: default background must be transparent`);
    assert.equal(m.borderTopWidth, "0px", `${m.sectionId}: border must be 0`);
    assert.equal(m.color, "rgb(130, 112, 93)", `${m.sectionId}: default color must be muted ink #82705d`);
    assert.equal(m.beforeWidth, 44, `${m.sectionId}: invisible touch target width must be 44px`);
    assert.equal(m.beforeHeight, 44, `${m.sectionId}: invisible touch target height must be 44px`);
    assert.equal(m.beforeTop, "-12px", `${m.sectionId}: ::before top inset must be -12px`);
    assert.equal(m.beforeLeft, "-12px", `${m.sectionId}: ::before left inset must be -12px`);
  }

  // Verify clicking inside the invisible 44x44px hit area (outside the 20x20px box) opens the popover and turns the icon terracotta (#95532c).
  const firstBtn = infoButtons.first();
  const firstBtnBox = await firstBtn.boundingBox();
  assert.ok(firstBtnBox);
  await page.mouse.click(firstBtnBox.x + firstBtnBox.width + 8, firstBtnBox.y + firstBtnBox.height / 2);
  await expect(firstBtn).toHaveAttribute("aria-expanded", "true");
  await expect(firstBtn).toHaveCSS("color", "rgb(149, 83, 44)");
  await expect(firstBtn).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(firstBtn).toHaveCSS("border-top-width", "0px");
  await page.keyboard.press("Escape");
  await expect(firstBtn).toHaveAttribute("aria-expanded", "false");
  await page.mouse.click(4, 4);
  await expect(firstBtn).toHaveCSS("color", "rgb(130, 112, 93)");

  // 1b. Full .before-only audit: routine helper texts must not appear inline.
  const pageText = await page.locator("#host-preferences-view").innerText();
  for (const forbidden of [
    "Updates only Skill folders installed by Oysterun",
    "Blank: Oysterun finds",
    "Enter the full path of the",
    "Mute sound only;",
    "Changes are written when you press Save.",
    "No Host restart required.",
  ]) {
    assert.equal(pageText.includes(forbidden), false, `Routine .before-only hint must be removed inline: ${forbidden}`);
  }

  const assertPopoverInViewportAndNearTrigger = async (sectionId, vw, vh) => {
    const trigger = page.locator(`[data-oysterun-info-btn="${sectionId}"]`);
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click();
    const pop = page.locator(`[data-oysterun-info-popover="${sectionId}"]`);
    await expect(pop).toBeVisible();
    // Wait one animation frame for portal layout measurement.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const isBodyChild = await pop.evaluate((el) => el.parentElement === document.body);
    assert.equal(isBodyChild, true, `${sectionId} popover must be portaled to document.body`);
    const [btnBox, popBox] = await Promise.all([trigger.boundingBox(), pop.boundingBox()]);
    assert.ok(btnBox && popBox, `${sectionId} trigger and popover must have bounding boxes`);
    assert.ok(
      popBox.x >= 0 && popBox.x + popBox.width <= vw,
      `${sectionId} popover horizontal bounds out of ${vw}px viewport: ${JSON.stringify(popBox)}`
    );
    assert.ok(
      popBox.y >= 0 && popBox.y + popBox.height <= vh,
      `${sectionId} popover vertical bounds out of ${vh}px viewport: ${JSON.stringify(popBox)}`
    );
    const verticalGap = popBox.y >= btnBox.y + btnBox.height
      ? popBox.y - (btnBox.y + btnBox.height)
      : btnBox.y >= popBox.y + popBox.height
        ? btnBox.y - (popBox.y + popBox.height)
        : 0;
    assert.ok(
      verticalGap <= 40,
      `${sectionId} popover must stay near trigger vertically (gap=${verticalGap}px, btn=${JSON.stringify(btnBox)}, pop=${JSON.stringify(popBox)})`
    );
    // Clicking inside the popover must keep it open (so external links like More info remain clickable).
    await pop.click({ position: { x: 8, y: 8 } });
    await expect(pop).toBeVisible();
    return pop;
  };

  // 2. P820 7 inline UI cleanups (initial state: Bound with email, Voice unconfigured, Update unchecked, Skills healthy, Notifications enabled).
  await expect(page.locator("#host-account-status-pill")).toHaveCount(0);
  await expect(page.locator("#host-account-email")).toHaveText("owner@example.com");
  await expect(page.locator("#host-folder-access-card .table-title .pill")).toHaveCount(0);
  await expect(page.locator("#host-voice-input-state-pill")).toHaveCount(0);
  await expect(page.locator("#host-voice-input-enable-warning")).toHaveCount(0);
  await expect(page.locator("#host-voice-input-sample-status")).toHaveCount(0);
  await expect(page.locator("#host-voice-input-token")).toHaveAttribute("placeholder", "Paste OpenAI API key (sk-...)");
  await expect(page.locator("#host-update-last-checked")).toHaveCount(0);
  await expect(page.locator("#host-update-phase")).toHaveCount(0);
  await expect(page.locator("#host-oysterun-skills-pill")).toHaveCount(0);
  await expect(page.locator("#host-notification-summary")).toHaveCount(0);
  await expect(page.locator("#host-notification-state-pill")).toHaveCount(0);

  // 2b. Verify ALL 17 sections' exact verbatim P820 ⓘ popover copy & external links, plus A1 Remote Access Off (Local only) ⓘ popover.
  await expect(page.locator("#host-remote-access-hint")).toHaveCount(0);
  const expectedPopovers = [
    ["host-preferences-account-section", "Enables passwordless sign-in, website sharing, and multi-device Host access."],
    ["host-folder-access-card", "Optional. Enable if macOS blocks file access in Desktop, Documents, Downloads, or external disks."],
    ["host-preferences-connection-section", "Managed Relay Usage tracks Bootstrap and TURN egress for the current UTC billing month. More info\n\nRestart Host restarts only Oysterun, and all existing Sessions will be auto-restored."],
    ["host-remote-access-status", "Remote access is off. Your account binding stays linked and local access continues normally. Turn on Remote Access anytime without re-binding."],
    ["host-preferences-voice-input-section", "Dictate in Chat using OpenAI transcription. Test & Save checks your API token on the sample clip and enables Voice Input if it passes.\n\nNeed a key? Create one at OpenAI API Keys (starts with sk-, e.g. sk-proj-...)."],
    ["host-preferences-update-section", "Check for new Oysterun releases and update with automatic Session restore. To restart without updating, use Restart Host under Connection & QR."],
    ["host-oysterun-skills-section", "Oysterun Skills teach AI agents how to use this Host. Updates only top-level project folders under Default Browse Root that already have Skills installed. More info"],
    ["host-preferences-workspace-restore-section", "Restore previously running Sessions after Oysterun stops."],
    ["host-notification-card", "Notifications are allowed for this site. Sound switches mute alert sounds only without disabling notifications."],
    ["host-preferences-telemetry-section", "Sends one daily anonymous usage summary. Never sends chats, prompts, files, paths, terminal output, project names, or secrets."],
    ["host-preferences-identity-section", "Host Display Name: Identifies this Host across your devices.\n\nDefault Browse Root (Project Root): Top-level folder where your projects live on this Host. Only first-level project folders directly under Project Root can use Oysterun Website, Scheduler, and one-click Skills updates."],
    ["host-preferences-session-defaults-section", "Fresh Session Setup uses this default runtime when no folder or saved session config overrides it."],
    ["host-preferences-provider-claude-section", "Custom Claude CLI path. Leave blank to auto-detect from your terminal PATH."],
    ["host-preferences-provider-codex-section", "Custom Codex CLI path. Leave blank to auto-detect from your terminal PATH."],
    ["host-preferences-provider-xai-section", "Custom Grok CLI path. Leave blank to auto-detect from your terminal PATH."],
    ["host-preferences-provider-agy-section", "Custom agy CLI path (leave blank to auto-detect). Sign in by running agy in a terminal on this Host."],
    ["host-preferences-provider-opencode-section", "Custom OpenCode CLI path (leave blank to auto-detect). Sign in with opencode auth login in a terminal on this Host."],
    ["host-debug-options", "Developer debug flags for this Host. Press Save to apply changes."],
  ];
  for (const [sectionId, expectedText] of expectedPopovers) {
    const pop = await assertPopoverInViewportAndNearTrigger(sectionId, 1280, 900);
    const actualText = (await pop.innerText()).trim();
    assert.equal(actualText, expectedText, `${sectionId} ⓘ popover copy must match P820 verbatim`);
    if (sectionId === "host-preferences-connection-section") {
      await expect(pop.locator('a[href="https://oysterun.com/guides/managed-relay-usage/en/index.html"]')).toHaveText("More info");
    } else if (sectionId === "host-preferences-voice-input-section") {
      await expect(pop.locator('a[href="https://platform.openai.com/api-keys"]')).toHaveText("OpenAI API Keys");
    } else if (sectionId === "host-oysterun-skills-section") {
      await expect(pop.locator('a[href="https://oysterun.com/guides/install-and-use-a-skill/en/index.html#skills-video-walkthrough"]')).toHaveText("More info");
    }
    if (sectionId === "host-oysterun-skills-section") {
      await page.mouse.click(4, 4);
    } else {
      await page.keyboard.press("Escape");
    }
    await expect(pop).toHaveCount(0);
  }

  // 4. Redundant healthy badges removed: Update (up-to-date), Browser Notifications (enabled), Help improve Oysterun? (disabled).
  await expect(page.locator("#host-update-available-pill")).toHaveCount(0);
  await expect(page.locator("#host-update-newest")).toHaveCount(0);
  await expect(page.locator("#host-update-run-btn")).toHaveCount(0);
  await expect(page.locator("#host-preferences-update-section #host-restart-btn")).toHaveCount(0);
  await expect(page.locator("#host-notification-state-pill")).toHaveCount(0);
  // Owner 2026-12-17: Info popup wording is unchanged (checked above); ALL 3 status subtitle lines under Send daily report (OFF, unsaved draft, ON) are removed.
  await expect(page.locator("#host-daily-telemetry-toggle")).toHaveAttribute("aria-checked", "false");
  await expect(page.locator("#host-daily-telemetry-status")).toHaveCount(0);
  await expect(page.locator("#host-preferences-telemetry-section .field-hint")).toHaveCount(0);
  // Toggle to unsaved draft state -> still zero status subtitle lines.
  await page.locator("#host-daily-telemetry-toggle").click();
  await expect(page.locator("#host-daily-telemetry-toggle")).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("#host-daily-telemetry-status")).toHaveCount(0);
  await expect(page.locator("#host-preferences-telemetry-section .field-hint")).toHaveCount(0);
  // Restore OFF state before continuing.
  await page.locator("#host-daily-telemetry-toggle").click();
  await expect(page.locator("#host-daily-telemetry-toggle")).toHaveAttribute("aria-checked", "false");

  // 5. Account bound state desktop left-alignment: BOUND AT and Unbind Account align left with Account provider.
  const [providerBox, claimedBox, unbindBox] = await Promise.all([
    page.locator("#host-account-provider").boundingBox(),
    page.locator("#host-account-claimed-at").boundingBox(),
    page.locator("#host-account-unbind-btn").boundingBox(),
  ]);
  assert.ok(providerBox && claimedBox && unbindBox);
  assert.ok(Math.abs(claimedBox.x - providerBox.x) <= 2, `BOUND AT x=${claimedBox.x} must left-align with Account x=${providerBox.x}`);
  assert.ok(Math.abs(unbindBox.x - providerBox.x) <= 2, `Unbind Account x=${unbindBox.x} must left-align with Account x=${providerBox.x}`);

  // 6. Voice Input Test & Save automatically checks and saves Enable Voice Input.
  await page.locator("#host-voice-input-token").fill("sk-test-token-1234567890");
  await page.locator("#host-voice-input-test-btn").click();
  await expect(page.locator("#host-voice-input-enabled-toggle")).toHaveAttribute("aria-checked", "true");
  assert.ok(
    preferencePutPayloads.some((p) => p?.voice_input?.enabled === true),
    "passing Voice Input test must automatically save voice_input.enabled=true"
  );

  // 7. Update available + checked_at state shows amber pill, version transition, compact Last checked spacing (no empty #host-update-phase), and Update & Restart; Account without email omits #host-account-email.
  updateAvailable = true;
  updateCheckedAt = "2026-12-14T08:00:00Z";
  dailyTelemetryEnabled = true;
  accountState = {
    bound: true,
    bound_provider: "apple",
    bound_email_display: "",
    claimed_at: "2026-12-14T08:00:00Z",
    cloud_registered: true,
  };
  await page.reload();
  await expect(page.locator("#host-daily-telemetry-toggle")).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("#host-daily-telemetry-status")).toHaveCount(0);
  await expect(page.locator("#host-preferences-telemetry-section .field-hint")).toHaveCount(0);
  await expect(page.locator("#host-account-status-pill")).toHaveCount(0);
  await expect(page.locator("#host-account-email")).toHaveCount(0);
  await expect(page.locator("#host-preferences-account-section")).not.toContainText("(No display email)");
  await expect(page.locator("#host-update-available-pill")).toHaveText("Update available");
  await expect(page.locator("#host-update-newest")).toHaveText("1.6.0-beta.56 → 1.6.0-beta.57");
  await expect(page.locator("#host-update-run-btn")).toBeVisible();
  await expect(page.locator("#host-update-phase")).toHaveCount(0);
  await expect(page.locator("#host-update-last-checked")).toBeVisible();
  const [updateRunBox, lastCheckedBox] = await Promise.all([
    page.locator("#host-update-run-btn").boundingBox(),
    page.locator("#host-update-last-checked").boundingBox(),
  ]);
  assert.ok(updateRunBox && lastCheckedBox);
  assert.ok(
    lastCheckedBox.y - (updateRunBox.y + updateRunBox.height) <= 14,
    `Update last-checked gap must stay compact (gap=${lastCheckedBox.y - (updateRunBox.y + updateRunBox.height)}px)`
  );
  await expect(page.locator("#host-preferences-update-section #host-restart-btn")).toHaveCount(0);

  // 7b. Account Unbound shows Local only pill (P848/P849 mandatory binding) and Unbound ⓘ verbatim copy; Notification Blocked retains Blocked pill (without summary).
  accountState = { bound: false, cloud_registered: true };
  await page.addInitScript(() => {
    window.Notification.permission = "denied";
  });
  await page.reload();
  await expect(page.locator("#host-account-status-pill")).toHaveText("Local only");
  const unboundAccPop = await assertPopoverInViewportAndNearTrigger("host-preferences-account-section", 1280, 900);
  assert.equal(
    (await unboundAccPop.innerText()).trim(),
    "Use Oysterun locally without an account, or enable Remote Access to pair your phone, share websites, and access this Host from anywhere."
  );
  await page.keyboard.press("Escape");
  await expect(unboundAccPop).toHaveCount(0);
  // A1: Remote Access Off (Account not bound) moves its helper text into the status ⓘ popover (zero inline hint).
  await expect(page.locator("#host-remote-access-status")).toHaveText("Off (Account not bound)");
  await expect(page.locator("#host-remote-access-hint")).toHaveCount(0);
  const unboundRemotePop = await assertPopoverInViewportAndNearTrigger("host-remote-access-status", 1280, 900);
  assert.equal(
    (await unboundRemotePop.innerText()).trim(),
    "Bind an Apple or Google account in Account & Remote above to enable Remote Access."
  );
  await expect(page.locator("#host-remote-access-toggle")).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Escape");
  await expect(unboundRemotePop).toHaveCount(0);
  await expect(page.locator("#host-notification-summary")).toHaveCount(0);
  await expect(page.locator("#host-notification-state-pill")).toHaveText("Blocked");

  // Restore bound state for Mobile 390x844 verification.
  accountState = {
    bound: true,
    bound_provider: "google",
    bound_email_display: "owner@example.com",
    claimed_at: "2026-12-14T08:00:00Z",
    cloud_registered: true,
  };

  // 8. Mobile 390x844: Unbind Account button stays full-width, and ⓘ popovers stay inside viewport & near trigger (both Connection and scrolled Oysterun Skills).
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.locator("#host-account-unbind-btn")).toBeVisible();
  const [mobileUnbindBox, mobileToolbarBox] = await Promise.all([
    page.locator("#host-account-unbind-btn").boundingBox(),
    page.locator("#host-preferences-account-section .toolbar").boundingBox(),
  ]);
  assert.ok(
    mobileUnbindBox && mobileToolbarBox && mobileUnbindBox.width >= 300 && Math.abs(mobileUnbindBox.width - mobileToolbarBox.width) <= 2,
    `Mobile Unbind Account must stay full-width (btn=${mobileUnbindBox?.width}px, toolbar=${mobileToolbarBox?.width}px)`
  );
  const mobileConnPop = await assertPopoverInViewportAndNearTrigger("host-preferences-connection-section", 390, 844);
  await page.keyboard.press("Escape");
  await expect(mobileConnPop).toHaveCount(0);
  const mobileSkillsPop = await assertPopoverInViewportAndNearTrigger("host-oysterun-skills-section", 390, 844);
  await page.mouse.click(4, 4);
  await expect(mobileSkillsPop).toHaveCount(0);
} finally {
  await browser?.close();
  await finishBoundaryTests();
}
