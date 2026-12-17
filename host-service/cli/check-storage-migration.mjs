#!/usr/bin/env node
// Internal update pre-check step; not an additional product command or gate.
// The updater runs it from the staged target package before stopping the Host.
import { precheckLifecycleHostStorage } from "../storage-lifecycle.mjs";
import { sanitizeLifecycleDiagnostic } from "../lifecycle-diagnostics.mjs";
try {
  const args = process.argv.slice(2),
    options = {};
  while (args.length) {
    const key = args.shift(),
      value = args.shift();
    if (
      !["--root", "--stack", "--port", "--active-package-root", "--operation-id"].includes(key) ||
      !value ||
      Object.hasOwn(options, key)
    )
      throw new Error("Exact storage pre-check target arguments are required");
    options[key] = value;
  }
  const plan = precheckLifecycleHostStorage({
    root: options["--root"],
    stack: options["--stack"],
    port: Number(options["--port"]),
    activePackageRoot: options["--active-package-root"],
    pendingOperationId: options["--operation-id"] || null,
  });
  console.log(
    JSON.stringify({
      schema: "oysterun_storage_migration_precheck",
      version: 1,
      ...plan,
    })
  );
} catch (error) {
  const reason =
    error instanceof SyntaxError
      ? "Invalid retained storage metadata"
      : sanitizeLifecycleDiagnostic(error.message);
  console.error(`[oysterun-storage] Host storage migration pre-check failed: ${reason}`);
  process.exitCode = 1;
}
