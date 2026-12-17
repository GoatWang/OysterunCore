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
