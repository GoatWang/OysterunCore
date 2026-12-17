// P403 D2: compiled with ../../App/App/OysterunPushPresentation.swift by
// scripts/test-p403-push-presentation.mjs (no Xcode test target exists).
import Foundation
import UserNotifications

var failures = 0
func check(_ name: String, _ condition: Bool) {
    print("\(condition ? "PASS" : "FAIL") \(name)")
    if !condition { failures += 1 }
}

let viewingA = URL(string: "https://host.example/app/sessions/session-a/chat")
let viewingAFocus = URL(string: "https://host.example/app/sessions/session-a/chat/?focus_event_id=%24e")
let loopA = URL(string: "https://host.example/app/sessions/session-a/loop")
let sessionsList = URL(string: "https://host.example/app/sessions")
let reply: (String) -> [AnyHashable: Any] = { ["oysterun_type": "message.assistant", "host_session_id": $0] }

typealias P = OysterunForegroundPushPresentation
check("watched Session reply: sound only", P.decide(userInfo: reply("session-a"), currentURL: viewingA) == .soundOnly)
check("watched Session reply with focus query and trailing slash: sound only", P.decide(userInfo: reply("session-a"), currentURL: viewingAFocus) == .soundOnly)
check("tool result of the watched Session: sound only", P.decide(userInfo: ["oysterun_type": "tool.result", "host_session_id": "session-a"], currentURL: viewingA) == .soundOnly)
check("other Session reply on Chat A: banner", P.decide(userInfo: reply("session-b"), currentURL: viewingA) == .bannerListSound)
check("same Session on its Loop page (not the Chat): banner", P.decide(userInfo: reply("session-a"), currentURL: loopA) == .bannerListSound)
check("reply on the Sessions list: banner", P.decide(userInfo: reply("session-a"), currentURL: sessionsList) == .bannerListSound)
check("no WebView URL: banner", P.decide(userInfo: reply("session-a"), currentURL: nil) == .bannerListSound)
check("Mail: banner", P.decide(userInfo: ["oysterun_type": "mail", "host_session_id": "session-a"], currentURL: viewingA) == .bannerListSound)
check("Agent notification: banner", P.decide(userInfo: ["oysterun_type": "cli_notification", "host_session_id": "cli-notification"], currentURL: URL(string: "https://h/app/sessions/cli-notification/chat")) == .bannerListSound)
check("test notification: banner", P.decide(userInfo: ["oysterun_type": "test", "host_session_id": "apns-test"], currentURL: URL(string: "https://h/app/sessions/apns-test/chat")) == .bannerListSound)
check("missing Session id: banner", P.decide(userInfo: ["oysterun_type": "message.assistant"], currentURL: viewingA) == .bannerListSound)
check("sound-only options are exactly [.sound]", P.soundOnly.options == [.sound])
check("banner options are [.banner, .list, .sound]", P.bannerListSound.options == [.banner, .list, .sound])
check("chat path parser rejects /app/sessions/a/chat/extra", P.chatSessionId(of: URL(string: "https://h/app/sessions/a/chat/extra")) == nil)

print(failures == 0 ? "ALL PASS" : "\(failures) FAILED")
exit(failures == 0 ? 0 : 1)
