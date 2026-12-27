import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { accessSync, constants, createWriteStream, existsSync, lstatSync, readFileSync, renameSync, rmSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { createHash } from "node:crypto";
import {
  getHostUserTerminalPath,
  providerVersionProbeEnv,
  resolveProviderCommand,
} from "./provider-command-detection.mjs";
import {
  agyVersionIsTooOld,
  MINIMUM_SUPPORTED_AGY_VERSION,
  parseAgyVersionOutput,
} from "./agy-version.mjs";

const run = promisify(execFile);
const registry = "https://registry.npmjs.org/";
const stable = /^\d+\.\d+\.\d+$/;
const versionInOutput = /(?:^|\s)v?(\d+\.\d+\.\d+)(?=\s|$)/;
// P741: approved versions come from the signed Cloud list (provider-compat-list.mjs).
export const providerUpdateCatalog = {
  claude: { name: "Claude Code", pkg: "@anthropic-ai/claude-code", install: "https://docs.anthropic.com/en/docs/claude-code/setup" },
  codex: { name: "Codex", pkg: "@openai/codex", install: "https://github.com/openai/codex#installing-and-running-codex-cli" },
  xai: { name: "Grok", pkg: "@xai-official/grok", install: "https://www.npmjs.com/package/@xai-official/grok" },
  agy: { name: "Antigravity CLI" },
  opencode: { name: "OpenCode", pkg: "opencode-ai", install: "https://opencode.ai/docs/" },
};

// P872: assemble manual update prompts strictly locally on the Host from the verified
// local command path, installed version, signed Cloud-approved version, local reason,
// and static package reference URLs (never accepting remote prompt or shell text).
export function buildManualUpdatePrompt({
  id,
  name,
  commandPath = null,
  installed = null,
  latest,
  reason,
  instructions = null,
}) {
  const displayName = name || providerUpdateCatalog[id]?.name || id || "Provider";
  const targetVersion = String(latest || "").trim();
  const currentVersion = String(installed || "").trim();
  const why = String(reason || "Oysterun cannot update this installation in place.").trim();
  const reference = String(instructions || providerUpdateCatalog[id]?.install || "").trim();
  const lines = [
    currentVersion
      ? `Update my existing ${displayName} CLI in place to version ${targetVersion} (currently ${currentVersion}).`
      : `Update my existing ${displayName} CLI in place to version ${targetVersion}.`,
  ];
  if (commandPath) lines.push(`- Installed copy used by Oysterun: ${commandPath}`);
  lines.push(`- Why Oysterun could not update it directly: ${why}`);
  if (reference) lines.push(`- Official reference: ${reference}`);
  lines.push(
    "",
    "Constraints:",
    "1. Explain the exact update command/plan and obtain my explicit consent before running any command or making any changes.",
    "2. Update ONLY this existing installed copy in place; do NOT install a second duplicate copy.",
    "3. Do NOT modify ~/.npmrc, change global npm prefix, alter shell PATH, or write into Oysterun's own Node folder.",
    commandPath
      ? `4. Verify the exact command path above (${commandPath}) reports version ${targetVersion} (or newer if the native updater only supports latest) with \`--version\` after updating.`
      : `4. Verify the existing ${displayName} command reports version ${targetVersion} (or newer if the native updater only supports latest) with \`--version\` after updating.`
  );
  return lines.join("\n");
}

function compare(a, b) {
  const right = b.split(".").map(Number);
  return a.split(".").map((part, i) => Number(part) - right[i]).find(Boolean) || 0;
}

function directDirectory(path) {
  if (realpathSync(path) !== path || !statSync(path).isDirectory()) throw Error("Unverified npm directory");
  accessSync(path, constants.W_OK | constants.X_OK);
}

// P755 (Grok, Owner Q4): the @xai-official/grok package only installs a shared executable
// (~/.grok/bin/grok) that its install script replaces, so the package version can differ
// from the running one; for it the running `grok --version` is the version that counts.
function checkManifest(pkg, root, command, version, { requireVersion = true } = {}) {
  directDirectory(root);
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const bin = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.[basename(command)];
  if (manifest.name !== pkg || (requireVersion && manifest.version !== version) || typeof bin !== "string") throw Error("Package identity changed");
  const target = realpathSync(resolve(root, bin));
  if (!target.startsWith(root + sep) || realpathSync(command) !== target) throw Error("Package does not own this command");
}

function executable(name, env) {
  for (const directory of (env.PATH || "").split(":")) {
    if (!directory.startsWith("/")) continue;
    const file = join(directory, name);
    try { accessSync(file, constants.X_OK); if (statSync(file).isFile()) return realpathSync(file); } catch {}
  }
  throw Error("npm unavailable");
}

// P755: a provider that cannot be updated in place gets a plain reason and the one-line
// command for its installation method; the weekly Mail shows both.
class ManualUpdate extends Error {
  constructor(reason, command, instructions = null) {
    super(reason);
    this.manual = { reason, command, ...(instructions ? { instructions } : {}) };
  }
}

// P755 review C1: the npm global folder of the user's own terminal: the first `npm` on the
// user's terminal PATH (P758 read) taken where it is found, <prefix>/bin/npm, with an npm
// global layout and not Oysterun's own Node folder. On the Owner's Mac a plain
// `npm install -g` writes into Oysterun's Node folder (no ~/.npmrc prefix), so a manual line
// must always name this prefix; when it cannot be proven there is no npm line.
// P755 verifier corrections: every path in a manual command is shell-quoted, and no command
// ever names a folder inside Oysterun's own Node folder, judged after resolving symlinks.
function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function insideOysterunNode(path, hostPrefix) {
  let real;
  try { real = realpathSync(path); } catch { real = path; }
  return real === hostPrefix || real.startsWith(hostPrefix + sep);
}

const OYSTERUN_COPY_REASON =
  "This copy belongs to the Node that Oysterun bundles for itself, not to your own installation; Oysterun does not update it";

function userNpmPrefix(userPath, hostPrefix) {
  for (const directory of String(userPath || "").split(":")) {
    if (!directory.startsWith("/")) continue;
    const npm = join(directory, "npm");
    try {
      accessSync(npm, constants.X_OK);
      if (!statSync(npm).isFile()) continue;
    } catch { continue; }
    if (basename(directory) !== "bin") return null;
    const prefix = dirname(directory);
    try {
      if (!statSync(join(prefix, "lib", "node_modules")).isDirectory()) return null;
      return insideOysterunNode(prefix, hostPrefix) ? null : prefix;
    } catch { return null; }
  }
  return null;
}

// A copy the user does not own (Oysterun's Node folder) or cannot be verified: install into
// the user's own npm folder when it is known, otherwise only the reason and the provider's
// official install instructions.
function userInstallManual(reason, pkg, install, userPath, hostPrefix) {
  const prefix = userNpmPrefix(userPath, hostPrefix);
  return prefix
    ? new ManualUpdate(reason, `npm install -g --prefix ${shellQuote(prefix)} ${pkg}@<version>`)
    : new ManualUpdate(reason, null, install);
}

const homebrewInstall = /\/(Cellar|Caskroom)\/([^/]+)\//;

// Oysterun's own Node folder (the Node running this Host). Provider copies in it are not
// the user's installation and are never updated (provider contract, P758 final check).
function hostNodePrefix() {
  return realpathSync(dirname(dirname(process.execPath)));
}

// P755 (provider contract 2026-12-05, Owner Q4-Q5): update only the user's own copy, in
// place: the npm prefix that owns the selected command, <prefix>/bin/<command> with
// <prefix>/lib/node_modules/<package> owning its target. Nothing is written to the Host's
// own prefix, no second copy is installed and no npm setting changes.
async function npmBinding(id, pkg, command, version, env, hostPrefix = hostNodePrefix(), { install, userPath } = {}) {
  if (!["linux", "darwin"].includes(process.platform)) throw Error("Unsupported platform");
  const target = realpathSync(command);
  const brew = homebrewInstall.exec(target);
  if (brew) {
    throw new ManualUpdate(
      "Installed with Homebrew; Oysterun does not update Homebrew installs",
      `brew upgrade ${brew[1] === "Caskroom" ? "--cask " : ""}${brew[2]}`
    );
  }
  // A manual npm line for a prefix outside Oysterun's own Node folder; inside it, the user's own
  // terminal npm folder or no npm line (userInstallManual).
  const manualForPrefix = (reason, prefix) => insideOysterunNode(prefix, hostPrefix)
    ? userInstallManual(OYSTERUN_COPY_REASON, pkg, install, userPath, hostPrefix)
    : new ManualUpdate(reason, `npm install -g --prefix ${shellQuote(prefix)} ${pkg}@<version>`);
  const nodeModules = join("lib", "node_modules", pkg) + sep;
  const owner = target.includes(sep + nodeModules) ? target.slice(0, target.indexOf(sep + nodeModules)) : null;
  if (!owner) {
    if (id === "claude") {
      throw new ManualUpdate("Installed with the Claude Code installer, not with npm", "claude update");
    }
    throw userInstallManual(`Not an npm installation Oysterun can verify (${command})`, pkg, install, userPath, hostPrefix);
  }
  if (insideOysterunNode(owner, hostPrefix)) {
    throw userInstallManual(OYSTERUN_COPY_REASON, pkg, install, userPath, hostPrefix);
  }
  const prefix = realpathSync(dirname(dirname(command)));
  const bin = join(prefix, "bin");
  const root = join(prefix, "lib", "node_modules", pkg);
  if (realpathSync(dirname(command)) !== bin || owner !== prefix) {
    throw manualForPrefix(`The command links into another npm folder (${owner})`, owner);
  }
  if (insideOysterunNode(prefix, hostPrefix)) {
    throw userInstallManual(OYSTERUN_COPY_REASON, pkg, install, userPath, hostPrefix);
  }
  try {
    for (const dir of [prefix, bin, join(prefix, "lib", "node_modules"), dirname(root)]) directDirectory(dir);
  } catch {
    throw manualForPrefix(`Oysterun cannot write to ${prefix}`, prefix);
  }
  try {
    checkManifest(pkg, root, command, version, { requireVersion: id !== "xai" });
  } catch (error) {
    throw manualForPrefix(`${error.message}: the installed package does not match the running ${basename(command)}`, prefix);
  }
  const npm = executable("npm", env);
  return { npm, prefix, pkg, root, command, ...(id === "xai" ? { sharedExecutable: true } : {}) };
}

function artifact(metadata, pkg, version) {
  const item = metadata.versions?.[version];
  const tarball = item?.dist?.tarball;
  if (item?.name !== pkg || item.version !== version || !tarball ||
      !tarball.startsWith(registry + pkg + "/-/") || new URL(tarball).origin !== new URL(registry).origin ||
      !/^sha512-[A-Za-z0-9+/]+=*$/.test(item.dist.integrity)) throw Error("Exact official package unavailable");
  for (const [allowed, value] of [[item.os, process.platform], [item.cpu, process.arch]]) {
    if (Array.isArray(allowed) && (allowed.includes("!" + value) ||
      (allowed.some(entry => !entry.startsWith("!")) && !allowed.includes(value)))) throw Error("Unsupported platform");
  }
  return { tarball, integrity: item.dist.integrity };
}

async function officialFetch(url, options = {}) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30000), ...options });
  if (!response.ok) throw Error("Official source unavailable");
  return response;
}

export function createProviderUpdateChannel({ config, env = process.env, fetchSource = officialFetch,
  catalog = providerUpdateCatalog, fallbackDirectories, approvedList = async () => ({ list: null }), hostPrefix,
  userPath = getHostUserTerminalPath } = {}) {
  const locate = id => resolveProviderCommand(id, { config: config(), env, fallbackDirectories });
  async function version(id, command) {
    const { stdout, stderr } = await run(command, ["--version"], {
      env: providerVersionProbeEnv(id, env),
      timeout: 8000,
      maxBuffer: 65536,
    });
    const value = versionInOutput.exec((stdout || stderr).trim())?.[1];
    if (!value) throw Error("Unrecognized installed version");
    return value;
  }
  async function inspect(id) {
    const { name, pkg } = catalog[id];
    const row = { id, name };
    const local = locate(id);
    if (local.status !== "resolved") {
      const status = { explicitly_disabled: "disabled", invalid_configured_path: "check_failed", not_found: "not_installed" }[local.status];
      const missing = local.status === "invalid_configured_path" && local.intent === "auto";
      return { ...row, status: missing ? "not_installed" : status || "check_failed", reason: missing ? "not_found" : local.status };
    }
    try { row.installed = await version(id, local.command); }
    catch { return { ...row, status: "check_failed", reason: "Installed version check failed" }; }
    // P872 (Owner 2026-12-27 Q3a-A): Antigravity CLI updates itself and does not use the
    // compatibility allowlist. Never fetch Google's changelog; perform local install and
    // minimum 1.5.1 check only, with explicit self_updating status.
    if (id === "agy") {
      const parsed = parseAgyVersionOutput(row.installed);
      const tooOld = parsed ? agyVersionIsTooOld(parsed.versionParts) : false;
      return {
        ...row,
        status: "self_updating",
        minimum_version: MINIMUM_SUPPORTED_AGY_VERSION,
        ...(tooOld ? { update_required: true } : {}),
        reason: tooOld
          ? `Antigravity CLI updates itself and does not use the compatibility allowlist. Minimum supported version is ${MINIMUM_SUPPORTED_AGY_VERSION}.`
          : "Antigravity CLI updates itself and does not use the compatibility allowlist.",
      };
    }
    const major = row.installed.split(".")[0];
    let metadata;
    try {
      if (id === "opencode" && major !== "1") {
        const releases = await (await fetchSource("https://api.github.com/repos/anomalyco/opencode/releases?per_page=100")).json();
        row.latest = releases.filter(r => !r.draft && !r.prerelease).map(r => String(r.tag_name).replace(/^v/, ""))
          .filter(v => stable.test(v) && v.split(".")[0] === major).sort(compare).pop();
      } else {
        metadata = await (await fetchSource(registry + encodeURIComponent(pkg), { headers: { Accept: "application/vnd.npm.install-v1+json" } })).json();
        row.latest = Object.keys(metadata.versions).filter(v => stable.test(v) && v.split(".")[0] === major).sort(compare).pop();
      }
      if (!row.latest) throw Error();
    } catch { return { ...row, status: "check_failed", reason: "Official version lookup failed" }; }
    if (compare(row.latest, row.installed) <= 0) return { ...row, status: "current" };
    // Offer the newest approved version of the same line that is newer than the
    // installed one and not newer than the official latest.
    const { list } = await approvedList();
    if (!list) return { ...row, status: "unapproved", reason: "Compatibility list unavailable" };
    const approved = (list.providers[id] || []).filter(v => v.split(".")[0] === major &&
      compare(v, row.installed) > 0 && compare(v, row.latest) <= 0).sort(compare).pop();
    if (!approved) return { ...row, status: "unapproved", reason: "Awaiting compatibility review" };
    row.official_latest = row.latest;
    row.latest = approved;
    try {
      if (!metadata) throw new ManualUpdate(`OpenCode ${major} updates itself`, `opencode upgrade ${row.latest}`, catalog[id]?.install || null);
      const binding = await npmBinding(id, pkg, local.command, row.installed, env, hostPrefix,
        { install: catalog[id].install, userPath: userPath() });
      const previous = artifact(metadata, pkg, row.installed);
      const target = artifact(metadata, pkg, row.latest);
      return { ...row, status: "available", binding, previous, target };
    } catch (error) {
      const reason = error.manual?.reason || error.message;
      const instructions = error.manual?.instructions || catalog[id]?.install || null;
      const prompt = buildManualUpdatePrompt({
        id,
        name,
        commandPath: local.command,
        installed: row.installed,
        latest: row.latest,
        reason,
        instructions,
      });
      const manual = error.manual
        ? {
            ...error.manual,
            command: error.manual.command ? error.manual.command.replace("<version>", row.latest) : null,
            command_path: local.command,
            prompt,
          }
        : {
            reason,
            command_path: local.command,
            prompt,
            ...(instructions ? { instructions } : {}),
          };
      return { ...row, command_path: local.command, status: "report_only", reason, manual };
    }
  }
  async function download(spec, destination) {
    const response = await fetchSource(spec.tarball);
    const hash = createHash("sha512");
    await pipeline(response.body, async function* verify(chunks) {
      for await (const chunk of chunks) { hash.update(chunk); yield chunk; }
    }, createWriteStream(destination, { mode: 0o600, flags: "wx" }));
    if ("sha512-" + hash.digest("base64") !== spec.integrity) throw Error("Package integrity verification failed");
  }
  function ownsTarget(row, allowMissing = false) {
    const { root, command, prefix, npm } = row.binding;
    if (executable("npm", env) !== npm || realpathSync(prefix) !== prefix) return false;
    directDirectory(dirname(root));
    directDirectory(dirname(command));
    const selected = locate(row.id);
    if (selected.status === "explicitly_disabled") return false;
    if (selected.command !== command && !(allowMissing && !existsSync(command) && selected.status === "not_found")) return false;
    if (existsSync(root) && realpathSync(root) !== root) return false;
    return !existsSync(command) ? allowMissing : realpathSync(command).startsWith(root + sep);
  }
  async function readInstalled(row) {
    if (!ownsTarget(row)) throw Error("Installation channel changed");
    const installed = await version(row.id, row.binding.command);
    checkManifest(row.binding.pkg, row.binding.root, row.binding.command, installed,
      { requireVersion: row.binding.sharedExecutable !== true });
    return installed;
  }
  // npm Arborist retires each replaced path to a sibling derived from its full path.
  // Remember which names were free immediately before this operation.
  function stagingPaths(row) {
    return [row.binding.root, row.binding.command].map(path => {
      const suffix = createHash("sha1").update(path).digest("base64").replace(/[^a-zA-Z0-9]+/g, "").slice(0, 8);
      return join(dirname(path), "." + basename(path) + "-" + suffix);
    });
  }
  function unusedStaging(row) {
    return stagingPaths(row).filter(path => !lstatSync(path, { throwIfNoEntry: false }));
  }
  function clearStaging(row) {
    if (!row.staging || !ownsTarget(row)) return;
    for (const path of stagingPaths(row).filter(p => row.staging.includes(p))) {
      rmSync(path, { recursive: true, force: true });
      if (row.stagingKey) rmSync(stagingBackup(row, path), { recursive: true, force: true });
    }
  }
  function stagingBackup(row, path) {
    if (!/^[a-f0-9-]{36}$/.test(row.stagingKey)) throw Error("Invalid package recovery identity");
    return path + ".oysterun-" + row.stagingKey;
  }
  async function install(row, tarball, rollback = false, onStart) {
    if (!ownsTarget(row, rollback)) throw Error("Installation channel changed");
    if (rollback && row.stagingKey) {
      // npm needs its retirement name free to replace a partial package. Keep
      // this operation's displaced copy until readback confirms the restore.
      for (const path of stagingPaths(row).filter(p => row.staging?.includes(p))) {
        if (!lstatSync(path, { throwIfNoEntry: false })) continue;
        const backup = stagingBackup(row, path);
        if (!lstatSync(backup, { throwIfNoEntry: false })) renameSync(path, backup);
        else rmSync(path, { recursive: true, force: true }); // interrupted rollback already retained the original
      }
    }
    const { npm, prefix } = row.binding;
    const child = run(npm, ["install", "--global", "--prefix", prefix, "--registry", registry, "--no-audit", "--no-fund", tarball],
      { env, cwd: prefix, timeout: 180000, maxBuffer: 2 ** 20 });
    onStart?.(child.child.pid);
    await child;
  }
  function resolveCommandPath(id) {
    try {
      const local = locate(id);
      return local?.status === "resolved" && local.command ? local.command : null;
    } catch {
      return null;
    }
  }
  return { inspect, download, install, readInstalled, unusedStaging, clearStaging, resolveCommandPath };
}

