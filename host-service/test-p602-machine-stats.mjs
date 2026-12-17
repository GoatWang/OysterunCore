// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  annotateProcesses,
  cpuFromTimes,
  createMachineSampler,
  orderProcesses,
  parseDarwinMemory,
  parseDarwinPs,
  parseDarwinSwap,
  parseLinuxMeminfo,
  parseLinuxStat,
} from "./machine-stats.mjs";

const serverSource = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
const GB = 1024 ** 3;

const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                5000.
Pages active:                            300000.
Pages inactive:                          290000.
Pages speculative:                         2000.
Pages throttled:                              0.
Pages wired down:                        120000.
Pages purgeable:                          10000.
"Translation faults":                 999999999.
Pages copy-on-write:                   12345678.
Pages zero filled:                    123456789.
Pages reactivated:                      1234567.
Pages purged:                            123456.
File-backed pages:                       250000.
Anonymous pages:                         340000.
Pages stored in compressor:              400000.
Pages occupied by compressor:            100000.
`;

const MEMINFO = `MemTotal:        8000000 kB
MemFree:          500000 kB
MemAvailable:    3000000 kB
Buffers:          100000 kB
Cached:          2000000 kB
SwapCached:            0 kB
SReclaimable:     200000 kB
SwapTotal:       2000000 kB
SwapFree:        1500000 kB
`;

const times = (user, sys, idle) => ({ model: "Test CPU", times: { user, nice: 0, sys, idle, irq: 0 } });

test("CPU: per-core percentages come from two reads; the first read has none", () => {
  assert.equal(cpuFromTimes(null, [times(0, 0, 0)]), null);
  const cpu = cpuFromTimes([times(100, 50, 850), times(0, 0, 1000)], [times(160, 70, 870), times(50, 0, 1050)]);
  assert.deepEqual(cpu.cores, [{ user_percent: 60, system_percent: 20 }, { user_percent: 50, system_percent: 0 }]);
  assert.equal(cpu.total_percent, 65);
});

test("macOS memory follows Activity Monitor (not os.freemem) and swap is parsed", () => {
  const page = 16384;
  const memory = parseDarwinMemory(VM_STAT, String(16 * GB));
  assert.equal(memory.total, 16 * GB);
  assert.equal(memory.app, (340000 - 10000) * page);
  assert.equal(memory.wired, 120000 * page);
  assert.equal(memory.compressed, 100000 * page);
  assert.equal(memory.used, memory.app + memory.wired + memory.compressed);
  assert.equal(memory.cache, 250000 * page);
  assert.equal(memory.free, 5000 * page);
  assert.equal(memory.available, (5000 + 290000 + 2000 + 10000) * page);
  assert.ok(memory.available > memory.free * 10, "available is far more than completely free pages");
  assert.deepEqual(parseDarwinSwap("total = 5120.00M  used = 4403.25M  free = 716.75M  (encrypted)"), {
    total: 5120 * 1024 ** 2, used: Math.round(4403.25 * 1024 ** 2),
  });
  assert.throws(() => parseDarwinMemory("garbage", "1"), /page size missing/);
});

test("Linux /proc fixtures: meminfo, swap, stat parsing and CPU% from two reads", async () => {
  const { memory, swap } = parseLinuxMeminfo(MEMINFO);
  assert.deepEqual(memory, {
    total: 8000000 * 1024, used: 5000000 * 1024, app: null, wired: null, compressed: null,
    cache: 2300000 * 1024, free: 500000 * 1024, available: 3000000 * 1024,
  });
  assert.deepEqual(swap, { total: 2000000 * 1024, used: 500000 * 1024 });
  assert.throws(() => parseLinuxMeminfo("MemTotal: 1 kB\n"), /MemFree/);
  // A program name with spaces and parentheses stays whole.
  const stat = parseLinuxStat("4242 (my (odd) prog) S 1 4242 4242 0 -1 4194304 100 0 0 0 250 50 0 0 20 0 1 0 100 12345678 2048 18446744073709551615");
  assert.deepEqual(stat, { pid: 4242, name: "my (odd) prog", ppid: 1, ticks: 300, rss_bytes: 2048 * 4096 });

  // A sampler over a fake /proc: the second read gives CPU% from the tick difference.
  let clock = 1_000_000;
  let ticks = { 1: 100, 77: 0 };
  const files = () => ({
    "/proc/meminfo": MEMINFO,
    "/proc/1/stat": `1 (systemd) S 0 1 1 0 -1 0 0 0 0 0 ${ticks[1]} 0 0 0 20 0 1 0 1 1 100 0`,
    "/proc/77/stat": `77 (node) S 1 77 77 0 -1 0 0 0 0 0 ${ticks[77]} 0 0 0 20 0 1 0 1 1 5000 0`,
  });
  const sampler = createMachineSampler({
    platform: "linux", hostPid: 77, now: () => clock,
    listDir: async () => ["1", "77", "self", "meminfo"],
    readText: async (path) => { const text = files()[path]; if (text === undefined) throw new Error("ENOENT"); return text; },
    osModule: { cpus: () => [times(clock / 1000, 0, 0)], uptime: () => 3600, loadavg: () => [0.5, 0.25, 0.125], type: () => "Linux", totalmem: () => 8000000 * 1024 },
  });
  const first = await sampler.read();
  assert.equal(first.cpu, null, "first read: Measuring");
  assert.equal(first.processes.rows.find((row) => row.pid === 77).cpu_percent, null);
  clock += 2000;
  ticks = { 1: 110, 77: 100 };
  const second = await sampler.read();
  assert.equal(second.platform, "linux");
  assert.equal(second.memory.available, 3000000 * 1024);
  const node = second.processes.rows.find((row) => row.pid === 77);
  assert.equal(node.cpu_percent, 50, "100 ticks over 2 s at 100 Hz = half a core");
  assert.equal(node.oysterun.kind, "host");
  assert.equal(second.processes.rows.find((row) => row.pid === 1).cpu_percent, 5);
});

test("processes: Host, Session and the Session's tools are marked; tools stay under their Session", () => {
  const rows = parseDarwinPs([
    "    1     0   0.1   1000 /sbin/launchd",
    "  100     1   2.0  90000 /usr/local/bin/node",
    "  200   100  30.0 300000 /Users/x/.local/bin/claude",
    "  201   200  50.0  20000 /bin/zsh",
    "  300   100   1.0  10000 /opt/frpc",
    "  400     1  40.0 500000 /Applications/Safari.app/Contents/MacOS/Safari",
  ].join("\n"));
  assert.deepEqual(rows[2], { pid: 200, ppid: 100, cpu_percent: 30, rss_bytes: 300000 * 1024, name: "claude" });
  const annotated = annotateProcesses(rows, { hostPid: 100, sessions: [{ session_id: "s1", session_name: "Daily", provider: "claude", pid: 200 }] });
  const kind = (pid) => annotated.find((row) => row.pid === pid).oysterun?.kind || null;
  assert.deepEqual([1, 100, 200, 201, 300, 400].map(kind), [null, "host", "session", "session_tool", "host_child", null]);
  assert.equal(annotated.find((row) => row.pid === 201).oysterun.session_name, "Daily");
  const byCpu = orderProcesses(annotated, { sort: "cpu", limit: 0 }).map((row) => row.pid);
  assert.deepEqual(byCpu, [400, 200, 201, 100, 300, 1], "zsh (50%) stays under its Session instead of sorting first");
  assert.deepEqual(orderProcesses(annotated, { sort: "memory", limit: 3 }).map((row) => row.pid), [400, 200, 201]);
});

test("only the program name is returned, never the command line", () => {
  const [row] = parseDarwinPs("  9   1   0.0   10 /usr/bin/curl");
  assert.deepEqual(Object.keys(row).sort(), ["cpu_percent", "name", "pid", "ppid", "rss_bytes"]);
  const source = readFileSync(new URL("./machine-stats.mjs", import.meta.url), "utf8");
  assert.match(source, /"pid=,ppid=,pcpu=,rss=,comm="/);
  assert.doesNotMatch(source, /\/cmdline|args=|command=/);
});

test("partial failure: memory still reads when ps times out; unsupported OS reports the OS name", async () => {
  const osModule = { cpus: () => [times(1, 1, 1)], uptime: () => 10, loadavg: () => [1, 1, 1], type: () => "Darwin", totalmem: () => 16 * GB };
  const sampler = createMachineSampler({
    platform: "darwin", osModule,
    exec: async (file, args) => {
      if (file === "ps") throw Object.assign(new Error("timed out"), { code: "timeout" });
      if (file === "vm_stat") return VM_STAT;
      return args[1] === "hw.memsize" ? String(16 * GB) : "total = 0.00M  used = 0.00M  free = 0.00M";
    },
  });
  const result = await sampler.read();
  assert.equal(result.memory.total, 16 * GB);
  assert.deepEqual(result.swap, { total: 0, used: 0 });
  assert.deepEqual(result.processes, { error: "timeout" });
  const windows = await createMachineSampler({ platform: "win32", osModule }).read();
  assert.deepEqual(windows.memory, { error: "unsupported_platform:win32" });
});

test("one shared reader: requests within 2 s reuse the same sample", async () => {
  let clock = 0;
  let reads = 0;
  const sampler = createMachineSampler({
    platform: "linux", now: () => clock,
    listDir: async () => { reads += 1; return []; },
    readText: async () => MEMINFO,
    osModule: { cpus: () => [times(1, 1, 1)], uptime: () => 1, loadavg: () => [0, 0, 0], type: () => "Linux", totalmem: () => 1 },
  });
  await Promise.all([sampler.read(), sampler.read()]);
  clock += 500;
  await sampler.read();
  assert.equal(reads, 1);
  clock += 2000;
  await sampler.read();
  assert.equal(reads, 2);
});

test("route: GET /usage/machine is Host-owner only and validates sort/limit", () => {
  const start = serverSource.indexOf('path === "/usage/machine"');
  assert.ok(start > 0);
  const block = serverSource.slice(start, start + 900);
  assert.match(block, /if \(!requireDashboardMode\(claims, res\)\) return;/);
  assert.match(block, /\["cpu", "memory"\]/);
  assert.doesNotMatch(block, /requireDashboardOrRuntimeCapability/);
});
