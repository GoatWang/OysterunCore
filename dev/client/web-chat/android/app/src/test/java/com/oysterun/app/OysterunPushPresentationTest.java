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
}
