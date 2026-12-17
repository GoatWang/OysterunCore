// P555 (B29/B43): uninstall ends this Host's own Terminal tmux servers and
// removes its own ~/.otx/hosts/<id> folder. The id is the Terminal manager's
// own hostSocketKey, so another Host's or the user's own tmux is never touched.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { hostSocketKey } from "./terminal-session-manager.mjs";

// tmux answers these when the socket's server is already gone.
const SERVER_GONE = /no server running|error connecting to|Connection refused|No such file or directory/i;

function removeIfEmpty(path) {
  try {
    rmdirSync(path);
    return true;
  } catch (error) {
    if (["ENOTEMPTY", "EEXIST", "ENOENT"].includes(error.code)) return false;
    throw error;
  }
}

export function removeHostTerminals({ configDir, homePath, tmuxCommand, spawn = spawnSync }) {
  if (!configDir || !homePath) throw new Error("Host terminal cleanup requires the config folder and home folder.");
  const shared = join(homePath, ".otx");
  const hostRoot = join(shared, "hosts", hostSocketKey(resolve(configDir)));
  if (!existsSync(hostRoot)) return { host_root: hostRoot, removed: false, ended_servers: 0, already_ended: 0 };
  const sockets = readdirSync(hostRoot).map((name) => join(hostRoot, name)).filter((path) => lstatSync(path).isSocket());
  if (sockets.length && !tmuxCommand) {
    throw new Error(`tmux was not found, so this Host's Terminal sessions in ${hostRoot} cannot be ended.`);
  }
  let ended = 0;
  let gone = 0;
  for (const socket of sockets) {
    const result = spawn(tmuxCommand, ["-f", "/dev/null", "-S", socket, "kill-server"], { encoding: "utf8" });
    if (result.error) throw new Error(`tmux kill-server failed for ${socket}: ${result.error.message}`);
    if (result.status === 0) ended += 1;
    else if (SERVER_GONE.test(String(result.stderr))) gone += 1;
    else throw new Error(`tmux kill-server failed for ${socket}: ${String(result.stderr || `exit ${result.status}`).trim()}`);
  }
  rmSync(hostRoot, { recursive: true, force: true });
  if (existsSync(hostRoot)) throw new Error(`Host terminal folder remains: ${hostRoot}`);
  removeIfEmpty(join(shared, "hosts"));
  removeIfEmpty(shared);
  return { host_root: hostRoot, removed: true, ended_servers: ended, already_ended: gone };
}
