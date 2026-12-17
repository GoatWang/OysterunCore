// P602 (Owner 2026-11-17, design post usage-machine-tab-design-20261117): the
// Usage page's Machine tab. One read of this Host machine's CPU, memory, swap
// and processes, like htop. Read only; no root needed. macOS reads vm_stat,
// sysctl and ps; Linux reads /proc. CPU percentages are the difference between
// two reads. Process rows show the program name only, never the command line.
import { execFile } from "node:child_process";
import { lstat, readdir, readFile, statfs } from "node:fs/promises";
import { join } from "node:path";
import os from "node:os";

export const MACHINE_SAMPLE_INTERVAL_MS = 2000;
const COMMAND_TIMEOUT_MS = 3000;
const LINUX_CLOCK_TICKS = 100;
const LINUX_PAGE_SIZE = 4096;

function run(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { encoding: "utf8", timeout: COMMAND_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      if (error) reject(Object.assign(error, { code: error.killed ? "timeout" : error.code }));
      else resolve(stdout);
    });
  });
}

const round1 = (value) => Math.round(value * 10) / 10;

// ---- CPU (both platforms: os.cpus() per-core user/sys/idle times) ----
export function cpuFromTimes(previous, current) {
  if (!previous || previous.length !== current.length) return null;
  const cores = current.map((core, index) => {
    const before = previous[index].times;
    const after = core.times;
    const delta = (key) => Math.max(0, after[key] - before[key]);
    const total = ["user", "nice", "sys", "idle", "irq"].reduce((sum, key) => sum + delta(key), 0);
    if (!total) return { user_percent: 0, system_percent: 0 };
    return {
      user_percent: round1(((delta("user") + delta("nice")) / total) * 100),
      system_percent: round1(((delta("sys") + delta("irq")) / total) * 100),
    };
  });
  const total = cores.reduce((sum, core) => sum + core.user_percent + core.system_percent, 0) / cores.length;
  return { total_percent: round1(total), cores };
}

// ---- Memory ----
// macOS: like Activity Monitor. Used = App + Wired + Compressed; os.freemem()
// counts only completely free pages and would look almost full.
export function parseDarwinMemory(vmStat, memsize) {
  const pageSize = Number(/page size of (\d+) bytes/.exec(vmStat)?.[1]);
  if (!pageSize) throw new Error("vm_stat page size missing");
  const pages = (label) => {
    const match = new RegExp(`^${label}:\\s+(\\d+)\\.`, "m").exec(vmStat);
    if (!match) throw new Error(`vm_stat field missing: ${label}`);
    return Number(match[1]) * pageSize;
  };
  const total = Number(String(memsize).trim());
  if (!total) throw new Error("hw.memsize missing");
  const anonymous = pages("Anonymous pages");
  const purgeable = pages("Pages purgeable");
  const app = Math.max(0, anonymous - purgeable);
  const wired = pages("Pages wired down");
  const compressed = pages("Pages occupied by compressor");
  const cache = pages("File-backed pages");
  const free = pages("Pages free");
  const available = free + pages("Pages inactive") + pages("Pages speculative") + purgeable;
  return { total, used: app + wired + compressed, app, wired, compressed, cache, free, available: Math.min(total, available) };
}

export function parseDarwinSwap(text) {
  const value = (label) => {
    const match = new RegExp(`${label} = ([\\d.]+)([KMG])`).exec(text);
    if (!match) throw new Error(`vm.swapusage field missing: ${label}`);
    return Math.round(Number(match[1]) * { K: 1024, M: 1024 ** 2, G: 1024 ** 3 }[match[2]]);
  };
  return { total: value("total"), used: value("used") };
}

export function parseLinuxMeminfo(text) {
  const kb = (label, { optional = false } = {}) => {
    const match = new RegExp(`^${label}:\\s+(\\d+) kB`, "m").exec(text);
    if (!match) {
      if (optional) return 0;
      throw new Error(`/proc/meminfo field missing: ${label}`);
    }
    return Number(match[1]) * 1024;
  };
  const total = kb("MemTotal");
  const free = kb("MemFree");
  const available = kb("MemAvailable");
  const cache = kb("Cached") + kb("Buffers") + kb("SReclaimable", { optional: true });
  // Linux has no compressed memory segment.
  return {
    memory: { total, used: Math.max(0, total - available), app: null, wired: null, compressed: null, cache, free, available },
    swap: { total: kb("SwapTotal"), used: Math.max(0, kb("SwapTotal") - kb("SwapFree")) },
  };
}

// ---- Processes ----
export function parseDarwinPs(text) {
  const rows = [];
  for (const line of text.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const command = match[5].trim();
    rows.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      cpu_percent: Number(match[3]),
      rss_bytes: Number(match[4]) * 1024,
      // `comm` is the executable path on macOS; show the program name only.
      name: command.split("/").pop(),
    });
  }
  return rows;
}

// /proc/<pid>/stat: "pid (comm) state ppid ... utime(14) stime(15) ... rss(24)".
export function parseLinuxStat(text) {
  const open = text.indexOf("(");
  const close = text.lastIndexOf(")");
  if (open < 0 || close < open) return null;
  const fields = text.slice(close + 2).trim().split(/\s+/);
  return {
    pid: Number(text.slice(0, open).trim()),
    name: text.slice(open + 1, close),
    ppid: Number(fields[1]),
    ticks: Number(fields[11]) + Number(fields[12]),
    rss_bytes: Number(fields[21]) * LINUX_PAGE_SIZE,
  };
}

export function linuxProcessRows(previous, current, elapsedMs) {
  const seconds = elapsedMs / 1000;
  return current.map((row) => {
    const before = previous?.get(row.pid);
    const cpu = before && seconds > 0 ? ((row.ticks - before.ticks) / LINUX_CLOCK_TICKS / seconds) * 100 : null;
    return { pid: row.pid, ppid: row.ppid, name: row.name, rss_bytes: row.rss_bytes, cpu_percent: cpu === null ? null : round1(Math.max(0, cpu)) };
  });
}

// Marks the Host, each Session's AI process and the programs it started.
const failedDisk = (value) => Boolean(value && typeof value === "object" && "error" in value);

export function annotateProcesses(rows, { hostPid, sessions }) {
  const children = new Map();
  for (const row of rows) {
    if (!children.has(row.ppid)) children.set(row.ppid, []);
    children.get(row.ppid).push(row.pid);
  }
  const marks = new Map();
  const descend = (root, mark) => {
    const stack = [...(children.get(root) || [])];
    while (stack.length) {
      const pid = stack.pop();
      if (marks.has(pid)) continue;
      marks.set(pid, mark);
      stack.push(...(children.get(pid) || []));
    }
  };
  for (const session of sessions) {
    if (!Number.isInteger(session.pid)) continue;
    const identity = { session_id: session.session_id, session_name: session.session_name, provider: session.provider };
    marks.set(session.pid, { kind: "session", ...identity });
    descend(session.pid, { kind: "session_tool", ...identity });
  }
  marks.set(hostPid, { kind: "host", session_id: null, session_name: null, provider: null });
  descend(hostPid, { kind: "host_child", session_id: null, session_name: null, provider: null });
  return rows.map((row) => ({ ...row, oysterun: marks.get(row.pid) || null }));
}

// Sorted by CPU or memory; a Session's tools always stay right below it.
export function orderProcesses(rows, { sort, limit }) {
  const key = sort === "memory" ? (row) => row.rss_bytes : (row) => row.cpu_percent ?? -1;
  const byKey = (a, b) => key(b) - key(a) || a.pid - b.pid;
  const tools = new Map();
  const top = [];
  for (const row of rows) {
    if (row.oysterun?.kind === "session_tool") {
      const list = tools.get(row.oysterun.session_id) || [];
      list.push(row);
      tools.set(row.oysterun.session_id, list);
      continue;
    }
    top.push(row);
  }
  const sessionIds = new Set(top.filter((row) => row.oysterun?.kind === "session").map((row) => row.oysterun.session_id));
  // Tools whose Session process is gone are listed on their own.
  for (const [sessionId, list] of tools) if (!sessionIds.has(sessionId)) { top.push(...list); tools.delete(sessionId); }
  const ordered = [];
  for (const row of top.sort(byKey)) {
    ordered.push(row);
    if (row.oysterun?.kind === "session") ordered.push(...(tools.get(row.oysterun.session_id) || []).sort(byKey));
  }
  return Number.isInteger(limit) && limit > 0 ? ordered.slice(0, limit) : ordered;
}

// ---- Disk (P670, Owner 2026-11-24 "照設計") ----
export const DISK_REFRESH_MS = 60_000;
export const OYSTERUN_DATA_REFRESH_MS = 10 * 60_000;
export const DARWIN_INTERNAL_VOLUME = "/System/Volumes/Data";
// macOS: the numbers Finder and System Settings show (free space includes purgeable space). statfs and df on the
// sealed system volume do not; Foundation's resource values do, and reading them needs no permission prompt.
// P725: a Time Machine backup disk reports 0 for the important-usage key; its plain available capacity is the real
// free space, so the larger of the two is shown.
export const DARWIN_VOLUME_JXA = `function run(argv){ObjC.import('Foundation');var out={};argv.forEach(function(p){var u=$.NSURL.fileURLWithPath(p);var get=function(k){var v=Ref();u.getResourceValueForKeyError(v,$(k),Ref());return ObjC.deepUnwrap(v[0]);};out[p]={total:get('NSURLVolumeTotalCapacityKey'),available:get('NSURLVolumeAvailableCapacityForImportantUsageKey'),plain:get('NSURLVolumeAvailableCapacityKey'),name:get('NSURLVolumeLocalizedNameKey')};});return JSON.stringify(out);}`;

// External disks on macOS: local, browsable, writable volumes under /Volumes. System volumes (nobrowse), Simulator
// and installer images (read-only, nobrowse) and network shares (not local) are left out.
export function parseDarwinExternalMounts(text) {
  const mounts = [];
  for (const line of String(text).split("\n")) {
    const match = /^(\S+) on (.+) \(([^)]*)\)$/.exec(line.trim());
    if (!match) continue;
    const [, device, mountPoint, flags] = match;
    const options = flags.split(",").map((option) => option.trim());
    if (!mountPoint.startsWith("/Volumes/")) continue;
    if (!options.includes("local") || options.includes("nobrowse") || options.includes("read-only")) continue;
    if (!device.startsWith("/dev/")) continue;
    mounts.push(mountPoint);
  }
  return mounts;
}

// External disks on Linux: block devices (not loop images), not squashfs/overlay/tmpfs, writable, and not the
// system mounts. /proc/self/mounts escapes spaces as \040.
const LINUX_SYSTEM_MOUNTS = new Set(["/", "/boot", "/boot/efi"]);
const LINUX_SKIPPED_TYPES = new Set(["squashfs", "overlay", "tmpfs"]);
export function parseLinuxExternalMounts(text) {
  const mounts = [];
  for (const line of String(text).split("\n")) {
    const [device, rawMountPoint, type, rawOptions] = line.trim().split(/\s+/);
    if (!device || !rawMountPoint) continue;
    const mountPoint = rawMountPoint.replace(/\\([0-7]{3})/g, (_, code) => String.fromCharCode(parseInt(code, 8)));
    const options = String(rawOptions || "").split(",");
    if (!device.startsWith("/dev/") || device.startsWith("/dev/loop")) continue;
    if (LINUX_SKIPPED_TYPES.has(type) || options.includes("ro") || LINUX_SYSTEM_MOUNTS.has(mountPoint)) continue;
    if (!mounts.includes(mountPoint)) mounts.push(mountPoint);
  }
  return mounts;
}

function volumeRow(path, { total, available, plain, name }) {
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(available) || available < 0) {
    throw new Error(`disk capacity unavailable: ${path}`);
  }
  const free = Math.min(total, Number.isFinite(plain) && plain > available ? plain : available);
  return { path, name: name || path.split("/").pop() || path, total, used: total - free, available: free };
}

export function parseDarwinVolumes(jsonText, paths) {
  const values = JSON.parse(jsonText);
  return paths.map((path) => volumeRow(path, values[path] || {}));
}

// statfs gives the numbers df prints: total = blocks, used = blocks - bfree, available = bavail.
export function linuxVolumeRow(path, stats) {
  const total = Number(stats.blocks) * Number(stats.bsize);
  const available = Number(stats.bavail) * Number(stats.bsize);
  const used = (Number(stats.blocks) - Number(stats.bfree)) * Number(stats.bsize);
  if (!Number.isFinite(total) || total <= 0) throw new Error(`disk capacity unavailable: ${path}`);
  return { path, name: path === "/" ? "System disk" : path.split("/").pop() || path, total, used, available };
}

// Oysterun's own data: the Host's config folder (logs, chat store, databases, cache). A stat-only walk that does not
// follow links, does not leave the disk and opens no file, so it never locks a database. Same total as `du -sk`.
export async function measureFolderBytes(root, { lstatFn = lstat, readdirFn = readdir } = {}) {
  const rootStats = await lstatFn(root);
  let bytes = rootStats.blocks * 512;
  let files = 0;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = await readdirFn(dir);
    } catch {
      continue; // a folder removed or unreadable during the walk
    }
    for (const name of entries) {
      const path = join(dir, name);
      let stats;
      try {
        stats = await lstatFn(path);
      } catch {
        continue; // a file removed during the walk
      }
      if (stats.dev !== rootStats.dev) continue;
      bytes += stats.blocks * 512;
      if (stats.isDirectory()) stack.push(path);
      else files += 1;
    }
  }
  return { bytes, files };
}

// One shared reader: requests within the interval reuse the same sample, so two
// open windows do not double the cost.
export function createMachineSampler({
  platform = process.platform,
  hostPid = process.pid,
  listSessions = () => [],
  exec = run,
  readText = (path) => readFile(path, "utf8"),
  listDir = (path) => readdir(path),
  osModule = os,
  now = () => Date.now(),
  statfsFn = statfs,
  measureFolder = measureFolderBytes,
  oysterunDataPath = null,
} = {}) {
  let previousCpu = null;
  let previousLinux = null;
  let cached = null;
  let diskCache = null;
  let oysterunData = null;
  let oysterunDataRun = null;

  // P670: disks change slowly; one read every 60 s, separate from the 2-second sample.
  async function readDisk() {
    if (platform === "darwin") {
      const external = parseDarwinExternalMounts(await exec("/sbin/mount", []));
      const paths = [DARWIN_INTERNAL_VOLUME, ...external];
      const [internal, ...rest] = parseDarwinVolumes(await exec("/usr/bin/osascript", ["-l", "JavaScript", "-e", DARWIN_VOLUME_JXA, ...paths]), paths);
      return { internal, external: rest };
    }
    const internal = linuxVolumeRow("/", await statfsFn("/"));
    const external = [];
    for (const path of parseLinuxExternalMounts(await readText("/proc/self/mounts"))) {
      external.push(linuxVolumeRow(path, await statfsFn(path)));
    }
    return { internal, external };
  }

  function disk() {
    if (!diskCache || now() - diskCache.at >= DISK_REFRESH_MS) {
      const at = now();
      diskCache = {
        at,
        promise: readDisk().then(
          (value) => ({ ...value, read_at: new Date(at).toISOString() }),
          (error) => ({ error: error?.code === "timeout" ? "timeout" : error?.message || "unavailable" })
        ),
      };
    }
    return diskCache.promise;
  }

  // Measured only while someone looks at the Machine tab, at most every 10 minutes, one walk at a time; the reply
  // never waits for it.
  function oysterunDataUsage() {
    if (!oysterunDataPath) return null;
    if (!oysterunDataRun && (!oysterunData || now() - oysterunData.at >= OYSTERUN_DATA_REFRESH_MS)) {
      const at = now();
      oysterunDataRun = measureFolder(oysterunDataPath)
        .then(({ bytes }) => { oysterunData = { at, value: { bytes, measured_at: new Date(at).toISOString() } }; })
        .catch((error) => { oysterunData = { at, value: { error: error?.message || "unavailable" } }; })
        .finally(() => { oysterunDataRun = null; });
    }
    return oysterunData ? oysterunData.value : { measuring: true };
  }

  async function readMemory() {
    if (platform === "darwin") {
      const [vmStat, memsize, swap] = await Promise.all([exec("vm_stat", []), exec("sysctl", ["-n", "hw.memsize"]), exec("sysctl", ["-n", "vm.swapusage"])]);
      return { memory: parseDarwinMemory(vmStat, memsize), swap: parseDarwinSwap(swap) };
    }
    return parseLinuxMeminfo(await readText("/proc/meminfo"));
  }

  async function readProcesses(sampledAt) {
    if (platform === "darwin") return parseDarwinPs(await exec("ps", ["-axo", "pid=,ppid=,pcpu=,rss=,comm="]));
    const pids = (await listDir("/proc")).filter((name) => /^\d+$/.test(name));
    const current = [];
    await Promise.all(pids.map(async (pid) => {
      try {
        const row = parseLinuxStat(await readText(`/proc/${pid}/stat`));
        if (row) current.push(row);
      } catch {
        // The process exited between the listing and the read.
      }
    }));
    const rows = linuxProcessRows(previousLinux?.rows, current, previousLinux ? sampledAt - previousLinux.at : 0);
    previousLinux = { at: sampledAt, rows: new Map(current.map((row) => [row.pid, row])) };
    return rows;
  }

  async function sample() {
    const sampledAt = now();
    if (platform !== "darwin" && platform !== "linux") {
      const error = `unsupported_platform:${platform}`;
      return { sampled_at: new Date(sampledAt).toISOString(), interval_ms: MACHINE_SAMPLE_INTERVAL_MS, platform, cpu: { error }, memory: { error }, swap: { error }, all_processes: { error } };
    }
    const cpus = osModule.cpus();
    const cpu = cpuFromTimes(previousCpu, cpus);
    previousCpu = cpus;
    const [memory, processes] = await Promise.allSettled([readMemory(), readProcesses(sampledAt)]);
    const reason = (result) => (result.reason?.code === "timeout" ? "timeout" : result.reason?.message || "unavailable");
    return {
      sampled_at: new Date(sampledAt).toISOString(),
      interval_ms: MACHINE_SAMPLE_INTERVAL_MS,
      platform,
      cpu_model: cpus[0]?.model || null,
      core_count: cpus.length,
      uptime_s: Math.round(osModule.uptime()),
      load: osModule.loadavg().map(round1),
      cpu,
      memory: memory.status === "fulfilled" ? memory.value.memory : { error: reason(memory) },
      swap: memory.status === "fulfilled" ? memory.value.swap : { error: reason(memory) },
      all_processes: processes.status === "fulfilled" ? annotateProcesses(processes.value, { hostPid, sessions: listSessions() }) : { error: reason(processes) },
    };
  }

  return {
    async read({ sort = "cpu", limit = 15 } = {}) {
      if (!cached || now() - cached.at >= MACHINE_SAMPLE_INTERVAL_MS - 100) {
        cached = { at: now(), promise: sample() };
      }
      const [{ all_processes: all, ...result }, diskValue] = await Promise.all([cached.promise, disk()]);
      const sessions = listSessions();
      return {
        ...result,
        disk: failedDisk(diskValue) ? diskValue : { ...diskValue, oysterun_data: oysterunDataUsage() },
        os_name: osModule.type(),
        total_memory: osModule.totalmem(),
        session_count: sessions.length,
        processes: Array.isArray(all)
          ? { total: all.length, sort, rows: orderProcesses(all, { sort, limit }) }
          : all,
      };
    },
  };
}
