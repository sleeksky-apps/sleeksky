// @sleeksky/sky: an app's calls to the platform over its SKY binding.
//
// On the platform, SKY is the controller's Gateway: it knows which app is calling, so no key or token is sent. Running
// on its own, SKY is the app's own `Sky` entrypoint from "@sleeksky/sky/standalone", which answers the same calls with
// the app's own keys. Either way the app calls env.SKY the same way, and this client works with both.

const ORIGIN = "https://sky";

/** A failed call to the platform: `status` is the HTTP status, `data` the JSON body (with the platform's `error`). */
export class SkyError extends Error {
  constructor(message, status = 502, data = {}) {
    super(message);
    this.name = "SkyError";
    this.status = status;
    this.data = data;
  }
}

/**
 * One call to the platform API: `path` like "/api/app/init" or "/auth/token". Sends `body` as JSON; the method is GET
 * without a body and POST with one, unless given. Resolves to the JSON answer; throws SkyError with the platform's
 * message (status 503 when it can't be reached).
 */
export async function sky(env, path, { method, body, timeout = 8_000 } = {}) {
  if (!env?.SKY) throw new SkyError("This app has no SKY binding. Running on its own, bind SKY to the Sky entrypoint from @sleeksky/sky/standalone.", 503);
  let res;
  try {
    res = await env.SKY.fetch(ORIGIN + path, {
      method: method || (body === undefined ? "GET" : "POST"),
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new SkyError("Couldn't reach the platform right now. Please try again in a minute.", 503);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new SkyError(String(data.error || `The platform answered ${res.status}.`), res.status, data);
  return data;
}

let info = null; // { at, ttl, data }
let asking = null;

/**
 * What the platform says about this app (GET /api/app/init): who it is, the services it may use, the AI allowance and
 * its storage state. Cached in this isolate for the `ttl` it gives. If it can't be reached, the last answer is kept
 * (or null) and it's asked again after a minute.
 */
export async function skyInfo(env) {
  if (!env?.SKY) return null;
  if (!info || Date.now() - info.at > info.ttl * 1000) {
    asking ??= sky(env, "/api/app/init")
      .then((d) => { info = { at: Date.now(), ttl: Number(d.ttl) || 300, data: d }; })
      .catch((e) => {
        console.error(`[sky] init: ${e.message}`);
        info = info ? { ...info, at: Date.now() - info.ttl * 1000 + 60_000 } : { at: Date.now(), ttl: 60, data: null };
      })
      .finally(() => { asking = null; });
    await asking;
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
