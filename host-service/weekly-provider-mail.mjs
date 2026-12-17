// Values in the HTML table are text, including diagnostics returned by a provider check.
const escapeText = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const outcomes = {
  current: "Up to date", updated: "Updated", skipped: "Skipped this week",
  not_installed: "Not installed", disabled: "Disabled", unapproved: "Awaiting compatibility review",
  report_only: "Update by hand", check_failed: "Check failed", changed: "Installation or available version changed",
  restored: "Update failed; original version restored", restore_failed: "Could not verify the original version",
  incomplete: "Update incomplete",
};
const shortOutcomes = { skipped: "skipped", changed: "changed", restored: "restored", restore_failed: "restore failed" };
const failed = new Set(["changed", "check_failed", "restored", "restore_failed", "incomplete"]);
const unknownVersion = new Set(["changed", "restore_failed", "incomplete"]);

// P741: the table lists only what the Owner can act on or should know about:
// offered updates, their results and failures. Newer versions that are not yet
// approved are one line; current, not installed and disabled providers are not
// listed; when every installed provider is current the body is one sentence.
// A version that is not offered says why: awaiting review, or no verified list.
const outcomeOf = row => row.status === "unapproved" && row.reason ? row.reason : outcomes[row.status] || row.status;
const quiet = new Set(["current", "not_installed", "disabled", "unapproved"]);

export function weeklyProviderMail({ week, rows }) {
  const counts = new Map();
  for (const row of rows) {
    if (["current", "not_installed", "disabled"].includes(row.status)) continue;
    const label = shortOutcomes[row.status] || outcomeOf(row).toLowerCase();
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  const tableRows = rows.filter(row => !quiet.has(row.status)).map(row => {
    const outcome = outcomes[row.status] || row.status;
    const current = row.status === "updated" ? row.latest : unknownVersion.has(row.status) ? null : row.installed;
    const result = [outcome];
    if (row.reason && row.reason !== outcome) result.push(row.reason);
    // P755: a provider Oysterun cannot update in place says how to update it by hand.
    if (row.status === "report_only" && row.manual?.command) result.push("Update it yourself: " + row.manual.command);
    else if (row.status === "report_only" && row.manual?.instructions) result.push("Install your own copy: " + row.manual.instructions);
    const cells = [row.name, row.installed || "—", current || "—", result.join(" · ")];
    return "<tr>" + cells.map(value => "<td>" + escapeText(value) + "</td>").join("") + "</tr>";
  });
  const waiting = new Map();
  for (const row of rows.filter(row => row.status === "unapproved")) {
    const reason = row.reason || outcomes.unapproved;
    waiting.set(reason, [...(waiting.get(reason) || []), row.name + (row.latest ? " " + row.latest : "")]);
  }
  const lines = Array.from(waiting, ([reason, names]) => (reason === outcomes.unapproved
    ? "Newer versions awaiting approval: "
    : reason + "; no update was offered for: ") + names.join(", "));
  const installed = rows.filter(row => !["not_installed", "disabled"].includes(row.status));
  const allCurrent = installed.length > 0 && installed.every(row => row.status === "current");
  const summary = allCurrent
    ? "all up to date"
    : Array.from(counts, ([label, count]) => count + " " + label).join(", ") || "no providers installed";
  const body = allCurrent ? ["<p>All providers are up to date.</p>"] : [
    ...(tableRows.length ? ["<table><thead><tr><th>Provider</th><th>Before</th><th>Now</th><th>Result</th></tr></thead><tbody>" +
      tableRows.join("") + "</tbody></table>"] : []),
    ...lines.map(line => "<p>" + escapeText(line) + "</p>"),
    ...(installed.length ? [] : ["<p>No providers installed.</p>"]),
  ];
  return {
    title: "Weekly provider check: " + summary,
    summary: installed.map(row => row.name + ": " + outcomeOf(row)).join(". ") || "No providers installed",
    bodyHtml: "<p>Week of " + escapeText(week) + "</p>" + body.join(""),
    sourceType: "system", sourceName: "Oysterun",
    severity: rows.some(row => failed.has(row.status)) ? "warning" : "info",
    idempotencyKey: "weekly-provider-check:" + week,
  };
}
