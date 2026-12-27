import { realpathSync, statSync } from "fs";
import { basename, dirname, relative, resolve, sep } from "path";
import { websitesOriginForManagedOrigin } from "./site-origin.mjs";

const MANAGED_ORIGIN_KIND = "registered_oysterun_managed_tunnel";

function normalizedString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function fail(code, message, httpStatus = 409) {
  const error = new Error(message);
  error.code = code;
  error.httpStatus = httpStatus;
  throw error;
}

function assertInsideRoot(rootPath, candidatePath) {
  if (candidatePath !== rootPath && !candidatePath.startsWith(`${rootPath}${sep}`)) {
    fail(
      "website_deliverable_outside_root",
      "Website deliverable is outside the configured Website root.",
      400,
    );
  }
}

function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    fail(
      "website_deliverable_path_invalid",
      "Website deliverable path contains invalid encoding.",
      400,
    );
  }
}

export function normalizeWebsiteDeliverablePath(value) {
  const candidate = normalizedString(value);
  if (!candidate) return "";
  if (
    candidate.startsWith("/") ||
    candidate.includes("\\") ||
    candidate.includes("?") ||
    candidate.includes("#") ||
    /^[a-z][a-z0-9+.-]*:/i.test(candidate) ||
    /[\u0000-\u001f\u007f]/.test(candidate)
  ) {
    fail(
      "website_deliverable_path_invalid",
      "Website deliverable path must be a relative Website route.",
      400,
    );
  }

  const rawSegments = candidate.split("/");
  if (rawSegments.at(-1) === "") rawSegments.pop();
  if (rawSegments.length === 0) return "";
  for (const segment of rawSegments) {
    const decoded = decodeSegment(segment);
    if (
      !segment ||
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      /[\u0000-\u001f\u007f]/.test(decoded)
    ) {
      fail(
        "website_deliverable_path_invalid",
        "Website deliverable path contains an unsafe segment.",
        400,
      );
    }
  }
  return rawSegments.join("/");
}

function encodeRelativeRoute(relativePath) {
  if (!relativePath) return "";
  return relativePath
    .split(sep)
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

export function resolveWebsiteDeliverable({ siteRoot, requestedPath = "" }) {
  const rootPath = realpathSync(resolve(siteRoot));
  const normalizedPath = normalizeWebsiteDeliverablePath(requestedPath);
  const requestedTarget = normalizedPath
    ? resolve(rootPath, ...normalizedPath.split("/"))
    : rootPath;
  assertInsideRoot(rootPath, requestedTarget);

  const targetStats = statSync(requestedTarget, { throwIfNoEntry: false });
  if (!targetStats) {
    fail(
      "website_deliverable_not_found",
      "Website deliverable does not exist.",
      404,
    );
  }

  let filePath = requestedTarget;
  let routeTarget = requestedTarget;
  let routeKind = "file";
  if (targetStats.isDirectory()) {
    filePath = resolve(requestedTarget, "index.html");
    routeKind = "directory_index";
  } else if (!targetStats.isFile()) {
    fail(
      "website_deliverable_not_file",
      "Website deliverable is not a browser page.",
      404,
    );
  } else if (basename(requestedTarget) === "index.html") {
    routeTarget = dirname(requestedTarget);
    routeKind = "directory_index";
  }

  const fileStats = statSync(filePath, { throwIfNoEntry: false });
  if (!fileStats?.isFile()) {
    fail(
      "website_deliverable_index_missing",
      "Website deliverable index.html does not exist.",
      404,
    );
  }

  const realFilePath = realpathSync(filePath);
  assertInsideRoot(rootPath, realFilePath);
  const realRouteTarget =
    routeKind === "directory_index" ? dirname(realFilePath) : realFilePath;
  assertInsideRoot(rootPath, realRouteTarget);
  const relativeRoute = encodeRelativeRoute(relative(rootPath, routeTarget));

  return {
    relative_route:
      routeKind === "directory_index" && relativeRoute
        ? `${relativeRoute}/`
        : relativeRoute,
    route_kind: routeKind,
  };
}

export function validateRegisteredManagedRouteReadback(readback) {
  if (!readback || typeof readback !== "object" || Array.isArray(readback)) {
    fail(
      "managed_route_readback_missing",
      "Registered Oysterun managed-tunnel readback is unavailable.",
      503,
    );
  }
  if (
    readback.origin_kind !== MANAGED_ORIGIN_KIND ||
    readback.healthy !== true ||
    readback.status !== "healthy"
  ) {
    fail(
      "managed_route_not_healthy",
      "Registered Oysterun managed-tunnel route is not healthy.",
      503,
    );
  }
  const originValue = normalizedString(readback.canonical_origin);
  let origin;
  try {
    origin = new URL(originValue);
  } catch {
    fail(
      "managed_route_origin_invalid",
      "Registered Oysterun managed-tunnel origin is invalid.",
      503,
    );
  }
  if (
    origin.protocol !== "https:" ||
    !origin.hostname ||
    origin.port ||
    (origin.pathname !== "/" && origin.pathname !== "") ||
    origin.search ||
    origin.hash
  ) {
    fail(
      "managed_route_origin_invalid",
      "Registered Oysterun managed-tunnel origin is invalid.",
      503,
    );
  }
  return origin.toString().replace(/\/$/, "");
}

export function buildWebsiteCanonicalUrlPayload({
  projectId,
  siteRoot,
  requestedPath = "",
  routeReadback,
  localSiteOrigin = null,
  selfHostedSitesOrigin = null,
  agentUrlPreference = "self_hosted",
}) {
  const normalizedProjectId = normalizedString(projectId);
  if (!normalizedProjectId) {
    fail("website_project_id_missing", "Website project id is required.", 400);
  }
  const normalizedLocalSiteOrigin = normalizedString(localSiteOrigin).replace(/\/+$/, "");
  const normalizedSelfHostedOrigin = normalizedString(selfHostedSitesOrigin).replace(/\/+$/, "");
  const deliverable = resolveWebsiteDeliverable({ siteRoot, requestedPath });
  const indexPath = `/sites/${encodeURIComponent(normalizedProjectId)}/`;
  const canonicalPath = `${indexPath}${deliverable.relative_route}`;
  const localPreviewUrl = normalizedLocalSiteOrigin
    ? new URL(canonicalPath, `${normalizedLocalSiteOrigin}/`).toString()
    : null;
  const localIndexUrl = normalizedLocalSiteOrigin
    ? new URL(indexPath, `${normalizedLocalSiteOrigin}/`).toString()
    : null;

  let validatedManagedOrigin = null;
  let managedErr = null;
  try {
    // P744: website links name the Host's websites address (<name>--sites), never the Oysterun page address.
    validatedManagedOrigin = websitesOriginForManagedOrigin(
      validateRegisteredManagedRouteReadback(routeReadback)
    );
  } catch (err) {
    managedErr = err;
  }

  let validatedSelfHostedOrigin = null;
  if (normalizedSelfHostedOrigin) {
    try {
      const parsed = new URL(normalizedSelfHostedOrigin);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        validatedSelfHostedOrigin = parsed.origin;
      }
    } catch {
      validatedSelfHostedOrigin = null;
    }
  }

  // Dual-mode: respect agentUrlPreference ("self_hosted" default | "managed_tunnel").
  let chosenOrigin = null;
  let chosenOriginKind = null;
  if (validatedSelfHostedOrigin && validatedManagedOrigin) {
    if (agentUrlPreference === "managed_tunnel") {
      chosenOrigin = validatedManagedOrigin;
      chosenOriginKind = MANAGED_ORIGIN_KIND;
    } else {
      chosenOrigin = validatedSelfHostedOrigin;
      chosenOriginKind = "self_hosted";
    }
  } else if (validatedSelfHostedOrigin) {
    chosenOrigin = validatedSelfHostedOrigin;
    chosenOriginKind = "self_hosted";
  } else if (validatedManagedOrigin) {
    chosenOrigin = validatedManagedOrigin;
    chosenOriginKind = MANAGED_ORIGIN_KIND;
  }

  if (!chosenOrigin) {
    // P848 / P852: When no active external Websites origin is available (Local only or
    // Dashboard-only self-hosted without Websites URL), return local preview without
    // fabricating an external HTTP Websites port.
    if (!normalizedLocalSiteOrigin) throw managedErr || new Error("No external Websites origin is configured.");
    return {
      status: "website_url",
      origin_kind: "local_preview_only",
      remote_ready: false,
      canonical_origin: null,
      canonical_path: canonicalPath,
      canonical_url: null,
      index_url: null,
      open_path: canonicalPath,
      local_preview_origin: normalizedLocalSiteOrigin,
      local_preview_url: localPreviewUrl,
      local_index_url: localIndexUrl,
      deliverable_kind: deliverable.route_kind,
      raw_local_path_returned: false,
      message:
        "No external Websites origin is configured. Use local_preview_url on this computer, or configure a Websites URL under Host Preferences → Connection & QR.",
    };
  }

  const canonicalUrl = new URL(canonicalPath, `${chosenOrigin}/`).toString();
  const indexUrl = new URL(indexPath, `${chosenOrigin}/`).toString();
  return {
    status: "website_url",
    origin_kind: chosenOriginKind,
    canonical_origin: chosenOrigin,
    canonical_path: canonicalPath,
    canonical_url: canonicalUrl,
    index_url: indexUrl,
    open_path: canonicalPath,
    ...(validatedSelfHostedOrigin
      ? {
          self_hosted_origin: validatedSelfHostedOrigin,
          self_hosted_url: new URL(canonicalPath, `${validatedSelfHostedOrigin}/`).toString(),
        }
      : {}),
    ...(validatedManagedOrigin
      ? {
          managed_origin: validatedManagedOrigin,
          managed_url: new URL(canonicalPath, `${validatedManagedOrigin}/`).toString(),
        }
      : {}),
    ...(localPreviewUrl
      ? {
          remote_ready: true,
          local_preview_origin: normalizedLocalSiteOrigin,
          local_preview_url: localPreviewUrl,
          local_index_url: localIndexUrl,
        }
      : {}),
    deliverable_kind: deliverable.route_kind,
    raw_local_path_returned: false,
  };
}
