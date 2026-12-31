package com.oysterun.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.os.Message;
import android.util.Log;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.MessageHandler;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Set;
import org.json.JSONException;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    private static final String TAG = "oysterun-app-hosts";
    private static final String HOSTS_PREFS = "oysterun_app_hosts";
    private static final String HOSTS_KEY = "connected_host_origins";
    private static final String ORIGIN_HOST_MAP_KEY = "origin_host_ids_json";
    static final String APP_HOSTS_PLUGIN = "OysterunAppHosts";
    private static final long NEW_WINDOW_LIMIT_MS = 3000;

    private String startScreenOrigin;
    private final Set<String> connectedHostOrigins = new LinkedHashSet<>();
    private final java.util.Map<String, String> originHostMap = new java.util.LinkedHashMap<>();
    private volatile JSONObject pendingNotificationSwitch;
    private String bridgeScript;
    private MessageHandler messageHandler;
    private Field replyProxyField;
    private StartScreenGuard startScreenGuard;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Oysterun's own plugins (the npm plugins register themselves); iOS registers them in MainViewController.
        registerPlugin(OysterunVoiceRecorderPlugin.class);
        registerPlugin(OysterunAppHostsPlugin.class);
        registerPlugin(OysterunDashboardAuthPlugin.class);
        registerPlugin(OysterunDeviceKeyPlugin.class);
        registerPlugin(OysterunDownloadsPlugin.class);
        registerPlugin(OysterunKeyboardPlugin.class);
        registerPlugin(OysterunSystemBrowserPlugin.class);
        registerPlugin(OysterunAndroidPushPlugin.class);
        super.onCreate(savedInstanceState);
        OysterunPushChannels.ensureChannels(this);
        limitBridgeToAppAndConnectedHosts();
        interceptNotificationTapIntent(getIntent(), false);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        if (interceptNotificationTapIntent(intent, true)) {
            setIntent(intent);
            return;
        }
        super.onNewIntent(intent);
    }

    /**
     * P902 Q8 / P903-I4 (N04): Strictly validate notification tap intents BEFORE Capacitor
     * PushNotificationsPlugin forwards them to the active WebView SPA.
     * - Invalid payload (missing oysterun_host_id, cross-stage, stale epoch, bad route) -> abort!
     * - Cross-Host tap while viewing another Host -> keep old Host session alive, save pending
     *   switch payload, and load bootstrap ?notification_switch=<switchId>.
     */
    private boolean interceptNotificationTapIntent(Intent intent, boolean isWarmNewIntent) {
        if (intent == null || intent.getExtras() == null) return false;
        Bundle extras = intent.getExtras();
        boolean looksLikePushTap =
            extras.containsKey("google.message_id") ||
            extras.containsKey("oysterun_host_id") ||
            extras.containsKey("oysterun_route");
        if (!looksLikePushTap) return false;

        java.util.Map<String, String> data = new java.util.LinkedHashMap<>();
        for (String key : extras.keySet()) {
            Object val = extras.get(key);
            if (val != null) data.put(key, String.valueOf(val));
        }

        OysterunPushPresentation.ValidatedNotificationTap syntaxOnly =
            OysterunPushPresentation.validateNotificationTap(data, null, null);
        if (syntaxOnly == null) {
            Log.w(TAG, "aborted invalid notification tap payload");
            stripPushExtras(intent);
            return true;
        }

        OysterunAndroidPushPlugin.KnownHostPushMetadata known =
            OysterunAndroidPushPlugin.getKnownHostPushMetadata(this, syntaxOnly.hostId);
        OysterunPushPresentation.NativeTapDecision decision =
            OysterunPushPresentation.evaluateNativeNotificationTap(
                data,
                known != null ? known.cloudStage : null,
                known != null ? known.registrationEpoch : null
            );
        if (!decision.accepted || decision.validated == null) {
            Log.w(
                TAG,
                "aborted notification tap (" +
                    decision.rejectionReason +
                    ", tapStage=" +
                    syntaxOnly.cloudStage +
                    ", tapEpoch=" +
                    syntaxOnly.registrationEpoch +
                    ")"
            );
            stripPushExtras(intent);
            return true;
        }
        OysterunPushPresentation.ValidatedNotificationTap validated = decision.validated;

        String currentUrl = bridge != null && bridge.getWebView() != null ? bridge.getWebView().getUrl() : "";
        String activeOrigin = originOrEmpty(currentUrl);
        if (isWarmNewIntent && !activeOrigin.isEmpty() && !activeOrigin.equals(startScreenOrigin)) {
            String activeHostId = originHostMap.get(activeOrigin);
            if (activeHostId == null) activeHostId = "";
            if (!activeHostId.equals(validated.hostId)) {
                String switchId = java.util.UUID.randomUUID().toString();
                try {
                    JSONObject pending = new JSONObject();
                    pending.put("switchId", switchId);
                    pending.put("targetHostId", validated.hostId);
                    pending.put("targetRoute", validated.route);
                    pending.put("cloudStage", validated.cloudStage);
                    if (validated.registrationEpoch != null) {
                        pending.put("registrationEpoch", validated.registrationEpoch);
                    }
                    pending.put("requiresMetadataVerification", decision.requiresMetadataVerification);
                    pending.put("originHostId", activeHostId);
                    pending.put("originOrigin", activeOrigin);
                    pending.put("originUrl", currentUrl == null ? "" : currentUrl);
                    pendingNotificationSwitch = pending;
                } catch (JSONException ignored) {}
                stripPushExtras(intent);
                if (bridge != null && bridge.getWebView() != null && startScreenOrigin != null) {
                    String switchUrl = startScreenOrigin + "/index.html?notification_switch=" + Uri.encode(switchId);
                    bridge.getWebView().post(() -> bridge.getWebView().loadUrl(switchUrl));
                }
                return true;
            }
        }
        return false;
    }

    private static void stripPushExtras(Intent intent) {
        for (String key : new String[] { "google.message_id", "oysterun_host_id", "oysterun_route", "url", "cloud_stage", "registration_epoch" }) {
            intent.removeExtra(key);
        }
    }

    JSONObject consumePendingNotificationSwitch(String switchId) {
        JSONObject current = pendingNotificationSwitch;
        if (current == null) return null;
        if (switchId != null && !switchId.isEmpty() && !switchId.equals(current.optString("switchId", ""))) {
            return null;
        }
        pendingNotificationSwitch = null;
        return current;
    }

    void clearPendingNotificationSwitch() {
        pendingNotificationSwitch = null;
    }

    @Override
    public void onPause() {
        super.onPause();
        OysterunPushPresentation.updateWindowFocus(false);
        // P634: a window-focus loss OysterunWebView withheld (keyboard open) reaches the page when the App really leaves.
        if (bridge != null && bridge.getWebView() instanceof OysterunWebView) {
            ((OysterunWebView) bridge.getWebView()).passWithheldWindowFocusLoss();
        }
    }

    /**
     * P635. Android's WebView keeps the page visible and focused while the App is only in the recents overview or under
     * the notification shade, although this window has lost the focus there, so a reply arriving then was marked read.
     * The page gets the window's real focus (OysterunNativeWindowFocus.ts) and counts a reply as read only with it.
     */
    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        OysterunPushPresentation.updateWindowFocus(hasFocus);
        Log.i(TAG, "window focus " + hasFocus + ": told to the page");
        if (bridge == null) return;
        bridge.getWebView().evaluateJavascript(
            "window.__oysterunNativeWindowFocused=" + hasFocus +
                ";window.dispatchEvent(new CustomEvent('oysterun-native-window-focus',{detail:{focused:" + hasFocus + "}}))",
            null
        );
    }

    /**
     * P598 (Manager review C1). Capacitor Android gives native plugins to pages in two ways: its bridge script (only on
     * the bundled start screen) and the "androidBridge" message channel, which with allowNavigation ['*'] accepts plugin
     * calls from every page of every origin (see registerMessageGate), including any outside site a chat link opens
     * inside the App. The App's Host pages
     * need the plugins; no other page may reach them. Both now cover exactly the bundled start screen and the Host
     * origins the user connected to from the start screen (OysterunAppHostsPlugin, saved on the phone).
     */
    private void limitBridgeToAppAndConnectedHosts() {
        if (
            !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
        ) {
            // Without them the WebView cannot tell pages apart; Capacitor's fallback would expose plugins to every page.
            throw new IllegalStateException("Oysterun needs a newer Android System WebView (document-start scripts and web message listeners).");
        }
        startScreenOrigin = normalizeOrigin(bridge.getLocalUrl());
        try {
            // Capacitor 8.3.1 keeps these private; the App pins that version (package.json). An upgrade must re-check them.
            Method builder = Bridge.class.getDeclaredMethod("getJSInjector");
            builder.setAccessible(true);
            Object injector = builder.invoke(bridge);
            Method text = injector.getClass().getDeclaredMethod("getScriptString");
            text.setAccessible(true);
            bridgeScript = (String) text.invoke(injector);
            Field handler = Bridge.class.getDeclaredField("msgHandler");
            handler.setAccessible(true);
            messageHandler = (MessageHandler) handler.get(bridge);
            replyProxyField = MessageHandler.class.getDeclaredField("javaScriptReplyProxy");
            replyProxyField.setAccessible(true);
        } catch (ReflectiveOperationException | RuntimeException error) {
            throw new IllegalStateException("Could not limit the Capacitor bridge to the App's own pages.", error);
        }
        SharedPreferences prefs = getSharedPreferences(HOSTS_PREFS, MODE_PRIVATE);
        for (String saved : prefs.getStringSet(HOSTS_KEY, Collections.emptySet())) {
            connectedHostOrigins.add(normalizeOrigin(saved));
        }
        loadOriginHostMap(prefs);
        for (String origin : connectedHostOrigins) addBridgeScript(origin);
        registerMessageGate();
        // Capacitor's Cookies and Http plugins (both off in this App) also add JavaScript interfaces that every page can
        // call, whatever its origin; CapacitorCookiesAndroidInterface.setCookie sets a cookie for any domain. The bridge
        // script checks for them before use. CapacitorSystemBarsAndroidInterface stays: its only method makes the
        // WebView recompute the safe-area insets.
        bridge.getWebView().removeJavascriptInterface("CapacitorCookiesAndroidInterface");
        bridge.getWebView().removeJavascriptInterface("CapacitorHttpAndroidInterface");
        startScreenGuard = new StartScreenGuard(bridge);
        bridge.setWebViewClient(startScreenGuard);
        // P629: a link with target=_blank or window.open asks for a new window. Without one the WebView turns it into a
        // navigation of the whole page, which a sandboxed frame may not do (a Mail link opened nothing); iOS hands the
        // new window to Safari. Here it goes through the same outside-link rule.
        bridge.getWebView().getSettings().setSupportMultipleWindows(true);
        bridge.getWebView().setWebChromeClient(new OutsideWindowClient(bridge));
    }

    /**
     * P598 (Verifier D1). The start screen has every native feature, so only the start screen itself and the connected
     * Hosts may open it (logout, sign-in loss, load failure, Host rename all come from a Host page). Any other page that tries, such as an outside site opened by a chat link, is
     * refused and stays where it is: it then has no way to show an App screen, and the user's back key still returns
     * to the Chat. (Opening the plain start screen instead would still let an outside page sign the user out of view.)
     */
    private final class StartScreenGuard extends BridgeWebViewClient {

        /**
         * Two origins, because a page may start a navigation and then start another before the first one commits
         * (Verifier N1: an outside page starts loading a connected Host, then jumps to the start screen 50 ms later).
         *
         * shownOrigin: the page that is actually in the main frame, set when a main-frame page commits (onPageStarted;
         * error pages, such as the one of a load this guard refused, do not count). It decides who navigates.
         *
         * loadingOrigin: the main-frame document being loaded, set at its request, before its files are requested and
         * before it commits, and at every commit. It decides whose files these are.
         *
         * Both start as the start screen (Verifier G1): Capacitor's Bridge has already issued its own loadUrl of the
         * start screen in this new WebView, with its own client, before this guard is installed, so the start screen's
         * document request may never reach this guard; no other page can be in the WebView yet.
         * shouldInterceptRequest runs on a WebView thread, hence volatile.
         */
        private volatile String shownOrigin;
        private volatile String loadingOrigin;
        private volatile String refusedMainUrl = "";

        StartScreenGuard(Bridge bridge) {
            super(bridge);
            shownOrigin = startScreenOrigin;
            loadingOrigin = startScreenOrigin;
        }

        @Override
        public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
            String prevOrigin = shownOrigin;
            if (url != null && !url.equals(refusedMainUrl)) {
                shownOrigin = originOrEmpty(url);
                loadingOrigin = shownOrigin;
                if (startScreenOrigin.equals(shownOrigin) || (!prevOrigin.isEmpty() && !prevOrigin.equals(shownOrigin))) {
                    OysterunPushPresentation.updateActiveHostContext("", url);
                } else {
                    OysterunPushPresentation.updateCurrentUrl(url);
                }
            }
            super.onPageStarted(view, url, favicon);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (!request.isForMainFrame()) return super.shouldOverrideUrlLoading(view, request);
            String target = originOrEmpty(request.getUrl().toString());
            // The page shown now, not a navigation it started and has not committed (N1).
            String from = shownOrigin;
            boolean fromApp = from.equals(startScreenOrigin) || connectedHostOrigins.contains(from);
            if (startScreenOrigin.equals(target) && !fromApp) {
                Log.w(TAG, "start screen navigation refused from " + (from.isEmpty() ? "an unknown page" : from));
                return true;
            }
            if (fromApp && openOutsideLink(request.getUrl())) return true;
            return super.shouldOverrideUrlLoading(view, request);
        }

        boolean shownPageIsApp() {
            String from = shownOrigin;
            return from.equals(startScreenOrigin) || connectedHostOrigins.contains(from);
        }

        // P598 item 13 (iPhone parity, P512 OysterunHostPageWatcher): when a Host page cannot load in the App's place,
        // the App returns to its own start screen with host_unavailable=1 (the start screen counts it as one failed
        // restore attempt). Main frame, Host /app pages only: an error status (the Relay "Host unavailable" page is
        // frp's 404), a load that fails before any response, or a loaded page with the Relay marker. This native load
        // is not a page navigation, so the start-screen guard above still refuses outside pages.
        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            super.onReceivedHttpError(view, request, response);
            if (request.isForMainFrame() && isHostAppPage(request.getUrl()) && response.getStatusCode() >= 400) {
                returnToStartScreen(view, "status " + response.getStatusCode());
            }
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            super.onReceivedError(view, request, error);
            // A navigation replaced by another one is not a failure of the Host page.
            if (request.isForMainFrame() && isHostAppPage(request.getUrl()) && error.getErrorCode() != ERROR_UNKNOWN) {
                returnToStartScreen(view, "load error " + error.getErrorCode());
            }
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            super.onPageFinished(view, url);
            if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) return;
            view.evaluateJavascript(
                "document.querySelector('meta[name=\"oysterun-route-state\"]')?.content || ''",
                (result) -> {
                    if ("\"host-unavailable\"".equals(result) && url.equals(view.getUrl())) {
                        returnToStartScreen(view, "Relay Host unavailable page");
                    }
                }
            );
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            // The main-frame document request comes before its files, and before onPageStarted: record the page that
            // is loading now, so the start screen's own files are not mistaken for an embedded start screen. A
            // main-frame request only reaches here once shouldOverrideUrlLoading allowed it (or the App loaded it).
            if (request.isForMainFrame() && "GET".equals(request.getMethod())) {
                loadingOrigin = originOrEmpty(request.getUrl().toString());
            }
            // P620 F2: a form POST never reaches shouldOverrideUrlLoading, so a form on an App page could load an outside
            // site in the App's place. Answering "No Content" ends that navigation and the App page stays as it is.
            String requestOrigin = originOrEmpty(request.getUrl().toString());
            if (
                request.isForMainFrame() &&
                !"GET".equals(request.getMethod()) &&
                !startScreenOrigin.equals(requestOrigin) &&
                !connectedHostOrigins.contains(requestOrigin)
            ) {
                Log.w(TAG, "outside " + request.getMethod() + " refused: " + requestOrigin);
                return new WebResourceResponse("text/plain", "utf-8", 204, "No Content", null, new java.io.ByteArrayInputStream(new byte[0]));
            }
            if (startScreenOrigin.equals(originOrEmpty(request.getUrl().toString()))) {
                // A form POST never reaches shouldOverrideUrlLoading; the start screen never posts to itself.
                if (request.isForMainFrame() && !"GET".equals(request.getMethod())) {
                    refusedMainUrl = request.getUrl().toString();
                    Log.w(TAG, "start screen " + request.getMethod() + " refused");
                    return forbidden();
                }
                // P598 Verifier D1b: the start screen never loads in a frame, and nothing but the start screen itself
                // loads its files. Any frame or file request for it while another page is in the main frame (an
                // outside page embedding it in a hidden iframe) is refused.
                if (!request.isForMainFrame() && !startScreenOrigin.equals(loadingOrigin)) {
                    Log.w(TAG, "start screen frame or file refused while " + (loadingOrigin.isEmpty() ? "an unknown page" : loadingOrigin) + " is loaded");
                    return forbidden();
                }
            }
            return super.shouldInterceptRequest(view, request);
        }

        private WebResourceResponse forbidden() {
            return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", null, new java.io.ByteArrayInputStream(new byte[0]));
        }
    }

    /**
     * P629 (Owner 2026-11-22, replaces the P598 Q2 Custom Tab): an outside site opened from an App page (a chat, Mail or
     * website link) opens in the phone's default browser and leaves the App, never in the App's WebView, so the App
     * page stays and the outside page gets none of the App's features. Host pages keep opening in the App. Returns
     * false for a link that is not an outside site.
     */
    private boolean openOutsideLink(Uri url) {
        String target = originOrEmpty(url.toString());
        String scheme = url.getScheme();
        if (
            target.isEmpty() ||
            target.equals(startScreenOrigin) ||
            connectedHostOrigins.contains(target) ||
            !("https".equals(scheme) || "http".equals(scheme))
        ) {
            return false;
        }
        Intent browser = new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE);
        try {
            startActivity(browser);
            Log.i(TAG, "outside link opened in the phone browser: " + target);
        } catch (ActivityNotFoundException error) {
            Log.e(TAG, "no app on the phone can open the outside link " + target, error);
        }
        return true;
    }

    /**
     * P629: the new window never shows. Its first navigation is read from a WebView that is not attached to the screen:
     * an outside site from an App page goes to the phone browser, anything else is refused.
     */
    private final class OutsideWindowClient extends BridgeWebChromeClient {

        OutsideWindowClient(Bridge bridge) {
            super(bridge);
        }

        @Override
        public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
            boolean fromApp = startScreenGuard.shownPageIsApp();
            WebView window = new WebView(view.getContext());
            // P631 F3: the window is destroyed after its first navigation, or after NEW_WINDOW_LIMIT_MS when none comes
            // (window.open() without an address). It is never attached to the screen, so its own post() would never run.
            final boolean[] gone = { false };
            Runnable destroy = () -> {
                if (gone[0]) return;
                gone[0] = true;
                window.destroy();
            };
            window.setWebViewClient(
                new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView popup, WebResourceRequest request) {
                        if (!(fromApp && openOutsideLink(request.getUrl()))) {
                            Log.w(TAG, "new window refused: " + originOrEmpty(request.getUrl().toString()));
                        }
                        view.post(destroy);
                        return true;
                    }
                }
            );
            view.postDelayed(destroy, NEW_WINDOW_LIMIT_MS);
            ((WebView.WebViewTransport) resultMsg.obj).setWebView(window);
            resultMsg.sendToTarget();
            return true;
        }
    }

    private static boolean isHostAppPage(Uri url) {
        String scheme = url.getScheme();
        String path = url.getPath() == null ? "" : url.getPath();
        return ("https".equals(scheme) || "http".equals(scheme)) && (path.equals("/app") || path.startsWith("/app/"));
    }

    private void returnToStartScreen(WebView view, String reason) {
        Log.i(TAG, "Host page unavailable (" + reason + "); returning to the App start screen");
        OysterunPushPresentation.updateActiveHostContext("", startScreenOrigin + "/index.html?host_unavailable=1");
        view.post(() -> view.loadUrl(startScreenOrigin + "/index.html?host_unavailable=1"));
    }

    private static String originOrEmpty(String url) {
        if (url == null) return "";
        Uri uri = Uri.parse(url);
        if (uri.getScheme() == null || uri.getHost() == null) return "";
        try {
            return normalizeOrigin(uri.getScheme() + "://" + uri.getEncodedAuthority());
        } catch (IllegalArgumentException error) {
            return "";
        }
    }

    private void loadOriginHostMap(SharedPreferences prefs) {
        String raw = prefs.getString(ORIGIN_HOST_MAP_KEY, null);
        if (raw == null || raw.isEmpty()) return;
        try {
            JSONObject obj = new JSONObject(raw);
            java.util.Iterator<String> keys = obj.keys();
            while (keys.hasNext()) {
                String originKey = keys.next();
                String hostIdVal = obj.optString(originKey, "").trim();
                if (!hostIdVal.isEmpty()) {
                    originHostMap.put(originKey, hostIdVal);
                }
            }
        } catch (JSONException ignored) {}
    }

    private void persistOriginHostMap() {
        JSONObject obj = new JSONObject();
        for (java.util.Map.Entry<String, String> entry : originHostMap.entrySet()) {
            try {
                obj.put(entry.getKey(), entry.getValue());
            } catch (JSONException ignored) {}
        }
        getSharedPreferences(HOSTS_PREFS, MODE_PRIVATE)
            .edit()
            .putString(ORIGIN_HOST_MAP_KEY, obj.toString())
            .apply();
    }

    /** Called by OysterunAppHostsPlugin from the start screen before it opens a Host. */
    void allowConnectedHost(String origin, String hostId) {
        String normalized = normalizeOrigin(origin);
        if (normalized.equals(startScreenOrigin)) throw new IllegalArgumentException("The App start screen is not a Host.");
        if (hostId != null && !hostId.trim().isEmpty()) {
            originHostMap.put(normalized, hostId.trim());
            persistOriginHostMap();
        }
        if (!connectedHostOrigins.add(normalized)) return;
        Set<String> saved = new HashSet<>(connectedHostOrigins);
        getSharedPreferences(HOSTS_PREFS, MODE_PRIVATE).edit().putStringSet(HOSTS_KEY, saved).apply();
        addBridgeScript(normalized);
        Log.i(TAG, "connected Host allowed: " + normalized);
    }

    void bindOriginHostId(String origin, String hostId) {
        if (origin == null || hostId == null || hostId.trim().isEmpty()) return;
        try {
            String normalized = normalizeOrigin(origin);
            originHostMap.put(normalized, hostId.trim());
            persistOriginHostMap();
        } catch (IllegalArgumentException ignored) {}
    }

    void syncOriginHostMapFromPairings(String recordsJson) {
        if (recordsJson == null || recordsJson.trim().isEmpty()) return;
        try {
            org.json.JSONArray arr = new org.json.JSONArray(recordsJson);
            boolean changed = false;
            for (int i = 0; i < arr.length(); i++) {
                JSONObject item = arr.optJSONObject(i);
                if (item == null) continue;
                String hostId = item.optString("host_id", "").trim();
                if (hostId.isEmpty()) continue;
                for (String field : new String[] { "direct_host_url", "custom_host_url" }) {
                    String rawUrl = item.optString(field, "").trim();
                    if (rawUrl.isEmpty()) continue;
                    String norm = originOrEmpty(rawUrl);
                    if (!norm.isEmpty() && !hostId.equals(originHostMap.get(norm))) {
                        originHostMap.put(norm, hostId);
                        changed = true;
                    }
                }
            }
            if (changed) persistOriginHostMap();
        } catch (JSONException ignored) {}
    }

    boolean revokeConnectedHost(String origin) {
        String normalized = normalizeOrigin(origin);
        connectedHostOrigins.remove(normalized);
        originHostMap.remove(normalized);
        persistOriginHostMap();
        return getSharedPreferences(HOSTS_PREFS, MODE_PRIVATE).edit()
                .putStringSet(HOSTS_KEY, new HashSet<>(connectedHostOrigins)).commit();
    }

    private void addBridgeScript(String origin) {
        WebViewCompat.addDocumentStartJavaScript(bridge.getWebView(), bridgeScript, Collections.singleton(origin));
    }

    /**
     * Replaces Capacitor's channel with one that checks the sender of every message. Capacitor 8.3.1 asks for the rule
     * "https://*" (from allowNavigation '*'), which WebView rejects, and then falls back to
     * addJavascriptInterface("androidBridge"): every page of every origin, http included, could call plugins. The
     * listener is registered once for every origin (re-registering it while a page still holds its reply channel
     * crashed the WebView); a page that is neither the start screen nor a connected Host gets every call refused.
     */
    private void registerMessageGate() {
        WebView webView = bridge.getWebView();
        webView.removeJavascriptInterface("androidBridge");
        WebViewCompat.removeWebMessageListener(webView, "androidBridge");
        WebViewCompat.addWebMessageListener(webView, "androidBridge", Collections.singleton("*"), this::onBridgeMessage);
    }

    private void onBridgeMessage(WebView view, WebMessageCompat message, Uri sourceOrigin, boolean isMainFrame, JavaScriptReplyProxy reply) {
        String data = message.getData();
        if (!isMainFrame || data == null) {
            Log.w(TAG, "plugin call refused: not the main frame");
            return;
        }
        String origin;
        try {
            origin = normalizeOrigin(sourceOrigin.toString());
        } catch (IllegalArgumentException error) {
            origin = "";
        }
        String pluginId = "";
        String methodName = "";
        String optionOrigin = "";
        String optionHostId = "";
        try {
            JSONObject call = new JSONObject(data);
            pluginId = call.optString("pluginId", "");
            methodName = call.optString("methodName", "");
            JSONObject options = call.optJSONObject("options");
            optionOrigin = options == null ? "" : originOrEmpty(options.optString("origin", ""));
            optionHostId = options == null ? "" : options.optString("hostId", "").trim();
        } catch (JSONException ignored) {
            // Not a plugin call; refused below unless the page is allowed.
        }
        // P598 / P902 / P903-I4: Enforce origin <-> hostId binding for OysterunDeviceKey and
        // native credential isolation for OysterunAndroidPush / OysterunAppAttest.
        boolean allowed = OysterunPushPresentation.isPluginCallAllowed(
            origin,
            isMainFrame,
            pluginId,
            methodName,
            optionOrigin,
            optionHostId,
            startScreenOrigin,
            connectedHostOrigins,
            originHostMap
        );
        if (!allowed) {
            Log.w(TAG, "plugin call refused from " + origin + " (" + pluginId + "." + methodName + ")");
            refuse(reply, data);
            return;
        }
        try {
            replyProxyField.set(messageHandler, reply);
        } catch (IllegalAccessException error) {
            throw new IllegalStateException("Could not route the Capacitor reply.", error);
        }
        messageHandler.postMessage(data);
    }

    private static void refuse(JavaScriptReplyProxy reply, String data) {
        try {
            JSONObject call = new JSONObject(data);
            JSONObject answer = new JSONObject();
            answer.put("callbackId", call.optString("callbackId", ""));
            answer.put("pluginId", call.optString("pluginId", ""));
            answer.put("methodName", call.optString("methodName", ""));
            answer.put("save", false);
            answer.put("success", false);
            answer.put(
                "error",
                new JSONObject().put("message", "Oysterun App features are available only on the App and the Hosts it connected to.")
            );
            reply.postMessage(answer.toString());
        } catch (JSONException ignored) {
            // Not a Capacitor call: nothing to answer.
        }
    }

    /** scheme://host[:port] of an http(s) origin, host lower-cased, default ports dropped. */
    static String normalizeOrigin(String value) {
        Uri uri = Uri.parse(value == null ? "" : value.trim());
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
        String path = uri.getEncodedPath() == null ? "" : uri.getEncodedPath();
        if (
            !(scheme.equals("http") || scheme.equals("https")) ||
            host.isEmpty() ||
            !(path.isEmpty() || path.equals("/")) ||
            uri.getEncodedQuery() != null ||
            uri.getEncodedFragment() != null ||
            uri.getEncodedUserInfo() != null
        ) {
            throw new IllegalArgumentException("Not an http(s) origin: " + value);
        }
        int port = uri.getPort();
        boolean defaultPort = port == -1 || (scheme.equals("https") && port == 443) || (scheme.equals("http") && port == 80);
        String shownHost = host.contains(":") ? "[" + host + "]" : host;
        return scheme + "://" + shownHost + (defaultPort ? "" : ":" + port);
    }
}
