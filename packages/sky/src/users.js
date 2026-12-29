// User-aware SKY calls (the platform's docs/sky-users.md): a SKY call can be made as a person, with a user token the
// platform signed. Three kinds, one format:
//   session  from sign-in (skySignIn), kept as the app's sign-in cookie
//   mcp      on each MCP call the platform forwards to the app (x-sky-user-token)
//   job      made from any of them (jobToken), for work that runs after the request
// Tokens are JWTs signed with Ed25519. The platform keeps the private key; init gives the public key, so skyUser()
// checks a token locally. Running on its own, the stand-in signs with a key derived from SKY_SECRET.

export const SESSION_COOKIE = "__sky_session";
export const TOKEN_HEADER = "x-sky-user-token";
export const SESSION_HEADER = "x-sky-session";
export const SESSION_TTL = 30 * 86400; // seconds
export const MCP_TTL = 3600;
export const JOB_TTL_MAX = 30 * 86400;

const enc = new TextEncoder();
const b64u = (b) => btoa(typeof b === "string" ? b : String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const utf8b64u = (s) => b64u(String.fromCharCode(...enc.encode(s)));
const fromUtf8b64u = (s) => new TextDecoder().decode(fromB64u(s));

// ---------------------------------------------------------------- signing (the stand-in) and checking

const PKCS8_PREFIX = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);
const signKeys = new Map();

/** The Ed25519 key pair derived from a secret: { privateKey, publicKey (raw, base64url) }. */
export function signingKey(secret) {
  let k = signKeys.get(secret);
  if (!k) {
    k = (async () => {
      const mac = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const seed = new Uint8Array(await crypto.subtle.sign("HMAC", mac, enc.encode("sky-user-token:ed25519")));
      const pkcs8 = new Uint8Array(PKCS8_PREFIX.length + 32);
      pkcs8.set(PKCS8_PREFIX); pkcs8.set(seed, PKCS8_PREFIX.length);
      const privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"]);
      const jwk = await crypto.subtle.exportKey("jwk", privateKey);
      return { privateKey, publicKey: jwk.x };
    })();
    signKeys.set(secret, k);
  }
  return k;
}

export async function signUserToken(claims, secret) {
  const { privateKey } = await signingKey(secret);
  const head = utf8b64u(JSON.stringify({ alg: "EdDSA", typ: "JWT" })), body = utf8b64u(JSON.stringify(claims));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, privateKey, enc.encode(`${head}.${body}`)));
  return `${head}.${body}.${b64u(sig)}`;
}

const verifyKeys = new Map();
/** A token's claims if its signature holds and it hasn't expired; null otherwise. */
export async function readUserToken(token, publicKey, now = Date.now()) {
  const [head, body, sig] = String(token || "").split(".");
  if (!head || !body || !sig || !publicKey) return null;
  try {
    if (JSON.parse(fromUtf8b64u(head)).alg !== "EdDSA") return null;
    let k = verifyKeys.get(publicKey);
    if (!k) { k = crypto.subtle.importKey("raw", fromB64u(publicKey), { name: "Ed25519" }, false, ["verify"]); verifyKeys.set(publicKey, k); }
    if (!(await crypto.subtle.verify({ name: "Ed25519" }, await k, fromB64u(sig), enc.encode(`${head}.${body}`)))) return null;
    const c = JSON.parse(fromUtf8b64u(body));
    return c.iss === "sky" && typeof c.exp === "number" && c.exp * 1000 > now ? c : null;
  } catch { return null; }
}

/** The master key id a token names in its header (kid), or "k1" when it names none. */
export function tokenKid(token) {
  try { const h = JSON.parse(fromUtf8b64u(String(token).split(".")[0] || "")); return typeof h.kid === "string" && /^k[1-9][0-9]{0,5}$/.test(h.kid) ? h.kid : "k1"; } catch { return "k1"; }
}

/**
 * The public key to check a token with: the one its kid names from the platform's list ([{ kid, key }]), or, from a
 * platform that sends no list, the single key. Null when the list doesn't hold the key the token names.
 */
export function keyFor(token, keys, single) {
  if (Array.isArray(keys) && keys.length) return keys.find((k) => k?.kid === tokenKid(token))?.key ?? null;
  return single ?? null;
}

export function peekClaims(token) {
  try { return JSON.parse(fromUtf8b64u(String(token).split(".")[1] || "")); } catch { return null; }
}

export function parseTtl(x) {
  if (typeof x === "number" && Number.isFinite(x) && x > 0) return Math.min(Math.round(x), JOB_TTL_MAX);
  const m = /^(\d{1,6})\s*([smhd])$/.exec(String(x ?? "").trim());
  if (!m) return null;
  const n = Number(m[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[m[2]];
  return n > 0 ? Math.min(n, JOB_TTL_MAX) : null;
}

export const needsRenewal = (c, now = Date.now()) => c.kind === "session" && c.exp * 1000 - now < (SESSION_TTL * 1000) / 2;

// ---------------------------------------------------------------- interfaces and modes (as the platform's)

const RANK = { none: 0, optional: 1, required: 2 };
export const TOKEN_KINDS = ["session", "mcp", "job"];
export const USER_DEFAULTS = {
  "init": { mode: "none" }, "usage": { mode: "optional" }, "auth.token": { mode: "none" }, "auth.signout": { mode: "required", tokens: ["session"] },
  "jobs.token": { mode: "required" }, "signins.remove": { mode: "none" },
  "mail.send": { mode: "optional" }, "mail.conversation.send": { mode: "optional" }, "mail.signin_code": { mode: "none" },
  "connections.start": { mode: "optional" }, "connections.list": { mode: "optional" }, "connections.get": { mode: "optional" },
  "connections.token": { mode: "optional" }, "connections.delete": { mode: "optional" },
  "mcp.connections.list": { mode: "optional" }, "mcp.connections.revoke": { mode: "optional" }, "issues.report": { mode: "required" }, "issues.mine": { mode: "required" }, "prefs": { mode: "required" },
  "agent": { mode: "required" }, "analytics.sql": { mode: "none" }, "cache.invalidate": { mode: "none" }, "domains": { mode: "optional" }, "look": { mode: "none" },
  "location": { mode: "required", tokens: ["session"] },
  "services.openrouter": { mode: "optional" }, "services.dataforseo": { mode: "optional" },
};

export function interfaceOf(host, method, path) {
  if (host === "openrouter.ai") return "services.openrouter";
  if (host === "api.dataforseo.com") return "services.dataforseo";
  if (host !== "sky") return null;
  const m = String(method).toUpperCase();
  const exact = {
    "/auth/token": "auth.token", "/auth/signout": "auth.signout", "/api/app/init": "init", "/api/app/usage": "usage", "/api/app/jobs/token": "jobs.token",
    "/api/app/signins/remove": "signins.remove", "/api/app/mail/send": "mail.send", "/api/app/mail/conversation/send": "mail.conversation.send",
    "/api/app/mail/signin-code": "mail.signin_code", "/api/app/connections/start": "connections.start", "/api/app/connections": "connections.list",
    "/api/app/mcp/connections": "mcp.connections.list", "/api/app/analytics/sql": "analytics.sql", "/api/app/cache/invalidate": "cache.invalidate",
    "/api/app/issues/report": "issues.report", "/api/app/issues/mine": "issues.mine", "/api/app/domains": "domains", "/api/app/mail-domains": "domains", "/api/app/slugs": "domains", "/api/app/location/ticket": "location", "/api/app/icon": "look", "/api/app/preview": "look",
  }[path];
  if (exact) return exact;
  if (/^\/api\/app\/issues\/mine\/[^/]+\/image$/.test(path)) return "issues.mine";
  if (path === "/api/app/prefs" || path.startsWith("/api/app/prefs/")) return "prefs";
  if (/^\/api\/app\/connections\/[^/]+\/token$/.test(path)) return "connections.token";
  if (/^\/api\/app\/connections\/[^/]+$/.test(path)) return m === "DELETE" ? "connections.delete" : "connections.get";
  if (path.startsWith("/api/app/mcp/connections/")) return "mcp.connections.revoke";
  if (path.startsWith("/api/app/agent/")) return "agent";
  if (path.startsWith("/api/app/domains/")) return "domains";
  return null;
}

/** The settings in effect for every interface: the platform's defaults, raised by the manifest's sky.users. */
export function userSettings(users) {
  const out = {};
  for (const [name, d] of Object.entries(USER_DEFAULTS)) {
    const s = users?.[name];
    out[name] = { mode: s?.mode && RANK[s.mode] > RANK[d.mode] ? s.mode : d.mode, tokens: [...(s?.tokens ?? d.tokens ?? TOKEN_KINDS)] };
  }
  return out;
}

export function modeRefusal(s, kind) {
  if (!kind) return s.mode === "required" ? { status: 401, code: "user_required", error: "This call needs a signed-in person (call it with their session, MCP or job token)." } : null;
  if (s.mode !== "none" && !s.tokens.includes(kind)) return { status: 403, code: "user_forbidden", error: `This call doesn't take ${kind} tokens.` };
  return null;
}

// ---------------------------------------------------------------- reading a request

/** The session cookie's value, or the MCP call's token, on an incoming request. */
export function tokenOf(req) {
  if (!req?.headers) return null;
  const h = req.headers.get(TOKEN_HEADER);
  if (h) return h;
  const c = req.headers.get("cookie") || "";
  const m = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`).exec(c);
  return m ? decodeURIComponent(m[1]) : null;
}

/** Set-Cookie for a session token (or to clear it, with null). */
export function sessionCookie(value, { secure = true } = {}) {
  const base = `${SESSION_COOKIE}=${value ? encodeURIComponent(value) : ""}; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
  return value ? `${base}; Max-Age=${SESSION_TTL}` : `${base}; Max-Age=0`;
}

// Renewed sessions, per incoming request, for withSky to write back as Set-Cookie.
export const renewals = new WeakMap();
