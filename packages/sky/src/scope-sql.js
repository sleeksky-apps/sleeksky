// The platform's rules for an app's analytics query (POST https://sky/api/app/analytics/sql), the same as
// sky-controller/src/analytics.ts: one SELECT; every FROM/JOIN names one of the app's analytics bindings (or a subquery);
// no comments, semicolons, quoted names, comma joins, SETTINGS or FORMAT. Each binding is swapped for its dataset.
// Keep the two in step (PLAN-sky-stub.md: contract tests).

const MAX_SQL = 4000;

export class SqlError extends Error {
  constructor(message) { super(`Analytics query: ${message}`); this.status = 400; }
}

/** Check `sql` and point it at the datasets in `bindings` ({ PAGEVIEWS: "my_dataset" }). Throws SqlError (400). */
export function scopeSql(sql, bindings) {
  const bad = (msg) => { throw new SqlError(msg); };
  if (typeof sql !== "string" || !sql.trim()) bad("sql is required");
  if (sql.length > MAX_SQL) bad(`at most ${MAX_SQL} characters`);
  // Mask string literals ('...' with '' or \' escapes) so their contents are never read as SQL.
  const masked = sql.replace(/'(?:[^'\\]|\\.|'')*'/g, (s) => "'" + " ".repeat(s.length - 2) + "'");
  if (/'/.test(masked.replace(/'\s*'/g, ""))) bad("a string isn't closed");
  if (/--|\/\*|\*\/|#|;|"|`/.test(masked)) bad("comments, semicolons and quoted names aren't allowed");
  if (!/^\s*select\b/i.test(masked)) bad("only SELECT queries are allowed");
  if (/\b(into\s+outfile|settings|format)\b/i.test(masked)) bad("INTO OUTFILE, SETTINGS and FORMAT aren't allowed (results come back as JSON)");

  const byLower = new Map(Object.entries(bindings).map(([b, d]) => [b.toLowerCase(), d]));
  const edits = [];
  const target = /\b(from|join)\s+/gi;
  let m;
  while ((m = target.exec(masked))) {
    const at = m.index + m[0].length;
    if (masked[at] === "(") continue; // a subquery: its own FROM is checked by this same loop
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(masked.slice(at))?.[0];
    if (!id) bad(`${m[1].toUpperCase()} must name your dataset binding or a subquery`);
    if (masked.slice(at + id.length, at + id.length + 1) === ".") bad("qualified table names aren't allowed");
    const ds = byLower.get(id.toLowerCase());
    if (!ds) bad(`"${id}" isn't one of this app's analytics bindings (${Object.keys(bindings).join(", ") || "none"})`);
    if (/^\s*,/.test(masked.slice(at + id.length))) bad("list one table per FROM (use JOIN)");
    edits.push({ at, len: id.length, text: ds });
  }
  if (!edits.length) bad("FROM must name your dataset binding");
  let out = sql;
  for (const e of edits.sort((a, b) => b.at - a.at)) out = out.slice(0, e.at) + e.text + out.slice(e.at + e.len);
  return out;
}
