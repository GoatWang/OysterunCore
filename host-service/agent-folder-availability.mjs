import { realpathSync, statSync } from "node:fs";

export function isMissingAgentFolderError(error) {
  return error?.code === "ENOENT" || error?.code === "ENOTDIR";
}

export function readAgentFolderAvailability(folder, fs = { realpathSync, statSync }) {
  if (!folder) return { available: false, reason: "agent_folder_missing" };
  try {
    const canonicalFolder = fs.realpathSync(folder);
    if (!fs.statSync(canonicalFolder).isDirectory()) {
      return { available: false, reason: "agent_folder_missing" };
    }
    return { available: true, canonicalFolder, reason: null };
  } catch (error) {
    return {
      available: false,
      reason: isMissingAgentFolderError(error)
        ? "agent_folder_missing"
        : "agent_folder_unreadable",
      error,
    };
  }
}

export function requireAgentFolder(folder) {
  const availability = readAgentFolderAvailability(folder);
  if (availability.available) return availability.canonicalFolder;
  if (availability.reason === "agent_folder_missing") {
    throw Object.assign(new Error("AgentFolder is unavailable."), { code: "agent_folder_missing" });
  }
  throw availability.error;
}

export function agentFolderErrorResponse(error, folder = null) {
  const missing = error?.code === "agent_folder_missing" ||
    (isMissingAgentFolderError(error) && (!folder || readAgentFolderAvailability(folder).reason === "agent_folder_missing"));
  return missing
    ? { error: "AgentFolder is unavailable.", code: "agent_folder_missing" }
    : { error: error.message, code: error.code || "agent_folder_unreadable" };
}
