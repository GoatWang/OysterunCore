// P555 & P881: called by the service uninstall script after the Host has stopped.
// Usage: remove-host-terminals.mjs --config-dir <path> --home <path> [--package-root <path>] [--tmux <path>] [--preserve-busy|--force-kill-busy] [--prune-private-tmux]
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { removeHostTerminals } from "../host-terminal-cleanup.mjs";

const defaultPackageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const options = {
  // P881: safe by default — preserve busy and uncertain foreground jobs unless
  // explicitly overridden with --force-kill-busy.
  preserveBusy: true,
  prunePrivateTmux: false,
};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  const key = argv[i];
  if (key === "--preserve-busy") {
    options.preserveBusy = true;
    continue;
  }
  if (key === "--force-kill-busy") {
    options.preserveBusy = false;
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
  const deferredNote = result.pruned_private_tmux?.pruningDeferred
    ? ` (private-tmux cache pruning deferred: ${(result.pruned_private_tmux.reasons || []).join(", ")})`
    : "";
  if (result.removed) {
    console.log(
      `[oysterun-service] Ended this Host's Terminal sessions (${result.ended_servers} running, ${result.already_ended} already ended) and removed ${result.host_root}.${deferredNote}`
    );
  } else if (result.preserved_busy > 0) {
    console.log(
      `[oysterun-service] Ended ${result.ended_servers} idle Terminal session(s) and preserved ${result.preserved_busy} busy/uncertain session(s) in ${result.host_root}.${deferredNote}`
    );
  } else {
    console.log(`[oysterun-service] This Host has no Terminal session folder to remove.${deferredNote}`);
  }
} catch (error) {
  console.error(`[oysterun-service] error: ${error.message}`);
  process.exit(1);
}
