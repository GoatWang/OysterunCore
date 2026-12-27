// P555 & P881: called by the service uninstall script after the Host has stopped.
// Usage: remove-host-terminals.mjs --config-dir <path> --home <path> [--package-root <path>] [--tmux <path>] [--preserve-busy] [--prune-private-tmux]
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { removeHostTerminals } from "../host-terminal-cleanup.mjs";

const defaultPackageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const options = {
  preserveBusy: false,
  prunePrivateTmux: false,
};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  const key = argv[i];
  if (key === "--preserve-busy") {
    options.preserveBusy = true;
    continue;
  }
  if (key === "--prune-private-tmux") {
    options.prunePrivateTmux = true;
    continue;
  }
  if (!["--config-dir", "--home", "--tmux", "--package-root"].includes(key) || i + 1 >= argv.length) {
    console.error(`[oysterun-service] error: remove-host-terminals: unexpected argument ${key}`);
    process.exit(2);
  }
  options[key] = argv[i + 1];
  i += 1;
}
try {
  const packageRoot = options["--package-root"] || (options["--tmux"] === undefined ? defaultPackageRoot : null);
  const result = removeHostTerminals({
    configDir: options["--config-dir"],
    homePath: options["--home"],
    tmuxCommand: options["--tmux"] ?? "",
    packageRoot,
    preserveBusy: options.preserveBusy,
    prunePrivateTmux: options.prunePrivateTmux,
  });
  if (result.removed) {
    console.log(
      `[oysterun-service] Ended this Host's Terminal sessions (${result.ended_servers} running, ${result.already_ended} already ended) and removed ${result.host_root}.`
    );
  } else if (result.preserved_busy > 0) {
    console.log(
      `[oysterun-service] Ended ${result.ended_servers} idle Terminal session(s) and preserved ${result.preserved_busy} busy session(s) in ${result.host_root}.`
    );
  } else {
    console.log("[oysterun-service] This Host has no Terminal session folder to remove.");
  }
} catch (error) {
  console.error(`[oysterun-service] error: ${error.message}`);
  process.exit(1);
}
