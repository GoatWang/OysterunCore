// P670: the Machine tab's Disk card. macOS uses the numbers Finder shows (Foundation resource values through JXA),
// Linux uses statfs like df; external disks are listed by rule; Oysterun's own data is a stat-only walk of the Host
// config folder, measured at most every 10 minutes and never awaited by the 2-second reply.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DARWIN_INTERNAL_VOLUME, DARWIN_VOLUME_JXA, DISK_REFRESH_MS, OYSTERUN_DATA_REFRESH_MS, createMachineSampler,
  linuxVolumeRow, measureFolderBytes, parseDarwinExternalMounts, parseDarwinVolumes, parseLinuxExternalMounts,
} from "./machine-stats.mjs";

const DARWIN_MOUNT = `/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)
devfs on /dev (devfs, local, nobrowse)
/dev/disk3s6 on /System/Volumes/VM (apfs, local, noexec, journaled, noatime, nobrowse)
/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse, protect, root data)
map auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)
/dev/disk5s1 on /Volumes/ExternalDisk (apfs, local, nodev, nosuid, journaled, noowners)
/dev/disk7s2 on /Volumes/RecoveryDisk (apfs, local, nodev, nosuid, journaled, noowners)
/dev/disk9s1 on /Library/Developer/CoreSimulator/Volumes/iOS_23A343 (apfs, local, nodev, nosuid, read-only, journaled, noowners, nobrowse)
/dev/disk11s1 on /Volumes/AppImage 1.0 (hfs, local, nodev, nosuid, read-only, noowners, quarantine, mounted by me)
//guest@nas/share on /Volumes/share (smbfs, nodev, nosuid, mounted by me)`;

test("macOS external disks: local, browsable, writable volumes under /Volumes only", () => {
  assert.deepEqual(parseDarwinExternalMounts(DARWIN_MOUNT), ["/Volumes/ExternalDisk", "/Volumes/RecoveryDisk"]);
});

test("Linux external disks: writable block devices outside the system mounts", () => {
  const mounts = `/dev/vda1 / ext4 rw,relatime 0 0
/dev/vda15 /boot/efi vfat rw,relatime 0 0
/dev/loop0 /snap/core/1 squashfs ro,nodev 0 0
tmpfs /run tmpfs rw,nosuid 0 0
overlay /var/lib/docker/x overlay rw 0 0
/dev/sda1 /mnt/data\\040disk ext4 rw,relatime 0 0
/dev/sdb1 /mnt/backup ext4 ro,relatime 0 0`;
  assert.deepEqual(parseLinuxExternalMounts(mounts), ["/mnt/data disk"]);
});

test("Linux numbers follow df: used = blocks - bfree, available = bavail", () => {
  const row = linuxVolumeRow("/", { bsize: 4096, blocks: 1000, bfree: 300, bavail: 250 });
  assert.deepEqual(row, { path: "/", name: "System disk", total: 4096000, used: 700 * 4096, available: 250 * 4096 });
  assert.throws(() => linuxVolumeRow("/", { bsize: 4096, blocks: 0, bfree: 0, bavail: 0 }), /disk capacity unavailable/);
});

test("macOS values come from the Foundation answer, with no fallback to statfs", () => {
  const json = JSON.stringify({ [DARWIN_INTERNAL_VOLUME]: { total: 1000, available: 400, name: "Macintosh HD" }, "/Volumes/ExternalDisk": { total: 500, available: 450, name: "ExternalDisk" } });
  assert.deepEqual(parseDarwinVolumes(json, [DARWIN_INTERNAL_VOLUME, "/Volumes/ExternalDisk"]), [
    { path: DARWIN_INTERNAL_VOLUME, name: "Macintosh HD", total: 1000, used: 600, available: 400 },
    { path: "/Volumes/ExternalDisk", name: "ExternalDisk", total: 500, used: 50, available: 450 },
  ]);
  assert.throws(() => parseDarwinVolumes(JSON.stringify({ [DARWIN_INTERNAL_VOLUME]: {} }), [DARWIN_INTERNAL_VOLUME]), /disk capacity unavailable/);
  // P725: Time Machine external disks report 0 for important usage; their
  // plain available capacity is the real free space (df 1.5 TiB). The internal disk keeps the important-usage value
  // (includes purgeable space, as Finder shows), which is larger than its plain value.
  const tm = "/Volumes/BackupDrive 1";
  const real = JSON.stringify({
    [DARWIN_INTERNAL_VOLUME]: { total: 994662584320, available: 413171212736, plain: 203000000000, name: "Macintosh HD" },
    [tm]: { total: 2048198492160, available: 0, plain: 1703613816832, name: "BackupDrive" },
  });
  assert.deepEqual(parseDarwinVolumes(real, [DARWIN_INTERNAL_VOLUME, tm]), [
    { path: DARWIN_INTERNAL_VOLUME, name: "Macintosh HD", total: 994662584320, used: 994662584320 - 413171212736, available: 413171212736 },
    { path: tm, name: "BackupDrive", total: 2048198492160, used: 2048198492160 - 1703613816832, available: 1703613816832 },
  ]);
  // A missing plain value keeps the important-usage value; an important-usage value is still required.
  assert.equal(parseDarwinVolumes(JSON.stringify({ [tm]: { total: 100, available: 30 } }), [tm])[0].available, 30);
  assert.throws(() => parseDarwinVolumes(JSON.stringify({ [tm]: { total: 100, plain: 30 } }), [tm]), /disk capacity unavailable/);
  assert.match(DARWIN_VOLUME_JXA, /NSURLVolumeAvailableCapacityKey/);
});

const fakeOs = { cpus: () => [{ model: "x", times: { user: 1, nice: 0, sys: 1, idle: 1, irq: 0 } }], uptime: () => 1, loadavg: () => [0, 0, 0], type: () => "Linux", totalmem: () => 1 };

test("disks are read once per 60 s; Oysterun data is measured in the background, once at a time, every 10 minutes", async () => {
  let now = 0, statfsCalls = 0, walks = 0, finishWalk;
  const sampler = createMachineSampler({
    platform: "linux", osModule: fakeOs, now: () => now,
    readText: async (path) => (path === "/proc/self/mounts" ? "/dev/vda1 / ext4 rw 0 0\n" : path === "/proc/meminfo" ? "MemTotal: 1 kB\nMemFree: 1 kB\nMemAvailable: 1 kB\nCached: 0 kB\nBuffers: 0 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n" : ""),
    listDir: async () => [],
    statfsFn: async () => { statfsCalls += 1; return { bsize: 1, blocks: 100, bfree: 5, bavail: 5 }; },
    oysterunDataPath: "/host-config",
    measureFolder: () => { walks += 1; return new Promise((resolve) => { finishWalk = () => resolve({ bytes: 42 }); }); },
  });
  const first = await sampler.read();
  assert.equal(first.disk.internal.available, 5);
  assert.deepEqual(first.disk.external, []);
  assert.deepEqual(first.disk.oysterun_data, { measuring: true }, "the reply does not wait for the walk");
  now += 2000;
  await sampler.read();
  assert.equal(statfsCalls, 1, "cached for 60 s");
  assert.equal(walks, 1, "one walk at a time");
  finishWalk();
  await new Promise((resolve) => setTimeout(resolve, 0));
  now += 2000;
  assert.equal((await sampler.read()).disk.oysterun_data.bytes, 42);
  now += DISK_REFRESH_MS;
  await sampler.read();
  assert.equal(statfsCalls, 2, "read again after 60 s");
  assert.equal(walks, 1, "the walk waits 10 minutes");
  now += OYSTERUN_DATA_REFRESH_MS;
  await sampler.read();
  assert.equal(walks, 2);
});

test("an external disk that is unplugged disappears at the next 60-second read (macOS path, simulated)", async () => {
  let now = 0;
  let mount = DARWIN_MOUNT;
  const exec = async (file, args) => {
    if (file === "/sbin/mount") return mount;
    if (file === "/usr/bin/osascript") {
      const paths = args.slice(4);
      return JSON.stringify(Object.fromEntries(paths.map((path) => [path, { total: 1000, available: 400, name: path.split("/").pop() }])));
    }
    if (file === "vm_stat") throw new Error("not needed");
    return "";
  };
  const sampler = createMachineSampler({ platform: "darwin", osModule: fakeOs, now: () => now, exec });
  assert.deepEqual((await sampler.read()).disk.external.map((v) => v.path), ["/Volumes/ExternalDisk", "/Volumes/RecoveryDisk"]);
  mount = DARWIN_MOUNT.split("\n").filter((line) => !line.includes("/Volumes/ExternalDisk")).join("\n");
  now += 2000;
  assert.equal((await sampler.read()).disk.external.length, 2, "still the cached read within 60 s");
  now += DISK_REFRESH_MS;
  assert.deepEqual((await sampler.read()).disk.external.map((v) => v.path), ["/Volumes/RecoveryDisk"], "gone after unplugging");
  mount = DARWIN_MOUNT;
  now += DISK_REFRESH_MS;
  assert.equal((await sampler.read()).disk.external.length, 3 - 1, "back when plugged in again");
});

test("Linux near-full volume: the numbers the card's 10% rule uses", () => {
  // A 100 GiB root with 6 GiB available (bavail), as `fallocate` would leave it.
  const gib = 1024 ** 3;
  const row = linuxVolumeRow("/", { bsize: 4096, blocks: (100 * gib) / 4096, bfree: (8 * gib) / 4096, bavail: (6 * gib) / 4096 });
  assert.equal(row.available, 6 * gib);
  assert.ok(row.available < row.total * 0.1, "below 10% free");
  assert.equal(row.used, 92 * gib, "df Used = blocks - bfree");
});

test("a disk read failure shows on the card instead of other numbers", async () => {
  const sampler = createMachineSampler({ platform: "linux", osModule: fakeOs, readText: async () => "", listDir: async () => [],
    statfsFn: async () => { throw new Error("statfs failed"); } });
  assert.deepEqual((await sampler.read()).disk, { error: "statfs failed" });
});

test("the Oysterun data walk matches du -sk", async () => {
  const root = mkdtempSync(join(tmpdir(), "p670-walk-"));
  try {
    mkdirSync(join(root, "logs", "old"), { recursive: true });
    writeFileSync(join(root, "logs", "host.log"), "x".repeat(100_000));
    writeFileSync(join(root, "logs", "old", "a.log"), "y".repeat(5_000));
    writeFileSync(join(root, "config.json"), "{}");
    const { bytes, files } = await measureFolderBytes(root);
    const du = await new Promise((resolve, reject) => execFile("du", ["-sk", root], (e, out) => (e ? reject(e) : resolve(Number(out.split(/\s+/)[0]) * 1024))));
    assert.equal(bytes, du);
    assert.equal(files, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("macOS: the real Foundation read gives the startup disk's capacity", { skip: process.platform !== "darwin" }, async () => {
  const out = await new Promise((resolve, reject) => execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", DARWIN_VOLUME_JXA, DARWIN_INTERNAL_VOLUME], { timeout: 5000 }, (e, o) => (e ? reject(e) : resolve(o))));
  const [row] = parseDarwinVolumes(out, [DARWIN_INTERNAL_VOLUME]);
  assert.ok(row.total > 10 * 1024 ** 3 && row.available > 0 && row.used > 0, JSON.stringify(row));
});
