package com.oysterun.app;

import android.content.Context;
import android.net.Uri;
import android.webkit.CookieManager;
import android.webkit.WebStorage;
import android.content.SharedPreferences;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

// P598 (Manager review C1): the bundled start screen names the Host it is about to open, so that Host's pages get the
// Capacitor bridge (MainActivity.limitBridgeToAppAndConnectedHosts). MainActivity accepts this plugin only from the
// start screen.
@CapacitorPlugin(name = MainActivity.APP_HOSTS_PLUGIN)
public class OysterunAppHostsPlugin extends Plugin {

    private final Set<String> bindingHosts = new LinkedHashSet<>();

    private SharedPreferences pairings() {
        return getContext().getSharedPreferences("oysterun_paired_hosts", Context.MODE_PRIVATE);
    }

    @PluginMethod
    public void bindPair(PluginCall call) {
        String origin = call.getString("origin", "");
        String id = call.getString("hostId", "");
        // P707: the start screen confirmed this owner of an immutable permanent address (Cloud directory or a
        // Relay-accepted login), so a different stored owner can only be a wrong pairing and is replaced.
        boolean replace = Boolean.TRUE.equals(call.getBoolean("replace", false));
        String host = Uri.parse(origin).getHost();
        if (host == null || !origin.equals("https://" + host) || !host.endsWith(".tunnel.oysterun.com")
                || !id.matches("[A-Za-z0-9_-]{1,128}") || (replace && !host.startsWith("h-"))) {
            call.reject("Invalid Managed Host pairing.");
            return;
        }
        getBridge().executeOnMainThread(() -> {
            String key = "owner:" + host;
            String stored = pairings().getString(key, null);
            boolean replacing = replace && stored != null && !stored.equals(id);
            String previous = replacing ? null : stored;
            boolean blocked = previous != null && !previous.equals(id);
            if ((blocked || replacing) && !((MainActivity) getActivity()).revokeConnectedHost(origin)) {
                call.reject("Could not revoke the old Host permission.");
                return;
            }
            if (!bindingHosts.add(host)) {
                call.reject("Host pairing is already in progress.");
                return;
            }
            CookieManager cookies = CookieManager.getInstance();
            Runnable cleanupFailed = () -> {
                bindingHosts.remove(host);
                call.reject("Could not finish Host cookie cleanup.");
            };
            Runnable setPin = () -> {
                if (previous == null && !pairings().edit().putString(key, id).commit()) {
                    bindingHosts.remove(host);
                    call.reject("Could not persist the Host pairing.");
                    return;
                }
                String owner = previous == null ? id : previous;
                cookies.setCookie(origin, "__Host-Oysterun-Pair=" + owner + "; Path=/; Secure; HttpOnly; SameSite=None; Max-Age=34560000", accepted -> {
                    if (!Boolean.TRUE.equals(accepted)) {
                        bindingHosts.remove(host);
                        call.reject("Could not set the Host pin.");
                        return;
                    }
                    Runnable finish = () -> {
                        cookies.flush();
                        bindingHosts.remove(host);
                        if (!blocked && getActivity() instanceof MainActivity) {
                            ((MainActivity) getActivity()).bindOriginHostId(origin, owner);
                        }
                        JSObject result = new JSObject();
                        result.put("bound", !blocked);
                        call.resolve(result);
                    };
                    if (blocked) expireOriginCookies(origin, true, finish, cleanupFailed);
                    else finish.run();
                });
            };
            if (previous == null && (replacing || !host.startsWith("h-"))) {
                expireOriginCookies(origin, false, () -> {
                    WebStorage.getInstance().deleteOrigin(origin);
                    cookies.flush();
                    setPin.run();
                }, cleanupFailed);
            } else {
                setPin.run();
            }
        });
    }

    private void expireOriginCookies(String origin, boolean keepPin, Runnable finish, Runnable failed) {
        CookieManager cookies = CookieManager.getInstance();
        String header = cookies.getCookie(origin);
        Set<String> names = new LinkedHashSet<>();
        if (header != null) {
            for (String field : header.split(";")) {
                int separator = field.indexOf('=');
                if (separator > 0) names.add(field.substring(0, separator).trim());
            }
        }
        if (keepPin) names.remove("__Host-Oysterun-Pair");
        if (names.isEmpty()) {
            finish.run();
            return;
        }
        // The Dashboard and pin cookies use Path=/. Omitting Domain leaves
        // parent-domain cookies and every other Host's cookies untouched.
        AtomicBoolean accepted = new AtomicBoolean(true);
        AtomicInteger remaining = new AtomicInteger(names.size());
        for (String name : names) {
            cookies.setCookie(origin, name + "=; Path=/; Secure; HttpOnly; Max-Age=0", removed -> {
                if (!Boolean.TRUE.equals(removed)) accepted.set(false);
                if (remaining.decrementAndGet() == 0) {
                    if (accepted.get()) finish.run();
                    else failed.run();
                }
            });
        }
    }

    @PluginMethod
    public void loadPairings(PluginCall call) {
        JSObject result = new JSObject();
        result.put("records", pairings().getString("records", null));
        call.resolve(result);
    }

    @PluginMethod
    public void savePairings(PluginCall call) {
        String records = call.getString("records");
        if (records == null || !pairings().edit().putString("records", records).commit()) {
            call.reject("Could not save paired Hosts on this device.");
            return;
        }
        getBridge().executeOnMainThread(() -> {
            if (getActivity() instanceof MainActivity) {
                ((MainActivity) getActivity()).syncOriginHostMapFromPairings(records);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void allow(PluginCall call) {
        String origin = call.getString("origin");
        String hostId = call.getString("hostId", "");
        getBridge()
            .executeOnMainThread(() -> {
                try {
                    ((MainActivity) getActivity()).allowConnectedHost(origin, hostId);
                    call.resolve();
                } catch (IllegalArgumentException error) {
                    call.reject(error.getMessage());
                }
            });
    }

    @PluginMethod
    public void consumePendingNotificationSwitch(PluginCall call) {
        String switchId = call.getString("switchId", "");
        getBridge().executeOnMainThread(() -> {
            JSObject result = new JSObject();
            org.json.JSONObject pending = getActivity() instanceof MainActivity
                ? ((MainActivity) getActivity()).consumePendingNotificationSwitch(switchId)
                : null;
            result.put("pending", pending == null ? JSObject.NULL : pending);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void clearPendingNotificationSwitch(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            if (getActivity() instanceof MainActivity) {
                ((MainActivity) getActivity()).clearPendingNotificationSwitch();
            }
            JSObject result = new JSObject();
            result.put("cleared", true);
            call.resolve(result);
        });
    }
}
