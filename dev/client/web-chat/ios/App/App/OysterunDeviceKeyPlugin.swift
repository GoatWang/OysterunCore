import Capacitor
import CryptoKit
import Foundation
import LocalAuthentication
import Security

/// P851 Step 1 (fix-r2): Hardware-backed per-Host ECDSA P-256 key plugin (iOS Secure Enclave)
/// with MANDATORY OS user authentication (Face ID / Touch ID / device passcode).
///
/// Keys are non-exportable, bound to this device's Secure Enclave, and created with
/// `[.privateKeyUsage, .userPresence]` under a v2 tag so any pre-existing weaker v1 key
/// created without user presence is purged and requires re-enrollment. If Secure Enclave
/// or device owner authentication is unavailable, operations fail closed (never falling back
/// to software or unauthenticated keys). No private key export or key logging occurs.
@objc(OysterunDeviceKeyPlugin)
public class OysterunDeviceKeyPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "OysterunDeviceKeyPlugin"
    public let jsName = "OysterunDeviceKey"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isHardwareKeySupported", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "hasHostKey", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ensureHostKey", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "signPayload", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteHostKey", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setHostCredentialId", returnType: CAPPluginReturnPromise),
    ]

    private static let credentialIdDefaultsPrefix = "oysterun_p851_host_cred_id:"

    private static func savedCredentialId(for hostId: String) -> String? {
        let value = UserDefaults.standard.string(forKey: "\(credentialIdDefaultsPrefix)\(hostId)")
        let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? nil : trimmed
    }

    private static func saveCredentialId(_ credentialId: String?, for hostId: String) {
        let key = "\(credentialIdDefaultsPrefix)\(hostId)"
        let trimmed = credentialId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if trimmed.isEmpty {
            UserDefaults.standard.removeObject(forKey: key)
        } else {
            UserDefaults.standard.set(trimmed, forKey: key)
        }
    }

    // ASN.1 DER SubjectPublicKeyInfo (SPKI) header for uncompressed ECDSA P-256 (secp256r1) public key.
    private static let p256SpkiHeader: [UInt8] = [
        0x30, 0x59,
        0x30, 0x13,
        0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01,
        0x06, 0x08, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07,
        0x03, 0x42, 0x00,
    ]

    private static func hostDigestHex(for hostId: String) -> String {
        let digest = SHA256.hash(data: Data(hostId.utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    /// v2 tag strictly designates Secure Enclave keys created with mandatory `.userPresence`.
    private static func keyTagData(for hostId: String) -> Data {
        return Data("com.oysterun.p851.hostkey.v2.\(hostDigestHex(for: hostId))".utf8)
    }

    /// Legacy v1 tag (pre-fix-r2) that may have been created without `.userPresence`.
    private static func legacyKeyTagData(for hostId: String) -> Data {
        return Data("com.oysterun.p851.hostkey.\(hostDigestHex(for: hostId))".utf8)
    }

    private static func exportSpkiPem(for privateKey: SecKey) -> String? {
        guard let publicKey = SecKeyCopyPublicKey(privateKey) else { return nil }
        var error: Unmanaged<CFError>?
        guard let rawX963 = SecKeyCopyExternalRepresentation(publicKey, &error) as Data? else {
            return nil
        }
        guard rawX963.count == 65, rawX963.first == 0x04 else {
            return nil
        }
        var spki = Data(Self.p256SpkiHeader)
        spki.append(rawX963)
        let b64 = spki.base64EncodedString(options: [.lineLength64Characters, .endLineWithLineFeed])
        return "-----BEGIN PUBLIC KEY-----\n\(b64)\n-----END PUBLIC KEY-----\n"
    }

    private static func findExistingPrivateKey(tag: Data, authContext: LAContext? = nil) -> SecKey? {
        var query: [String: Any] = [
            kSecClass as String: kSecClassKey,
            kSecAttrApplicationTag as String: tag,
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
            kSecReturnRef as String: true,
        ]
        if let ctx = authContext {
            query[kSecUseAuthenticationContext as String] = ctx
        }
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess, let ref = item else {
            return nil
        }
        return (ref as! SecKey)
    }

    @discardableResult
    private static func deletePrivateKey(tag: Data) -> Bool {
        let query: [String: Any] = [
            kSecClass as String: kSecClassKey,
            kSecAttrApplicationTag as String: tag,
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
        ]
        let status = SecItemDelete(query as CFDictionary)
        return status == errSecSuccess
    }

    private static func purgeLegacyUnauthenticatedKey(for hostId: String) -> Bool {
        return deletePrivateKey(tag: legacyKeyTagData(for: hostId))
    }

    private static func canEvaluateDeviceOwnerAuth() -> (available: Bool, reason: String?) {
        let context = LAContext()
        var evalError: NSError?
        if context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &evalError) {
            return (true, nil)
        }
        return (
            false,
            evalError?.localizedDescription
                ?? "Device passcode or biometric authentication must be enabled to use hardware-backed keys."
        )
    }

    private static func createSecureEnclavePrivateKey(tag: Data) throws -> SecKey {
        guard SecureEnclave.isAvailable else {
            throw NSError(
                domain: "com.oysterun.devicekey",
                code: 1001,
                userInfo: [NSLocalizedDescriptionKey: "Secure Enclave hardware key storage is unavailable on this device."]
            )
        }
        let authCheck = canEvaluateDeviceOwnerAuth()
        guard authCheck.available else {
            throw NSError(
                domain: "com.oysterun.devicekey",
                code: 1004,
                userInfo: [NSLocalizedDescriptionKey: authCheck.reason ?? "Device authentication is required."]
            )
        }
        var acError: Unmanaged<CFError>?
        // Mandatory OS user presence (biometric or device passcode) on EVERY private key use.
        let flags: SecAccessControlCreateFlags = [.privateKeyUsage, .userPresence]
        guard let accessControl = SecAccessControlCreateWithFlags(
            kCFAllocatorDefault,
            kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            flags,
            &acError
        ) else {
            let detail = acError?.takeRetainedValue().localizedDescription ?? "Failed to create Secure Enclave access control."
            throw NSError(domain: "com.oysterun.devicekey", code: 1002, userInfo: [NSLocalizedDescriptionKey: detail])
        }

        let attributes: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeySizeInBits as String: 256,
            kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
            kSecPrivateKeyAttrs as String: [
                kSecAttrIsPermanent as String: true,
                kSecAttrApplicationTag as String: tag,
                kSecAttrAccessControl as String: accessControl,
            ],
        ]
        var keyError: Unmanaged<CFError>?
        guard let privateKey = SecKeyCreateRandomKey(attributes as CFDictionary, &keyError) else {
            let detail = keyError?.takeRetainedValue().localizedDescription ?? "Could not create Secure Enclave key."
            throw NSError(domain: "com.oysterun.devicekey", code: 1003, userInfo: [NSLocalizedDescriptionKey: detail])
        }
        return privateKey
    }

    private static func isCancellationError(_ error: Error?) -> Bool {
        guard let nsErr = error as NSError? else { return false }
        if nsErr.domain == LAErrorDomain {
            let code = LAError.Code(rawValue: nsErr.code)
            return code == .userCancel || code == .appCancel || code == .systemCancel
        }
        if nsErr.domain == NSOSStatusErrorDomain {
            return OSStatus(nsErr.code) == errSecUserCanceled
        }
        return false
    }

    private static func base64UrlEncode(_ data: Data) -> String {
        return data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    @objc func isHardwareKeySupported(_ call: CAPPluginCall) {
        let enclaveAvailable = SecureEnclave.isAvailable
        let authCheck = Self.canEvaluateDeviceOwnerAuth()
        let supported = enclaveAvailable && authCheck.available
        let reason: Any
        if !enclaveAvailable {
            reason = "Secure Enclave is not available on this device."
        } else if !authCheck.available {
            reason = authCheck.reason ?? "Device passcode or biometric authentication is required."
        } else {
            reason = NSNull()
        }
        call.resolve([
            "supported": supported,
            "platform": "ios",
            "backing": supported ? "secure_enclave" : "unsupported",
            "userAuthenticationRequired": true,
            "reason": reason,
        ])
    }

    @objc func hasHostKey(_ call: CAPPluginCall) {
        guard let hostId = call.getString("hostId")?.trimmingCharacters(in: .whitespacesAndNewlines), !hostId.isEmpty else {
            call.reject("hostId is required", "invalid_argument")
            return
        }
        let legacyRemoved = Self.purgeLegacyUnauthenticatedKey(for: hostId)
        guard SecureEnclave.isAvailable else {
            call.resolve([
                "exists": false,
                "hardwareBacked": false,
                "backing": "unsupported",
                "userAuthenticationRequired": true,
                "legacyKeyRemoved": legacyRemoved,
            ])
            return
        }
        let tag = Self.keyTagData(for: hostId)
        guard let key = Self.findExistingPrivateKey(tag: tag),
              let pem = Self.exportSpkiPem(for: key) else {
            call.resolve([
                "exists": false,
                "hardwareBacked": true,
                "backing": "secure_enclave",
                "userAuthenticationRequired": true,
                "legacyKeyRemoved": legacyRemoved,
            ])
            return
        }
        var payload: [String: Any] = [
            "exists": true,
            "hardwareBacked": true,
            "backing": "secure_enclave",
            "userAuthenticationRequired": true,
            "publicKeyPem": pem,
            "legacyKeyRemoved": legacyRemoved,
        ]
        if let credId = Self.savedCredentialId(for: hostId) {
            payload["credentialId"] = credId
        }
        call.resolve(payload)
    }

    @objc func ensureHostKey(_ call: CAPPluginCall) {
        guard let hostId = call.getString("hostId")?.trimmingCharacters(in: .whitespacesAndNewlines), !hostId.isEmpty else {
            call.reject("hostId is required", "invalid_argument")
            return
        }
        guard SecureEnclave.isAvailable else {
            call.reject(
                "Hardware-backed Secure Enclave keys are unavailable on this device. Sign in with your Host password instead.",
                "hardware_key_unavailable"
            )
            return
        }
        let authCheck = Self.canEvaluateDeviceOwnerAuth()
        guard authCheck.available else {
            call.reject(
                authCheck.reason ?? "Enable Face ID, Touch ID, or a device passcode to use hardware-backed keys, or sign in with your Host password.",
                "user_authentication_unavailable"
            )
            return
        }
        // Always purge any pre-existing weaker v1 key that lacked mandatory .userPresence.
        let legacyRemoved = Self.purgeLegacyUnauthenticatedKey(for: hostId)
        let tag = Self.keyTagData(for: hostId)
        if let existing = Self.findExistingPrivateKey(tag: tag),
           let pem = Self.exportSpkiPem(for: existing) {
            call.resolve([
                "hostId": hostId,
                "publicKeyPem": pem,
                "hardwareBacked": true,
                "backing": "secure_enclave",
                "userAuthenticationRequired": true,
                "created": false,
                "legacyKeyRemoved": legacyRemoved,
            ])
            return
        }
        do {
            let created = try Self.createSecureEnclavePrivateKey(tag: tag)
            guard let pem = Self.exportSpkiPem(for: created) else {
                Self.deletePrivateKey(tag: tag)
                call.reject("Failed to export public key for Secure Enclave key.", "hardware_key_error")
                return
            }
            call.resolve([
                "hostId": hostId,
                "publicKeyPem": pem,
                "hardwareBacked": true,
                "backing": "secure_enclave",
                "userAuthenticationRequired": true,
                "created": true,
                "legacyKeyRemoved": legacyRemoved,
            ])
        } catch {
            call.reject(error.localizedDescription, "hardware_key_unavailable", error)
        }
    }

    @objc func signPayload(_ call: CAPPluginCall) {
        guard let hostId = call.getString("hostId")?.trimmingCharacters(in: .whitespacesAndNewlines), !hostId.isEmpty else {
            call.reject("hostId is required", "invalid_argument")
            return
        }
        guard let payloadB64 = call.getString("payloadBase64"),
              let payloadData = Data(base64Encoded: payloadB64), !payloadData.isEmpty else {
            call.reject("payloadBase64 is required", "invalid_argument")
            return
        }
        guard SecureEnclave.isAvailable else {
            call.reject(
                "Hardware-backed Secure Enclave keys are unavailable on this device.",
                "hardware_key_unavailable"
            )
            return
        }
        let legacyRemoved = Self.purgeLegacyUnauthenticatedKey(for: hostId)
        let tag = Self.keyTagData(for: hostId)
        // Check v2 key existence before prompting so missing/upgraded keys report cleanly.
        if Self.findExistingPrivateKey(tag: tag) == nil {
            if legacyRemoved {
                call.reject(
                    "Your previous device key did not enforce OS user authentication and was removed. Pair this phone again or sign in with your Host password.",
                    "key_upgrade_required"
                )
            } else {
                call.reject("No hardware-backed key found for this Host.", "key_not_found")
            }
            return
        }

        let promptTitle = call.getString("promptTitle") ?? "Authenticate with Oysterun Host"
        let context = LAContext()
        context.localizedReason = promptTitle
        var evalError: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &evalError) else {
            call.reject(
                evalError?.localizedDescription
                    ?? "Enable Face ID, Touch ID, or a device passcode to sign with your hardware key, or use your Host password.",
                "user_authentication_unavailable"
            )
            return
        }

        // Mandatory OS user authentication on EVERY private-key signature (never bypassed).
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: promptTitle) { ok, err in
            if !ok {
                let code = Self.isCancellationError(err) ? "user_cancelled" : "authentication_failed"
                call.reject(err?.localizedDescription ?? "Authentication was cancelled.", code)
                return
            }
            guard let privateKey = Self.findExistingPrivateKey(tag: tag, authContext: context),
                  let pem = Self.exportSpkiPem(for: privateKey) else {
                call.reject("No hardware-backed key found for this Host.", "key_not_found")
                return
            }
            var signError: Unmanaged<CFError>?
            guard let signature = SecKeyCreateSignature(
                privateKey,
                .ecdsaSignatureMessageX962SHA256,
                payloadData as CFData,
                &signError
            ) as Data? else {
                let cfErr = signError?.takeRetainedValue()
                let code = Self.isCancellationError(cfErr as Error?) ? "user_cancelled" : "signing_failed"
                call.reject(cfErr?.localizedDescription ?? "Hardware key signing failed.", code)
                return
            }
            call.resolve([
                "hostId": hostId,
                "signatureBase64Url": Self.base64UrlEncode(signature),
                "publicKeyPem": pem,
                "hardwareBacked": true,
                "backing": "secure_enclave",
                "userAuthenticationRequired": true,
            ])
        }
    }

    @objc func deleteHostKey(_ call: CAPPluginCall) {
        guard let hostId = call.getString("hostId")?.trimmingCharacters(in: .whitespacesAndNewlines), !hostId.isEmpty else {
            call.reject("hostId is required", "invalid_argument")
            return
        }
        Self.deletePrivateKey(tag: Self.keyTagData(for: hostId))
        _ = Self.purgeLegacyUnauthenticatedKey(for: hostId)
        Self.saveCredentialId(nil, for: hostId)
        call.resolve(["deleted": true, "hostId": hostId])
    }

    @objc func setHostCredentialId(_ call: CAPPluginCall) {
        guard let hostId = call.getString("hostId")?.trimmingCharacters(in: .whitespacesAndNewlines), !hostId.isEmpty else {
            call.reject("hostId is required", "invalid_argument")
            return
        }
        Self.saveCredentialId(call.getString("credentialId"), for: hostId)
        call.resolve(["saved": true, "hostId": hostId])
    }
}
