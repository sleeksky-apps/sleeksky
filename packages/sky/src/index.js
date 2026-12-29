// @sleeksky/sky: an app's calls to the platform over its SKY binding.
//
// On the platform, SKY is the controller's Gateway: it knows which app is calling, so no key or token is sent. Running
// on its own, SKY is the app's own `Sky` entrypoint from "@sleeksky/sky/standalone", which answers the same calls with
// the app's own keys. Either way the app calls env.SKY the same way, and this client works with both.

import { SESSION_HEADER, TOKEN_HEADER, keyFor, readUserToken, renewals, sessionCookie, tokenOf } from "./users.js";

const ORIGIN = "https://sky";

/** A failed call to the platform: `status` is the HTTP status, `data` the JSON body (with the platform's `error`). */
export class SkyError extends Error {
  constructor(message, status = 502, data = {}) {
    super(message);
    // The code in the name, so logs and skip rules on the Issues page can tell errors apart: SkyError[platform_timeout].
    this.name = data?.code ? `SkyError[${data.code}]` : "SkyError";
    this.status = status;
    this.data = data;
    /** user_required, user_expired, user_invalid, user_forbidden (docs/sky-users.md), or another of the platform's codes. */
    this.code = data?.code ?? null;
    /** What to do about it, e.g. { signin: true } or { reconnect: true }. */
    this.action = data?.action ?? null;
  }
}

/** Whether a call failed because the platform didn't answer (platform_timeout) or couldn't be reached (platform_unreachable). */
export const isPlatformDown = (e) => e instanceof SkyError && (e.code === "platform_timeout" || e.code === "platform_unreachable");

/** The token to send for `as`: a request (its session cookie or MCP token), a token string, or nothing (as the app). */
function asToken(as) {
  if (!as) return null;
  if (typeof as === "string") return as;
  return tokenOf(as);
}

/** Note a renewed session for this request, so withSky writes it back as the cookie. */
function noteRenewal(as, res) {
  const fresh = res.headers.get(SESSION_HEADER);
  if (fresh && as && typeof as === "object") renewals.set(as, fresh);
}

/**
 * One call to the platform API: `path` like "/api/app/init" or "/auth/token". Sends `body` as JSON; the method is GET
 * without a body and POST with one, unless given. Resolves to the JSON answer; throws SkyError with the platform's
 * message (status 503 when it can't be reached).
 */
export async function sky(env, path, { method, body, timeout = 8_000, as } = {}) {
  if (!env?.SKY) throw new SkyError("This app has no SKY binding. Running on its own, bind SKY to the Sky entrypoint from @sleeksky/sky/standalone.", 503);
  const token = asToken(as);
  const headers = body === undefined ? {} : { "content-type": "application/json" };
  if (token) headers[TOKEN_HEADER] = token;
  let res;
  try {
    res = await env.SKY.fetch(ORIGIN + path, {
      method: method || (body === undefined ? "GET" : "POST"),
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (e) {
    const timedOut = e?.name === "TimeoutError";
    const err = timedOut
      ? new SkyError(`The platform didn't answer within ${timeout / 1000}s. Please try again in a minute.`, 504, { code: "platform_timeout" })
      : new SkyError("Couldn't reach the platform right now. Please try again in a minute.", 503, { code: "platform_unreachable" });
    err.cause = e;
    throw err;
  }
  noteRenewal(as, res);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new SkyError(String(data.error || `The platform answered ${res.status}.`), res.status, data);
  return data;
}

/**
 * A platform service at its own URL (https://openrouter.ai/api/v1/…), over SKY, optionally as a person:
 * skyFetch(env, url, init, { as: req }). Returns the service's Response as it is.
 */
export async function skyFetch(env, url, init = {}, { as } = {}) {
  if (!env?.SKY) throw new SkyError("This app has no SKY binding.", 503);
  const headers = new Headers(init.headers);
  const token = asToken(as);
  if (token) headers.set(TOKEN_HEADER, token);
  const res = await env.SKY.fetch(url, { ...init, headers });
  noteRenewal(as, res);
  return res;
}

// ---------------------------------------------------------------- people (docs/sky-users.md)

/**
 * The person signed in on this request (their session cookie), or the person an MCP call is for: { email, name, role,
 * dev, kind, via, purpose } or null. Checked locally with the platform's public key (from init): no call per request.
 * A session that was signed out or removed stays valid here until it expires; the platform refuses it on SKY calls.
 */
export async function skyUser(env, req) {
  const token = tokenOf(req);
  if (!token) return null;
  // The platform's master key can change: a token names its key (kid), and init lists every trusted one.
  const i = await skyInfo(env);
  const key = keyFor(token, i?.user_token_keys, i?.user_token_key);
  const c = key ? await readUserToken(token, key) : null;
  if (!c) return null;
  const app = (await skyInfo(env))?.app?.id;
  if (app && c.aud !== app) return null;
  return { userId: Number(c.sub), email: c.email, name: c.name || "", role: c.role, dev: !!c.dev, kind: c.kind, via: c.via ?? null, purpose: c.purpose ?? null, grant: c.grant ?? null, expiresAt: c.exp * 1000 };
}

/**
 * The sign-in callback (the page the platform's /auth sends people back to with ?code=): swaps the code for who signed
 * in and their session. Returns { who, setCookie, state }: answer with a redirect carrying setCookie.
 *   const { setCookie } = await skySignIn(env, req);
 *   return new Response(null, { status: 303, headers: { location: "/", "set-cookie": setCookie } });
 */
export async function skySignIn(env, req) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  if (!code) throw new SkyError("The sign-in link has no code. Sign in again.", 400);
  const who = await sky(env, "/auth/token", { body: { code, redirect: url.origin + url.pathname } });
  const setCookie = sessionCookie(who.session?.value ?? null, { secure: url.protocol === "https:" });
  return { who, setCookie, state: url.searchParams.get("state") };
}

/** Sign out: ends the session on the platform. Returns the Set-Cookie that clears the cookie. */
export async function skySignOut(env, req) {
  if (tokenOf(req)) await sky(env, "/auth/signout", { method: "POST", as: req }).catch(() => null);
  return sessionCookie(null, { secure: new URL(req.url).protocol === "https:" });
}

/**
 * A job token for work that runs after this request, as the same person: jobToken(env, req, { purpose, ttl: "2h" }).
 * `as` is a request, or another job token (a job's follow-up work). Resolves to { token, expires_at }.
 */
export function jobToken(env, as, { purpose, ttl } = {}) {
  return sky(env, "/api/app/jobs/token", { body: { purpose, ttl }, as });
}

/** The Set-Cookie for a session the platform renewed while handling this request (withSky adds it for you), or null. */
export function renewedSessionCookie(req) {
  const fresh = renewals.get(req);
  return fresh ? sessionCookie(fresh, { secure: new URL(req.url).protocol === "https:" }) : null;
}

export { SESSION_COOKIE, TOKEN_HEADER, sessionCookie, tokenOf } from "./users.js";

let info = null; // { at, ttl, data }

/**
 * What the platform says about this app (GET /api/app/init): who it is, the services it may use, the AI allowance and
 * its storage state. Cached in this isolate for the `ttl` it gives. If it can't be reached, the last answer is kept
 * (or null) and it's asked again after a minute.
 *
 * Only the answer (plain data) is shared between requests, never the call in flight: Workers drop a promise settled
 * after the request that made it ended, so a request waiting on another request's call would fail. When the cache is
 * stale, each request asks for itself.
 */
export async function skyInfo(env) {
  if (!env?.SKY) return null;
  if (!info || Date.now() - info.at > info.ttl * 1000) {
    try {
      const d = await sky(env, "/api/app/init");
      info = { at: Date.now(), ttl: Number(d.ttl) || 300, data: d };
    } catch (e) {
      // The platform briefly out of reach is no bug in the app: a warning, which never becomes an issue.
      (isPlatformDown(e) ? console.warn : console.error)(`[sky] init: ${e.message}`);
      info = info ? { ...info, at: Date.now() - info.ttl * 1000 + 60_000 } : { at: Date.now(), ttl: 60, data: null };
    }
  }
  return info?.data ?? null;
}

/** Whether a service ("ai", "dataforseo", …) can be used right now. */
export async function skyHas(env, service) {
  return !!(await skyInfo(env))?.services?.includes(service);
}

/**
 * Whether the platform runs `what` for this app ("domains", "edge_cache", "billing"). Off the platform, none. Platforms
 * that don't say yet (no `managed` in init) manage all three.
 */
export async function skyManages(env, what) {
  const i = await skyInfo(env);
  if (!i) return false;
  return (i.managed ?? ["domains", "edge_cache", "billing"]).includes(what);
}

/** The release this instance runs and the newer ones waiting (null off the platform, or on one that doesn't say). */
export async function skyRelease(env) {
  return (await skyInfo(env))?.release ?? null;
}

/**
 * Release notes for a "What's new" page: the releases this app has had, up to the version it runs, newest first.
 * { version, releases: [{ version, label, beta, security, notes: string[], at, installed_at }] }. Releases newer than
 * the running one (an update waiting) are in skyRelease(env).pending.
 */
/** The person's apps in this app's account, for an app switcher: myApps(env, req). In a fixed order (oldest first), so
 *  keyboard shortcuts stay put. Resolves to { account: { id, name } | null, apps: [{ id, name, product, color, url, current }] }. */
export async function myApps(env, as) {
  return sky(env, "/api/app/me/apps", { as });
}

export async function releaseNotes(env, { limit = 20 } = {}) {
  return sky(env, `/api/app/releases?limit=${encodeURIComponent(limit)}`);
}

/**
 * What this app has cost the account for AI, SEO data, texts and calls (what the account is charged), as the console's
 * Usage shows it: { month, monthCalls, lastMonth, all, byFeature, byModel, byPerson, daily }. byPerson is this month per
 * person, for calls the app made as them, plus "the app itself" (user 0) for the rest. Called as a member (`as`), only
 * their own row. Running on its own, the stand-in meters the calls it passes on (sky_usage in env.DB).
 */
export async function skyUsage(env, { as } = {}) {
  return sky(env, "/api/app/usage", { as });
}

const toBase64 = (image) => {
  if (image === null) return null;
  const b = image instanceof Uint8Array ? image : new Uint8Array(image);
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
};

/**
 * The app's icon on its tile in the console's "Your apps": PNG, JPEG, WebP, GIF or SVG bytes, up to 200 KB; null goes
 * back to the product's icon. Off the platform there's no such list, and it does nothing.
 */
export function setAppIcon(env, image) {
  return sky(env, "/api/app/icon", { body: { image: toBase64(image) }, timeout: 15_000 });
}

/**
 * A picture of what the app holds (a site's home page, say), shown on its tile in place of the icon, cropped from the
 * top: PNG, JPEG or WebP bytes, up to 2 MB (about 1280×800 is plenty); null removes it.
 */
export function setAppPreview(env, image) {
  return sky(env, "/api/app/preview", { body: { image: toBase64(image) }, timeout: 30_000 });
}

/**
 * A one-time link to the platform's location picker, for the person on this request (manifest `location: true`). Answer
 * your page with it: its pickLocation (@sleeksky/sky/location) opens it. Each opening is charged to the account's usage
 * balance: SkyError 402 when that's used up, 401 when nobody is signed in. skyHas(env, "location"): whether it's there.
 * view: true (0.29+) is for showLocation instead: a small map of a point you saved. Free, and never a 402.
 */
export function locationTicket(env, req, { view = false } = {}) {
  // The address the browser is on: behind a dev server's proxy, that's only in the Origin header (or Referer, on a GET).
  const from = req.headers.get("origin") || req.headers.get("referer");
  let origin = new URL(req.url).origin;
  try { if (from) origin = new URL(from).origin; } catch { /* "null" */ }
  return sky(env, "/api/app/location/ticket", { body: { origin, ...(view ? { view: true } : {}) }, as: req });
}

/** Forget the cached init (tests, or after a change the app made itself). */
export function forgetSkyInfo() { info = null; }

/**
 * Connections (manifest `connections`): people's Google or Microsoft accounts, connected through the platform's OAuth
 * clients (or, running on its own, the app's). Keep the id; ask for a token whenever you call the provider's API.
 */
export const connections = {
  /** { provider, redirect, state?, scopes?, login_hint? } → { url } to send the browser to. */
  start: (env, body) => sky(env, "/api/app/connections/start", { body }),
  list: async (env) => (await sky(env, "/api/app/connections")).connections,
  get: async (env, id) => (await sky(env, `/api/app/connections/${encodeURIComponent(id)}`)).connection,
  /** { access_token, expires_at, email, scopes }; SkyError 409 with data.action.reconnect when access was revoked. */
  token: (env, id) => sky(env, `/api/app/connections/${encodeURIComponent(id)}/token`, { method: "POST" }),
  /** Disconnect: revoked at Google and forgotten. */
  remove: (env, id) => sky(env, `/api/app/connections/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

/**
 * Who an MCP call is for (docs/mcp.md). On SleekSky, the platform runs OAuth for the app's MCP server at /_mcp (and the
 * manifest's mcp.api prefix): the dispatch Worker checks the token and passes the person on as x-sky-* headers, which
 * nothing else can set. Running on its own, withSky({ mcp }) plays that part (mcp-standin.js) and marks env so.
 * Returns null when the request carries no identity, and always when neither vouches for the headers.
 */
export function mcpIdentity(req, env) {
  if (!env?.APP_ID && !env?.[Symbol.for("sleeksky.mcp-standin")]) return null;
  const h = req.headers, id = h.get("x-sky-user-id"), email = h.get("x-sky-user-email");
  if (!id || !email) return null;
  const dec = (v) => { try { return decodeURIComponent(v || ""); } catch { return ""; } };
  return { userId: Number(id), email, name: dec(h.get("x-sky-user-name")), role: h.get("x-sky-user-role") || "user", grant: h.get("x-sky-grant") || "", client: dec(h.get("x-sky-client")) || "AI assistant", scopes: (h.get("x-sky-scopes") || "").split(" ").filter(Boolean), key: h.get("x-sky-mcp-key") };
}

/** The app's connected assistants (MCP connections), and disconnecting one. email narrows to one person's. */
export const mcpConnections = {
  list: (env, email) => sky(env, `/api/app/mcp/connections${email ? `?email=${encodeURIComponent(email)}` : ""}`).then((r) => r.connections),
  revoke: (env, id, email) => sky(env, `/api/app/mcp/connections/${encodeURIComponent(id)}${email ? `?email=${encodeURIComponent(email)}` : ""}`, { method: "DELETE" }).then((r) => r.ok),
};

// Signed calls from the platform into the app (POST /_sky/users): sky-call.js.
export { signSkyCall, verifySkyCall, SIGNATURE_HEADER } from "./sky-call.js";

// The account's team vs the app's own users, and the app's roles (team.js).
export { applyTeam, mayChangeRole, rolesAnswer, startingRole, teamValue } from "./team.js";

/** The account's team members with access to this app ({ platform_user_id, email, name, team }), read-only. */
export const team = (env) => sky(env, "/api/app/team").then((r) => r.team);
/** The app's allow list (access mode "invite"), called as a team member with access (pass their token as for other user calls). */
export const signin = {
  allow: (env, email, { as } = {}) => sky(env, "/api/app/signin/allow", { as, method: "POST", body: { email } }),
  disallow: (env, email, { as } = {}) => sky(env, "/api/app/signin/disallow", { as, method: "POST", body: { email } }),
};
/** Tell the platform the app's roles changed, so it fetches GET /_sky/roles again. */
/**
 * A person's report of a problem or an idea, sent from the app (docs: reportProblem in the README). It goes to the
 * platform's issues list with the app's release and git commit; obvious bugs may be fixed by SleekSky's issues worker,
 * everything else is looked at by people first. Needs the person signed in (`as`: the request, or their token).
 * type: "bug" | "annoyance" | "idea"; text: what happened or what they'd like; page: where (path only is kept).
 * image: one picture (a File or Blob from a form, or { type, data } with data in base64): PNG, JPEG or WebP, under 5 MB.
 * At most 5 per person per app per day (SkyError 429). Resolves to { ok, id }.
 */
export async function reportProblem(env, as, { type, text, page, browser, from, tool, image } = {}) {
  if (!browser && as && typeof as === "object" && as.headers?.get) browser = as.headers.get("user-agent") || undefined;
  const img = from === "ai" ? null : await imageBody(image);
  return sky(env, "/api/app/issues/report", { method: "POST", body: { type, text, page, browser, ...(img ? { image: img } : {}), ...(from === "ai" ? { from, tool } : {}) }, as, timeout: img ? 30_000 : 8_000 });
}
/** A report's picture as { type, data (base64) }; null when there's none. */
async function imageBody(image) {
  if (!image) return null;
  if (typeof image === "object" && typeof image.data === "string") return { type: String(image.type), data: image.data };
  const type = image.type || "";
  const bytes = new Uint8Array(image instanceof ArrayBuffer ? image : ArrayBuffer.isView(image) ? image.buffer.slice(image.byteOffset, image.byteOffset + image.byteLength) : await image.arrayBuffer());
  if (!bytes.length) return null;
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { type, data: btoa(bin) };
}
/**
 * The picture the signed-in person attached to one of their reports (myReports: image true), as the platform's
 * Response: pass it on to the browser from an app route.
 */
export const reportImage = (env, as, id) => skyFetch(env, `${ORIGIN}/api/app/issues/mine/${encodeURIComponent(id)}/image`, {}, { as });

/**
 * The signed-in person's own reports in this app and what became of them, newest first: state "open", "fixed" (only
 * once this app runs fixed_in or later) or "declined" (reason: what the admin chose to share, or null). updates: what
 * happened so far, in plain words for the person, oldest first. image: they attached one (reportImage). Show them in a
 * "Your reports" list, or tell the person once when one is fixed.
 */
export const myReports = (env, as) => sky(env, "/api/app/issues/mine", { as }).then((r) => r.reports);

/**
 * An agent app (manifest mcp_client, like SleekAgent) reporting a problem it noticed in another of the person's apps:
 * a tool that keeps failing, or something asked that the app can't do. The issue is on that app; an admin decides
 * before anything is changed. As the person it was helping. 20 AI reports per app a day.
 */
export function reportAppProblem(env, as, appId, { type, text, tool } = {}) {
  return sky(env, `/api/app/agent/report/${encodeURIComponent(appId)}`, { method: "POST", body: { type, text, tool }, as });
}

/**
 * The person's preferences, kept by the platform (README "Preferences"): one JSON object per scope. global: the person
 * everywhere; account: in this app's account; product: in every app of this product. The app's own keys, unless
 * ns: "sky", the platform's (theme, locale, timezone, app_names, layout, …; apps may set only theme, locale, timezone).
 * A write merges at the top level: each key given replaces its whole value, null removes it, other keys stay.
 */
const prefsPath = (scope, ns) => `/api/app/prefs${scope ? `/${scope}` : ""}${ns === "sky" ? "?ns=sky" : ""}`;
export const prefs = {
  all: (env, opts = {}) => sky(env, prefsPath(null, opts.ns), { as: opts.as }),
  get: (env, scope, opts = {}) => prefs.all(env, opts).then((r) => r[scope] ?? {}),
  set: (env, scope, patch, opts = {}) => sky(env, prefsPath(scope, opts.ns), { method: "PATCH", body: patch, as: opts.as }).then((r) => r[scope]),
};

export const rolesChanged = (env) => sky(env, "/api/app/roles/changed", { method: "POST", body: {} });
