import Foundation
import UserNotifications

/// P403 D2: how a push is presented while the App is in the foreground. iOS
/// pairs the sound with vibration (silent mode: vibration only).
enum OysterunForegroundPushPresentation: Equatable {
    /// A reply of the Session whose Chat is on screen: sound, no banner.
    case soundOnly
    /// Everything else: banner, Notification Center and sound.
    case bannerListSound

    var options: UNNotificationPresentationOptions {
        switch self {
        case .soundOnly:
            return [.sound]
        case .bannerListSound:
            return [.banner, .list, .sound]
        }
    }

    /// Push types that are never a Session reply: Mail, Agent `notifications
    /// send` and the Host Preferences test (Cloud `oysterun_type`).
    static let nonReplyTypes: Set<String> = ["mail", "cli_notification", "test"]

    static func decide(userInfo: [AnyHashable: Any], currentURL: URL?) -> OysterunForegroundPushPresentation {
        let type = trimmedString(userInfo["oysterun_type"])
        let sessionId = trimmedString(userInfo["host_session_id"])
        guard !sessionId.isEmpty,
              !nonReplyTypes.contains(type),
              let viewingSessionId = chatSessionId(of: currentURL) else {
            return .bannerListSound
        }
        return viewingSessionId == sessionId ? .soundOnly : .bannerListSound
    }

    /// The Session id of a `/app/sessions/<id>/chat` page, nil for any other page.
    static func chatSessionId(of url: URL?) -> String? {
        guard let path = url?.path else { return nil }
        let parts = path.split(separator: "/")
        guard parts.count == 4, parts[0] == "app", parts[1] == "sessions", parts[3] == "chat" else {
            return nil
        }
        let sessionId = parts[2].trimmingCharacters(in: .whitespaces)
        return sessionId.isEmpty ? nil : sessionId
    }

    private static func trimmedString(_ value: Any?) -> String {
        return (value as? String)?.trimmingCharacters(in: .whitespaces) ?? ""
    }
}

/// P903-I4 / N04: Validated notification tap destination matching contract.json.
struct OysterunValidatedNotificationTap: Equatable {
    let hostId: String
    let cloudStage: String
    let registrationEpoch: String?
    let route: String
}

/// P903-I4 / N04: Strict pure notification tap validator (also unit-tested directly with swiftc).
enum OysterunNotificationTapValidator {
    private static let hostIdPattern = #"^[A-Za-z0-9_-]{1,128}$"#
    private static let epochPattern = #"^[^\s\u{0000}-\u{001F}\u{007F}]{1,64}$"#
    private static let routePattern =
        #"^/app(?:/[A-Za-z0-9._~:@!$&'()*+,;=-]+)*(?:\?[A-Za-z0-9._~:@!$&'()*+,;=/?%-]*)?$"#

    static func isValidRegistrationEpoch(_ value: String) -> Bool {
        guard !value.isEmpty, value.count <= 64 else { return false }
        return value.range(of: epochPattern, options: .regularExpression) != nil
    }

    static func validate(
        userInfo: [AnyHashable: Any],
        expectedCloudStage: String? = nil,
        expectedRegistrationEpoch: String? = nil
    ) -> OysterunValidatedNotificationTap? {
        let hostId = stringValue(userInfo["oysterun_host_id"]).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !hostId.isEmpty,
              hostId.range(of: hostIdPattern, options: .regularExpression) != nil else {
            return nil
        }

        let cloudStage = stringValue(userInfo["cloud_stage"])
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
        guard cloudStage == "prod" || cloudStage == "beta" || cloudStage == "dev" else {
            return nil
        }
        if let expected = expectedCloudStage?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
           !expected.isEmpty,
           cloudStage != expected {
            return nil
        }

        // P903 contract.json (lines 18-19, 32-41): registration_epoch is an opaque 1..64 char string
        // (e.g. "ep_2b59d23531cf8c5b0ad354d5"), matched by exact string equality.
        var registrationEpoch: String? = nil
        if let rawEpoch = userInfo["registration_epoch"], !(rawEpoch is NSNull) {
            guard let strVal = rawEpoch as? String else {
                return nil
            }
            let trimmed = strVal.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                guard isValidRegistrationEpoch(trimmed) else { return nil }
                registrationEpoch = trimmed
            }
        }
        if let expectedEpoch = expectedRegistrationEpoch?.trimmingCharacters(in: .whitespacesAndNewlines),
           !expectedEpoch.isEmpty {
            guard let actualEpoch = registrationEpoch, actualEpoch == expectedEpoch else {
                return nil
            }
        }

        let rawRoute = stringValue(userInfo["oysterun_route"]).isEmpty
            ? stringValue(userInfo["url"])
            : stringValue(userInfo["oysterun_route"])
        guard isValidRelativeAppRoute(rawRoute) else {
            return nil
        }

        return OysterunValidatedNotificationTap(
            hostId: hostId,
            cloudStage: cloudStage,
            registrationEpoch: registrationEpoch,
            route: rawRoute
        )
    }

    static func isValidRelativeAppRoute(_ route: String) -> Bool {
        guard !route.isEmpty,
              !route.contains("://"),
              !route.hasPrefix("//"),
              !route.contains(".."),
              !route.contains("\\"),
              !route.contains("\n"),
              !route.contains("\r") else {
            return false
        }
        return route.range(of: routePattern, options: .regularExpression) != nil
    }

    private static func stringValue(_ raw: Any?) -> String {
        if let s = raw as? String { return s }
        if let n = raw as? NSNumber { return n.stringValue }
        return ""
    }
}

/// P902 / P903-I4: Pure native bridge gate authorization policy enforcing:
/// 1. Main-frame only, start screen or connected Host origin only.
/// 2. OysterunAppHosts: start screen only.
/// 3. OysterunDashboardAuth: Host page may only act on its OWN origin.
/// 4. OysterunDeviceKey: Host page may only query/sign its OWN bound hostId (no foreign key access/delete).
/// 5. OysterunAppAttest: Host page is DENIED loadIdentity/saveIdentity/clearIdentity/pairHostPush/attest
///    (native credential isolation); Host-scoped push calls must match its OWN bound hostId.
enum OysterunBridgeGatePolicy {
    static let isolatedCredentialDeniedHostMethods: Set<String> = [
        "loadIdentity",
        "saveIdentity",
        "clearIdentity",
        "pairHostPush",
        "attest",
    ]
    static let hostScopedPushMethods: Set<String> = [
        "getPushStatus",
        "registerPushToken",
        "issueHostScopedPushProof",
    ]
    static let hostAllowedDeviceKeyMethods: Set<String> = [
        "isHardwareKeySupported",
        "hasHostKey",
        "signPayload",
        "setHostCredentialId",
    ]

    static func isCallAllowed(
        origin: String,
        isMainFrame: Bool,
        pluginId: String,
        methodName: String,
        optionOrigin: String,
        optionHostId: String,
        startScreenOrigin: String,
        connectedOrigins: Set<String>,
        originHostMap: [String: String]
    ) -> Bool {
        guard isMainFrame else { return false }
        if origin == startScreenOrigin { return true }
        guard connectedOrigins.contains(origin) else { return false }

        if pluginId == "OysterunAppHosts" {
            return false
        }
        if pluginId == "OysterunDashboardAuth" {
            return optionOrigin == origin
        }
        if pluginId == "OysterunDeviceKey" {
            guard hostAllowedDeviceKeyMethods.contains(methodName) else {
                return false
            }
            if methodName == "isHardwareKeySupported" {
                return true
            }
            guard let boundHostId = originHostMap[origin], !boundHostId.isEmpty else {
                return false
            }
            return !optionHostId.isEmpty && optionHostId == boundHostId
        }
        if pluginId == "OysterunAppAttest" || pluginId == "OysterunAndroidPush" {
            if isolatedCredentialDeniedHostMethods.contains(methodName) {
                return false
            }
            if hostScopedPushMethods.contains(methodName) {
                guard let boundHostId = originHostMap[origin], !boundHostId.isEmpty else {
                    return false
                }
                return !optionHostId.isEmpty && optionHostId == boundHostId
            }
            return true
        }
        return true
    }
}
