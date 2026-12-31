package com.oysterun.app;

import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Collections;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;

/**
 * P871-B: Thread-safe foreground state snapshot, presentation decision engine, and
 * canonical Play Integrity requestHash builder (pure Java for deterministic JVM tests).
 *
 * Contract:
 * - MainActivity & OysterunAndroidPushPlugin update ForegroundState on the main/bridge thread.
 * - OysterunMessagingService reads ForegroundState safely from FCM's background thread
 *   without ever calling WebView.getUrl() off the main thread.
 */
public final class OysterunPushPresentation {

    public static final String CHANNEL_SOUND = "oysterun_alerts_sound";
    public static final String CHANNEL_SILENT = "oysterun_alerts_silent";
    public static final String PLAY_INTEGRITY_REQUEST_HASH_VERSION = "oysterun-play-integrity-v1";
    public static final String PLAY_INTEGRITY_PURPOSE_REGISTER = "app_installation_register";

    public enum Action {
        SHOW_BANNER_SOUND,
        SHOW_BANNER_SILENT,
        PLAY_SOUND_ONLY,
        SUPPRESS_SILENT,
    }

    public static final class ForegroundState {

        public final boolean windowFocused;
        public final String currentUrl;
        public final String verifiedHostId;

        public ForegroundState(boolean windowFocused, String currentUrl, String verifiedHostId) {
            this.windowFocused = windowFocused;
            this.currentUrl = currentUrl == null ? "" : currentUrl.trim();
            this.verifiedHostId = verifiedHostId == null ? "" : verifiedHostId.trim();
        }
    }

    public static final class IncomingMessage {

        public final String messageId;
        public final String title;
        public final String body;
        public final String hostId;
        public final String sessionId;
        public final String route;
        public final String semanticType;
        public final boolean soundEnabled;
        public final Map<String, String> data;

        public IncomingMessage(
            String messageId,
            String title,
            String body,
            String hostId,
            String sessionId,
            String route,
            String semanticType,
            boolean soundEnabled,
            Map<String, String> data
        ) {
            this.messageId = messageId == null ? "" : messageId.trim();
            this.title = title == null ? "" : title;
            this.body = body == null ? "" : body;
            this.hostId = hostId == null ? "" : hostId.trim();
            this.sessionId = sessionId == null ? "" : sessionId.trim();
            this.route = route == null ? "" : route.trim();
            this.semanticType = semanticType == null ? "" : semanticType.trim();
            this.soundEnabled = soundEnabled;
            this.data = data == null ? Collections.emptyMap() : Collections.unmodifiableMap(data);
        }
    }

    public static final class Decision {

        public final Action action;
        public final String channelId;
        public final boolean postNotification;
        public final boolean playNotificationSound;

        public Decision(Action action, String channelId, boolean postNotification, boolean playNotificationSound) {
            this.action = action;
            this.channelId = channelId;
            this.postNotification = postNotification;
            this.playNotificationSound = playNotificationSound;
        }
    }

    private static final AtomicReference<ForegroundState> FOREGROUND_STATE = new AtomicReference<>(
        new ForegroundState(false, "", "")
    );

    private OysterunPushPresentation() {}

    public static ForegroundState getForegroundState() {
        return FOREGROUND_STATE.get();
    }

    public static void updateWindowFocus(boolean focused) {
        FOREGROUND_STATE.updateAndGet((prev) -> new ForegroundState(focused, prev.currentUrl, prev.verifiedHostId));
    }

    public static void updateCurrentUrl(String url) {
        String safeUrl = url == null ? "" : url.trim();
        FOREGROUND_STATE.updateAndGet((prev) -> new ForegroundState(prev.windowFocused, safeUrl, prev.verifiedHostId));
    }

    public static void updateActiveHostContext(String verifiedHostId, String currentUrl) {
        String safeHost = verifiedHostId == null ? "" : verifiedHostId.trim();
        String safeUrl = currentUrl == null ? "" : currentUrl.trim();
        FOREGROUND_STATE.updateAndGet((prev) ->
            new ForegroundState(
                prev.windowFocused,
                safeUrl.isEmpty() ? prev.currentUrl : safeUrl,
                safeHost
            )
        );
    }

    public static void resetForegroundStateForTesting() {
        FOREGROUND_STATE.set(new ForegroundState(false, "", ""));
    }

    public static boolean resolveSoundEnabled(Map<String, String> data) {
        if (data == null) return true;
        String raw = data.get("sound_enabled");
        if (raw == null) return true;
        String cleaned = raw.trim().toLowerCase(Locale.ROOT);
        return !("false".equals(cleaned) || "0".equals(cleaned) || "off".equals(cleaned));
    }

    public static String firstNonEmpty(Map<String, String> data, String... keys) {
        if (data == null) return "";
        for (String key : keys) {
            String value = data.get(key);
            if (value != null && !value.trim().isEmpty()) {
                return value.trim();
            }
        }
        return "";
    }

    /**
     * Extracts the sessionId from `/app/sessions/<sessionId>/chat` (full URL or path).
     */
    public static String extractChatSessionId(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return "";
        String path = rawUrl.trim();
        try {
            if (path.contains("://")) {
                URI parsed = URI.create(path);
                path = parsed.getRawPath();
            } else {
                int queryIdx = path.indexOf('?');
                if (queryIdx >= 0) path = path.substring(0, queryIdx);
                int hashIdx = path.indexOf('#');
                if (hashIdx >= 0) path = path.substring(0, hashIdx);
            }
        } catch (IllegalArgumentException ignored) {
            return "";
        }
        if (path == null) return "";
        String prefix = "/app/sessions/";
        if (!path.startsWith(prefix)) return "";
        String remainder = path.substring(prefix.length());
        while (remainder.endsWith("/")) {
            remainder = remainder.substring(0, remainder.length() - 1);
        }
        if (!remainder.endsWith("/chat")) return "";
        String rawSessionId = remainder.substring(0, remainder.length() - "/chat".length());
        if (rawSessionId.isEmpty() || rawSessionId.contains("/")) return "";
        try {
            return URLDecoder.decode(rawSessionId, StandardCharsets.UTF_8.name()).trim();
        } catch (Exception ignored) {
            return rawSessionId.trim();
        }
    }

    private static boolean isSessionReplyEvent(IncomingMessage message) {
        String type = message.semanticType.toLowerCase(Locale.ROOT);
        if ("mail".equals(type) || type.startsWith("mail.") || "agent".equals(type) || type.startsWith("agent.") || "test".equals(type) || "cli_notification".equals(type)) {
            return false;
        }
        if (!message.route.isEmpty()) {
            String routeSessionId = extractChatSessionId(message.route);
            if (!routeSessionId.isEmpty()) {
                return true;
            }
        }
        return "message.assistant".equals(type) || "control.request".equals(type) || "runtime.error".equals(type) || "session.exit".equals(type);
    }

    /**
     * Decides exact Android foreground/background presentation per Proposal §3.B:
     * - Same Host + Same visible & focused Session chat reply:
     *   NO notificationManager.notify(); play single system notification sound if soundEnabled, else silent.
     * - Other Host / other Session / Mail / Agent / Test / background / unfocused:
     *   Post single notification on oysterun_alerts_sound (soundEnabled=true) or oysterun_alerts_silent (soundEnabled=false).
     */
    public static Decision decide(ForegroundState state, IncomingMessage message) {
        ForegroundState safeState = state == null ? new ForegroundState(false, "", "") : state;
        boolean sameHost =
            !safeState.verifiedHostId.isEmpty() &&
            !message.hostId.isEmpty() &&
            safeState.verifiedHostId.equals(message.hostId);
        String activeSessionId = extractChatSessionId(safeState.currentUrl);
        String targetSessionId = !message.sessionId.isEmpty()
            ? message.sessionId
            : extractChatSessionId(message.route);
        boolean viewingSameSession =
            safeState.windowFocused &&
            sameHost &&
            !activeSessionId.isEmpty() &&
            !targetSessionId.isEmpty() &&
            activeSessionId.equals(targetSessionId) &&
            isSessionReplyEvent(message);

        if (viewingSameSession) {
            if (message.soundEnabled) {
                return new Decision(Action.PLAY_SOUND_ONLY, CHANNEL_SOUND, false, true);
            }
            return new Decision(Action.SUPPRESS_SILENT, CHANNEL_SILENT, false, false);
        }

        if (message.soundEnabled) {
            return new Decision(Action.SHOW_BANNER_SOUND, CHANNEL_SOUND, true, false);
        }
        return new Decision(Action.SHOW_BANNER_SILENT, CHANNEL_SILENT, true, false);
    }

    /**
     * Computes exact canonical SHA-256 hex matching Cloud play_integrity.compute_play_integrity_request_hash().
     */
    public static String computePlayIntegrityRequestHash(
        String challengeId,
        String challenge,
        String cloudStage,
        String packageName,
        String purpose
    ) {
        String resolvedPurpose = (purpose == null || purpose.trim().isEmpty())
            ? PLAY_INTEGRITY_PURPOSE_REGISTER
            : purpose.trim();
        String canonicalJson =
            "{\"challenge\":" + jsonString(challenge) +
            ",\"challenge_id\":" + jsonString(challengeId) +
            ",\"cloud_stage\":" + jsonString(cloudStage) +
            ",\"package_name\":" + jsonString(packageName) +
            ",\"purpose\":" + jsonString(resolvedPurpose) +
            ",\"v\":" + jsonString(PLAY_INTEGRITY_REQUEST_HASH_VERSION) +
            "}";
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(canonicalJson.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                hex.append(Character.forDigit((b >> 4) & 0xF, 16));
                hex.append(Character.forDigit(b & 0xF, 16));
            }
            return hex.toString();
        } catch (NoSuchAlgorithmException err) {
            throw new IllegalStateException("SHA-256 unavailable", err);
        }
    }

    private static String jsonString(String value) {
        String safe = value == null ? "" : value;
        StringBuilder out = new StringBuilder(safe.length() + 2);
        out.append('"');
        for (int i = 0; i < safe.length(); i++) {
            char ch = safe.charAt(i);
            switch (ch) {
                case '"':
                    out.append("\\\"");
                    break;
                case '\\':
                    out.append("\\\\");
                    break;
                case '\b':
                    out.append("\\b");
                    break;
                case '\f':
                    out.append("\\f");
                    break;
                case '\n':
                    out.append("\\n");
                    break;
                case '\r':
                    out.append("\\r");
                    break;
                case '\t':
                    out.append("\\t");
                    break;
                default:
                    if (ch < 0x20 || ch > 0x7e) {
                        out.append(String.format(Locale.ROOT, "\\u%04x", (int) ch));
                    } else {
                        out.append(ch);
                    }
                    break;
            }
        }
        out.append('"');
        return out.toString();
    }

    // ── P903-I4 / N04: Strict Notification Tap Validation & Bridge Gate Policy ──

    private static final java.util.regex.Pattern HOST_ID_PATTERN =
        java.util.regex.Pattern.compile("^[A-Za-z0-9_-]{1,128}$");
    private static final java.util.regex.Pattern RELATIVE_APP_ROUTE_PATTERN =
        java.util.regex.Pattern.compile(
            "^/app(?:/[A-Za-z0-9._~:@!$&'()*+,;=-]+)*(?:\\?[A-Za-z0-9._~:@!$&'()*+,;=/?%-]*)?$"
        );

    private static final java.util.Set<String> ISOLATED_CREDENTIAL_DENIED_HOST_METHODS =
        Collections.unmodifiableSet(
            new java.util.HashSet<>(
                java.util.Arrays.asList(
                    "loadIdentity",
                    "saveIdentity",
                    "clearIdentity",
                    "pairHostPush",
                    "attest",
                    "requestIntegrityToken"
                )
            )
        );
    private static final java.util.Set<String> HOST_SCOPED_PUSH_METHODS =
        Collections.unmodifiableSet(
            new java.util.HashSet<>(
                java.util.Arrays.asList(
                    "getPushStatus",
                    "registerPushToken",
                    "issueHostScopedPushProof",
                    "syncTrustedHostPushMetadata"
                )
            )
        );
    private static final java.util.Set<String> HOST_ALLOWED_DEVICE_KEY_METHODS =
        Collections.unmodifiableSet(
            new java.util.HashSet<>(
                java.util.Arrays.asList(
                    "isHardwareKeySupported",
                    "hasHostKey",
                    "signPayload",
                    "setHostCredentialId"
                )
            )
        );

    public static final class ValidatedNotificationTap {

        public final String hostId;
        public final String cloudStage;
        public final String registrationEpoch;
        public final String route;

        public ValidatedNotificationTap(
            String hostId,
            String cloudStage,
            String registrationEpoch,
            String route
        ) {
            this.hostId = hostId;
            this.cloudStage = cloudStage;
            this.registrationEpoch = registrationEpoch;
            this.route = route;
        }
    }

    private static final java.util.regex.Pattern REGISTRATION_EPOCH_PATTERN =
        java.util.regex.Pattern.compile("^[^\\s\\x00-\\x1F\\x7F]{1,64}$");

    public static boolean isValidRegistrationEpoch(String value) {
        if (value == null || value.isEmpty() || value.length() > 64) return false;
        return REGISTRATION_EPOCH_PATTERN.matcher(value).matches();
    }

    public static boolean isValidRelativeAppRoute(String route) {
        if (route == null || route.isEmpty()) return false;
        if (
            route.contains("://") ||
            route.startsWith("//") ||
            route.contains("..") ||
            route.contains("\\") ||
            route.contains("\n") ||
            route.contains("\r")
        ) {
            return false;
        }
        return RELATIVE_APP_ROUTE_PATTERN.matcher(route).matches();
    }

    public static ValidatedNotificationTap validateNotificationTap(
        Map<String, String> data,
        String expectedCloudStage,
        String expectedRegistrationEpoch
    ) {
        if (data == null) return null;
        String hostId = data.get("oysterun_host_id");
        if (hostId == null) return null;
        hostId = hostId.trim();
        if (hostId.isEmpty() || !HOST_ID_PATTERN.matcher(hostId).matches()) {
            return null;
        }

        String rawStage = data.get("cloud_stage");
        if (rawStage == null) return null;
        String cloudStage = rawStage.trim().toLowerCase(Locale.ROOT);
        if (!("prod".equals(cloudStage) || "beta".equals(cloudStage) || "dev".equals(cloudStage))) {
            return null;
        }
        if (expectedCloudStage != null && !expectedCloudStage.trim().isEmpty()) {
            if (!cloudStage.equals(expectedCloudStage.trim().toLowerCase(Locale.ROOT))) {
                return null;
            }
        }

        // P903 contract.json (lines 18-19, 32-41): registration_epoch is an opaque 1..64 char string
        // (e.g. "ep_2b59d23531cf8c5b0ad354d5"), matched by exact string equality.
        String registrationEpoch = null;
        String rawEpoch = data.get("registration_epoch");
        if (rawEpoch != null) {
            String trimmedEpoch = rawEpoch.trim();
            if (!trimmedEpoch.isEmpty()) {
                if (!isValidRegistrationEpoch(trimmedEpoch)) return null;
                registrationEpoch = trimmedEpoch;
            }
        }
        if (expectedRegistrationEpoch != null && !expectedRegistrationEpoch.trim().isEmpty()) {
            String expected = expectedRegistrationEpoch.trim();
            if (registrationEpoch == null || !expected.equals(registrationEpoch)) {
                return null;
            }
        }

        String route = data.get("oysterun_route");
        if (route == null || route.isEmpty()) {
            route = data.get("url");
        }
        if (!isValidRelativeAppRoute(route)) {
            return null;
        }
        return new ValidatedNotificationTap(hostId, cloudStage, registrationEpoch, route);
    }

    public static final class NativeTapDecision {

        public final boolean accepted;
        public final boolean requiresMetadataVerification;
        public final ValidatedNotificationTap validated;
        public final String rejectionReason;

        public NativeTapDecision(
            boolean accepted,
            boolean requiresMetadataVerification,
            ValidatedNotificationTap validated,
            String rejectionReason
        ) {
            this.accepted = accepted;
            this.requiresMetadataVerification = requiresMetadataVerification;
            this.validated = validated;
            this.rejectionReason = rejectionReason;
        }
    }

    /**
     * J01: Evaluate a native notification tap against per-host cached (knownCloudStage, knownRegistrationEpoch).
     * - When warm cache exists (knownStage and/or knownEpoch present), strictly enforces BOTH stage and epoch;
     *   mismatched stage, mismatched epoch, or missing epoch when known -> REJECTED immediately.
     * - When cold cache (missing stage or epoch), requires valid non-empty epoch in payload and marks
     *   requiresMetadataVerification=true so bootstrap/SPA verifies against Host /auth/login-options fail-closed.
     */
    public static NativeTapDecision evaluateNativeNotificationTap(
        Map<String, String> data,
        String knownCloudStage,
        String knownRegistrationEpoch
    ) {
        ValidatedNotificationTap syntax = validateNotificationTap(data, null, null);
        if (syntax == null) {
            return new NativeTapDecision(false, false, null, "invalid_payload");
        }
        if (syntax.registrationEpoch == null || syntax.registrationEpoch.isEmpty()) {
            return new NativeTapDecision(false, false, null, "missing_registration_epoch");
        }
        String normKnownStage = knownCloudStage == null ? "" : knownCloudStage.trim().toLowerCase(Locale.ROOT);
        boolean hasKnownStage =
            "prod".equals(normKnownStage) || "beta".equals(normKnownStage) || "dev".equals(normKnownStage);
        String normKnownEpoch = knownRegistrationEpoch == null ? "" : knownRegistrationEpoch.trim();
        boolean hasKnownEpoch = !normKnownEpoch.isEmpty() && isValidRegistrationEpoch(normKnownEpoch);

        if (hasKnownStage && !normKnownStage.equals(syntax.cloudStage)) {
            return new NativeTapDecision(false, false, null, "cloud_stage_mismatch");
        }
        if (hasKnownEpoch && !normKnownEpoch.equals(syntax.registrationEpoch)) {
            return new NativeTapDecision(false, false, null, "stale_registration_epoch");
        }
        boolean fullyVerifiedLocally = hasKnownStage && hasKnownEpoch;
        return new NativeTapDecision(true, !fullyVerifiedLocally, syntax, null);
    }

    /**
     * P902 / P903-I4: Pure native bridge gate authorization policy (mirror of iOS OysterunBridgeGatePolicy).
     */
    public static boolean isPluginCallAllowed(
        String origin,
        boolean isMainFrame,
        String pluginId,
        String methodName,
        String optionOrigin,
        String optionHostId,
        String startScreenOrigin,
        java.util.Set<String> connectedOrigins,
        Map<String, String> originHostMap
    ) {
        if (!isMainFrame || origin == null || origin.isEmpty()) return false;
        if (origin.equals(startScreenOrigin)) return true;
        if (connectedOrigins == null || !connectedOrigins.contains(origin)) return false;

        String safePlugin = pluginId == null ? "" : pluginId;
        String safeMethod = methodName == null ? "" : methodName;
        String safeOptionOrigin = optionOrigin == null ? "" : optionOrigin;
        String safeOptionHostId = optionHostId == null ? "" : optionHostId.trim();

        if ("OysterunAppHosts".equals(safePlugin)) {
            return false;
        }
        if ("OysterunDashboardAuth".equals(safePlugin)) {
            return origin.equals(safeOptionOrigin);
        }
        if ("OysterunDeviceKey".equals(safePlugin)) {
            if (!HOST_ALLOWED_DEVICE_KEY_METHODS.contains(safeMethod)) {
                return false;
            }
            if ("isHardwareKeySupported".equals(safeMethod)) {
                return true;
            }
            String boundHostId = originHostMap == null ? null : originHostMap.get(origin);
            return boundHostId != null && !boundHostId.isEmpty() && boundHostId.equals(safeOptionHostId);
        }
        if ("OysterunAndroidPush".equals(safePlugin) || "OysterunAppAttest".equals(safePlugin)) {
            if (ISOLATED_CREDENTIAL_DENIED_HOST_METHODS.contains(safeMethod)) {
                return false;
            }
            if (HOST_SCOPED_PUSH_METHODS.contains(safeMethod)) {
                String boundHostId = originHostMap == null ? null : originHostMap.get(origin);
                return boundHostId != null && !boundHostId.isEmpty() && boundHostId.equals(safeOptionHostId);
            }
            return true;
        }
        return true;
    }
}
