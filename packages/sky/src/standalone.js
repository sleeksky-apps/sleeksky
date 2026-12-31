// @sleeksky/sky/standalone: the platform's side of SKY, for an app running on its own (local development, or a
// self-hosted deploy), so the app's code is the same with and without the platform. PLAN-sky-stub.md.
//
//   // src/index.js
//   import { withSky } from "@sleeksky/sky/standalone";
//   import manifest from "../sleeksky.json";
//   export { Sky } from "@sleeksky/sky/standalone";
//   export default withSky(app, { schedules: manifest.schedules });
//
//   // wrangler.jsonc (only for running on its own: the platform sets its own SKY and never reads this file)
//   "services": [{ "binding": "SKY", "service": "<this worker's name>", "entrypoint": "Sky" }],
//   "triggers": { "crons": ["*/15 * * * *"] }
//
// - Sky: a WorkerEntrypoint answering the SKY calls (https://sky/... and the platform services' URLs) with the app's
//   own keys. createSky({ keys, mail, name }) makes one with options.
// - Vectors: a WorkerEntrypoint standing in for the platform's vector storage (resources.vectorize), over env.DB.
// - Github: a WorkerEntrypoint standing in for the platform's `github` binding (github-local.js).
// - withSky: wraps the app's default export. Off the platform it serves the sign-in page apps send people to
//   (CONSOLE_URL/auth), refuses outside requests to /_sky/*, and runs sleeksky.json schedules from a cron. On the
//   platform (APP_ID set) it changes nothing.

import { GITHUB_PATH, serveGithub } from "./github.js";
import { githubLocal } from "./github-local.js";
import { PAYMENTS_PATH, paymentsStandin, servePayments } from "./payments.js";
import { WorkerEntrypoint } from "cloudflare:workers";
import { scopeSql } from "./scope-sql.js";
import { CONNECT_PATH, ConnError, connectPage, connectionsApi } from "./connections.js";
import { DEV_SECRET, MCP_STANDIN, devSignin, isLocal, isOwner, secretOf, sign, verify } from "./tokens.js";
import { mcpStandin } from "./mcp-standin.js";
import { wrapShared } from "./shared-local.js";
import { vectorsLocal } from "./vectors-local.js";
import { meterResponse, usageLocal } from "./usage-local.js";
import { LOCATION_PATH, locationReady, locationTicketLocal, serveLocation } from "./location-local.js";
import { SIGNATURE_HEADER, callSkyUsers, serveRoles, serveUsers, signSkyCall, skyCallKey } from "./sky-call.js";
import {
  ALLOWANCE_USED, accountName, LOCAL_MAIL_DOMAIN, LOCAL_PATH, LocalError, appOrigin, consoleUrl, convDomain, knowOrigin, localAllowance, localApi, localConsole,
  localMode, mailable, outOfCredit, recordMail, seeOrigin, teamOf,
} from "./local.js";
export { signSkyCall, verifySkyCall, skyCallKey, callSkyUsers, SIGNATURE_HEADER } from "./sky-call.js";
export { applyTeam, mayChangeRole, rolesAnswer, startingRole, teamValue } from "./team.js";
import {
  MCP_TTL, SESSION_HEADER, SESSION_TTL, TOKEN_HEADER, interfaceOf, modeRefusal, needsRenewal, parseTtl, peekClaims,
  readUserToken, renewals, sessionCookie, signUserToken, signingKey, userSettings,
} from "./users.js";
import { seoDataAllowed, seoDataModel } from "./seo-data.js";

class HttpError extends Error {
  constructor(message, status = 400, code, action) { super(message); this.status = status; this.code = code; this.action = action; }
}

// ---------------------------------------------------------------- user tokens (docs/sky-users.md), as the platform makes them

// Signed with a key derived from SKY_SECRET (or the development secret). Off the platform nothing is stored: a
// signed-out session stays valid until it expires, and there are no other people to remove.
const userSecret = (env) => `${env.SKY_SECRET || DEV_SECRET}:user-token`;
const appIdOf = (env) => env.SKY_APP_ID || "local";

async function mintUser(env, who, x) {
  const iat = Math.floor(Date.now() / 1000);
  const claims = {
    iss: "sky", aud: appIdOf(env), sub: String(who.sub ?? 0), email: who.email, name: who.name || "", role: who.role || (who.owner ? "owner" : "member"),
    dev: !!(who.dev ?? who.owner), sid: x.sid, kind: x.kind, ...(x.via ? { via: x.via } : {}), ...(x.grant ? { grant: x.grant } : {}),
    ...(x.purpose ? { purpose: x.purpose } : {}), iat, exp: iat + x.ttl,
  };
  return { token: await signUserToken(claims, userSecret(env)), expires_at: claims.exp * 1000 };
}

/** An MCP call's token, for the stand-in's MCP (mcp-standin.js). */
export const mcpUserToken = async (env, t) => (await mintUser(env, { email: t.email, name: t.name, role: t.role === "user" ? "member" : t.role, owner: t.role === "owner" }, { kind: "mcp", sid: "local", ttl: MCP_TTL, via: `mcp:${t.client || "AI assistant"}` })).token;

/** The person on a SKY call, checked like the platform does (minus ended sessions); null for a call as the app. */
async function callerOf(env, req) {
  const raw = req.headers.get(TOKEN_HEADER);
  if (!raw) return null;
  const c = await readUserToken(raw, (await signingKey(userSecret(env))).publicKey);
  if (!c) {
    const p = peekClaims(raw);
    if (p?.exp && p.exp * 1000 <= Date.now()) throw new HttpError("The person's token has expired. Sign them in again.", 401, "user_expired", { signin: true });
    throw new HttpError("The person's token isn't valid.", 401, "user_invalid", { signin: true });
  }
  if (c.aud !== appIdOf(env)) throw new HttpError("That token is for another app.", 401, "user_invalid", { signin: true });
  return c;
}
/**
 * The platform's `github` binding, for local development: bind GITHUB to this Worker's own "Github" entrypoint. It's an
 * entrypoint, not something withSky adds to env, so Durable Objects and workflows have it too. The account's side is
 * the local console's Repositories tab (github-local.js).
 */
export class Github extends WorkerEntrypoint {
  #gh() {
    return githubLocal(this.env, async (as) => {
      const c = await callerOf(this.env, new Request("https://sky/", { headers: as ? { [TOKEN_HEADER]: String(as) } : {} }));
      if (!c) throw new HttpError("Say who is asking: pass the person's token.", 401);
      return c.email;
    });
  }
  status() { return this.#gh().status(); }
  repos(opts) { return this.#gh().repos(opts); }
  connectUrl(input, as) { return this.#gh().connectUrl(input, as); }
  link(input, as) { return this.#gh().link(input, as); }
  unlink(id, as) { return this.#gh().unlink(id, as); }
  head(id) { return this.#gh().head(id); }
  archive(id, sha) { return this.#gh().archive(id, sha); }
}

// Reports sent here (reportProblem), newest first, kept in memory until the Worker restarts (myReports reads them).
const localReports = [];
// Preferences (prefs), in memory until the Worker restarts: by app, person, scope and namespace. On its own the app has
// no account or product, so every scope is kept (for trying them out); the platform's rules otherwise (src/prefs.ts there).
const localPrefs = new Map();
const PREF_SCOPES = ["global", "account", "product"], PREF_KEY = /^[A-Za-z0-9_-]{1,64}$/, SKY_APP_WRITABLE = ["theme", "locale", "timezone"];
// Extra address slugs per app id (/api/app/slugs), with the platform's rules (sky-controller src/core.ts appSlugsProblem).
const appSlugs = new Map();
const SLUG_RESERVED = new Set([
  "www", "app", "api", "admin", "origin", "domains", "preview", "mail", "auth", "status", "help", "docs", "blog",
  "support", "billing", "dashboard", "console", "controller", "static", "assets", "cdn", "dev", "staging", "test",
  "login", "signin", "account", "accounts", "official", "security", "verify",
]);
function appSlugsProblem(slugs) {
  if (!Array.isArray(slugs)) return "slugs must be a list of strings.";
  if (slugs.length > 25) return "At most 25 slugs per app.";
  for (const s of slugs) {
    if (typeof s !== "string") return "slugs must be a list of strings.";
    const why = !s ? "Enter an address prefix." : s.length < 3 ? "Use at least 3 characters." : s.length > 20 ? "Use 20 characters or fewer."
      : !/^[a-z0-9]+(-[a-z0-9]+)?$/.test(s) ? "Use lowercase letters and numbers, with at most one dash between two words."
      : /^[0-9-]+$/.test(s) ? "Include at least one letter." : SLUG_RESERVED.has(s) || s.startsWith("sleeksky") ? "That prefix is reserved. Try another." : null;
    if (why) return `${s || "(empty)"}: ${why}`;
  }
  return null;
}

const json = (data, status = 200) => Response.json(data, { status });
const readJson = async (req) => { try { return await req.json(); } catch { return {}; } };
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// ---------------------------------------------------------------- keys and mail

/**
 * The app's own keys for the platform services. Default: env vars. Pass `keys(env)` to createSky when the app keeps
 * them somewhere else (its settings table). Returns { openrouter?: string, dataforseo?: { login, password } or the
 * base64 of "login:password", maps?: a Google Maps key }.
 */
const envKeys = (env) => ({
  openrouter: env.OPENROUTER_API_KEY || null,
  maps: env.GOOGLE_MAPS_KEY || null,
  dataforseo: env.DATAFORSEO_LOGIN && env.DATAFORSEO_PASSWORD ? { login: env.DATAFORSEO_LOGIN, password: env.DATAFORSEO_PASSWORD } : null,
});

/** Default mail: Resend with RESEND_API_KEY and MAIL_FROM; otherwise, on a local address, the message is logged. */
async function defaultMail(env, msg) {
  if (env.RESEND_API_KEY && env.MAIL_FROM) {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({
        from: msg.fromName ? `${msg.fromName.replace(/["<>]/g, "")} <${msg.from || env.MAIL_FROM}>` : msg.from || env.MAIL_FROM,
        to: [].concat(msg.to), subject: msg.subject,
        ...(msg.text ? { text: msg.text } : {}), ...(msg.html ? { html: msg.html } : {}), ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
        ...(msg.headers ? { headers: msg.headers } : {}),
      }),
    });
    if (!r.ok) throw new HttpError(`Couldn't send the email (Resend answered ${r.status}).`, 502);
    return;
  }
  if (msg.local) {
    console.log(`[sky] email${msg.from ? ` from ${msg.from}` : ""} to ${msg.to}: ${msg.subject}\n${msg.text}${localMode(env) ? `\n(see it in the local console: ${consoleUrl(env, "email")})` : ""}`);
    return;
  }
  throw new HttpError("This app can't send email: set RESEND_API_KEY and MAIL_FROM, or pass mail() to createSky.", 503);
}

// A few emails per address per isolate, so the sign-in page can't be used to flood someone's inbox.
const sent = new Map();
function mailAllowed(to) {
  const now = Date.now(), recent = (sent.get(to) || []).filter((t) => now - t < 600_000);
  if (recent.length >= 3) return false;
  sent.set(to, [...recent, now]);
  return true;
}

/** A Message-ID as mail clients write it, <id@host>, for threading replies. */
const MSG_ID = /^<[^<>\s@]+@[^<>\s@]+>$/;

/** The checks every app email gets on the platform: up to 10 recipients, a subject, a body up to 256 KB. */
function appMessage(env, b) {
  const to = [...new Set([].concat(b.to ?? []).map((e) => String(e || "").trim().toLowerCase()))];
  if (!to.length || !to.every((e) => mailable(env, e))) throw new HttpError("to must be one or more email addresses");
  if (to.length > 10) throw new HttpError("At most 10 recipients per email.");
  const line = (s, max) => String(s ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, max);
  const subject = line(b.subject, 200), text = b.text == null ? "" : String(b.text), html = b.html == null ? "" : String(b.html);
  if (!subject || !(text || html)) throw new HttpError("subject and text or html are required");
  if (text.length + html.length > 256_000) throw new HttpError("The email is too long.", 413);
  return { to, subject, text, html, fromName: line(b.fromName, 80) };
}

// ---------------------------------------------------------------- agent apps (docs/mcp-client.md)

/**
 * The apps an agent app may use here. On the platform they're the person's "Your apps"; running on its own the
 * stand-in can't know them, so they're named: createSky({ agentApps(env) }) or SKY_AGENT_APPS, a JSON list of
 * { id, name, url, product?, color?, icon?, role?, secret? }. url is the app's own address (its MCP server is
 * <url>/_mcp, served by its withSky); secret is its SKY_SECRET, needed unless both run with development sign-in.
 */
async function agentApps(env, options) {
  let list = options.agentApps ? await options.agentApps(env) : env.SKY_AGENT_APPS;
  if (typeof list === "string") { try { list = JSON.parse(list); } catch { throw new HttpError("SKY_AGENT_APPS isn't valid JSON.", 500); } }
  return (Array.isArray(list) ? list : []).filter((a) => a && a.id && a.url).map((a) => ({ ...a, id: String(a.id), url: String(a.url).replace(/\/+$/, "") }));
}

async function agentApi(req, env, options, path, caller) {
  if (!caller) throw new HttpError("Agent calls are made as a person.", 401, "user_required", { signin: true });
  const apps = await agentApps(env, options);
  if (path === "/api/app/agent/apps" && req.method === "GET") {
    return json({
      user: { email: caller.email, name: caller.name || null },
      apps: apps.map((a) => ({ id: a.id, name: a.name || a.id, product: a.product ?? null, color: a.color ?? null, icon: a.icon ?? null, url: a.url, account: null, role: a.role || "owner", mcp: true })),
      accounts: [],
    });
  }
  // A problem the agent noticed in one of the apps (reportAppProblem): logged here; an issue on that app on the platform.
  const rp = /^\/api\/app\/agent\/report\/([^/]+)$/.exec(path);
  if (rp && req.method === "POST") {
    if (!apps.some((a) => a.id === rp[1])) throw new HttpError("That app isn't one this person can use here.", 404);
    const b = await readJson(req);
    if (!["bug", "annoyance", "idea"].includes(b.type) || String(b.text || "").trim().length < 5) throw new HttpError("Send a type (bug, annoyance or idea) and what happened.");
    console.log(`[sky] AI report on ${rp[1]} (${b.type}${b.tool ? `, ${b.tool}` : ""}) for ${caller.email}: ${String(b.text).trim()}`);
    return json({ ok: true, id: "a_local" }, 201);
  }
  const m = /^\/api\/app\/agent\/mcp\/([^/]+)(?:\/([a-z0-9-]{1,64}))?\/?$/.exec(path);
  if (!m || !["GET", "POST", "DELETE"].includes(req.method)) throw new HttpError("Not found", 404);
  const app = apps.find((a) => a.id === decodeURIComponent(m[1]));
  if (!app) throw new HttpError("That app isn't one of yours.", 404);
  // The app's stand-in (mcp-standin.js) takes an access token it signed; here we sign it with its secret, as the
  // platform does with its own keys, for the same person, marked as this agent's call.
  const origin = new URL(app.url).origin;
  const secret = app.secret || secretOf(env, devSignin(env, app.url));
  if (!secret) throw new HttpError(`Set "secret" for ${app.name || app.id} in SKY_AGENT_APPS (its SKY_SECRET).`, 500);
  const agent = options.name || env.APP_NAME || "Agent app";
  const resource = `${origin}/_mcp${m[2] ? "/" + m[2] : ""}`;
  const access = await sign(secret, {
    kind: "mcp-access", origin, client: "agent", clientName: agent, via: `agent:${agent}`, resource,
    email: caller.email, name: caller.name || "", role: caller.role === "member" ? "user" : caller.role, grant: caller.sid,
  }, 300);
  const headers = new Headers({ authorization: `Bearer ${access}` });
  for (const h of ["content-type", "accept", "mcp-protocol-version", "mcp-session-id", "last-event-id"]) { const v = req.headers.get(h); if (v) headers.set(h, v); }
  let res;
  try {
    res = await fetch(resource, { method: req.method, headers, body: req.method === "POST" ? await req.arrayBuffer() : undefined });
  } catch (e) {
    throw new HttpError(`${app.name || app.id} isn't answering at ${app.url}. Is it running?`, 502);
  }
  // Unchanged: JSON or a stream, with its mcp-session-id.
  const out = new Headers();
  for (const h of ["content-type", "mcp-session-id", "cache-control"]) { const v = res.headers.get(h); if (v) out.set(h, v); }
  return new Response(res.body, { status: res.status, headers: out });
}

// ---------------------------------------------------------------- the Sky entrypoint

const SERVICES = {
  "openrouter.ai": {
    name: "openrouter",
    prefix: "/api/v1/",
    allow: (m, p) => m === "POST" && (p === "chat/completions" || p === "embeddings"),
    auth: (k) => k.openrouter && `Bearer ${k.openrouter}`,
    // Like the platform's AI proxy: chat completions always report their usage (tokens and cost).
    body: (p, buf) => {
      if (p !== "chat/completions") return buf;
      try { return JSON.stringify({ ...JSON.parse(new TextDecoder().decode(buf)), usage: { include: true } }); } catch { return buf; }
    },
  },
  "api.dataforseo.com": {
    name: "dataforseo",
    prefix: "/v3/",
    // Any endpoint but the account-wide ones, as on the platform (sky-controller/src/proxy.ts).
    allow: seoDataAllowed,
    // Reading results already paid for needs no balance.
    free: (m) => m === "GET",
    auth: (k) => k.dataforseo && `Basic ${typeof k.dataforseo === "string" ? k.dataforseo : btoa(`${k.dataforseo.login}:${k.dataforseo.password}`)}`,
  },
};
const MAX_BODY = 256 * 1024;

async function handle(req, env, options) {
  if (env.APP_ID) throw new HttpError("This is the stand-in for running on its own; on the platform, SKY is the platform's.", 403);
  const url = new URL(req.url), m = req.method, path = url.pathname;
  await knowOrigin(env);
  const keysOf = async () => (options.keys ? (await options.keys(env)) ?? {} : envKeys(env));

  // Who the call is for, and whether the interface needs a person (the manifest's sky.users, via createSky({ users })).
  const caller = await callerOf(env, req);
  const iface = interfaceOf(url.hostname, m, path);
  if (iface) {
    const no = modeRefusal(userSettings(options.users)[iface], caller?.kind ?? null);
    if (no) throw new HttpError(no.error, no.status, no.code, no.status === 401 ? { signin: true } : undefined);
  }

  // Platform services at their own URLs, with the app's own keys.
  const svc = SERVICES[url.hostname];
  if (svc) {
    // The local console's usage balance: at $0, paid calls are refused as on the platform.
    if (!svc.free?.(m) && localMode(env) && (await outOfCredit(env))) throw new HttpError(ALLOWANCE_USED, 402);
    const sub = path.startsWith(svc.prefix) ? path.slice(svc.prefix.length) : null;
    if (sub === null || !svc.allow(m, sub)) throw new HttpError(`That ${svc.name} endpoint isn't available.`, 404);
    const auth = svc.auth(await keysOf());
    if (!auth) throw new HttpError(`No ${svc.name} key is set up for this app.`, 503);
    const body = await req.arrayBuffer();
    if (body.byteLength > MAX_BODY) throw new HttpError("Request body too large.", 413);
    // Whatever key the app sent is dropped, as on the platform.
    const res = await fetch(req.url, { method: m, headers: { authorization: auth, "content-type": req.headers.get("content-type") || "application/json" }, body: m === "GET" ? undefined : svc.body ? svc.body(sub, body) : body });
    // Metered like the platform's gateway, so GET /api/app/usage has something to report.
    if (svc.name === "dataforseo" || sub === "chat/completions" || sub === "embeddings") {
      let model = "";
      if (svc.name === "dataforseo") model = seoDataModel(sub);
      else try { model = JSON.parse(new TextDecoder().decode(body)).model || ""; } catch { /* not JSON */ }
      return meterResponse(env.DB, svc.name, model, res, caller);
    }
    return res;
  }
  if (url.hostname !== "sky") throw new HttpError("That service isn't available through SKY.", 404);

  if (path === "/api/app/init" && m === "GET") {
    const keys = await keysOf(), services = [];
    if (keys.openrouter) services.push("ai");
    if (keys.dataforseo) services.push("dataforseo");
    if (locationReady(env, keys.maps)) services.push("location");
    return json({
      app: { id: env.SKY_APP_ID || "local", name: options.name || env.APP_NAME || "My app", subdomain: null, product: null, account: null, account_name: await accountName(env) },
      // A short ttl: answering is local and cheap, and a key saved in the app's settings should show up soon.
      services, allowance: localMode(env) ? await localAllowance(env) : null, storage: "ok", managed: [], ttl: 30,
      users: userSettings(options.users), user_token_key: (await signingKey(userSecret(env))).publicKey,
      // Where the app's mail comes from here (the platform names its own addresses; null: not set up). Locally, the
      // local console catches it, so both are there: noreply@inbox.localhost and *@inbox.localhost unless set.
      mail: {
        transactional: env.MAIL_FROM || (localMode(env) ? `noreply@${LOCAL_MAIL_DOMAIN}` : null),
        conversational: convDomain(env) ? `*@${convDomain(env)}` : null,
      },
      // Where coworkers are added: the local console's Team tab.
      ...(localMode(env) ? { console: { team: consoleUrl(env, "team") } } : {}),
    });
  }

  if (path === "/auth/token" && m === "POST") {
    const b = await readJson(req);
    const redirect = String(b.redirect || "");
    let dev = false;
    try { dev = devSignin(env, redirect); } catch { throw new HttpError("redirect is required"); }
    const secret = secretOf(env, dev);
    const p = secret && (await verify(secret, b.code, "auth"));
    if (!p || p.redirect !== redirect) throw new HttpError("That sign-in code isn't valid, or has expired. Please sign in again.", 400);
    const session = await mintUser(env, { email: p.email, name: p.name, owner: !!p.owner }, { kind: "session", sid: "local", ttl: SESSION_TTL });
    // Off the platform the owners (OWNER_EMAILS) are the team; everyone else is the app's own user. Locally, the people
    // added in the local console's Team tab have the place it gives them.
    const placed = localMode(env) ? await teamOf(env, p.email) : undefined;
    const team = placed !== undefined ? placed : p.owner ? { account_role: "owner", access: true, initial_role: null } : null;
    return json({ email: p.email, name: p.name ?? null, platform_user_id: null, team, owner: !!p.owner, staff: false, session: { value: session.token, expires_at: session.expires_at } });
  }

  // Signing out: nothing is stored here, so there's nothing to end; the app clears its cookie.
  if (path === "/auth/signout" && m === "POST") return json({ ok: true });

  if (path === "/api/app/jobs/token" && m === "POST") {
    const b = await readJson(req);
    const purpose = String(b.purpose ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80);
    if (!purpose) throw new HttpError('purpose is required: a short label for the work, such as "build g_352f".');
    const ttl = parseTtl(b.ttl ?? "1h");
    if (!ttl) throw new HttpError('ttl must be like "30m", "2h" or "7d" (30 days at most).');
    const via = caller.kind === "session" ? "session" : caller.via ?? caller.kind;
    return json(await mintUser(env, caller, { kind: "job", sid: caller.sid, ttl, via, ...(caller.grant ? { grant: caller.grant } : {}), purpose }));
  }

  if (path === "/api/app/mail/signin-code" && m === "POST") {
    const b = await readJson(req);
    const email = String(b.email || "").trim().toLowerCase(), code = String(b.code || "");
    if (!mailable(env, email) || !/^\d{6}$/.test(code)) throw new HttpError("email and a 6-digit code are required");
    if (!mailAllowed(email)) throw new HttpError("Too many codes for that email. Wait a few minutes and try again.", 429);
    const site = String(b.siteName || options.name || env.APP_NAME || "this app").replace(/[\r\n]+/g, " ").slice(0, 80);
    const msg = {
      to: email, subject: `${code} is your sign-in code for ${site}`, local: localMode(env), kind: "signin",
      text: `Your code to sign in to ${site} is:\n\n${code}\n\nIt works for 10 minutes. If you didn't ask for it, you can ignore this email.`,
    };
    if (localMode(env)) await recordMail(env, { ...msg, fromName: site });
    await (options.mail ?? defaultMail)(env, msg);
    return json({ ok: true });
  }

  // Mail from the app, with the platform's checks and limits so an app behaves the same in both places. On the
  // platform, transactional mail comes from noreply+<subdomain>@mail.sleeksky.app and conversational mail from
  // <from>--<subdomain>@sleeksky.app; here, from MAIL_FROM and <from>@MAIL_CONVERSATION_DOMAIN (or through options.mail).
  // A person's report (reportProblem): on the platform it becomes an issue on admin.sleeksky.com. Here it's only logged.
  if (path === "/api/app/issues/report" && m === "POST") {
    if (!caller) throw new HttpError("Sign in to send a report.", 401, "user_required", { signin: true });
    const b = await readJson(req);
    if (!["bug", "annoyance", "idea"].includes(b.type)) throw new HttpError("type is bug, annoyance or idea.");
    if (String(b.text || "").trim().length < 5) throw new HttpError("Say what happened, in a few words at least.");
    const text = String(b.text).trim(), id = `r_local_${localReports.length + 1}`, ref = `SKY-L${String(localReports.length + 1).padStart(4, "0")}`;
    // One picture, as on the platform: PNG, JPEG or WebP under 5 MB (kept here as sent; the platform re-encodes it).
    let image = null;
    if (b.image && b.from !== "ai") {
      if (!["image/png", "image/jpeg", "image/webp"].includes(b.image.type)) throw new HttpError("The image must be a PNG, JPEG or WebP.");
      if (String(b.image.data || "").length > 7_000_000) throw new HttpError("The image must be under 5 MB.");
      image = { type: b.image.type, data: String(b.image.data) };
    }
    console.log(`[sky] report (${b.type}) from ${caller.email}${image ? " with an image" : ""}: ${text}`);
    const now = Date.now();
    // The platform classifies a report when it arrives and tells the person; here the first update is a fixed one.
    localReports.unshift({ app: appIdOf(env), email: caller.email, id, ref, type: b.type, text, sent_at: now, state: "open", fixed_in: null, reason: null, imageData: image,
      updates: [{ at: now, message: "Thanks, we've received your report and will look at it. (Local stand-in: nobody works on reports here.)" }] });
    return json({ ok: true, id }, 201);
  }
  // The person's preferences (prefs): GET /api/app/prefs, PATCH /api/app/prefs/<scope>, ?ns=sky for the platform's.
  if (path === "/api/app/prefs" || path.startsWith("/api/app/prefs/")) {
    if (!caller) throw new HttpError("Call this as a person: preferences are theirs.", 401, "user_required", { signin: true });
    const ns = url.searchParams.get("ns") === "sky" ? "sky" : "app";
    const k = (scope) => `${appIdOf(env)}|${caller.email}|${scope}|${ns}`;
    if (path === "/api/app/prefs" && m === "GET") {
      const [global, account, product] = PREF_SCOPES.map((sc) => ({ ...localPrefs.get(k(sc)) }));
      return json({ global, account, product, merged: { ...global, ...account, ...product } });
    }
    const scope = path.slice("/api/app/prefs/".length);
    if (PREF_SCOPES.includes(scope) && m === "PATCH") {
      const patch = await readJson(req);
      if (!patch || typeof patch !== "object" || Array.isArray(patch) || !Object.keys(patch).length) throw new HttpError("The body must be a JSON object of keys to set (null removes a key).");
      const bad = Object.keys(patch).find((x) => !PREF_KEY.test(x));
      if (bad !== undefined) throw new HttpError(`"${bad.slice(0, 70)}" isn't a valid key: letters, numbers, _ and -, up to 64.`);
      const locked = ns === "sky" ? Object.keys(patch).filter((x) => !SKY_APP_WRITABLE.includes(x)) : [];
      if (locked.length) throw new HttpError(`Apps can't change ${locked.join(", ")} in the platform's preferences (apps may set ${SKY_APP_WRITABLE.join(", ")}).`);
      const doc = { ...localPrefs.get(k(scope)) };
      for (const [x, v] of Object.entries(patch)) if (v === null) delete doc[x]; else doc[x] = v;
      if (JSON.stringify(doc).length > 64 * 1024) throw new HttpError("Preferences are limited to 64 KB per app and scope.", 413);
      localPrefs.set(k(scope), doc);
      return json({ [scope]: doc });
    }
    throw new HttpError("Not found", 404);
  }
  // The person's reports (myReports): this Worker's reports since it started, all still open (nobody works on them here).
  if (path === "/api/app/issues/mine" && m === "GET") {
    if (!caller) throw new HttpError("Sign in to see your reports.", 401, "user_required", { signin: true });
    return json({ reports: localReports.filter((r) => r.app === appIdOf(env) && r.email === caller.email).slice(0, 50).map(({ app, email, imageData, ...r }) => ({ ...r, image: !!imageData })) });
  }
  const mineImg = /^\/api\/app\/issues\/mine\/([^/]+)\/image$/.exec(path);
  if (mineImg && m === "GET") {
    if (!caller) throw new HttpError("Sign in to see your reports.", 401, "user_required", { signin: true });
    const r = localReports.find((x) => x.id === decodeURIComponent(mineImg[1]) && x.app === appIdOf(env) && x.email === caller.email);
    if (!r?.imageData) throw new HttpError("No image.", 404);
    return new Response(Uint8Array.from(atob(r.imageData.data), (ch) => ch.charCodeAt(0)), { headers: { "content-type": r.imageData.type } });
  }
  if (path === "/api/app/mail/send" && m === "POST") {
    const b = await readJson(req);
    const msg = appMessage(env, b);
    const replyTo = b.replyTo ? String(b.replyTo).trim().toLowerCase() : "";
    if (replyTo && !mailable(env, replyTo)) throw new HttpError("replyTo isn't a valid email address");
    if (!msg.to.every(mailAllowed)) throw new HttpError("Too many emails to that address. Wait a few minutes and try again.", 429);
    const out = { ...msg, kind: "transactional", replyTo, fromName: msg.fromName || options.name || env.APP_NAME || "", local: localMode(env) };
    if (localMode(env)) await recordMail(env, out);
    await (options.mail ?? defaultMail)(env, out);
    return json({ ok: true, from: env.MAIL_FROM || (localMode(env) ? `noreply@${LOCAL_MAIL_DOMAIN}` : null) });
  }

  if (path === "/api/app/mail/conversation/send" && m === "POST") {
    const b = await readJson(req);
    const msg = appMessage(env, b);
    const local = String(b.from ?? "").toLowerCase();
    if (!/^[a-z0-9](?:[a-z0-9._-]{0,38}[a-z0-9])?$/.test(local)) throw new HttpError("from is required: the part before --, lowercase letters, numbers, dots, dashes and underscores (up to 40)");
    if (b.replyTo) throw new HttpError("Conversational mail can't set replyTo: replies come back to the app.");
    const headers = {};
    if (b.inReplyTo != null && b.inReplyTo !== "") {
      if (!MSG_ID.test(String(b.inReplyTo))) throw new HttpError("inReplyTo must be a Message-ID like <id@host>");
      headers["In-Reply-To"] = String(b.inReplyTo);
    }
    if (b.references != null) {
      const refs = Array.isArray(b.references) ? b.references.map(String) : String(b.references).split(/\s+/).filter(Boolean);
      if (refs.length > 50 || refs.some((r) => !MSG_ID.test(r))) throw new HttpError("references must be up to 50 Message-IDs like <id@host>");
      if (refs.length) headers.References = refs.join(" ");
    }
    // Without MAIL_CONVERSATION_DOMAIN it still sends (from MAIL_FROM), but replies can't come back to the app. Locally
    // the domain is inbox.localhost, and replies come back from the local console.
    const from = convDomain(env) ? `${local}@${convDomain(env)}` : env.MAIL_FROM || null;
    if (!msg.to.every(mailAllowed)) throw new HttpError("Too many emails to that address. Wait a few minutes and try again.", 429);
    const out = {
      ...msg, kind: "conversational", ...(from ? { from } : {}), ...(Object.keys(headers).length ? { headers } : {}),
      fromName: msg.fromName || options.name || env.APP_NAME || "", local: localMode(env),
    };
    if (localMode(env)) await recordMail(env, out);
    await (options.mail ?? defaultMail)(env, out);
    return json({ ok: true, from });
  }

  // Only for local development (sleeksky dev): tell the app about a person the way the platform does, a signed
  // POST /_sky/users to APP_URL (default: where the app is served locally, appOrigin). Body: { user: { email, name, role }, reason }.
  if (path === "/_standalone/users" && m === "POST") {
    const b = await readJson(req);
    const origin = appOrigin(env);
    const key = await skyCallKey(env, isLocal(origin));
    if (!key) throw new HttpError("Set SKY_SECRET (or DEV_SIGNIN=1 locally) to sign calls to the app.", 503);
    const r = await callSkyUsers(origin, key, b.user || {}, { reason: b.reason || "dev", op: b.op || "upsert", team: b.team });
    return new Response(await r.text(), { status: r.status, headers: { "content-type": "application/json" } });
  }

  // Only for withSky's sign-in page (not a platform call): send its sign-in link.
  if (path === "/_standalone/mail" && m === "POST") {
    const b = await readJson(req);
    if (!mailAllowed(b.to)) throw new HttpError("Too many emails to that address. Wait a few minutes and try again.", 429);
    if (localMode(env)) await recordMail(env, { to: b.to, subject: b.subject, text: b.text, kind: "signin", fromName: options.name || env.APP_NAME || "" });
    await (options.mail ?? defaultMail)(env, { to: b.to, subject: b.subject, text: b.text, local: !!b.local || localMode(env) });
    return json({ ok: true });
  }

  if (path === "/api/app/analytics/sql" && m === "POST") {
    if (!env.CF_ACCOUNT_ID || !env.CF_ANALYTICS_TOKEN) throw new HttpError("Analytics reading isn't set up: set CF_ACCOUNT_ID and CF_ANALYTICS_TOKEN.", 503);
    let datasets = {};
    try { datasets = JSON.parse(env.SKY_DATASETS || "{}"); } catch { throw new HttpError("SKY_DATASETS isn't valid JSON.", 500); }
    datasets = { ...((await options.datasets?.(env)) ?? {}), ...datasets };
    const names = [...new Set([...Object.keys(datasets), ...(options.analytics ?? [])])];
    const bindings = Object.fromEntries(names.map((n) => [n, datasets[n] || n.toLowerCase()]));
    let sql;
    try { sql = scopeSql(String((await readJson(req)).sql ?? ""), bindings); } catch (e) { throw new HttpError(e.message, 400); }
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/analytics_engine/sql`, {
      method: "POST", headers: { authorization: `Bearer ${env.CF_ANALYTICS_TOKEN}` }, body: `${sql} FORMAT JSON`,
    });
    const text = await r.text();
    if (!r.ok) throw new HttpError(`Analytics query failed: ${text.slice(0, 300)}`, r.status >= 500 ? 502 : 400);
    return new Response(text, { headers: { "content-type": "application/json" } });
  }

  // Agent apps (docs/mcp-client.md): the person's other apps, and their MCP servers called as them.
  // The person's apps in this app's account, for an app switcher (oldest first on the platform). Running on its own the
  // stand-in can't know them: this app, then createSky({ accountApps(env) }) or SKY_ACCOUNT_APPS (else SKY_AGENT_APPS),
  // a JSON list of { id, name, url, product?, color? }.
  if (path === "/api/app/me/apps" && m === "GET") {
    // The list is the same for everyone here, so unlike the platform no person is needed (an app with its own sign-in can test it).
    let list = options.accountApps ? await options.accountApps(env) : env.SKY_ACCOUNT_APPS ?? env.SKY_AGENT_APPS;
    if (typeof list === "string") { try { list = JSON.parse(list); } catch { throw new HttpError("SKY_ACCOUNT_APPS isn't valid JSON.", 500); } }
    const self = env.SKY_APP_ID || "local";
    const others = (Array.isArray(list) ? list : []).filter((a) => a && a.id && a.url && String(a.id) !== self);
    const one = (a, current) => ({ id: String(a.id), name: a.name || String(a.id), product: a.product ?? null, productKey: a.productKey ?? null,
      color: a.color ?? null, url: String(a.url), productIcon: a.productIcon ?? null, productIconUrl: a.productIconUrl ?? null, current });
    return json({ account: { id: "local", name: (await accountName(env)) ?? "Local" },
      apps: [one({ id: self, name: options.name || env.APP_NAME || "My app", url: "/" }, true), ...others.map((a) => one(a, false))] });
  }
  if (path.startsWith("/api/app/agent/")) return agentApi(req, env, options, path, caller);

  // The location picker (location-local.js); withSky serves its page and forwards here.
  if (path === "/api/app/location/ticket" && m === "POST") return json(await locationTicketLocal(env, (await keysOf()).maps, caller, await readJson(req)));
  if (path === "/_standalone/location" || path.startsWith("/_standalone/location/"))
    return serveLocation(req, env, (await keysOf()).maps || null, path.slice("/_standalone/location".length), url.search, req.headers.get("x-sky-origin") || appOrigin(env));

  // Locally: phone numbers, texts, calls, domains, billing and the team, from the local console's state (local.js).
  if (localMode(env)) { const r = await localApi(req, env, path, caller, readJson); if (r) return r; }

  // Nothing to do off the platform: there's no edge cache, and no "Your apps" list to take the app off or show it on.
  if ((path === "/api/app/cache/invalidate" || path === "/api/app/signins/remove" || path === "/api/app/icon" || path === "/api/app/preview") && m === "POST") return json({ ok: true });
  // Release notes off the platform: there are no releases yet (publishing makes them).
  // What the app has cost, from the stand-in's own meter (sky_usage in env.DB): the platform's report, without its markup.
  if (path === "/api/app/usage" && m === "GET") return json(await usageLocal(env.DB, caller));
  if (path === "/api/app/releases" && m === "GET") return json({ version: null, releases: [] });
  // The team off the platform: the owners (OWNER_EMAILS). The allow list and role changes have nothing to do here.
  if (path === "/api/app/team" && m === "GET")
    return json({ team: String(env.OWNER_EMAILS || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean)
      .map((email) => ({ platform_user_id: null, email, name: "", team: { account_role: "owner", access: true, initial_role: null } })) });
  if ((path === "/api/app/signin/allow" || path === "/api/app/signin/disallow" || path === "/api/app/roles/changed") && m === "POST") return json({ ok: true, changed: false });

  // Connections with the app's own OAuth client (connections.js); the browser part comes from withSky.
  if (path.startsWith("/api/app/connections")) { const r = await connectionsApi(req, env, options, path); if (r) return r; }
  if (path.startsWith("/_standalone/connect") && m === "GET")
    return connectPage(req, env, options, path.slice("/_standalone/connect".length), url.search, req.headers.get("x-sky-origin") || "");

  // Extra address slugs (the platform's /api/app/slugs), kept in memory per app id; base and address from
  // PLATFORM_DOMAIN (default localhost) and APP_SUBDOMAIN. Nothing routes on them here: the app sees them as it would.
  if (path === "/api/app/slugs" && (m === "GET" || m === "PUT")) {
    const id = appIdOf(env), domain = env.PLATFORM_DOMAIN || "localhost";
    if (m === "PUT") {
      const b = await readJson(req);
      const list = Array.isArray(b.slugs) ? b.slugs.map((x) => (typeof x === "string" ? x.trim().toLowerCase() : x)) : b.slugs;
      const problem = appSlugsProblem(list);
      if (problem) throw new HttpError(problem, 400);
      appSlugs.set(id, [...new Set(list)].sort());
    }
    return json({ slugs: appSlugs.get(id) || [], base: `${id}.${domain}`, address: `${env.APP_SUBDOMAIN || id}.${domain}` });
  }

  if (path === "/api/app/domains" || path.startsWith("/api/app/domains/") || path.startsWith("/api/app/mail-domains"))
    throw new HttpError("Running on its own, custom domains and email are set up in your own Cloudflare account.", 501);

  throw new HttpError("Not found", 404);
}

/**
 * A Sky entrypoint with options:
 * - keys(env): the app's own service keys, { openrouter?: string, dataforseo?: { login, password } or base64 of
 *   "login:password" } (default: env vars OPENROUTER_API_KEY, DATAFORSEO_LOGIN, DATAFORSEO_PASSWORD).
 * - mail(env, { to, subject, text }): send an email (default: Resend with RESEND_API_KEY and MAIL_FROM).
 * - name: the app's name in init and emails (default: env.APP_NAME).
 * - analytics: the app's analytics_engine binding names, for analytics/sql (or SKY_DATASETS: {"BINDING":"dataset"}).
 * - datasets(env): { BINDING: "dataset" } for analytics/sql, when the dataset names come from the app's own settings.
 * - connections: sleeksky.json's `connections`, the scopes connects may ask for (default: any known scope).
 * - oauth(env): { google?: { id, secret }, microsoft?: { id, secret } }, the app's own OAuth clients for connections
 *   (default: env GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET, MICROSOFT_CLIENT_ID/MICROSOFT_CLIENT_SECRET).
 * - db(env): the D1 database that keeps connections (default: env.DB).
 * - users: sleeksky.json's sky.users, which calls need a person (docs/sky-users.md; default: the platform's defaults).
 * - agentApps(env): for an agent app (mcp_client), the apps it may use here, [{ id, name, url, product?, color?,
 *   icon?, role?, secret? }] (default: env SKY_AGENT_APPS, the same list as JSON). See agentApps above.
 */
export function createSky(options = {}) {
  return class Sky extends WorkerEntrypoint {
    async fetch(req) {
      try {
        const res = await handle(req, this.env, options);
        return await renewIfDue(this.env, req, res);
      } catch (e) {
        if (e instanceof HttpError || e instanceof LocalError) return json({ error: e.message, ...(e.code ? { code: e.code } : {}), ...(e.action ? { action: e.action } : {}) }, e.status);
        if (e instanceof ConnError) return json({ error: e.message, ...(e.action ? { action: e.action } : {}) }, e.status);
        console.error(`[sky] ${req.method} ${req.url}: ${e?.stack || e}`);
        return json({ error: "Something went wrong. Please try again." }, 500);
      }
    }
  };
}

export const Sky = createSky();

/**
 * The platform's vector storage (resources.vectorize) for an app running on its own: brute-force cosine search over a
 * sky_vectors table in env.DB, with the platform's checks and limits. Bind each vector binding to it in wrangler.jsonc:
 *   "services": [{ "binding": "VECTORS", "service": "<this worker's name>", "entrypoint": "Vectors", "props": { "binding": "VECTORS", "dimensions": 512 } }]
 * props are optional: binding names the vectors kept (default "VECTORS"), dimensions is checked on every call (default:
 * the first vector stored). Use it through vectors(env.VECTORS) from "@sleeksky/sky/vectors".
 */
export class Vectors extends WorkerEntrypoint {
  #v() {
    const p = this.ctx?.props ?? {};
    return vectorsLocal(this.env.DB, typeof p.binding === "string" && p.binding ? p.binding : "VECTORS", Number.isInteger(p.dimensions) && p.dimensions > 0 ? p.dimensions : null);
  }
  upsert(items) { return this.#v().upsert(items); }
  query(values, opts) { return this.#v().query(values, opts); }
  deleteByIds(ids) { return this.#v().deleteByIds(ids); }
  count() { return this.#v().count(); }
  clear() { return this.#v().clear(); }
}

/** A session past half its life gets a fresh token back in x-sky-session, as on the platform. */
async function renewIfDue(env, req, res) {
  const raw = req.headers.get(TOKEN_HEADER);
  if (!raw || !res.ok) return res;
  const c = await readUserToken(raw, (await signingKey(userSecret(env))).publicKey);
  if (!c || !needsRenewal(c)) return res;
  const fresh = await mintUser(env, c, { kind: "session", sid: c.sid, ttl: SESSION_TTL });
  const out = new Response(res.body, res);
  out.headers.set(SESSION_HEADER, fresh.token);
  return out;
}

/** The app's response, with the session cookie the platform renewed while making it. */
function withRenewal(req, res) {
  const fresh = renewals.get(req);
  if (!fresh || !(res instanceof Response)) return res;
  const out = new Response(res.body, res);
  out.headers.append("set-cookie", sessionCookie(fresh, { secure: new URL(req.url).protocol === "https:" }));
  return out;
}

// ---------------------------------------------------------------- withSky: sign-in page and schedules

const CONSOLE = "/_sky/console";
const USERS_PATH = "/_sky/users";
/** Off the platform, an app that uses payments gets the test-key stand-in as env.PAYMENTS unless it's bound itself. */
const withPayments = (env) => (env.PAYMENTS || !(env.STRIPE_TEST_SECRET_KEY || env.PAYMENTS_STANDIN) ? env : { ...env, PAYMENTS: paymentsStandin(env) });
const ROLES_PATH = "/_sky/roles";
const HANDLERS = ["queue", "email", "tail", "trace", "tailStream"];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function page(title, body, status = 200) {
  return new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:380px;margin:12vh auto;padding:0 16px;color:#222}
h1{font-size:1.3rem}input,button{font:inherit;padding:8px 10px;width:100%;box-sizing:border-box;margin:6px 0}
button{cursor:pointer}p.note{color:#666;font-size:.9rem}</style></head><body>${body}</body></html>`,
  { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY" } });
}

/** Where to send someone back: only this app's own origin. */
function backTo(url, redirect) {
  try {
    const r = new URL(redirect);
    return r.origin === url.origin ? r : null;
  } catch {
    return null;
  }
}

async function finish(env, redirect, state, who, dev) {
  const code = await sign(secretOf(env, dev), { kind: "auth", ...who, redirect: redirect.toString() }, 120);
  const to = new URL(redirect);
  to.searchParams.set("code", code);
  if (state) to.searchParams.set("state", state);
  return new Response(null, { status: 302, headers: { location: to.toString(), "cache-control": "no-store" } });
}

/** The sign-in page apps send people to: what the platform's console /auth does, for one app. */
async function console_(req, env, url, name) {
  const dev = devSignin(env, url);
  const secret = secretOf(env, dev);
  if (!secret) return page("Sign-in isn't set up", "<h1>Sign-in isn't set up</h1><p>Set the <code>SKY_SECRET</code> secret (any long random string) and <code>OWNER_EMAILS</code>.</p>", 503);

  // The link from the email.
  if (url.pathname === `${CONSOLE}/link` && req.method === "GET") {
    const p = await verify(secret, url.searchParams.get("t"), "link");
    const redirect = p && backTo(url, p.redirect);
    if (!redirect) return page("Link expired", "<h1>That link has expired</h1><p>Go back to the app and sign in again.</p>", 400);
    return finish(env, redirect, p.state, { email: p.email, name: null, owner: isOwner(env, p.email, false) }, false);
  }

  if (url.pathname !== `${CONSOLE}/auth`) return new Response("Not found", { status: 404 });
  const q = req.method === "POST" ? Object.fromEntries(await req.formData()) : Object.fromEntries(url.searchParams);
  const redirect = backTo(url, String(q.redirect || ""));
  if (!redirect) return page("Sign-in", "<h1>Sign-in</h1><p>This sign-in didn't come from this app. Go back to the app and try again.</p>", 400);
  const state = String(q.state || "");
  const form = (msg = "") => page(`Sign in to ${name}`, `<h1>Sign in to ${esc(name)}</h1>${msg}
<form method="post" action="${CONSOLE}/auth"><input type="hidden" name="redirect" value="${esc(redirect)}"><input type="hidden" name="state" value="${esc(state)}">
<input type="email" name="email" required autofocus placeholder="you@example.com" value="${dev ? "dev@localhost" : ""}">
<button>${dev ? "Sign in" : "Email me a sign-in link"}</button></form>
${dev ? '<p class="note">Development sign-in (DEV_SIGNIN=1 on a local address): no email; dev@localhost and OWNER_EMAILS are owners, anyone else signs in as themselves.</p>' : ""}`);

  if (req.method !== "POST") return form();
  const email = String(q.email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(email) && !(dev && email === "dev@localhost")) return form("<p>Enter a valid email.</p>");
  if (dev) return finish(env, redirect, state, { email, name: email === "dev@localhost" ? "Developer" : null, owner: isOwner(env, email, email === "dev@localhost") }, true);

  const link = new URL(`${CONSOLE}/link`, url.origin);
  link.searchParams.set("t", await sign(secret, { kind: "link", email, redirect: redirect.toString(), state }, 900));
  const r = await env.SKY.fetch("https://sky/_standalone/mail", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: email, subject: `Sign in to ${name}`, local: isLocal(url), text: `Open this link to sign in to ${name}:\n\n${link}\n\nIt works for 15 minutes, in the browser where you asked for it. If you didn't ask for it, you can ignore this email.` }),
  });
  if (!r.ok) return form(`<p>${esc((await r.json().catch(() => ({}))).error || "Couldn't send the email.")}</p>`);
  return page("Check your email", `<h1>Check your email</h1><p>We sent a sign-in link to <b>${esc(email)}</b>. Open it in this browser.</p>`);
}

/**
 * The manifest's `random` secrets the platform would make for the app (sleeksky.json "secrets": [{ name, kind:
 * "random" }]), filled in when env doesn't set them: 64 hex characters, HMAC-SHA256 of the name with SKY_SECRET, so
 * each stays the same across restarts and isolates without being stored. Locally with DEV_SIGNIN=1 and no
 * SKY_SECRET, the development secret is used instead. A value set in env (.dev.vars, wrangler secret) always wins.
 */
const derived = new Map();
async function withSecrets(env, secrets, local) {
  // SKY_CALL_KEY, which the platform sets on every app: apps check the platform's calls into /_sky/* with it
  // (verifySkyCall(env.SKY_CALL_KEY, …)), and the local console signs what it sends with it.
  if (!env.SKY_CALL_KEY && !env.APP_ID) {
    const key = await skyCallKey(env, local);
    if (key) env = { ...env, SKY_CALL_KEY: key };
  }
  const missing = secrets.filter((s) => s && s.kind === "random" && s.name && !env[s.name]);
  if (!missing.length) return env;
  const base = env.SKY_SECRET || (local && env.DEV_SIGNIN === "1" ? DEV_SECRET : null);
  if (!base) return env;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(base), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const add = {};
  for (const { name } of missing) {
    const id = `${base}\n${name}`;
    if (!derived.has(id)) {
      const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`sleeksky-secret:${name}`)));
      derived.set(id, [...sig].map((b) => b.toString(16).padStart(2, "0")).join(""));
    }
    add[name] = derived.get(id);
  }
  return { ...env, ...add };
}

/** Minutes in a sleeksky.json `every` ("15m", "1h", "1d"); null if it isn't one. */
const everyMinutes = (every) => {
  const m = /^(\d+)(m|h|d)$/.exec(String(every || ""));
  return m ? Number(m[1]) * { m: 1, h: 60, d: 1440 }[m[2]] : null;
};

/**
 * Wrap the app's default export (an object with fetch, or a Hono app) so it runs on its own like on the platform:
 * - CONSOLE_URL defaults to this app's own sign-in page, /_sky/console, which signs people in by email link (or, with
 *   DEV_SIGNIN=1 on a local address, straight away) and hands back a code the app swaps at POST https://sky/auth/token.
 *   Owners: OWNER_EMAILS. Needs SKY_SECRET, and mail (RESEND_API_KEY + MAIL_FROM, or createSky's mail option).
 * - Outside requests to /_sky/* get 404, as the platform's dispatch Worker does.
 * - With `schedules` (sleeksky.json's), a cron trigger POSTs each schedule's path to the app when it's due, aligned to
 *   the clock. Set a cron at least as often as the shortest schedule ("*\/15 * * * *").
 * - With `secrets` (sleeksky.json's), each `random` secret env doesn't set is made from SKY_SECRET, as the platform
 *   would make it (see withSecrets).
 * - With `mcp` (sleeksky.json's), it plays the platform's MCP OAuth (mcp-standin.js): /.well-known/oauth-*, /_sky/oauth/*,
 *   and the token check on /_mcp and mcp.api, which reach the app with the same x-sky-user-* headers. Sign-in is the
 *   page above (straight in with DEV_SIGNIN=1 locally). Every other request has its x-sky-* headers removed.
 * - With `users` ({ upsert(env, { email, name, platform_user_id, role, reason }) }), it serves POST /_sky/users, on
 *   and off the platform: the platform (or the stand-in's https://sky/_standalone/users) tells the app about a person,
 *   signed with x-sky-signature (sky-call.js). Without `users`, /_sky/users is 404. Needs sleeksky.json "users_endpoint": true.
 *   Ops: upsert (with `team`), team_left (users.teamLeft) and remove (users.remove); a missing handler answers 501.
 * - With `roles` ({ list: [{ id, name, description, top? }], fromPlatform?(team) }), it serves GET /_sky/roles (signed),
 *   which the platform's console shows when adding someone to the team. team.js applies them (applyTeam).
 * - Locally (DEV_SIGNIN=1 or SKY_LOCAL=1, on a local address), the local console at /_sky/local (local.js): the mail and
 *   texts the app sent, and the platform's side to play: mail in (to `email`'s conversational endpoint), texts and call
 *   events (to `phone`'s endpoint), domains, numbers, the team (POST /_sky/users), schedules and the usage balance.
 *   Pass sleeksky.json's `email` and `phone` for mail and phone events to reach the app.
 * - Off the platform, env.SKY_CALL_KEY is set when it isn't (derived from SKY_SECRET, or the development secret), as
 *   the platform sets it, so the app can check signed calls into /_sky/* the same way.
 * - With `payments` ({ onEvent(env, { type, event, livemode }) }), it serves POST /_sky/payments (signed): Stripe events
 *   for the app's own objects (type stripe_event) and changes to its Stripe connection (connection_changed). Off the
 *   platform, env.PAYMENTS is a stand-in on STRIPE_TEST_SECRET_KEY (payments.js paymentsStandin) when it isn't bound.
 * - With `github` ({ onEvent(env, { type, event }) }), it serves POST /_sky/github (signed): a repository taken away
 *   (unlinked) and changes to the account's GitHub connections (connection_changed).
 * Options: { schedules, secrets, name, mcp, users, roles, email, phone, payments, github } (name: shown on the sign-in page; default APP_NAME).
 * On the platform (APP_ID set) the app's handlers are called unchanged.
 */
export function withSky(app, { schedules = [], secrets = [], name, mcp, r2 = [], package: pkg, users, roles, email, phone, payments, github } = {}) {
  // Shared folders (resources.r2 with a scope) on local buckets, with the platform's rules (shared-local.js).
  const local = (env) => wrapShared(env, r2, pkg || "local");
  // The env the app gets off the platform: random secrets, SKY_CALL_KEY and CONSOLE_URL filled in.
  const prepared = async (env, url) => {
    env = withPayments(await withSecrets(env, secrets, isLocal(url)));
    return env.CONSOLE_URL ? env : { ...env, CONSOLE_URL: url.origin + CONSOLE };
  };
  // The local console's calls into the app, made the way the platform makes them (local.js).
  const consoleHooks = (req, env, url, ctx) => {
    const timed = async (fn) => {
      const t = Date.now();
      try {
        const res = await fn();
        return { status: res.status, text: await res.text(), ms: Date.now() - t };
      } catch (e) {
        return { status: 500, text: `The app threw: ${e?.stack || e}`, ms: Date.now() - t };
      }
    };
    return {
      name: name || env.APP_NAME || "this app", email, phone, schedules, roles, users, github,
      deliver: (path, body, method = "POST") => timed(async () => {
        const key = await skyCallKey(env, true);
        const headers = { "content-type": "application/json" };
        if (key) headers[SIGNATURE_HEADER] = await signSkyCall(key, { method, path, body });
        const r = new Request(url.origin + path, { method, headers, ...(method === "GET" ? {} : { body }) });
        if (path === USERS_PATH) return serveUsers(r, env, users, key);
        if (path === ROLES_PATH) return serveRoles(r, roles, key);
        if (path === PAYMENTS_PATH) return servePayments(r, withPayments(env), payments, key, ctx);
        if (path === GITHUB_PATH) return serveGithub(r, local(await prepared(env, url)), github, key, ctx);
        return app.fetch(r, local(await prepared(env, url)), ctx);
      }),
      run: (path) => timed(async () => app.fetch(new Request(url.origin + path, { method: "POST" }), local(await prepared(env, url)), ctx)),
    };
  };
  const wrapped = {
    async fetch(req, env, ctx) {
      const url = new URL(req.url);
      // The platform telling the app about a person (sky-call.js): signed, and only with a users handler.
      if (url.pathname === USERS_PATH) return serveUsers(req, env, users, await skyCallKey(env, isLocal(url)));
      // The app's roles for team members, for the console's "add to team" (sky-call.js serveRoles).
      if (url.pathname === ROLES_PATH) return serveRoles(req, roles, await skyCallKey(env, isLocal(url)));
      // Stripe events and connection changes for the payments binding (payments.js): signed, and only with a handler.
      if (url.pathname === PAYMENTS_PATH) return servePayments(req, env.APP_ID ? env : withPayments(env), payments, await skyCallKey(env, isLocal(url)), ctx);
      // Repositories taken away and connection changes for the github binding (github.js): the same.
      if (url.pathname === GITHUB_PATH) return serveGithub(req, env.APP_ID ? env : local(await prepared(env, url)), github, await skyCallKey(env, isLocal(url)), ctx);
      if (env.APP_ID) return withRenewal(req, await app.fetch(req, env, ctx));
      // Locally, links and the console's address follow the port the app is served on.
      if (isLocal(url)) await seeOrigin(env, url.origin);
      // MCP, as the platform does it (mcp-standin.js). x-sky-* headers only ever come from here.
      if ([...req.headers.keys()].some((h) => h.startsWith("x-sky-"))) {
        req = new Request(req);
        for (const h of [...req.headers.keys()]) if (h.startsWith("x-sky-")) req.headers.delete(h);
      }
      if (mcp) {
        const r = await mcpStandin(req, env, url, { mcp, secret: secretOf(env, devSignin(env, url)), name: name || env.APP_NAME || "this app", consolePath: CONSOLE });
        if (r instanceof Response) return r;
        if (r) {
          env = await prepared(env, url);
          return withRenewal(r.req, await app.fetch(r.req, local({ ...env, [MCP_STANDIN]: true }), ctx));
        }
      }
      if (url.pathname === "/_sky" || url.pathname.startsWith("/_sky/")) {
        // Connecting a Google or Microsoft account: the Sky entrypoint (with createSky's options) does the work.
        if (url.pathname === CONNECT_PATH || url.pathname.startsWith(`${CONNECT_PATH}/`)) {
          if (!env.SKY) return new Response("Bind SKY to the Sky entrypoint to connect accounts.", { status: 503 });
          return env.SKY.fetch(`https://sky/_standalone/connect${url.pathname.slice(CONNECT_PATH.length)}${url.search}`, {
            headers: { cookie: req.headers.get("cookie") || "", "x-sky-origin": url.origin }, redirect: "manual",
          });
        }
        // The location picker's page, by the same way.
        if (url.pathname === LOCATION_PATH || url.pathname.startsWith(`${LOCATION_PATH}/`)) {
          if (!env.SKY) return new Response("Bind SKY to the Sky entrypoint to use the location picker.", { status: 503 });
          return env.SKY.fetch(`https://sky/_standalone/location${url.pathname.slice(LOCATION_PATH.length)}${url.search}`, {
            method: req.method, headers: { "x-sky-origin": url.origin }, ...(req.method === "POST" ? { body: await req.text() } : {}),
          });
        }
        if (url.pathname.startsWith(`${CONSOLE}/`)) return console_(req, env, url, name || env.APP_NAME || "this app");
        // The local console: development only, on a local address.
        if ((url.pathname === LOCAL_PATH || url.pathname.startsWith(`${LOCAL_PATH}/`)) && localMode(env) && isLocal(url))
          return localConsole(req, env, url, consoleHooks(req, env, url, ctx));
        return new Response("Not found", { status: 404 });
      }
      env = await prepared(env, url);
      return withRenewal(req, await app.fetch(req, local(env), ctx));
    },
    async scheduled(controller, env, ctx) {
      if (!env.APP_ID) {
        env = await withSecrets(env, secrets, isLocal(env.APP_URL || "http://localhost"));
        const minute = Math.floor(controller.scheduledTime / 60_000);
        // The schedule's request comes in on the app's local address, so links the app builds from it work.
        await knowOrigin(env);
        const origin = localMode(env) ? appOrigin(env) : env.APP_URL || "http://localhost";
        for (const s of schedules) {
          const every = everyMinutes(s.every);
          if (!every || minute % every !== 0) continue;
          const res = await app.fetch(new Request(origin + s.path, { method: "POST" }), local(env), ctx);
          if (!res.ok) console.error(`[sky] schedule ${s.path}: ${res.status}`);
        }
      }
      if (app.scheduled) await app.scheduled(controller, env, ctx);
    },
  };
  for (const h of HANDLERS) if (typeof app[h] === "function") wrapped[h] = app[h].bind(app);
  return wrapped;
}
