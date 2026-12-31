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
        CAPPluginMethod(name: "clearIdentity", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ensureInstallation", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getPushStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "registerPushToken", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "issueHostScopedPushProof", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pairHostPush", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "syncTrustedHostPushMetadata", returnType: CAPPluginReturnPromise)
    ]

    private let appAttestKeyAccount = "oysterun-app-attest-key-id"
    private static let trustedCloudOrigin = "https://api.oysterun.com"
    private static let epochDefaultsPrefix = "oysterun_push_reg_epoch_str:"
    private static let hostStageDefaultsPrefix = "oysterun_push_host_stage:"
    private static let hostEpochDefaultsPrefix = "oysterun_push_host_epoch:"

    static func knownHostPushMetadata(hostId: String) -> (cloudStage: String?, registrationEpoch: String?)? {
        let cleanHost = hostId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanHost.isEmpty else { return nil }
        let rawStage = UserDefaults.standard.string(forKey: "\(hostStageDefaultsPrefix)\(cleanHost)")?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
        let stage: String? = (rawStage == "prod" || rawStage == "beta" || rawStage == "dev") ? rawStage : nil
        let rawEpoch = UserDefaults.standard.string(forKey: "\(hostEpochDefaultsPrefix)\(cleanHost)")?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        var epoch: String? = (rawEpoch != nil && OysterunNotificationTapValidator.isValidRegistrationEpoch(rawEpoch!))
            ? rawEpoch
            : nil
        if epoch == nil, let s = stage {
            epoch = knownRegistrationEpoch(hostId: cleanHost, cloudStage: s)
        }
        if stage == nil && epoch == nil { return nil }
        return (cloudStage: stage, registrationEpoch: epoch)
    }

    static func knownRegistrationEpoch(hostId: String, cloudStage: String) -> String? {
        let key = "\(epochDefaultsPrefix)\(normalizeStage(cloudStage)):\(hostId)"
        guard let raw = UserDefaults.standard.string(forKey: key) else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return OysterunNotificationTapValidator.isValidRegistrationEpoch(trimmed) ? trimmed : nil
    }

    static func recordHostPushMetadata(hostId: String, cloudStage: String?, registrationEpoch: String?) {
        let cleanHost = hostId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanHost.isEmpty else { return }
        let rawStage = (cloudStage ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let validStage = rawStage == "prod" || rawStage == "beta" || rawStage == "dev"
        let trimmedEpoch = (registrationEpoch ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let validEpoch = OysterunNotificationTapValidator.isValidRegistrationEpoch(trimmedEpoch)
        if validStage {
            UserDefaults.standard.set(rawStage, forKey: "\(hostStageDefaultsPrefix)\(cleanHost)")
        }
        if validEpoch {
            UserDefaults.standard.set(trimmedEpoch, forKey: "\(hostEpochDefaultsPrefix)\(cleanHost)")
            if validStage {
                UserDefaults.standard.set(trimmedEpoch, forKey: "\(epochDefaultsPrefix)\(rawStage):\(cleanHost)")
            }
        }
    }

    private static func recordRegistrationEpoch(_ epoch: String, hostId: String, cloudStage: String) {
        recordHostPushMetadata(hostId: hostId, cloudStage: cloudStage, registrationEpoch: epoch)
    }

    @objc func syncTrustedHostPushMetadata(_ call: CAPPluginCall) {
        guard let hostId = call.getString("hostId")?.trimmingCharacters(in: .whitespacesAndNewlines),
              !hostId.isEmpty else {
            call.reject("hostId is required.")
            return
        }
        Self.recordHostPushMetadata(
            hostId: hostId,
            cloudStage: call.getString("cloudStage"),
            registrationEpoch: call.getString("registrationEpoch")
        )
        call.resolve(["ok": true])
    }

    private static func normalizeStage(_ raw: String?) -> String {
        let s = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return (s == "beta" || s == "dev") ? s : "prod"
    }

    private static func trustedCloudURL(path: String, stage: String) -> URL? {
        var components = URLComponents(string: "\(trustedCloudOrigin)\(path)")
        if stage != "prod" {
            var items = components?.queryItems ?? []
            items.append(URLQueryItem(name: "oysterun_stage", value: stage))
            components?.queryItems = items
        }
        return components?.url
    }

    private func canonicalIdentityKey(stage: String) -> String {
        "oysterun-cloud-installation-identity-v1:\(stage):\(Self.trustedCloudOrigin)"
    }

    private func loadStoredInstallation(stage: String) -> (id: String, credential: String)? {
        guard let raw = keychainGet(account: identityAccount(canonicalIdentityKey(stage: stage))),
              let data = raw.data(using: .utf8),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = json["installation_id"] as? String, !id.isEmpty,
              let cred = json["installation_credential"] as? String, !cred.isEmpty else {
            return nil
        }
        return (id: id, credential: cred)
    }

    private func saveStoredInstallation(stage: String, id: String, credential: String) throws {
        let payload: [String: Any] = [
            "installation_id": id,
            "installation_credential": credential,
        ]
        let data = try JSONSerialization.data(withJSONObject: payload)
        guard let raw = String(data: data, encoding: .utf8) else {
            throw AppAttestPluginError.emptyKeyId
        }
        try keychainSet(raw, account: identityAccount(canonicalIdentityKey(stage: stage)))
    }

    private func cloudRequest(
        path: String,
        stage: String,
        method: String,
        bearer: String? = nil,
        body: [String: Any]? = nil,
        completion: @escaping (Int, [String: Any], HTTPURLResponse?, Error?) -> Void
    ) {
        guard let url = Self.trustedCloudURL(path: path, stage: stage) else {
            completion(0, [:], nil, NSError(domain: "oysterun.cloud", code: -1, userInfo: [NSLocalizedDescriptionKey: "Invalid Cloud URL"]))
            return
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let bearer = bearer, !bearer.isEmpty {
            request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization")
        }
        if let body = body {
            request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        }
        URLSession.shared.dataTask(with: request) { data, response, error in
            let http = response as? HTTPURLResponse
            let status = http?.statusCode ?? 0
            let json = (data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]) ?? [:]
            completion(status, json, http, error)
        }.resume()
    }

    private func ensureNativeInstallationInternal(
        stage: String,
        bundleId: String,
        teamId: String?,
        forceRotate: Bool = false,
        completion: @escaping (Result<(id: String, credential: String), Error>) -> Void
    ) {
        if !forceRotate, let existing = loadStoredInstallation(stage: stage) {
            completion(.success(existing))
            return
        }
        guard DCAppAttestService.shared.isSupported else {
            completion(.failure(NSError(domain: "oysterun.attest", code: 1, userInfo: [NSLocalizedDescriptionKey: "Apple App Attest is not supported on this device."])))
            return
        }
        cloudRequest(path: "/api/app-installations/challenge", stage: stage, method: "POST", body: [:]) { status, json, _, err in
            if let err = err {
                completion(.failure(err))
                return
            }
            guard status >= 200 && status < 300,
                  let challengeId = json["challenge_id"] as? String, !challengeId.isEmpty,
                  let challenge = json["challenge"] as? String, !challenge.isEmpty else {
                completion(.failure(NSError(domain: "oysterun.cloud", code: status, userInfo: [NSLocalizedDescriptionKey: "Could not obtain App Attest challenge."])))
                return
            }
            let clientDataHash = Data(SHA256.hash(data: Data(challenge.utf8)))
            self.getOrCreateAppAttestKeyId { keyRes in
                switch keyRes {
                case .failure(let error):
                    completion(.failure(error))
                case .success(let keyId):
                    DCAppAttestService.shared.attestKey(keyId, clientDataHash: clientDataHash) { attestObj, attestErr in
                        if let attestErr = attestErr {
                            completion(.failure(attestErr))
                            return
                        }
                        guard let attestObj = attestObj else {
                            completion(.failure(AppAttestPluginError.emptyKeyId))
                            return
                        }
                        var regBody: [String: Any] = [
                            "challenge_id": challengeId,
                            "challenge": challenge,
                            "platform": "ios",
                            "bundle_id": bundleId,
                            "app_attest_key_id": keyId,
                            "attestation_object": attestObj.base64EncodedString(),
                        ]
                        if let team = teamId, !team.isEmpty {
                            regBody["team_id"] = team
                        }
                        self.cloudRequest(path: "/api/app-installations/register", stage: stage, method: "POST", body: regBody) { regStatus, regJson, _, regErr in
                            if let regErr = regErr {
                                completion(.failure(regErr))
                                return
                            }
                            guard regStatus >= 200 && regStatus < 300,
                                  let instId = regJson["installation_id"] as? String, !instId.isEmpty,
                                  let instCred = regJson["installation_credential"] as? String, !instCred.isEmpty else {
                                completion(.failure(NSError(domain: "oysterun.cloud", code: regStatus, userInfo: [NSLocalizedDescriptionKey: "Cloud installation registration failed."])))
                                return
                            }
                            do {
                                try self.saveStoredInstallation(stage: stage, id: instId, credential: instCred)
                                completion(.success((id: instId, credential: instCred)))
                            } catch {
                                completion(.failure(error))
                            }
                        }
                    }
                }
            }
        }
    }

    @objc func ensureInstallation(_ call: CAPPluginCall) {
        let stage = Self.normalizeStage(call.getString("cloudStage"))
        let bundleId = call.getString("bundleId") ?? (Bundle.main.bundleIdentifier ?? "")
        let teamId = call.getString("teamId")
        ensureNativeInstallationInternal(stage: stage, bundleId: bundleId, teamId: teamId) { result in
            switch result {
            case .failure(let err):
                call.reject(err.localizedDescription)
            case .success(let inst):
                // P903-I4: NEVER return installation_credential to web JS.
                call.resolve([
                    "installation_id": inst.id,
                    "cloud_stage": stage,
                    "registered": true,
                ])
            }
        }
    }

    @objc func getPushStatus(_ call: CAPPluginCall) {
        guard let hostId = call.getString("hostId")?.trimmingCharacters(in: .whitespacesAndNewlines), !hostId.isEmpty else {
            call.reject("hostId is required.")
            return
        }
        let stage = Self.normalizeStage(call.getString("cloudStage"))
        guard let inst = loadStoredInstallation(stage: stage) else {
            call.resolve(["status": "missing", "reason": "host_not_paired"])
            return
        }
        let encodedHost = hostId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? hostId
        cloudRequest(path: "/api/push/status?host_id=\(encodedHost)", stage: stage, method: "GET", bearer: inst.credential) { status, json, http, err in
            if let err = err {
                call.reject(err.localizedDescription)
                return
            }
            if status == 403 {
                let errCode = http?.value(forHTTPHeaderField: "x-oysterun-error-code") ?? (json["detail"] as? String ?? "")
                if errCode == "host_pairing_revoked" {
                    call.resolve([
                        "status": "pairing_required",
                        "reason": "host_pairing_revoked",
                        "installation_id": inst.id,
                    ])
                } else {
                    call.resolve([
                        "status": "missing",
                        "reason": "host_not_paired",
                        "installation_id": inst.id,
                    ])
                }
                return
            }
            guard status >= 200 && status < 300 else {
                call.reject("Cloud push status failed (\(status)).")
                return
            }
            if let epoch = json["registration_epoch"] as? String {
                Self.recordRegistrationEpoch(epoch, hostId: hostId, cloudStage: stage)
            }
            var responseJson = json
            if responseJson["installation_id"] == nil {
                responseJson["installation_id"] = inst.id
            }
            call.resolve(responseJson)
        }
    }

    @objc func registerPushToken(_ call: CAPPluginCall) {
        guard let hostId = call.getString("hostId")?.trimmingCharacters(in: .whitespacesAndNewlines), !hostId.isEmpty else {
            call.reject("hostId is required.")
            return
        }
        let stage = Self.normalizeStage(call.getString("cloudStage"))
        let permissionState = call.getString("permissionState") ?? "authorized"
        let topic = call.getString("topic") ?? (Bundle.main.bundleIdentifier ?? "")
        let environment = call.getString("environment") ?? "production"
        let token = call.getString("token")
        guard let inst = loadStoredInstallation(stage: stage) else {
            if permissionState == "denied" {
                call.resolve(["status": "removed", "token_hash_prefix": NSNull()])
            } else {
                call.reject("host_not_paired", "host_not_paired")
            }
            return
        }
        var body: [String: Any] = [
            "host_id": hostId,
            "transport": "apns",
            "topic": topic,
            "environment": environment,
            "permission_state": permissionState,
        ]
        if let t = token, !t.isEmpty {
            body["apns_token"] = t
        }
        // P903-I4: NEVER calls /api/host-installations/pair from registerPushToken.
        cloudRequest(path: "/api/push/register", stage: stage, method: "POST", bearer: inst.credential, body: body) { status, json, http, err in
            if let err = err {
                call.reject(err.localizedDescription)
                return
            }
            if status == 403 {
                let errCode = http?.value(forHTTPHeaderField: "x-oysterun-error-code") ?? (json["detail"] as? String ?? "")
                if permissionState == "denied" {
                    call.resolve(["status": "removed", "token_hash_prefix": NSNull()])
                } else {
                    call.reject(errCode.isEmpty ? "host_not_paired" : errCode, errCode.isEmpty ? "host_not_paired" : errCode)
                }
                return
            }
            guard status >= 200 && status < 300 else {
                call.reject("Cloud push register failed (\(status)).")
                return
            }
            if let epoch = json["registration_epoch"] as? String {
                Self.recordRegistrationEpoch(epoch, hostId: hostId, cloudStage: stage)
            }
            call.resolve(json)
        }
    }

    @objc func issueHostScopedPushProof(_ call: CAPPluginCall) {
        guard let hostId = call.getString("hostId")?.trimmingCharacters(in: .whitespacesAndNewlines), !hostId.isEmpty else {
            call.reject("hostId is required.")
            return
        }
        let stage = Self.normalizeStage(call.getString("cloudStage"))
        let purpose = call.getString("purpose") ?? "push_register"
        guard let inst = loadStoredInstallation(stage: stage) else {
            call.reject("Installation identity is not registered yet.")
            return
        }
        let nonce = UUID().uuidString.replacingOccurrences(of: "-", with: "")
        let expiresAt = ISO8601DateFormatter().string(from: Date().addingTimeInterval(120))
        let material = "\(inst.id):\(hostId):\(stage):\(purpose):\(nonce):\(expiresAt)"
        let key = SymmetricKey(data: Data(inst.credential.utf8))
        let mac = HMAC<SHA256>.authenticationCode(for: Data(material.utf8), using: key)
        let proofHex = mac.map { String(format: "%02x", $0) }.joined()
        let shortCode = String(proofHex.prefix(8)).uppercased()
        call.resolve([
            "host_id": hostId,
            "cloud_stage": stage,
            "installation_id": inst.id,
            "proof_token": "\(nonce).\(proofHex)",
            "short_code": shortCode,
            "expires_at": expiresAt,
        ])
    }

    /// Start-screen ONLY (blocked from Host origins by OysterunBridgeGate).
    @objc func pairHostPush(_ call: CAPPluginCall) {
        guard let hostId = call.getString("hostId")?.trimmingCharacters(in: .whitespacesAndNewlines), !hostId.isEmpty,
              let regToken = call.getString("notificationRegistrationToken")?.trimmingCharacters(in: .whitespacesAndNewlines), !regToken.isEmpty else {
            call.reject("hostId and notificationRegistrationToken are required.")
            return
        }
        let stage = Self.normalizeStage(call.getString("cloudStage"))
        let purpose = call.getString("purpose") ?? "push_only"
        let allowUpgrade = call.getBool("allowUpgradeFromPushOnly") ?? false
        let bundleId = Bundle.main.bundleIdentifier ?? ""
        ensureNativeInstallationInternal(stage: stage, bundleId: bundleId, teamId: nil) { result in
            switch result {
            case .failure(let err):
                call.reject(err.localizedDescription)
            case .success(let inst):
                var pairBody: [String: Any] = [
                    "host_id": hostId,
                    "notification_registration_token": regToken,
                    "purpose": purpose,
                ]
                if purpose == "managed" && allowUpgrade {
                    pairBody["allow_upgrade_from_push_only"] = true
                }
                self.cloudRequest(path: "/api/host-installations/pair", stage: stage, method: "POST", bearer: inst.credential, body: pairBody) { status, json, _, err in
                    if let err = err {
                        call.reject(err.localizedDescription)
                        return
                    }
                    guard status >= 200 && status < 300 else {
                        call.reject("Cloud host push pairing failed (\(status)).")
                        return
                    }
                    if let epoch = json["registration_epoch"] as? String {
                        Self.recordRegistrationEpoch(epoch, hostId: hostId, cloudStage: stage)
                    }
                    call.resolve(json)
                }
            }
        }
    }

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
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "enqueuePendingLogout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listPendingLogouts", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removePendingLogout", returnType: CAPPluginReturnPromise)
    ]

    private let pendingLogoutsAccount = "oysterun-pending-logouts-v1"

    private func loadPendingLogoutsArray() -> [[String: Any]] {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService(),
            kSecAttrAccount as String: pendingLogoutsAccount,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess,
              let data = item as? Data,
              let list = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
            return []
        }
        return list
    }

    private func savePendingLogoutsArray(_ list: [[String: Any]]) throws {
        if list.isEmpty {
            keychainDelete(account: pendingLogoutsAccount)
            return
        }
        let data = try JSONSerialization.data(withJSONObject: list)
        guard let raw = String(data: data, encoding: .utf8) else { return }
        try keychainSet(raw, account: pendingLogoutsAccount)
    }

    @objc func enqueuePendingLogout(_ call: CAPPluginCall) {
        guard let origin = normalizedOrigin(call.getString("origin")) else {
            call.reject("origin is required.")
            return
        }
        let token = (call.getString("token") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !token.isEmpty else {
            call.resolve(["queued": false])
            return
        }
        let hostId = (call.getString("hostId") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        var list = loadPendingLogoutsArray()
        if list.count >= 20 { list = Array(list.suffix(19)) }
        let id = UUID().uuidString
        list.append([
            "id": id,
            "origin": origin,
            "token": token,
            "hostId": hostId,
            "queuedAt": Int(Date().timeIntervalSince1970 * 1000)
        ])
        do {
            try savePendingLogoutsArray(list)
            call.resolve(["queued": true, "id": id])
        } catch {
            call.reject("Unable to persist pending logout: \(error.localizedDescription)")
        }
    }

    @objc func listPendingLogouts(_ call: CAPPluginCall) {
        let filterOrigin = normalizedOrigin(call.getString("origin"))
        let list = loadPendingLogoutsArray().filter { entry in
            guard let filter = filterOrigin else { return true }
            return (entry["origin"] as? String) == filter
        }
        call.resolve(["entries": list])
    }

    @objc func removePendingLogout(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), !id.isEmpty else {
            call.reject("id is required.")
            return
        }
        let filterOrigin = normalizedOrigin(call.getString("origin"))
        let remaining = loadPendingLogoutsArray().filter { entry in
            guard (entry["id"] as? String) == id else { return true }
            if let filter = filterOrigin, (entry["origin"] as? String) != filter { return true }
            return false
        }
        do {
            try savePendingLogoutsArray(remaining)
            call.resolve(["removed": true])
        } catch {
            call.reject("Unable to update pending logouts: \(error.localizedDescription)")
        }
    }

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
