import { readFileSync } from "node:fs";
import { join } from "node:path";
import { installerRecoveryGuidance, shellQuote } from "../installer-recovery-guidance.mjs";
try {
  const [configDir, activePackage, _initialVersion, selectedChannel, userHome, uid, reinstall] = process.argv.slice(2);
  if (!configDir || !selectedChannel) throw new Error("Exact config and selected channel are required for recovery inspection.");
  // Keep the positional slot for already-emitted commands, but never use its
  // pre-mutation snapshot. Deferred inspection must observe current bytes.
  const installedVersion = JSON.parse(readFileSync(join(activePackage, "package.json"), "utf8")).version;
  if (typeof installedVersion !== "string" || !installedVersion.trim()) {
    throw new Error("The exact active package has no installed version; preserve it and resolve the package failure.");
  }
  console.log(`Active package version at inspection: ${installedVersion}.`);
  const channel = ["latest", "beta"].includes(selectedChannel) ? ` --channel ${selectedChannel}` : "";
  const retryCommand = `curl -fsSL https://oysterun.com/install.sh | bash -s -- --config-dir ${shellQuote(configDir)}${channel}`;
  console.log(installerRecoveryGuidance({ configDir, activePackage, installedVersion, selectedChannel, userHome, uid, reinstall: reinstall === "true", retryCommand }));
} catch (error) {
  console.error(`Recovery eligibility could not be proved: ${error.message}`);
  process.exitCode = 1;
}
