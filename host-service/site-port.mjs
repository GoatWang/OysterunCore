// P744 (Manager review 2026-12-07, risk analysis A1): the websites-only port is chosen once, where the Host port is
// chosen (Setup, or the first start of a Host that has none yet), and kept in the Host config as site_port. It is
// never a port another Oysterun Host on this machine is configured for (its Host port or its websites port), so two
// Hosts on adjacent ports both keep their Oysterun page and their websites. A port that turns out to be taken at
// start only makes the websites unavailable (explanation page), never the Oysterun page.
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { hostStoragePath } from "./storage-layout.mjs";
import { parseHostPort } from "./host-port-resolution.mjs";

const PRODUCTION_LABEL = "com.oysterun.host";
const SEARCH_SPAN = 200;

function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function sameDir(a, b) {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return resolve(a) === resolve(b);
  }
}

// One LaunchAgent: its label, --stack, --port and the environment it sets.
export function parseHostLaunchAgent(xml) {
  const label = /<key>Label<\/key>\s*<string>([^<]*)<\/string>/.exec(xml)?.[1] || "";
  const argsBlock = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(xml)?.[1] || "";
  const args = [...argsBlock.matchAll(/<string>([^<]*)<\/string>/g)].map((match) => match[1]);
  const envBlock = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(xml)?.[1] || "";
  const env = {};
  for (const match of envBlock.matchAll(/<key>([^<]*)<\/key>\s*<string>([^<]*)<\/string>/g)) env[match[1]] = match[2];
  const argValue = (name) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  return { label, stack: argValue("--stack"), port: parseHostPort(argValue("--port") ?? env.OYSTERUN_PORT), env };
}

/**
 * The Host and websites ports of the other Oysterun Hosts this machine knows: installed LaunchAgents
 * (com.oysterun.host*), the default Host folder and the default stacks folder. ownConfigDir is skipped.
 */
export function readKnownLocalHostPorts({ ownConfigDir, homeDir = homedir(), env = process.env } = {}) {
  const hostPorts = new Set();
  const sitePorts = new Set();
  const configDirs = [join(homeDir, ".oysterun")];
  const stacksDirs = [env.OYSTERUN_STACKS_DIR || join(homeDir, ".oysterun-stacks"), join(homeDir, ".oysterun-stacks")];
  const agentsDir = join(homeDir, "Library", "LaunchAgents");
  let agents = [];
  try {
    agents = readdirSync(agentsDir).filter((name) => /^com\.oysterun\.host(\..+)?\.plist$/.test(name));
  } catch {
    agents = [];
  }
  for (const name of agents) {
    const xml = readText(join(agentsDir, name));
    if (!xml) continue;
    const agent = parseHostLaunchAgent(xml);
    const agentConfigDir = agent.label === PRODUCTION_LABEL
      ? agent.env.OYSTERUN_CONFIG_DIR || join(homeDir, ".oysterun")
      : agent.stack ? join(agent.env.OYSTERUN_STACKS_DIR || join(homeDir, ".oysterun-stacks"), agent.stack, "host") : null;
    if (agentConfigDir) configDirs.push(agentConfigDir);
    const ownAgent = Boolean(ownConfigDir && agentConfigDir && sameDir(agentConfigDir, ownConfigDir));
    if (agent.port !== null && !ownAgent) hostPorts.add(agent.port);
  }
  for (const stacksDir of stacksDirs) {
    try {
      for (const stack of readdirSync(stacksDir)) configDirs.push(join(stacksDir, stack, "host"));
    } catch {
      // No stacks folder.
    }
  }
  const seen = new Set();
  for (const dir of configDirs) {
    const key = resolve(dir);
    if (seen.has(key) || !existsSync(dir)) continue;
    seen.add(key);
    if (ownConfigDir && sameDir(dir, ownConfigDir)) continue;
    let config;
    try {
      config = JSON.parse(readText(hostStoragePath(dir, "config.json")) || "null");
    } catch {
      config = null;
    }
    if (!config || typeof config !== "object") continue;
    const port = parseHostPort(config.port);
    const sitePort = parseHostPort(config.site_port);
    if (port !== null) hostPorts.add(port);
    if (sitePort !== null) sitePorts.add(sitePort);
  }
  return { hostPorts, sitePorts };
}

export function isLocalPortFree(port) {
  return new Promise((done) => {
    const server = createServer();
    server.once("error", () => done(false));
    server.once("listening", () => server.close(() => done(true)));
    server.listen(port, "0.0.0.0");
  });
}

/** The first port after the Host port that no known Host uses and that is free now; null when none is. */
export async function allocateSitePort({ port, known, isFree = isLocalPortFree }) {
  for (let candidate = port + 1; candidate <= Math.min(port + SEARCH_SPAN, 65535); candidate += 1) {
    if (known.hostPorts.has(candidate) || known.sitePorts.has(candidate)) continue;
    if (await isFree(candidate)) return candidate;
  }
  return null;
}

// Setup's two websites-port steps (setup.mjs calls these). A Host port that another known Host keeps its websites
// on is refused; the websites port kept in the config stays unless another known Host now uses it.
export function assertSetupHostPortFree({ port, configDir, homeDir, env } = {}) {
  if (readKnownLocalHostPorts({ ownConfigDir: configDir, homeDir, env }).sitePorts.has(port)) {
    throw new Error(
      `Local Host port ${port} is the websites port of another Oysterun Host on this machine; use --port to select another local listener port`
    );
  }
}

export async function chooseSetupSitePort({ port, currentSitePort, configDir, homeDir, env, isFree } = {}) {
  const known = readKnownLocalHostPorts({ ownConfigDir: configDir, homeDir, env });
  const current = parseHostPort(currentSitePort);
  if (current !== null && current !== port && !known.hostPorts.has(current) && !known.sitePorts.has(current)) {
    return current;
  }
  return allocateSitePort({ port, known, ...(isFree ? { isFree } : {}) });
}
