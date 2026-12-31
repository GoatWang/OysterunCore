package com.oysterun.app;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Context;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.CancellationSignal;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyInfo;
import android.security.keystore.KeyPermanentlyInvalidatedException;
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
import java.util.concurrent.Executor;

/**
 * P851 Step 1 (fix-r2): Hardware-backed per-Host ECDSA P-256 key plugin (Android Keystore TEE / StrongBox)
 * with MANDATORY per-use OS user authentication (BiometricPrompt + CryptoObject).
 *
 * Mandatory fail-closed verification (Proposal §2.1, §2.3 & UAT-02):
 * 1. Requires Android API 28+ (platform BiometricPrompt + CryptoObject) and KeyguardManager.isDeviceSecure().
 * 2. Generates keys with setUserAuthenticationRequired(true) and per-use CryptoObject authentication
 *    (API 30+: setUserAuthenticationParameters(0, BIOMETRIC_STRONG | DEVICE_CREDENTIAL);
 *     API 28-29: setUserAuthenticationValidityDurationSeconds(-1)).
 * 3. After generation and before every signature, verifies KeyInfo.isInsideSecureHardware(),
 *    (API 31+) KeyInfo.getSecurityLevel() in {TRUSTED_ENVIRONMENT, STRONGBOX}, AND
 *    KeyInfo.isUserAuthenticationRequired() == true with per-use validity.
 *    Software-only or weaker unauthenticated keys are IMMEDIATELY deleted from AndroidKeyStore and rejected.
 * 4. Every signPayload call unlocks the Signature CryptoObject via OS BiometricPrompt — never signing directly.
 * No private-key export or key logging occurs.
 */
@CapacitorPlugin(name = "OysterunDeviceKey")
public class OysterunDeviceKeyPlugin extends Plugin {

    private static final String KEYSTORE_PROVIDER = "AndroidKeyStore";
    private static final String PROBE_ALIAS = "com.oysterun.p851.hwprobe";
    private static final String CRED_META_PREFS = "oysterun_p851_device_key_meta";

    private String savedCredentialId(String hostId) {
        Context ctx = getContext();
        if (ctx == null || hostId == null || hostId.isEmpty()) return null;
        String val = ctx.getSharedPreferences(CRED_META_PREFS, Context.MODE_PRIVATE).getString("cred:" + hostId, null);
        return (val == null || val.trim().isEmpty()) ? null : val.trim();
    }

    private void saveCredentialId(String hostId, String credentialId) {
        Context ctx = getContext();
        if (ctx == null || hostId == null || hostId.isEmpty()) return;
        android.content.SharedPreferences.Editor editor = ctx.getSharedPreferences(CRED_META_PREFS, Context.MODE_PRIVATE).edit();
        if (credentialId == null || credentialId.trim().isEmpty()) {
            editor.remove("cred:" + hostId);
        } else {
            editor.putString("cred:" + hostId, credentialId.trim());
        }
        editor.commit();
    }

    /**
     * Pure helper verifying whether a KeyInfo reports genuine hardware-backed key storage.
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

    /**
     * Pure helper verifying both genuine hardware backing AND mandatory per-use OS user authentication.
     */
    static boolean isHardwareBackedAndUserAuthProtected(
        boolean insideSecureHardware,
        int sdkInt,
        int securityLevel,
        boolean userAuthRequired,
        int validityDurationSeconds
    ) {
        if (!isHardwareBackedSecurityLevel(insideSecureHardware, sdkInt, securityLevel)) {
            return false;
        }
        if (!userAuthRequired) {
            return false;
        }
        // Per-use CryptoObject auth reports <= 0 (-1 on API 28-29, 0 on API 30+).
        return validityDurationSeconds <= 0;
    }

    private static final class KeyAuditResult {
        final String backing;
        final boolean hardwareBacked;
        final boolean userAuthProtected;

        KeyAuditResult(String backing, boolean hardwareBacked, boolean userAuthProtected) {
            this.backing = backing;
            this.hardwareBacked = hardwareBacked;
            this.userAuthProtected = userAuthProtected;
        }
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

    private boolean isDeviceUserAuthAvailable() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
            return false;
        }
        Context context = getContext();
        if (context == null) {
            return false;
        }
        KeyguardManager km = (KeyguardManager) context.getSystemService(Context.KEYGUARD_SERVICE);
        return km != null && km.isDeviceSecure();
    }

    private static KeyAuditResult inspectHardwareKey(PrivateKey privateKey) throws Exception {
        KeyFactory factory = KeyFactory.getInstance(privateKey.getAlgorithm(), KEYSTORE_PROVIDER);
        KeyInfo keyInfo = factory.getKeySpec(privateKey, KeyInfo.class);
        boolean insideSecureHardware = keyInfo.isInsideSecureHardware();
        int securityLevel = -1;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            securityLevel = keyInfo.getSecurityLevel();
        }
        boolean hwOk = isHardwareBackedSecurityLevel(insideSecureHardware, Build.VERSION.SDK_INT, securityLevel);
        if (!hwOk) {
            return new KeyAuditResult(null, false, false);
        }
        String backing =
            (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                    && securityLevel == KeyProperties.SECURITY_LEVEL_STRONGBOX)
                ? "strongbox"
                : "tee";
        boolean authProtected = isHardwareBackedAndUserAuthProtected(
            insideSecureHardware,
            Build.VERSION.SDK_INT,
            securityLevel,
            keyInfo.isUserAuthenticationRequired(),
            keyInfo.getUserAuthenticationValidityDurationSeconds()
        );
        return new KeyAuditResult(backing, true, authProtected);
    }

    private static KeyPair generateEcP256KeyPair(String alias, boolean tryStrongBox) throws Exception {
        KeyPairGenerator kpg = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE_PROVIDER);
        KeyGenParameterSpec.Builder builder = new KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_SIGN
        )
            .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .setUserAuthenticationRequired(true);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            builder.setUserAuthenticationParameters(
                0,
                KeyProperties.AUTH_BIOMETRIC_STRONG | KeyProperties.AUTH_DEVICE_CREDENTIAL
            );
        } else {
            // API 28-29: -1 enforces per-use CryptoObject authentication via BiometricPrompt.
            builder.setUserAuthenticationValidityDurationSeconds(-1);
        }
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
            return null;
        }
        KeyAuditResult audit = inspectHardwareKey(pair.getPrivate());
        if (!audit.hardwareBacked || !audit.userAuthProtected) {
            // Fail closed: immediately purge any software-only or unauthenticated key.
            safeDeleteAlias(keyStore, alias);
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

    private static boolean isBiometricCancelCode(int errorCode) {
        return errorCode == BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED
            || errorCode == BiometricPrompt.BIOMETRIC_ERROR_CANCELED;
    }

    @PluginMethod
    public void isHardwareKeySupported(PluginCall call) {
        if (!isDeviceUserAuthAvailable()) {
            JSObject res = new JSObject();
            res.put("supported", false);
            res.put("platform", "android");
            res.put("backing", "unsupported");
            res.put("userAuthenticationRequired", true);
            res.put(
                "reason",
                Build.VERSION.SDK_INT < Build.VERSION_CODES.P
                    ? "Android 9 (API 28) or newer is required for OS-authenticated hardware keys."
                    : "Enable a screen lock (biometric, PIN, pattern, or password) to use hardware-backed keys."
            );
            call.resolve(res);
            return;
        }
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
                res.put("userAuthenticationRequired", true);
                res.put(
                    "reason",
                    "Android Keystore could not create a user-authenticated hardware-backed (TEE/StrongBox) key on this device."
                );
                call.resolve(res);
                return;
            }
            KeyAuditResult audit = inspectHardwareKey(pair.getPrivate());
            safeDeleteAlias(keyStore, PROBE_ALIAS);
            boolean supported = audit.hardwareBacked && audit.userAuthProtected && audit.backing != null;
            JSObject res = new JSObject();
            res.put("supported", supported);
            res.put("platform", "android");
            res.put("backing", supported ? audit.backing : "software_only_rejected");
            res.put("userAuthenticationRequired", true);
            if (!supported) {
                res.put("reason", "Android Keystore could not verify hardware-backed user-authenticated security level.");
            }
            call.resolve(res);
        } catch (Exception err) {
            JSObject res = new JSObject();
            res.put("supported", false);
            res.put("platform", "android");
            res.put("backing", "software_only_rejected");
            res.put("userAuthenticationRequired", true);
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
                res.put("userAuthenticationRequired", true);
                call.resolve(res);
                return;
            }
            KeyStore.Entry entry = keyStore.getEntry(alias, null);
            if (!(entry instanceof KeyStore.PrivateKeyEntry)) {
                safeDeleteAlias(keyStore, alias);
                JSObject res = new JSObject();
                res.put("exists", false);
                res.put("hardwareBacked", false);
                res.put("userAuthenticationRequired", true);
                call.resolve(res);
                return;
            }
            KeyStore.PrivateKeyEntry pkEntry = (KeyStore.PrivateKeyEntry) entry;
            KeyAuditResult audit = inspectHardwareKey(pkEntry.getPrivateKey());
            if (!audit.hardwareBacked || !audit.userAuthProtected) {
                // Purge software-only or weaker pre-existing key that lacks OS user auth.
                safeDeleteAlias(keyStore, alias);
                JSObject res = new JSObject();
                res.put("exists", false);
                res.put("hardwareBacked", audit.hardwareBacked);
                res.put("backing", audit.hardwareBacked ? audit.backing : "software_only_rejected");
                res.put("userAuthenticationRequired", true);
                res.put("legacyKeyRemoved", audit.hardwareBacked && !audit.userAuthProtected);
                call.resolve(res);
                return;
            }
            JSObject res = new JSObject();
            res.put("exists", true);
            res.put("hardwareBacked", true);
            res.put("backing", audit.backing);
            res.put("userAuthenticationRequired", true);
            res.put("publicKeyPem", exportSpkiPem(pkEntry.getCertificate().getPublicKey()));
            String credId = savedCredentialId(hostId);
            if (credId != null) {
                res.put("credentialId", credId);
            }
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
        if (!isDeviceUserAuthAvailable()) {
            call.reject(
                "Enable a device screen lock (biometric, PIN, pattern, or password) to use hardware-backed keys, or sign in with your Host password.",
                "user_authentication_unavailable"
            );
            return;
        }
        try {
            KeyStore keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER);
            keyStore.load(null);
            String alias = aliasForHost(hostId);
            boolean legacyKeyRemoved = false;
            if (keyStore.containsAlias(alias)) {
                KeyStore.Entry entry = keyStore.getEntry(alias, null);
                if (entry instanceof KeyStore.PrivateKeyEntry) {
                    KeyStore.PrivateKeyEntry pkEntry = (KeyStore.PrivateKeyEntry) entry;
                    KeyAuditResult audit = inspectHardwareKey(pkEntry.getPrivateKey());
                    if (audit.hardwareBacked && audit.userAuthProtected && audit.backing != null) {
                        JSObject res = new JSObject();
                        res.put("hostId", hostId);
                        res.put("publicKeyPem", exportSpkiPem(pkEntry.getCertificate().getPublicKey()));
                        res.put("hardwareBacked", true);
                        res.put("backing", audit.backing);
                        res.put("userAuthenticationRequired", true);
                        res.put("created", false);
                        call.resolve(res);
                        return;
                    }
                    if (audit.hardwareBacked && !audit.userAuthProtected) {
                        legacyKeyRemoved = true;
                    }
                }
                // Replace weaker/unauthenticated or invalid entry with a fresh user-auth hardware key.
                safeDeleteAlias(keyStore, alias);
            }

            KeyPair pair = generateVerifiedHardwareKey(keyStore, alias);
            if (pair == null) {
                call.reject(
                    "Hardware-backed Android Keystore (TEE/StrongBox) with OS user authentication is unavailable on this device; software-only keys are rejected. Sign in with your Host password instead.",
                    "hardware_key_unavailable"
                );
                return;
            }
            KeyAuditResult audit = inspectHardwareKey(pair.getPrivate());
            if (!audit.hardwareBacked || !audit.userAuthProtected || audit.backing == null) {
                safeDeleteAlias(keyStore, alias);
                call.reject(
                    "Generated key failed hardware-backed user-authentication verification and was deleted.",
                    "hardware_key_unavailable"
                );
                return;
            }
            JSObject res = new JSObject();
            res.put("hostId", hostId);
            res.put("publicKeyPem", exportSpkiPem(pair.getPublic()));
            res.put("hardwareBacked", true);
            res.put("backing", audit.backing);
            res.put("userAuthenticationRequired", true);
            res.put("created", true);
            res.put("legacyKeyRemoved", legacyKeyRemoved);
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
        final String hostId = call.getString("hostId", "").trim();
        final String payloadBase64 = call.getString("payloadBase64", "");
        final String promptTitle = call.getString("promptTitle", "Authenticate with Oysterun Host");
        if (hostId.isEmpty() || payloadBase64.isEmpty()) {
            call.reject("hostId and payloadBase64 are required", "invalid_argument");
            return;
        }
        if (!isDeviceUserAuthAvailable()) {
            call.reject(
                "Enable a device screen lock (biometric, PIN, pattern, or password) to authenticate with your hardware key, or sign in with your Host password.",
                "user_authentication_unavailable"
            );
            return;
        }
        final Activity activity = getActivity();
        if (activity == null || activity.isFinishing()) {
            call.reject("Unable to display OS authentication prompt right now.", "authentication_failed");
            return;
        }
        try {
            final byte[] payload = Base64.decode(payloadBase64, Base64.DEFAULT);
            if (payload == null || payload.length == 0) {
                call.reject("payloadBase64 is empty", "invalid_argument");
                return;
            }
            final KeyStore keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER);
            keyStore.load(null);
            final String alias = aliasForHost(hostId);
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
            final KeyStore.PrivateKeyEntry pkEntry = (KeyStore.PrivateKeyEntry) entry;
            final KeyAuditResult audit = inspectHardwareKey(pkEntry.getPrivateKey());
            if (!audit.hardwareBacked || audit.backing == null) {
                safeDeleteAlias(keyStore, alias);
                call.reject(
                    "Host key is not hardware-backed and was deleted. Sign in with your Host password instead.",
                    "hardware_key_unavailable"
                );
                return;
            }
            if (!audit.userAuthProtected) {
                // Pre-existing weaker key without OS user auth: purge and require re-enrollment.
                safeDeleteAlias(keyStore, alias);
                call.reject(
                    "Your previous device key did not enforce OS user authentication and was removed. Pair this phone again or sign in with your Host password.",
                    "key_upgrade_required"
                );
                return;
            }

            final Signature signer = Signature.getInstance("SHA256withECDSA");
            try {
                signer.initSign(pkEntry.getPrivateKey());
            } catch (KeyPermanentlyInvalidatedException invalidated) {
                safeDeleteAlias(keyStore, alias);
                call.reject(
                    "Your device hardware key was invalidated after a lock-screen or biometric change. Pair this phone again or sign in with your Host password.",
                    "key_invalidated",
                    invalidated
                );
                return;
            }

            final String publicKeyPem = exportSpkiPem(pkEntry.getCertificate().getPublicKey());
            final String backing = audit.backing;
            final BiometricPrompt.CryptoObject cryptoObject = new BiometricPrompt.CryptoObject(signer);
            final Executor mainExecutor = activity.getMainExecutor();
            final CancellationSignal cancellationSignal = new CancellationSignal();

            activity.runOnUiThread(() -> {
                try {
                    BiometricPrompt.Builder promptBuilder = new BiometricPrompt.Builder(activity)
                        .setTitle(promptTitle != null && !promptTitle.trim().isEmpty() ? promptTitle.trim() : "Authenticate with Oysterun Host")
                        .setDescription("Confirm your identity to sign with this device's hardware key.");

                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        promptBuilder.setAllowedAuthenticators(
                            BiometricManager.Authenticators.BIOMETRIC_STRONG
                                | BiometricManager.Authenticators.DEVICE_CREDENTIAL
                        );
                    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        promptBuilder.setDeviceCredentialAllowed(true);
                    } else {
                        promptBuilder.setNegativeButton(
                            "Cancel",
                            mainExecutor,
                            (dialog, which) -> call.reject("Authentication was cancelled.", "user_cancelled")
                        );
                    }

                    BiometricPrompt prompt = promptBuilder.build();
                    prompt.authenticate(
                        cryptoObject,
                        cancellationSignal,
                        mainExecutor,
                        new BiometricPrompt.AuthenticationCallback() {
                            @Override
                            public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                                try {
                                    BiometricPrompt.CryptoObject unlocked = result != null ? result.getCryptoObject() : null;
                                    Signature unlockedSigner = unlocked != null ? unlocked.getSignature() : null;
                                    if (unlockedSigner == null) {
                                        call.reject("OS authentication did not unlock the hardware signing key.", "signing_failed");
                                        return;
                                    }
                                    unlockedSigner.update(payload);
                                    byte[] signatureDer = unlockedSigner.sign();
                                    String sigBase64Url = Base64.encodeToString(
                                        signatureDer,
                                        Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING
                                    );
                                    JSObject res = new JSObject();
                                    res.put("hostId", hostId);
                                    res.put("signatureBase64Url", sigBase64Url);
                                    res.put("publicKeyPem", publicKeyPem);
                                    res.put("hardwareBacked", true);
                                    res.put("backing", backing);
                                    res.put("userAuthenticationRequired", true);
                                    call.resolve(res);
                                } catch (Exception signErr) {
                                    call.reject(
                                        signErr.getMessage() != null ? signErr.getMessage() : "Hardware key signing failed.",
                                        "signing_failed",
                                        signErr
                                    );
                                }
                            }

                            @Override
                            public void onAuthenticationError(int errorCode, CharSequence errString) {
                                String code = isBiometricCancelCode(errorCode) ? "user_cancelled" : "authentication_failed";
                                String msg = errString != null && errString.length() > 0
                                    ? errString.toString()
                                    : (isBiometricCancelCode(errorCode) ? "Authentication was cancelled." : "OS authentication failed.");
                                call.reject(msg, code);
                            }

                            @Override
                            public void onAuthenticationFailed() {
                                // BiometricPrompt stays open for retry until success, cancel, or lockout error.
                            }
                        }
                    );
                } catch (Exception promptErr) {
                    call.reject(
                        promptErr.getMessage() != null ? promptErr.getMessage() : "Could not launch OS authentication prompt.",
                        "authentication_failed",
                        promptErr
                    );
                }
            });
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
            saveCredentialId(hostId, null);
            JSObject res = new JSObject();
            res.put("deleted", true);
            res.put("hostId", hostId);
            call.resolve(res);
        } catch (Exception err) {
            call.reject(err.getMessage() != null ? err.getMessage() : "Could not delete host key.", "hardware_key_error", err);
        }
    }

    @PluginMethod
    public void setHostCredentialId(PluginCall call) {
        String hostId = call.getString("hostId", "").trim();
        if (hostId.isEmpty()) {
            call.reject("hostId is required", "invalid_argument");
            return;
        }
        saveCredentialId(hostId, call.getString("credentialId", ""));
        JSObject res = new JSObject();
        res.put("saved", true);
        res.put("hostId", hostId);
        call.resolve(res);
    }
}
