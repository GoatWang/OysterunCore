// P555: called by the service uninstall script after the Host has stopped.
// Usage: remove-host-terminals.mjs --config-dir <path> --home <path> [--tmux <path>]
import { removeHostTerminals } from "../host-terminal-cleanup.mjs";

const options = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 2) {
  const key = argv[i];
  if (!["--config-dir", "--home", "--tmux"].includes(key) || i + 1 >= argv.length) {
    console.error(`[oysterun-service] error: remove-host-terminals: unexpected argument ${key}`);
    process.exit(2);
  }
  options[key] = argv[i + 1];
}
try {
  const result = removeHostTerminals({ configDir: options["--config-dir"], homePath: options["--home"], tmuxCommand: options["--tmux"] || "" });
  if (result.removed) {
    console.log(`[oysterun-service] Ended this Host's Terminal sessions (${result.ended_servers} running, ${result.already_ended} already ended) and removed ${result.host_root}.`);
  } else {
    console.log("[oysterun-service] This Host has no Terminal session folder to remove.");
  }
} catch (error) {
  console.error(`[oysterun-service] error: ${error.message}`);
  process.exit(1);
}
