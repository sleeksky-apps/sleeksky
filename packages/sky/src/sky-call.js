// Signed calls from the platform into an app (docs/sky-users.md §8): POST /_sky/users and GET /_sky/roles.
//
// Header:  x-sky-signature: t=<unix seconds>,v1=<hex HMAC-SHA256(key, "<t>.<METHOD> <path>.<body>")>
// Key:     the UTF-8 bytes of the app's SKY_CALL_KEY. On the platform the controller sets SKY_CALL_KEY on every deploy
//          (hex HMAC-SHA256(its master key, "sky-call:<app id>")). Off the platform it's derived from SKY_SECRET (or the
//          development secret with DEV_SIGNIN=1 on a local address) like a `random` secret: hex HMAC-SHA256(SKY_SECRET,
//          "sleeksky-secret:SKY_CALL_KEY"), unless env sets SKY_CALL_KEY itself.
// A signature is good for 5 minutes either side of its timestamp.

import { DEV_SECRET } from "./tokens.js";
import { rolesAnswer, teamValue } from "./team.js";

export const SIGNATURE_HEADER = "x-sky-signature";
export const SKY_CALL_WINDOW = 300;
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const hmac = async (key, text) =>
  hex(await crypto.subtle.sign("HMAC", await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), enc.encode(text)));

/** The key platform calls are signed with: env.SKY_CALL_KEY, or (off the platform) derived from SKY_SECRET. null = none. */
export async function skyCallKey(env, local = false) {
  if (env.SKY_CALL_KEY) return env.SKY_CALL_KEY;
  if (env.APP_ID) return null;
  const base = env.SKY_SECRET || (local && env.DEV_SIGNIN === "1" ? DEV_SECRET : null);
  return base ? hmac(base, "sleeksky-secret:SKY_CALL_KEY") : null;
}

const payload = (t, method, path, body) => `${t}.${String(method).toUpperCase()} ${path}.${body}`;

/** The x-sky-signature value for a call (path: the URL's pathname, body: the exact request body text). */
export async function signSkyCall(key, { method = "POST", path, body = "", now = Date.now() }) {
  const t = Math.floor(now / 1000);
  return `t=${t},v1=${await hmac(key, payload(t, method, path, body))}`;
}

/** Whether `header` is a good, current signature of this call. */
export async function verifySkyCall(key, header, { method = "POST", path, body = "", now = Date.now() }) {
  if (!key || !header) return false;
  const parts = Object.fromEntries(String(header).split(",").map((p) => p.trim().split("=", 2)));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !/^[0-9a-f]{64}$/.test(parts.v1 || "")) return false;
  if (Math.abs(now / 1000 - t) > SKY_CALL_WINDOW) return false;
  const want = await hmac(key, payload(t, method, path, body));
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ parts.v1.charCodeAt(i);
  return diff === 0;
}

// The platform role older platforms send (and still send beside `team`). admin: an app admin from the account.
const ROLES = ["owner", "admin", "staff", "member"];
// upsert: a team member has access (or the owner who set the app up). team_left: removed from the team or lost this
// app's access (drop roles that came from the team). remove: blocked by the account (end their sessions).
const OPS = ["upsert", "team_left", "remove"];
const HANDLER = { upsert: "upsert", team_left: "teamLeft", remove: "remove" };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Checks a /_sky/users body; returns { op, user, team, reason } or a string saying what's wrong. */
export function usersBody(b) {
  if (!b || typeof b !== "object") return "Send a JSON object.";
  if (!OPS.includes(b.op)) return `op must be one of ${OPS.join(", ")}`;
  if (b.reason != null && typeof b.reason !== "string") return "reason must be text";
  if (b.op !== "upsert") {
    // { op, platform_user_id, email, reason }
    const id = b.platform_user_id, email = String(b.email ?? "").trim().toLowerCase();
    if (typeof id !== "string" && typeof id !== "number") return "platform_user_id is required";
    if (email && (!EMAIL.test(email) || email.length > 254)) return "email must be an email address";
    return { op: b.op, reason: b.reason ?? null, user: { platform_user_id: String(id), email: email || null }, team: null };
  }
  const u = b.user;
  if (!u || typeof u !== "object") return "user is required";
  const email = String(u.email ?? "").trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 254) return "user.email must be an email address";
  if (!ROLES.includes(u.role)) return `user.role must be one of ${ROLES.join(", ")}`;
  if (u.name != null && typeof u.name !== "string") return "user.name must be text";
  if (u.platform_user_id != null && typeof u.platform_user_id !== "string" && typeof u.platform_user_id !== "number") return "user.platform_user_id must be text";
  // undefined: an older platform that doesn't send team (use role); null: not on the team.
  const team = b.team === undefined ? undefined : teamValue(b.team);
  if (typeof team === "string") return team;
  return {
    op: b.op, reason: b.reason ?? null, team,
    user: { email, name: (u.name ?? "").slice(0, 200), platform_user_id: u.platform_user_id == null ? null : String(u.platform_user_id), role: u.role },
  };
}

const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** POST /_sky/users, as withSky serves it. `users`: withSky's option; `key`: skyCallKey's. */
export async function serveUsers(req, env, users, key) {
  if (!users || typeof users.upsert !== "function") return new Response("Not found", { status: 404 });
  if (req.method !== "POST") return jsonRes({ ok: false, error: "Use POST." }, 405);
  const url = new URL(req.url), body = await req.text();
  if (!(await verifySkyCall(key, req.headers.get(SIGNATURE_HEADER), { method: "POST", path: url.pathname, body })))
    return jsonRes({ ok: false, error: "Bad or missing x-sky-signature." }, 401);
  let parsed;
  try { parsed = JSON.parse(body); } catch { return jsonRes({ ok: false, error: "Send JSON." }, 400); }
  const v = usersBody(parsed);
  if (typeof v === "string") return jsonRes({ ok: false, error: v }, 400);
  // An app without a handler for team_left or remove says so (the platform records it), rather than ignoring it.
  const fn = users[HANDLER[v.op]];
  if (typeof fn !== "function") return jsonRes({ ok: false, error: `This app doesn't handle ${v.op} yet.` }, 501);
  try {
    const r = await fn.call(users, env, v.op === "upsert" ? { ...v.user, team: v.team, reason: v.reason } : { ...v.user, reason: v.reason });
    if (r && r.ok === false) return jsonRes({ ok: false, error: String(r.error || "The app refused.") }, 422);
    return jsonRes({ ok: true });
  } catch (e) {
    return jsonRes({ ok: false, error: String(e?.message || e).slice(0, 300) }, 500);
  }
}

/** GET /_sky/roles, as withSky serves it: the app's roles for team members ({ team_roles }). Signed like /_sky/users. */
export async function serveRoles(req, roles, key) {
  if (!roles || !Array.isArray(roles.list)) return new Response("Not found", { status: 404 });
  if (req.method !== "GET") return jsonRes({ ok: false, error: "Use GET." }, 405);
  const url = new URL(req.url);
  if (!(await verifySkyCall(key, req.headers.get(SIGNATURE_HEADER), { method: "GET", path: url.pathname, body: "" })))
    return jsonRes({ ok: false, error: "Bad or missing x-sky-signature." }, 401);
  return jsonRes(rolesAnswer(roles));
}

/**
 * Call an app's /_sky/users as the platform would: for the stand-in, scripts and tests (sleeksky dev).
 * `appUrl`: the app's origin (http://localhost:8787); `key`: its SKY_CALL_KEY (skyCallKey). Returns the Response.
 */
export async function callSkyUsers(appUrl, key, user, { reason = "dev", op = "upsert", team, fetch: f = fetch } = {}) {
  const path = "/_sky/users";
  const body = JSON.stringify(op === "upsert" ? { op, user, ...(team !== undefined ? { team } : {}), reason } : { op, platform_user_id: user.platform_user_id, email: user.email, reason });
  return f(new URL(path, appUrl).toString(), {
    method: "POST", body, headers: { "content-type": "application/json", [SIGNATURE_HEADER]: await signSkyCall(key, { path, body }) },
  });
}
