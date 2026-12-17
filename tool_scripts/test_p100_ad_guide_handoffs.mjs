import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const guides = new URL("../static/site/guides/", import.meta.url);
const topics = [
  { slug: "connect-phone-again", legacyFull: "continue-from-phone-full" },
  { slug: "find-and-reference-a-message", legacyFull: "find-and-reference-a-message-full" },
  { slug: "schedule-a-daily-mail-report", legacyFull: "schedule-a-daily-mail-report-full" },
  { slug: "telegram-family-trip", legacyFull: "telegram-family-trip-full" }
];

for (const { slug: topic, legacyFull } of topics) {
  for (const lang of ["en", "zh"]) {
    const readerRoute = `${topic}/${lang}/index.md`;
    const canonicalRoute = `${topic}/${lang}/index.html`;
    const legacyFullRoute = `${legacyFull}/${lang}/index.html`;
    const reader = await readFile(new URL(readerRoute, guides), "utf8");
    const canonicalUrl = "https://oysterun.com/guides/" + canonicalRoute;

    const prompts = Array.from(reader.matchAll(/```prompt\n([^]*?)\n```/gu), (match) => match[1]);
    assert(prompts.length > 0 && !prompts[0].startsWith("/"), readerRoute);
    for (const prompt of prompts) assert(prompt.includes(canonicalUrl), readerRoute);

    const canonicalHtml = await readFile(new URL(canonicalRoute, guides), "utf8");
    for (const suffix of ["", "#choose-provider", "#first-session"]) {
      assert(canonicalHtml.includes(`href="/getting-started/install/${lang}/index.html${suffix}"`), canonicalRoute);
    }

    const legacyRedirect = await readFile(new URL(legacyFullRoute, guides), "utf8");
    assert(legacyRedirect.includes('<meta name="robots" content="noindex"'), legacyFullRoute);
    assert(legacyRedirect.includes(`/guides/${canonicalRoute}`), legacyFullRoute);
  }
}
console.log("All eight consolidated guides and legacy -full redirects verified.");
