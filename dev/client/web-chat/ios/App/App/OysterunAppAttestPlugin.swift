import Capacitor
import CryptoKit
import DeviceCheck
import Foundation
import Security

@objc(OysterunAppAttestPlugin)
public class OysterunAppAttestPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "OysterunAppAttestPlugin"
    public let jsName = "OysterunAppAttest"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "attest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "loadIdentity", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveIdentity", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearIdentity", returnType: CAPPluginReturnPromise)
    ]

    private let appAttestKeyAccount = "oysterun-app-attest-key-id"

    @objc func attest(_ call: CAPPluginCall) {
        guard DCAppAttestService.shared.isSupported else {
            call.reject("Apple App Attest is not supported on this device.")
            return
        }
        guard let challenge = call.getString("challenge"), !challenge.isEmpty else {
            call.reject("challenge is required.")
            return
        }

        let challengeData = Data(challenge.utf8)
        let clientDataHash = Data(SHA256.hash(data: challengeData))

        getOrCreateAppAttestKeyId { result in
            switch result {
            case .failure(let error):
                call.reject("Unable to create App Attest key: \(error.localizedDescription)")
            case .success(let keyId):
                DCAppAttestService.shared.attestKey(keyId, clientDataHash: clientDataHash) { attestationObject, error in
                    if let error = error {
                        call.reject("App Attest attestation failed: \(error.localizedDescription)")
                        return
                    }
                    guard let attestationObject = attestationObject else {
                        call.reject("App Attest returned an empty attestation object.")
                        return
                    }
                    call.resolve([
                        "app_attest_key_id": keyId,
                        "attestation_object": attestationObject.base64EncodedString()
                    ])
                }
            }
        }
    }

    @objc func loadIdentity(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty else {
            call.reject("key is required.")
            return
        }
        call.resolve([
            "identity": keychainGet(account: identityAccount(key))
        ])
    }

    @objc func saveIdentity(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty else {
            call.reject("key is required.")
            return
        }
        guard let identity = call.getString("identity"), !identity.isEmpty else {
            call.reject("identity is required.")
            return
        }
        do {
            try keychainSet(identity, account: identityAccount(key))
            call.resolve(["saved": true])
        } catch {
            call.reject("Unable to save installation identity: \(error.localizedDescription)")
        }
    }

    @objc func clearIdentity(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty else {
            call.reject("key is required.")
            return
        }
        keychainDelete(account: identityAccount(key))
        call.resolve(["cleared": true])
    }

    private func getOrCreateAppAttestKeyId(
        completion: @escaping (Result<String, Error>) -> Void
    ) {
        if let existing = keychainGet(account: appAttestKeyAccount), !existing.isEmpty {
            completion(.success(existing))
            return
        }
        DCAppAttestService.shared.generateKey { keyId, error in
            if let error = error {
                completion(.failure(error))
                return
            }
            guard let keyId = keyId, !keyId.isEmpty else {
                completion(.failure(AppAttestPluginError.emptyKeyId))
                return
            }
            do {
                try self.keychainSet(keyId, account: self.appAttestKeyAccount)
                completion(.success(keyId))
            } catch {
                completion(.failure(error))
            }
        }
    }

    private func identityAccount(_ key: String) -> String {
        "oysterun-cloud-installation-identity:\(key)"
    }

    private func keychainGet(account: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService(),
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess, let data = item as? Data else {
            return nil
        }
        return String(data: data, encoding: .utf8)
    }

    private func keychainSet(_ value: String, account: String) throws {
        let data = Data(value.utf8)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService(),
            kSecAttrAccount as String: account
        ]
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecSuccess {
            return
        }
        if status != errSecItemNotFound {
            throw AppAttestPluginError.keychainStatus(status)
        }
        var addQuery = query
        addQuery[kSecValueData as String] = data
        addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
        if addStatus != errSecSuccess {
            throw AppAttestPluginError.keychainStatus(addStatus)
        }
    }

    private func keychainDelete(account: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService(),
            kSecAttrAccount as String: account
        ]
        SecItemDelete(query as CFDictionary)
    }

    private func keychainService() -> String {
        Bundle.main.bundleIdentifier ?? "com.example.oysteruncore"
    }
}

private enum AppAttestPluginError: LocalizedError {
    case emptyKeyId
    case keychainStatus(OSStatus)

    var errorDescription: String? {
        switch self {
        case .emptyKeyId:
            return "App Attest returned an empty key id."
        case .keychainStatus(let status):
            return "Keychain returned status \(status)."
        }
    }
}

@objc(OysterunDashboardAuthPlugin)
public class OysterunDashboardAuthPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "OysterunDashboardAuthPlugin"
    public let jsName = "OysterunDashboardAuth"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "load", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise)
    ]

    @objc func load(_ call: CAPPluginCall) {
        guard let origin = normalizedOrigin(call.getString("origin")) else {
            call.reject("origin is required.")
            return
        }
        call.resolve(keychainLoad(account: dashboardTokenAccount(origin)))
    }

    @objc func save(_ call: CAPPluginCall) {
        guard let origin = normalizedOrigin(call.getString("origin")) else {
            call.reject("origin is required.")
            return
        }
        guard let token = call.getString("token"), !token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            call.reject("token is required.")
            return
        }
        do {
            try keychainSet(token, account: dashboardTokenAccount(origin))
            call.resolve(["saved": true])
        } catch {
            call.reject("Unable to save dashboard token: \(error.localizedDescription)")
        }
    }

    @objc func clear(_ call: CAPPluginCall) {
        guard let origin = normalizedOrigin(call.getString("origin")) else {
            call.reject("origin is required.")
            return
        }
        keychainDelete(account: dashboardTokenAccount(origin))
        call.resolve(["cleared": true])
    }

    private func normalizedOrigin(_ rawValue: String?) -> String? {
        guard let raw = rawValue?.trimmingCharacters(in: .whitespacesAndNewlines),
              !raw.isEmpty,
              let components = URLComponents(string: raw),
              let scheme = components.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = components.host,
              !host.isEmpty else {
            return nil
        }
        var origin = "\(scheme)://\(host)"
        if let port = components.port {
            origin += ":\(port)"
        }
        return origin
    }

    private func dashboardTokenAccount(_ origin: String) -> String {
        "oysterun-dashboard-auth:\(origin)"
    }

    private func keychainLoad(account: String) -> [String: Any] {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService(),
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        let token = (item as? Data).flatMap { String(data: $0, encoding: .utf8) }
        let classification = Self.classifyDashboardTokenLoad(status: status, token: token)
        return ["status": classification, "token": classification == "success_with_token" ? token! : ""]
    }

    // Pure classification also exercised by the native boundary test; no secret in status.
    static func classifyDashboardTokenLoad(status: OSStatus, token: String?) -> String {
        switch status {
        case errSecSuccess:
            return token?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
                ? "success_with_token" : "unexpected_error"
        case errSecItemNotFound: return "item_not_found"
        case errSecInteractionNotAllowed, errSecNotAvailable: return "temporarily_unavailable"
        default: return "unexpected_error"
        }
    }

    private func keychainSet(_ value: String, account: String) throws {
        let data = Data(value.utf8)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService(),
            kSecAttrAccount as String: account
        ]
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecSuccess {
            return
        }
        if status != errSecItemNotFound {
            throw DashboardAuthPluginError.keychainStatus(status)
        }
        var addQuery = query
        addQuery[kSecValueData as String] = data
        addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
        if addStatus != errSecSuccess {
            throw DashboardAuthPluginError.keychainStatus(addStatus)
        }
    }

    private func keychainDelete(account: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService(),
            kSecAttrAccount as String: account
        ]
        SecItemDelete(query as CFDictionary)
    }

    private func keychainService() -> String {
        Bundle.main.bundleIdentifier ?? "com.example.oysteruncore"
    }
}

private enum DashboardAuthPluginError: LocalizedError {
    case keychainStatus(OSStatus)

    var errorDescription: String? {
        switch self {
        case .keychainStatus(let status):
            return "Keychain returned status \(status)."
        }
    }
}

/// P661/P839: the APNs environment (`OysterunAPSEnvironment`) and signing Team ID
/// (`OysterunAppTeamId` / `AppIdentifierPrefix` / embedded provisioning profile)
/// this build was signed with. No private Team ID is hardcoded in public source.
@objc(OysterunAppBuildPlugin)
public class OysterunAppBuildPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "OysterunAppBuildPlugin"
    public let jsName = "OysterunAppBuild"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getBuildInfo", returnType: CAPPluginReturnPromise)
    ]

    @objc func getBuildInfo(_ call: CAPPluginCall) {
        let value = Bundle.main.object(forInfoDictionaryKey: "OysterunAPSEnvironment") as? String
        guard let environment = value, environment == "development" || environment == "production" else {
            call.reject("OysterunAPSEnvironment is missing or invalid in Info.plist.")
            return
        }
        var payload: [String: Any] = ["apsEnvironment": environment]
        if let teamId = Self.resolveSignedTeamId() {
            payload["teamId"] = teamId
        }
        call.resolve(payload)
    }

    static func normalizeTeamId(_ rawValue: String?) -> String? {
        guard var candidate = rawValue?.trimmingCharacters(in: .whitespacesAndNewlines),
              !candidate.isEmpty else {
            return nil
        }
        if candidate.hasSuffix(".") {
            candidate.removeLast()
        }
        let normalized = candidate.uppercased()
        if normalized.contains("$(") || normalized == "TEAMID1234" || normalized.count != 10 {
            return nil
        }
        guard normalized.unicodeScalars.allSatisfy({ CharacterSet.alphanumerics.contains($0) }) else {
            return nil
        }
        return normalized
    }

    private static func resolveSignedTeamId() -> String? {
        if let injected = normalizeTeamId(Bundle.main.object(forInfoDictionaryKey: "OysterunAppTeamId") as? String) {
            return injected
        }
        if let prefix = normalizeTeamId(Bundle.main.object(forInfoDictionaryKey: "AppIdentifierPrefix") as? String) {
            return prefix
        }
        if let provisionUrl = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
           let rawData = try? Data(contentsOf: provisionUrl),
           let plist = extractEmbeddedProvisioningPlist(rawData) {
            if let teamIds = plist["TeamIdentifier"] as? [String],
               let first = teamIds.compactMap(normalizeTeamId).first {
                return first
            }
            if let prefixes = plist["ApplicationIdentifierPrefix"] as? [String],
               let first = prefixes.compactMap(normalizeTeamId).first {
                return first
            }
        }
        return nil
    }

    private static func extractEmbeddedProvisioningPlist(_ data: Data) -> [String: Any]? {
        let startMarker = Data("<plist".utf8)
        let endMarker = Data("</plist>".utf8)
        guard let start = data.range(of: startMarker)?.lowerBound,
              let end = data.range(of: endMarker, in: start..<data.endIndex)?.upperBound else {
            return nil
        }
        let plistData = data.subdata(in: start..<end)
        return (try? PropertyListSerialization.propertyList(from: plistData, options: [], format: nil)) as? [String: Any]
    }
}
