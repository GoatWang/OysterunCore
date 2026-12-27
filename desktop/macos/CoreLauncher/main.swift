import CryptoKit
import Foundation

// P879 §01.1: Standalone native macOS CoreLauncher.
// Resolves one fixed immutable Core version directory from the per-account catalog
// at ~/Library/Application Support/Oysterun/Core/ BEFORE invoking Node so App, CLI,
// and macOS login triggers always launch the exact same version and Host identity.

struct CoreTargetResolution: Codable {
  let resolved: Bool
  let core_root: String
  let config_dir: String
  let opaque_host_id: String
  let digest: String?
  let version: String?
  let node_bin: String?
  let cli_path: String?
  let app_dir: String?
  let error: String?
}

func resolveAccountHome() -> String {
  if let pw = getpwuid(getuid()), let homeC = pw.pointee.pw_dir {
    return String(cString: homeC)
  }
  return FileManager.default.homeDirectoryForCurrentUser.path
}

func canonicalPath(_ raw: String) -> String {
  let expanded = (raw as NSString).expandingTildeInPath
  if let cPtr = realpath(expanded, nil) {
    defer { free(cPtr) }
    return String(cString: cPtr)
  }
  return URL(fileURLWithPath: expanded).standardizedFileURL.path
}

func resolveCoreRoot() -> String {
  if let override = ProcessInfo.processInfo.environment["OYSTERUN_MACOS_CORE_ROOT"],
     !override.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    return canonicalPath(override.trimmingCharacters(in: .whitespacesAndNewlines))
  }
  return URL(fileURLWithPath: resolveAccountHome())
    .appendingPathComponent("Library/Application Support/Oysterun/Core", isDirectory: true)
    .path
}

func resolveDefaultConfigDir() -> String {
  return URL(fileURLWithPath: resolveAccountHome())
    .appendingPathComponent(".oysterun", isDirectory: true)
    .path
}

func computeOpaqueHostId(uid: uid_t, configDir: String, localHostId: String?) -> String {
  let canonical = canonicalPath(configDir)
  let localIdJson: String
  if let id = localHostId?.trimmingCharacters(in: .whitespacesAndNewlines), !id.isEmpty {
    let escaped = id.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
    localIdJson = "\"\(escaped)\""
  } else {
    localIdJson = "null"
  }
  let escapedConfig = canonical.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
  let payload = "{\"v\":1,\"uid\":\(uid),\"config_dir\":\"\(escapedConfig)\",\"local_host_id\":\(localIdJson)}"
  let digest = SHA256.hash(data: Data("oysterun-macos-host-id:v1:\(payload)".utf8))
  return digest.map { String(format: "%02x", $0) }.joined().prefix(32).description
}

func readLocalHostId(configDir: String) -> String? {
  // Exact priority order matching host-service/config.mjs resolveLocalHostIdentity()
  // and host-service/macos-core-target.mjs readLocalHostIdFromConfigDir().
  let readJson = { (url: URL) -> [String: Any]? in
    guard let data = try? Data(contentsOf: url),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      return nil
    }
    return obj
  }
  let base = URL(fileURLWithPath: configDir, isDirectory: true)
  let cfg = readJson(base.appendingPathComponent("config/host.json"))
    ?? readJson(base.appendingPathComponent("config.json"))
    ?? [:]
  if let val = cfg["local_host_id"] as? String, !val.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    return val.trimmingCharacters(in: .whitespacesAndNewlines)
  }
  let cloud = readJson(base.appendingPathComponent("config/cloud-identity.json"))
    ?? readJson(base.appendingPathComponent("cloud_identity.json"))
    ?? [:]
  for candidate in [cloud["host_id"], cloud["device_id"], cfg["host_id"], cfg["device_id"]] {
    if let val = candidate as? String, !val.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      return val.trimmingCharacters(in: .whitespacesAndNewlines)
    }
  }
  return nil
}

func readCurrentBootSessionId() -> String? {
  if let override = ProcessInfo.processInfo.environment["OYSTERUN_BOOT_ID"]?.trimmingCharacters(in: .whitespacesAndNewlines),
     !override.isEmpty {
    return override
  }
  var size: size_t = 0
  guard sysctlbyname("kern.bootsessionuuid", nil, &size, nil, 0) == 0, size > 1 else {
    return nil
  }
  var buf = [CChar](repeating: 0, count: size)
  guard sysctlbyname("kern.bootsessionuuid", &buf, &size, nil, 0) == 0 else {
    return nil
  }
  let uuid = String(cString: buf).trimmingCharacters(in: .whitespacesAndNewlines)
  return uuid.isEmpty ? nil : uuid
}

func readCurrentGuiSessionId() -> String? {
  let env = ProcessInfo.processInfo.environment
  if let override = env["OYSTERUN_GUI_SESSION_ID"]?.trimmingCharacters(in: .whitespacesAndNewlines),
     !override.isEmpty {
    return override
  }
  if let secId = env["SECURITYSESSIONID"]?.trimmingCharacters(in: .whitespacesAndNewlines),
     !secId.isEmpty {
    return secId
  }
  let proc = Process()
  proc.executableURL = URL(fileURLWithPath: "/bin/launchctl")
  proc.arguments = ["print", "gui/\(getuid())"]
  let pipe = Pipe()
  proc.standardOutput = pipe
  proc.standardError = FileHandle.nullDevice
  do {
    try proc.run()
    proc.waitUntilExit()
  } catch {
    return nil
  }
  guard proc.terminationStatus == 0 else { return nil }
  let out = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
  for line in out.components(separatedBy: .newlines) {
    let trimmed = line.trimmingCharacters(in: .whitespaces)
    if trimmed.hasPrefix("asid = ") {
      let val = trimmed.dropFirst("asid = ".count).trimmingCharacters(in: .whitespaces)
      if !val.isEmpty { return "asid:\(val)" }
    }
  }
  return nil
}

func isValidDigest(_ digest: String) -> Bool {
  guard digest.count >= 12 && digest.count <= 64 else { return false }
  return digest.unicodeScalars.allSatisfy { CharacterSet(charactersIn: "0123456789abcdefABCDEF").contains($0) }
}

func resolveTarget(coreRoot: String, configDir: String) -> CoreTargetResolution {
  let canonicalConfig = canonicalPath(configDir)
  let localHostId = readLocalHostId(configDir: canonicalConfig)
  let opaqueId = computeOpaqueHostId(uid: getuid(), configDir: canonicalConfig, localHostId: localHostId)
  let catalogUrl = URL(fileURLWithPath: coreRoot).appendingPathComponent("catalog.json")

  guard let data = try? Data(contentsOf: catalogUrl),
        let catalog = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
        (catalog["schema"] as? String) == "oysterun.macos_core_catalog.v1" else {
    return CoreTargetResolution(
      resolved: false,
      core_root: coreRoot,
      config_dir: canonicalConfig,
      opaque_host_id: opaqueId,
      digest: nil,
      version: nil,
      node_bin: nil,
      cli_path: nil,
      app_dir: nil,
      error: "core_catalog_missing_or_invalid"
    )
  }

  let hosts = (catalog["hosts"] as? [String: Any]) ?? [:]
  var binding = hosts[opaqueId] as? [String: Any]
  if binding == nil {
    let matches = hosts.values.compactMap { $0 as? [String: Any] }.filter {
      ($0["config_dir"] as? String) == canonicalConfig
    }
    if matches.count == 1 {
      binding = matches[0]
    } else if matches.count > 1 {
      return CoreTargetResolution(
        resolved: false,
        core_root: coreRoot,
        config_dir: canonicalConfig,
        opaque_host_id: opaqueId,
        digest: nil,
        version: nil,
        node_bin: nil,
        cli_path: nil,
        app_dir: nil,
        error: "ambiguous_host_binding"
      )
    }
  }

  let chosenDigest = (binding?["active_version_digest"] as? String)
    ?? (catalog["default_version_digest"] as? String)
  guard let digest = chosenDigest, isValidDigest(digest) else {
    return CoreTargetResolution(
      resolved: false,
      core_root: coreRoot,
      config_dir: canonicalConfig,
      opaque_host_id: opaqueId,
      digest: nil,
      version: nil,
      node_bin: nil,
      cli_path: nil,
      app_dir: nil,
      error: "core_version_not_selected"
    )
  }

  let versionDir = URL(fileURLWithPath: coreRoot)
    .appendingPathComponent("versions", isDirectory: true)
    .appendingPathComponent(digest, isDirectory: true)
  let nodeBin = versionDir.appendingPathComponent("runtime/bin/node").path
  let cliPath = versionDir.appendingPathComponent("app/bin/oysterun.mjs").path
  let appDir = versionDir.appendingPathComponent("app", isDirectory: true).path

  guard FileManager.default.isExecutableFile(atPath: nodeBin),
        FileManager.default.fileExists(atPath: cliPath) else {
    return CoreTargetResolution(
      resolved: false,
      core_root: coreRoot,
      config_dir: canonicalConfig,
      opaque_host_id: opaqueId,
      digest: digest,
      version: nil,
      node_bin: nodeBin,
      cli_path: cliPath,
      app_dir: appDir,
      error: "core_version_files_missing"
    )
  }

  let versionsMap = (catalog["versions"] as? [String: Any]) ?? [:]
  let meta = versionsMap[digest] as? [String: Any]
  let version = meta?["version"] as? String

  return CoreTargetResolution(
    resolved: true,
    core_root: coreRoot,
    config_dir: canonicalConfig,
    opaque_host_id: (binding?["opaque_host_id"] as? String) ?? opaqueId,
    digest: digest,
    version: version,
    node_bin: nodeBin,
    cli_path: cliPath,
    app_dir: appDir,
    error: nil
  )
}

func execCoreCli(target: CoreTargetResolution, subcommandArgs: [String]) -> Never {
  guard target.resolved, let nodeBin = target.node_bin, let cliPath = target.cli_path, let appDir = target.app_dir else {
    fputs("oysterun-core-launcher: cannot resolve Core target (\(target.error ?? "unknown"))\n", stderr)
    exit(1)
  }
  setenv("OYSTERUN_PRIVATE_BUNDLED_RUNTIME", "1", 1)
  setenv("OYSTERUN_MACOS_CORE_ROOT", target.core_root, 1)
  setenv("OYSTERUN_CONFIG_DIR", target.config_dir, 1)
  setenv("OYSTERUN_NODE_BIN", nodeBin, 1)
  setenv("OYSTERUN_REPO_ROOT", appDir, 1)

  let argvStrings = [nodeBin, cliPath] + subcommandArgs
  var cArgs: [UnsafeMutablePointer<CChar>?] = argvStrings.map { strdup($0) }
  cArgs.append(nil)
  execv(nodeBin, &cArgs)
  perror("oysterun-core-launcher: execv failed")
  exit(127)
}

func parseArgs() -> (command: String, configDir: String, hostKey: String?, extra: [String]) {
  let raw = Array(CommandLine.arguments.dropFirst())
  guard let cmd = raw.first else {
    return ("help", resolveDefaultConfigDir(), nil, [])
  }
  var configDir = ProcessInfo.processInfo.environment["OYSTERUN_CONFIG_DIR"] ?? resolveDefaultConfigDir()
  var hostKey: String? = nil
  var extra: [String] = []
  var i = 1
  while i < raw.count {
    let arg = raw[i]
    if arg == "--config-dir", i + 1 < raw.count {
      configDir = raw[i + 1]
      i += 2
    } else if arg == "--host-key", i + 1 < raw.count {
      hostKey = raw[i + 1]
      i += 2
    } else {
      extra.append(arg)
      i += 1
    }
  }
  return (cmd, configDir, hostKey, extra)
}

let parsed = parseArgs()
let coreRoot = resolveCoreRoot()

switch parsed.command {
case "resolve":
  let target = resolveTarget(coreRoot: coreRoot, configDir: parsed.configDir)
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
  if let out = try? encoder.encode(target), let text = String(data: out, encoding: .utf8) {
    print(text)
  }
  exit(target.resolved ? 0 : 1)

case "run-host":
  let target = resolveTarget(coreRoot: coreRoot, configDir: parsed.configDir)
  execCoreCli(target: target, subcommandArgs: ["start"] + parsed.extra)

case "cli":
  let target = resolveTarget(coreRoot: coreRoot, configDir: parsed.configDir)
  execCoreCli(target: target, subcommandArgs: parsed.extra)

case "login-trigger":
  let target = resolveTarget(coreRoot: coreRoot, configDir: parsed.configDir)
  guard target.resolved, let nodeBin = target.node_bin, let appDir = target.app_dir else {
    exit(0)
  }
  let localHostId = readLocalHostId(configDir: target.config_dir)
  guard let bootId = readCurrentBootSessionId(),
        let guiSessionId = readCurrentGuiSessionId() else {
    // Fail closed if real OS boot UUID or Aqua GUI session ID cannot be observed.
    exit(0)
  }
  // Delegate login-claim evaluation cleanly to macos-login-preference.mjs inside the pinned Core version
  // so boot/GUI session claim, manual-stop suppression, and single-instance start stay unified.
  let helperScript = """
import { claimMacLoginStartupEvent } from './host-service/macos-login-preference.mjs';
import { isDefaultMacHostConfigDir } from './host-service/macos-core-target.mjs';
const claim = claimMacLoginStartupEvent({
  configDir: process.env.OYSTERUN_CONFIG_DIR,
  localHostId: process.env.OYSTERUN_LOCAL_HOST_ID || null,
  coreRoot: process.env.OYSTERUN_MACOS_CORE_ROOT,
  bootId: process.env.OYSTERUN_BOOT_ID || null,
  guiSessionId: process.env.OYSTERUN_GUI_SESSION_ID || null,
  approval: 'approved',
});
console.log(JSON.stringify({
  shouldStart: claim.shouldStart,
  reason: claim.reason,
  hostKey: claim.state?.host_key || null,
  statePath: claim.state?.state_path || null,
  isDefaultHost: isDefaultMacHostConfigDir(process.env.OYSTERUN_CONFIG_DIR),
}));
"""
  let proc = Process()
  proc.executableURL = URL(fileURLWithPath: nodeBin)
  proc.currentDirectoryURL = URL(fileURLWithPath: appDir)
  proc.arguments = ["--input-type=module", "-e", helperScript]
  var env = ProcessInfo.processInfo.environment
  env["OYSTERUN_CONFIG_DIR"] = target.config_dir
  env["OYSTERUN_MACOS_CORE_ROOT"] = target.core_root
  env["OYSTERUN_PRIVATE_BUNDLED_RUNTIME"] = "1"
  env["OYSTERUN_BOOT_ID"] = bootId
  env["OYSTERUN_GUI_SESSION_ID"] = guiSessionId
  if let localHostId = localHostId {
    env["OYSTERUN_LOCAL_HOST_ID"] = localHostId
  } else {
    env.removeValue(forKey: "OYSTERUN_LOCAL_HOST_ID")
  }
  proc.environment = env
  let pipe = Pipe()
  proc.standardOutput = pipe
  proc.standardError = FileHandle.nullDevice
  do {
    try proc.run()
    proc.waitUntilExit()
  } catch {
    exit(1)
  }
  let data = pipe.fileHandleForReading.readDataToEndOfFile()
  guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
        (obj["shouldStart"] as? Bool) == true else {
    exit(0)
  }
  // Start Core once via pinned Core CLI, then attach menu-bar App (Q9-5: no browser open) for default Host.
  let startProc = Process()
  startProc.executableURL = URL(fileURLWithPath: nodeBin)
  startProc.arguments = [target.cli_path!, "start"]
  startProc.environment = env
  startProc.standardOutput = FileHandle.nullDevice
  startProc.standardError = FileHandle.nullDevice
  try? startProc.run()
  startProc.waitUntilExit()

  if (obj["isDefaultHost"] as? Bool) == true {
    let appCandidates = [
      "/Applications/Oysterun Host.app",
      URL(fileURLWithPath: resolveAccountHome()).appendingPathComponent("Applications/Oysterun Host.app").path,
    ]
    if let appPath = appCandidates.first(where: { FileManager.default.fileExists(atPath: $0) }) {
      let openProc = Process()
      openProc.executableURL = URL(fileURLWithPath: "/usr/bin/open")
      openProc.arguments = ["-g", "-a", appPath, "--args", "--attach-only", "--no-auto-open"]
      try? openProc.run()
    }
  }
  exit(0)

default:
  print("Usage: oysterun-core-launcher <resolve|run-host|cli|login-trigger> [--config-dir <dir>]")
  exit(0)
}
