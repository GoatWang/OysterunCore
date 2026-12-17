import Capacitor
import GameController
import UIKit
import WebKit
import os

private final class OysterunKeyboardGuideTrackerView: UIView {
    var onHeightChange: ((CGFloat) -> Void)?
    private var lastHeight: CGFloat = -1

    override func layoutSubviews() {
        super.layoutSubviews()
        let current = bounds.height.rounded()
        if current != lastHeight {
            lastHeight = current
            onHeightChange?(bounds.height)
        }
    }
}

@objc(OysterunKeyboardPlugin)
public final class OysterunKeyboardPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "OysterunKeyboardPlugin"
    public let jsName = "OysterunKeyboard"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "allowProgrammaticKeyboard", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "revealComposer", returnType: CAPPluginReturnPromise)
    ]

    private var lastValue = false
    /// P492: height of the on-screen keyboard last reported by UIKit. While it
    /// is shown, Return inserts a newline whatever the connection signals say.
    private var softwareKeyboardHeight: CGFloat = 0
    /// A hardware keyboard leaves only an input accessory bar on screen.
    private let softwareKeyboardMinHeight: CGFloat = 120
    private let log = Logger(subsystem: "com.oysterun.keyboard", category: "hardware-keyboard")
    /// P677: where the keyboard (or only its accessory bar) ends on screen while it is shown; nil once hidden.
    private var keyboardFrame: CGRect?
    /// P677: room kept between the composer and the keyboard, as iOS leaves after a tap.
    private let composerRevealGap: CGFloat = 8
    /// P677: hidden view constrained to the root view's keyboardLayoutGuide so UIKit always solves its layoutFrame
    /// (reading an unconstrained UIWindow guide returns .zero on iOS 26) and notifies us when the guide resizes.
    private weak var keyboardGuideHost: UIView?
    private var keyboardGuideTracker: OysterunKeyboardGuideTrackerView?
    /// P677: guide height observed while unfocused/hidden, to distinguish a live bar from a stale post-blur guide.
    private var idleGuideHeight: CGFloat = 0
    /// P677: rate-limit Release os.Logger output to at most one summary line per focus generation.
    private var lastLoggedFocusGeneration = -1

    public override func load() {
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleFixedMoment(_:)),
            name: .GCKeyboardDidConnect,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleFixedMoment(_:)),
            name: .GCKeyboardDidDisconnect,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleFixedMoment(_:)),
            name: UIResponder.keyboardWillShowNotification,
            object: nil
        )
        for name in [
            UIResponder.keyboardDidShowNotification,
            UIResponder.keyboardWillChangeFrameNotification,
            UIResponder.keyboardDidChangeFrameNotification,
            UIResponder.keyboardDidHideNotification,
        ] {
            NotificationCenter.default.addObserver(
                self,
                selector: #selector(handleKeyboardFrame(_:)),
                name: name,
                object: nil
            )
        }
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleFixedMoment(_:)),
            name: UIApplication.didBecomeActiveNotification,
            object: nil
        )
        for name in [
            UIResponder.keyboardWillShowNotification,
            UIResponder.keyboardDidShowNotification,
            UIResponder.keyboardWillChangeFrameNotification,
            UIResponder.keyboardDidChangeFrameNotification,
        ] {
            NotificationCenter.default.addObserver(
                self,
                selector: #selector(handleKeyboardReveal(_:)),
                name: name,
                object: nil
            )
        }
        DispatchQueue.main.async {
            if let webView = self.bridge?.webView {
                _ = self.ensureKeyboardLayoutGuideTracker(for: webView)
            }
        }
        readAtFixedMoment(trigger: "load", notify: false)
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        let tracker = keyboardGuideTracker
        tracker?.onHeightChange = nil
        if let tracker {
            DispatchQueue.main.async {
                tracker.removeFromSuperview()
            }
        }
    }

    @objc public func status(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            // P492: a read here also tells every open composer when the value changed.
            self.readAtFixedMoment(trigger: "status", notify: true)
            call.resolve(["hardwareKeyboard": self.lastValue])
        }
    }

    /// P490: the next focus the page sets within a short time shows the
    /// on-screen keyboard, as a tap would. Only Terminal asks for it.
    @objc public func allowProgrammaticKeyboard(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let installed = OysterunProgrammaticKeyboard.allowNextFocus()
            call.resolve(["installed": installed])
        }
    }

    /// P677: the page focused the composer by itself while the keyboard was already shown (no keyboard event follows).
    @objc func revealComposer(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.revealComposerAboveKeyboard(duration: 0.25, trigger: "js")
            call.resolve()
        }
    }

    public func noteHardwareKeyPress() {
        DispatchQueue.main.async {
            self.readAtFixedMoment(trigger: "hardware key", notify: true)
        }
    }

    @objc private func handleFixedMoment(_ notification: Notification) {
        DispatchQueue.main.async {
            self.readAtFixedMoment(trigger: notification.name.rawValue, notify: true)
        }
    }

    @objc private func handleKeyboardFrame(_ notification: Notification) {
        let hidden = notification.name == UIResponder.keyboardDidHideNotification
        let frame = (notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue
        DispatchQueue.main.async {
            if hidden {
                self.softwareKeyboardHeight = 0
                self.keyboardFrame = nil
                // Re-evaluate against all remaining live obstruction sources (including a guide-only hardware bar)
                // instead of assuming only accessory views remain; if none remain or the composer blurred, lift clears.
                if self.bridge?.webView != nil {
                    self.revealComposerAboveKeyboard(duration: 0.25, trigger: notification.name.rawValue)
                }
            } else if let frame {
                // The part of the keyboard frame that is on screen; a hidden keyboard sits below it.
                let screen = UIScreen.main.bounds
                self.softwareKeyboardHeight = max(0, screen.maxY - max(frame.minY, screen.minY))
            }
            self.readAtFixedMoment(trigger: notification.name.rawValue, notify: true)
        }
    }

    /// P677 (Owner 2026-11-26): iOS moves a focused composer above the keyboard, or above the ∧∨✓ bar alone with a
    /// hardware keyboard, only when a finger tap gave the focus. When the page focused it by itself (voice stop, Refer,
    /// reply, shortcuts, Session switch), the keyboard covers it. When the keyboard shows or changes size, the composer's
    /// bottom edge is compared with the keyboard's top edge; an overlap is scrolled away within available scroll room
    /// with the keyboard's own animation time, or lifted via CSS gap when WKScrollView has no bottom inset for a floating
    /// hardware-keyboard bar. After a tap iOS has already moved it, the overlap is not positive and nothing moves.
    @objc private func handleKeyboardReveal(_ notification: Notification) {
        let frame = (notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue
        let duration = (notification.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double) ?? 0.25
        DispatchQueue.main.async {
            if let frame {
                let screen = UIScreen.main.bounds
                self.keyboardFrame = (frame.height > 0 && frame.minY < screen.maxY - 1) ? frame : nil
            }
            self.revealComposerAboveKeyboard(duration: duration, trigger: notification.name.rawValue)
        }
    }

    private func ensureKeyboardLayoutGuideTracker(for webView: WKWebView) -> UIView? {
        guard let host = bridge?.viewController?.view ?? webView.superview ?? webView.window else {
            return nil
        }
        if keyboardGuideHost === host, keyboardGuideTracker?.superview === host {
            return host
        }
        keyboardGuideTracker?.onHeightChange = nil
        keyboardGuideTracker?.removeFromSuperview()
        let tracker = OysterunKeyboardGuideTrackerView(frame: .zero)
        tracker.isHidden = true
        tracker.isUserInteractionEnabled = false
        tracker.translatesAutoresizingMaskIntoConstraints = false
        host.addSubview(tracker)
        if #available(iOS 16.0, *) {
            host.keyboardLayoutGuide.followsUndockedKeyboard = true
        }
        NSLayoutConstraint.activate([
            tracker.leadingAnchor.constraint(equalTo: host.leadingAnchor),
            tracker.trailingAnchor.constraint(equalTo: host.trailingAnchor),
            tracker.topAnchor.constraint(equalTo: host.keyboardLayoutGuide.topAnchor),
            tracker.bottomAnchor.constraint(equalTo: host.bottomAnchor),
        ])
        host.layoutIfNeeded()
        tracker.onHeightChange = { [weak self] _ in
            DispatchQueue.main.async {
                self?.revealComposerAboveKeyboard(duration: 0.25, trigger: "guideLayout")
            }
        }
        keyboardGuideHost = host
        keyboardGuideTracker = tracker
        idleGuideHeight = host.safeAreaInsets.bottom
        return host
    }

    private func currentKeyboardGuideHeight(for webView: WKWebView) -> CGFloat {
        guard let host = ensureKeyboardLayoutGuideTracker(for: webView) else { return 0 }
        return host.keyboardLayoutGuide.layoutFrame.height
    }

    private func isViewEffectivelyVisible(_ view: UIView) -> Bool {
        var current: UIView? = view
        while let v = current {
            if v.isHidden || v.alpha <= 0.01 { return false }
            current = v.superview
        }
        return view.window != nil
    }

    private func rectInScreen(_ view: UIView, window: UIWindow) -> CGRect {
        let inWindow = window.convert(view.bounds, from: view)
        return window.convert(inWindow, to: window.screen.coordinateSpace)
    }

    private func intersectsComposerHorizontally(_ rectInWebView: CGRect, left: CGFloat, right: CGFloat) -> Bool {
        guard right - left > 1 else { return true }
        return rectInWebView.maxX > left + 1 && rectInWebView.minX < right - 1
    }

    /// Fallback only when public UIKit keyboard notifications and UIKeyboardLayoutGuide report no obstruction.
    /// Uses public view-hierarchy traversal and runtime type names of internal WebKit/UIKit views (WKContentView,
    /// WKFormAccessoryView, UIWebFormAccessory, UIKeyboardItemContainerView, UIInputSetHostView), which carry
    /// App Review and OS-evolution risk; remove these probes if App Review objects or UIKit stops withholding
    /// hardware-keyboard accessory frames.
    private func accessoryTopInWebView(_ webView: WKWebView, composerLeft: CGFloat, composerRight: CGFloat) -> CGFloat? {
        guard let contentView = webView.scrollView.subviews.first(where: {
            String(describing: type(of: $0)).hasPrefix("WKContentView")
        }) else { return nil }
        let candidates = [contentView.inputAccessoryView, contentView.inputAccessoryViewController?.view].compactMap { $0 }
        var best: CGFloat?
        for acc in candidates {
            guard isViewEffectivelyVisible(acc), let accWindow = acc.window else { continue }
            let screenBounds = accWindow.screen.bounds
            let inScreen = rectInScreen(acc, window: accWindow)
            guard inScreen.height > 10, inScreen.minY < screenBounds.maxY - 1 else { continue }
            let inWebView = webView.convert(inScreen, from: accWindow.screen.coordinateSpace)
            if inWebView.minY > 0, inWebView.minY < webView.bounds.maxY,
               intersectsComposerHorizontally(inWebView, left: composerLeft, right: composerRight) {
                best = best.map { min($0, inWebView.minY) } ?? inWebView.minY
            }
        }
        return best
    }

    /// Secondary fallback paired with accessoryTopInWebView (same App Review / OS-evolution caveat).
    private func windowAccessoryTopInWebView(
        _ webView: WKWebView,
        mainWindow: UIWindow,
        composerLeft: CGFloat,
        composerRight: CGFloat
    ) -> CGFloat? {
        guard let scene = mainWindow.windowScene else { return nil }
        let targetNames: Set<String> = [
            "WKFormAccessoryView",
            "UIWebFormAccessory",
            "UIKeyboardItemContainerView",
            "UIInputSetHostView",
        ]
        var best: CGFloat?
        func scan(_ view: UIView, in auxWindow: UIWindow, screenBounds: CGRect, depth: Int) {
            if depth > 8 || view.isHidden || view.alpha <= 0.01 { return }
            let typeName = String(describing: type(of: view))
            if targetNames.contains(typeName) {
                let inScreen = rectInScreen(view, window: auxWindow)
                if inScreen.height > 10,
                   inScreen.height < screenBounds.height - 100,
                   inScreen.minY < screenBounds.maxY - 1,
                   inScreen.maxY > screenBounds.maxY - 40 {
                    let inWebView = webView.convert(inScreen, from: auxWindow.screen.coordinateSpace)
                    if inWebView.minY > 0, inWebView.minY < webView.bounds.maxY,
                       intersectsComposerHorizontally(inWebView, left: composerLeft, right: composerRight) {
                        best = best.map { min($0, inWebView.minY) } ?? inWebView.minY
                    }
                }
            }
            for sub in view.subviews {
                scan(sub, in: auxWindow, screenBounds: screenBounds, depth: depth + 1)
            }
        }
        for auxWindow in scene.windows where auxWindow !== mainWindow && !auxWindow.isHidden && auxWindow.alpha > 0.01 {
            scan(auxWindow, in: auxWindow, screenBounds: auxWindow.screen.bounds, depth: 0)
        }
        return best
    }

    private func revealComposerAboveKeyboard(duration: Double, trigger: String) {
        dispatchPrecondition(condition: .onQueue(.main))
        guard let webView = bridge?.webView else { return }
        let metricsJS = "window.__oysterunComposerRevealMetrics?.() ?? (window.__oysterunComposerRevealBottom ? { bottom: window.__oysterunComposerRevealBottom(), left: 0, right: window.innerWidth, lift: 0, gen: 0 } : null)"
        // The page answers only while its chat composer has the focus (OysterunComposerReveal.ts).
        webView.evaluateJavaScript(metricsJS) { [weak self, weak webView] value, _ in
            guard let self, let webView else { return }
            let bottom: Double?
            let currentLift: CGFloat
            let composerLeft: CGFloat
            let composerRight: CGFloat
            let focusGen: Int
            if let dict = value as? [String: Any], let b = dict["bottom"] as? Double {
                bottom = b
                currentLift = CGFloat((dict["lift"] as? Double) ?? 0)
                composerLeft = CGFloat((dict["left"] as? Double) ?? 0)
                composerRight = CGFloat((dict["right"] as? Double) ?? Double(webView.bounds.width))
                focusGen = (dict["gen"] as? Int) ?? Int((dict["gen"] as? Double) ?? 0)
            } else if let b = value as? Double {
                bottom = b
                currentLift = 0
                composerLeft = 0
                composerRight = webView.bounds.width
                focusGen = 0
            } else {
                bottom = nil
                currentLift = 0
                composerLeft = 0
                composerRight = webView.bounds.width
                focusGen = 0
            }
            guard let bottom else {
                // __oysterunComposerRevealMetrics() already cleared any stale lift synchronously when returning null;
                // do not enqueue a delayed untagged clear that could race with a newer focus.
                self.idleGuideHeight = self.currentKeyboardGuideHeight(for: webView)
                return
            }
            guard let window = webView.window else { return }

            // 1. Public UIKit sources first: keyboard notifications + actively constrained UIKeyboardLayoutGuide.
            let eventTop: CGFloat? = self.keyboardFrame.flatMap { frame in
                let inWebView = webView.convert(frame, from: window.screen.coordinateSpace)
                guard inWebView.minY > 0, inWebView.minY < webView.bounds.maxY,
                      self.intersectsComposerHorizontally(inWebView, left: composerLeft, right: composerRight) else {
                    return nil
                }
                return inWebView.minY
            }
            var guideTop: CGFloat?
            var guideHeight: CGFloat = 0
            var guideCandidateTop: CGFloat?
            if let host = self.ensureKeyboardLayoutGuideTracker(for: webView) {
                let guide = host.keyboardLayoutGuide.layoutFrame
                guideHeight = guide.height
                let aboveSafeArea = guide.height > host.safeAreaInsets.bottom + 1
                if aboveSafeArea, guide.minY < host.bounds.maxY - 1 {
                    let inWebView = webView.convert(guide, from: host)
                    if inWebView.minY > 0, inWebView.minY < webView.bounds.maxY,
                       self.intersectsComposerHorizontally(inWebView, left: composerLeft, right: composerRight) {
                        guideCandidateTop = inWebView.minY
                        let corroborated =
                            eventTop != nil ||
                            guide.height >= self.softwareKeyboardMinHeight ||
                            guide.height > self.idleGuideHeight + 1
                        if corroborated {
                            guideTop = inWebView.minY
                        }
                    }
                }
            }

            // 2. Private-hierarchy fallback only when public sources reported no obstruction.
            var accTop: CGFloat?
            var winAccTop: CGFloat?
            if eventTop == nil && guideTop == nil {
                accTop = self.accessoryTopInWebView(webView, composerLeft: composerLeft, composerRight: composerRight)
                winAccTop = self.windowAccessoryTopInWebView(
                    webView,
                    mainWindow: window,
                    composerLeft: composerLeft,
                    composerRight: composerRight
                )
                if (accTop != nil || winAccTop != nil), let candidate = guideCandidateTop {
                    guideTop = candidate
                }
            }

            let keyboardTop = [eventTop, guideTop, accTop, winAccTop].compactMap({ $0 }).min()
            let scrollView = webView.scrollView
            let offset = scrollView.contentOffset.y
            let aciB = scrollView.adjustedContentInset.bottom
            let maxScrollY = max(0, scrollView.contentSize.height + aciB - scrollView.bounds.height)
            let scrollRoom = max(0, maxScrollY - offset)
            let fmt: (CGFloat?) -> String = { $0.map { "\(Int($0.rounded()))" } ?? "nil" }

            guard let keyboardTop else {
                var nextLift = currentLift
                if currentLift > 0 {
                    nextLift = 0
                    webView.evaluateJavaScript("window.__oysterunSetComposerKeyboardLift?.(0, \(focusGen))", completionHandler: nil)
                }
                self.idleGuideHeight = guideHeight
                let diag = "trigger=\(trigger) gen=\(focusGen) bottom=\(Int(bottom.rounded())) lift=\(Int(currentLift.rounded()))->\(Int(nextLift.rounded())) offY=\(Int(offset.rounded())) aciB=\(Int(aciB.rounded())) maxSY=\(Int(maxScrollY.rounded())) guideH=\(Int(guideHeight.rounded())) ev=nil gd=nil acc=nil winAcc=nil kbTop=nil hwKb=\(self.lastValue)"
                self.emitRevealDiagnostic(diag, focusGen: focusGen, didAct: nextLift != currentLift, in: webView)
                return
            }

            let overlap = CGFloat(bottom) - offset - keyboardTop + self.composerRevealGap
            var scrollDelta: CGFloat = 0
            var nextLift = currentLift
            if overlap > 0.5 {
                scrollDelta = min(overlap, scrollRoom)
                let liftDelta = overlap - scrollDelta
                if scrollDelta > 0.5 {
                    UIView.animate(withDuration: duration) {
                        scrollView.contentOffset.y = offset + scrollDelta
                    }
                }
                if liftDelta > 0.5 {
                    nextLift = ceil(currentLift + liftDelta)
                    webView.evaluateJavaScript("window.__oysterunSetComposerKeyboardLift?.(\(Int(nextLift)), \(focusGen))", completionHandler: nil)
                }
            } else if overlap < -0.5, currentLift > 0 {
                nextLift = max(0, floor(currentLift + overlap))
                webView.evaluateJavaScript("window.__oysterunSetComposerKeyboardLift?.(\(Int(nextLift)), \(focusGen))", completionHandler: nil)
            }
            let didAct = scrollDelta > 0.5 || nextLift != currentLift
            let diag = "trigger=\(trigger) gen=\(focusGen) bottom=\(Int(bottom.rounded())) keyboardTop=\(Int(keyboardTop.rounded())) offset=\(Int(offset.rounded())) overlap=\(Int(overlap.rounded())) aciB=\(Int(aciB.rounded())) maxSY=\(Int(maxScrollY.rounded())) scrollD=\(Int(scrollDelta.rounded())) lift=\(Int(currentLift.rounded()))->\(Int(nextLift.rounded())) ev=\(fmt(eventTop)) gd=\(fmt(guideTop)) acc=\(fmt(accTop)) winAcc=\(fmt(winAccTop)) hwKb=\(self.lastValue)"
            self.emitRevealDiagnostic(diag, focusGen: focusGen, didAct: didAct, in: webView)
        }
    }

    private func emitRevealDiagnostic(_ diag: String, focusGen: Int, didAct: Bool, in webView: WKWebView) {
#if DEBUG
        self.log.info("composer reveal \(diag, privacy: .public)")
        NSLog("[oysterun-keyboard] composer reveal %@", diag)
        if let data = try? JSONSerialization.data(withJSONObject: [diag]),
           let arrayJSON = String(data: data, encoding: .utf8),
           arrayJSON.count >= 2 {
            let quoted = String(arrayJSON.dropFirst().dropLast())
            webView.evaluateJavaScript("window.__oysterunComposerRevealLastDiag=\(quoted)", completionHandler: nil)
        }
#else
        if focusGen != self.lastLoggedFocusGeneration, didAct {
            self.lastLoggedFocusGeneration = focusGen
            self.log.info("composer reveal \(diag, privacy: .public)")
        }
#endif
    }

    private func readAtFixedMoment(trigger: String, notify: Bool) {
        dispatchPrecondition(condition: .onQueue(.main))
        let expected: Bool
        if #available(iOS 16.4, *) {
            expected = UITextInputContext.current().isHardwareKeyboardInputExpected
        } else {
            expected = false
        }
        let gameControllerKeyboard = GCKeyboard.coalesced != nil
        let softwareKeyboardShown = softwareKeyboardHeight >= softwareKeyboardMinHeight
        let next = !softwareKeyboardShown && (expected || gameControllerKeyboard)
        let previous = lastValue
        let notified = notify && next != previous
        lastValue = next
        if notified {
            notifyListeners("hardwareKeyboardChanged", data: ["hardwareKeyboard": next])
        }
        let height = Int(softwareKeyboardHeight)
        log.info("decision trigger=\(trigger, privacy: .public) inputExpected=\(expected, privacy: .public) gcKeyboard=\(gameControllerKeyboard, privacy: .public) softwareKeyboardHeight=\(height, privacy: .public) old=\(previous, privacy: .public) new=\(next, privacy: .public) notified=\(notified, privacy: .public)")
    }
}


/// P490 (Owner 2026-11-09 "A"): WKWebView shows the on-screen keyboard for a
/// focus only while the user is interacting. This is the non-public setting the
/// Ionic and Cordova keyboard plugins use: WKContentView's element-focus method
/// is wrapped so that, once allowed, the next focus counts as user interaction.
/// Remove it if App Review rejects the App; Terminal then needs one tap again.
enum OysterunProgrammaticKeyboard {
    private static let selector = NSSelectorFromString(
        "_elementDidFocus:userIsInteracting:blurPreviousNode:activityStateChanges:userObject:"
    )
    private static let window: TimeInterval = 2
    private static var allowedUntil: Date?
    private static var installed = false

    /// Returns false when this WebKit has no such method; the focus then keeps
    /// the default rule.
    static func allowNextFocus() -> Bool {
        dispatchPrecondition(condition: .onQueue(.main))
        guard install() else { return false }
        allowedUntil = Date().addingTimeInterval(window)
        return true
    }

    private static func consume() -> Bool {
        guard let until = allowedUntil else { return false }
        allowedUntil = nil
        return until > Date()
    }

    private static func install() -> Bool {
        if installed { return true }
        guard let contentView = NSClassFromString("WKContentView"),
              let method = class_getInstanceMethod(contentView, selector) else {
            NSLog("[oysterun-keyboard] WKContentView focus method missing; programmatic keyboard unavailable")
            return false
        }
        typealias Original = @convention(c) (
            AnyObject, Selector, UnsafeRawPointer, Bool, Bool, UInt64, AnyObject?
        ) -> Void
        let original = unsafeBitCast(method_getImplementation(method), to: Original.self)
        let wrapped: @convention(block) (
            AnyObject, UnsafeRawPointer, Bool, Bool, UInt64, AnyObject?
        ) -> Void = { view, information, userIsInteracting, blurPreviousNode, changes, userObject in
            let allowed = consume()
#if DEBUG
            NSLog("[oysterun-keyboard] element focus userIsInteracting=%d allowed=%d", userIsInteracting ? 1 : 0, allowed ? 1 : 0)
#endif
            original(view, selector, information, userIsInteracting || allowed, blurPreviousNode, changes, userObject)
        }
        method_setImplementation(method, imp_implementationWithBlock(wrapped))
        installed = true
        return true
    }
}
