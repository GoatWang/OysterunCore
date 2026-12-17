import claude from "./claude-icon-rounded.svg";
import codex from "./chatgpt-appicon.png";
import grok from "./grok-appicon.png";
import opencode from "./opencode-avatar-dark-1024.png";
import antigravity from "./antigravity-icon__full-color.svg";

const logos = Object.assign(Object.create(null), {
  claude,
  codex,
  xai: grok,
  grok,
  // P530 (Owner 2026-11-14): the official OpenCode and Google Antigravity icons replace the letter avatars.
  opencode,
  agy: antigravity,
});
// Each icon sits in a circle filled with the icon's own background (R1022-OF10, Owner 2026-10-25),
// so the reduced sizing (Owner 0.90, then 0.9 again in R1022-OF11 and OF12) shows no white ring.
const backgrounds = new Map([
  [claude, "#D97757"],
  [codex, "#F5F5F5"],
  [grok, "#000"],
  [opencode, "#0C0C0C"],
  [antigravity, "#FFF"],
]);
// Icons that carry their own square artwork are drawn at 81.65%; the Claude icon and the transparent Antigravity mark
// are drawn at 72.9%, centred.
const insetIcons = new Set([claude, antigravity]);
const names = Object.assign(Object.create(null), {
  claude: "Claude",
  codex: "Codex",
  xai: "Grok",
  grok: "Grok",
  agy: "Antigravity",
  opencode: "OpenCode",
  "debug-fixture": "Fake",
});

export function getProviderAvatar(provider, displayName) {
  const key = String(provider || "")
    .trim()
    .toLowerCase();
  const label =
    names[key] || String(displayName || provider || "").trim() || "Provider";
  const letters = Array.from(label).slice(0, 2).join("");
  const escaped = letters.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[
        c
      ])
  );
  const fallback = `<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 44 44"><rect width="44" height="44" fill="#81766c"/><text x="22" y="23" dominant-baseline="middle" text-anchor="middle" fill="white" font-family="system-ui,sans-serif" font-size="17" font-weight="600">${escaped}</text></svg>`;
  return {
    label,
    letters,
    logo: Boolean(logos[key]),
    bakedRim: Boolean(logos[key]) && !insetIcons.has(logos[key]),
    background: backgrounds.get(logos[key]) || null,
    src: logos[key] || `data:image/svg+xml,${encodeURIComponent(fallback)}`,
  };
}

export function getProviderIconStyle(src) {
  const background = backgrounds.get(src);
  return background ? { background, bakedRim: !insetIcons.has(src) } : null;
}

export function isProviderLogoSrc(src) {
  return Object.values(logos).includes(src);
}
