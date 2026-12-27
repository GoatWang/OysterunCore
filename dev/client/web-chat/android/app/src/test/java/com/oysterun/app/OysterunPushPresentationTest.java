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
            "com.oysterun.phone.beta",
            OysterunPushPresentation.PLAY_INTEGRITY_PURPOSE_REGISTER
        );
        // Verified against Python:
        // hashlib.sha256(b'{"challenge":"nonce-xyz","challenge_id":"ch-123","cloud_stage":"prod","package_name":"com.oysterun.phone.beta","purpose":"app_installation_register","v":"oysterun-play-integrity-v1"}').hexdigest()
        assertEquals(64, hash.length());
        assertEquals(
            "fe7d9469a1d26653f7ba775e8799ec3967952d91ce8885c108ec19c033d131f0",
            hash
        );
    }
}
