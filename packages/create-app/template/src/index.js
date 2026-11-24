// {{name}}: a SleekSky app. One Worker that runs on its own (`npm run dev`) and on the platform, where each customer
// gets their own copy with its own database. Docs: https://apps.sleeksky.com/docs
//
// On the platform it receives APP_ID, CONSOLE_URL and the SKY service binding (its line to the platform: no keys).
// It signs people in with their platform account (sleeksky.json: platform_signin), keeps its own sessions, and
// makes whoever signs in as an owner of the account an owner here. It notices when it's a copy of another app.

const SESSION_DAYS = 30;
const onPlatform = (env) => !!(env.APP_ID && env.SKY);

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;

    if (path === "/_health") {
      await env.DB.prepare("SELECT 1").first();
      return Response.json({ ok: true });
    }
    // Only the platform reaches /_platform/* (outside requests get 404), so there's no token to check.
    if (path.startsWith("/_platform/")) {
      if (!onPlatform(env)) return new Response("Not found", { status: 404 });
      if (path === "/_platform/tick" && req.method === "POST") return tick(env);
      return new Response("Not found", { status: 404 });
    }

    if (path === "/auth/start") return startSignin(req, env, url);
    if (path === "/auth/callback") return finishSignin(req, env, url);
    if (path === "/auth/signout" && req.method === "POST") return signout(req, env);

    const user = await currentUser(req, env);
    if (!user) return Response.redirect(`${url.origin}/auth/start`, 302);
    if (path === "/notes" && req.method === "POST") {
      const text = String((await req.formData()).get("text") || "").trim().slice(0, 2000);
      if (text) await env.DB.prepare("INSERT INTO notes (text, created_by, created_at) VALUES (?, ?, ?)").bind(text, user.email, Date.now()).run();
      return Response.redirect(`${url.origin}/`, 303);
    }
    if (path === "/") return home(env, user);
    return new Response("Not found", { status: 404 });
  },
};

// ---- the platform: GET https://sky/api/app/init says who this app is (cache it; it changes rarely)
let info = null, infoAt = 0;
async function platformInfo(env) {
  if (!onPlatform(env)) return null;
  if (info && Date.now() - infoAt < (info.ttl ?? 300) * 1000) return info;
  const r = await env.SKY.fetch("https://sky/api/app/init");
  if (!r.ok) return info;
  info = await r.json(); infoAt = Date.now();
  await noteCopy(env, info.app.id);
  return info;
}

// Copies: an owner can clone an app, data and all. The copy's init returns its own new id, so a stored id that
// differs means this data came from another app: drop what belonged to the original (sessions, owners).
async function noteCopy(env, id) {
  const stored = await env.DB.prepare("SELECT value FROM settings WHERE key = 'app_id'").first();
  if (stored?.value === id) return;
  if (stored) await env.DB.batch([env.DB.prepare("DELETE FROM sessions"), env.DB.prepare("UPDATE users SET owner = 0")]);
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('app_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(id).run();
}

async function tick(env) {
  // A schedule from sleeksky.json: POST /_platform/tick every hour. Do periodic work here.
  await env.DB.prepare("INSERT INTO ticks (at) VALUES (?)").bind(Date.now()).run();
  return Response.json({ ok: true });
}

// ---- sign-in with the platform (docs: /docs/sign-in)
async function startSignin(req, env, url) {
  if (!onPlatform(env)) {
    // Running on its own: sign in as a local developer, so the app can be tried with `npm run dev`.
    if (env.DEV_SIGNIN !== "1") return new Response("Sign-in isn't set up for this deploy.", { status: 503 });
    return startSession(env, url, { email: "dev@localhost", name: "Developer", owner: true });
  }
  const state = crypto.randomUUID();
  const to = new URL("/auth", env.CONSOLE_URL);
  to.searchParams.set("app", env.APP_ID);
  to.searchParams.set("redirect", `${url.origin}/auth/callback`);
  to.searchParams.set("state", state);
  return new Response(null, { status: 302, headers: { location: to.toString(), "set-cookie": cookie("signin_state", state, 600, url) } });
}

async function finishSignin(req, env, url) {
  const state = url.searchParams.get("state"), code = url.searchParams.get("code");
  if (!onPlatform(env) || !code || !state || state !== readCookie(req, "signin_state")) return new Response("Sign-in failed. Please try again.", { status: 400 });
  const r = await env.SKY.fetch("https://sky/auth/token", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, redirect: `${url.origin}/auth/callback` }),
  });
  if (!r.ok) return new Response("Sign-in failed. Please try again.", { status: 400 });
  const who = await r.json(); // { email, name, owner, staff }
  await platformInfo(env); // notices a copy before anyone signs in to it
  // Who else may use the app is up to you. Here: owners always, anyone already in users.
  const known = await env.DB.prepare("SELECT email FROM users WHERE email = ?").bind(who.email).first();
  if (!who.owner && !known) return new Response(`${who.email} doesn't have access to this app. Ask an owner to add you.`, { status: 403 });
  return startSession(env, url, who);
}

async function startSession(env, url, who) {
  await env.DB.prepare("INSERT INTO users (email, name, owner, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(email) DO UPDATE SET name = excluded.name, owner = excluded.owner")
    .bind(who.email, who.name || null, who.owner ? 1 : 0, Date.now()).run();
  const id = crypto.randomUUID() + crypto.randomUUID();
  await env.DB.prepare("INSERT INTO sessions (id, email, expires_at) VALUES (?, ?, ?)").bind(id, who.email, Date.now() + SESSION_DAYS * 86_400_000).run();
  const headers = new Headers({ location: `${url.origin}/` });
  headers.append("set-cookie", cookie("session", id, SESSION_DAYS * 86_400, url));
  headers.append("set-cookie", cookie("signin_state", "", 0, url));
  return new Response(null, { status: 303, headers });
}

async function signout(req, env) {
  const id = readCookie(req, "session");
  if (id) await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(id).run();
  const url = new URL(req.url);
  return new Response("Signed out.", { headers: { "set-cookie": cookie("session", "", 0, url) } });
}

async function currentUser(req, env) {
  const id = readCookie(req, "session");
  if (!id) return null;
  return env.DB.prepare("SELECT u.email, u.name, u.owner FROM sessions s JOIN users u ON u.email = s.email WHERE s.id = ? AND s.expires_at > ?").bind(id, Date.now()).first();
}

const cookie = (name, value, maxAge, url) =>
  `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${url.protocol === "https:" ? "; Secure" : ""}`;
const readCookie = (req, name) => (req.headers.get("cookie") || "").split(/;\s*/).find((c) => c.startsWith(name + "="))?.slice(name.length + 1) || null;

// ---- the page
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function home(env, user) {
  const p = await platformInfo(env);
  const { results: notes } = await env.DB.prepare("SELECT text, created_by, created_at FROM notes ORDER BY id DESC LIMIT 50").all();
  const title = p?.app?.name || "{{name}}";
  return new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 16px;color:#222}
header{display:flex;justify-content:space-between;align-items:center}textarea{width:100%;min-height:70px;font:inherit}
li{margin:8px 0}small{color:#777}button{font:inherit}</style></head><body>
<header><h1>${esc(title)}</h1><form method="post" action="/auth/signout"><button>Sign out</button></form></header>
<p>Signed in as <b>${esc(user.name || user.email)}</b>${user.owner ? " (owner)" : ""}${p ? "" : " · running on its own"}.</p>
<form method="post" action="/notes"><textarea name="text" placeholder="Write a note"></textarea><button>Add note</button></form>
<ul>${notes.map((n) => `<li>${esc(n.text)}<br><small>${esc(n.created_by)} · ${new Date(n.created_at).toLocaleString()}</small></li>`).join("")}</ul>
</body></html>`, { headers: { "content-type": "text/html; charset=utf-8" } });
}
