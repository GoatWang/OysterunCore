// P353 (Owner Q5a/Q5b): the only provider -> skill folder table. The Host
// installs the Oysterun product skills into this folder of a Session's
// AgentFolder, and the Chat inserts the path it receives from the Host, so a
// new provider needs a change here only.
export const OYSTERUN_PROVIDER_SKILL_SET_NAME = "Oysterun";

export const PROVIDER_SKILL_ROOT_SEGMENTS = Object.freeze({
  claude: Object.freeze([".claude", "skills"]),
  codex: Object.freeze([".codex", "skills"]),
  // Grok CLI loads project skills from ./.grok/skills (highest precedence).
  xai: Object.freeze([".grok", "skills"]),
  // P423: agy loads workspace skills from ./.agents/skills (and .claude/skills).
  agy: Object.freeze([".agents", "skills"]),
  // P486: OpenCode loads ./.agents/skills (also .claude and .opencode skills;
  // not .codex or .grok). The same folder as agy, so one set serves both.
  opencode: Object.freeze([".agents", "skills"]),
});

// The installed Oysterun skill set relative to the AgentFolder, for example
// ".codex/skills/Oysterun"; null for a provider without a skill folder.
export function oysterunProductSkillRoot(providerId) {
  const provider =
    typeof providerId === "string" ? providerId.trim().toLowerCase() : "";
  if (!Object.prototype.hasOwnProperty.call(PROVIDER_SKILL_ROOT_SEGMENTS, provider)) {
    return null;
  }
  return [...PROVIDER_SKILL_ROOT_SEGMENTS[provider], OYSTERUN_PROVIDER_SKILL_SET_NAME].join("/");
}
