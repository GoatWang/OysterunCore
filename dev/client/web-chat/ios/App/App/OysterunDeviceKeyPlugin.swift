import Capacitor
import CryptoKit
import Foundation
import LocalAuthentication
import Security

/// P851 Step 1: Hardware-backed per-Host ECDSA P-256 key plugin (iOS Secure Enclave).
/// Keys are non-exportable and bound to this device's Secure Enclave. If Secure Enclave
/// is unavailable, all enrollment/signing operations fail closed (never falling back to
/// software keys).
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
    ]

    // ASN.1 DER SubjectPublicKeyInfo (SPKI) header for uncompressed ECDSA P-256 (secp256r1) public key.
    private static let p256SpkiHeader: [UInt8] = [
        0x30, 0x59,
        0x30, 0x13,
        0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01,
        0x06, 0x08, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07,
        0x03, 0x42, 0x00,
    ]

    private static func keyTagData(for hostId: String) -> Data {
        let digest = SHA256.hash(data: Data(hostId.utf8))
        let hex = digest.map { String(format: "%02x", $0) }.joined()
        return Data("com.oysterun.p851.hostkey.\(hex)".utf8)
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

    private static func deletePrivateKey(tag: Data) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassKey,
            kSecAttrApplicationTag as String: tag,
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
        ]
        SecItemDelete(query as CFDictionary)
    }

    private static func createSecureEnclavePrivateKey(tag: Data, requireUserPresence: Bool) throws -> SecKey {
        guard SecureEnclave.isAvailable else {
            throw NSError(
                domain: "com.oysterun.devicekey",
                code: 1001,
                userInfo: [NSLocalizedDescriptionKey: "Secure Enclave hardware key storage is unavailable on this device."]
            )
        }
        var acError: Unmanaged<CFError>?
        let flags: SecAccessControlCreateFlags = requireUserPresence
            ? [.privateKeyUsage, .userPresence]
            : [.privateKeyUsage]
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

    private static func base64UrlEncode(_ data: Data) -> String {
        return data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    @objc func isHardwareKeySupported(_ call: CAPPluginCall) {
        let supported = SecureEnclave.isAvailable
        call.resolve([
            "supported": supported,
            "platform": "ios",
            "backing": supported ? "secure_enclave" : "unsupported",
            "reason": supported ? NSNull() : "Secure Enclave is not available on this device.",
        ])
    }

    @objc func hasHostKey(_ call: CAPPluginCall) {
        guard let hostId = call.getString("hostId")?.trimmingCharacters(in: .whitespacesAndNewlines), !hostId.isEmpty else {
            call.reject("hostId is required", "invalid_argument")
            return
        }
        guard SecureEnclave.isAvailable else {
            call.resolve(["exists": false, "hardwareBacked": false, "backing": "unsupported"])
            return
        }
        let tag = Self.keyTagData(for: hostId)
        guard let key = Self.findExistingPrivateKey(tag: tag),
              let pem = Self.exportSpkiPem(for: key) else {
            call.resolve(["exists": false, "hardwareBacked": true, "backing": "secure_enclave"])
            return
        }
        call.resolve([
            "exists": true,
            "hardwareBacked": true,
            "backing": "secure_enclave",
            "publicKeyPem": pem,
        ])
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
        let requireUserPresence = call.getBool("requireBiometric") ?? false
        let tag = Self.keyTagData(for: hostId)
        if let existing = Self.findExistingPrivateKey(tag: tag),
           let pem = Self.exportSpkiPem(for: existing) {
            call.resolve([
                "hostId": hostId,
                "publicKeyPem": pem,
                "hardwareBacked": true,
                "backing": "secure_enclave",
                "created": false,
            ])
            return
        }
        do {
            let created = try Self.createSecureEnclavePrivateKey(tag: tag, requireUserPresence: requireUserPresence)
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
                "created": true,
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
        let promptTitle = call.getString("promptTitle") ?? "Authenticate with Oysterun Host"
        let requireBiometricPrompt = call.getBool("requireBiometric") ?? false
        let tag = Self.keyTagData(for: hostId)

        let performSign = { (authContext: LAContext?) in
            guard let privateKey = Self.findExistingPrivateKey(tag: tag, authContext: authContext),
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
                let err = signError?.takeRetainedValue()
                call.reject(err?.localizedDescription ?? "Hardware key signing failed.", "signing_failed")
                return
            }
            call.resolve([
                "hostId": hostId,
                "signatureBase64Url": Self.base64UrlEncode(signature),
                "publicKeyPem": pem,
                "hardwareBacked": true,
                "backing": "secure_enclave",
            ])
        }

        if requireBiometricPrompt {
            let context = LAContext()
            context.localizedReason = promptTitle
            var evalError: NSError?
            if context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &evalError) {
                context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: promptTitle) { ok, err in
                    if !ok {
                        call.reject(err?.localizedDescription ?? "Authentication was cancelled.", "user_cancelled")
                        return
                    }
                    performSign(context)
                }
                return
            }
        }
        performSign(nil)
    }

    @objc func deleteHostKey(_ call: CAPPluginCall) {
        guard let hostId = call.getString("hostId")?.trimmingCharacters(in: .whitespacesAndNewlines), !hostId.isEmpty else {
            call.reject("hostId is required", "invalid_argument")
            return
        }
        Self.deletePrivateKey(tag: Self.keyTagData(for: hostId))
        call.resolve(["deleted": true, "hostId": hostId])
    }
}
