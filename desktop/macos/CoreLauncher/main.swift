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
  // Read BOTH config/host.json and config.json so a port-only stub in one file
  // never shadows local_host_id in the other.
  let readJson = { (url: URL) -> [String: Any]? in
    guard let data = try? Data(contentsOf: url),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      return nil
    }
    return obj
  }
  let base = URL(fileURLWithPath: configDir, isDirectory: true)
  let hostCfg = readJson(base.appendingPathComponent("config/host.json")) ?? [:]
  let legacyCfg = readJson(base.appendingPathComponent("config.json")) ?? [:]
  for candidate in [hostCfg["local_host_id"], legacyCfg["local_host_id"]] {
    if let val = candidate as? String, !val.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      return val.trimmingCharacters(in: .whitespacesAndNewlines)
    }
  }
  let cloudNew = readJson(base.appendingPathComponent("config/cloud-identity.json")) ?? [:]
  let cloudLegacy = readJson(base.appendingPathComponent("cloud_identity.json")) ?? [:]
  for candidate in [
    cloudNew["host_id"], cloudNew["device_id"],
    cloudLegacy["host_id"], cloudLegacy["device_id"],
    hostCfg["host_id"], hostCfg["device_id"],
    legacyCfg["host_id"], legacyCfg["device_id"],
  ] {
    if let val = candidate as? String, !val.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      return val.trimmingCharacters(in: .whitespacesAndNewlines)
    }
  }
  return nil
}

func readConfiguredHostPort(configDir: String) -> Int {
  let env = ProcessInfo.processInfo.environment
  if let rawEnv = env["OYSTERUN_PORT"], let parsed = Int(rawEnv.trimmingCharacters(in: .whitespacesAndNewlines)),
     parsed > 0 && parsed < 65536 {
    return parsed
  }
  let base = URL(fileURLWithPath: configDir, isDirectory: true)
  for rel in ["config/host.json", "config.json"] {
    let url = base.appendingPathComponent(rel)
    if let data = try? Data(contentsOf: url),
       let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
      if let p = obj["port"] as? Int, p > 0 && p < 65536 { return p }
      if let pNum = obj["port"] as? NSNumber {
        let p = pNum.intValue
        if p > 0 && p < 65536 { return p }
      }
    }
  }
  return 8802
}

struct CapturedProcessResult {
  let exitCode: Int32
  let timedOut: Bool
  let stdout: Data
  let stderr: Data
}

// Drain stdout & stderr concurrently BEFORE waiting for process termination,
// with a bounded timeout, so >64 KB pipe output (e.g. `launchctl print gui/<uid>`)
// NEVER deadlocks in fwrite.
func runProcessCapturingOutput(
  executableURL: URL,
  arguments: [String],
  currentDirectoryURL: URL? = nil,
  environment: [String: String]? = nil,
  timeoutSeconds: TimeInterval = 15.0
) -> CapturedProcessResult? {
  let proc = Process()
  proc.executableURL = executableURL
  proc.arguments = arguments
  if let cwd = currentDirectoryURL {
    proc.currentDirectoryURL = cwd
  }
  if let env = environment {
    proc.environment = env
  }
  let outPipe = Pipe()
  let errPipe = Pipe()
  proc.standardOutput = outPipe
  proc.standardError = errPipe

  let exitSem = DispatchSemaphore(value: 0)
  proc.terminationHandler = { _ in
    exitSem.signal()
  }

  do {
    try proc.run()
  } catch {
    return nil
  }

  // Close parent copies of write ends after spawn so readers observe EOF cleanly.
  try? outPipe.fileHandleForWriting.close()
  try? errPipe.fileHandleForWriting.close()

  var outData = Data()
  var errData = Data()
  let readGroup = DispatchGroup()
  let queue = DispatchQueue.global(qos: .userInitiated)

  readGroup.enter()
  queue.async {
    outData = outPipe.fileHandleForReading.readDataToEndOfFile()
    try? outPipe.fileHandleForReading.close()
    readGroup.leave()
  }

  readGroup.enter()
  queue.async {
    errData = errPipe.fileHandleForReading.readDataToEndOfFile()
    try? errPipe.fileHandleForReading.close()
    readGroup.leave()
  }

  let waitResult = exitSem.wait(timeout: .now() + timeoutSeconds)
  var timedOut = false
  if waitResult == .timedOut {
    timedOut = true
    proc.terminate()
    if exitSem.wait(timeout: .now() + 2.0) == .timedOut {
      kill(proc.processIdentifier, SIGKILL)
      _ = exitSem.wait(timeout: .now() + 2.0)
    }
  }

  _ = readGroup.wait(timeout: .now() + 3.0)
  let status: Int32 = timedOut ? -1 : proc.terminationStatus
  return CapturedProcessResult(exitCode: status, timedOut: timedOut, stdout: outData, stderr: errData)
}

func waitForLocalHostHealth(port: Int, timeoutSeconds: TimeInterval = 20.0) -> Bool {
  guard let url = URL(string: "http://127.0.0.1:\(port)/health") else { return false }
  let deadline = Date().addingTimeInterval(timeoutSeconds)
  let config = URLSessionConfiguration.ephemeral
  config.timeoutIntervalForRequest = 2.0
  config.timeoutIntervalForResource = 2.0
  let session = URLSession(configuration: config)
  defer { session.invalidateAndCancel() }

  while Date() < deadline {
    let sem = DispatchSemaphore(value: 0)
    var ok = false
    let task = session.dataTask(with: url) { data, response, _ in
      if let http = response as? HTTPURLResponse, http.statusCode == 200,
         let data = data,
         let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
         (obj["status"] as? String) == "ok",
         (obj["host_local_ready"] as? Bool) == true {
        ok = true
      }
      sem.signal()
    }
    task.resume()
    _ = sem.wait(timeout: .now() + 2.5)
    if ok { return true }
    Thread.sleep(forTimeInterval: 0.25)
  }
  return false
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
  let launchctlPath = env["OYSTERUN_LAUNCHCTL_BIN"]?.trimmingCharacters(in: .whitespacesAndNewlines)
  let launchctlUrl = URL(fileURLWithPath: (launchctlPath?.isEmpty == false) ? launchctlPath! : "/bin/launchctl")
  guard let result = runProcessCapturingOutput(
    executableURL: launchctlUrl,
    arguments: ["print", "gui/\(getuid())"],
    timeoutSeconds: 15.0
  ) else {
    fputs("oysterun-core-launcher: failed to execute launchctl to read GUI session ID\n", stderr)
    return nil
  }
  if result.timedOut {
    fputs("oysterun-core-launcher: launchctl print gui/\(getuid()) timed out\n", stderr)
    return nil
  }
  guard result.exitCode == 0 else {
    let errText = String(data: result.stderr, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    fputs("oysterun-core-launcher: launchctl print gui/\(getuid()) failed (exit \(result.exitCode)): \(errText)\n", stderr)
    return nil
  }
  let out = String(data: result.stdout, encoding: .utf8) ?? ""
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
  var matchedPreIdentitySeed = false
  if binding == nil {
    let matches = hosts.values.compactMap { $0 as? [String: Any] }.filter {
      ($0["config_dir"] as? String) == canonicalConfig
    }
    if matches.count == 1 {
      binding = matches[0]
      let bindingLocalId = (binding?["local_host_id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      if let realLocalId = localHostId, !realLocalId.isEmpty, bindingLocalId.isEmpty {
        matchedPreIdentitySeed = true
      }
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

  // When config.json now carries a real local_host_id, never keep returning a stale
  // pre-identity seed opaque_host_id; use the canonical real opaqueId consistently.
  let effectiveOpaqueId = matchedPreIdentitySeed
    ? opaqueId
    : ((binding?["opaque_host_id"] as? String) ?? opaqueId)

  return CoreTargetResolution(
    resolved: true,
    core_root: coreRoot,
    config_dir: canonicalConfig,
    opaque_host_id: effectiveOpaqueId,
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
  setenv("OYSTERUN_EXECUTION_AGENT_DIRECT_START", "1", 1)
  execCoreCli(target: target, subcommandArgs: ["start", "--direct", "--foreground"] + parsed.extra)

case "cli":
  let target = resolveTarget(coreRoot: coreRoot, configDir: parsed.configDir)
  execCoreCli(target: target, subcommandArgs: parsed.extra)

case "login-trigger":
  let target = resolveTarget(coreRoot: coreRoot, configDir: parsed.configDir)
  guard target.resolved, let nodeBin = target.node_bin, let appDir = target.app_dir, let cliPath = target.cli_path else {
    fputs("oysterun-core-launcher: login-trigger cannot resolve Core target (\(target.error ?? "unknown"))\n", stderr)
    exit(1)
  }
  let localHostId = readLocalHostId(configDir: target.config_dir)
  guard let bootId = readCurrentBootSessionId() else {
    fputs("oysterun-core-launcher: login-trigger failed to read macOS boot session ID\n", stderr)
    exit(1)
  }
  guard let guiSessionId = readCurrentGuiSessionId() else {
    fputs("oysterun-core-launcher: login-trigger failed to read macOS Aqua GUI session ID\n", stderr)
    exit(1)
  }
  // Delegate login-claim evaluation cleanly to macos-login-preference.mjs inside the pinned Core version
  // so boot/GUI session claim, manual-stop suppression, pre-identity binding migration, and single-instance
  // start stay unified.
  let helperScript = """
import { claimMacLoginStartupEvent } from './host-service/macos-login-preference.mjs';
import { isDefaultMacHostConfigDir, migratePreIdentityHostBinding } from './host-service/macos-core-target.mjs';
try {
  migratePreIdentityHostBinding({
    coreRoot: process.env.OYSTERUN_MACOS_CORE_ROOT,
    configDir: process.env.OYSTERUN_CONFIG_DIR,
    localHostId: process.env.OYSTERUN_LOCAL_HOST_ID || null,
  });
} catch {
  // Non-fatal if catalog is temporarily read-only or locked.
}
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
  serviceLabel: claim.state?.service_label || null,
  statePath: claim.state?.state_path || null,
  isDefaultHost: isDefaultMacHostConfigDir(process.env.OYSTERUN_CONFIG_DIR),
}));
"""
  var env = ProcessInfo.processInfo.environment
  env["OYSTERUN_CONFIG_DIR"] = target.config_dir
  env["OYSTERUN_MACOS_CORE_ROOT"] = target.core_root
  env["OYSTERUN_PRIVATE_BUNDLED_RUNTIME"] = "1"
  env["OYSTERUN_NODE_BIN"] = nodeBin
  env["OYSTERUN_REPO_ROOT"] = appDir
  env["OYSTERUN_BOOT_ID"] = bootId
  env["OYSTERUN_GUI_SESSION_ID"] = guiSessionId
  if let localHostId = localHostId {
    env["OYSTERUN_LOCAL_HOST_ID"] = localHostId
  } else {
    env.removeValue(forKey: "OYSTERUN_LOCAL_HOST_ID")
  }
  guard let helperRes = runProcessCapturingOutput(
    executableURL: URL(fileURLWithPath: nodeBin),
    arguments: ["--input-type=module", "-e", helperScript],
    currentDirectoryURL: URL(fileURLWithPath: appDir),
    environment: env,
    timeoutSeconds: 20.0
  ) else {
    fputs("oysterun-core-launcher: login-trigger failed to launch Node claim helper\n", stderr)
    exit(1)
  }
  if helperRes.timedOut || helperRes.exitCode != 0 {
    let errText = String(data: helperRes.stderr, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    fputs("oysterun-core-launcher: login-trigger claim helper failed (exit \(helperRes.exitCode), timedOut=\(helperRes.timedOut)): \(errText)\n", stderr)
    exit(1)
  }
  guard let obj = try? JSONSerialization.jsonObject(with: helperRes.stdout) as? [String: Any] else {
    let outText = String(data: helperRes.stdout, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    fputs("oysterun-core-launcher: login-trigger claim helper returned invalid JSON: \(outText)\n", stderr)
    exit(1)
  }
  guard (obj["shouldStart"] as? Bool) == true else {
    exit(0)
  }

  let hostPort = readConfiguredHostPort(configDir: target.config_dir)
  let launchAgentsDir = env["OYSTERUN_MAC_LAUNCH_AGENTS_DIR"]?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
    ? env["OYSTERUN_MAC_LAUNCH_AGENTS_DIR"]!.trimmingCharacters(in: .whitespacesAndNewlines)
    : URL(fileURLWithPath: resolveAccountHome()).appendingPathComponent("Library/LaunchAgents", isDirectory: true).path
  let serviceLabel = (obj["serviceLabel"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  let execPlistPath = serviceLabel.isEmpty ? "" : URL(fileURLWithPath: launchAgentsDir).appendingPathComponent("\(serviceLabel).plist").path
  let disableLiveLaunchctl = env["OYSTERUN_DISABLE_LIVE_LAUNCHCTL"] == "1"
  let launchctlPath = env["OYSTERUN_LAUNCHCTL_BIN"]?.trimmingCharacters(in: .whitespacesAndNewlines)
  let launchctlUrl = URL(fileURLWithPath: (launchctlPath?.isEmpty == false) ? launchctlPath! : "/bin/launchctl")

  var started = false
  if !disableLiveLaunchctl && !serviceLabel.isEmpty && FileManager.default.fileExists(atPath: execPlistPath) {
    let domain = "gui/\(getuid())"
    let domainTarget = "\(domain)/\(serviceLabel)"
    // Ensure execution LaunchAgent is loaded in the current Aqua GUI domain, then kickstart it once.
    let printRes = runProcessCapturingOutput(
      executableURL: launchctlUrl,
      arguments: ["print", domainTarget],
      environment: env,
      timeoutSeconds: 10.0
    )
    if printRes == nil || printRes!.timedOut || printRes!.exitCode != 0 {
      let bootRes = runProcessCapturingOutput(
        executableURL: launchctlUrl,
        arguments: ["bootstrap", domain, execPlistPath],
        environment: env,
        timeoutSeconds: 15.0
      )
      guard let bootRes = bootRes, !bootRes.timedOut && bootRes.exitCode == 0 else {
        let errText = String(data: (bootRes?.stderr ?? Data()), encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        fputs("oysterun-core-launcher: login-trigger failed to bootstrap execution agent \(serviceLabel): \(errText)\n", stderr)
        exit(1)
      }
    }
    let kickRes = runProcessCapturingOutput(
      executableURL: launchctlUrl,
      arguments: ["kickstart", domainTarget],
      environment: env,
      timeoutSeconds: 15.0
    )
    guard let kickRes = kickRes, !kickRes.timedOut && kickRes.exitCode == 0 else {
      let errText = String(data: (kickRes?.stderr ?? Data()), encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      fputs("oysterun-core-launcher: login-trigger failed to kickstart execution agent \(serviceLabel): \(errText)\n", stderr)
      exit(1)
    }
    if !waitForLocalHostHealth(port: hostPort, timeoutSeconds: 20.0) {
      fputs("oysterun-core-launcher: login-trigger kickstarted \(serviceLabel) but Host did not become healthy on port \(hostPort)\n", stderr)
      exit(1)
    }
    started = true
  } else {
    // Direct start fallback (when execution plist is absent or in isolated launchctl-disabled tests).
    var directEnv = env
    directEnv["OYSTERUN_EXECUTION_AGENT_DIRECT_START"] = "1"
    guard let startRes = runProcessCapturingOutput(
      executableURL: URL(fileURLWithPath: nodeBin),
      arguments: [cliPath, "start", "--direct"],
      currentDirectoryURL: URL(fileURLWithPath: appDir),
      environment: directEnv,
      timeoutSeconds: 30.0
    ) else {
      fputs("oysterun-core-launcher: login-trigger failed to spawn direct Host start\n", stderr)
      exit(1)
    }
    if startRes.timedOut || startRes.exitCode != 0 {
      let errText = String(data: startRes.stderr, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      let outText = String(data: startRes.stdout, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      fputs("oysterun-core-launcher: login-trigger direct Host start failed (exit \(startRes.exitCode), timedOut=\(startRes.timedOut)): \(errText) \(outText)\n", stderr)
      exit(1)
    }
    started = true
  }

  guard started else {
    fputs("oysterun-core-launcher: login-trigger did not verify Host startup\n", stderr)
    exit(1)
  }

  if (obj["isDefaultHost"] as? Bool) == true && env["OYSTERUN_SKIP_GUI_ATTACH"] != "1" {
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
