// P772: every Host launch of tool_scripts/oysterun_update_restart_runner.mjs
// builds its arguments here, and the runner checks the same list, so a launch
// can no longer leave out an argument the runner needs for that operation
// (the automatic recheck once started it without --result-path and the
// runner exited at once).
export const LIFECYCLE_RUNNER_REQUIRED_ARGS = Object.freeze([
  "operation_id",
  "active_package_root",
  "config_dir",
  "node_bin",
  "npm_cli",
  "identity_digest",
  "stack",
  "health_url",
]);

// A retained continuity operation (restart, recovery, recheck) is driven by its
// continuity receipt; only an update without one reads the preparation result.
export function lifecycleRunnerNeedsResultPath({ transactionKind, continuity }) {
  return transactionKind !== "restart_only" && continuity !== true;
}

export function missingLifecycleRunnerArgs(args, { continuity }) {
  const missing = LIFECYCLE_RUNNER_REQUIRED_ARGS.filter((key) => !args[key]);
  if (lifecycleRunnerNeedsResultPath({ transactionKind: args.transaction_kind, continuity }) && !args.result_path) {
    missing.push("result_path");
  }
  return missing.map((key) => `--${key.replaceAll("_", "-")}`);
}

const FLAG_NAMES = Object.freeze({
  recheckOnly: "--recheck-only",
  restoreBeforeRestart: "--restore-before-restart",
  rollbackBeforeRestart: "--rollback-before-restart",
  acceptNewSessionLoss: "--accept-new-session-loss",
  recoverRestart: "--recover-restart",
});

export function buildLifecycleRunnerArgs({
  runnerScript,
  transactionKind,
  operationId,
  resultPath = null,
  continuity = false,
  activePackageRoot,
  configDir,
  toolchain,
  stack,
  healthUrl,
  loginGateId = null,
  restartId = null,
  flags = {},
}) {
  if (!runnerScript) throw lifecycleRunnerArgumentError(["runner script"]);
  const values = {
    transaction_kind: transactionKind,
    operation_id: operationId,
    result_path: resultPath,
    active_package_root: activePackageRoot,
    config_dir: configDir,
    node_bin: toolchain?.node_path,
    npm_cli: toolchain?.npm_cli_path,
    identity_digest: toolchain?.toolchain_identity_digest,
    stack,
    health_url: healthUrl,
  };
  const missing = missingLifecycleRunnerArgs(values, { continuity });
  if (missing.length) throw lifecycleRunnerArgumentError(missing);
  const unknown = Object.keys(flags).filter((key) => !FLAG_NAMES[key]);
  if (unknown.length) throw new Error(`Unknown lifecycle runner flag: ${unknown.join(", ")}`);
  return [
    runnerScript,
    "--transaction-kind", transactionKind,
    "--operation-id", operationId,
    ...(resultPath ? ["--result-path", resultPath] : []),
    "--active-package-root", activePackageRoot,
    "--config-dir", configDir,
    "--node-bin", values.node_bin,
    "--npm-cli", values.npm_cli,
    "--identity-digest", values.identity_digest,
    "--stack", stack,
    "--health-url", healthUrl,
    ...(loginGateId ? ["--login-gate-id", loginGateId] : []),
    ...(restartId ? ["--restart-id", restartId] : []),
    ...Object.entries(flags).filter(([, on]) => on === true).flatMap(([key]) => [FLAG_NAMES[key], "1"]),
  ];
}

function lifecycleRunnerArgumentError(missing) {
  const error = new Error(`The Host lifecycle runner cannot start without ${missing.join(", ")}.`);
  error.code = "oysterun_lifecycle_runner_arguments";
  return error;
}
