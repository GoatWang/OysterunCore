import Capacitor
import AppPlugin
import UIKit
import UserNotifications
import WebKit

class MainViewController: CAPBridgeViewController {
    private var pushPresentationHandler: OysterunPushPresentationHandler?
    private let keyboardPlugin = OysterunKeyboardPlugin()
    private var hostPageWatcher: OysterunHostPageWatcher?
    private var fullscreenObservation: NSKeyValueObservation?

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        holdWebViewInRootView()
        bridge?.registerPluginInstance(AppPlugin())
        bridge?.registerPluginInstance(OysterunAppAttestPlugin())
        bridge?.registerPluginInstance(OysterunDeviceKeyPlugin())
        bridge?.registerPluginInstance(OysterunAppBuildPlugin())
        bridge?.registerPluginInstance(OysterunDashboardAuthPlugin())
        bridge?.registerPluginInstance(OysterunVoiceRecorderPlugin())
        bridge?.registerPluginInstance(keyboardPlugin)
        bridge?.registerPluginInstance(OysterunAppHostsPlugin())
        installBridgeGate()
        bridge?.registerPluginInstance(OysterunEditMenuPlugin())
        installPushPresentationHandler()
        installHostPageWatcher()
        installWindowFocusSignal()
    }

    override func buildMenu(with builder: UIMenuBuilder) {
        super.buildMenu(with: builder)
        guard #available(iOS 16.0, *), OysterunEditMenuPlugin.suppressCut else { return }
        builder.replaceChildren(ofMenu: .standardEdit) { OysterunEditMenuPlugin.removingCut(from: $0) }
    }

    /// P635: in the App Switcher the App is only inactive; WKWebView keeps the page visible and focused, so a reply
    /// arriving then was marked read. The page gets the App's active state (OysterunNativeWindowFocus.ts).
    private func installWindowFocusSignal() {
        let center = NotificationCenter.default
        for (name, focused) in [(UIApplication.willResignActiveNotification, false), (UIApplication.didBecomeActiveNotification, true)] {
            center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                self?.webView?.evaluateJavaScript(
                    "window.__oysterunNativeWindowFocused=\(focused);window.dispatchEvent(new CustomEvent('oysterun-native-window-focus',{detail:{focused:\(focused)}}))",
                    completionHandler: nil
                )
            }
        }
    }

    /// P633: after a site's player leaves WebKit element fullscreen, UIKit keeps the safe area it computed for this
    /// controller's root view while WebKit still held the web view at full-screen size (top 62 / bottom 42 on iPhone 17)
    /// and does not recompute it when WebKit puts the web view back below the status bar (top 8 / bottom 34), and WebKit
    /// leaves its scroll view on .automatic inset adjustment; every App page then shows a blank band above and below.
    /// Restoring the adjustment alone leaves the page laid out at the shorter height until the web view's frame changes.
    /// Inside a plain root view, the web view's safe area follows its frame like any subview's. The StatusBar plugin
    /// keeps placing the web view (root view = window bounds, web view below the status bar).
    private func holdWebViewInRootView() {
        guard let webView = webView else { return }
        let root = UIView(frame: webView.frame)
        root.backgroundColor = webView.backgroundColor
        view = root
        webView.frame = root.bounds
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        root.addSubview(webView)
        guard #available(iOS 16.0, *) else { return }
        let adjustment = webView.scrollView.contentInsetAdjustmentBehavior
        fullscreenObservation = webView.observe(\.fullscreenState, options: [.new]) { webView, _ in
            guard webView.fullscreenState == .notInFullscreen else { return }
            DispatchQueue.main.async {
                webView.scrollView.contentInsetAdjustmentBehavior = adjustment
                // WebKit sized the page while the adjustment was .automatic and keeps that size when it returns to
                // the App's value (the real chat page stayed 42 pt short); a frame change makes it size the page again.
                let frame = webView.frame
                webView.frame = frame.insetBy(dx: 0, dy: 0.5)
                webView.frame = frame
            }
        }
    }

    /// P620: Capacitor answers plugin calls from every frame of every page in this web view. Its "bridge" message
    /// handler is replaced by a gate that passes on only main-frame calls of the start screen and the connected Hosts.
    private func installBridgeGate() {
        guard let capacitor = (bridge as? CapacitorBridge)?.webViewDelegationHandler,
              let controller = webView?.configuration.userContentController else {
            fatalError("Oysterun could not limit the Capacitor bridge to the App's own pages.")
        }
        controller.removeScriptMessageHandler(forName: "bridge")
        controller.add(OysterunBridgeGate(capacitor: capacitor), name: "bridge")
    }

    /// P512: the watcher sits in front of Capacitor's own navigation delegate and forwards every call to it.
    private func installHostPageWatcher() {
        guard let webView = webView, let capacitorDelegate = webView.navigationDelegate,
              let startURL = bridge?.config.serverURL.appendingPathComponent("index.html") else {
            CAPLog.print("[oysterun-host-page] web view missing; Host page watch unavailable")
            return
        }
        let watcher = OysterunHostPageWatcher(capacitorDelegate: capacitorDelegate, startURL: startURL)
        hostPageWatcher = watcher
        webView.navigationDelegate = watcher
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
#if DEBUG
        NSLog("[oysterun-keyboard] MainViewController.pressesBegan count=%d", presses.count)
#endif
        keyboardPlugin.noteHardwareKeyPress()
        // P522: iOS 26 UIKit answers a hardware Cmd+Arrow that reaches this end of the responder chain with WebKit's
        // legacy cursor-move call, which WebKit stops the App on (async text interaction). The press is not passed on;
        // the page, which never receives a Cmd+Arrow keydown, moves the caret instead (OysterunAppCommandArrow.ts).
        if let press = presses.first(where: Self.isCommandArrow), let key = press.key {
            moveCaretInPage(key)
            return
        }
        super.pressesBegan(presses, with: event)
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if presses.contains(where: Self.isCommandArrow) { return }
        super.pressesEnded(presses, with: event)
    }

    private func moveCaretInPage(_ key: UIKey) {
        let names: [UIKeyboardHIDUsage: String] = [
            .keyboardUpArrow: "ArrowUp", .keyboardDownArrow: "ArrowDown",
            .keyboardLeftArrow: "ArrowLeft", .keyboardRightArrow: "ArrowRight",
        ]
        guard let name = names[key.keyCode] else { return }
        let extend = key.modifierFlags.contains(.shift) ? "true" : "false"
        webView?.evaluateJavaScript("window.__oysterunAppCommandArrow?.('\(name)', \(extend))", completionHandler: nil)
    }

    private static func isCommandArrow(_ press: UIPress) -> Bool {
        guard let key = press.key, key.modifierFlags.contains(.command) else { return false }
        return [.keyboardUpArrow, .keyboardDownArrow, .keyboardLeftArrow, .keyboardRightArrow].contains(key.keyCode)
    }

    /// P403 D2: the push plugin has already installed its handler (plugins load
    /// with the bridge). Keep it for listeners and taps; decide the foreground
    /// presentation here.
    private func installPushPresentationHandler() {
        guard let router = bridge?.notificationRouter,
              let pluginHandler = router.pushNotificationHandler else {
            CAPLog.print("[oysterun-push] push handler missing; foreground presentation unchanged")
            return
        }
        let handler = OysterunPushPresentationHandler(
            pluginHandler: pluginHandler,
            currentURL: { [weak self] in self?.webView?.url },
            onCrossHostNotificationSwitch: { [weak self] switchId in
                DispatchQueue.main.async {
                    guard let self = self,
                          let startURL = self.bridge?.config.serverURL.appendingPathComponent("index.html"),
                          var components = URLComponents(url: startURL, resolvingAgainstBaseURL: false) else {
                        return
                    }
                    components.queryItems = [URLQueryItem(name: "notification_switch", value: switchId)]
                    if let target = components.url {
                        self.webView?.load(URLRequest(url: target))
                    }
                }
            }
        )
        pushPresentationHandler = handler
        router.pushNotificationHandler = handler
    }
}

final class OysterunPushPresentationHandler: NSObject, NotificationHandlerProtocol {
    private let pluginHandler: NotificationHandlerProtocol
    private let currentURL: () -> URL?
    private let onCrossHostNotificationSwitch: ((String) -> Void)?

    init(
        pluginHandler: NotificationHandlerProtocol,
        currentURL: @escaping () -> URL?,
        onCrossHostNotificationSwitch: ((String) -> Void)? = nil
    ) {
        self.pluginHandler = pluginHandler
        self.currentURL = currentURL
        self.onCrossHostNotificationSwitch = onCrossHostNotificationSwitch
    }

    func willPresent(notification: UNNotification) -> UNNotificationPresentationOptions {
        // The plugin still emits pushNotificationReceived; its option list
        // (no per-Session choice) is replaced.
        _ = pluginHandler.willPresent(notification: notification)
        let url: URL?
        if Thread.isMainThread {
            url = currentURL()
        } else {
            url = DispatchQueue.main.sync { currentURL() }
        }
        return OysterunForegroundPushPresentation.decide(
            userInfo: notification.request.content.userInfo,
            currentURL: url
        ).options
    }

    func didReceive(response: UNNotificationResponse) {
        let userInfo = response.notification.request.content.userInfo
        // P903-I4 / N04 / J01: Strictly validate tap payload against per-host cached (stage, epoch)
        // BEFORE WebView/Capacitor plugin sees it.
        guard let syntaxOnly = OysterunNotificationTapValidator.validate(
            userInfo: userInfo,
            expectedCloudStage: nil,
            expectedRegistrationEpoch: nil
        ) else {
            CAPLog.print("[oysterun-push] aborted invalid notification tap payload")
            return
        }
        let known = OysterunAppAttestPlugin.knownHostPushMetadata(hostId: syntaxOnly.hostId)
        let decision = OysterunNotificationTapValidator.evaluateTap(
            userInfo: userInfo,
            knownCloudStage: known?.cloudStage,
            knownRegistrationEpoch: known?.registrationEpoch
        )
        guard decision.accepted, let validated = decision.validated else {
            CAPLog.print("[oysterun-push] aborted notification tap (\(decision.rejectionReason ?? "invalid"), tapStage=\(syntaxOnly.cloudStage), tapEpoch=\(syntaxOnly.registrationEpoch ?? "nil"))")
            return
        }
        let activeUrl: URL? = Thread.isMainThread ? currentURL() : DispatchQueue.main.sync { currentURL() }
        let activeOrigin = OysterunAppOrigins.origin(of: activeUrl)
        // P902 Q8: If currently on a different Host page (e.g. Work Mac), intercept natively BEFORE
        // Work Mac's SPA sees the tap, keep Work Mac alive, and open bootstrap's Q8 Sign in to Host.
        if !activeOrigin.isEmpty && activeOrigin != OysterunAppOrigins.startScreen {
            let activeHostId = OysterunAppOrigins.shared.hostId(for: activeOrigin) ?? ""
            if activeHostId != validated.hostId {
                let switchId = UUID().uuidString
                OysterunAppOrigins.shared.setPendingNotificationSwitch([
                    "switchId": switchId,
                    "targetHostId": validated.hostId,
                    "targetRoute": validated.route,
                    "cloudStage": validated.cloudStage,
                    "registrationEpoch": validated.registrationEpoch as Any,
                    "requiresMetadataVerification": decision.requiresMetadataVerification,
                    "originHostId": activeHostId,
                    "originOrigin": activeOrigin,
                    "originUrl": activeUrl?.absoluteString ?? "",
                ])
                onCrossHostNotificationSwitch?(switchId)
                return
            }
        }
        pluginHandler.didReceive(response: response)
    }
}

/// P512 (Owner Q-1 A): when the Host page cannot load in the App's place, the App goes back to its own start screen
/// instead of staying on the Relay "Host unavailable" page. The start screen (capacitor-bootstrap) treats the return as
/// one failed attempt of its saved-session restore: retries, then "Log out and open login". Triggers, main frame only:
/// an /app response with an error status (the Relay page is frp's 404 page), an /app load that fails before any
/// response, and a loaded page carrying the Relay page's marker <meta name="oysterun-route-state" content="host-unavailable">.
final class OysterunHostPageWatcher: NSObject, WKNavigationDelegate {
    private let capacitorDelegate: WKNavigationDelegate
    private let startURL: URL
    private var restoringFromStartPage = false
    private weak var loadingCardSnapshot: UIView?

    private func clearLoadingCard() {
        restoringFromStartPage = false
        loadingCardSnapshot?.removeFromSuperview()
    }

    init(capacitorDelegate: WKNavigationDelegate, startURL: URL) {
        self.capacitorDelegate = capacitorDelegate
        self.startURL = startURL
    }

    override func responds(to aSelector: Selector!) -> Bool {
        super.responds(to: aSelector) || capacitorDelegate.responds(to: aSelector)
    }

    override func forwardingTarget(for aSelector: Selector!) -> Any? {
        capacitorDelegate.responds(to: aSelector) ? capacitorDelegate : super.forwardingTarget(for: aSelector)
    }

    static func isHostAppPage(_ url: URL?) -> Bool {
        guard let url = url, let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http" else { return false }
        return url.path == "/app" || url.path.hasPrefix("/app/")
    }

    private func returnToStartScreen(_ webView: WKWebView, reason: String) {
        var components = URLComponents(url: startURL, resolvingAgainstBaseURL: false)
        components?.queryItems = [URLQueryItem(name: "host_unavailable", value: "1")]
        guard let url = components?.url else { return }
        CAPLog.print("[oysterun-host-page] Host page unavailable (\(reason)); returning to the App start screen")
        webView.load(URLRequest(url: url))
    }

    /// P620/P631: an outside site never loads in the App's place (main frame), and a Host page shown in a frame (the
    /// website view) that navigates itself to an outside site opens it in Safari instead; the App page stays. Embedded
    /// outside frames (a video, a map) still load: their frame does not show a Host page.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        // P620 (Android P598 D1 parity): only the start screen itself and a connected Host's main frame may open the
        // start screen; an outside frame inside a Host site that tries stays where it is. The App's own loads (its first
        // load, the return to the start screen above) have no page behind them or come from the App's own page.
        if let url = navigationAction.request.url, OysterunAppOrigins.origin(of: url) == OysterunAppOrigins.startScreen,
           navigationAction.targetFrame?.isMainFrame ?? true,
           let shown = webView.url, ["http", "https"].contains(shown.scheme?.lowercased() ?? "") {
            let source = navigationAction.sourceFrame as WKFrameInfo?
            let fromApp = source.map { $0.isMainFrame && OysterunAppOrigins.shared.isApp(OysterunAppOrigins.origin(of: $0.securityOrigin)) } ?? true
            if !fromApp {
                NSLog("[oysterun-nav] start screen navigation refused from %@", source.map { OysterunAppOrigins.origin(of: $0.securityOrigin) } ?? "")
                decisionHandler(.cancel)
                return
            }
        }
        if let url = navigationAction.request.url, let frame = navigationAction.targetFrame,
           ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
            let origins = OysterunAppOrigins.shared
            let target = OysterunAppOrigins.origin(of: url)
            // P744: a frame on a connected Host's websites address is a site frame too; it may move within the Host's
            // pages and websites addresses, and an outside site opens in Safari.
            let shown = OysterunAppOrigins.origin(of: frame.request.url)
            let leavesApp = frame.isMainFrame
                ? !origins.isApp(target)
                : (origins.isHost(shown) || origins.isSite(shown)) && !origins.isApp(target) && !origins.isSite(target)
            if leavesApp {
                let fromApp = origins.isApp(OysterunAppOrigins.origin(of: webView.url))
                NSLog("%@", "[oysterun-nav] \(frame.isMainFrame ? "main frame" : "site frame") navigation to \(target) \(fromApp ? "opened in Safari" : "refused")")
                if fromApp, UIApplication.shared.applicationState == .active { UIApplication.shared.open(url) }
                decisionHandler(.cancel)
                return
            }
        }
        if navigationAction.targetFrame?.isMainFrame == true {
            clearLoadingCard()
            let source = OysterunAppOrigins.origin(of: navigationAction.sourceFrame.securityOrigin)
            let fragment = navigationAction.request.url?.fragment?.components(separatedBy: "&") ?? []
            restoringFromStartPage = source == OysterunAppOrigins.startScreen &&
                Self.isHostAppPage(navigationAction.request.url) && fragment.contains("oysterun_auth_restore=1")
        }
        if capacitorDelegate.webView?(webView, decidePolicyFor: navigationAction, decisionHandler: decisionHandler) == nil {
            decisionHandler(.allow)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if navigationResponse.isForMainFrame, Self.isHostAppPage(navigationResponse.response.url),
           let status = (navigationResponse.response as? HTTPURLResponse)?.statusCode, status >= 400 {
            decisionHandler(.cancel)
            returnToStartScreen(webView, reason: "status \(status)")
            return
        }
        // WebKit clears the old document before painting the new one. Keep the visible card
        // across that frame boundary, after the Host has answered the saved-sign-in navigation.
        if navigationResponse.isForMainFrame, restoringFromStartPage,
           Self.isHostAppPage(navigationResponse.response.url), let parent = webView.superview,
           let snapshot = webView.snapshotView(afterScreenUpdates: false) {
            snapshot.frame = webView.frame
            snapshot.isUserInteractionEnabled = false
            snapshot.accessibilityElementsHidden = true
            parent.insertSubview(snapshot, aboveSubview: webView)
            loadingCardSnapshot = snapshot
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        capacitorDelegate.webView?(webView, didCommit: navigation)
        guard let snapshot = loadingCardSnapshot else { return }
        // Two animation frames let WebKit paint the Host card even if other resources are still loading.
        let painted = "await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))"
        webView.callAsyncJavaScript(painted, arguments: [:], in: nil, in: .page) { _ in
            snapshot.removeFromSuperview()
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        clearLoadingCard()
        capacitorDelegate.webView?(webView, didFail: navigation, withError: error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        clearLoadingCard()
        capacitorDelegate.webView?(webView, didFailProvisionalNavigation: navigation, withError: error)
        let nsError = error as NSError
        let failingURL = nsError.userInfo[NSURLErrorFailingURLErrorKey] as? URL
        // A navigation replaced by another one (cancelled) is not a failure of the Host page.
        guard nsError.domain == NSURLErrorDomain, nsError.code != NSURLErrorCancelled,
              Self.isHostAppPage(failingURL) else { return }
        returnToStartScreen(webView, reason: "load error \(nsError.code)")
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        capacitorDelegate.webView?(webView, didFinish: navigation)
        guard let url = webView.url, url.scheme?.lowercased() == "https" || url.scheme?.lowercased() == "http" else { return }
        let marker = "document.querySelector('meta[name=\"oysterun-route-state\"]')?.content || ''"
        webView.evaluateJavaScript(marker) { [weak self, weak webView] result, _ in
            guard let self = self, let webView = webView, (result as? String) == "host-unavailable",
                  webView.url == url else { return }
            self.returnToStartScreen(webView, reason: "Relay Host unavailable page")
        }
    }
}


/// P620 / P902 / P903-I4: the App's own pages: the bundled start screen, the Host origins the
/// start screen opened, their verified origin <-> hostId bindings, and any pending Q8 switch.
final class OysterunAppOrigins {
    static let shared = OysterunAppOrigins()
    static let startScreen = "capacitor://localhost"
    private let key = "oysterun_connected_host_origins"
    private let hostMapKey = "oysterun_origin_host_ids"
    private(set) var hosts: Set<String>
    private(set) var originHostMap: [String: String]
    private var pendingNotificationSwitch: [String: Any]?

    private init() {
        hosts = Set(UserDefaults.standard.stringArray(forKey: key) ?? [])
        originHostMap = UserDefaults.standard.dictionary(forKey: hostMapKey) as? [String: String] ?? [:]
    }

    func allow(_ origin: String, hostId: String? = nil) {
        hosts.insert(origin)
        UserDefaults.standard.set(Array(hosts), forKey: key)
        if let cleanId = hostId?.trimmingCharacters(in: .whitespacesAndNewlines), !cleanId.isEmpty {
            originHostMap[origin] = cleanId
            UserDefaults.standard.set(originHostMap, forKey: hostMapKey)
        }
    }

    func bindHostId(_ hostId: String, for origin: String) {
        let cleanId = hostId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !origin.isEmpty, !cleanId.isEmpty else { return }
        originHostMap[origin] = cleanId
        UserDefaults.standard.set(originHostMap, forKey: hostMapKey)
    }

    func hostId(for origin: String) -> String? {
        return originHostMap[origin]
    }

    func syncFromPairingsJson(_ rawJson: String) {
        guard let data = rawJson.data(using: .utf8),
              let array = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
            return
        }
        var changed = false
        for item in array {
            guard let hostId = (item["host_id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !hostId.isEmpty else { continue }
            for field in ["direct_host_url", "custom_host_url"] {
                if let rawUrl = item[field] as? String {
                    let norm = Self.origin(of: URL(string: rawUrl))
                    if !norm.isEmpty && originHostMap[norm] != hostId {
                        originHostMap[norm] = hostId
                        changed = true
                    }
                }
            }
        }
        if changed {
            UserDefaults.standard.set(originHostMap, forKey: hostMapKey)
        }
    }

    func setPendingNotificationSwitch(_ payload: [String: Any]?) {
        pendingNotificationSwitch = payload
    }

    func consumePendingNotificationSwitch(switchId: String? = nil) -> [String: Any]? {
        guard let current = pendingNotificationSwitch else { return nil }
        if let wanted = switchId, !wanted.isEmpty, (current["switchId"] as? String) != wanted {
            return nil
        }
        pendingNotificationSwitch = nil
        return current
    }

    func revoke(_ origin: String) {
        hosts.remove(origin)
        originHostMap.removeValue(forKey: origin)
        UserDefaults.standard.set(Array(hosts), forKey: key)
        UserDefaults.standard.set(originHostMap, forKey: hostMapKey)
    }

    func isHost(_ origin: String) -> Bool { hosts.contains(origin) }

    /// P744: a connected Host's websites address (never an App address): its <name>--sites name, or the same address
    /// on another port (the websites port of a local or LAN address).
    func isSite(_ origin: String) -> Bool {
        guard let url = URL(string: origin), let name = url.host?.lowercased(), !hosts.contains(origin) else { return false }
        return hosts.contains { value in
            guard let host = URL(string: value), let hostName = host.host?.lowercased(), host.scheme == url.scheme else { return false }
            if let dot = hostName.firstIndex(of: "."), name == String(hostName[..<dot]) + "--sites" + String(hostName[dot...]) {
                return true
            }
            return name == hostName && url.port != host.port
        }
    }
    func isApp(_ origin: String) -> Bool { origin == Self.startScreen || hosts.contains(origin) }

    static func origin(scheme: String?, host: String?, port: Int?) -> String {
        guard let scheme = scheme?.lowercased(), let host = host?.lowercased(), !host.isEmpty else { return "" }
        let defaultPort = port == nil || port == 0 || (scheme == "https" && port == 443) || (scheme == "http" && port == 80)
        return "\(scheme)://\(host)" + (defaultPort ? "" : ":\(port!)")
    }

    static func origin(of url: URL?) -> String { origin(scheme: url?.scheme, host: url?.host, port: url?.port) }
    static func origin(of security: WKSecurityOrigin) -> String {
        origin(scheme: security.protocol, host: security.host, port: security.port)
    }
}

/// P620: called by the start screen before it opens a Host; the gate accepts it only from the start screen.
@objc(OysterunAppHostsPlugin)
public class OysterunAppHostsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "OysterunAppHostsPlugin"
    public let jsName = "OysterunAppHosts"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "allow", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "bindPair", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "loadPairings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "savePairings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "consumePendingNotificationSwitch", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearPendingNotificationSwitch", returnType: CAPPluginReturnPromise)
    ]

    private func pairingsURL() throws -> URL {
        let directory = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                     appropriateFor: nil, create: true)
        return directory.appendingPathComponent("oysterun-paired-hosts.json")
    }

    private var bindingHosts = Set<String>()

    private func readOwners(_ file: URL) throws -> [String: String] {
        do {
            return try JSONDecoder().decode([String: String].self, from: Data(contentsOf: file))
        } catch CocoaError.fileReadNoSuchFile {
            return [:]
        }
    }

    private func removeHostCookies(_ host: String, store: WKHTTPCookieStore, keeping: String? = nil,
                                   completion: @escaping () -> Void) {
        store.getAllCookies { cookies in
            let done = DispatchGroup()
            for item in cookies where item.domain == host && item.name != keeping {
                done.enter()
                store.delete(item) { done.leave() }
            }
            done.notify(queue: .main, execute: completion)
        }
    }

    // Only the bundled start screen can call this plugin. The ownership file is
    // separate from the ten recent Hosts and survives eviction from that list.
    @objc func bindPair(_ call: CAPPluginCall) {
        guard let origin = call.getString("origin"), let url = URL(string: origin),
              url.scheme == "https", let host = url.host,
              origin == "https://" + host, host.hasSuffix(".tunnel.oysterun.com"),
              let id = call.getString("hostId"), !id.isEmpty,
              id.range(of: #"^[A-Za-z0-9_-]{1,128}$"#, options: .regularExpression) != nil else {
            call.reject("Invalid Managed Host pairing.")
            return
        }
        // P707: the start screen confirmed this owner of an immutable permanent address (Cloud directory or a
        // Relay-accepted login), so a different stored owner can only be a wrong pairing and is replaced.
        let replace = call.getBool("replace") ?? false
        if replace && !host.hasPrefix("h-") {
            call.reject("Invalid Managed Host pairing.")
            return
        }
        DispatchQueue.main.async {
            do {
                let directory = try self.pairingsURL().deletingLastPathComponent()
                let file = directory.appendingPathComponent("oysterun-origin-owners.json")
                let stored = try self.readOwners(file)[host]
                let replacing = replace && stored != nil && stored != id
                let previous = replacing ? nil : stored
                guard let store = self.bridge?.webView?.configuration.websiteDataStore.httpCookieStore else {
                    call.reject("Host cookie store is unavailable.")
                    return
                }
                let owner = previous ?? id
                let blocked = owner != id
                if blocked || replacing { OysterunAppOrigins.shared.revoke(origin) }
                let fields = ["Set-Cookie": "__Host-Oysterun-Pair=" + owner + "; Path=/; Secure; HttpOnly; SameSite=None; Max-Age=34560000"]
                guard let cookie = HTTPCookie.cookies(withResponseHeaderFields: fields, for: url).first else {
                    call.reject("Could not create the Host pin.")
                    return
                }
                guard self.bindingHosts.insert(host).inserted else {
                    call.reject("Host pairing is already in progress.")
                    return
                }
                let setPin = {
                    if previous == nil {
                        do {
                            var owners = try self.readOwners(file)
                            owners[host] = id
                            try JSONEncoder().encode(owners).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                        } catch {
                            self.bindingHosts.remove(host)
                            call.reject("Could not persist the Host pairing.")
                            return
                        }
                    }
                    store.setCookie(cookie) {
                        let finish = {
                            self.bindingHosts.remove(host)
                            if !blocked {
                                OysterunAppOrigins.shared.bindHostId(owner, for: origin)
                            }
                            call.resolve(["bound": !blocked])
                        }
                        if blocked {
                            self.removeHostCookies(host, store: store, keeping: cookie.name, completion: finish)
                        } else {
                            finish()
                        }
                    }
                }
                if previous == nil && (replacing || !host.hasPrefix("h-")) {
                    self.removeHostCookies(host, store: store, completion: setPin)
                } else {
                    setPin()
                }
            } catch {
                call.reject("Could not persist the Host pairing.")
            }
        }
    }

    @objc func loadPairings(_ call: CAPPluginCall) {
        do {
            let records = try String(contentsOf: pairingsURL(), encoding: .utf8)
            call.resolve(["records": records])
        } catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == NSFileReadNoSuchFileError {
            call.resolve()
        } catch {
            call.reject("Could not read paired Hosts on this device.")
        }
    }

    @objc func savePairings(_ call: CAPPluginCall) {
        guard let records = call.getString("records") else {
            call.reject("Missing paired Hosts.")
            return
        }
        do {
            try Data(records.utf8).write(to: pairingsURL(), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            DispatchQueue.main.async {
                OysterunAppOrigins.shared.syncFromPairingsJson(records)
            }
            call.resolve()
        } catch {
            call.reject("Could not save paired Hosts on this device.")
        }
    }

    @objc func allow(_ call: CAPPluginCall) {
        let origin = OysterunAppOrigins.origin(of: URL(string: call.getString("origin") ?? ""))
        let hostId = call.getString("hostId")
        guard origin.hasPrefix("http://") || origin.hasPrefix("https://") else {
            call.reject("Not an http(s) Host origin.")
            return
        }
        DispatchQueue.main.async {
            OysterunAppOrigins.shared.allow(origin, hostId: hostId)
            call.resolve()
        }
    }

    @objc func consumePendingNotificationSwitch(_ call: CAPPluginCall) {
        let switchId = call.getString("switchId")
        DispatchQueue.main.async {
            if let pending = OysterunAppOrigins.shared.consumePendingNotificationSwitch(switchId: switchId) {
                call.resolve(["pending": pending])
            } else {
                call.resolve(["pending": NSNull()])
            }
        }
    }

    @objc func clearPendingNotificationSwitch(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            OysterunAppOrigins.shared.setPendingNotificationSwitch(nil)
            call.resolve(["cleared": true])
        }
    }
}

/// P620 / P902 / P903-I4: only the main frame of the start screen or of a connected Host reaches native
/// plugins, enforcing origin <-> hostId binding for OysterunDeviceKey and isolating installation_credential
/// inside OysterunAppAttest so Host web JS can never access cross-Host credentials or foreign device keys.
final class OysterunBridgeGate: NSObject, WKScriptMessageHandler {
    private weak var capacitor: WKScriptMessageHandler?

    init(capacitor: WKScriptMessageHandler) {
        self.capacitor = capacitor
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = OysterunAppOrigins.origin(of: message.frameInfo.securityOrigin)
        let body = message.body as? [String: Any] ?? [:]
        let pluginId = body["pluginId"] as? String ?? ""
        let methodName = body["methodName"] as? String ?? ""
        let options = body["options"] as? [String: Any] ?? [:]
        let optionOrigin = OysterunAppOrigins.origin(of: URL(string: options["origin"] as? String ?? ""))
        let optionHostId = (options["hostId"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let allowed = OysterunBridgeGatePolicy.isCallAllowed(
            origin: origin,
            isMainFrame: message.frameInfo.isMainFrame,
            pluginId: pluginId,
            methodName: methodName,
            optionOrigin: optionOrigin,
            optionHostId: optionHostId,
            startScreenOrigin: OysterunAppOrigins.startScreen,
            connectedOrigins: OysterunAppOrigins.shared.hosts,
            originHostMap: OysterunAppOrigins.shared.originHostMap
        )
        guard allowed else {
            NSLog("%@", "[oysterun-bridge] plugin call refused from \(origin.isEmpty ? "an unknown page" : origin) (main frame \(message.frameInfo.isMainFrame), \(pluginId).\(methodName))")
            if message.frameInfo.isMainFrame { refuse(body, in: message) }
            return
        }
        capacitor?.userContentController(controller, didReceive: message)
    }

    /// The refused page's call ends with an error instead of waiting forever (Android MainActivity.refuse). Other frames
    /// get no answer: Capacitor is only in the main frame.
    private func refuse(_ call: [String: Any], in message: WKScriptMessage) {
        guard let callbackId = call["callbackId"] as? String else { return }
        let answer: [String: Any] = [
            "callbackId": callbackId,
            "pluginId": call["pluginId"] as? String ?? "",
            "methodName": call["methodName"] as? String ?? "",
            "save": false,
            "success": false,
            "error": ["message": "Oysterun App features are available only on the App and the Hosts it connected to."],
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: answer),
              let json = String(data: data, encoding: .utf8) else { return }
        message.webView?.evaluateJavaScript("window.Capacitor?.fromNative?.(\(json))", in: message.frameInfo, in: .page)
    }
}

/// P618 / P779: with the keyboard up WebKit shows no edit menu for a selection the page made (Terminal's long press
/// selects the word in its field). The page claims the touch gesture so WebKit's competing loupe never fires, and
/// asks this plugin to present the system edit menu exactly once per gesture (with Cut removed for Terminal).
@objc(OysterunEditMenuPlugin)
public final class OysterunEditMenuPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "OysterunEditMenuPlugin"
    public let jsName = "OysterunEditMenu"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "present", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "dismiss", returnType: CAPPluginReturnPromise)
    ]
    /// UIEditMenuInteraction (iOS 16+); the App still runs on iOS 15, where the user taps the selection for the menu.
    private var interaction: AnyObject?
    /// Monotonic generation token so a newer present/dismiss cancels any earlier selection-wait poll loop.
    private var requestId: UInt64 = 0
    private var isMenuPresented = false
    /// P779: suppresses Cut on responder-chain edit menus (including WebKit's handle-drag menu) while Terminal selection is active.
    static var suppressCut = false

    @objc func present(_ call: CAPPluginCall) {
        guard let x = call.getDouble("x"), let y = call.getDouble("y") else {
            call.reject("x and y are required")
            return
        }
        guard #available(iOS 16.0, *) else {
            call.resolve()
            return
        }
        let caret = call.getBool("caret") ?? false
        DispatchQueue.main.async {
            guard let webView = self.bridge?.webView,
                  let content = webView.scrollView.subviews.first(where: { String(describing: type(of: $0)).hasPrefix("WKContentView") }) else {
                call.reject("The web view content is missing.")
                return
            }
            let menu = (self.interaction as? UIEditMenuInteraction) ?? UIEditMenuInteraction(delegate: self)
            if menu.view !== content {
                menu.view?.removeInteraction(menu)
                content.addInteraction(menu)
            }
            self.interaction = menu
            Self.suppressCut = true
            self.requestId &+= 1
            let currentRequest = self.requestId
            let point = content.convert(CGPoint(x: x, y: y), from: webView)
            self.presentWhenSelected(menu, content: content, at: point, caret: caret, attempt: 0, requestId: currentRequest)
            call.resolve()
        }
    }

    @objc func dismiss(_ call: CAPPluginCall) {
        guard #available(iOS 16.0, *) else {
            call.resolve()
            return
        }
        DispatchQueue.main.async {
            Self.suppressCut = false
            self.requestId &+= 1
            (self.interaction as? UIEditMenuInteraction)?.dismissMenu()
            self.isMenuPresented = false
            call.resolve()
        }
    }

    /// P779: present the edit menu once the page's selection reaches WebKit's content view, with no 0.35 s retry.
    /// P756: a hold on blank space puts only a caret there (`caret`); the menu then offers Paste for it.
    @available(iOS 16.0, *)
    private func presentWhenSelected(_ menu: UIEditMenuInteraction, content: UIView, at point: CGPoint, caret: Bool, attempt: Int, requestId: UInt64) {
        guard self.requestId == requestId else { return }
        let selected = (content as? UITextInput)?.selectedTextRange.map { caret || !$0.isEmpty } ?? false
        guard selected else {
            if attempt < Self.selectionWaitAttempts {
                DispatchQueue.main.asyncAfter(deadline: .now() + Self.selectionWaitStep) {
                    self.presentWhenSelected(menu, content: content, at: point, caret: caret, attempt: attempt + 1, requestId: requestId)
                }
            } else {
                NSLog("[oysterun-edit-menu] no selection after %.2f s; no menu", Double(attempt) * Self.selectionWaitStep)
            }
            return
        }
        for other in content.interactions {
            if let otherMenu = other as? UIEditMenuInteraction, otherMenu !== menu {
                otherMenu.dismissMenu()
            }
        }
        if isMenuPresented {
            menu.dismissMenu()
        }
        menu.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: point))
        NSLog("[oysterun-edit-menu] presented requestId=%llu caret=%@", requestId, caret ? "true" : "false")
    }

    /// P779 (Owner 2026-12-07): remove Cut from Terminal's edit menu while preserving Copy, Paste, Look Up, Share, etc.
    @available(iOS 16.0, *)
    static func removingCut(from elements: [UIMenuElement]) -> [UIMenuElement] {
        elements.compactMap { element in
            if let command = element as? UICommand,
               command.action == #selector(UIResponderStandardEditActions.cut(_:)) {
                return nil
            }
            if let menu = element as? UIMenu {
                return menu.replacingChildren(removingCut(from: menu.children))
            }
            return element
        }
    }

    private static let selectionWaitStep = 0.025
    private static let selectionWaitAttempts = 40
}

@available(iOS 16.0, *)
extension OysterunEditMenuPlugin: UIEditMenuInteractionDelegate {
    public func editMenuInteraction(_ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration, suggestedActions: [UIMenuElement]) -> UIMenu? {
        UIMenu(children: Self.removingCut(from: suggestedActions))
    }

    public func editMenuInteraction(_ interaction: UIEditMenuInteraction, willPresentMenuFor configuration: UIEditMenuConfiguration, animator: UIEditMenuInteractionAnimating) {
        isMenuPresented = true
    }

    public func editMenuInteraction(_ interaction: UIEditMenuInteraction, willDismissMenuFor configuration: UIEditMenuConfiguration, animator: UIEditMenuInteractionAnimating) {
        isMenuPresented = false
    }
}
