import { assertInstallerReinstallTarget } from "../installer-reinstall-target.mjs";

try {
  const [configDir, activePackage, userHome, uid] = process.argv.slice(2);
  assertInstallerReinstallTarget({ configDir, activePackage, userHome, uid });
} catch (error) {
  console.error(`Reinstall target inspection failed: ${error.message}`);
  process.exitCode = 1;
}
