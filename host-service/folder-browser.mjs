import { randomUUID } from "crypto";
import { spawn } from "child_process";
import { constants as fsConstants } from "fs";
import { access, cp, mkdir, readFile, realpath, rename, rm, stat, writeFile } from "fs/promises";
import { basename, dirname, isAbsolute, join, parse, sep } from "path";
import { fileURLToPath } from "url";
import { resolveDefaultBrowsePathAsync, resolveDirectoryPathAsync } from "./config.mjs";
import { completeSchedulerSessionSetupPayloadForRuntime } from "./scheduler-setup-snapshot-contract.mjs";
import {
  normalizePortableSchedulerDefinitionsToHostTimezone,
  normalizePortableSetupSnapshot,
} from "./portable-scheduler-definitions.mjs";
import {
  computeNextScheduleRunAt,
  getHostSystemTimezone,
  normalizeScheduleRule,
} from "./scheduler-rule-model.mjs";
import { FULL_DISK_ACCESS_SETTINGS_URI as MACOS_FULL_DISK_ACCESS_SETTINGS_URI } from "./macos-permissions.mjs";

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;
export const FOLDER_BROWSE_TIMEOUT_MS = Math.max(
  1,
  Number.parseInt(process.env.OYSTERUN_FOLDER_BROWSE_TIMEOUT_MS || "5000", 10) || 5000
);

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_WORKER_PATH = join(__dirname, "folder-browser-worker.mjs");
const DEMO_AGENT_ID = "oysterun-github-tracker";
const DEMO_AGENT_BASE_FOLDER_NAME = "oysterun-github-tracker";
const DEMO_AGENT_TEMPLATE_ROOT = join(__dirname, "templates", "demo-agents");
const NODE_FOLDER_ACCESS_PERMISSION = "node_folder_access";

function normalizeOffset(rawOffset) {
  const value = Number.parseInt(String(rawOffset ?? "0"), 10);
  if (Number.isNaN(value) || value < 0) return 0;
  return value;
}

function normalizeLimit(rawLimit) {
  const value = Number.parseInt(String(rawLimit ?? DEFAULT_LIMIT), 10);
  if (Number.isNaN(value) || value <= 0) return DEFAULT_LIMIT;
  return Math.min(value, MAX_LIMIT);
}

function normalizeQuery(rawQuery) {
  return typeof rawQuery === "string" ? rawQuery.trim() : "";
}

function buildFolderAccessDeniedError(path, reason = "timeout") {
  const error = new Error("Folder access denied — allow Node.js to access this folder, then retry");
  error.status = 403;
  error.code = "folder_access_denied";
  error.path = path || "";
  error.platform = process.platform;
  error.reason = reason;
  error.settings_uri = MACOS_FULL_DISK_ACCESS_SETTINGS_URI;
  error.suggested_permission = NODE_FOLDER_ACCESS_PERMISSION;
  return error;
}

function buildFolderBrowseTimeoutError(path) {
  const error = new Error("Folder read timed out. Try again.");
  error.status = 504;
  error.code = "folder_browse_timeout";
  error.path = path || "";
  error.platform = process.platform;
  error.reason = "timeout";
  return error;
}

function buildWorkerFailureError(message) {
  const error = new Error(message || "Folder browse worker failed");
  error.status = 500;
  error.code = "folder_browse_worker_failed";
  return error;
}

function buildFolderMutationError(message, status = 400, code = "invalid_folder_mutation") {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

function buildFolderValidationError(message, status = 400, code = "invalid_folder_path") {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

function normalizeExplorerValidationPath(requestedPath) {
  const root = parse(requestedPath).root;
  let normalizedPath = requestedPath;
  while (normalizedPath.length > root.length && normalizedPath.endsWith(sep)) {
    normalizedPath = normalizedPath.slice(0, -1);
  }
  return normalizedPath;
}

function throwExplorerPathFsError(err, path) {
  if (err?.code === "ENOENT" || err?.code === "ENOTDIR") {
    throw buildFolderValidationError(
      `Open Path does not exist: ${path}`,
      404,
      "path_not_found"
    );
  }
  if (err?.code === "EACCES" || err?.code === "EPERM") {
    throw buildFolderValidationError(
      `Open Path is not accessible: ${path}`,
      403,
      "path_access_denied"
    );
  }
  throw buildFolderValidationError(
    `Explorer could not inspect this path: ${path}`,
    500,
    "path_validation_failed"
  );
}

function isObjectRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}

function nowIso() {
  return new Date().toISOString();
}

async function normalizeCopiedDemoAgentSchedulers(copiedPath) {
  const schedulersPath = join(copiedPath, ".oysterun", "schedulers.json");
  const raw = await readFile(schedulersPath, "utf8");
  const payload = JSON.parse(raw);
  if (!isObjectRecord(payload) || !Array.isArray(payload.schedulers)) {
    throw buildFolderMutationError(
      "Demo agent scheduler file is invalid",
      500,
      "demo_agent_scheduler_invalid"
    );
  }
  const timestamp = nowIso();
  const hostTimezone = getHostSystemTimezone();
  const normalizedSchedulers = payload.schedulers.map((entry) => {
    const schedule = JSON.parse(JSON.stringify(entry));
    if (!isObjectRecord(schedule) || !isObjectRecord(schedule.setup_snapshot)) {
      throw buildFolderMutationError(
        "Demo agent scheduler setup_snapshot is invalid",
        500,
        "demo_agent_scheduler_invalid"
      );
    }
    const id = randomUUID();
    schedule.id = id;
    delete schedule.agent_id;
    delete schedule.project_id;
    delete schedule.agent_folder;
    delete schedule.cwd;
    schedule.created_by = "oysterun-demo-agent-copy";
    schedule.enabled = true;
    schedule.status = "active";
    const hostRule = normalizeScheduleRule(
      { ...schedule.schedule_rule, timezone: hostTimezone },
      { timezone: hostTimezone }
    );
    schedule.next_run_at =
      hostRule.type === "once"
        ? hostRule.at
        : computeNextScheduleRunAt(hostRule, {
            after: timestamp,
            timezone: hostTimezone,
          });
    schedule.created_at = timestamp;
    schedule.updated_at = timestamp;
    const portableSetupSnapshot = normalizePortableSetupSnapshot(
      schedule.setup_snapshot
    );
    schedule.setup_snapshot = portableSetupSnapshot;
    completeSchedulerSessionSetupPayloadForRuntime({
      agentFolder: copiedPath,
      sessionPayload: {
        ...portableSetupSnapshot,
        agent_folder: copiedPath,
        cwd: copiedPath,
      },
      label: `demo agent scheduler ${id}`,
      requireExplicitRuntimeProof: true,
    }).sessionPayload;
    if (isObjectRecord(schedule.metadata)) {
      delete schedule.metadata.target_binding;
      delete schedule.metadata.portable_agent_folder;
      delete schedule.metadata.portable_schedulers_json_path;
    }
    return schedule;
  });
  await writeFile(
    schedulersPath,
    `${JSON.stringify({ version: 1, schedulers: normalizedSchedulers }, null, 2)}\n`
  );
  const timezoneNormalization =
    normalizePortableSchedulerDefinitionsToHostTimezone(copiedPath, {
      hostTimezone,
      source: "demo_agent_copy",
      now: timestamp,
    });
  const finalPayload = JSON.parse(await readFile(schedulersPath, "utf8"));
  return {
    scheduler_count: finalPayload.schedulers.length,
    scheduler_ids: finalPayload.schedulers.map((entry) => entry.id),
    timezone_normalization: {
      status: timezoneNormalization.status,
      host_timezone: timezoneNormalization.host_timezone,
      corrected_count: timezoneNormalization.corrected_count,
    },
    timezone_correction_count: timezoneNormalization.corrected_count,
    timezone_corrections: timezoneNormalization.corrections,
  };
}

function isFolderPermissionErrorCode(code) {
  return code === "EACCES" || code === "EPERM";
}

function getFolderBrowseWorkerPath() {
  const override = typeof process.env.OYSTERUN_FOLDER_BROWSER_WORKER === "string"
    ? process.env.OYSTERUN_FOLDER_BROWSER_WORKER.trim()
    : "";
  return override || DEFAULT_WORKER_PATH;
}

function normalizeFolderName(rawFolderName) {
  const folderName = typeof rawFolderName === "string" ? rawFolderName.trim() : "";
  if (!folderName) {
    throw buildFolderMutationError("Folder name required");
  }
  if (folderName === "." || folderName === "..") {
    throw buildFolderMutationError("Folder name must not be . or ..");
  }
  if (folderName.includes("/") || folderName.includes("\\") || folderName.includes("\0")) {
    throw buildFolderMutationError("Folder name must be a single path segment");
  }
  return folderName;
}

async function resolveBrowseParentPath(parentPath) {
  if (typeof parentPath === "string" && parentPath.trim()) {
    return resolveDirectoryPathAsync(parentPath, "Parent folder");
  }
  return resolveDefaultBrowsePathAsync();
}

function normalizeAbsoluteFolderPath(rawPath) {
  const requestedPath = typeof rawPath === "string" ? rawPath.trim() : "";
  if (!requestedPath) {
    throw buildFolderValidationError("Open Path requires an absolute local path");
  }
  if (!isAbsolute(requestedPath)) {
    throw buildFolderValidationError(
      "Open Path requires an absolute local path",
      400,
      "folder_path_must_be_absolute"
    );
  }
  return requestedPath;
}

function parseWorkerOutput(rawOutput) {
  let parsed;
  try {
    parsed = JSON.parse(rawOutput);
  } catch (err) {
    throw buildWorkerFailureError(`Folder browse worker returned invalid JSON: ${err.message}`);
  }
  if (!parsed || typeof parsed !== "object") {
    throw buildWorkerFailureError("Folder browse worker returned an invalid payload");
  }
  return parsed;
}

function runFolderBrowseWorker(payload) {
  return new Promise((resolvePromise, rejectPromise) => {
    const workerPath = getFolderBrowseWorkerPath();
    const child = spawn(process.execPath, [workerPath], {
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, FOLDER_BROWSE_TIMEOUT_MS);

    const cleanup = () => {
      clearTimeout(timer);
    };

    const settle = (callback) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback();
    };

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("error", (err) => {
      settle(() => rejectPromise(buildWorkerFailureError(`Could not start folder browse worker: ${err.message}`)));
    });

    child.on("close", () => {
      settle(() => {
        if (timedOut) {
          const targetPath = payload.path || "";
          if (process.platform === "darwin") {
            rejectPromise(buildFolderBrowseTimeoutError(targetPath));
            return;
          }
          rejectPromise(buildWorkerFailureError(`Folder read timed out after ${FOLDER_BROWSE_TIMEOUT_MS}ms`));
          return;
        }

        const trimmedStdout = stdout.trim();
        if (!trimmedStdout) {
          const trimmedStderr = stderr.trim();
          rejectPromise(buildWorkerFailureError(trimmedStderr || "Folder browse worker returned no output"));
          return;
        }

        try {
          const parsed = parseWorkerOutput(trimmedStdout);
          if (parsed.ok === true) {
            resolvePromise(parsed.result);
            return;
          }
          if (
            process.platform === "darwin" &&
            isFolderPermissionErrorCode(parsed?.error?.code)
          ) {
            rejectPromise(
              buildFolderAccessDeniedError(
                payload.path || "",
                String(parsed.error.code).toLowerCase()
              )
            );
            return;
          }
          const workerError = new Error(parsed?.error?.message || "Folder browse worker failed");
          if (parsed?.error?.code) workerError.code = parsed.error.code;
          rejectPromise(workerError);
        } catch (err) {
          rejectPromise(err);
        }
      });
    });

    child.stdin.end(JSON.stringify(payload));
  });
}

export async function listFolderPage({
  path,
  offset,
  limit,
  q,
} = {}) {
  return runFolderBrowseWorker({
    path: typeof path === "string" ? path : "",
    offset: normalizeOffset(offset),
    limit: normalizeLimit(limit),
    q: normalizeQuery(q),
  });
}

export async function validateFolderPath({
  path,
  allowFile = false,
} = {}) {
  const requestedPath = normalizeAbsoluteFolderPath(path);
  if (allowFile) {
    const validationPath = normalizeExplorerValidationPath(requestedPath);
    let pathStat;
    let resolvedPath;
    try {
      pathStat = await stat(validationPath);
      resolvedPath = await realpath(validationPath);
    } catch (err) {
      throwExplorerPathFsError(err, validationPath);
    }

    if (pathStat.isFile()) {
      try {
        await access(resolvedPath, fsConstants.R_OK);
      } catch (err) {
        throwExplorerPathFsError(err, validationPath);
      }
      return {
        status: "valid_file",
        requested_path: requestedPath,
        path: resolvedPath,
        parent_path: dirname(resolvedPath),
        name: basename(resolvedPath),
        readable: true,
      };
    }

    if (!pathStat.isDirectory()) {
      throw buildFolderValidationError(
        `Open Path is not a file or folder: ${validationPath}`,
        400,
        "path_type_unsupported"
      );
    }

    const page = await listFolderPage({
      path: resolvedPath,
      offset: 0,
      limit: 1,
      q: "",
    });
    return {
      status: "valid_directory",
      requested_path: requestedPath,
      path: page.path,
      readable: true,
      listable: true,
      returned_count_sample: page.returned_count,
      matched_count: page.matched_count,
      scan_truncated: page.scan_truncated === true,
      warning: page.warning || null,
    };
  }
  const resolvedPath = await resolveDirectoryPathAsync(requestedPath, "Open Path");
  const page = await listFolderPage({
    path: resolvedPath,
    offset: 0,
    limit: 1,
    q: "",
  });
  return {
    status: "valid_directory",
    requested_path: requestedPath,
    path: page.path,
    readable: true,
    listable: true,
    returned_count_sample: page.returned_count,
    matched_count: page.matched_count,
    scan_truncated: page.scan_truncated === true,
    warning: page.warning || null,
  };
}

async function assertDemoTemplateDirectory(templatePath) {
  let templateStat;
  try {
    templateStat = await stat(templatePath);
  } catch (err) {
    if (err?.code === "ENOENT") {
      throw buildFolderMutationError(
        "Demo agent template is unavailable",
        500,
        "demo_agent_template_missing"
      );
    }
    throw err;
  }
  if (!templateStat.isDirectory()) {
    throw buildFolderMutationError(
      "Demo agent template is unavailable",
      500,
      "demo_agent_template_invalid"
    );
  }
}

async function findAvailableDemoFolderName(parentPath) {
  for (let index = 0; index < 1000; index++) {
    const suffix = index === 0 ? "" : `-${index + 1}`;
    const folderName = `${DEMO_AGENT_BASE_FOLDER_NAME}${suffix}`;
    try {
      await stat(join(parentPath, folderName));
    } catch (err) {
      if (err?.code === "ENOENT") return folderName;
      throw err;
    }
  }
  throw buildFolderMutationError(
    "Could not choose a non-conflicting demo agent folder name",
    409,
    "demo_agent_name_exhausted"
  );
}

export async function createFolder({
  parentPath,
  folderName,
} = {}) {
  const resolvedParentPath = await resolveBrowseParentPath(parentPath);
  const normalizedFolderName = normalizeFolderName(folderName);
  const requestedPath = join(resolvedParentPath, normalizedFolderName);

  try {
    await mkdir(requestedPath, { recursive: false });
  } catch (err) {
    if (err?.code === "EEXIST") {
      throw buildFolderMutationError(`Folder already exists: ${normalizedFolderName}`, 409, "folder_already_exists");
    }
    if (err?.code === "EACCES" || err?.code === "EPERM") {
      throw buildFolderMutationError(`Permission denied while creating folder: ${requestedPath}`, 403, "folder_create_denied");
    }
    throw err;
  }

  return {
    created_path: await realpath(requestedPath),
    parent_path: resolvedParentPath,
    folder_name: normalizedFolderName,
  };
}

export async function copyDemoAgent({
  parentPath,
  demoId,
} = {}) {
  const normalizedDemoId = typeof demoId === "string" && demoId.trim()
    ? demoId.trim()
    : DEMO_AGENT_ID;
  if (normalizedDemoId !== DEMO_AGENT_ID) {
    throw buildFolderMutationError("Unknown demo agent template", 404, "demo_agent_not_found");
  }
  const resolvedParentPath = await resolveBrowseParentPath(parentPath);
  const templatePath = join(DEMO_AGENT_TEMPLATE_ROOT, normalizedDemoId);
  await assertDemoTemplateDirectory(templatePath);

  const folderName = await findAvailableDemoFolderName(resolvedParentPath);
  const targetPath = join(resolvedParentPath, folderName);
  const tempPath = join(
    resolvedParentPath,
    `.oysterun-demo-copy-${normalizedDemoId}-${process.pid}-${Date.now()}`
  );
  let copiedPath = "";
  let schedulerRegistration = {
    scheduler_count: 0,
    scheduler_ids: [],
  };

  try {
    await cp(templatePath, tempPath, {
      recursive: true,
      force: false,
      errorOnExist: true,
    });
    await rename(tempPath, targetPath);
    copiedPath = await realpath(targetPath);
    schedulerRegistration = await normalizeCopiedDemoAgentSchedulers(copiedPath);
  } catch (err) {
    await rm(tempPath, { recursive: true, force: true });
    if (copiedPath) {
      await rm(copiedPath, { recursive: true, force: true });
    }
    if (err?.code === "EEXIST") {
      throw buildFolderMutationError(
        `Folder already exists: ${folderName}`,
        409,
        "folder_already_exists"
      );
    }
    if (err?.code === "EACCES" || err?.code === "EPERM") {
      throw buildFolderMutationError(
        `Permission denied while copying demo agent into: ${resolvedParentPath}`,
        403,
        "demo_agent_copy_denied"
      );
    }
    throw err;
  }

  return {
    status: "demo_agent_copied",
    demo_id: normalizedDemoId,
    parent_path: resolvedParentPath,
    folder_name: folderName,
    copied_path: copiedPath,
    portable_scheduler_count: schedulerRegistration.scheduler_count,
    portable_scheduler_ids: schedulerRegistration.scheduler_ids,
    portable_scheduler_timezone_normalization:
      schedulerRegistration.timezone_normalization,
    portable_scheduler_timezone_correction_count:
      schedulerRegistration.timezone_correction_count || 0,
    portable_scheduler_timezone_corrections:
      schedulerRegistration.timezone_corrections || [],
    start_session_available: true,
  };
}
