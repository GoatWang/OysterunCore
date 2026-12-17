#!/usr/bin/env node

import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  npmPackageFiles,
  npmRequiredPackagePaths,
} from "./oysterun_npm_package_manifest.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PACKAGE_ROOT = resolve(scriptDir, "..");
const JAVASCRIPT_EXTENSIONS = new Set([".cjs", ".js", ".mjs"]);

function parseArgs(argv) {
  const result = { packageRoot: DEFAULT_PACKAGE_ROOT };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--package-root") {
      result.packageRoot = resolve(argv[++index] || "");
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return result;
}

function walkFiles(root) {
  const files = [];
  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === "node_modules") continue;
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(path);
      } else if (entry.isFile()) {
        files.push(path);
      }
    }
  }
  return files;
}

function collectRelativeModuleSpecifiers(source) {
  const specifiers = new Set();
  const patterns = [
    /\bimport\s+(?:[^"'()]*?\s+from\s+)?["']([^"']+)["']/g,
    /\bexport\s+(?:[^"']*?\s+from\s+)["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      if (match[1].startsWith(".")) specifiers.add(match[1]);
    }
  }
  return [...specifiers];
}

function resolveRelativeModule(importerPath, specifier) {
  const cleanSpecifier = specifier.split(/[?#]/, 1)[0];
  const base = resolve(dirname(importerPath), cleanSpecifier);
  const candidates = [
    base,
    `${base}.cjs`,
    `${base}.js`,
    `${base}.mjs`,
    `${base}.json`,
    join(base, "index.cjs"),
    join(base, "index.js"),
    join(base, "index.mjs"),
  ];
  return candidates.find((candidate) => existsSync(candidate)) || null;
}

export function verifyOysterunPackageLayout({ packageRoot }) {
  const resolvedRoot = resolve(packageRoot);
  const packageJsonPath = join(resolvedRoot, "package.json");
  if (!existsSync(packageJsonPath)) {
    throw new Error(`package.json is missing: ${packageJsonPath}`);
  }
  const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8"));
  if (packageJson.name !== "oysterun") {
    throw new Error(`runtime package must be oysterun: ${packageJsonPath}`);
  }

  const missingRequiredPaths = npmRequiredPackagePaths.filter(
    (path) => !existsSync(join(resolvedRoot, path))
  );
  if (missingRequiredPaths.length > 0) {
    throw new Error(
      `required npm runtime paths are missing: ${missingRequiredPaths.join(", ")}`
    );
  }

  const declaredFiles = new Set(packageJson.files || []);
  const missingPackageBoundaries = npmPackageFiles.filter(
    (path) => !declaredFiles.has(path)
  );
  if (missingPackageBoundaries.length > 0) {
    throw new Error(
      `package.json files boundary is incomplete: ${missingPackageBoundaries.join(", ")}`
    );
  }

  const sourceRoots = [
    "bin",
    "host-service",
    "tool_scripts",
    "dev/client/connectivity",
    "dev/client/web",
    "dev/client/web-chat/dist",
  ];
  const missingImports = [];
  let scannedJavaScriptFiles = 0;
  for (const sourceRoot of sourceRoots) {
    const absoluteRoot = join(resolvedRoot, sourceRoot);
    if (!existsSync(absoluteRoot) || !statSync(absoluteRoot).isDirectory()) continue;
    for (const file of walkFiles(absoluteRoot)) {
      if (!JAVASCRIPT_EXTENSIONS.has(extname(file))) continue;
      scannedJavaScriptFiles += 1;
      const source = readFileSync(file, "utf8");
      for (const specifier of collectRelativeModuleSpecifiers(source)) {
        if (!resolveRelativeModule(file, specifier)) {
          missingImports.push(
            `${relative(resolvedRoot, file)} -> ${specifier}`
          );
        }
      }
    }
  }
  if (missingImports.length > 0) {
    throw new Error(
      `packaged JavaScript has unresolved relative imports:\n${missingImports.join("\n")}`
    );
  }

  return {
    status: "ok",
    package_version: packageJson.version,
    required_paths: npmRequiredPackagePaths.length,
    scanned_javascript_files: scannedJavaScriptFiles,
    unresolved_relative_imports: 0,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = verifyOysterunPackageLayout(args);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  try {
    main();
  } catch (error) {
    process.stderr.write(
      `[oysterun-package-layout] ${error?.message || String(error)}\n`
    );
    process.exitCode = 1;
  }
}
