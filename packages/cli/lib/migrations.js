// The same check the platform runs (sky-controller/src/migrations.ts); the controller tests that they agree.
/** Split SQL into statements, respecting quotes, comments and CREATE TRIGGER … BEGIN … END bodies. */
export function splitSql(sql) {
  const out = [];
  let cur = "", i = 0, depth = 0;
  const n = sql.length;
  const flush = () => { const s = cur.trim(); if (s && stripComments(s).trim()) out.push(s); cur = ""; };
  while (i < n) {
    const c = sql[i], next = sql[i + 1];
    if (c === "-" && next === "-") { const e = sql.indexOf("\n", i); const end = e < 0 ? n : e; cur += sql.slice(i, end); i = end; continue; }
    if (c === "/" && next === "*") { const e = sql.indexOf("*/", i + 2); const end = e < 0 ? n : e + 2; cur += sql.slice(i, end); i = end; continue; }
    if (c === "'" || c === '"' || c === "`" || c === "[") {
      const close = c === "[" ? "]" : c;
      let j = i + 1;
      while (j < n) { if (sql[j] === close) { if (close !== "]" && sql[j + 1] === close) { j += 2; continue; } break; } j++; }
      cur += sql.slice(i, j + 1); i = j + 1; continue;
    }
    if (/[A-Za-z_]/.test(c) && !/[A-Za-z0-9_$]/.test(sql[i - 1] || "")) {
      let j = i; while (j < n && /[A-Za-z0-9_$]/.test(sql[j])) j++;
      const w = sql.slice(i, j).toUpperCase();
      // Trigger bodies hold their own semicolons: BEGIN … END. (CASE … END inside a body also nests.)
      if (w === "BEGIN" && /\bCREATE\s+(TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i.test(stripComments(cur))) depth++;
      else if (w === "CASE" && depth > 0) depth++;
      else if (w === "END" && depth > 0) depth--;
      cur += sql.slice(i, j); i = j; continue;
    }
    if (c === ";" && depth === 0) { flush(); i++; continue; }
    cur += c; i++;
  }
  flush();
  return out;
}

export const stripComments = (s) => s.replace(/--[^\n]*/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ");
/** A statement's text without comments and string contents, collapsed, upper-cased: for keyword checks only. */
const shape = (s) => stripComments(s).replace(/'(?:[^']|'')*'/g, "''").replace(/\s+/g, " ").trim().toUpperCase();

/** Errors that mean "this statement already ran": safe to treat as done when a migration is retried. */
export const ALREADY_APPLIED = /already exists|duplicate column name/i;


/**
 * Statements that remove or rename things, or delete data. Allowed: CREATE (TABLE, INDEX, VIEW, TRIGGER),
 * ALTER TABLE … ADD COLUMN, INSERT, UPDATE. A NOT NULL column needs a DEFAULT (SQLite refuses it otherwise).
 */
export function checkAdditive(file, sql) {
  const problems = [];
  splitSql(sql).forEach((stmt, idx) => {
    const s = shape(stmt);
    const bad = (reason) => problems.push({ file, statement: idx + 1, sql: stmt.replace(/\s+/g, " ").slice(0, 160), reason });
    if (/^DROP\b/.test(s)) return bad("drops a table, index, view or trigger");
    if (/^DELETE\b/.test(s)) return bad("deletes rows");
    if (/^(REPLACE|INSERT\s+OR\s+REPLACE)\b/.test(s)) return bad("replaces rows (deletes and re-inserts them)");
    if (/^ALTER TABLE\b/.test(s)) {
      if (/\bRENAME\b/.test(s)) return bad("renames a table or column");
      if (/\bDROP\b/.test(s)) return bad("drops a column");
      if (/\bADD\b/.test(s) && /\bNOT NULL\b/.test(s) && !/\bDEFAULT\b/.test(s)) return bad("adds a NOT NULL column without a DEFAULT");
      if (!/\bADD\b/.test(s)) return bad("changes a table in a way that isn't adding a column");
      return;
    }
    if (/^(CREATE|INSERT|UPDATE|WITH)\b/.test(s)) return;
    if (/^PRAGMA\b/.test(s)) return bad("PRAGMA statements aren't allowed in tenant migrations");
    bad("isn't a CREATE, ALTER TABLE … ADD, INSERT or UPDATE");
  });
  return problems;
}

