// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";

import { validateFolderPath } from "./folder-browser.mjs";

test("P434 Explorer validation opts into files without changing directory-only callers", async () => {
  const root = await mkdtemp(join(tmpdir(), "oysterun-p434-"));
  try {
    const folder = join(root, "folder");
    const file = join(folder, "readme.md");
    await mkdir(folder);
    await writeFile(file, "P434\n", "utf8");

    const directoryResult = await validateFolderPath({ path: folder, allowFile: true });
    assert.equal(directoryResult.status, "valid_directory");
    assert.equal(directoryResult.path, await realpath(folder));

    const fileResult = await validateFolderPath({ path: `${file}/`, allowFile: true });
    assert.deepEqual(
      {
        status: fileResult.status,
        path: fileResult.path,
        parent_path: fileResult.parent_path,
        readable: fileResult.readable,
      },
      {
        status: "valid_file",
        path: await realpath(file),
        parent_path: await realpath(folder),
        readable: true,
      }
    );

    await assert.rejects(
      validateFolderPath({ path: file }),
      (error) => /Open Path is not a directory/.test(String(error?.message))
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P434 Explorer validation returns stable missing, special-type and absolute-path codes", async () => {
  const root = await mkdtemp(join(tmpdir(), "oysterun-p434-errors-"));
  const specialPath = join(root, "special-device");
  try {
    await symlink("/dev/null", specialPath);
    await assert.rejects(
      validateFolderPath({ path: join(root, "missing"), allowFile: true }),
      (error) => error?.status === 404 && error?.code === "path_not_found"
    );
    await assert.rejects(
      validateFolderPath({ path: specialPath, allowFile: true }),
      (error) => error?.status === 400 && error?.code === "path_type_unsupported"
    );
    await assert.rejects(
      validateFolderPath({ path: "~/readme.md", allowFile: true }),
      (error) => error?.status === 400 && error?.code === "folder_path_must_be_absolute"
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
