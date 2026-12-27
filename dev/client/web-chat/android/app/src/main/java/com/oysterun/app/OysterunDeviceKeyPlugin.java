package com.oysterun.app;

import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyInfo;
import android.security.keystore.KeyProperties;
import android.security.keystore.StrongBoxUnavailableException;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;

/**
 * P851 Step 1: Hardware-backed per-Host ECDSA P-256 key plugin (Android Keystore TEE / StrongBox).
 *
 * Mandatory fail-closed verification (Proposal §2.3 & UAT-08):
 * After key generation and before every signature, verifies KeyInfo.isInsideSecureHardware()
 * and (on API 31+) KeyInfo.getSecurityLevel() in {TRUSTED_ENVIRONMENT, STRONGBOX}.
 * Software-only keys are IMMEDIATELY deleted from AndroidKeyStore and rejected with
 * "hardware_key_unavailable" so the app fails closed to Host password login rather than
 * silently treating a software key as hardware-backed.
 */
@CapacitorPlugin(name = "OysterunDeviceKey")
public class OysterunDeviceKeyPlugin extends Plugin {

    private static final String KEYSTORE_PROVIDER = "AndroidKeyStore";
    private static final String PROBE_ALIAS = "com.oysterun.p851.hwprobe";

    /**
     * Pure helper verifying whether a KeyInfo reports genuine hardware-backed key storage.
     * Kept package-private static for direct JVM verification as well as runtime enforcement.
     */
    static boolean isHardwareBackedSecurityLevel(boolean insideSecureHardware, int sdkInt, int securityLevel) {
        if (!insideSecureHardware) {
            return false;
        }
        if (sdkInt >= Build.VERSION_CODES.S) {
            return securityLevel == KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT
                || securityLevel == KeyProperties.SECURITY_LEVEL_STRONGBOX;
        }
        return true;
    }

    private static String aliasForHost(String hostId) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] hash = digest.digest(hostId.getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder("com.oysterun.p851.hostkey.");
        for (byte b : hash) {
            sb.append(String.format("%02x", b));
        }
        return sb.toString();
    }

    private static String exportSpkiPem(PublicKey publicKey) {
        byte[] der = publicKey.getEncoded();
        String b64 = Base64.encodeToString(der, Base64.NO_WRAP);
        StringBuilder pem = new StringBuilder("-----BEGIN PUBLIC KEY-----\n");
        for (int i = 0; i < b64.length(); i += 64) {
            pem.append(b64, i, Math.min(i + 64, b64.length())).append('\n');
        }
        pem.append("-----END PUBLIC KEY-----\n");
        return pem.toString();
    }

    private static String inspectHardwareBacking(PrivateKey privateKey) throws Exception {
        KeyFactory factory = KeyFactory.getInstance(privateKey.getAlgorithm(), KEYSTORE_PROVIDER);
        KeyInfo keyInfo = factory.getKeySpec(privateKey, KeyInfo.class);
        boolean insideSecureHardware = keyInfo.isInsideSecureHardware();
        int securityLevel = -1;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            securityLevel = keyInfo.getSecurityLevel();
        }
        if (!isHardwareBackedSecurityLevel(insideSecureHardware, Build.VERSION.SDK_INT, securityLevel)) {
            return null;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && securityLevel == KeyProperties.SECURITY_LEVEL_STRONGBOX) {
            return "strongbox";
        }
        return "tee";
    }

    private static KeyPair generateEcP256KeyPair(String alias, boolean tryStrongBox) throws Exception {
        KeyPairGenerator kpg = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE_PROVIDER);
        KeyGenParameterSpec.Builder builder = new KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_SIGN
        )
            .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256);
        if (tryStrongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            builder.setIsStrongBoxBacked(true);
        }
        kpg.initialize(builder.build());
        return kpg.generateKeyPair();
    }

    private static KeyPair generateVerifiedHardwareKey(KeyStore keyStore, String alias) throws Exception {
        KeyPair pair;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            try {
                pair = generateEcP256KeyPair(alias, true);
            } catch (StrongBoxUnavailableException ignored) {
                pair = generateEcP256KeyPair(alias, false);
            } catch (Exception strongBoxErr) {
                pair = generateEcP256KeyPair(alias, false);
            }
        } else {
            pair = generateEcP256KeyPair(alias, false);
        }
        String backing = inspectHardwareBacking(pair.getPrivate());
        if (backing == null) {
            // Fail closed: immediately purge any software-only key generated by AndroidKeyStore.
            try {
                keyStore.deleteEntry(alias);
            } catch (Exception ignored) {
                // Best effort cleanup of rejected software key.
            }
            return null;
        }
        return pair;
    }

    private static void safeDeleteAlias(KeyStore keyStore, String alias) {
        try {
            if (keyStore.containsAlias(alias)) {
                keyStore.deleteEntry(alias);
            }
        } catch (Exception ignored) {
            // Ignore cleanup failure.
        }
    }

    @PluginMethod
    public void isHardwareKeySupported(PluginCall call) {
        try {
            KeyStore keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER);
            keyStore.load(null);
            safeDeleteAlias(keyStore, PROBE_ALIAS);
            KeyPair pair = generateVerifiedHardwareKey(keyStore, PROBE_ALIAS);
            if (pair == null) {
                JSObject res = new JSObject();
                res.put("supported", false);
                res.put("platform", "android");
                res.put("backing", "software_only_rejected");
                res.put("reason", "Android Keystore is software-only on this device; hardware-backed TEE or StrongBox is required.");
                call.resolve(res);
                return;
            }
            String backing = inspectHardwareBacking(pair.getPrivate());
            safeDeleteAlias(keyStore, PROBE_ALIAS);
            JSObject res = new JSObject();
            res.put("supported", backing != null);
            res.put("platform", "android");
            res.put("backing", backing != null ? backing : "software_only_rejected");
            if (backing == null) {
                res.put("reason", "Android Keystore could not verify hardware-backed security level.");
            }
            call.resolve(res);
        } catch (Exception err) {
            JSObject res = new JSObject();
            res.put("supported", false);
            res.put("platform", "android");
            res.put("backing", "software_only_rejected");
            res.put("reason", err.getMessage() != null ? err.getMessage() : "Hardware-backed Keystore probe failed.");
            call.resolve(res);
        }
    }

    @PluginMethod
    public void hasHostKey(PluginCall call) {
        String hostId = call.getString("hostId", "").trim();
        if (hostId.isEmpty()) {
            call.reject("hostId is required", "invalid_argument");
            return;
        }
        try {
            KeyStore keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER);
            keyStore.load(null);
            String alias = aliasForHost(hostId);
            if (!keyStore.containsAlias(alias)) {
                JSObject res = new JSObject();
                res.put("exists", false);
                res.put("hardwareBacked", false);
                call.resolve(res);
                return;
            }
            KeyStore.Entry entry = keyStore.getEntry(alias, null);
            if (!(entry instanceof KeyStore.PrivateKeyEntry)) {
                safeDeleteAlias(keyStore, alias);
                JSObject res = new JSObject();
                res.put("exists", false);
                res.put("hardwareBacked", false);
                call.resolve(res);
                return;
            }
            KeyStore.PrivateKeyEntry pkEntry = (KeyStore.PrivateKeyEntry) entry;
            String backing = inspectHardwareBacking(pkEntry.getPrivateKey());
            if (backing == null) {
                safeDeleteAlias(keyStore, alias);
                JSObject res = new JSObject();
                res.put("exists", false);
                res.put("hardwareBacked", false);
                res.put("backing", "software_only_rejected");
                call.resolve(res);
                return;
            }
            JSObject res = new JSObject();
            res.put("exists", true);
            res.put("hardwareBacked", true);
            res.put("backing", backing);
            res.put("publicKeyPem", exportSpkiPem(pkEntry.getCertificate().getPublicKey()));
            call.resolve(res);
        } catch (Exception err) {
            call.reject(err.getMessage() != null ? err.getMessage() : "Could not inspect host key.", "hardware_key_error", err);
        }
    }

    @PluginMethod
    public void ensureHostKey(PluginCall call) {
        String hostId = call.getString("hostId", "").trim();
        if (hostId.isEmpty()) {
            call.reject("hostId is required", "invalid_argument");
            return;
        }
        try {
            KeyStore keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER);
            keyStore.load(null);
            String alias = aliasForHost(hostId);
            if (keyStore.containsAlias(alias)) {
                KeyStore.Entry entry = keyStore.getEntry(alias, null);
                if (entry instanceof KeyStore.PrivateKeyEntry) {
                    KeyStore.PrivateKeyEntry pkEntry = (KeyStore.PrivateKeyEntry) entry;
                    String existingBacking = inspectHardwareBacking(pkEntry.getPrivateKey());
                    if (existingBacking != null) {
                        JSObject res = new JSObject();
                        res.put("hostId", hostId);
                        res.put("publicKeyPem", exportSpkiPem(pkEntry.getCertificate().getPublicKey()));
                        res.put("hardwareBacked", true);
                        res.put("backing", existingBacking);
                        res.put("created", false);
                        call.resolve(res);
                        return;
                    }
                }
                safeDeleteAlias(keyStore, alias);
            }

            KeyPair pair = generateVerifiedHardwareKey(keyStore, alias);
            if (pair == null) {
                call.reject(
                    "Hardware-backed Android Keystore (TEE/StrongBox) is unavailable on this device; software-only keys are rejected. Sign in with your Host password instead.",
                    "hardware_key_unavailable"
                );
                return;
            }
            String backing = inspectHardwareBacking(pair.getPrivate());
            if (backing == null) {
                safeDeleteAlias(keyStore, alias);
                call.reject(
                    "Generated key failed hardware-backed verification and was deleted.",
                    "hardware_key_unavailable"
                );
                return;
            }
            JSObject res = new JSObject();
            res.put("hostId", hostId);
            res.put("publicKeyPem", exportSpkiPem(pair.getPublic()));
            res.put("hardwareBacked", true);
            res.put("backing", backing);
            res.put("created", true);
            call.resolve(res);
        } catch (Exception err) {
            call.reject(
                err.getMessage() != null ? err.getMessage() : "Could not generate hardware-backed host key.",
                "hardware_key_unavailable",
                err
            );
        }
    }

    @PluginMethod
    public void signPayload(PluginCall call) {
        String hostId = call.getString("hostId", "").trim();
        String payloadBase64 = call.getString("payloadBase64", "");
        if (hostId.isEmpty() || payloadBase64.isEmpty()) {
            call.reject("hostId and payloadBase64 are required", "invalid_argument");
            return;
        }
        try {
            byte[] payload = Base64.decode(payloadBase64, Base64.DEFAULT);
            KeyStore keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER);
            keyStore.load(null);
            String alias = aliasForHost(hostId);
            if (!keyStore.containsAlias(alias)) {
                call.reject("No hardware-backed key found for this Host.", "key_not_found");
                return;
            }
            KeyStore.Entry entry = keyStore.getEntry(alias, null);
            if (!(entry instanceof KeyStore.PrivateKeyEntry)) {
                safeDeleteAlias(keyStore, alias);
                call.reject("Invalid host key entry.", "key_not_found");
                return;
            }
            KeyStore.PrivateKeyEntry pkEntry = (KeyStore.PrivateKeyEntry) entry;
            String backing = inspectHardwareBacking(pkEntry.getPrivateKey());
            if (backing == null) {
                safeDeleteAlias(keyStore, alias);
                call.reject(
                    "Host key is not hardware-backed and was deleted. Sign in with your Host password instead.",
                    "hardware_key_unavailable"
                );
                return;
            }
            Signature signer = Signature.getInstance("SHA256withECDSA");
            signer.initSign(pkEntry.getPrivateKey());
            signer.update(payload);
            byte[] signatureDer = signer.sign();
            String sigBase64Url = Base64.encodeToString(
                signatureDer,
                Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING
            );
            JSObject res = new JSObject();
            res.put("hostId", hostId);
            res.put("signatureBase64Url", sigBase64Url);
            res.put("publicKeyPem", exportSpkiPem(pkEntry.getCertificate().getPublicKey()));
            res.put("hardwareBacked", true);
            res.put("backing", backing);
            call.resolve(res);
        } catch (Exception err) {
            call.reject(err.getMessage() != null ? err.getMessage() : "Hardware key signing failed.", "signing_failed", err);
        }
    }

    @PluginMethod
    public void deleteHostKey(PluginCall call) {
        String hostId = call.getString("hostId", "").trim();
        if (hostId.isEmpty()) {
            call.reject("hostId is required", "invalid_argument");
            return;
        }
        try {
            KeyStore keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER);
            keyStore.load(null);
            safeDeleteAlias(keyStore, aliasForHost(hostId));
            JSObject res = new JSObject();
            res.put("deleted", true);
            res.put("hostId", hostId);
            call.resolve(res);
        } catch (Exception err) {
            call.reject(err.getMessage() != null ? err.getMessage() : "Could not delete host key.", "hardware_key_error", err);
        }
    }
}
