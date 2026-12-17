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
