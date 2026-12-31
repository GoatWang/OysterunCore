package com.oysterun.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import org.junit.After;
import org.junit.Test;

public class OysterunPushPresentationTest {

    @After
    public void tearDown() {
        OysterunPushPresentation.resetForegroundStateForTesting();
    }

    @Test
    public void sameHostSameSessionForegroundWithSoundPlaysSoundOnlyWithoutBanner() {
        OysterunPushPresentation.ForegroundState state = new OysterunPushPresentation.ForegroundState(
            true,
            "https://my-host.tunnel.oysterun.com/app/sessions/sess-42/chat?focus=1",
            "host-1"
        );
        OysterunPushPresentation.IncomingMessage msg = new OysterunPushPresentation.IncomingMessage(
            "m-1",
            "Assistant replied",
            "Done",
            "host-1",
            "sess-42",
            "/app/sessions/sess-42/chat",
            "message.assistant",
            true,
            Collections.emptyMap()
        );

        OysterunPushPresentation.Decision decision = OysterunPushPresentation.decide(state, msg);
        assertEquals(OysterunPushPresentation.Action.PLAY_SOUND_ONLY, decision.action);
        assertFalse(decision.postNotification);
        assertTrue(decision.playNotificationSound);
        assertEquals(OysterunPushPresentation.CHANNEL_SOUND, decision.channelId);
    }

    @Test
    public void sameHostSameSessionForegroundSoundOffSuppressesSilently() {
        OysterunPushPresentation.ForegroundState state = new OysterunPushPresentation.ForegroundState(
            true,
            "https://my-host.tunnel.oysterun.com/app/sessions/sess-42/chat",
            "host-1"
        );
        OysterunPushPresentation.IncomingMessage msg = new OysterunPushPresentation.IncomingMessage(
            "m-2",
            "Assistant replied",
            "Quiet",
            "host-1",
            "sess-42",
            "/app/sessions/sess-42/chat",
            "message.assistant",
            false,
            Collections.emptyMap()
        );

        OysterunPushPresentation.Decision decision = OysterunPushPresentation.decide(state, msg);
        assertEquals(OysterunPushPresentation.Action.SUPPRESS_SILENT, decision.action);
        assertFalse(decision.postNotification);
        assertFalse(decision.playNotificationSound);
        assertEquals(OysterunPushPresentation.CHANNEL_SILENT, decision.channelId);
    }

    @Test
    public void otherSessionForegroundShowsSingleBannerOnExpectedChannel() {
        OysterunPushPresentation.ForegroundState state = new OysterunPushPresentation.ForegroundState(
            true,
            "https://my-host.tunnel.oysterun.com/app/sessions/sess-42/chat",
            "host-1"
        );
        OysterunPushPresentation.IncomingMessage soundOn = new OysterunPushPresentation.IncomingMessage(
            "m-3",
            "Other Session",
            "Reply",
            "host-1",
            "sess-99",
            "/app/sessions/sess-99/chat",
            "message.assistant",
            true,
            Collections.emptyMap()
        );
        OysterunPushPresentation.Decision dOn = OysterunPushPresentation.decide(state, soundOn);
        assertEquals(OysterunPushPresentation.Action.SHOW_BANNER_SOUND, dOn.action);
        assertTrue(dOn.postNotification);
        assertEquals(OysterunPushPresentation.CHANNEL_SOUND, dOn.channelId);

        OysterunPushPresentation.IncomingMessage soundOff = new OysterunPushPresentation.IncomingMessage(
            "m-4",
            "Other Session",
            "Reply",
            "host-1",
            "sess-99",
            "/app/sessions/sess-99/chat",
            "message.assistant",
            false,
            Collections.emptyMap()
        );
        OysterunPushPresentation.Decision dOff = OysterunPushPresentation.decide(state, soundOff);
        assertEquals(OysterunPushPresentation.Action.SHOW_BANNER_SILENT, dOff.action);
        assertTrue(dOff.postNotification);
        assertEquals(OysterunPushPresentation.CHANNEL_SILENT, dOff.channelId);
    }

    @Test
    public void otherHostSameSessionIdStillShowsBanner() {
        OysterunPushPresentation.ForegroundState state = new OysterunPushPresentation.ForegroundState(
            true,
            "https://host-a.tunnel.oysterun.com/app/sessions/sess-42/chat",
            "host-a"
        );
        OysterunPushPresentation.IncomingMessage msg = new OysterunPushPresentation.IncomingMessage(
            "m-5",
            "Host B",
            "Reply",
            "host-b",
            "sess-42",
            "/app/sessions/sess-42/chat",
            "message.assistant",
            true,
            Collections.emptyMap()
        );

        OysterunPushPresentation.Decision decision = OysterunPushPresentation.decide(state, msg);
        assertEquals(OysterunPushPresentation.Action.SHOW_BANNER_SOUND, decision.action);
        assertTrue(decision.postNotification);
    }

    @Test
    public void mailAgentAndTestNotificationsAlwaysShowBannerInForeground() {
        OysterunPushPresentation.ForegroundState state = new OysterunPushPresentation.ForegroundState(
            true,
            "https://my-host.tunnel.oysterun.com/app/sessions/sess-42/chat",
            "host-1"
        );
        String[] types = { "mail", "agent", "test" };
        for (String semanticType : types) {
            OysterunPushPresentation.IncomingMessage msg = new OysterunPushPresentation.IncomingMessage(
                "m-" + semanticType,
                "Alert",
                "Body",
                "host-1",
                "sess-42",
                "/app",
                semanticType,
                true,
                Collections.emptyMap()
            );
            OysterunPushPresentation.Decision decision = OysterunPushPresentation.decide(state, msg);
            assertEquals(OysterunPushPresentation.Action.SHOW_BANNER_SOUND, decision.action);
            assertTrue(decision.postNotification);
        }
    }

    @Test
    public void unfocusedWindowShowsBannerEvenForSameSession() {
        OysterunPushPresentation.ForegroundState state = new OysterunPushPresentation.ForegroundState(
            false,
            "https://my-host.tunnel.oysterun.com/app/sessions/sess-42/chat",
            "host-1"
        );
        OysterunPushPresentation.IncomingMessage msg = new OysterunPushPresentation.IncomingMessage(
            "m-6",
            "Background",
            "Reply",
            "host-1",
            "sess-42",
            "/app/sessions/sess-42/chat",
            "message.assistant",
            true,
            Collections.emptyMap()
        );
        OysterunPushPresentation.Decision decision = OysterunPushPresentation.decide(state, msg);
        assertEquals(OysterunPushPresentation.Action.SHOW_BANNER_SOUND, decision.action);
        assertTrue(decision.postNotification);
    }

    @Test
    public void resolveSoundEnabledAndExtractChatSessionIdWorkDeterministically() {
        Map<String, String> offMap = new HashMap<>();
        offMap.put("sound_enabled", "false");
        assertFalse(OysterunPushPresentation.resolveSoundEnabled(offMap));

        Map<String, String> onMap = new HashMap<>();
        onMap.put("sound_enabled", "true");
        assertTrue(OysterunPushPresentation.resolveSoundEnabled(onMap));
        assertTrue(OysterunPushPresentation.resolveSoundEnabled(Collections.emptyMap()));

        assertEquals(
            "team-manager-1",
            OysterunPushPresentation.extractChatSessionId("https://h.example/app/sessions/team-manager-1/chat?focus=abc#top")
        );
        assertEquals("", OysterunPushPresentation.extractChatSessionId("https://h.example/app/mail/123"));
    }

    @Test
    public void playIntegrityRequestHashMatchesCanonicalPythonSha256() {
        String hash = OysterunPushPresentation.computePlayIntegrityRequestHash(
            "ch-123",
            "nonce-xyz",
            "prod",
            "com.example.oysteruncore.dev",
            OysterunPushPresentation.PLAY_INTEGRITY_PURPOSE_REGISTER
        );
        // Verified against Python canonical JSON SHA-256 for placeholder package com.example.oysteruncore.dev
        assertEquals(64, hash.length());
        assertEquals(
            "3e47ce4e0af1029fde7c9c5935549bce30015d303b2326e5daefc7508abeb0f1",
            hash
        );
    }

    @Test
    public void spaRouteSyncFlipsPresentationAndHostTransitionClearsObsoleteContext() {
        OysterunPushPresentation.updateWindowFocus(true);
        OysterunPushPresentation.updateActiveHostContext(
            "host-1",
            "https://my-host.tunnel.oysterun.com/app/sessions/sess-a/chat"
        );

        OysterunPushPresentation.IncomingMessage msgA = new OysterunPushPresentation.IncomingMessage(
            "m-a",
            "Session A",
            "Reply A",
            "host-1",
            "sess-a",
            "/app/sessions/sess-a/chat",
            "message.assistant",
            true,
            Collections.emptyMap()
        );
        OysterunPushPresentation.IncomingMessage msgB = new OysterunPushPresentation.IncomingMessage(
            "m-b",
            "Session B",
            "Reply B",
            "host-1",
            "sess-b",
            "/app/sessions/sess-b/chat",
            "message.assistant",
            true,
            Collections.emptyMap()
        );

        // Initially on Session A: A plays sound only, B shows banner.
        assertEquals(
            OysterunPushPresentation.Action.PLAY_SOUND_ONLY,
            OysterunPushPresentation.decide(OysterunPushPresentation.getForegroundState(), msgA).action
        );
        assertEquals(
            OysterunPushPresentation.Action.SHOW_BANNER_SOUND,
            OysterunPushPresentation.decide(OysterunPushPresentation.getForegroundState(), msgB).action
        );

        // Same-document SPA navigation from Session A -> Session B updates currentUrl while preserving host-1.
        OysterunPushPresentation.updateCurrentUrl("https://my-host.tunnel.oysterun.com/app/sessions/sess-b/chat");
        assertEquals("host-1", OysterunPushPresentation.getForegroundState().verifiedHostId);
        assertEquals(
            OysterunPushPresentation.Action.SHOW_BANNER_SOUND,
            OysterunPushPresentation.decide(OysterunPushPresentation.getForegroundState(), msgA).action
        );
        assertEquals(
            OysterunPushPresentation.Action.PLAY_SOUND_ONLY,
            OysterunPushPresentation.decide(OysterunPushPresentation.getForegroundState(), msgB).action
        );

        // Host switch / logout / return to start screen clears obsolete verifiedHostId.
        OysterunPushPresentation.updateActiveHostContext("", "https://localhost/index.html");
        assertEquals("", OysterunPushPresentation.getForegroundState().verifiedHostId);
        assertEquals(
            OysterunPushPresentation.Action.SHOW_BANNER_SOUND,
            OysterunPushPresentation.decide(OysterunPushPresentation.getForegroundState(), msgB).action
        );
    }

    @Test
    public void notificationTapValidatorEnforcesP903ContractAndRejectsAllInvalidRoutes() {
        String liveEpoch = "ep_2b59d23531cf8c5b0ad354d5";
        String staleEpoch = "ep_000000000000000000000001";
        Map<String, String> valid = new HashMap<>();
        valid.put("oysterun_host_id", "host-p903-live");
        valid.put("cloud_stage", "dev");
        valid.put("registration_epoch", liveEpoch);
        valid.put("oysterun_route", "/app/sessions/session-j/chat?tab=main");
        OysterunPushPresentation.ValidatedNotificationTap ok =
            OysterunPushPresentation.validateNotificationTap(valid, "dev", liveEpoch);
        assertTrue(ok != null);
        assertEquals("host-p903-live", ok.hostId);
        assertEquals("dev", ok.cloudStage);
        assertEquals(liveEpoch, ok.registrationEpoch);
        assertEquals("/app/sessions/session-j/chat?tab=main", ok.route);

        // No expected epoch yet still validates opaque ep_<hex> string.
        assertTrue(OysterunPushPresentation.validateNotificationTap(valid, "dev", null) != null);

        // Cross-stage, mismatched/stale registration_epoch, oversized epoch, and missing epoch when known must fail closed.
        assertEquals(null, OysterunPushPresentation.validateNotificationTap(valid, "prod", liveEpoch));
        assertEquals(null, OysterunPushPresentation.validateNotificationTap(valid, "dev", staleEpoch));

        Map<String, String> missingEpoch = new HashMap<>(valid);
        missingEpoch.remove("registration_epoch");
        assertEquals(null, OysterunPushPresentation.validateNotificationTap(missingEpoch, "dev", liveEpoch));

        Map<String, String> oversizedEpoch = new HashMap<>(valid);
        oversizedEpoch.put("registration_epoch", "e".repeat(65));
        assertEquals(null, OysterunPushPresentation.validateNotificationTap(oversizedEpoch, "dev", null));

        // Missing oysterun_host_id must abort (never fall back to recent/first Host).
        Map<String, String> missingHost = new HashMap<>(valid);
        missingHost.remove("oysterun_host_id");
        assertEquals(null, OysterunPushPresentation.validateNotificationTap(missingHost, "dev", liveEpoch));

        // All 6 invalid_tap_routes from P903 contract.json must fail closed.
        String[] invalidRoutes = {
            "https://evil.example/app",
            "//evil.example/app",
            "/app/../etc/passwd",
            "/app\\evil",
            "/evil",
            "/app/sessions/1\nLocation: evil",
        };
        for (String badRoute : invalidRoutes) {
            Map<String, String> bad = new HashMap<>(valid);
            bad.put("oysterun_route", badRoute);
            assertEquals(
                "Route must be rejected: " + badRoute,
                null,
                OysterunPushPresentation.validateNotificationTap(bad, "dev", liveEpoch)
            );
        }
    }

    @Test
    public void bridgeGatePolicyEnforcesOriginHostBindingAndCredentialIsolation() {
        String startScreen = "https://localhost";
        String workOrigin = "https://work.tunnel.oysterun.com";
        String homeOrigin = "https://home.tunnel.oysterun.com";
        java.util.Set<String> connected = new java.util.HashSet<>(java.util.Arrays.asList(workOrigin, homeOrigin));
        Map<String, String> hostMap = new HashMap<>();
        hostMap.put(workOrigin, "host-work");
        hostMap.put(homeOrigin, "host-home");

        // Start screen may call all plugins.
        assertTrue(
            OysterunPushPresentation.isPluginCallAllowed(
                startScreen, true, "OysterunAppHosts", "allow", workOrigin, "host-work", startScreen, connected, hostMap
            )
        );
        assertTrue(
            OysterunPushPresentation.isPluginCallAllowed(
                startScreen, true, "OysterunAndroidPush", "pairHostPush", "", "host-work", startScreen, connected, hostMap
            )
        );

        // Connected Host may sign/check ONLY its OWN bound hostId via OysterunDeviceKey; foreign hostId & deleteHostKey refused.
        assertTrue(
            OysterunPushPresentation.isPluginCallAllowed(
                workOrigin, true, "OysterunDeviceKey", "signPayload", "", "host-work", startScreen, connected, hostMap
            )
        );
        assertFalse(
            OysterunPushPresentation.isPluginCallAllowed(
                workOrigin, true, "OysterunDeviceKey", "signPayload", "", "host-home", startScreen, connected, hostMap
            )
        );
        assertFalse(
            OysterunPushPresentation.isPluginCallAllowed(
                workOrigin, true, "OysterunDeviceKey", "deleteHostKey", "", "host-work", startScreen, connected, hostMap
            )
        );

        // P903-I4 Native Credential Isolation: Host web origin DENIED loadIdentity/saveIdentity/clearIdentity/pairHostPush.
        for (String deniedMethod : new String[] { "loadIdentity", "saveIdentity", "clearIdentity", "pairHostPush", "requestIntegrityToken" }) {
            assertFalse(
                "Host must be denied " + deniedMethod,
                OysterunPushPresentation.isPluginCallAllowed(
                    workOrigin, true, "OysterunAndroidPush", deniedMethod, "", "host-work", startScreen, connected, hostMap
                )
            );
        }

        // Host-scoped push methods allowed ONLY for own bound hostId, refused for foreign hostId.
        for (String scopedMethod : new String[] { "getPushStatus", "syncTrustedHostPushMetadata" }) {
            assertTrue(
                OysterunPushPresentation.isPluginCallAllowed(
                    workOrigin, true, "OysterunAndroidPush", scopedMethod, "", "host-work", startScreen, connected, hostMap
                )
            );
            assertFalse(
                OysterunPushPresentation.isPluginCallAllowed(
                    workOrigin, true, "OysterunAndroidPush", scopedMethod, "", "host-home", startScreen, connected, hostMap
                )
            );
        }

        // Subframe calls always refused.
        assertFalse(
            OysterunPushPresentation.isPluginCallAllowed(
                workOrigin, false, "OysterunDeviceKey", "signPayload", "", "host-work", startScreen, connected, hostMap
            )
        );
    }

    @Test
    public void nativeTapDecisionEnforcesWarmCacheStageEpochAndColdCacheVerificationFlag() {
        String liveEpoch = "ep_591d81633165c1503fe9da1c";
        Map<String, String> devPayload = new HashMap<>();
        devPayload.put("oysterun_host_id", "host-home-1");
        devPayload.put("cloud_stage", "dev");
        devPayload.put("registration_epoch", liveEpoch);
        devPayload.put("oysterun_route", "/app/sessions/s-1/chat");

        // 1. J01b: Warm cache exact match -> accepted, AND STILL requiresMetadataVerification=true
        // so downstream performs live GET /auth/login-options?refresh_push_metadata=1 before Q8/navigation!
        OysterunPushPresentation.NativeTapDecision warmOk =
            OysterunPushPresentation.evaluateNativeNotificationTap(devPayload, "dev", liveEpoch);
        assertTrue(warmOk.accepted);
        assertTrue(warmOk.requiresMetadataVerification);
        assertEquals(liveEpoch, warmOk.validated.registrationEpoch);

        // 2. Warm cache wrong stage (beta tap for dev Host) -> REJECTED immediately
        Map<String, String> betaPayload = new HashMap<>(devPayload);
        betaPayload.put("cloud_stage", "beta");
        OysterunPushPresentation.NativeTapDecision wrongStage =
            OysterunPushPresentation.evaluateNativeNotificationTap(betaPayload, "dev", liveEpoch);
        assertFalse(wrongStage.accepted);
        assertEquals("cloud_stage_mismatch", wrongStage.rejectionReason);

        // 3. Warm cache stale epoch -> REJECTED immediately
        Map<String, String> stalePayload = new HashMap<>(devPayload);
        stalePayload.put("registration_epoch", "ep_000000000000000000000001");
        OysterunPushPresentation.NativeTapDecision staleEpoch =
            OysterunPushPresentation.evaluateNativeNotificationTap(stalePayload, "dev", liveEpoch);
        assertFalse(staleEpoch.accepted);
        assertEquals("stale_registration_epoch", staleEpoch.rejectionReason);

        // 4. Missing epoch -> REJECTED even on cold cache
        Map<String, String> missingEpochPayload = new HashMap<>(devPayload);
        missingEpochPayload.remove("registration_epoch");
        OysterunPushPresentation.NativeTapDecision missingEpoch =
            OysterunPushPresentation.evaluateNativeNotificationTap(missingEpochPayload, null, null);
        assertFalse(missingEpoch.accepted);
        assertEquals("missing_registration_epoch", missingEpoch.rejectionReason);

        // 5. Cold cache (knownStage/knownEpoch null) with valid payload -> accepted ONLY with requiresMetadataVerification=true
        OysterunPushPresentation.NativeTapDecision coldCheck =
            OysterunPushPresentation.evaluateNativeNotificationTap(devPayload, null, null);
        assertTrue(coldCheck.accepted);
        assertTrue(coldCheck.requiresMetadataVerification);
    }
}
