#!/usr/bin/env node
/**
 * Wave 1 Real-React UI Verification for Host Preferences Native Push Re-check,
 * Push Devices Refresh, Test Notification Honesty, P449 Notice Style & Redacted Diagnostics.
 *
 * Strictly 0 TypeScript diagnostics under project tsconfig.json (strict, ES2016, ES2020).
 */
import '../../../../host-service/production-isolation-test-guard.mjs';
import {
  WAVE1_BUNDLE_ID,
  WAVE1_HOST_ID,
  WAVE1_HOST_ORIGIN,
  WAVE1_INST_ID,
  WAVE1_NEXT_APNS_TOKEN,
  WAVE1_TARGET_SHORT_CODE,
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

    // 0. B1 (coldScope3, N19-21): On cold start when active registration_epoch is STILL unknown,
    //    a ready Push Devices payload missing registration_epoch MUST NOT render clickable switches,
    //    MUST NOT confirm beige success on Re-check, and MUST NOT match/copy short_code!
    {
      const savedPayload = wave1UiFixture.pushTargetsPayload;
      const savedStatus = wave1UiFixture.nativePushStatus;
      wave1UiFixture.nativePushStatus = { status: 'missing', installation_id: WAVE1_INST_ID };
      wave1UiFixture.pushTargetsPayload = {
        status: 'ready',
        host_id: WAVE1_HOST_ID,
        cloud_stage: 'prod',
        targets: [
          {
            installation_id: WAVE1_INST_ID,
            platform: 'ios',
            display_label: 'iPhone · COLD',
            short_code: 'COLD',
            enabled: true,
            registered: true,
            permission_state: 'authorized',
            target_policy_version: 1,
          },
        ],
      };
      const coldRoot = createRoot(rootEl);
      const coldRouter = createMemoryRouter(
        [{ path: '/app/settings', element: React.createElement(HostPreferencesSurface) }],
        { initialEntries: ['/app/settings'] }
      );
      await act(async () => {
        coldRoot.render(React.createElement(RouterProvider, { router: coldRouter }));
      });
      await flush();
      assert.equal(
        document.getElementById(`host-push-device-toggle-${WAVE1_INST_ID}`),
        null,
        'B1 (coldScope3): cold-start ready payload missing registration_epoch must NOT render clickable switch'
      );
      const coldRecheck = document.getElementById(
        'host-notification-recheck-btn'
      ) as HTMLButtonElement | null;
      const coldCopy = document.getElementById(
        'host-notification-copy-debug-btn'
      ) as HTMLButtonElement | null;
      assert.ok(coldRecheck && coldCopy);
      observedNotices.length = 0;
      await act(async () => {
        coldRecheck.click();
      });
      await flush();
      assert.equal(observedNotices[0]?.error, true, 'B1 (coldScope3): Re-check must reject missing epoch');
      assert.equal(observedNotices[0]?.message, 'Couldn’t confirm this iPhone in Push Devices.');
      wave1UiFixture.copiedClipboardText = '';
      await act(async () => {
        coldCopy.click();
      });
      await flush(3);
      const coldDiag = JSON.parse(wave1UiFixture.copiedClipboardText) as Record<string, unknown>;
      assert.equal(coldDiag.installation_id_short_code, null, 'B1 (coldScope3): must NOT copy short_code');
      assert.equal(coldDiag.matching_target_present, false);
      assert.equal(coldDiag.matching_target_registered, null);
      assert.equal(wave1UiFixture.copiedClipboardText.includes('COLD'), false);
      act(() => {
        coldRoot.unmount();
      });
      wave1UiFixture.pushTargetsPayload = savedPayload;
      wave1UiFixture.nativePushStatus = savedStatus;
      window.localStorage.clear();
      window.sessionStorage.clear();
      setOysterunHostSignedIn(false);
      setOysterunHostSignedIn(true);
      observedNotices.length = 0;
    }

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
          display_label: `iPhone · ${WAVE1_TARGET_SHORT_CODE}`,
          short_code: WAVE1_TARGET_SHORT_CODE,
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
          display_label: `iPhone · ${WAVE1_TARGET_SHORT_CODE}`,
          short_code: WAVE1_TARGET_SHORT_CODE,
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

    // 5. B1: Copy Debug Info exports matched target short_code ('K7Q2', NEVER '9999' from ID tail!),
    //    omits identifiable origin hostname, and NEVER leaks raw tokens or secrets!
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
    assert.equal(
      wave1UiFixture.copiedClipboardText.includes(WAVE1_HOST_ORIGIN),
      false,
      'B1: Identifiable Host origin URL must NEVER appear in copied diagnostics'
    );
    const diagJson = JSON.parse(wave1UiFixture.copiedClipboardText) as Record<string, unknown>;
    assert.equal(diagJson.reconciliation_outcome, 'registered');
    assert.equal(diagJson.os_permission_state, 'granted');
    assert.equal(diagJson.installation_id_present, true);
    assert.equal(diagJson.installation_id_short_code, WAVE1_TARGET_SHORT_CODE);
    assert.equal(diagJson.origin_scheme, 'https');
    assert.equal('origin' in diagJson, false);
    assert.equal(diagJson.matching_target_registered, true);
    assert.ok(diagJson.bridge_diagnostics && typeof diagJson.bridge_diagnostics === 'object');

    // 5b. B1: Raw secret exception in getPushStatus must NEVER enter notice or copied debug JSON!
    const origSetTimeoutUi = window.setTimeout;
    window.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number) =>
      origSetTimeoutUi(fn, ms === 3000 ? 2 : ms === 10000 ? 20 : ms)) as unknown as typeof setTimeout;
    try {
      wave1UiFixture.nativePushStatusError = new Error(
        'Bearer secret-ui-bearer-111 apns=secret-apns-tok-222 cred=secret-cred-333'
      );
      observedNotices.length = 0;
      await act(async () => {
        recheckBtn.click();
      });
      await flush(12);
      assert.equal(observedNotices[0]?.error, true);
      wave1UiFixture.copiedClipboardText = '';
      await act(async () => {
        copyDebugBtn.click();
      });
      await flush(3);
      const leakSurface = `${observedNotices[0]?.message || ''} ${wave1UiFixture.copiedClipboardText}`;
      for (const secret of ['secret-ui-bearer-111', 'secret-apns-tok-222', 'secret-cred-333']) {
        assert.equal(leakSurface.includes(secret), false, `B1 UI leak detected: ${secret}`);
      }
    } finally {
      wave1UiFixture.nativePushStatusError = null;
      window.setTimeout = origSetTimeoutUi;
    }

    // 5c. B1 / B3 (S29-35): All 6 mismatched OR missing host_id / cloud_stage / registration_epoch
    //     Push Devices responses MUST reject confirmation, NOT render clickable toggles, and NEVER
    //     leak alternate short_code or registered=true into Copy Debug Info!
    for (const badScope of [
      { host_id: 'foreign-host-999', cloud_stage: 'prod', registration_epoch: 'ep_wave1_001' },
      { cloud_stage: 'prod', registration_epoch: 'ep_wave1_001' },
      { host_id: WAVE1_HOST_ID, cloud_stage: 'beta', registration_epoch: 'ep_wave1_001' },
      { host_id: WAVE1_HOST_ID, registration_epoch: 'ep_wave1_001' },
      { host_id: WAVE1_HOST_ID, cloud_stage: 'prod', registration_epoch: 'ep_wave1_other_epoch' },
      { host_id: WAVE1_HOST_ID, cloud_stage: 'prod' },
    ] as Array<Record<string, unknown>>) {
      wave1UiFixture.pushTargetsPayload = {
        ...badScope,
        status: 'ready',
        targets: [
          {
            installation_id: WAVE1_INST_ID,
            platform: 'ios',
            display_label: 'iPhone · ALT9',
            short_code: 'ALT9',
            enabled: true,
            registered: true,
            permission_state: 'authorized',
            target_policy_version: 4,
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
        `B1/B3: bad/missing targets scope must reject confirmation: ${JSON.stringify(badScope)}`
      );
      assert.equal(observedNotices[0]?.message, 'Couldn’t confirm this iPhone in Push Devices.');
      assert.equal(
        document.getElementById(`host-push-device-toggle-${WAVE1_INST_ID}`),
        null,
        `B1 (S29-35): untrusted targets list must NOT render clickable toggle: ${JSON.stringify(badScope)}`
      );
      wave1UiFixture.copiedClipboardText = '';
      await act(async () => {
        copyDebugBtn.click();
      });
      await flush(3);
      const badDiag = JSON.parse(wave1UiFixture.copiedClipboardText) as Record<string, unknown>;
      assert.equal(
        badDiag.installation_id_short_code,
        null,
        `B1 (S29-35): must NEVER copy alternate short_code from unverified list: ${JSON.stringify(badScope)}`
      );
      assert.equal(badDiag.matching_target_present, false);
      assert.equal(badDiag.matching_target_registered, null);
      assert.equal(wave1UiFixture.copiedClipboardText.includes('ALT9'), false);
    }

    // Restore matching scope & verify B7: update_required preserves same-epoch unsaved draft across Re-check!
    wave1UiFixture.pushTargetsPayload = {
      status: 'ready',
      host_id: WAVE1_HOST_ID,
      cloud_stage: 'prod',
      registration_epoch: 'ep_wave1_001',
      targets: [
        {
          installation_id: WAVE1_INST_ID,
          platform: 'ios',
          display_label: `iPhone · ${WAVE1_TARGET_SHORT_CODE}`,
          short_code: WAVE1_TARGET_SHORT_CODE,
          enabled: true,
          registered: true,
          permission_state: 'authorized',
          target_policy_version: 5,
        },
      ],
    };
    await act(async () => {
      recheckBtn.click();
    });
    await flush();
    const toggleB7 = document.getElementById(
      `host-push-device-toggle-${WAVE1_INST_ID}`
    ) as HTMLInputElement | null;
    assert.ok(toggleB7);
    if (toggleB7.checked) {
      await act(async () => {
        toggleB7.click();
      });
      await flush(3);
    }
    assert.equal(toggleB7.checked, false, 'Unsaved Off draft staged before update_required');

    // Transient update_required during Re-check
    wave1UiFixture.pushTargetsPayload = { status: 'update_required', update_required: true };
    await act(async () => {
      recheckBtn.click();
    });
    await flush();
    // Recover to ready on SAME Host & SAME epoch -> unsaved Off draft MUST survive!
    wave1UiFixture.pushTargetsPayload = {
      status: 'ready',
      host_id: WAVE1_HOST_ID,
      cloud_stage: 'prod',
      registration_epoch: 'ep_wave1_001',
      targets: [
        {
          installation_id: WAVE1_INST_ID,
          platform: 'ios',
          display_label: `iPhone · ${WAVE1_TARGET_SHORT_CODE}`,
          short_code: WAVE1_TARGET_SHORT_CODE,
          enabled: true,
          registered: true,
          permission_state: 'authorized',
          target_policy_version: 5,
        },
      ],
    };
    await act(async () => {
      recheckBtn.click();
    });
    await flush();
    const toggleAfterRecover = document.getElementById(
      `host-push-device-toggle-${WAVE1_INST_ID}`
    ) as HTMLInputElement | null;
    assert.ok(toggleAfterRecover);
    assert.equal(
      toggleAfterRecover.checked,
      false,
      'B7: Same-epoch unsaved draft must survive transient update_required'
    );

    // 6. B7 + B8: Send test notification awaits Push Devices refresh BEFORE showing notice (both error & success paths)!
    let releaseTargetsGate!: () => void;
    wave1UiFixture.pushTargetsGate = () =>
      new Promise<void>((resolve) => {
        releaseTargetsGate = resolve;
      });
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
    await flush(3);
    assert.equal(
      observedNotices.length,
      0,
      'B7: Send test notification error path MUST await Push Devices refresh before showing notice'
    );
    releaseTargetsGate();
    wave1UiFixture.pushTargetsGate = null;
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

    // 7. B7: Send test notification success path ALSO awaits Push Devices refresh before showing submitted notice!
    let releaseSuccessGate!: () => void;
    wave1UiFixture.pushTargetsGate = () =>
      new Promise<void>((resolve) => {
        releaseSuccessGate = resolve;
      });
    observedNotices.length = 0;
    wave1UiFixture.testPushResponseBody = {
      status: 'sent',
      results: [{ ok: true, delivery: 'cloud', status_code: 200, selected_token_count: 1 }],
    };
    await act(async () => {
      testBtn.click();
    });
    await flush(3);
    assert.equal(
      observedNotices.length,
      0,
      'B7: Send test notification success path MUST await Push Devices refresh before showing notice'
    );
    releaseSuccessGate();
    wave1UiFixture.pushTargetsGate = null;
    await flush();
    assert.equal(observedNotices[0]?.error, false);
    assert.equal(observedNotices[0]?.message, 'Test notification submitted for this iPhone.');

    // 8. B1 (S2-4): HTTP 409 and 429 test-push responses MUST use local allowlisted copy ONLY
    //    (preserving 409 disabled semantics & 429 Retry-After seconds, leaking ZERO raw server text)!
    for (const leakCase of [
      {
        status: 409,
        headers: {} as Record<string, string>,
        body: {
          code: 'test_device_push_disabled',
          error:
            'Bearer leak409-bearer apns=leak409-tok hash=abcdef1234567890 https://secret-host.example/leak',
        },
        expectRegex: /turned off for this iPhone/i,
      },
      {
        status: 429,
        headers: { 'Retry-After': '17' } as Record<string, string>,
        body: {
          code: 'rate_limited',
          error:
            'Bearer leak429-bearer cred=leak429-cred hash=1234567890abcdef https://secret-host.example/leak',
        },
        expectRegex: /Wait 17 seconds/i,
      },
    ]) {
      observedNotices.length = 0;
      wave1UiFixture.testPushResponseStatus = leakCase.status;
      wave1UiFixture.testPushResponseHeaders = leakCase.headers;
      wave1UiFixture.testPushResponseBody = leakCase.body;
      await act(async () => {
        testBtn.click();
      });
      await flush();
      assert.equal(observedNotices[0]?.error, true);
      assert.match(observedNotices[0]?.message || '', leakCase.expectRegex);
      for (const secret of [
        'leak409-bearer',
        'leak409-tok',
        'leak429-bearer',
        'leak429-cred',
        'abcdef1234567890',
        '1234567890abcdef',
        'secret-host.example',
      ]) {
        assert.equal(
          (observedNotices[0]?.message || '').includes(secret),
          false,
          `B1 (S2-4): HTTP ${leakCase.status} notice must NEVER leak raw server string: ${secret}`
        );
      }
    }
    wave1UiFixture.testPushResponseStatus = 200;
    wave1UiFixture.testPushResponseHeaders = {};
    wave1UiFixture.testPushResponseBody = {
      status: 'sent',
      results: [{ ok: true, delivery: 'cloud', status_code: 200, selected_token_count: 1 }],
    };

    // 9. B2 (S7-10, S54-55): Send test notification MUST stop with ZERO POSTs whenever either
    //    status lookup omits ID, returns revoked/not-paired, or throws!
    const validStatusObj = {
      status: 'registered',
      installation_id: WAVE1_INST_ID,
      token_hash_prefix: '01234567',
      topic: WAVE1_BUNDLE_ID,
      environment: 'production',
    };
    for (const seq of [
      [validStatusObj, { status: 'registered' }],
      [validStatusObj, { status: 'pairing_required', reason: 'host_pairing_revoked', installation_id: WAVE1_INST_ID }],
      [validStatusObj, new Error('native status boom')],
      [{ status: 'pairing_required', reason: 'host_not_paired' }, validStatusObj],
      [
        { status: 'pairing_required', reason: 'host_pairing_revoked', installation_id: WAVE1_INST_ID },
        { status: 'pairing_required', reason: 'host_pairing_revoked', installation_id: WAVE1_INST_ID },
      ],
      [
        { status: 'pairing_required', reason: 'host_not_paired', installation_id: WAVE1_INST_ID },
        { status: 'pairing_required', reason: 'host_not_paired', installation_id: WAVE1_INST_ID },
      ],
    ]) {
      const postsBefore = wave1UiFixture.testPushPosts;
      wave1UiFixture.nativePushStatusQueue = [...seq];
      observedNotices.length = 0;
      await act(async () => {
        testBtn.click();
      });
      await flush();
      assert.equal(
        wave1UiFixture.testPushPosts,
        postsBefore,
        'B2 (S7-10/54-55): Send test notification must send ZERO POSTs on unverified/ineligible/failed status'
      );
      assert.equal(observedNotices[0]?.error, true);
    }
    wave1UiFixture.nativePushStatusQueue = [];

    // 10. B4 (S27): Hold final GET /devices/push/targets during Re-check, sign out & sign back in
    //     on the same mounted component, release stale reply -> ZERO stale success notice!
    let releaseStaleTargets!: () => void;
    wave1UiFixture.pushTargetsGate = () =>
      new Promise<void>((resolve) => {
        releaseStaleTargets = resolve;
      });
    observedNotices.length = 0;
    await act(async () => {
      recheckBtn.click();
    });
    await flush(3);
    setOysterunHostSignedIn(false);
    setOysterunHostSignedIn(true);
    releaseStaleTargets();
    wave1UiFixture.pushTargetsGate = null;
    await flush();
    assert.equal(
      observedNotices.length,
      0,
      'B4 (S27): stale Re-check targets response after logout+re-login must emit ZERO notices'
    );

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
