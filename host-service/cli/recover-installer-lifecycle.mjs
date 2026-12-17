import { hostStoragePath } from "../storage-layout.mjs";
import { join, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { readUserHostPort } from "../host-port-resolution.mjs";
import { readUpdateOperationState, isUpdateOperationBlocking } from "../update-reminder-state.mjs";
import { continuityReceiptPath } from "../lifecycle-continuity.mjs";
import { runStagedLifecycleRecovery } from "./run-staged-lifecycle-recovery.mjs";
try {
  const [configDir, activePackage] = process.argv.slice(2);
  const port = readUserHostPort({ configPath: hostStoragePath(configDir, "config.json"), runtimePath: hostStoragePath(configDir, "run", "host-runtime.json"), configDir });
  const operation = readUpdateOperationState({ configDir });
  if (operation.continuity_path !== continuityReceiptPath(configDir, operation.operation_id)) throw new Error("Retained lifecycle has no exact continuity receipt; preserve it and use its reported recovery path.");
  const receipt = JSON.parse(readFileSync(operation.continuity_path, "utf8"));
  if (receipt.baseline?.host?.port !== port ||
      resolve(receipt.baseline?.host?.config_dir || "") !== resolve(configDir) ||
      resolve(receipt.baseline?.host?.package_root || "") !== resolve(activePackage) ||
      resolve(receipt.resources?.active_package_root || "") !== resolve(activePackage)) {
    throw new Error("Retained recovery differs from the selected Host port/config/package; its package was preserved.");
  }
  await runStagedLifecycleRecovery({ configDir, stack: "production", port: String(port) });
  if (isUpdateOperationBlocking(readUpdateOperationState({ configDir }))) throw new Error("Retained lifecycle cleanup is still blocking; preserve its package and receipts.");
} catch (error) {
  console.error(`Installer lifecycle recovery failed: ${error.message}`);
  process.exitCode = 1;
}
