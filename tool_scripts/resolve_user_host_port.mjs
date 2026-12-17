import { readUserHostPort, boundUserHostPidOrNotRunning, assertUserHostServicePid } from "../host-service/host-port-resolution.mjs";
import { existsSync, readFileSync } from "node:fs";
try {
  const [configPath, runtimePath, configDir, mode, ...existingServicePaths] = process.argv.slice(2);
  if (!configPath || !runtimePath || !configDir) throw new Error("Exact config and runtime paths are required.");
  const port = readUserHostPort({ configPath, runtimePath, configDir, existingServicePaths });
  if (mode === "process") {
    // Empty output: the Host is not running (no runtime record, or its PID no longer exists).
    const runtime = existsSync(runtimePath) ? JSON.parse(readFileSync(runtimePath, "utf8")) : null;
    const pid = boundUserHostPidOrNotRunning(runtime, configDir);
    process.stdout.write(pid === null ? "" : String(pid));
  } else if (mode === "service-pid") {
    process.stdout.write(String(assertUserHostServicePid(JSON.parse(readFileSync(runtimePath, "utf8")), configDir, existingServicePaths[0])));
  } else process.stdout.write(String(port));
} catch (error) {
  process.stderr.write(`[oysterun-service] ${error.message}\n`);
  process.exitCode = 1;
}
