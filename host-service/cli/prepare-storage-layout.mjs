#!/usr/bin/env node
// Internal canonical lifecycle step; not an additional product command or gate.
import { prepareLifecycleHostStorage } from "../storage-lifecycle.mjs";
import { sanitizeLifecycleDiagnostic } from "../lifecycle-diagnostics.mjs";
try {
  const args = process.argv.slice(2),
    options = {};
  while (args.length) {
    const key = args.shift(),
      value = args.shift();
    if (
      !["--root", "--stack", "--port", "--service-label"].includes(key) ||
      !value ||
      Object.hasOwn(options, key)
    )
      throw new Error("Exact storage lifecycle target arguments are required");
    options[key] = value;
  }
  const layout = prepareLifecycleHostStorage({
    root: options["--root"],
    stack: options["--stack"],
    port: Number(options["--port"]),
    serviceLabel: options["--service-label"],
  });
  console.log(
    JSON.stringify({
      schema: "oysterun_storage_lifecycle_result",
      version: 1,
      root: layout.root,
      layout_version: layout.version,
      generation: layout.generation,
    })
  );
} catch (error) {
  const reason =
    error instanceof SyntaxError
      ? "Invalid retained storage metadata"
      : sanitizeLifecycleDiagnostic(error.message);
  console.error(`[oysterun-storage] ${reason}`);
  process.exitCode = 1;
}
