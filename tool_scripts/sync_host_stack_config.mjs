#!/usr/bin/env node

import {
  ensureProductDefaultBrowsePath,
  writeConfig,
} from "../host-service/config.mjs";
import {
  buildProviderCommandConfigUpdates,
  resolveProviderCommands,
} from "../host-service/provider-command-detection.mjs";
import { parseHostPort as resolveValidHostPort } from "../host-service/host-port-resolution.mjs";
import {
  HOST_STORAGE_PATH_REJECTED,
  describeHostStoragePathRejection,
} from "../host-service/storage-layout.mjs";

function parseHostPort(value) {
  const port = resolveValidHostPort(value);
  if (port === null) {
    throw new Error(`OYSTERUN_PORT must be an integer from 1 to 65535, got: ${value}`);
  }
  return port;
}

function isMissingPath(value) {
  return typeof value !== "string" || !value.trim();
}

try {
  // The canonical stack coordinator already selected this explicit desired port.
  // Persist it before reading an older config whose port field is absent.
  const port = parseHostPort(process.env.OYSTERUN_PORT);
  const config = writeConfig({ port });
  const providerResolutions = resolveProviderCommands(config);
  const updates = {
    port,
    ...buildProviderCommandConfigUpdates(config, providerResolutions),
  };

  if (isMissingPath(config.default_browse_path)) {
    updates.default_browse_path = ensureProductDefaultBrowsePath();
  }

  writeConfig(updates);
} catch (error) {
  if (error?.code !== HOST_STORAGE_PATH_REJECTED) throw error;
  console.error(`[oysterun-service] error: ${describeHostStoragePathRejection(error)}`);
  process.exit(1);
}
