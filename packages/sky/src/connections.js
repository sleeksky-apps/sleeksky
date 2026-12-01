// Connections off the platform: the stand-in's side of /api/app/connections (sky-controller/src/connections.ts), so an
// app that connects people's Google or Microsoft accounts runs the same with and without the platform. Here it's the
// app's own OAuth client (GOOGLE_CLIENT_ID/SECRET, MICROSOFT_CLIENT_ID/SECRET, or createSky's `oauth`), tokens are kept
// sealed (with SKY_SECRET, or a key it keeps in the same D1) in a sky_connections table of the app's D1 (env.DB, or createSky's `db`), and the browser part
// is served by withSky at /_sky/console/connect (redirect URIs: <app>/_sky/console/connect/<provider>/callback).

import { sign, verify } from "./tokens.js";

// Same lists as sky-controller/src/connection-scopes.ts.
export const SCOPES = {
  google: Object.fromEntries([
    "gmail.send", "gmail.readonly", "gmail.modify", "gmail.compose", "gmail.labels", "gmail.settings.basic",
    "calendar", "calendar.events", "calendar.readonly", "calendar.events.readonly", "calendar.freebusy", "contacts.readonly",
  ].map((s) => [s, `https://www.googleapis.com/auth/${s}`])),
  microsoft: Object.fromEntries([
    "Mail.Send", "Mail.Read", "Mail.ReadWrite", "MailboxSettings.Read", "Calendars.ReadBasic", "Calendars.Read", "Calendars.ReadWrite", "Contacts.Read",
  ].map((s) => [s, `https://graph.microsoft.com/${s}`])),
};
const BASE = {
  google: ["openid", "email", "profile"],
  microsoft: ["openid", "email", "profile", "offline_access", "https://graph.microsoft.com/User.Read"],
};
const OAUTH = {
  google: { auth: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token", extra: { access_type: "offline", prompt: "consent", include_granted_scopes: "true" } },
  microsoft: { auth: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize", token: "https://login.microsoftonline.com/common/oauth2/v2.0/token", extra: { prompt: "select_account", response_mode: "query" } },
};
const NAMES = { google: "Google", microsoft: "Microsoft" };
const isProvider = (p) => p === "google" || p === "microsoft";
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const COOKIE = "sky_connect";
export const CONNECT_PATH = "/_sky/console/connect";

class ConnError extends Error {
  constructor(message, status = 400, action) { super(message); this.status = status; this.action = action; }
}
export { ConnError };

const short = (p, granted) => {
  const by = new Map(Object.entries(SCOPES[p]).flatMap(([k, v]) => [[v.toLowerCase(), k], [k.toLowerCase(), k]]));
  return [...new Set(String(granted || "").split(/\s+/).map((g) => by.get(g.toLowerCase())).filter(Boolean))];
};
const full = (p, names) => [...BASE[p], ...names.map((s) => SCOPES[p][s])];

/** The scopes this connect asks for: a subset of what the app allows (createSky's `connections`, else every known one). */
function scopesFor(allowedSpec, p, asked) {
  const allowed = allowedSpec ? allowedSpec[p]?.scopes ?? [] : Object.keys(SCOPES[p]);
  if (!allowed.length) throw new ConnError(`This app's manifest doesn't include ${p} connections.`, 403);
  const want = asked == null ? allowed : (Array.isArray(asked) ? asked.map(String) : String(asked).split(/[\s,]+/).filter(Boolean));
  const extra = want.filter((s) => !allowed.includes(s) || !SCOPES[p][s]);
  if (extra.length) throw new ConnError(`${extra.join(", ")} isn't allowed for ${p}.`, 403);
  if (!want.length) throw new ConnError("Ask for at least one scope.");
  return [...new Set(want)];
}

// ---------------------------------------------------------------- sealing tokens at rest

const enc = new TextEncoder();
const b64u = (b) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const aes = async (secret) => crypto.subtle.importKey("raw", await crypto.subtle.digest("SHA-256", enc.encode("sky-connections:" + secret)), "AES-GCM", false, ["encrypt", "decrypt"]);
async function seal(secret, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return b64u(iv) + "." + b64u(new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aes(secret), enc.encode(text))));
}
async function unseal(secret, sealed) {
  const [iv, ct] = String(sealed).split(".").map(unb64u);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await aes(secret), ct));
}

// ---------------------------------------------------------------- storage

const ready = new WeakSet();
async function table(db) {
  if (!db) throw new ConnError("Connections need a D1 database: bind DB, or pass db(env) to createSky.", 503);
  if (!ready.has(db)) {
    await db.prepare(`CREATE TABLE IF NOT EXISTS sky_connections (id TEXT PRIMARY KEY, provider TEXT NOT NULL, email TEXT NOT NULL, name TEXT,
      scopes TEXT NOT NULL, refresh_token TEXT NOT NULL, access_token TEXT, expires_at INTEGER, status TEXT NOT NULL DEFAULT 'active', error TEXT,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, used_at INTEGER, UNIQUE (provider, email))`).run();
    ready.add(db);
  }
  return db;
}

const publicConnection = (c) => ({
  id: c.id, provider: c.provider, email: c.email, name: c.name, scopes: short(c.provider, c.scopes),
  status: c.status, error: c.error, createdAt: c.created_at, updatedAt: c.updated_at, usedAt: c.used_at,
});

/**
 * The key that signs connect links and seals tokens: SKY_SECRET, else a random one made once and kept in the same D1
 * (sky_connections_key), so an app needs nothing new set up to connect accounts.
 */
const keys = new WeakMap();
async function ctxOf(env, options) {
  const db = options.db ? options.db(env) : env.DB;
  let secret = env.SKY_SECRET;
  if (!secret) {
    if (!db) throw new ConnError("Connections need a D1 database (bind DB, or pass db(env) to createSky) or SKY_SECRET.", 503);
    secret = keys.get(db);
    if (!secret) {
      await db.prepare("CREATE TABLE IF NOT EXISTS sky_connections_key (id INTEGER PRIMARY KEY CHECK (id = 1), secret TEXT NOT NULL)").run();
      await db.prepare("INSERT OR IGNORE INTO sky_connections_key (id, secret) VALUES (1, ?)").bind(b64u(crypto.getRandomValues(new Uint8Array(32)))).run();
      secret = (await db.prepare("SELECT secret FROM sky_connections_key WHERE id = 1").first()).secret;
      keys.set(db, secret);
    }
  }
  return { secret, db, spec: options.connections ?? null };
}
async function keysOf(env, options, p) {
  const k = options.oauth ? ((await options.oauth(env)) ?? {})[p] : p === "google"
    ? env.GOOGLE_CLIENT_ID && { id: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET }
    : env.MICROSOFT_CLIENT_ID && { id: env.MICROSOFT_CLIENT_ID, secret: env.MICROSOFT_CLIENT_SECRET };
  return k?.id && k?.secret ? k : null;
}

// ---------------------------------------------------------------- the app's calls (Sky entrypoint)

/** Answers /api/app/connections*; null for other paths. */
export async function connectionsApi(req, env, options, path) {
  const m = req.method;
  if (path === "/api/app/connections/start" && m === "POST") {
    const { secret, spec } = await ctxOf(env, options);
    const b = await req.json().catch(() => ({}));
    if (!isProvider(b.provider)) throw new ConnError('provider must be "google" or "microsoft"');
    const scopes = scopesFor(spec, b.provider, b.scopes);
    if (!(await keysOf(env, options, b.provider))) throw new ConnError(`${NAMES[b.provider]} connections need ${b.provider === "google" ? "GOOGLE" : "MICROSOFT"}_CLIENT_ID and _CLIENT_SECRET.`, 503);
    let redirect;
    try { redirect = new URL(String(b.redirect || "")); } catch { throw new ConnError("redirect must be a URL on this app."); }
    if (!/^https?:$/.test(redirect.protocol)) throw new ConnError("redirect must be a URL on this app.");
    const state = String(b.state ?? "");
    if (state.length > 512) throw new ConnError("state is too long (512 characters at most).");
    const hint = EMAIL_RE.test(String(b.login_hint || "")) ? String(b.login_hint).toLowerCase() : null;
    const t = await sign(secret, { kind: "connect", provider: b.provider, scopes, redirect: redirect.toString(), state, hint }, 600);
    return Response.json({ url: `${redirect.origin}${CONNECT_PATH}?t=${encodeURIComponent(t)}`, expiresAt: Date.now() + 600_000 });
  }
  if (!path.startsWith("/api/app/connections")) return null;
  const { secret, db } = await ctxOf(env, options);
  await table(db);
  if (path === "/api/app/connections" && m === "GET") {
    const { results } = await db.prepare("SELECT * FROM sky_connections ORDER BY created_at").all();
    return Response.json({ connections: results.map(publicConnection) });
  }
  const cm = path.match(/^\/api\/app\/connections\/(c-[A-Za-z0-9_-]{8,40})(\/token)?$/);
  if (!cm) return null;
  const c = await db.prepare("SELECT * FROM sky_connections WHERE id = ?").bind(cm[1]).first();
  if (!c) throw new ConnError("That connection isn't one of this app's.", 404);
  if (!cm[2] && m === "GET") return Response.json({ connection: publicConnection(c) });
  if (!cm[2] && m === "DELETE") {
    if (c.provider === "google") {
      try {
        await fetch("https://oauth2.googleapis.com/revoke", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: await unseal(secret, c.refresh_token) }) });
      } catch (e) { console.error(`[sky] revoke ${c.id}: ${e.message}`); }
    }
    await db.prepare("DELETE FROM sky_connections WHERE id = ?").bind(c.id).run();
    return Response.json({ ok: true });
  }
  if (cm[2] && m === "POST") return Response.json(await accessToken(env, options, secret, db, c));
  throw new ConnError("Not found", 404);
}

async function accessToken(env, options, secret, db, c) {
  const at = Date.now();
  if (c.status !== "active") throw new ConnError(`The ${NAMES[c.provider]} account ${c.email} needs to be connected again.`, 409, { reconnect: true });
  let token = c.access_token && c.expires_at - 120_000 > at ? await unseal(secret, c.access_token).catch(() => null) : null;
  let expires = c.expires_at ?? 0;
  if (!token) {
    const keys = await keysOf(env, options, c.provider);
    if (!keys) throw new ConnError(`${NAMES[c.provider]} connections aren't set up for this app.`, 503);
    const body = { grant_type: "refresh_token", refresh_token: await unseal(secret, c.refresh_token), client_id: keys.id, client_secret: keys.secret };
    if (c.provider === "microsoft") body.scope = full("microsoft", short("microsoft", c.scopes)).join(" ");
    const r = await fetch(OAUTH[c.provider].token, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
    const t = await r.json().catch(() => ({}));
    if (!r.ok || !t.access_token) {
      if (t.error === "invalid_grant") {
        const why = `${NAMES[c.provider]} refused the saved access (it was revoked, the password changed, or it expired).`;
        await db.prepare("UPDATE sky_connections SET status = 'revoked', error = ?, access_token = NULL, updated_at = ? WHERE id = ?").bind(why, at, c.id).run();
        throw new ConnError(`The ${NAMES[c.provider]} account ${c.email} needs to be connected again: ${why}`, 409, { reconnect: true });
      }
      throw new ConnError(`${NAMES[c.provider]} didn't answer the token refresh (${t.error || r.status}). Try again in a minute.`, 502);
    }
    token = t.access_token;
    expires = at + (t.expires_in ?? 3600) * 1000;
    await db.prepare("UPDATE sky_connections SET access_token = ?, expires_at = ?, refresh_token = COALESCE(?, refresh_token), used_at = ?, updated_at = ? WHERE id = ?")
      .bind(await seal(secret, token), expires, t.refresh_token ? await seal(secret, t.refresh_token) : null, at, at, c.id).run();
  } else {
    await db.prepare("UPDATE sky_connections SET used_at = ? WHERE id = ?").bind(at, c.id).run();
  }
  return { access_token: token, token_type: "Bearer", expires_at: expires, provider: c.provider, email: c.email, scopes: short(c.provider, c.scopes) };
}

// ---------------------------------------------------------------- the browser part (withSky forwards it to Sky)

const msgPage = (title, msg, status = 400) => new Response(
  `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>${title}</title><body style="font:16px system-ui;max-width:420px;margin:14vh auto;padding:0 16px"><h1 style="font-size:1.3rem">${title}</h1><p>${msg.replace(/[&<>"']/g, "")}</p>`,
  { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });

function back(p, params, secure) {
  const to = new URL(p.redirect);
  for (const [k, v] of Object.entries(params)) to.searchParams.set(k, v);
  if (p.state) to.searchParams.set("state", p.state);
  const h = new Headers({ location: to.toString(), "cache-control": "no-store", "referrer-policy": "no-referrer" });
  h.append("set-cookie", `${COOKIE}=; Path=${CONNECT_PATH}; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
  return new Response(null, { status: 303, headers: h });
}

/**
 * /_sky/console/connect and its callbacks, from withSky: `sub` is the path after /_sky/console/connect, `origin` the
 * app's origin as the browser sees it.
 */
export async function connectPage(req, env, options, sub, search, origin) {
  const { secret, db } = await ctxOf(env, options);
  const q = new URLSearchParams(search);
  const secure = origin.startsWith("https:") ? "; Secure" : "";
  if (sub === "" || sub === "/") {
    const p = await verify(secret, q.get("t"), "connect");
    if (!p || !isProvider(p.provider)) return msgPage("Link expired", "This connect link has expired. Go back to the app and try again.");
    const keys = await keysOf(env, options, p.provider);
    if (!keys) return back(p, { error: "unavailable", error_description: `${NAMES[p.provider]} connections aren't set up for this app.` }, secure);
    const verifier = b64u(crypto.getRandomValues(new Uint8Array(48))), s = b64u(crypto.getRandomValues(new Uint8Array(24)));
    const challenge = b64u(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(verifier))));
    const to = new URL(OAUTH[p.provider].auth);
    to.search = new URLSearchParams({
      client_id: keys.id, redirect_uri: `${origin}${CONNECT_PATH}/${p.provider}/callback`, response_type: "code",
      scope: full(p.provider, p.scopes).join(" "), state: s, code_challenge: challenge, code_challenge_method: "S256",
      ...OAUTH[p.provider].extra, ...(p.hint ? { login_hint: p.hint } : {}),
    }).toString();
    const pending = await sign(secret, { kind: "connect-pending", provider: p.provider, scopes: p.scopes, redirect: p.redirect, state: p.state, s, verifier }, 600);
    const h = new Headers({ location: to.toString(), "cache-control": "no-store", "referrer-policy": "no-referrer" });
    h.append("set-cookie", `${COOKIE}=${pending}; Path=${CONNECT_PATH}; HttpOnly; SameSite=Lax; Max-Age=600${secure}`);
    return new Response(null, { status: 303, headers: h });
  }

  const cb = /^\/(google|microsoft)\/callback$/.exec(sub);
  if (!cb) return msgPage("Not found", "", 404);
  const provider = cb[1];
  const raw = (req.headers.get("cookie") || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`))?.[1];
  const p = raw ? await verify(secret, raw, "connect-pending") : null;
  if (!p || p.provider !== provider || q.get("state") !== p.s) return msgPage("Can't connect", "This connect request expired or was started in another browser. Go back to the app and try again.");
  if (q.get("error")) return back(p, { error: q.get("error") === "access_denied" ? "access_denied" : "failed", error_description: (q.get("error_description") || `${NAMES[provider]} didn't connect the account.`).slice(0, 300) }, secure);
  const keys = await keysOf(env, options, provider);
  if (!keys || !q.get("code")) return back(p, { error: "failed", error_description: `${NAMES[provider]} didn't send a code. Try again.` }, secure);
  const r = await fetch(OAUTH[provider].token, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: q.get("code"), client_id: keys.id, client_secret: keys.secret, redirect_uri: `${origin}${CONNECT_PATH}/${provider}/callback`, code_verifier: p.verifier }),
  });
  const t = await r.json().catch(() => ({}));
  if (!r.ok || !t.access_token) {
    console.error(`[sky] connect ${provider}: ${r.status} ${t.error} ${t.error_description || ""}`);
    return back(p, { error: "failed", error_description: `${NAMES[provider]} didn't complete the connection (${t.error || r.status}).` }, secure);
  }
  const me = await fetch(provider === "google" ? "https://openidconnect.googleapis.com/v1/userinfo" : "https://graph.microsoft.com/v1.0/me", { headers: { authorization: `Bearer ${t.access_token}` } });
  const d = me.ok ? await me.json().catch(() => ({})) : {};
  const email = String((provider === "google" ? d.email : d.mail || d.userPrincipalName) || "").toLowerCase();
  if (!EMAIL_RE.test(email)) return back(p, { error: "failed", error_description: `Couldn't read which ${NAMES[provider]} account this is.` }, secure);
  const name = String((provider === "google" ? d.name : d.displayName) || "").trim().slice(0, 80) || null;

  await table(db);
  const at = Date.now();
  const existing = await db.prepare("SELECT id, refresh_token FROM sky_connections WHERE provider = ? AND email = ?").bind(provider, email).first();
  if (!t.refresh_token && !existing) return back(p, { error: "failed", error_description: `${NAMES[provider]} didn't allow offline access. Try again.` }, secure);
  const refresh = t.refresh_token ? await seal(secret, t.refresh_token) : existing.refresh_token;
  const id = existing?.id ?? `c-${b64u(crypto.getRandomValues(new Uint8Array(12)))}`;
  await db.prepare(
    `INSERT INTO sky_connections (id, provider, email, name, scopes, refresh_token, access_token, expires_at, status, error, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?)
     ON CONFLICT(provider, email) DO UPDATE SET name = excluded.name, scopes = excluded.scopes, refresh_token = excluded.refresh_token,
       access_token = excluded.access_token, expires_at = excluded.expires_at, status = 'active', error = NULL, updated_at = excluded.updated_at`,
  ).bind(id, provider, email, name, t.scope || full(provider, p.scopes).join(" "), refresh, await seal(secret, t.access_token), at + (t.expires_in ?? 3600) * 1000, at, at).run();
  return back(p, { connection: id }, secure);
}

export const _test = { scopesFor, short, full, seal, unseal };
