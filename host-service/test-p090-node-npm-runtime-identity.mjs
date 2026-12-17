// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  buildNodeNpmChildEnvironment,
  getNodeNpmRuntimeIdentityPath,
  resolveNodeNpmRuntimeIdentity,
  verifyPersistedNodeNpmRuntimeIdentity,
  writeNodeNpmRuntimeIdentity,
} from "./node-npm-runtime-identity.mjs";

function materializeToolchain(root, npmVersion = "10.9.7") {
  const nodeBin = join(root, "bin", "node");
  const npmCli = join(root, "lib", "node_modules", "npm", "bin", "npm-cli.js");
  mkdirSync(dirname(nodeBin), { recursive: true });
  mkdirSync(dirname(npmCli), { recursive: true });
  symlinkSync(process.execPath, nodeBin);
  writeFileSync(npmCli, `process.stdout.write(${JSON.stringify(npmVersion)} + "\\n");\n`);
  return { nodeBin, npmCli };
}

const root = mkdtempSync(join(tmpdir(), "oysterun-p090-runtime-identity-"));
try {
  const host22 = materializeToolchain(join(root, "node22"));
  const host25 = materializeToolchain(join(root, "node25"), "11.6.2");
  const decoyDir = join(root, "decoy", "bin");
  const decoyMarker = join(root, "decoy-executed");
  mkdirSync(decoyDir, { recursive: true });
  const decoyNpm = join(decoyDir, "npm");
  writeFileSync(decoyNpm, `#!/bin/sh\ntouch ${JSON.stringify(decoyMarker)}\nexit 91\n`);
  chmodSync(decoyNpm, 0o755);

  const shellOnlyDirs = ["nvm", "asdf", "volta"].map((name) => {
    const path = join(root, "shell-only", name, "bin");
    mkdirSync(path, { recursive: true });
    writeFileSync(
      join(path, "npm"),
      `#!/bin/sh\ntouch ${JSON.stringify(decoyMarker)}\nexit 92\n`
    );
    chmodSync(join(path, "npm"), 0o755);
    return path;
  });
  const pathOrders = [
    [dirname(host25.nodeBin), decoyDir, dirname(host22.nodeBin)],
    [dirname(host22.nodeBin), dirname(host25.nodeBin), decoyDir],
    [decoyDir, ...shellOnlyDirs, dirname(host25.nodeBin), dirname(host22.nodeBin)],
  ];
  const identities = pathOrders.map((entries) =>
    resolveNodeNpmRuntimeIdentity({
      nodeBin: host22.nodeBin,
      env: { ...process.env, PATH: entries.join(":") },
    })
  );
  const identity = identities[0];
  assert.equal(
    new Set(identities.map((entry) => entry.toolchain_identity_digest)).size,
    1,
    "every PATH ordering must resolve the same Host-owned toolchain"
  );
  assert.equal(identity.node_version, process.version);
  assert.equal(identity.node_abi, process.versions.modules);
  assert.equal(identity.npm_version, "10.9.7");

  // P476: real npm reads process.cwd() at startup and a manual `npm install -g` deletes the Host's working folder.
  const cwdToolchain = materializeToolchain(join(root, "node-deleted-cwd"));
  writeFileSync(cwdToolchain.npmCli, 'process.cwd();\nprocess.stdout.write("10.9.7\\n");\n');
  const deletedCwd = join(root, "deleted-working-folder");
  mkdirSync(deletedCwd);
  const deletedCwdProbe = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { rmSync } from "node:fs";
    import { resolveNodeNpmRuntimeIdentity } from ${JSON.stringify(new URL("./node-npm-runtime-identity.mjs", import.meta.url).href)};
    process.chdir(${JSON.stringify(deletedCwd)});
    rmSync(${JSON.stringify(deletedCwd)}, { recursive: true });
    const identity = resolveNodeNpmRuntimeIdentity({ nodeBin: ${JSON.stringify(cwdToolchain.nodeBin)} });
    process.stdout.write(identity.npm_version);
  `], { encoding: "utf8" });
  assert.equal(deletedCwdProbe.status, 0, deletedCwdProbe.stderr);
  assert.equal(deletedCwdProbe.stdout, "10.9.7");
  assert.equal(identity.npm_cli_path, host22.npmCli);
  assert.equal(existsSync(decoyMarker), false, "PATH decoy npm must never execute");

  const siblingRoot = join(root, "macos-sibling-layout");
  const siblingNode = join(siblingRoot, "bin", "node");
  const siblingNpm = join(siblingRoot, "bin", "npm-cli.js");
  mkdirSync(dirname(siblingNode), { recursive: true });
  symlinkSync(process.execPath, siblingNode);
  writeFileSync(siblingNpm, 'process.stdout.write("10.9.8\\n");\n');
  const siblingIdentity = resolveNodeNpmRuntimeIdentity({
    nodeBin: siblingNode,
    env: { ...process.env, PATH: pathOrders[0].join(":") },
  });
  assert.equal(siblingIdentity.npm_cli_path, siblingNpm);
  assert.equal(siblingIdentity.npm_resolution_source, "node_sibling");

  const childEnv = buildNodeNpmChildEnvironment(identity, {
    PATH: `${decoyDir}:${dirname(host25.nodeBin)}`,
  });
  assert.equal(childEnv.PATH.split(":")[0], dirname(host22.nodeBin));
  assert.equal(childEnv.NODE, host22.nodeBin);
  assert.equal(childEnv.npm_node_execpath, host22.nodeBin);
  assert.equal(childEnv.OYSTERUN_NPM_CLI, host22.npmCli);

  const configDir = join(root, "config");
  const written = writeNodeNpmRuntimeIdentity(configDir, identity);
  assert.equal(written.path, getNodeNpmRuntimeIdentityPath(configDir));
  assert.equal(
    JSON.parse(readFileSync(written.path, "utf8")).toolchain_identity_digest,
    identity.toolchain_identity_digest
  );
  const verified = verifyPersistedNodeNpmRuntimeIdentity({
    configDir,
    nodeBin: host22.nodeBin,
    npmCli: host22.npmCli,
  });
  assert.equal(verified.toolchain_identity_digest, identity.toolchain_identity_digest);

  assert.throws(
    () =>
      verifyPersistedNodeNpmRuntimeIdentity({
        configDir,
        nodeBin: host25.nodeBin,
        npmCli: host25.npmCli,
      }),
    /Host Node\/npm runtime identity mismatch/
  );

  const missingRoot = join(root, "missing-npm");
  const missingNode = join(missingRoot, "bin", "node");
  mkdirSync(dirname(missingNode), { recursive: true });
  writeFileSync(missingNode, "#!/bin/sh\nexit 0\n");
  chmodSync(missingNode, 0o755);
  const fakeNodeProbe = (_command, args) => ({
    status: 0,
    stdout: args[0] === "-e"
      ? JSON.stringify({
          exec_path: missingNode,
          exec_realpath: realpathSync(missingNode),
          version: process.version,
          abi: process.versions.modules,
          platform: process.platform,
          architecture: process.arch,
        })
      : "10.9.7\n",
    stderr: "",
  });
  assert.throws(
    () =>
      resolveNodeNpmRuntimeIdentity({
        nodeBin: missingNode,
        env: { ...process.env, PATH: `${decoyDir}:${dirname(host25.nodeBin)}` },
        spawnSyncFn: fakeNodeProbe,
      }),
    (error) =>
      error.code === "OYSTERUN_NPM_IDENTITY_FAILED" &&
      /could not be resolved/.test(error.message)
  );
  assert.equal(existsSync(decoyMarker), false, "missing npm must not fall back to PATH");

  const invalidNpmCli = join(
    missingRoot,
    "lib",
    "node_modules",
    "npm",
    "bin",
    "npm-cli.js"
  );
  mkdirSync(dirname(invalidNpmCli), { recursive: true });
  writeFileSync(invalidNpmCli, "process.exit(97);\n", "utf8");
  const invalidNpmProbe = (_command, args) =>
    args[0] === "-e"
      ? fakeNodeProbe(_command, args)
      : { status: 97, stdout: "", stderr: "invalid npm fixture" };
  assert.throws(
    () =>
      resolveNodeNpmRuntimeIdentity({
        nodeBin: missingNode,
        env: { ...process.env, PATH: pathOrders[0].join(":") },
        spawnSyncFn: invalidNpmProbe,
      }),
    (error) =>
      error.code === "OYSTERUN_NPM_IDENTITY_FAILED" &&
      error.failures.some((entry) => entry.includes("status 97"))
  );

  const outsideRoot = join(root, "outside");
  const outside = materializeToolchain(outsideRoot);
  const outsideAuthorityRoot = join(root, "outside-authority");
  const outsideAuthorityNode = join(outsideAuthorityRoot, "bin", "node");
  mkdirSync(dirname(outsideAuthorityNode), { recursive: true });
  writeFileSync(outsideAuthorityNode, "#!/bin/sh\nexit 0\n", "utf8");
  chmodSync(outsideAuthorityNode, 0o755);
  const outsideAuthorityProbe = (_command, args) => ({
    status: 0,
    stdout:
      args[0] === "-e"
        ? JSON.stringify({
            exec_path: outsideAuthorityNode,
            exec_realpath: realpathSync(outsideAuthorityNode),
            version: process.version,
            abi: process.versions.modules,
            platform: process.platform,
            architecture: process.arch,
          })
        : "10.9.7\n",
    stderr: "",
  });
  assert.throws(
    () =>
      resolveNodeNpmRuntimeIdentity({
        nodeBin: outsideAuthorityNode,
        npmCli: outside.npmCli,
        spawnSyncFn: outsideAuthorityProbe,
      }),
    (error) =>
      error.code === "OYSTERUN_NPM_IDENTITY_FAILED" &&
      error.failures.some((entry) => entry.includes("outside the authoritative Node installation"))
  );

  console.log(
    JSON.stringify(
      {
        status: "pass",
        node_version: identity.node_version,
        node_abi: identity.node_abi,
        npm_version: identity.npm_version,
        path_decoy_executed: false,
        path_order_cases: pathOrders.length,
        shell_manager_path_candidates_ignored: shellOnlyDirs.length,
        linux_prefix_layout: true,
        macos_sibling_layout: true,
        changed_node_rejected: true,
        missing_npm_failed_closed: true,
        invalid_npm_failed_closed: true,
      },
      null,
      2
    )
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
