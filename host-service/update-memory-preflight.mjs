import { readFileSync } from "node:fs";

export const OYSTERUN_UPDATE_MIN_AVAILABLE_MEMORY_BYTES = 1024 * 1024 * 1024;
export const OYSTERUN_SETUP_MIN_COMBINED_MEMORY_BYTES = 2 * 1024 * 1024 * 1024;
export const OYSTERUN_UPDATE_MEMORY_HELP_URL =
  "https://oysterun.com/getting-started/en/index.html#add-linux-swap";

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

function finiteBytesFromKiB(value) {
  const normalized = Number(value);
  return Number.isFinite(normalized) && normalized >= 0
    ? Math.floor(normalized * 1024)
    : null;
}

export function parseLinuxMemoryInfo(text) {
  const fields = new Map();
  for (const line of String(text || "").split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z_()]+):\s+(\d+)\s+kB\s*$/u);
    if (match) fields.set(match[1], finiteBytesFromKiB(match[2]));
  }
  const memoryTotalBytes = fields.get("MemTotal");
  const memoryAvailableBytes = fields.get("MemAvailable");
  const swapTotalBytes = fields.get("SwapTotal");
  const swapFreeBytes = fields.get("SwapFree");
  if (
    [memoryTotalBytes, memoryAvailableBytes, swapTotalBytes, swapFreeBytes].some(
      (value) => value === null || value === undefined
    )
  ) {
    throw new Error("Linux memory information is incomplete");
  }
  return {
    memoryTotalBytes,
    memoryAvailableBytes,
    swapTotalBytes,
    swapFreeBytes,
    updateAvailableBytes: memoryAvailableBytes + swapFreeBytes,
    setupCombinedBytes: memoryTotalBytes + swapTotalBytes,
  };
}

export function readLinuxMemoryInfo({
  platform = process.platform,
  readFile = readFileSync,
} = {}) {
  if (platform !== "linux") return null;
  try {
    return parseLinuxMemoryInfo(readFile("/proc/meminfo", "utf8"));
  } catch {
    return null;
  }
}

function formatMiB(bytes) {
  return Math.floor(Number(bytes) / MIB);
}

function formatGiB(bytes) {
  const value = Number(bytes) / GIB;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export function formatInsufficientUpdateMemoryMessage({
  memoryAvailableBytes,
  swapFreeBytes,
  requiredBytes = OYSTERUN_UPDATE_MIN_AVAILABLE_MEMORY_BYTES,
}) {
  return (
    "This machine does not have enough free memory to update Oysterun safely. " +
    `Available: ${formatMiB(memoryAvailableBytes)} MiB memory + ${formatMiB(swapFreeBytes)} MiB swap. ` +
    `Needed: about ${formatGiB(requiredBytes)} GiB. ` +
    "Add at least 2 GiB of swap, or use a machine with 2 GB or more memory, then try again."
  );
}

export function assertSufficientLinuxUpdateMemory({
  requiredBytes = OYSTERUN_UPDATE_MIN_AVAILABLE_MEMORY_BYTES,
  readMemoryInfo = readLinuxMemoryInfo,
} = {}) {
  const memory = readMemoryInfo();
  if (!memory) {
    return { status: "not_checked", reason: "linux_memory_info_unavailable" };
  }
  if (memory.updateAvailableBytes < requiredBytes) {
    const error = new Error(
      formatInsufficientUpdateMemoryMessage({
        memoryAvailableBytes: memory.memoryAvailableBytes,
        swapFreeBytes: memory.swapFreeBytes,
        requiredBytes,
      })
    );
    error.code = "OYSTERUN_UPDATE_INSUFFICIENT_MEMORY";
    error.availableMemoryBytes = memory.memoryAvailableBytes;
    error.availableSwapBytes = memory.swapFreeBytes;
    error.requiredBytes = requiredBytes;
    error.helpUrl = OYSTERUN_UPDATE_MEMORY_HELP_URL;
    throw error;
  }
  return {
    status: "passed",
    availableMemoryBytes: memory.memoryAvailableBytes,
    availableSwapBytes: memory.swapFreeBytes,
    availableBytes: memory.updateAvailableBytes,
    requiredBytes,
  };
}

export function buildLinuxSetupMemoryWarning({
  minimumCombinedBytes = OYSTERUN_SETUP_MIN_COMBINED_MEMORY_BYTES,
  readMemoryInfo = readLinuxMemoryInfo,
} = {}) {
  const memory = readMemoryInfo();
  if (!memory || memory.setupCombinedBytes >= minimumCombinedBytes) return null;
  return (
    `This machine has ${formatGiB(memory.setupCombinedBytes)} GiB of memory plus swap. ` +
    "Oysterun updates need 2 GB of memory, or 1 GB plus 2 GiB of swap. " +
    "Updates will be refused until you add swap."
  );
}
