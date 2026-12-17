import Database from "better-sqlite3";
import { resolve, sep } from "node:path";
import {
  rebindStorageObject,
  isStorageReferenceKey,
} from "./storage-references.mjs";
const quote = (value) => '"' + value.replaceAll('"', '""') + '"';

// A value can change only when it holds a path under the Host root
// (rebindStorageReference). For an ASCII root, JSON text holds that path either
// literally or with `"`, `\` or control characters escaped (the second
// marker); SQLite filters on these markers, so a row without one is never
// parsed. A writer may escape non-ASCII characters as \uXXXX (for example
// Python's json), so a root with non-ASCII characters returns null and every
// row is examined, as before P338.
export function storageReferenceMarkers(root) {
  const marker = resolve(root) + sep;
  if (/[^\x00-\x7f]/.test(marker)) return null;
  return [...new Set([marker, JSON.stringify(marker).slice(1, -1)])];
}

// Called only on the private, stopped-writer migration copy. Never rewrites the
// original authority. Schema, row identity and non-reference content are kept.
export function rebindStorageDatabase(path, root, options = {}) {
  const db = new Database(path);
  const markers = storageReferenceMarkers(root);
  let changed = 0,
    examined = 0;
  try {
    const tables = db
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
      )
      .all();
    db.transaction(() => {
      for (const { name, sql } of tables) {
        const columns = db.prepare(`PRAGMA table_info(${quote(name)})`).all();
        const referenceColumns = columns.filter(
          (column) =>
            /(?:^|_)json$/.test(column.name) ||
            isStorageReferenceKey(column.name)
        );
        if (!referenceColumns.length) continue;
        const primary = columns
          .filter((column) => column.pk)
          .sort((a, b) => a.pk - b.pk)
          .map((column) => column.name);
        const rowid = !/\bWITHOUT\s+ROWID\b/i.test(sql);
        if (!rowid && !primary.length)
          throw new Error(
            "Storage reference migration cannot identify database rows"
          );
        const keys = rowid ? ["__storage_rowid"] : primary;
        const order = rowid ? ["rowid"] : primary.map(quote);
        const selected = [
          ...new Set([
            ...(rowid ? [] : primary),
            ...referenceColumns.map((column) => column.name),
          ]),
        ];
        const candidate = markers
          ? referenceColumns
              .flatMap((column) =>
                markers.map(() => `instr(${quote(column.name)}, ?) > 0`)
              )
              .join(" OR ")
          : "1";
        const candidateArgs = markers ? referenceColumns.flatMap(() => markers) : [];
        let cursor = null;
        for (;;) {
          const predicate = cursor
            ? `(${order.join(", ")}) > (${order.map(() => "?").join(", ")}) AND `
            : "";
          const batch = db
            .prepare(
              `SELECT ${rowid ? "rowid AS __storage_rowid, " : ""}${selected
                .map(quote)
                .join(", ")} FROM ${quote(
                name
              )} WHERE ${predicate}(${candidate}) ORDER BY ${order.join(
                ", "
              )} LIMIT 256`
            )
            .all(...(cursor || []), ...candidateArgs);
          if (!batch.length) break;
          for (const row of batch) {
            examined++;
            const updates = [];
            for (const column of referenceColumns) {
              const value = row[column.name];
              if (typeof value !== "string") continue;
              let next = value;
              try {
                const parsed = /(?:^|_)json$/.test(column.name)
                  ? JSON.parse(value)
                  : null;
                if (parsed && typeof parsed === "object") {
                  const rebound = rebindStorageObject(parsed, root, options);
                  if (JSON.stringify(rebound) !== JSON.stringify(parsed))
                    next = JSON.stringify(rebound);
                }
              } catch {
                /* Plain text is product content, not a path envelope. */
              }
              const direct = rebindStorageObject(
                { [column.name]: value },
                root,
                options
              )[column.name];
              if (direct !== value) next = direct;
              if (next !== value) updates.push([column.name, next]);
            }
            if (!updates.length) continue;
            if (!rowid && updates.some(([key]) => primary.includes(key)))
              throw new Error(
                "Host storage reference change would alter a database primary identity"
              );
            const where = keys
              .map(
                (key) =>
                  `${key === "__storage_rowid" ? "rowid" : quote(key)} IS ?`
              )
              .join(" AND ");
            db.prepare(
              `UPDATE ${quote(name)} SET ${updates
                .map(([key]) => `${quote(key)} = ?`)
                .join(", ")} WHERE ${where}`
            ).run(
              ...updates.map(([, value]) => value),
              ...keys.map((key) => row[key])
            );
            changed++;
          }
          const last = batch.at(-1);
          cursor = keys.map((key) => last[key]);
        }
      }
    })();
    if (db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok")
      throw new Error("Host storage database integrity failed");
    db.pragma("wal_checkpoint(TRUNCATE)");
    return { changed, examined };
  } finally {
    db.close();
  }
}
