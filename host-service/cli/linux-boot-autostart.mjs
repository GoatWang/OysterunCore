// P494 item 2: Linux start-at-boot item for the production Host, called by the
// service scripts. Usage:
//   linux-boot-autostart.mjs install|start --node <path> --package-root <path> --config-dir <path>
//   linux-boot-autostart.mjs remove
//   linux-boot-autostart.mjs status        (prints one state token)
//   linux-boot-autostart.mjs status-fields (prints the two lifecycle-status JSON members)
import {
  BOOT_UNIT_NAME,
  bootAutostartMessage,
  bootAutostartStatus,
  ensureBootAutostartOnStart,
  installBootAutostart,
  removeBootAutostart,
} from "../linux-boot-autostart.mjs";

function parse(argv) {
  const [action, ...rest] = argv;
  const options = {};
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i];
    const value = rest[i + 1];
    if (!key?.startsWith("--") || value === undefined) throw new Error(`Invalid argument: ${key ?? ""}`);
    options[key.slice(2)] = value;
  }
  return { action, options };
}

function renderOptions(options) {
  for (const key of ["node", "package-root", "config-dir"]) {
    if (!options[key]) throw new Error(`--${key} is required`);
  }
  return {
    nodeBin: options.node,
    packageRoot: options["package-root"],
    configDir: options["config-dir"],
  };
}

try {
  if (process.platform !== "linux") throw new Error("The start-at-boot item is Linux only; macOS uses launchd.");
  const { action, options } = parse(process.argv.slice(2));
  if (action === "install") {
    const state = installBootAutostart(renderOptions(options));
    for (const line of bootAutostartMessage(state).split("\n")) process.stdout.write(`[oysterun-service] ${line}\n`);
  } else if (action === "start") {
    const { action: done, state } = ensureBootAutostartOnStart(renderOptions(options));
    const say = (line) => process.stdout.write(`[oysterun-service] ${line}\n`);
    if (done === "created") {
      say("Start at boot was set up for this Host (first start of this version).");
      for (const line of bootAutostartMessage(state).split("\n")) say(line);
    } else if (done === "refreshed") say("Start-at-boot item now points at this install.");
    else if (done === "foreign") say(`warning: ${BOOT_UNIT_NAME} exists and was not written by Oysterun; it was left unchanged.`);
  } else if (action === "status-fields") {
    const state = bootAutostartStatus();
    process.stdout.write(`  "boot_autostart": ${JSON.stringify(state)},\n  "boot_autostart_message": ${JSON.stringify(bootAutostartMessage(state))},\n`);
  } else if (action === "remove") {
    process.stdout.write(removeBootAutostart()
      ? "[oysterun-service] Removed the start-at-boot item.\n"
      : "[oysterun-service] No start-at-boot item was installed.\n");
  } else if (action === "status") {
    process.stdout.write(`${bootAutostartStatus()}\n`);
  } else {
    throw new Error(`Unknown action: ${action ?? ""}`);
  }
} catch (error) {
  process.stderr.write(`[oysterun-service] error: start-at-boot item: ${error.message}\n`);
  process.exitCode = 1;
}
