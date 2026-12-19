import AppKit
import CryptoKit
import Foundation
import Security

struct HostMenuState: Equatable {
  var reachable: Bool = false
  var setupRequired: Bool = false
  var remoteReady: Bool = false
  var remoteState: String = "local_only"
  var port: Int = 8802
  var localUrl: String = "http://localhost:8802"
  var remoteUrl: String? = nil
  var updateAvailable: Bool = false
  var newestVersion: String? = nil
  var activeSessionsCount: Int = 0
}

enum MenuItemAction: String {
  case none
  case openUpdate
  case openOysterun
  case enableRemoteAccess
  case generateQrCode
  case copyRemoteUrl
  case openHostPreferences
  case stopHost
}

struct MenuItemDescriptor: Codable {
  let id: String
  let title: String
  let enabled: Bool
  let keyEquivalent: String
  let separatorBefore: Bool
}

func buildMenuDescriptors(for state: HostMenuState) -> [MenuItemDescriptor] {
  var items: [MenuItemDescriptor] = []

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

  let statusTitle: String
  if !state.reachable {
    statusTitle = "Starting Oysterun Host…"
  } else if state.setupRequired {
    statusTitle = "Setup required · Local only"
  } else if state.remoteReady {
    statusTitle = "Running · Remote Ready"
  } else {
    statusTitle = "Running · Local only"
  }

  items.append(
    MenuItemDescriptor(
      id: "status",
      title: statusTitle,
      enabled: false,
      keyEquivalent: "",
      separatorBefore: state.updateAvailable
    )
  )

  items.append(
    MenuItemDescriptor(
      id: "open_oysterun",
      title: "Open Oysterun",
      enabled: true,
      keyEquivalent: "",
      separatorBefore: true
    )
  )

  // Override 1 (P848):
  // - Local only: single honest item "Enable Remote Access…" opening /app/setup?step=phone (NO Copy Remote URL row).
  // - Remote Ready: expand to both "Generate QR Code" and "Copy Remote URL (⌘C)".
  if state.remoteReady {
    items.append(
      MenuItemDescriptor(
        id: "generate_qr_code",
        title: "Generate QR Code",
        enabled: true,
        keyEquivalent: "",
        separatorBefore: false
      )
    )
    items.append(
      MenuItemDescriptor(
        id: "copy_remote_url",
        title: "Copy Remote URL",
        enabled: (state.remoteUrl?.isEmpty == false),
        keyEquivalent: "c",
        separatorBefore: false
      )
    )
  } else {
    items.append(
      MenuItemDescriptor(
        id: "enable_remote_access",
        title: "Enable Remote Access…",
        enabled: true,
        keyEquivalent: "",
        separatorBefore: false
      )
    )
  }

  items.append(
    MenuItemDescriptor(
      id: "host_preferences",
      title: "Host Preferences",
      enabled: true,
      keyEquivalent: "",
      separatorBefore: false
    )
  )

  items.append(
    MenuItemDescriptor(
      id: "stop_host",
      title: "Stop Oysterun Host",
      enabled: true,
      keyEquivalent: "",
      separatorBefore: true
    )
  )

  return items
}

func resolveConfigDir() -> URL {
  if let override = ProcessInfo.processInfo.environment["OYSTERUN_CONFIG_DIR"], !override.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    return URL(fileURLWithPath: (override as NSString).expandingTildeInPath, isDirectory: true)
  }
  return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".oysterun", isDirectory: true)
}

func readConfiguredPort(configDir: URL) -> Int {
  let candidates = [
    configDir.appendingPathComponent("config/host.json"),
    configDir.appendingPathComponent("config.json"),
  ]
  for configPath in candidates {
    guard let data = try? Data(contentsOf: configPath),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else {
      continue
    }
    if let port = obj["port"] as? Int, port > 0 && port < 65536 {
      return port
    }
    if let portStr = obj["port"] as? String, let port = Int(portStr), port > 0 && port < 65536 {
      return port
    }
  }
  return 8802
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

final class OysterunHostAppDelegate: NSObject, NSApplicationDelegate {
  private var statusItem: NSStatusItem?
  private var state = HostMenuState()
  private var pollTimer: Timer?
  private var hostProcess: Process?
  private var didAutoOpenBrowser = false
  private let configDir = resolveConfigDir()
  private let noAutoOpen = CommandLine.arguments.contains("--no-auto-open")

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.setActivationPolicy(.accessory)
    state.port = readConfiguredPort(configDir: configDir)
    state.localUrl = "http://localhost:\(state.port)"

    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    statusItem = item
    updateStatusIcon()
    rebuildMenu()

    ensureHostRunningAndPoll()
    pollTimer = Timer.scheduledTimer(withTimeInterval: 5.0, repeats: true) { [weak self] _ in
      guard let self else { return }
      self.pollHealth(openOnFirstReachable: !self.noAutoOpen && !self.didAutoOpenBrowser)
    }
  }

  func applicationWillTerminate(_ notification: Notification) {
    pollTimer?.invalidate()
    pollTimer = nil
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
      button.toolTip = state.remoteReady ? "Oysterun Host · Remote Ready" : "Oysterun Host · Local only"
      return
    }
    // Composite monochrome template icon + small amber/terracotta update indicator dot in top-right corner.
    let size = NSSize(width: 18, height: 18)
    let composed = NSImage(size: size)
    composed.lockFocus()
    base.draw(in: NSRect(origin: .zero, size: size), from: .zero, operation: .sourceOver, fraction: 1.0)
    NSColor(calibratedRed: 0.76, green: 0.35, blue: 0.20, alpha: 1.0).setFill()
    NSBezierPath(ovalIn: NSRect(x: 12.0, y: 12.0, width: 5.5, height: 5.5)).fill()
    composed.unlockFocus()
    composed.isTemplate = false
    button.image = composed
    button.toolTip = "Oysterun Host · Update Available"
  }

  private func rebuildMenu() {
    let menu = NSMenu()
    menu.autoenablesItems = false
    for descriptor in buildMenuDescriptors(for: state) {
      if descriptor.separatorBefore {
        menu.addItem(.separator())
      }
      let item = NSMenuItem(title: descriptor.title, action: selectorFor(descriptor.id), keyEquivalent: descriptor.keyEquivalent)
      item.target = self
      item.isEnabled = descriptor.enabled
      if !descriptor.keyEquivalent.isEmpty {
        item.keyEquivalentModifierMask = [.command]
      }
      menu.addItem(item)
    }
    statusItem?.menu = menu
  }

  private func selectorFor(_ id: String) -> Selector? {
    switch id {
    case "update_available": return #selector(openUpdateSection)
    case "open_oysterun": return #selector(openOysterun)
    case "enable_remote_access": return #selector(enableRemoteAccess)
    case "generate_qr_code": return #selector(generateQrCode)
    case "copy_remote_url": return #selector(copyRemoteUrl)
    case "host_preferences": return #selector(openHostPreferences)
    case "stop_host": return #selector(stopHost)
    default: return nil
    }
  }

  private func resolveHostLauncherCommand(subcommand: String = "start") -> (String, [String])? {
    // 1. Optional bundled runtime inside .app Resources (never touches user PATH or ~/.npmrc).
    if let resourceURL = Bundle.main.resourceURL {
      let bundledNode = resourceURL.appendingPathComponent("runtime/node")
      let bundledCli = resourceURL.appendingPathComponent("runtime/bin/oysterun.mjs")
      if FileManager.default.isExecutableFile(atPath: bundledNode.path) && FileManager.default.fileExists(atPath: bundledCli.path) {
        return (bundledNode.path, [bundledCli.path, subcommand])
      }
    }
    // 2. Existing installed oysterun CLI (read-only lookup; never modifies PATH or npm config).
    let home = FileManager.default.homeDirectoryForCurrentUser.path
    let candidates = [
      ProcessInfo.processInfo.environment["OYSTERUN_CLI_BIN"] ?? "",
      "\(home)/.local/bin/oysterun",
      "/opt/homebrew/bin/oysterun",
      "/usr/local/bin/oysterun",
    ].filter { !$0.isEmpty }
    for path in candidates {
      if FileManager.default.isExecutableFile(atPath: path) {
        return (path, [subcommand])
      }
    }
    return nil
  }

  private func ensureHostRunningAndPoll() {
    pollHealth(openOnFirstReachable: !noAutoOpen) { [weak self] reachable in
      guard let self else { return }
      if reachable { return }
      self.startLocalHostProcess()
      // Poll briefly while booting so the browser opens as soon as /health is ready.
      for delay in [1.0, 2.5, 4.5, 7.0, 10.0] {
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
          guard let self, !self.state.reachable else { return }
          self.pollHealth(openOnFirstReachable: !self.noAutoOpen)
        }
      }
    }
  }

  private func startLocalHostProcess() {
    guard hostProcess == nil, let (exe, args) = resolveHostLauncherCommand() else { return }
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: exe)
    proc.arguments = args
    var env = ProcessInfo.processInfo.environment
    env["OYSTERUN_CONFIG_DIR"] = configDir.path
    proc.environment = env
    proc.standardOutput = FileHandle.nullDevice
    proc.standardError = FileHandle.nullDevice
    do {
      try proc.run()
      hostProcess = proc
    } catch {
      hostProcess = nil
    }
  }

  private func pollHealth(openOnFirstReachable: Bool, completion: ((Bool) -> Void)? = nil) {
    let port = readConfiguredPort(configDir: configDir)
    guard let url = URL(string: "http://127.0.0.1:\(port)/health") else {
      completion?(false)
      return
    }
    var req = URLRequest(url: url)
    req.timeoutInterval = 2.0
    URLSession.shared.dataTask(with: req) { [weak self] data, response, _ in
      guard let self else { return }
      let ok = (response as? HTTPURLResponse)?.statusCode == 200
      var next = self.state
      next.port = port
      next.localUrl = "http://localhost:\(port)"
      next.reachable = ok
      if ok, let data, let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
        next.setupRequired = (json["setup_required"] as? Bool) ?? false
        next.remoteReady = (json["remote_ready"] as? Bool) ?? false
        next.remoteState = (json["remote_state"] as? String) ?? (next.remoteReady ? "remote_ready" : "local_only")
        if let local = json["local_url"] as? String, !local.isEmpty {
          next.localUrl = local
        }
        if let remote = json["remote_url"] as? String, !remote.isEmpty {
          next.remoteUrl = remote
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
      DispatchQueue.main.async {
        let changed = (next != self.state)
        self.state = next
        if changed {
          self.updateStatusIcon()
          self.rebuildMenu()
        }
        if ok && openOnFirstReachable && !self.didAutoOpenBrowser {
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
    openURLString("\(base)/app/setup?step=phone")
  }

  @objc private func generateQrCode() {
    let base = state.localUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    openURLString("\(base)/app/setup?step=phone")
  }

  @objc private func copyRemoteUrl() {
    guard let remote = state.remoteUrl, !remote.isEmpty else { return }
    let pb = NSPasteboard.general
    pb.clearContents()
    pb.setString(remote, forType: .string)
  }

  @objc private func openHostPreferences() {
    let base = state.localUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    openURLString("\(base)/app/settings")
  }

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

    if let proc = hostProcess, proc.isRunning {
      proc.terminate()
    }
    if let (exe, args) = resolveHostLauncherCommand(subcommand: "stop") {
      let stopProc = Process()
      stopProc.executableURL = URL(fileURLWithPath: exe)
      stopProc.arguments = args
      var env = ProcessInfo.processInfo.environment
      env["OYSTERUN_CONFIG_DIR"] = configDir.path
      stopProc.environment = env
      stopProc.standardOutput = FileHandle.nullDevice
      stopProc.standardError = FileHandle.nullDevice
      try? stopProc.run()
      stopProc.waitUntilExit()
    }
    NSApp.terminate(nil)
  }
}

// Deterministic CLI self-test mode for automated verification of Override 1 menu structure.
if let idx = CommandLine.arguments.firstIndex(of: "--dump-menu-state"), idx + 1 < CommandLine.arguments.count {
  let mode = CommandLine.arguments[idx + 1]
  var sample = HostMenuState(reachable: true, setupRequired: false, remoteReady: false, remoteState: "local_only", port: 8802, localUrl: "http://localhost:8802", remoteUrl: nil, updateAvailable: false, newestVersion: nil, activeSessionsCount: 0)
  if mode == "remote-ready" {
    sample.remoteReady = true
    sample.remoteState = "remote_ready"
    sample.remoteUrl = "https://example.oysterun.app"
  } else if mode == "update-available" {
    sample.updateAvailable = true
    sample.newestVersion = "2.0.0"
  } else if mode == "setup-required" {
    sample.setupRequired = true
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
