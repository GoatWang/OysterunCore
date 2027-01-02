#!/usr/bin/env node
/**
 * Wave 1 Real-React UI Verification for Host Preferences Native Push Re-check,
 * Push Devices Refresh, Test Notification Honesty, P449 Notice Style & Redacted Diagnostics.
 *
 * Strictly 0 TypeScript diagnostics under project tsconfig.json (strict, ES2016, ES2020).
 */
import '../../../../host-service/production-isolation-test-guard.mjs';
import {
  WAVE1_INST_ID,
  WAVE1_NEXT_APNS_TOKEN,
  trackedSetTimeout,
  wave1UiFixture,
} from './p903-wave1-recheck-test-support';
import assert from 'node:assert/strict';
import React from 'react';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { setOysterunHostSignedIn } from '../src/oysterun/OysterunHostClient';
import { subscribeOysterunShellNotice } from '../src/oysterun/OysterunShellNotice';
import { HostPreferencesSurface } from '../src/oysterun/surfaces/settings/HostPreferencesSurface';

async function main(): Promise<void> {
  try {
    setOysterunHostSignedIn(true);

    const observedNotices: Array<{ message: string; error: boolean; persistent: boolean }> = [];
    const unsubNotice = subscribeOysterunShellNotice((notice) => {
      if (notice) {
        observedNotices.push({
          message: typeof notice.message === 'string' ? notice.message : String(notice.message ?? ''),
          error: notice.error === true,
          persistent: notice.durationMs === null,
        });
      }
    });

    const flush = async (ticks = 10) => {
      for (let i = 0; i < ticks; i += 1) {
        await act(async () => {
          await new Promise((r) => trackedSetTimeout(r, 10));
        });
      }
    };

    const rootEl = document.getElementById('root');
    assert.ok(rootEl);
    const root = createRoot(rootEl);

    const router = createMemoryRouter(
      [{ path: '/app/settings', element: React.createElement(HostPreferencesSurface) }],
      { initialEntries: ['/app/settings'] }
    );
    await act(async () => {
      root.render(React.createElement(RouterProvider, { router }));
    });
    await flush();

    // Verify existing #host-notification-state-pill contract is preserved (no unrequested full-width pills).
    const pill = document.getElementById('host-notification-state-pill');
    assert.ok(pill, '#host-notification-state-pill DOM contract must be preserved');
    assert.equal(pill.textContent, 'Ready to Register');

    const recheckBtn = document.getElementById(
      'host-notification-recheck-btn'
    ) as HTMLButtonElement | null;
    const testBtn = document.getElementById(
      'host-notification-test-btn'
    ) as HTMLButtonElement | null;
    const copyDebugBtn = document.getElementById(
      'host-notification-copy-debug-btn'
    ) as HTMLButtonElement | null;
    assert.ok(recheckBtn && testBtn && copyDebugBtn);

    // 1. Re-check when blocked (host_not_paired) -> PINK P449 error notice (NEVER beige "refreshed"!)
    //    + refreshes Push Devices while preserving unsaved switch draft!
    const toggle = document.getElementById(
      `host-push-device-toggle-${WAVE1_INST_ID}`
    ) as HTMLInputElement | null;
    assert.ok(toggle);
    assert.equal(toggle.checked, true);
    await act(async () => {
      toggle.click();
    });
    await flush(3);
    assert.equal(toggle.checked, false, 'Unsaved draft switch override staged before Re-check');

    observedNotices.length = 0;
    const readsBefore1 = wave1UiFixture.pushTargetsReads;
    await act(async () => {
      recheckBtn.click();
    });
    await flush();
    assert.equal(
      wave1UiFixture.pushTargetsReads,
      readsBefore1 + 1,
      'Re-check must refresh Push Devices once'
    );
    assert.equal(toggle.checked, false, 'Re-check Push Devices refresh must preserve unsaved draft');
    assert.equal(observedNotices.length, 1);
    assert.equal(observedNotices[0].error, true, 'Blocked Re-check MUST show pink error notice');
    assert.equal(observedNotices[0].persistent, true, 'Pink error notice MUST stay until ×');
    assert.equal(
      observedNotices[0].message,
      'Push eligibility could not be verified for this Host.'
    );
    assert.doesNotMatch(observedNotices[0].message, /refreshed|iOS Settings/i);

    // 2. Re-check when permission_denied -> PINK error specifically guiding to iOS Settings.
    wave1UiFixture.nativePushStatus = { status: 'missing', installation_id: WAVE1_INST_ID };
    wave1UiFixture.permissionReceive = 'denied';
    observedNotices.length = 0;
    await act(async () => {
      recheckBtn.click();
    });
    await flush();
    assert.equal(observedNotices[0]?.error, true);
    assert.equal(observedNotices[0]?.message, 'Notifications are turned off in iOS Settings.');

    // 3. Re-check succeeds in APNs register, BUT Push Devices still shows registered=false (contradiction!) -> PINK error!
    wave1UiFixture.permissionReceive = 'granted';
    wave1UiFixture.nativePushStatus = { status: 'missing', installation_id: WAVE1_INST_ID };
    wave1UiFixture.pushTargetsPayload = {
      ...wave1UiFixture.pushTargetsPayload,
      targets: [
        {
          installation_id: WAVE1_INST_ID,
          platform: 'ios',
          display_label: 'iPhone · 5EUQ',
          short_code: '5EUQ',
          enabled: true,
          registered: false,
          permission_state: 'unknown',
          target_policy_version: 2,
        },
      ],
    };
    observedNotices.length = 0;
    await act(async () => {
      recheckBtn.click();
    });
    await flush();
    assert.equal(
      observedNotices[0]?.error,
      true,
      'Contradictory Push Devices registered=false MUST show pink error'
    );
    assert.equal(observedNotices[0]?.message, 'Couldn’t confirm this iPhone in Push Devices.');

    // 4. Re-check succeeds AND Push Devices confirms matching installation_id registered=true -> BEIGE confirmation!
    wave1UiFixture.pushTargetsPayload = {
      ...wave1UiFixture.pushTargetsPayload,
      targets: [
        {
          installation_id: WAVE1_INST_ID,
          platform: 'ios',
          display_label: 'iPhone · 5EUQ',
          short_code: '5EUQ',
          enabled: true,
          registered: true,
          permission_state: 'authorized',
          target_policy_version: 3,
        },
      ],
    };
    observedNotices.length = 0;
    await act(async () => {
      recheckBtn.click();
    });
    await flush();
    assert.equal(
      observedNotices[0]?.error,
      false,
      'Confirmed Push Devices registered=true shows beige notice'
    );
    assert.equal(observedNotices[0]?.message, 'iPhone push registration confirmed');

    // 5. Copy Debug Info exports structured redacted diagnostics with ZERO raw tokens or secrets!
    wave1UiFixture.copiedClipboardText = '';
    await act(async () => {
      copyDebugBtn.click();
    });
    await flush(3);
    assert.ok(wave1UiFixture.copiedClipboardText, 'Copy Debug Info must write JSON to clipboard');
    assert.equal(
      wave1UiFixture.copiedClipboardText.includes(WAVE1_NEXT_APNS_TOKEN),
      false,
      'Raw APNs token must NEVER appear in diagnostics'
    );
    const diagJson = JSON.parse(wave1UiFixture.copiedClipboardText) as Record<string, unknown>;
    assert.equal(diagJson.reconciliation_outcome, 'registered');
    assert.equal(diagJson.os_permission_state, 'granted');
    assert.equal(diagJson.installation_id_present, true);
    assert.equal(diagJson.installation_id_short_code, '5EUQ');
    assert.equal(diagJson.matching_target_registered, true);
    assert.ok(diagJson.bridge_diagnostics && typeof diagJson.bridge_diagnostics === 'object');

    // 6. Send test notification: selected_token_count=0 with granted permission -> honest pink notice (NOT blaming iOS Settings) + refreshes Push Devices.
    observedNotices.length = 0;
    const readsBeforeTest = wave1UiFixture.pushTargetsReads;
    wave1UiFixture.testPushResponseStatus = 200;
    wave1UiFixture.testPushResponseBody = {
      status: 'sent',
      results: [{ ok: true, delivery: 'cloud', status_code: 200, selected_token_count: 0 }],
    };
    await act(async () => {
      testBtn.click();
    });
    await flush();
    assert.equal(
      wave1UiFixture.pushTargetsReads,
      readsBeforeTest + 1,
      'Send test notification refreshes Push Devices'
    );
    assert.equal(observedNotices[0]?.error, true);
    assert.match(
      observedNotices[0]?.message || '',
      /No eligible push token was selected for this iPhone/
    );
    assert.doesNotMatch(
      observedNotices[0]?.message || '',
      /Enable notifications on this iPhone first/i
    );

    // 7. Send test notification: selected_token_count=1 -> beige submitted copy (does not claim physical delivery).
    observedNotices.length = 0;
    wave1UiFixture.testPushResponseBody = {
      status: 'sent',
      results: [{ ok: true, delivery: 'cloud', status_code: 200, selected_token_count: 1 }],
    };
    await act(async () => {
      testBtn.click();
    });
    await flush();
    assert.equal(observedNotices[0]?.error, false);
    assert.equal(observedNotices[0]?.message, 'Test notification submitted for this iPhone.');

    unsubNotice();
    act(() => {
      root.unmount();
    });
    console.log(
      'Wave 1 Host Preferences Re-check, Push Devices Refresh, Test Push & Redacted Debug UI PASS'
    );
  } finally {
    wave1UiFixture.cleanup();
  }
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
