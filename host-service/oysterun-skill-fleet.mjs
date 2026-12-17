// P610 (Owner 2026-11-19, "All A"): status and one-click update of the Oysterun
// skill set installed in every project folder. Folders are the Browser Root's
// first-level folders plus Session folders inside the Browser Root; only the
// `Oysterun` folder under each provider's skill root is read or written.
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { readUpdateReminderState, updateReminderState } from "./update-reminder-state.mjs";
import {
  OYSTERUN_PROVIDER_SKILL_SET_NAME,
  PROVIDER_SKILL_ROOT_SEGMENTS,
} from "./provider-skill-roots.mjs";

export const OYSTERUN_SKILL_SET_MARKER = "<!-- oysterun-skill-set: true -->";
// Written by every Host install: the installed files' hashes, so a later update
// can tell a user-edited copy (skipped) from an unchanged older copy (updated).
export const OYSTERUN_SKILL_INSTALL_RECORD = ".oysterun-install.json";
const INSTALL_RECORD_SCHEMA = "oysterun_skill_install_record_v1";

// One row per skill folder; agy and OpenCode share .agents/skills.
export const OYSTERUN_SKILL_SLOTS = Object.freeze(
  Object.entries(PROVIDER_SKILL_ROOT_SEGMENTS).reduce((slots, [provider, segments]) => {
    const root = segments.join("/");
    const existing = slots.find((slot) => slot.root === root);
    if (existing) existing.providers.push(provider);
    else slots.push({ root, providers: [provider] });
    return slots;
  }, [])
);

function filesSignature(files) {
  return JSON.stringify(
    files
      .filter((file) => file.path !== OYSTERUN_SKILL_INSTALL_RECORD)
      .map((file) => [file.path, file.sha256])
      .sort((a, b) => a[0].localeCompare(b[0]))
  );
}

function inside(parent, child) {
  const rel = relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function realDirectory(path) {
  try {
    const real = realpathSync(path);
    return statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

export function writeOysterunSkillInstallRecord(skillSetTarget, files, { now = new Date() } = {}) {
  const record = {
    schema: INSTALL_RECORD_SCHEMA,
    installed_at: now.toISOString(),
    files: files
      .filter((file) => file.path !== OYSTERUN_SKILL_INSTALL_RECORD)
      .map(({ path, sha256 }) => ({ path, sha256 })),
  };
  writeFileSync(join(skillSetTarget, OYSTERUN_SKILL_INSTALL_RECORD), `${JSON.stringify(record, null, 2)}\n`);
}

function readInstallRecord(skillSetTarget) {
  const file = join(skillSetTarget, OYSTERUN_SKILL_INSTALL_RECORD);
  if (!existsSync(file)) return null;
  try {
    const record = JSON.parse(readFileSync(file, "utf8"));
    return record?.schema === INSTALL_RECORD_SCHEMA && Array.isArray(record.files) ? record : null;
  } catch {
    return null;
  }
}

// The Browser Root's first-level folders and the Session folders inside it.
export function listOysterunSkillFolders({ browseRoot, sessionFolders = [] }) {
  const root = realDirectory(browseRoot);
  if (!root) throw Object.assign(new Error(`Browser Root is not a folder: ${browseRoot}`), { status: 409 });
  const folders = new Map();
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const path = join(root, entry.name);
    folders.set(path, { path, source: "browser_root" });
  }
  for (const folder of sessionFolders) {
    if (typeof folder !== "string" || !folder.trim()) continue;
    const path = realDirectory(folder.trim());
    if (!path || !inside(root, path) || folders.has(path)) continue;
    folders.set(path, { path, source: "session" });
  }
  return [...folders.values()].sort((a, b) => a.path.localeCompare(b.path));
}

function filesDiffer(sourceFiles, files) {
  const source = new Map(JSON.parse(filesSignature(sourceFiles)));
  const installed = new Map(JSON.parse(filesSignature(files)));
  let count = 0;
  for (const [path, sha] of source) if (installed.get(path) !== sha) count += 1;
  for (const path of installed.keys()) if (!source.has(path)) count += 1;
  return count;
}

export function readOysterunSkillSlot({ folder, slot, sourceSignature, sourceFiles, buildManifest }) {
  const target = join(folder, slot.root, OYSTERUN_PROVIDER_SKILL_SET_NAME);
  const row = { root: slot.root, providers: [...slot.providers], target };
  let stats;
  try {
    stats = lstatSync(target);
  } catch {
    return { ...row, state: "not_installed" };
  }
  const skillFile = join(target, "SKILL.md");
  if (
    !stats.isDirectory() ||
    !existsSync(skillFile) ||
    !readFileSync(skillFile, "utf8").includes(OYSTERUN_SKILL_SET_MARKER)
  ) {
    return { ...row, state: "not_owned", reason: "missing_oysterun_ownership_marker" };
  }
  let files;
  try {
    files = buildManifest(target);
  } catch (error) {
    return { ...row, state: "unreadable", reason: error.reason || error.message };
  }
  const signature = filesSignature(files);
  if (signature === sourceSignature) return { ...row, state: "up_to_date" };
  const record = readInstallRecord(target);
  const files_differ = filesDiffer(sourceFiles, files);
  if (record && filesSignature(record.files) !== signature) {
    return { ...row, state: "modified", reason: "changed_since_oysterun_install", files_differ };
  }
  return { ...row, state: "outdated", install_record: Boolean(record), files_differ };
}

const STATES = ["up_to_date", "outdated", "not_installed", "not_owned", "modified", "unreadable"];

function countStates(rows) {
  return Object.fromEntries(STATES.map((state) => [state, rows.filter((row) => row.state === state).length]));
}

export function readOysterunSkillsStatus({ browseRoot, sessionFolders, sourceRoot, buildManifest }) {
  const sourceFiles = buildManifest(sourceRoot);
  const sourceSignature = filesSignature(sourceFiles);
  const folders = listOysterunSkillFolders({ browseRoot, sessionFolders }).map((folder) => {
    const skills = OYSTERUN_SKILL_SLOTS.map((slot) =>
      readOysterunSkillSlot({ folder: folder.path, slot, sourceSignature, sourceFiles, buildManifest })
    );
    return { ...folder, name: basename(folder.path), skills, counts: countStates(skills) };
  });
  const totals = countStates(folders.flatMap((folder) => folder.skills));
  return {
    status: "oysterun_skills_status",
    browse_root: realDirectory(browseRoot),
    folders,
    totals,
    updatable: totals.outdated,
    checked_at: new Date().toISOString(),
  };
}

// Updates every outdated, Oysterun-owned, unmodified skill set. Missing sets are
// not installed; not-owned, modified and unreadable sets are skipped with a reason.
// `job` is updated after every item so the page can show progress; the loop
// yields between items so the Host keeps serving requests.
export async function updateAllOysterunSkills({ browseRoot, sessionFolders, sourceRoot, buildManifest, install, job = {} }) {
  const before = readOysterunSkillsStatus({ browseRoot, sessionFolders, sourceRoot, buildManifest });
  const work = [];
  Object.assign(job, { state: "running", started_at: new Date().toISOString(), updated: [], failed: [], skipped: [], done: 0 });
  for (const folder of before.folders) {
    for (const skill of folder.skills) {
      const entry = { folder: folder.path, root: skill.root, providers: skill.providers };
      if (["not_owned", "modified", "unreadable"].includes(skill.state)) {
        job.skipped.push({ ...entry, state: skill.state, reason: skill.reason });
      } else if (skill.state === "outdated") {
        work.push(entry);
      }
    }
  }
  job.total = work.length;
  for (const entry of work) {
    job.current = entry;
    await new Promise((resolve) => setImmediate(resolve));
    try {
      install({ cwd: entry.folder, provider: entry.providers[0] });
      job.updated.push(entry);
    } catch (error) {
      job.failed.push({ ...entry, reason: error.reason || error.message });
    }
    job.done += 1;
  }
  delete job.current;
  job.after = readOysterunSkillsStatus({ browseRoot, sessionFolders, sourceRoot, buildManifest });
  Object.assign(job, { state: "finished", finished_at: new Date().toISOString() });
  return { status: "oysterun_skills_update_all", ...job };
}

// One reminder per Host version: shown in Host Preferences while older copies
// exist, until it is dismissed or Update all runs for that version. Kept in the
// Host's update reminder state.
export function readOysterunSkillsReminder({ configDir, version, outdated }) {
  const noticed = readUpdateReminderState({ configDir }).skills_noticed_version;
  return { version, visible: Boolean(version) && outdated > 0 && noticed !== version };
}

export function markOysterunSkillsReminderSeen({ configDir, version }) {
  updateReminderState((state) => ({ ...state, skills_noticed_version: version }), { configDir });
}
