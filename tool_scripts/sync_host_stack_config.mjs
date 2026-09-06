#!/usr/bin/env node

import {
  ensureProductDefaultBrowsePath,
  readConfig,
  writeConfig,
} from "../host-service/config.mjs";
import {
  buildProviderCommandConfigUpdates,
  resolveProviderCommands,
} from "../host-service/provider-command-detection.mjs";

function parseHostPort(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`OYSTERUN_PORT must be a positive integer, got: ${value}`);
  }
  return port;
}

function isMissingPath(value) {
  return typeof value !== "string" || !value.trim();
}

const config = readConfig();
const providerResolutions = resolveProviderCommands(config);
const updates = {
  port: parseHostPort(process.env.OYSTERUN_PORT),
  ...buildProviderCommandConfigUpdates(config, providerResolutions),
};

if (isMissingPath(config.default_browse_path)) {
  updates.default_browse_path = ensureProductDefaultBrowsePath();
}

writeConfig(updates);
