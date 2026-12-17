#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveCapacitorInstallHelpUrl } from './routec-capacitor-install-help.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const webChatDir = resolve(scriptDir, '..');

export const DEFAULT_CAPACITOR_BOOTSTRAP_DIR = resolve(webChatDir, 'capacitor-bootstrap');
export const DEFAULT_CAPACITOR_IOS_PUBLIC_DIR = resolve(webChatDir, 'ios/App/App/public');
export const DEFAULT_CAPACITOR_IOS_CONFIG_PATH = resolve(
  webChatDir,
  'ios/App/App/capacitor.config.json'
);
// P598: the Android project copies the same bundle into its assets.
export const DEFAULT_CAPACITOR_ANDROID_PUBLIC_DIR = resolve(webChatDir, 'android/app/src/main/assets/public');
export const DEFAULT_CAPACITOR_ANDROID_CONFIG_PATH = resolve(
  webChatDir,
  'android/app/src/main/assets/capacitor.config.json'
);
export const CAPACITOR_PLATFORM_DEFAULTS = Object.freeze({
  ios: Object.freeze({ configPath: DEFAULT_CAPACITOR_IOS_CONFIG_PATH, generatedDir: DEFAULT_CAPACITOR_IOS_PUBLIC_DIR }),
  android: Object.freeze({
    configPath: DEFAULT_CAPACITOR_ANDROID_CONFIG_PATH,
    generatedDir: DEFAULT_CAPACITOR_ANDROID_PUBLIC_DIR,
  }),
});
export const ALLOWED_GENERATED_ONLY_FILES = Object.freeze(['cordova.js', 'cordova_plugins.js']);

export class CapacitorBundleParityError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'CapacitorBundleParityError';
    this.code = code;
    this.details = details;
  }
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function normalizeRelativePath(rootDir, absolutePath) {
  return relative(rootDir, absolutePath).split(sep).join('/');
}

function collectRegularFiles(rootDir, label) {
  let rootStats;
  try {
    rootStats = lstatSync(rootDir);
  } catch (error) {
    throw new CapacitorBundleParityError(
      `${label}_directory_unreadable`,
      `${label} directory is missing or unreadable: ${rootDir}`,
      { root_dir: rootDir, cause: error instanceof Error ? error.message : String(error) }
    );
  }
  if (!rootStats.isDirectory()) {
    throw new CapacitorBundleParityError(
      `${label}_path_not_directory`,
      `${label} path is not a directory: ${rootDir}`,
      { root_dir: rootDir }
    );
  }

  const files = new Map();
  const visit = (directory) => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name)
      );
    } catch (error) {
      throw new CapacitorBundleParityError(
        `${label}_directory_unreadable`,
        `${label} directory is unreadable: ${directory}`,
        {
          root_dir: rootDir,
          directory,
          cause: error instanceof Error ? error.message : String(error),
        }
      );
    }

    for (const entry of entries) {
      const absolutePath = resolve(directory, entry.name);
      const relativePath = normalizeRelativePath(rootDir, absolutePath);
      if (entry.isDirectory()) {
        visit(absolutePath);
        continue;
      }
      if (!entry.isFile()) {
        throw new CapacitorBundleParityError(
          `${label}_unsupported_entry`,
          `${label} contains a non-regular entry: ${relativePath}`,
          { root_dir: rootDir, relative_path: relativePath }
        );
      }
      const content = readFileSync(absolutePath);
      files.set(relativePath, {
        absolute_path: absolutePath,
        bytes: content.byteLength,
        content,
        sha256: sha256(content),
      });
    }
  };

  visit(rootDir);
  return files;
}

export function checkCapacitorRuntimeBootstrapParity({
  canonicalDir = DEFAULT_CAPACITOR_BOOTSTRAP_DIR,
  generatedDir = DEFAULT_CAPACITOR_IOS_PUBLIC_DIR,
  allowedGeneratedOnlyFiles = ALLOWED_GENERATED_ONLY_FILES,
} = {}) {
  const canonicalRoot = resolve(canonicalDir);
  const generatedRoot = resolve(generatedDir);
  const canonicalFiles = collectRegularFiles(canonicalRoot, 'canonical');
  const generatedFiles = collectRegularFiles(generatedRoot, 'generated');

  if (canonicalFiles.size === 0) {
    throw new CapacitorBundleParityError(
      'canonical_bundle_empty',
      `canonical bundle contains no files: ${canonicalRoot}`,
      { canonical_dir: canonicalRoot }
    );
  }

  const missingFiles = [];
  const changedFiles = [];
  const matchedFiles = [];

  for (const [relativePath, canonical] of canonicalFiles) {
    const generated = generatedFiles.get(relativePath);
    if (!generated) {
      missingFiles.push(relativePath);
      continue;
    }
    if (canonical.sha256 !== generated.sha256) {
      changedFiles.push({
        path: relativePath,
        canonical_sha256: canonical.sha256,
        generated_sha256: generated.sha256,
      });
      continue;
    }
    matchedFiles.push({
      path: relativePath,
      bytes: canonical.bytes,
      sha256: canonical.sha256,
    });
  }

  const allowedGeneratedOnly = new Set(allowedGeneratedOnlyFiles);
  const generatedOnlyFiles = [...generatedFiles.keys()]
    .filter((relativePath) => !canonicalFiles.has(relativePath))
    .sort();
  const unexpectedGeneratedOnlyFiles = generatedOnlyFiles.filter(
    (relativePath) => !allowedGeneratedOnly.has(relativePath)
  );

  const proof = {
    schema_version: 'oysterun.capacitor_runtime_bootstrap_parity.v1',
    status:
      missingFiles.length === 0 &&
      changedFiles.length === 0 &&
      unexpectedGeneratedOnlyFiles.length === 0
        ? 'passed'
        : 'failed',
    canonical_dir: canonicalRoot,
    generated_dir: generatedRoot,
    canonical_file_count: canonicalFiles.size,
    generated_file_count: generatedFiles.size,
    matched_files: matchedFiles.sort((a, b) => a.path.localeCompare(b.path)),
    generated_only_files: generatedOnlyFiles,
    allowed_generated_only_files: [...allowedGeneratedOnly].sort(),
    missing_files: missingFiles.sort(),
    changed_files: changedFiles.sort((a, b) => a.path.localeCompare(b.path)),
    unexpected_generated_only_files: unexpectedGeneratedOnlyFiles,
  };

  if (proof.status !== 'passed') {
    throw new CapacitorBundleParityError(
      'capacitor_bundle_parity_failed',
      'Capacitor generated bundle does not match its canonical bootstrap source.',
      proof
    );
  }

  return proof;
}

function readGeneratedCapacitorMode(configPath) {
  const resolvedConfigPath = resolve(configPath);
  let config;
  try {
    config = JSON.parse(readFileSync(resolvedConfigPath, 'utf8'));
  } catch (error) {
    throw new CapacitorBundleParityError(
      'generated_config_unreadable',
      `generated Capacitor config is missing, unreadable, or invalid JSON: ${resolvedConfigPath}`,
      {
        generated_config_path: resolvedConfigPath,
        cause: error instanceof Error ? error.message : String(error),
      }
    );
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new CapacitorBundleParityError(
      'generated_config_invalid',
      `generated Capacitor config must be a JSON object: ${resolvedConfigPath}`,
      { generated_config_path: resolvedConfigPath }
    );
  }

  const webDir = typeof config.webDir === 'string' ? config.webDir.trim() : '';
  const rawServerUrl = typeof config.server?.url === 'string' ? config.server.url.trim() : '';

  if (webDir === 'capacitor-bootstrap' && !rawServerUrl) {
    return {
      generated_config_path: resolvedConfigPath,
      mode: 'runtime-bootstrap',
      server_url: null,
      web_dir: webDir,
    };
  }

  if (webDir === 'dist' && rawServerUrl) {
    let serverUrl;
    try {
      serverUrl = new URL(rawServerUrl);
    } catch (error) {
      throw new CapacitorBundleParityError(
        'host_app_direct_server_url_invalid',
        `host-app-direct server.url must be an absolute HTTP(S) URL: ${rawServerUrl}`,
        {
          generated_config_path: resolvedConfigPath,
          server_url: rawServerUrl,
          cause: error instanceof Error ? error.message : String(error),
        }
      );
    }
    if (serverUrl.protocol !== 'http:' && serverUrl.protocol !== 'https:') {
      throw new CapacitorBundleParityError(
        'host_app_direct_server_url_invalid',
        `host-app-direct server.url must use http: or https: ${rawServerUrl}`,
        {
          generated_config_path: resolvedConfigPath,
          server_url: rawServerUrl,
          server_url_protocol: serverUrl.protocol,
        }
      );
    }
    return {
      generated_config_path: resolvedConfigPath,
      mode: 'host-app-direct',
      server_url: serverUrl.toString(),
      web_dir: webDir,
    };
  }

  throw new CapacitorBundleParityError(
    'generated_config_mode_unsupported',
    'generated Capacitor config must describe runtime-bootstrap or host-app-direct mode',
    {
      generated_config_path: resolvedConfigPath,
      server_url: rawServerUrl || null,
      web_dir: webDir || null,
    }
  );
}

export function checkCapacitorBundleParity({
  configPath = DEFAULT_CAPACITOR_IOS_CONFIG_PATH,
  canonicalDir = DEFAULT_CAPACITOR_BOOTSTRAP_DIR,
  generatedDir = DEFAULT_CAPACITOR_IOS_PUBLIC_DIR,
  allowedGeneratedOnlyFiles = ALLOWED_GENERATED_ONLY_FILES,
  requireEmptyDefault = false,
} = {}) {
  const mode = readGeneratedCapacitorMode(configPath);
  if (requireEmptyDefault) {
    if (mode.mode !== 'runtime-bootstrap') throw new CapacitorBundleParityError('production_bootstrap_required', 'Production builds require the local empty-default bootstrap.');
    const nativeConfig = JSON.parse(readFileSync(resolve(configPath), 'utf8'));
    if (Object.hasOwn(nativeConfig.server || {}, 'url')) throw new CapacitorBundleParityError('production_server_url_forbidden', 'Production builds must omit server.url entirely.');
    let defaults;
    try {
      const source = readFileSync(resolve(generatedDir, 'oysterun-capacitor-bootstrap-config.js'), 'utf8');
      const match = source.match(/^\s*window\.OYSTERUN_CAPACITOR_BOOTSTRAP_CONFIG\s*=\s*(\{[\s\S]*\});\s*$/u);
      if (!match) throw new Error('Expected generated JSON assignment.');
      defaults = JSON.parse(match[1]);
    } catch (error) {
      throw new CapacitorBundleParityError('production_bootstrap_config_invalid', 'Production bootstrap config must contain generated JSON.', { cause: error.message });
    }
    if (defaults.defaultHostOrigin !== '' || defaults.defaultHostDisplayName !== '' ||
        defaults.hostConfigPath !== null || defaults.hostOriginSource !== 'runtime_bootstrap:no_default_host' ||
        defaults.defaultHostDisplayNameSource !== 'runtime_bootstrap:no_default_host' ||
        defaults.installHelpUrl !== resolveCapacitorInstallHelpUrl()) {
      throw new CapacitorBundleParityError('production_default_host_forbidden', 'Production bootstrap must have empty Host defaults and the canonical install-help URL.');
    }
  }
  if (mode.mode === 'host-app-direct') {
    return {
      schema_version: 'oysterun.capacitor_bundle_validation.v2',
      status: 'passed',
      ...mode,
      execution_source: 'server.url',
      parity_check: 'not_applicable_remote_server_url',
    };
  }

  const parity = checkCapacitorRuntimeBootstrapParity({
    canonicalDir,
    generatedDir,
    allowedGeneratedOnlyFiles,
  });
  return {
    ...parity,
    schema_version: 'oysterun.capacitor_bundle_validation.v2',
    ...mode,
    execution_source: 'generated_public_bundle',
    parity_check: 'complete_file_set_and_sha256',
    empty_default_policy: requireEmptyDefault ? 'passed' : 'not_requested',
  };
}

function usage() {
  return `Usage:
  node scripts/check-routec-capacitor-bundle-parity.mjs [options]

Options:
  --platform <ios|android> Generated project to check (default ios); sets the two paths below.
  --config-path <path>   Generated ios/App/App/capacitor.config.json
                          (android: android/app/src/main/assets/capacitor.config.json).
  --canonical-dir <path>  Canonical capacitor-bootstrap directory.
  --generated-dir <path>  Generated ios/App/App/public directory
                          (android: android/app/src/main/assets/public).
  --json                  Print the complete parity proof as JSON.
  --quiet                 Do not print a success message.
  --require-empty-default  Enforce production Host-free defaults and install-help URL.
  -h, --help              Show this help.`;
}

function parseArgs(argv) {
  const options = {
    configPath: DEFAULT_CAPACITOR_IOS_CONFIG_PATH,
    canonicalDir: DEFAULT_CAPACITOR_BOOTSTRAP_DIR,
    generatedDir: DEFAULT_CAPACITOR_IOS_PUBLIC_DIR,
    json: false,
    quiet: false,
  };

  const explicitPaths = new Set();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    switch (argument) {
      case '--platform': {
        const platform = argv[index + 1];
        if (!Object.hasOwn(CAPACITOR_PLATFORM_DEFAULTS, platform || '')) {
          throw new CapacitorBundleParityError('invalid_arguments', '--platform must be ios or android');
        }
        options.platform = platform;
        index += 1;
        break;
      }
      case '--config-path':
        explicitPaths.add('configPath');
        if (index + 1 >= argv.length) {
          throw new CapacitorBundleParityError(
            'invalid_arguments',
            '--config-path requires a path'
          );
        }
        options.configPath = resolve(argv[index + 1]);
        index += 1;
        break;
      case '--canonical-dir':
        if (index + 1 >= argv.length) {
          throw new CapacitorBundleParityError(
            'invalid_arguments',
            '--canonical-dir requires a path'
          );
        }
        options.canonicalDir = resolve(argv[index + 1]);
        index += 1;
        break;
      case '--generated-dir':
        explicitPaths.add('generatedDir');
        if (index + 1 >= argv.length) {
          throw new CapacitorBundleParityError(
            'invalid_arguments',
            '--generated-dir requires a path'
          );
        }
        options.generatedDir = resolve(argv[index + 1]);
        index += 1;
        break;
      case '--json':
        options.json = true;
        break;
      case '--require-empty-default':
        options.requireEmptyDefault = true;
        break;
      case '--quiet':
        options.quiet = true;
        break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      default:
        throw new CapacitorBundleParityError('invalid_arguments', `unknown argument: ${argument}`);
    }
  }

  if (options.platform) {
    for (const key of ['configPath', 'generatedDir']) {
      if (!explicitPaths.has(key)) options[key] = CAPACITOR_PLATFORM_DEFAULTS[options.platform][key];
    }
  }
  if (options.json && options.quiet) {
    throw new CapacitorBundleParityError(
      'invalid_arguments',
      '--json and --quiet cannot be used together'
    );
  }
  return options;
}

function writeFailure(error) {
  const normalized =
    error instanceof CapacitorBundleParityError
      ? error
      : new CapacitorBundleParityError(
          'unexpected_error',
          error instanceof Error ? error.message : String(error)
        );
  process.stderr.write(
    `[oysterun-capacitor] bundle validation failed (${normalized.code}): ${normalized.message}\n`
  );
  if (Object.keys(normalized.details).length > 0) {
    process.stderr.write(`${JSON.stringify(normalized.details, null, 2)}\n`);
  }
}

function isDirectExecution() {
  return process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
}

if (isDirectExecution()) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      process.stdout.write(`${usage()}\n`);
      process.exit(0);
    }
    const proof = checkCapacitorBundleParity(options);
    if (options.json) {
      process.stdout.write(`${JSON.stringify(proof, null, 2)}\n`);
    } else if (!options.quiet) {
      if (proof.mode === 'host-app-direct') {
        process.stdout.write(
          `[oysterun-capacitor] bundle validation passed: host-app-direct uses ${proof.server_url}.\n`
        );
      } else {
        process.stdout.write(
          `[oysterun-capacitor] bundle validation passed: runtime-bootstrap has ${proof.canonical_file_count} canonical files and ${proof.generated_only_files.length} allowed generated-only files.\n`
        );
      }
    }
  } catch (error) {
    writeFailure(error);
    process.exit(1);
  }
}
