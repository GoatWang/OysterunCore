import {
  closeSync,
  chmodSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  readSync,
  writeSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { createHash, randomUUID } from "node:crypto";

export function syncStorageDirectory(path) {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function writeAtomicTextFile(
  targetPath,
  contents,
  options = "utf8",
  { replace = renameSync, write, mode = 0o600, syncDirectory = true } = {}
) {
  const parent = dirname(targetPath);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const target = lstatSync(targetPath, { throwIfNoEntry: false });
  if (target && (!target.isFile() || target.isSymbolicLink()))
    throw new Error("Atomic destination must be a regular file");
  if (
    target &&
    ((process.getuid && target.uid !== process.getuid()) || target.nlink !== 1)
  )
    throw new Error("Atomic destination must have one invoking-user owner");
  const tempPath = `${targetPath}.tmp-${process.pid}-${randomUUID()}`;
  let fd;
  try {
    fd = openSync(
      tempPath,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600
    );
    if (write) {
      write(tempPath, contents, {
        ...(typeof options === "string" ? { encoding: options } : options),
        mode: 0o600,
      });
      if (lstatSync(tempPath).ino !== fstatSync(fd).ino)
        throw new Error("Atomic staging identity changed");
    } else writeFileSync(fd, contents, options);
    fchmodSync(fd, mode & 0o600);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    replace(tempPath, targetPath);
    rmSync(tempPath, { force: true });
    if (syncDirectory) syncStorageDirectory(parent);
  } catch (err) {
    if (fd !== undefined) closeSync(fd);
    rmSync(tempPath, { force: true });
    throw err;
  }
}

export function writeAtomicJsonFile(targetPath, value, options = {}) {
  const { space = 2, encoding = "utf8", replace } = options;
  writeAtomicTextFile(
    targetPath,
    `${JSON.stringify(value, null, space)}\n`,
    { encoding },
    { replace }
  );
}

// Bounded-memory copy for database groups and media. The staging file shares
// the destination filesystem and is private from its first open. A caller that
// passes syncDirectory=false syncs the destination directory before relying on it.
export function copyAtomicPrivateFile(
  sourcePath,
  targetPath,
  { mode = 0o600, syncDirectory = true } = {}
) {
  mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
  const existing = lstatSync(targetPath, { throwIfNoEntry: false });
  if (
    existing &&
    (!existing.isFile() ||
      existing.isSymbolicLink() ||
      existing.nlink !== 1 ||
      (process.getuid && existing.uid !== process.getuid()))
  )
    throw new Error(
      "Private copy destination must have one invoking-user owner"
    );
  const temporary = `${targetPath}.tmp-${process.pid}-${randomUUID()}`;
  let source, target;
  const hash = createHash("sha256");
  let bytes = 0;
  try {
    source = openSync(sourcePath, constants.O_RDONLY | constants.O_NOFOLLOW);
    target = openSync(
      temporary,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600
    );
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const count = readSync(source, buffer, 0, buffer.length, null);
      if (!count) break;
      hash.update(buffer.subarray(0, count));
      bytes += count;
      let offset = 0;
      while (offset < count) {
        const written = writeSync(target, buffer, offset, count - offset);
        if (written <= 0) throw new Error("Host storage copy made no progress");
        offset += written;
      }
    }
    fchmodSync(target, mode);
    fsyncSync(target);
    closeSync(target);
    target = undefined;
    closeSync(source);
    source = undefined;
    renameSync(temporary, targetPath);
    if (syncDirectory) syncStorageDirectory(dirname(targetPath));
    return { sha256: hash.digest("hex"), bytes };
  } catch (error) {
    if (source !== undefined) closeSync(source);
    if (target !== undefined) closeSync(target);
    rmSync(temporary, { force: true });
    throw error;
  }
}

export function hashStorageFile(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    for (;;) {
      const count = readSync(fd, buffer, 0, buffer.length, null);
      if (!count) break;
      hash.update(buffer.subarray(0, count));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

export function preparePrivateStorageFile(path) {
  if (path === ":memory:") return;
  const parent = dirname(path);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat) {
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.nlink !== 1 ||
      (process.getuid && stat.uid !== process.getuid())
    )
      throw new Error("Private Host storage file ownership is ambiguous");
    chmodSync(path, 0o600);
    return;
  }
  const fd = openSync(
    path,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o600
  );
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  syncStorageDirectory(parent);
}
