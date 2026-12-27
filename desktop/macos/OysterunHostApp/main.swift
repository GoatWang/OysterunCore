import AppKit
import CryptoKit
import Foundation
import Security

struct HostMenuState: Equatable {
  var reachable: Bool = false
  var hostStopped: Bool = false
  var stopUnverified: Bool = false
  var stopErrorMessage: String? = nil
  var setupRequired: Bool = false
  var remoteReady: Bool = false
  var anyRemoteReady: Bool = false
  var managedRemoteReady: Bool = false
  var selfHostedActive: Bool = false
  var pairingQrAvailable: Bool = false
  var remoteState: String = "local_only"
  var hostName: String = Host.current().localizedName ?? "This Mac"
  var port: Int = 8802
  var localUrl: String = "http://localhost:8802"
  var remoteUrl: String? = nil
  var selfHostedUrl: String? = nil
  var updateAvailable: Bool = false
  var newestVersion: String? = nil
  var activeSessionsCount: Int = 0
  var runtimeUnavailable: Bool = false
  var runtimeErrorMessage: String? = nil
}

struct HostLauncherSpec {
  let executablePath: String
  let arguments: [String]
  let extraEnv: [String: String]
}

struct MenuItemDescriptor: Codable {
  let id: String
  let title: String
  let enabled: Bool
  let keyEquivalent: String
  let separatorBefore: Bool
}

func statusTitle(for state: HostMenuState) -> String {
  if state.runtimeUnavailable {
    return "Host runtime unavailable"
  }
  if state.stopUnverified {
    return "Stop status unverified"
  }
  if state.hostStopped {
    return "Host Stopped"
  }
  if !state.reachable {
    return "Starting Oysterun Host…"
  }
  if state.setupRequired {
    return "Setup required · Local only"
  }
  if state.managedRemoteReady || (state.remoteReady && !state.selfHostedActive) {
    return "Running · Remote Ready"
  }
  if state.selfHostedActive {
    return "Running · Self-Hosted"
  }
  if state.anyRemoteReady || state.remoteReady {
    return "Running · Remote Ready"
  }
  return "Running · Local only"
}

func formatDisplayHostLabel(rawUrl: String) -> String? {
  guard let url = URL(string: rawUrl), let host = url.host, !host.isEmpty else {
    return nil
  }
  if let port = url.port {
    return "\(host):\(port)"
  }
  return host
}

func statusSubtitle(for state: HostMenuState) -> String {
  if state.runtimeUnavailable {
    return "Reinstall Oysterun Host from oysterun.com"
  }
  if state.stopUnverified {
    return state.stopErrorMessage ?? "Could not confirm Host stopped"
  }
  let name = state.hostName.trimmingCharacters(in: .whitespacesAndNewlines)
  let prefix = name.isEmpty ? "This Mac" : name
  if state.hostStopped {
    return "\(prefix) · Not running"
  }
  let effectiveRemote = state.remoteUrl ?? state.selfHostedUrl
  if (state.anyRemoteReady || state.remoteReady || state.selfHostedActive),
     let raw = effectiveRemote,
     let hostLabel = formatDisplayHostLabel(rawUrl: raw) {
    return "\(prefix) · \(hostLabel)"
  }
  return "\(prefix) · localhost:\(state.port)"
}

func buildMenuDescriptors(for state: HostMenuState) -> [MenuItemDescriptor] {
  var items: [MenuItemDescriptor] = []

  // Q7: Verified Host Stopped state keeps menu bar App open with Start Oysterun Host & Quit Oysterun App (⌘Q).
  if state.hostStopped {
    items.append(
      MenuItemDescriptor(
        id: "status",
        title: statusTitle(for: state),
        enabled: false,
        keyEquivalent: "",
        separatorBefore: false
      )
    )
    items.append(
      MenuItemDescriptor(
        id: "start_host",
        title: "Start Oysterun Host",
        enabled: !state.runtimeUnavailable,
        keyEquivalent: "",
        separatorBefore: true
      )
    )
    items.append(
      MenuItemDescriptor(
        id: "quit_app",
        title: "Quit Oysterun App",
        enabled: true,
        keyEquivalent: "q",
        separatorBefore: true
      )
    )
    return items
  }

  if state.updateAvailable {
    let versionSuffix = (state.newestVersion?.isEmpty == false) ? " (v\(state.newestVersion!))" : ""
    items.append(
      MenuItemDescriptor(
        id: "update_available",
        title: "Update Available\(versionSuffix)",
        enabled: true,
        keyEquivalent: "",
        separatorBefore: false
      )
    )
  }

  items.append(
    MenuItemDescriptor(
      id: "status",
      title: statusTitle(for: state),
      enabled: false,
      keyEquivalent: "",
      separatorBefore: state.updateAvailable
    )
  )

  items.append(
    MenuItemDescriptor(
      id: "open_oysterun",
      title: "Open Oysterun",
      enabled: !state.runtimeUnavailable && state.reachable,
      keyEquivalent: "",
      separatorBefore: true
    )
  )

  items.append(
    MenuItemDescriptor(
      id: "host_preferences",
      title: "Host Preferences…",
      enabled: !state.runtimeUnavailable && state.reachable,
      keyEquivalent: "",
      separatorBefore: false
    )
  )

  // Override 1 (P848) & D1-A (P852):
  // - Local only (both Managed and Self-Hosted off): single honest item "Enable Remote Access…"
  //   opening /app/setup?step=phone&intent=managed_bind (NO Copy Remote URL row).
  // - Managed Remote Ready OR Self-Hosted Active: expand to both "Generate QR Code"
  //   (/app/setup?step=phone&intent=direct_pair) and "Copy Remote URL (⌘C)".
  let showRemoteActions = state.anyRemoteReady || state.remoteReady || state.selfHostedActive
  let effectiveRemoteUrl = state.remoteUrl ?? state.selfHostedUrl
  if showRemoteActions {
    items.append(
      MenuItemDescriptor(
        id: "generate_qr_code",
        title: "Generate QR Code",
        enabled: !state.runtimeUnavailable && state.reachable && (state.pairingQrAvailable || state.remoteReady || state.selfHostedActive),
        keyEquivalent: "",
        separatorBefore: true
      )
    )
    items.append(
      MenuItemDescriptor(
        id: "copy_remote_url",
        title: "Copy Remote URL",
        enabled: !state.runtimeUnavailable && state.reachable && (effectiveRemoteUrl?.isEmpty == false),
        keyEquivalent: "c",
        separatorBefore: false
      )
    )
  } else {
    items.append(
      MenuItemDescriptor(
        id: "enable_remote_access",
        title: "Enable Remote Access…",
        enabled: !state.runtimeUnavailable && state.reachable,
        keyEquivalent: "",
        separatorBefore: true
      )
    )
  }

  // Q6 & Q7: Separate Stop Oysterun Host (stops Core, keeps App open) from Quit Oysterun App (⌘Q, quits UI only).
  items.append(
    MenuItemDescriptor(
      id: "stop_host",
      title: "Stop Oysterun Host",
      enabled: !state.runtimeUnavailable,
      keyEquivalent: "",
      separatorBefore: true
    )
  )
  items.append(
    MenuItemDescriptor(
      id: "quit_app",
      title: "Quit Oysterun App",
      enabled: true,
      keyEquivalent: "q",
      separatorBefore: false
    )
  )

  return items
}

// P879 Q9-10: Menu bar App manages ONLY the current macOS account's default Host (~/.oysterun),
// ignoring inherited custom OYSTERUN_CONFIG_DIR so custom-root Hosts never hijack the menu bar.
func resolveConfigDir() -> URL {
  if let idx = CommandLine.arguments.firstIndex(of: "--test-config-dir"),
     idx + 1 < CommandLine.arguments.count {
    return URL(fileURLWithPath: (CommandLine.arguments[idx + 1] as NSString).expandingTildeInPath, isDirectory: true)
  }
  return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".oysterun", isDirectory: true)
}

func resolveSharedCoreRoot() -> URL {
  if let override = ProcessInfo.processInfo.environment["OYSTERUN_MACOS_CORE_ROOT"],
     !override.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    return URL(fileURLWithPath: (override as NSString).expandingTildeInPath, isDirectory: true)
  }
  return FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Application Support/Oysterun/Core", isDirectory: true)
}

func readExpectedLocalHostId(configDir: URL) -> String? {
  guard let obj = readConfigObject(configDir: configDir) else { return nil }
  for key in ["local_host_id", "host_id", "device_id"] {
    if let val = obj[key] as? String, !val.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      return val.trimmingCharacters(in: .whitespacesAndNewlines)
    }
  }
  return nil
}

func readConfigObject(configDir: URL) -> [String: Any]? {
  let candidates = [
    configDir.appendingPathComponent("config/host.json"),
    configDir.appendingPathComponent("config.json"),
  ]
  for configPath in candidates {
    if let data = try? Data(contentsOf: configPath),
       let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
      return obj
    }
  }
  return nil
}

func readConfiguredPort(configDir: URL) -> Int {
  guard let obj = readConfigObject(configDir: configDir) else { return 8802 }
  if let port = obj["port"] as? Int, port > 0 && port < 65536 {
    return port
  }
  if let portStr = obj["port"] as? String, let port = Int(portStr), port > 0 && port < 65536 {
    return port
  }
  return 8802
}

func readConfiguredHostName(configDir: URL) -> String {
  if let obj = readConfigObject(configDir: configDir),
     let name = obj["display_name"] as? String,
     !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    return name.trimmingCharacters(in: .whitespacesAndNewlines)
  }
  return Host.current().localizedName ?? "This Mac"
}

func issueSetupInitToken(configDir: URL) -> String? {
  var bytes = [UInt8](repeating: 0, count: 32)
  let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
  guard status == errSecSuccess else { return nil }
  let token = bytes.map { String(format: "%02x", $0) }.joined()
  let digest = SHA256.hash(data: Data(token.utf8))
  let hashHex = digest.map { String(format: "%02x", $0) }.joined()

  let nowMs = Int64(Date().timeIntervalSince1970 * 1000.0)
  let expiresMs = nowMs + Int64(30 * 60 * 1000)

  let stateDir = configDir.appendingPathComponent("state", isDirectory: true)
  try? FileManager.default.createDirectory(at: stateDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
  let tokenFile = stateDir.appendingPathComponent("setup-init-token.json")
  let payload: [String: Any] = [
    "schema": "oysterun.setup_init_token.v1",
    "token_hash": hashHex,
    "created_at_ms": nowMs,
    "expires_at_ms": expiresMs,
    "consumed_at_ms": NSNull(),
  ]
  guard let jsonData = try? JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted]) else {
    return nil
  }
  do {
    try jsonData.write(to: tokenFile, options: .atomic)
    try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: tokenFile.path)
    return token
  } catch {
    return nil
  }
}

// MARK: - Custom Native Menu Bar Popover Card (S2 · C1)

private enum PopoverPalette {
  static let statusGreen = NSColor(calibratedRed: 0.165, green: 0.545, blue: 0.306, alpha: 1.0)
  static let statusAmber = NSColor(calibratedRed: 0.851, green: 0.467, blue: 0.024, alpha: 1.0)
  static let statusRed = NSColor(calibratedRed: 0.788, green: 0.239, blue: 0.157, alpha: 1.0)

  static func isDark(_ appearance: NSAppearance?) -> Bool {
    guard let appearance else { return false }
    return appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
  }

  static let cardBackground = NSColor(name: nil) { appearance in
    isDark(appearance)
      ? NSColor(calibratedRed: 0.122, green: 0.114, blue: 0.102, alpha: 1.0) // #1F1D1A
      : NSColor(calibratedRed: 0.980, green: 0.969, blue: 0.949, alpha: 1.0) // #FAF7F2
  }

  static let cardBorder = NSColor(name: nil) { appearance in
    isDark(appearance)
      ? NSColor(calibratedRed: 0.247, green: 0.227, blue: 0.204, alpha: 1.0) // #3F3A34
      : NSColor(calibratedWhite: 0.0, alpha: 0.08)
  }

  static let hoverFill = NSColor(name: nil) { appearance in
    isDark(appearance)
      ? NSColor(calibratedRed: 0.776, green: 0.384, blue: 0.196, alpha: 1.0)
      : NSColor(calibratedRed: 0.725, green: 0.353, blue: 0.169, alpha: 1.0)
  }

  static let primaryText = NSColor(name: nil) { appearance in
    isDark(appearance)
      ? NSColor(calibratedRed: 0.961, green: 0.949, blue: 0.925, alpha: 1.0) // #F5F2EC
      : NSColor(calibratedRed: 0.110, green: 0.098, blue: 0.090, alpha: 1.0)
  }

  static let secondaryText = NSColor(name: nil) { appearance in
    isDark(appearance)
      ? NSColor(calibratedRed: 0.722, green: 0.686, blue: 0.647, alpha: 1.0) // #B8AFA5
      : NSColor(calibratedRed: 0.431, green: 0.404, blue: 0.380, alpha: 1.0)
  }

  static let divider = NSColor(name: nil) { appearance in
    isDark(appearance)
      ? NSColor(calibratedRed: 0.227, green: 0.208, blue: 0.188, alpha: 1.0) // #3A3530
      : NSColor(calibratedWhite: 0.0, alpha: 0.09)
  }

  static let updateBannerBg = NSColor(name: nil) { appearance in
    isDark(appearance)
      ? NSColor(calibratedRed: 0.776, green: 0.384, blue: 0.196, alpha: 0.24)
      : NSColor(calibratedRed: 0.757, green: 0.357, blue: 0.180, alpha: 0.13)
  }

  static let updateBannerBorder = NSColor(name: nil) { appearance in
    isDark(appearance)
      ? NSColor(calibratedRed: 0.969, green: 0.624, blue: 0.451, alpha: 0.30)
      : NSColor(calibratedRed: 0.757, green: 0.357, blue: 0.180, alpha: 0.22)
  }

  static let updateBannerText = NSColor(name: nil) { appearance in
    isDark(appearance)
      ? NSColor(calibratedRed: 0.969, green: 0.624, blue: 0.451, alpha: 1.0)
      : NSColor(calibratedRed: 0.545, green: 0.216, blue: 0.086, alpha: 1.0)
  }
}

final class AppearanceAwareSurfaceView: NSView {
  var backgroundColorProvider: ((NSAppearance) -> NSColor)? {
    didSet { refreshAppearance() }
  }
  var borderColorProvider: ((NSAppearance) -> NSColor)? {
    didSet { refreshAppearance() }
  }
  var borderWidthValue: CGFloat = 0 {
    didSet { refreshAppearance() }
  }
  var cornerRadiusValue: CGFloat = 0 {
    didSet { refreshAppearance() }
  }

  override var wantsUpdateLayer: Bool { true }

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func updateLayer() {
    super.updateLayer()
    applyLayerColors()
  }

  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    refreshAppearance()
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    refreshAppearance()
  }

  func refreshAppearance() {
    needsDisplay = true
    applyLayerColors()
  }

  private func applyLayerColors() {
    wantsLayer = true
    let activeAppearance = window?.effectiveAppearance ?? effectiveAppearance
    activeAppearance.performAsCurrentDrawingAppearance {
      layer?.cornerRadius = cornerRadiusValue
      if let bg = backgroundColorProvider?(activeAppearance) {
        layer?.backgroundColor = bg.cgColor
      }
      if let border = borderColorProvider?(activeAppearance) {
        layer?.borderColor = border.cgColor
        layer?.borderWidth = borderWidthValue
      } else {
        layer?.borderColor = nil
        layer?.borderWidth = 0
      }
    }
  }
}

final class PopoverActionRow: NSView {
  private let titleLabel = NSTextField(labelWithString: "")
  private let hintLabel = NSTextField(labelWithString: "")
  private let dotView = NSView()
  private let isUpdateBanner: Bool
  private let accentHint: Bool
  private let isEnabledRow: Bool
  private let onClick: () -> Void
  private var isHovered = false {
    didSet { updateAppearance() }
  }
  private var trackingAreaRef: NSTrackingArea?

  init(
    title: String,
    hint: String? = nil,
    enabled: Bool = true,
    isUpdateBanner: Bool = false,
    accentHint: Bool = false,
    onClick: @escaping () -> Void
  ) {
    self.isUpdateBanner = isUpdateBanner
    self.accentHint = accentHint
    self.isEnabledRow = enabled
    self.onClick = onClick
    super.init(frame: .zero)

    wantsLayer = true
    layer?.cornerRadius = 7
    translatesAutoresizingMaskIntoConstraints = false

    let height: CGFloat = isUpdateBanner ? 32 : 30
    heightAnchor.constraint(equalToConstant: height).isActive = true

    titleLabel.stringValue = title
    titleLabel.font = isUpdateBanner ? .systemFont(ofSize: 13, weight: .semibold) : .systemFont(ofSize: 13.5, weight: .regular)
    titleLabel.lineBreakMode = .byTruncatingTail
    titleLabel.translatesAutoresizingMaskIntoConstraints = false

    hintLabel.stringValue = hint ?? ""
    hintLabel.font = accentHint ? .systemFont(ofSize: 12, weight: .semibold) : .systemFont(ofSize: 12, weight: .regular)
    hintLabel.alignment = .right
    hintLabel.isHidden = (hint == nil || hint?.isEmpty == true)
    hintLabel.translatesAutoresizingMaskIntoConstraints = false
    hintLabel.setContentHuggingPriority(.required, for: .horizontal)
    hintLabel.setContentCompressionResistancePriority(.required, for: .horizontal)

    addSubview(titleLabel)
    addSubview(hintLabel)

    if isUpdateBanner {
      dotView.wantsLayer = true
      dotView.layer?.cornerRadius = 3.5
      dotView.translatesAutoresizingMaskIntoConstraints = false
      addSubview(dotView)
      NSLayoutConstraint.activate([
        dotView.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
        dotView.centerYAnchor.constraint(equalTo: centerYAnchor),
        dotView.widthAnchor.constraint(equalToConstant: 7),
        dotView.heightAnchor.constraint(equalToConstant: 7),
        titleLabel.leadingAnchor.constraint(equalTo: dotView.trailingAnchor, constant: 8),
        titleLabel.centerYAnchor.constraint(equalTo: centerYAnchor),
        hintLabel.leadingAnchor.constraint(greaterThanOrEqualTo: titleLabel.trailingAnchor, constant: 8),
        hintLabel.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -10),
        hintLabel.centerYAnchor.constraint(equalTo: centerYAnchor),
      ])
    } else {
      NSLayoutConstraint.activate([
        titleLabel.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
        titleLabel.centerYAnchor.constraint(equalTo: centerYAnchor),
        hintLabel.leadingAnchor.constraint(greaterThanOrEqualTo: titleLabel.trailingAnchor, constant: 8),
        hintLabel.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -10),
        hintLabel.centerYAnchor.constraint(equalTo: centerYAnchor),
      ])
    }

    updateAppearance()
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    if let trackingAreaRef {
      removeTrackingArea(trackingAreaRef)
    }
    let area = NSTrackingArea(
      rect: bounds,
      options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect],
      owner: self,
      userInfo: nil
    )
    addTrackingArea(area)
    trackingAreaRef = area
  }

  override var wantsUpdateLayer: Bool { true }

  override func updateLayer() {
    super.updateLayer()
    updateAppearance()
  }

  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    needsDisplay = true
    updateAppearance()
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    needsDisplay = true
    updateAppearance()
  }

  func refreshAppearance() {
    needsDisplay = true
    updateAppearance()
  }

  override func mouseEntered(with event: NSEvent) {
    guard isEnabledRow else { return }
    isHovered = true
  }

  override func mouseExited(with event: NSEvent) {
    isHovered = false
  }

  override func mouseUp(with event: NSEvent) {
    guard isEnabledRow else { return }
    let pt = convert(event.locationInWindow, from: nil)
    if bounds.contains(pt) {
      isHovered = false
      onClick()
    }
  }

  private func updateAppearance() {
    let activeAppearance = window?.effectiveAppearance ?? effectiveAppearance
    activeAppearance.performAsCurrentDrawingAppearance {
      if isHovered && isEnabledRow {
        layer?.backgroundColor = PopoverPalette.hoverFill.cgColor
        layer?.borderWidth = 0
        layer?.borderColor = nil
        titleLabel.textColor = .white
        hintLabel.textColor = NSColor.white.withAlphaComponent(0.90)
        if isUpdateBanner {
          dotView.layer?.backgroundColor = NSColor.white.cgColor
        }
      } else if isUpdateBanner {
        layer?.backgroundColor = PopoverPalette.updateBannerBg.cgColor
        layer?.borderWidth = 1
        layer?.borderColor = PopoverPalette.updateBannerBorder.cgColor
        titleLabel.textColor = PopoverPalette.updateBannerText
        hintLabel.textColor = PopoverPalette.updateBannerText
        dotView.layer?.backgroundColor = PopoverPalette.statusRed.cgColor
      } else {
        layer?.backgroundColor = NSColor.clear.cgColor
        layer?.borderWidth = 0
        layer?.borderColor = nil
        let alpha: CGFloat = isEnabledRow ? 1.0 : 0.42
        titleLabel.textColor = PopoverPalette.primaryText.withAlphaComponent(alpha)
        if accentHint && isEnabledRow {
          hintLabel.textColor = PopoverPalette.updateBannerText
        } else {
          hintLabel.textColor = PopoverPalette.secondaryText.withAlphaComponent(alpha)
        }
      }
    }
  }
}

final class HostMenuPopoverViewController: NSViewController {
  private let rootStack = NSStackView()
  private var onAction: (String) -> Void
  private var currentState = HostMenuState()

  init(onAction: @escaping (String) -> Void) {
    self.onAction = onAction
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func loadView() {
    let container = AppearanceAwareSurfaceView(frame: NSRect(x: 0, y: 0, width: 284, height: 220))
    container.backgroundColorProvider = { _ in PopoverPalette.cardBackground }
    container.borderColorProvider = { _ in PopoverPalette.cardBorder }
    container.borderWidthValue = 0.5

    rootStack.orientation = .vertical
    rootStack.alignment = .width
    rootStack.spacing = 4
    rootStack.translatesAutoresizingMaskIntoConstraints = false
    container.addSubview(rootStack)

    NSLayoutConstraint.activate([
      rootStack.topAnchor.constraint(equalTo: container.topAnchor, constant: 12),
      rootStack.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: 10),
      rootStack.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -10),
      rootStack.bottomAnchor.constraint(equalTo: container.bottomAnchor, constant: -10),
      container.widthAnchor.constraint(equalToConstant: 284),
    ])

    self.view = container
  }

  func refreshAppearance() {
    func walk(_ current: NSView) {
      if let surface = current as? AppearanceAwareSurfaceView {
        surface.refreshAppearance()
      } else if let row = current as? PopoverActionRow {
        row.refreshAppearance()
      }
      for child in current.subviews {
        walk(child)
      }
    }
    if isViewLoaded {
      walk(view)
    }
  }

  func update(state: HostMenuState) {
    currentState = state
    if !isViewLoaded { _ = view }

    for arranged in rootStack.arrangedSubviews {
      rootStack.removeArrangedSubview(arranged)
      arranged.removeFromSuperview()
    }

    // 1. Header: status dot + bold status + muted Host Name · localhost:<port> (or remote host)
    rootStack.addArrangedSubview(makeHeaderView(state: state))
    rootStack.addArrangedSubview(makeDivider())

    // Q7: Verified Host Stopped state shows Start Oysterun Host & Quit Oysterun App (⌘Q).
    if state.hostStopped {
      rootStack.addArrangedSubview(
        PopoverActionRow(
          title: "Start Oysterun Host",
          hint: nil,
          enabled: !state.runtimeUnavailable,
          onClick: { [weak self] in self?.onAction("start_host") }
        )
      )
      rootStack.addArrangedSubview(makeDivider())
      rootStack.addArrangedSubview(
        PopoverActionRow(
          title: "Quit Oysterun App",
          hint: "⌘Q",
          enabled: true,
          onClick: { [weak self] in self?.onAction("quit_app") }
        )
      )
      view.layoutSubtreeIfNeeded()
      refreshAppearance()
      let fitting = view.fittingSize
      preferredContentSize = NSSize(width: 284, height: max(136, ceil(fitting.height)))
      return
    }

    // 2. Optional Update Available row
    if state.updateAvailable {
      let versionSuffix = (state.newestVersion?.isEmpty == false) ? " (v\(state.newestVersion!))" : ""
      let updateRow = PopoverActionRow(
        title: "Update Available\(versionSuffix)",
        hint: "›",
        enabled: true,
        isUpdateBanner: true,
        onClick: { [weak self] in self?.onAction("update_available") }
      )
      rootStack.addArrangedSubview(updateRow)
    }

    // 3. Primary local actions
    rootStack.addArrangedSubview(
      PopoverActionRow(
        title: "Open Oysterun",
        hint: "localhost",
        enabled: !state.runtimeUnavailable && state.reachable,
        onClick: { [weak self] in self?.onAction("open_oysterun") }
      )
    )
    rootStack.addArrangedSubview(
      PopoverActionRow(
        title: "Host Preferences…",
        hint: nil,
        enabled: !state.runtimeUnavailable && state.reachable,
        onClick: { [weak self] in self?.onAction("host_preferences") }
      )
    )

    rootStack.addArrangedSubview(makeDivider())

    // 4. Override 1 remote section
    if state.remoteReady {
      rootStack.addArrangedSubview(
        PopoverActionRow(
          title: "Generate QR Code",
          hint: "Pair",
          enabled: !state.runtimeUnavailable && state.reachable,
          onClick: { [weak self] in self?.onAction("generate_qr_code") }
        )
      )
      rootStack.addArrangedSubview(
        PopoverActionRow(
          title: "Copy Remote URL",
          hint: "⌘C",
          enabled: !state.runtimeUnavailable && state.reachable && (state.remoteUrl?.isEmpty == false),
          onClick: { [weak self] in self?.onAction("copy_remote_url") }
        )
      )
    } else {
      rootStack.addArrangedSubview(
        PopoverActionRow(
          title: "Enable Remote Access…",
          hint: "2-step",
          enabled: !state.runtimeUnavailable && state.reachable,
          accentHint: true,
          onClick: { [weak self] in self?.onAction("enable_remote_access") }
        )
      )
    }

    rootStack.addArrangedSubview(makeDivider())

    // 5. Q6 & Q7: Separate Stop Oysterun Host (stops Core, keeps App open) & Quit Oysterun App (⌘Q, UI only)
    rootStack.addArrangedSubview(
      PopoverActionRow(
        title: "Stop Oysterun Host",
        hint: nil,
        enabled: !state.runtimeUnavailable,
        onClick: { [weak self] in self?.onAction("stop_host") }
      )
    )
    rootStack.addArrangedSubview(
      PopoverActionRow(
        title: "Quit Oysterun App",
        hint: "⌘Q",
        enabled: true,
        onClick: { [weak self] in self?.onAction("quit_app") }
      )
    )

    view.layoutSubtreeIfNeeded()
    refreshAppearance()
    let fitting = view.fittingSize
    preferredContentSize = NSSize(width: 284, height: max(180, ceil(fitting.height)))
  }

  private func makeHeaderView(state: HostMenuState) -> NSView {
    let header = NSView()
    header.translatesAutoresizingMaskIntoConstraints = false

    let dot = AppearanceAwareSurfaceView()
    dot.cornerRadiusValue = 4.5
    dot.translatesAutoresizingMaskIntoConstraints = false
    let dotColor: NSColor
    if state.runtimeUnavailable || state.stopUnverified {
      dotColor = PopoverPalette.statusRed
    } else if state.hostStopped {
      dotColor = PopoverPalette.secondaryText
    } else if state.reachable && !state.setupRequired {
      dotColor = PopoverPalette.statusGreen
    } else {
      dotColor = PopoverPalette.statusAmber
    }
    dot.backgroundColorProvider = { _ in dotColor }

    let title = NSTextField(labelWithString: statusTitle(for: state))
    title.font = .systemFont(ofSize: 13.5, weight: .semibold)
    title.textColor = PopoverPalette.primaryText
    title.lineBreakMode = .byTruncatingTail
    title.translatesAutoresizingMaskIntoConstraints = false

    let subtitle = NSTextField(labelWithString: statusSubtitle(for: state))
    subtitle.font = .systemFont(ofSize: 11.5, weight: .regular)
    subtitle.textColor = PopoverPalette.secondaryText
    subtitle.lineBreakMode = .byTruncatingTail
    subtitle.translatesAutoresizingMaskIntoConstraints = false

    header.addSubview(dot)
    header.addSubview(title)
    header.addSubview(subtitle)

    NSLayoutConstraint.activate([
      dot.leadingAnchor.constraint(equalTo: header.leadingAnchor, constant: 10),
      dot.centerYAnchor.constraint(equalTo: title.centerYAnchor),
      dot.widthAnchor.constraint(equalToConstant: 9),
      dot.heightAnchor.constraint(equalToConstant: 9),

      title.topAnchor.constraint(equalTo: header.topAnchor, constant: 2),
      title.leadingAnchor.constraint(equalTo: dot.trailingAnchor, constant: 8),
      title.trailingAnchor.constraint(equalTo: header.trailingAnchor, constant: -10),

      subtitle.topAnchor.constraint(equalTo: title.bottomAnchor, constant: 2),
      subtitle.leadingAnchor.constraint(equalTo: title.leadingAnchor),
      subtitle.trailingAnchor.constraint(equalTo: header.trailingAnchor, constant: -10),
      subtitle.bottomAnchor.constraint(equalTo: header.bottomAnchor, constant: -4),
    ])

    return header
  }

  private func makeDivider() -> NSView {
    let wrapper = NSView()
    wrapper.translatesAutoresizingMaskIntoConstraints = false
    let line = AppearanceAwareSurfaceView()
    line.backgroundColorProvider = { _ in PopoverPalette.divider }
    line.translatesAutoresizingMaskIntoConstraints = false
    wrapper.addSubview(line)
    NSLayoutConstraint.activate([
      wrapper.heightAnchor.constraint(equalToConstant: 9),
      line.leadingAnchor.constraint(equalTo: wrapper.leadingAnchor, constant: 6),
      line.trailingAnchor.constraint(equalTo: wrapper.trailingAnchor, constant: -6),
      line.centerYAnchor.constraint(equalTo: wrapper.centerYAnchor),
      line.heightAnchor.constraint(equalToConstant: 1),
    ])
    return wrapper
  }
}

// MARK: - App Delegate

final class OysterunHostAppDelegate: NSObject, NSApplicationDelegate, NSPopoverDelegate {
  private var statusItem: NSStatusItem?
  private let popover = NSPopover()
  private lazy var popoverViewController = HostMenuPopoverViewController { [weak self] actionId in
    self?.handlePopoverAction(actionId)
  }
  private var globalClickMonitor: Any?
  private var localKeyMonitor: Any?

  private var state = HostMenuState()
  private var pollTimer: Timer?
  private var hostProcess: Process?
  private var didAutoOpenBrowser = false
  private var didShowRuntimeAlert = false
  private var lifecycleGeneration: Int = 0
  private let configDir = resolveConfigDir()
  private let noAutoOpen = CommandLine.arguments.contains("--no-auto-open")
  private let attachOnly = CommandLine.arguments.contains("--attach-only")

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.setActivationPolicy(.accessory)
    state.port = readConfiguredPort(configDir: configDir)
    state.localUrl = "http://localhost:\(state.port)"
    state.hostName = readConfiguredHostName(configDir: configDir)

    popover.appearance = nil
    popover.contentViewController = popoverViewController
    popover.behavior = .transient
    popover.animates = true
    popover.delegate = self

    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    statusItem = item
    if let button = item.button {
      button.target = self
      button.action = #selector(togglePopover(_:))
      button.sendAction(on: [.leftMouseUp, .rightMouseUp])
    }

    updateStatusIcon()
    popoverViewController.update(state: state)

    // Q8 / Q9-5 / Q9-9:
    // - --attach-only (from login trigger or install.sh first-time setup): read-only attach, NEVER auto-start or open browser.
    // - Normal user cold launch (including reopen after Quit): reattach if running, else auto-start default Core once (Q8).
    if attachOnly {
      pollHealth(openOnFirstReachable: false)
    } else {
      ensureHostRunningAndPoll()
    }
    pollTimer = Timer.scheduledTimer(withTimeInterval: 5.0, repeats: true) { [weak self] _ in
      guard let self else { return }
      // Q7: 5s health polling is strictly read-only; never auto-starts a stopped Host.
      self.pollHealth(openOnFirstReachable: !self.noAutoOpen && !self.didAutoOpenBrowser && !self.attachOnly && !self.state.hostStopped)
    }
  }

  func applicationWillTerminate(_ notification: Notification) {
    pollTimer?.invalidate()
    pollTimer = nil
    removePopoverMonitors()
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    pollHealth(openOnFirstReachable: false)
    // P879 §03.5-03.6 supplement: When App is still open in Host Stopped state, Finder/Spotlight
    // reopen expands the menu without auto-starting Core (user clicks Start Oysterun Host or Quits & relaunches).
    if state.hostStopped || state.runtimeUnavailable || state.stopUnverified {
      if !popover.isShown {
        togglePopover(nil)
      }
      return true
    }
    if state.reachable {
      openDefaultDestination()
    } else if !popover.isShown {
      togglePopover(nil)
    }
    return true
  }

  @objc private func togglePopover(_ sender: AnyObject?) {
    if popover.isShown {
      closePopover()
      return
    }
    guard let button = statusItem?.button else { return }
    popoverViewController.update(state: state)
    popover.contentSize = popoverViewController.preferredContentSize
    popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
    popoverViewController.refreshAppearance()
    popover.contentViewController?.view.window?.makeKey()
    installPopoverMonitors()
    pollHealth(openOnFirstReachable: false)
  }

  private func closePopover() {
    if popover.isShown {
      popover.performClose(nil)
    }
    removePopoverMonitors()
  }

  func popoverDidClose(_ notification: Notification) {
    removePopoverMonitors()
  }

  private func installPopoverMonitors() {
    removePopoverMonitors()
    globalClickMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
      self?.closePopover()
    }
    localKeyMonitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown]) { [weak self] event in
      guard let self, self.popover.isShown else { return event }
      if event.keyCode == 53 { // Escape
        self.closePopover()
        return nil
      }
      if event.modifierFlags.contains(.command),
         let chars = event.charactersIgnoringModifiers?.lowercased() {
        if chars == "q" {
          // Q6: ⌘Q quits ONLY the menu bar UI; never stops Core or shows stop confirmation.
          self.handlePopoverAction("quit_app")
          return nil
        }
        if chars == "c" && (self.state.anyRemoteReady || self.state.remoteReady || self.state.selfHostedActive) && ((self.state.remoteUrl ?? self.state.selfHostedUrl)?.isEmpty == false) {
          self.handlePopoverAction("copy_remote_url")
          return nil
        }
      }
      return event
    }
  }

  private func removePopoverMonitors() {
    if let monitor = globalClickMonitor {
      NSEvent.removeMonitor(monitor)
      globalClickMonitor = nil
    }
    if let monitor = localKeyMonitor {
      NSEvent.removeMonitor(monitor)
      localKeyMonitor = nil
    }
  }

  private func handlePopoverAction(_ actionId: String) {
    closePopover()
    switch actionId {
    case "update_available": openUpdateSection()
    case "open_oysterun": openOysterun()
    case "enable_remote_access": enableRemoteAccess()
    case "generate_qr_code": generateQrCode()
    case "copy_remote_url": copyRemoteUrl()
    case "host_preferences": openHostPreferences()
    case "start_host": startHostFromStopped()
    case "stop_host": stopHost()
    case "quit_app": quitApp()
    default: break
    }
  }

  private func loadBaseMenuBarIcon() -> NSImage? {
    if let url = Bundle.main.url(forResource: "MenuBarIcon", withExtension: "png"),
       let img = NSImage(contentsOf: url) {
      img.size = NSSize(width: 18, height: 18)
      return img
    }
    return NSImage(systemSymbolName: "terminal", accessibilityDescription: "Oysterun Host")
  }

  private func updateStatusIcon() {
    guard let button = statusItem?.button, let base = loadBaseMenuBarIcon() else { return }
    if !state.updateAvailable {
      base.isTemplate = true
      button.image = base
      button.toolTip = "Oysterun Host · \(statusTitle(for: state))"
      return
    }
    // Composite monochrome template icon + small warm terracotta update indicator dot in top-right corner.
    let size = NSSize(width: 18, height: 18)
    let isDark = button.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
    let composed = NSImage(size: size)
    composed.lockFocus()
    let rect = NSRect(origin: .zero, size: size)
    base.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1.0)
    if isDark {
      NSColor.white.set()
      rect.fill(using: .sourceAtop)
    }
    PopoverPalette.statusRed.setFill()
    NSBezierPath(ovalIn: NSRect(x: 12.2, y: 12.2, width: 5.2, height: 5.2)).fill()
    composed.unlockFocus()
    composed.isTemplate = false
    button.image = composed
    button.toolTip = "Oysterun Host · Update Available"
  }

  private func resolvePinnedSharedCoreLauncherSpec(sharedCoreRoot: URL, subcommand: String) -> HostLauncherSpec? {
    let launcherBin = sharedCoreRoot
      .appendingPathComponent("launcher", isDirectory: true)
      .appendingPathComponent("oysterun-core-launcher")
    let catalogUrl = sharedCoreRoot.appendingPathComponent("catalog.json")
    guard FileManager.default.fileExists(atPath: catalogUrl.path),
          FileManager.default.isExecutableFile(atPath: launcherBin.path) else {
      return nil
    }
    let resolveProc = Process()
    resolveProc.executableURL = launcherBin
    resolveProc.arguments = ["resolve", "--config-dir", configDir.path]
    var env = ProcessInfo.processInfo.environment
    env["OYSTERUN_MACOS_CORE_ROOT"] = sharedCoreRoot.path
    env["OYSTERUN_CONFIG_DIR"] = configDir.path
    resolveProc.environment = env
    let outPipe = Pipe()
    resolveProc.standardOutput = outPipe
    resolveProc.standardError = FileHandle.nullDevice
    do {
      try resolveProc.run()
      resolveProc.waitUntilExit()
    } catch {
      return nil
    }
    guard resolveProc.terminationStatus == 0 else { return nil }
    let outData = outPipe.fileHandleForReading.readDataToEndOfFile()
    guard let json = try? JSONSerialization.jsonObject(with: outData) as? [String: Any],
          (json["resolved"] as? Bool) == true,
          let resolvedNode = json["node_bin"] as? String,
          let resolvedCli = json["cli_path"] as? String,
          let resolvedAppDir = json["app_dir"] as? String,
          FileManager.default.isExecutableFile(atPath: resolvedNode),
          FileManager.default.fileExists(atPath: resolvedCli) else {
      return nil
    }
    var extraEnv: [String: String] = [
      "OYSTERUN_NODE_BIN": resolvedNode,
      "OYSTERUN_REPO_ROOT": resolvedAppDir,
      "OYSTERUN_PRIVATE_BUNDLED_RUNTIME": "1",
      "OYSTERUN_MACOS_CORE_ROOT": sharedCoreRoot.path,
    ]
    let npmCli = URL(fileURLWithPath: resolvedNode)
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .appendingPathComponent("lib/node_modules/npm/bin/npm-cli.js")
    if FileManager.default.fileExists(atPath: npmCli.path) {
      extraEnv["OYSTERUN_NPM_CLI"] = npmCli.resolvingSymlinksInPath().path
    }
    return HostLauncherSpec(
      executablePath: launcherBin.path,
      arguments: ["cli", "--config-dir", configDir.path, subcommand],
      extraEnv: extraEnv
    )
  }

  private func provisionStandaloneCoreFromBundle(sharedCoreRoot: URL) -> Bool {
    guard let resourceURL = Bundle.main.resourceURL else { return false }
    let runtimeDir = resourceURL.appendingPathComponent("runtime", isDirectory: true)
    let bundledNode = runtimeDir.appendingPathComponent("bin/node")
    let bundledCli = runtimeDir.appendingPathComponent("app/bin/oysterun.mjs")
    let provisionCli = runtimeDir.appendingPathComponent("app/host-service/cli/provision-macos-core.mjs")
    let bundledLauncher = resourceURL.appendingPathComponent("launcher/oysterun-core-launcher")
    guard FileManager.default.isExecutableFile(atPath: bundledNode.path),
          FileManager.default.fileExists(atPath: bundledCli.path),
          FileManager.default.fileExists(atPath: provisionCli.path),
          FileManager.default.isExecutableFile(atPath: bundledLauncher.path) else {
      return false
    }
    let proc = Process()
    proc.executableURL = bundledNode
    proc.arguments = [
      provisionCli.path,
      "--core-root", sharedCoreRoot.path,
      "--source-runtime", runtimeDir.path,
      "--source-launcher", bundledLauncher.path,
      "--config-dir", configDir.path,
      "--app-bundle", Bundle.main.bundlePath,
    ]
    var env = ProcessInfo.processInfo.environment
    env["OYSTERUN_PRIVATE_BUNDLED_RUNTIME"] = "1"
    env["OYSTERUN_MACOS_CORE_ROOT"] = sharedCoreRoot.path
    env["OYSTERUN_CONFIG_DIR"] = configDir.path
    proc.environment = env
    proc.standardOutput = FileHandle.nullDevice
    proc.standardError = FileHandle.nullDevice
    do {
      try proc.run()
      proc.waitUntilExit()
      return proc.terminationStatus == 0
    } catch {
      return false
    }
  }

  private func resolveHostLauncherCommand(subcommand: String = "start") -> HostLauncherSpec? {
    // P879 §01-03 / Q8 / Q9-6/8/10:
    // 1. Resolve one pinned immutable standalone Core version at ~/Library/Application Support/Oysterun/Core/
    //    via the provisioned oysterun-core-launcher (shared across App, CLI, and LaunchAgent).
    let sharedCoreRoot = resolveSharedCoreRoot()
    if let pinned = resolvePinnedSharedCoreLauncherSpec(sharedCoreRoot: sharedCoreRoot, subcommand: subcommand) {
      return pinned
    }

    // 2. Clean first-install provisioning: atomically seed ~/Library/Application Support/Oysterun/Core/
    //    (0700/0600, versions/<digest>/, launcher/oysterun-core-launcher, catalog.json) from the signed
    //    app seed without ever downgrading a newer active version, then resolve via standalone Core.
    //    NEVER silently fall back to launching the Host out of .app/Contents/Resources/runtime/.
    if provisionStandaloneCoreFromBundle(sharedCoreRoot: sharedCoreRoot),
       let pinnedAfterSeed = resolvePinnedSharedCoreLauncherSpec(sharedCoreRoot: sharedCoreRoot, subcommand: subcommand) {
      return pinnedAfterSeed
    }

    return nil
  }

  private func reportRuntimeUnavailable(_ detail: String) {
    DispatchQueue.main.async {
      self.state.reachable = false
      self.state.runtimeUnavailable = true
      self.state.runtimeErrorMessage = detail
      self.updateStatusIcon()
      self.popoverViewController.update(state: self.state)
      if self.popover.isShown {
        self.popover.contentSize = self.popoverViewController.preferredContentSize
      }

      guard !self.didShowRuntimeAlert else { return }
      self.didShowRuntimeAlert = true
      NSApp.activate(ignoringOtherApps: true)
      let alert = NSAlert()
      alert.messageText = "Oysterun Host runtime unavailable"
      alert.informativeText = "\(detail)\n\nPlease download and reinstall the latest Oysterun Host app from https://oysterun.com/download."
      alert.alertStyle = .critical
      if let logoUrl = Bundle.main.url(forResource: "OysterunLogo", withExtension: "png"),
         let logo = NSImage(contentsOf: logoUrl) {
        alert.icon = logo
      }
      alert.addButton(withTitle: "OK")
      alert.runModal()
    }
  }

  private func ensureHostRunningAndPoll() {
    pollHealth(openOnFirstReachable: !noAutoOpen) { [weak self] reachable in
      guard let self else { return }
      if reachable { return }
      self.startLocalHostProcess()
      // Poll briefly while booting so the browser opens as soon as /health is ready.
      for delay in [1.0, 2.5, 4.5, 7.0, 10.0, 15.0, 25.0] {
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
          guard let self, !self.state.reachable, !self.state.runtimeUnavailable else { return }
          self.pollHealth(openOnFirstReachable: !self.noAutoOpen)
        }
      }
    }
  }

  private func startLocalHostProcess() {
    guard hostProcess == nil else { return }
    guard let spec = resolveHostLauncherCommand(subcommand: "start") else {
      reportRuntimeUnavailable("The bundled Oysterun Host runtime could not be found inside this app bundle, and no installed oysterun CLI was found.")
      return
    }
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: spec.executablePath)
    proc.arguments = spec.arguments
    var env = ProcessInfo.processInfo.environment
    env["OYSTERUN_CONFIG_DIR"] = configDir.path
    for (key, value) in spec.extraEnv {
      env[key] = value
    }
    proc.environment = env
    proc.standardOutput = FileHandle.nullDevice
    let errPipe = Pipe()
    proc.standardError = errPipe
    proc.terminationHandler = { [weak self] finished in
      guard let self else { return }
      let errData = errPipe.fileHandleForReading.readDataToEndOfFile()
      let errText = String(data: errData, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      if finished.terminationStatus == 75 {
        // EX_TEMPFAIL (75): Host child process is still alive and initializing on a slow disk.
        // Never show a false "runtime unavailable" reinstall modal; keep polling until /health is ready.
        DispatchQueue.main.async {
          self.hostProcess = nil
          if !self.state.reachable {
            self.state.runtimeUnavailable = false
            self.state.runtimeErrorMessage = nil
            self.pollHealth(openOnFirstReachable: !self.noAutoOpen && !self.didAutoOpenBrowser)
          }
        }
        return
      }
      if finished.terminationStatus != 0 {
        let snippet = errText.isEmpty ? "Host launcher exited with code \(finished.terminationStatus)." : String(errText.prefix(240))
        DispatchQueue.main.async {
          if !self.state.reachable {
            self.hostProcess = nil
            self.reportRuntimeUnavailable("Failed to start Oysterun Host: \(snippet)")
          }
        }
      }
    }
    do {
      try proc.run()
      hostProcess = proc
    } catch {
      hostProcess = nil
      reportRuntimeUnavailable("Could not launch Oysterun Host: \(error.localizedDescription)")
    }
  }

  private func pollHealth(openOnFirstReachable: Bool, completion: ((Bool) -> Void)? = nil) {
    let observedGen = lifecycleGeneration
    let port = readConfiguredPort(configDir: configDir)
    let fallbackHostName = readConfiguredHostName(configDir: configDir)
    let expectedHostId = readExpectedLocalHostId(configDir: configDir)
    guard let url = URL(string: "http://127.0.0.1:\(port)/health") else {
      completion?(false)
      return
    }
    var req = URLRequest(url: url)
    req.timeoutInterval = 2.0
    URLSession.shared.dataTask(with: req) { [weak self] data, response, _ in
      guard let self else { return }
      let httpOk = (response as? HTTPURLResponse)?.statusCode == 200
      let json = httpOk ? (data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }) : nil
      // P879 §01.3 / Q9-10: HTTP 200 alone is insufficient; require status=ok, host_local_ready=true,
      // and matching local_host_id whenever the default Host already has a recorded identity.
      let statusOk = (json?["status"] as? String) == "ok"
      let localReady = (json?["host_local_ready"] as? Bool) ?? true
      let reportedHostId = json?["local_host_id"] as? String
      let identityMatches: Bool
      if let expected = expectedHostId, let reported = reportedHostId, !reported.isEmpty {
        identityMatches = (expected == reported)
      } else {
        identityMatches = true
      }
      let ok = httpOk && statusOk && localReady && identityMatches

      DispatchQueue.main.async {
        // Discard stale poll responses started before a newer Start/Stop transition (§03.5).
        guard observedGen == self.lifecycleGeneration else {
          completion?(false)
          return
        }
        var next = self.state
        next.port = port
        next.localUrl = "http://localhost:\(port)"
        next.hostName = fallbackHostName
        next.reachable = ok
        if ok {
          next.hostStopped = false
          next.stopUnverified = false
          next.stopErrorMessage = nil
          next.runtimeUnavailable = false
          next.runtimeErrorMessage = nil
        }
        if ok, let json {
          next.setupRequired = (json["setup_required"] as? Bool) ?? false
          next.remoteReady = (json["remote_ready"] as? Bool) ?? false
          next.managedRemoteReady = (json["managed_remote_ready"] as? Bool) ?? next.remoteReady
          next.selfHostedActive = (json["self_hosted_active"] as? Bool) ?? false
          next.anyRemoteReady = (json["any_remote_ready"] as? Bool) ?? (next.remoteReady || next.selfHostedActive)
          next.pairingQrAvailable = (json["pairing_qr_available"] as? Bool) ?? next.anyRemoteReady
          next.remoteState = (json["remote_state"] as? String) ?? (next.managedRemoteReady ? "remote_ready" : (next.selfHostedActive ? "self_hosted" : "local_only"))
          if let hostDisplay = (json["display_name"] as? String) ?? (json["host_name"] as? String),
             !hostDisplay.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            next.hostName = hostDisplay.trimmingCharacters(in: .whitespacesAndNewlines)
          }
          if let local = json["local_url"] as? String, !local.isEmpty {
            next.localUrl = local
          }
          if let shUrl = json["self_hosted_url"] as? String, !shUrl.isEmpty {
            next.selfHostedUrl = shUrl
          } else {
            next.selfHostedUrl = nil
          }
          if let remote = json["remote_url"] as? String, !remote.isEmpty {
            next.remoteUrl = remote
          } else if next.selfHostedActive, let shUrl = next.selfHostedUrl {
            next.remoteUrl = shUrl
          } else {
            next.remoteUrl = nil
          }
          next.updateAvailable = (json["update_available"] as? Bool) ?? false
          next.newestVersion = json["newest_version"] as? String
          if let count = json["active_sessions_count"] as? Int {
            next.activeSessionsCount = count
          } else if let count = json["sessions"] as? Int {
            next.activeSessionsCount = count
          }
        }
        let changed = (next != self.state)
        self.state = next
        if changed {
          self.updateStatusIcon()
          self.popoverViewController.update(state: self.state)
          if self.popover.isShown {
            self.popover.contentSize = self.popoverViewController.preferredContentSize
          }
        }
        if ok && openOnFirstReachable && !self.didAutoOpenBrowser && !self.attachOnly {
          self.didAutoOpenBrowser = true
          self.openDefaultDestination()
        }
        completion?(ok)
      }
    }.resume()
  }

  private func openURLString(_ raw: String) {
    guard let url = URL(string: raw) else { return }
    NSWorkspace.shared.open(url)
  }

  private func openDefaultDestination() {
    let base = state.localUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    if state.setupRequired {
      if let token = issueSetupInitToken(configDir: configDir) {
        openURLString("\(base)/app/setup?init_token=\(token)")
      } else {
        openURLString("\(base)/app/setup")
      }
    } else {
      openURLString("\(base)/app/sessions")
    }
  }

  @objc private func openUpdateSection() {
    let base = state.localUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    openURLString("\(base)/app/settings#host-preferences-update-section")
  }

  @objc private func openOysterun() {
    openDefaultDestination()
  }

  @objc private func enableRemoteAccess() {
    let base = state.localUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    openURLString("\(base)/app/setup?step=phone&intent=managed_bind")
  }

  @objc private func generateQrCode() {
    let base = state.localUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    openURLString("\(base)/app/setup?step=phone&intent=direct_pair")
  }

  @objc private func copyRemoteUrl() {
    guard let remote = state.remoteUrl ?? state.selfHostedUrl, !remote.isEmpty else { return }
    let pb = NSPasteboard.general
    pb.clearContents()
    pb.setString(remote, forType: .string)
  }

  @objc private func openHostPreferences() {
    let base = state.localUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    openURLString("\(base)/app/settings")
  }

  // Q6: Quit Oysterun App (⌘Q) ONLY exits the menu bar UI; Core keeps running untouched.
  @objc private func quitApp() {
    pollTimer?.invalidate()
    pollTimer = nil
    removePopoverMonitors()
    NSApp.terminate(nil)
  }

  // Q7: Start Oysterun Host from verified Host Stopped state without reopening the App.
  // If CLI already started the same Host, reattaches without spawning a duplicate.
  @objc private func startHostFromStopped() {
    lifecycleGeneration += 1
    state.hostStopped = false
    state.stopUnverified = false
    state.stopErrorMessage = nil
    updateStatusIcon()
    popoverViewController.update(state: state)
    ensureHostRunningAndPoll()
  }

  // Q7: Stop Oysterun Host stops Core while keeping the menu bar App open.
  // Shows Host Stopped ONLY after verifying the target Core actually stopped.
  @objc private func stopHost() {
    if state.activeSessionsCount > 0 {
      NSApp.activate(ignoringOtherApps: true)
      let alert = NSAlert()
      alert.messageText = "Stop Oysterun Host?"
      let plural = state.activeSessionsCount == 1 ? "" : "s"
      alert.informativeText = "\(state.activeSessionsCount) active Session\(plural) will pause until you start Oysterun Host again."
      alert.alertStyle = .warning
      if let logoUrl = Bundle.main.url(forResource: "OysterunLogo", withExtension: "png"),
         let logo = NSImage(contentsOf: logoUrl) {
        alert.icon = logo
      }
      alert.addButton(withTitle: "Stop Host")
      alert.addButton(withTitle: "Cancel")
      if alert.runModal() != .alertFirstButtonReturn {
        return
      }
    }

    lifecycleGeneration += 1
    let stopGen = lifecycleGeneration
    guard let spec = resolveHostLauncherCommand(subcommand: "stop") else {
      state.stopUnverified = true
      state.stopErrorMessage = "Host runtime launcher unavailable"
      updateStatusIcon()
      popoverViewController.update(state: state)
      return
    }

    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      guard let self else { return }
      let stopProc = Process()
      stopProc.executableURL = URL(fileURLWithPath: spec.executablePath)
      stopProc.arguments = spec.arguments
      var env = ProcessInfo.processInfo.environment
      env["OYSTERUN_CONFIG_DIR"] = self.configDir.path
      for (key, value) in spec.extraEnv {
        env[key] = value
      }
      stopProc.environment = env
      stopProc.standardOutput = FileHandle.nullDevice
      let errPipe = Pipe()
      stopProc.standardError = errPipe
      var exitStatus: Int32 = -1
      do {
        try stopProc.run()
        stopProc.waitUntilExit()
        exitStatus = stopProc.terminationStatus
      } catch {
        DispatchQueue.main.async {
          guard stopGen == self.lifecycleGeneration else { return }
          self.state.stopUnverified = true
          self.state.stopErrorMessage = "Failed to stop Host: \(error.localizedDescription)"
          self.updateStatusIcon()
          self.popoverViewController.update(state: self.state)
        }
        return
      }

      // Verify target Host is genuinely no longer reachable before displaying Host Stopped.
      let port = readConfiguredPort(configDir: self.configDir)
      var stillReachable = false
      if let healthUrl = URL(string: "http://127.0.0.1:\(port)/health") {
        let sem = DispatchSemaphore(value: 0)
        var req = URLRequest(url: healthUrl)
        req.timeoutInterval = 1.5
        URLSession.shared.dataTask(with: req) { _, resp, _ in
          stillReachable = (resp as? HTTPURLResponse)?.statusCode == 200
          sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 2.0)
      }

      DispatchQueue.main.async {
        guard stopGen == self.lifecycleGeneration else { return }
        self.hostProcess = nil
        if exitStatus == 0 && !stillReachable {
          self.state.reachable = false
          self.state.hostStopped = true
          self.state.stopUnverified = false
          self.state.stopErrorMessage = nil
        } else {
          let errText = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
          self.state.hostStopped = false
          self.state.stopUnverified = true
          self.state.stopErrorMessage = stillReachable
            ? "Host is still responding on localhost:\(port)"
            : (errText.isEmpty ? "Stop exited with code \(exitStatus)" : String(errText.prefix(160)))
        }
        self.updateStatusIcon()
        self.popoverViewController.update(state: self.state)
        if self.popover.isShown {
          self.popover.contentSize = self.popoverViewController.preferredContentSize
        }
      }
    }
  }
}

// Deterministic CLI self-test mode for automated verification of Dark/Light appearance resolution (UAT-02).
if CommandLine.arguments.contains("--dump-appearance-check") {
  _ = NSApplication.shared
  func colorMetrics(_ cgColor: CGColor?) -> [String: Any] {
    guard let cg = cgColor,
          let rgb = NSColor(cgColor: cg)?.usingColorSpace(.sRGB) else {
      return ["r": -1.0, "g": -1.0, "b": -1.0, "luminance": -1.0]
    }
    let r = Double(rgb.redComponent)
    let g = Double(rgb.greenComponent)
    let b = Double(rgb.blueComponent)
    let lum = 0.299 * r + 0.587 * g + 0.114 * b
    return [
      "r": (r * 1000).rounded() / 1000,
      "g": (g * 1000).rounded() / 1000,
      "b": (b * 1000).rounded() / 1000,
      "luminance": (lum * 1000).rounded() / 1000,
    ]
  }
  let vc = HostMenuPopoverViewController { _ in }
  var sample = HostMenuState()
  sample.reachable = true
  sample.setupRequired = false
  sample.updateAvailable = true
  sample.newestVersion = "2.0.0"
  // Simulate detached loadView + update BEFORE attaching to a Dark Mode window!
  vc.update(state: sample)

  let win = NSWindow(
    contentRect: NSRect(x: 0, y: 0, width: 320, height: 320),
    styleMask: [.borderless],
    backing: .buffered,
    defer: false
  )
  win.contentView = vc.view

  func snapshot(for appearanceName: NSAppearance.Name) -> [String: Any] {
    let ap = NSAppearance(named: appearanceName)!
    win.appearance = ap
    vc.view.viewDidChangeEffectiveAppearance()
    vc.view.updateLayer()
    vc.refreshAppearance()
    var primaryCg: CGColor?
    var secondaryCg: CGColor?
    var dividerCg: CGColor?
    ap.performAsCurrentDrawingAppearance {
      primaryCg = PopoverPalette.primaryText.cgColor
      secondaryCg = PopoverPalette.secondaryText.cgColor
      dividerCg = PopoverPalette.divider.cgColor
    }
    return [
      "card_background": colorMetrics(vc.view.layer?.backgroundColor),
      "primary_text": colorMetrics(primaryCg),
      "secondary_text": colorMetrics(secondaryCg),
      "divider": colorMetrics(dividerCg),
    ]
  }

  let report: [String: Any] = [
    "light": snapshot(for: .aqua),
    "dark": snapshot(for: .darkAqua),
  ]
  if let data = try? JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]),
     let str = String(data: data, encoding: .utf8) {
    print(str)
  }
  exit(0)
}

// Deterministic CLI self-test mode for automated verification of Override 1 menu structure & failure state.
if let idx = CommandLine.arguments.firstIndex(of: "--dump-menu-state"), idx + 1 < CommandLine.arguments.count {
  let mode = CommandLine.arguments[idx + 1]
  var sample = HostMenuState(
    reachable: true,
    setupRequired: false,
    remoteReady: false,
    remoteState: "local_only",
    hostName: "Oysterun Mac",
    port: 8802,
    localUrl: "http://localhost:8802",
    remoteUrl: nil,
    updateAvailable: false,
    newestVersion: nil,
    activeSessionsCount: 0,
    runtimeUnavailable: false,
    runtimeErrorMessage: nil
  )
  if mode == "remote-ready" {
    sample.remoteReady = true
    sample.managedRemoteReady = true
    sample.anyRemoteReady = true
    sample.pairingQrAvailable = true
    sample.remoteState = "remote_ready"
    sample.remoteUrl = "https://example.oysterun.app"
  } else if mode == "self-hosted" {
    sample.remoteReady = false
    sample.managedRemoteReady = false
    sample.selfHostedActive = true
    sample.anyRemoteReady = true
    sample.pairingQrAvailable = true
    sample.remoteState = "self_hosted"
    sample.selfHostedUrl = "https://oysterun.example.com"
    sample.remoteUrl = "https://oysterun.example.com"
  } else if mode == "update-available" {
    sample.updateAvailable = true
    sample.newestVersion = "2.0.0"
  } else if mode == "setup-required" {
    sample.setupRequired = true
  } else if mode == "runtime-unavailable" {
    sample.reachable = false
    sample.runtimeUnavailable = true
    sample.runtimeErrorMessage = "Bundled runtime missing"
  } else if mode == "host-stopped" {
    sample.reachable = false
    sample.hostStopped = true
  } else if mode == "stop-unverified" {
    sample.reachable = true
    sample.stopUnverified = true
    sample.stopErrorMessage = "Host is still responding on localhost:8802"
  }
  let descriptors = buildMenuDescriptors(for: sample)
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
  if let out = try? encoder.encode(descriptors), let str = String(data: out, encoding: .utf8) {
    print(str)
  }
  exit(0)
}

let app = NSApplication.shared
let delegate = OysterunHostAppDelegate()
app.delegate = delegate
app.run()
