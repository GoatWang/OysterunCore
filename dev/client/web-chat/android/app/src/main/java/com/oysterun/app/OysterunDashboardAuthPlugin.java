package com.oysterun.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.KeyStoreException;
import java.security.ProviderException;
import java.util.Locale;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

// P598 item 8 (Owner Q1, iPhone parity): Android version of OysterunDashboardAuthPlugin in
// ios/App/App/OysterunAppAttestPlugin.swift: the same JS name, methods, results and load classes, so the App restores
// its sign-in after a restart. The token for each Host origin is encrypted with an AES-GCM key that lives in the
// Android Keystore (never leaves it) and stored in App-private preferences excluded from backup and device transfer
// (AndroidManifest allowBackup=false, data_extraction_rules). MainActivity lets a Host page reach this plugin only for
// its own origin; the start screen may act for any origin.
@CapacitorPlugin(name = OysterunDashboardAuthPlugin.NAME)
public class OysterunDashboardAuthPlugin extends Plugin {

    static final String NAME = "OysterunDashboardAuth";
    private static final String PREFS = "oysterun_dashboard_auth";
    private static final String KEY_ALIAS = "oysterun-dashboard-auth-v1";
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final int GCM_TAG_BITS = 128;
    private static final String PENDING_LOGOUTS_KEY = "oysterun-pending-logouts-v1";

    @PluginMethod
    public void enqueuePendingLogout(PluginCall call) {
        String origin = normalizedOrigin(call.getString("origin"));
        String token = call.getString("token");
        if (origin == null) {
            call.reject("origin is required.");
            return;
        }
        if (token == null || token.trim().isEmpty()) {
            JSObject res = new JSObject();
            res.put("queued", false);
            call.resolve(res);
            return;
        }
        String hostId = call.getString("hostId", "");
        try {
            org.json.JSONArray list = loadPendingLogoutsArray();
            org.json.JSONArray next = new org.json.JSONArray();
            int start = Math.max(0, list.length() - 19);
            for (int i = start; i < list.length(); i++) {
                next.put(list.get(i));
            }
            String id = java.util.UUID.randomUUID().toString();
            org.json.JSONObject entry = new org.json.JSONObject();
            entry.put("id", id);
            entry.put("origin", origin);
            entry.put("token", token.trim());
            entry.put("hostId", hostId == null ? "" : hostId.trim());
            entry.put("queuedAt", System.currentTimeMillis());
            next.put(entry);
            savePendingLogoutsArray(next);
            JSObject res = new JSObject();
            res.put("queued", true);
            res.put("id", id);
            call.resolve(res);
        } catch (Exception err) {
            call.reject("Unable to persist pending logout: " + err.getMessage());
        }
    }

    @PluginMethod
    public void listPendingLogouts(PluginCall call) {
        String filterOrigin = normalizedOrigin(call.getString("origin"));
        org.json.JSONArray filtered = new org.json.JSONArray();
        try {
            org.json.JSONArray all = loadPendingLogoutsArray();
            for (int i = 0; i < all.length(); i++) {
                org.json.JSONObject entry = all.optJSONObject(i);
                if (entry == null) continue;
                if (filterOrigin != null && !filterOrigin.equals(entry.optString("origin", ""))) continue;
                filtered.put(entry);
            }
        } catch (Exception ignored) {}
        JSObject res = new JSObject();
        res.put("entries", filtered);
        call.resolve(res);
    }

    @PluginMethod
    public void removePendingLogout(PluginCall call) {
        String id = call.getString("id");
        if (id == null || id.trim().isEmpty()) {
            call.reject("id is required.");
            return;
        }
        String filterOrigin = normalizedOrigin(call.getString("origin"));
        try {
            org.json.JSONArray all = loadPendingLogoutsArray();
            org.json.JSONArray kept = new org.json.JSONArray();
            for (int i = 0; i < all.length(); i++) {
                org.json.JSONObject entry = all.optJSONObject(i);
                if (entry == null) continue;
                boolean matchesId = id.equals(entry.optString("id", ""));
                boolean matchesOrigin = filterOrigin == null || filterOrigin.equals(entry.optString("origin", ""));
                if (matchesId && matchesOrigin) continue;
                kept.put(entry);
            }
            savePendingLogoutsArray(kept);
            JSObject res = new JSObject();
            res.put("removed", true);
            call.resolve(res);
        } catch (Exception err) {
            call.reject("Unable to update pending logouts: " + err.getMessage());
        }
    }

    private org.json.JSONArray loadPendingLogoutsArray() throws Exception {
        String stored = prefs().getString(PENDING_LOGOUTS_KEY, null);
        if (stored == null || stored.isEmpty()) return new org.json.JSONArray();
        return new org.json.JSONArray(decrypt(stored));
    }

    private void savePendingLogoutsArray(org.json.JSONArray array) throws Exception {
        if (array.length() == 0) {
            prefs().edit().remove(PENDING_LOGOUTS_KEY).commit();
            return;
        }
        if (!prefs().edit().putString(PENDING_LOGOUTS_KEY, encrypt(array.toString())).commit()) {
            throw new IllegalStateException("pending logouts were not written");
        }
    }

    @PluginMethod
    public void load(PluginCall call) {
        String origin = normalizedOrigin(call.getString("origin"));
        if (origin == null) {
            call.reject("origin is required.");
            return;
        }
        String status;
        String token = "";
        String stored = prefs().getString(account(origin), null);
        if (stored == null) {
            status = "item_not_found";
        } else {
            try {
                String value = decrypt(stored);
                status = value.trim().isEmpty() ? "unexpected_error" : "success_with_token";
                if (status.equals("success_with_token")) token = value;
            } catch (KeyStoreException | ProviderException error) {
                // The Keystore could not be reached right now (the iOS errSecInteractionNotAllowed class).
                status = "temporarily_unavailable";
            } catch (Exception error) {
                status = "unexpected_error";
            }
        }
        JSObject result = new JSObject();
        result.put("status", status);
        result.put("token", token);
        call.resolve(result);
    }

    @PluginMethod
    public void save(PluginCall call) {
        String origin = normalizedOrigin(call.getString("origin"));
        if (origin == null) {
            call.reject("origin is required.");
            return;
        }
        String token = call.getString("token");
        if (token == null || token.trim().isEmpty()) {
            call.reject("token is required.");
            return;
        }
        try {
            if (!prefs().edit().putString(account(origin), encrypt(token)).commit()) {
                throw new IllegalStateException("preferences were not written");
            }
            JSObject result = new JSObject();
            result.put("saved", true);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Unable to save dashboard token: " + error.getMessage());
        }
    }

    @PluginMethod
    public void clear(PluginCall call) {
        String origin = normalizedOrigin(call.getString("origin"));
        if (origin == null) {
            call.reject("origin is required.");
            return;
        }
        prefs().edit().remove(account(origin)).commit();
        JSObject result = new JSObject();
        result.put("cleared", true);
        call.resolve(result);
    }

    /** The iOS rule: scheme://host[:port], scheme http or https, lower-cased scheme, an explicit port kept. */
    static String normalizedOrigin(String rawValue) {
        if (rawValue == null || rawValue.trim().isEmpty()) return null;
        Uri uri = Uri.parse(rawValue.trim());
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        String host = uri.getHost();
        if (!(scheme.equals("http") || scheme.equals("https")) || host == null || host.isEmpty()) return null;
        String origin = scheme + "://" + host;
        if (uri.getPort() != -1) origin += ":" + uri.getPort();
        return origin;
    }

    private static String account(String origin) {
        return "oysterun-dashboard-auth:" + origin;
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance(KEYSTORE);
        store.load(null);
        if (store.containsAlias(KEY_ALIAS)) return ((KeyStore.SecretKeyEntry) store.getEntry(KEY_ALIAS, null)).getSecretKey();
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        generator.init(
            new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        );
        return generator.generateKey();
    }

    private static String encrypt(String value) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key());
        byte[] sealed = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
        return Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + ":" + Base64.encodeToString(sealed, Base64.NO_WRAP);
    }

    private static String decrypt(String stored) throws Exception {
        int split = stored.indexOf(':');
        if (split <= 0) throw new IllegalStateException("stored token has no IV");
        byte[] iv = Base64.decode(stored.substring(0, split), Base64.NO_WRAP);
        byte[] sealed = Base64.decode(stored.substring(split + 1), Base64.NO_WRAP);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(GCM_TAG_BITS, iv));
        return new String(cipher.doFinal(sealed), StandardCharsets.UTF_8);
    }
}
