// The stand-in's meter, for running on its own: what the platform's gateway records (sky-controller ai_meter and
// ai_meter_users), kept in a sky_usage table of env.DB, so GET https://sky/api/app/usage answers like the platform.
// Costs are the providers' own (the platform adds its markup; here there is none).

const DAY = 86_400_000;
const FEATURE_NAMES = { openrouter: "AI", dataforseo: "SEO data", phone: "Texts and calls", location: "Maps" };
const ready = new WeakSet();

async function table(db) {
  if (ready.has(db)) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS sky_usage (day INTEGER NOT NULL, service TEXT NOT NULL, model TEXT NOT NULL,
    person TEXT NOT NULL DEFAULT '', name TEXT, cost REAL NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0,
    tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, service, model, person))`).run();
  ready.add(db);
}

/** Record one call. person: the caller's email when the app called as someone, else "". */
export async function meterLocal(db, service, model, u, caller) {
  if (!db) return;
  try {
    await table(db);
    const day = Math.floor(Date.now() / DAY) * DAY;
    await db.prepare(`INSERT INTO sky_usage (day, service, model, person, name, cost, calls, tokens_in, tokens_out) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT(day, service, model, person) DO UPDATE SET cost = cost + excluded.cost, calls = calls + 1,
        tokens_in = tokens_in + excluded.tokens_in, tokens_out = tokens_out + excluded.tokens_out, name = COALESCE(excluded.name, name)`)
      .bind(day, service, String(model || "").slice(0, 120), caller?.email || "", caller?.name || null, Number(u?.cost) || 0, Math.round(u?.tokensIn || 0), Math.round(u?.tokensOut || 0)).run();
  } catch (e) { console.error(`[sky] usage: ${e?.message || e}`); }
}

/** Meter an OpenRouter or DataForSEO response as it passes (streams included), returning one the app can read. */
export function meterResponse(db, service, model, res, caller, waitUntil) {
  if (!db || !res.ok || !res.body) return res;
  const type = res.headers.get("content-type") || "";
  const dec = new TextDecoder();
  let text = "";
  const done = () => {
    let u = null, seen = model;
    if (type.includes("event-stream")) {
      for (const line of text.split("\n")) {
        if (!line.startsWith("data:")) continue;
        try { const d = JSON.parse(line.slice(5)); if (d.usage) u = d.usage; if (d.model) seen = d.model; } catch { /* [DONE] or a comment */ }
      }
    } else {
      try { const d = JSON.parse(text); u = d.usage ?? (typeof d.cost === "number" ? { cost: d.cost } : null); if (d.model) seen = d.model; } catch { /* not JSON */ }
    }
    if (service === "dataforseo") seen = model;
    return meterLocal(db, service, seen, u && { cost: u.cost, tokensIn: u.prompt_tokens, tokensOut: u.completion_tokens }, caller);
  };
  const body = res.body.pipeThrough(new TransformStream({
    transform(chunk, ctl) { text += dec.decode(chunk, { stream: true }); ctl.enqueue(chunk); },
    flush() { const p = done(); if (waitUntil) waitUntil(p); return p; },
  }));
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

const monthStart = (t, back = 0) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1); };

/** The same report as the platform's GET /api/app/usage. A member calling as themselves gets only their own row. */
export async function usageLocal(db, caller, now = Date.now()) {
  const empty = { month: 0, monthCalls: 0, lastMonth: 0, all: 0, byFeature: [], byModel: [], byPerson: [], daily: [] };
  if (!db) return empty;
  await table(db);
  const sum = async (from, to = 8.64e15) => (await db.prepare("SELECT COALESCE(SUM(cost), 0) AS c, COALESCE(SUM(calls), 0) AS n FROM sky_usage WHERE day >= ? AND day < ?").bind(from, to).first());
  const m0 = monthStart(now), m1 = monthStart(now, 1);
  const [month, last, all] = await Promise.all([sum(m0), sum(m1, m0), sum(0)]);
  const group = async (col) => (await db.prepare(`SELECT ${col} AS k, SUM(cost) AS cost, SUM(calls) AS calls, SUM(tokens_in) AS tin, SUM(tokens_out) AS tout FROM sky_usage WHERE day >= ? GROUP BY ${col} ORDER BY cost DESC`).bind(m0).all()).results;
  const row = (r) => ({ cost: r.cost, calls: r.calls, tokensIn: r.tin, tokensOut: r.tout, unpriced: 0 });
  const [byFeature, byModel] = await Promise.all([group("service"), group("model")]);
  const { results: ppl } = await db.prepare("SELECT person, MAX(name) AS name, SUM(cost) AS cost, SUM(calls) AS calls FROM sky_usage WHERE day >= ? GROUP BY person ORDER BY person = '', cost DESC").bind(m0).all();
  let byPerson = ppl.map((r) => r.person
    ? { user: r.person, name: r.name || r.person, email: r.person, cost: r.cost, calls: r.calls }
    : { user: 0, name: "The app itself (no person signed in)", email: null, cost: r.cost, calls: r.calls });
  if (caller && caller.role === "member") byPerson = byPerson.filter((p) => p.email === caller.email);
  const today = Math.floor(now / DAY) * DAY, from = today - 29 * DAY;
  const { results: days } = await db.prepare("SELECT day, SUM(cost) AS cost FROM sky_usage WHERE day >= ? GROUP BY day").bind(from).all();
  return {
    month: month.c, monthCalls: month.n, lastMonth: last.c, all: all.c,
    byFeature: byFeature.map((r) => ({ feature: r.k, name: FEATURE_NAMES[r.k] || r.k, ...row(r) })),
    byModel: byModel.map((r) => ({ model: r.k, ...row(r) })),
    byPerson,
    daily: Array.from({ length: 30 }, (_, i) => ({ day: from + i * DAY, cost: days.find((x) => x.day === from + i * DAY)?.cost ?? 0 })),
  };
}
