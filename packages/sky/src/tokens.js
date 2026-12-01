// Signed, short-lived tokens for the standalone sign-in: the console page (withSky) issues them and the Sky entrypoint
// checks them, in whatever isolate each runs, so they're HMAC-signed with SKY_SECRET instead of stored. A token can be
// replayed until it expires (minutes); the app's own state cookie still ties the sign-in to the browser that began it.

const enc = new TextEncoder();
export const DEV_SECRET = "sleeksky-dev-signin-only";

/**
 * Set on env (a symbol key: no var, header or request can make one) by withSky when the stand-in checked an MCP call's
 * token itself, so mcpIdentity can trust the x-sky-* headers off the platform too.
 */
export const MCP_STANDIN = Symbol.for("sleeksky.mcp-standin");

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/**
 * Development sign-in (anyone, straight in, as an owner): only with DEV_SIGNIN=1 and only on a local address, so a
 * deploy that kept DEV_SIGNIN=1 in its vars still asks for an emailed code.
 */
export function devSignin(env, url) {
  return env.DEV_SIGNIN === "1" && isLocal(url);
}

/** A local address (http://localhost:8787 and the like). */
export function isLocal(url) {
  const h = new URL(url).hostname;
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h.endsWith(".localhost");
}

/** The signing secret: SKY_SECRET, or a fixed one for development sign-in. null = not set up. */
export function secretOf(env, dev) {
  return env.SKY_SECRET || (dev ? DEV_SECRET : null);
}

const keyFor = (secret) => crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

/** `payload` signed, valid for `seconds`. */
export async function sign(secret, payload, seconds) {
  const body = b64url(enc.encode(JSON.stringify({ ...payload, exp: Date.now() + seconds * 1000 })));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await keyFor(secret), enc.encode(body)));
  return `${body}.${b64url(sig)}`;
}

/** The payload of a token signed with `secret`, of `kind`, not expired; null otherwise. */
export async function verify(secret, token, kind) {
  const [body, sig] = String(token || "").split(".");
  if (!body || !sig) return null;
  try {
    if (!(await crypto.subtle.verify("HMAC", await keyFor(secret), fromB64url(sig), enc.encode(body)))) return null;
    const p = JSON.parse(new TextDecoder().decode(fromB64url(body)));
    return p.kind === kind && p.exp > Date.now() ? p : null;
  } catch {
    return null;
  }
}

/** Owners off the platform: the emails in OWNER_EMAILS (comma or space separated); in development sign-in, anyone. */
export function isOwner(env, email, dev) {
  if (dev) return true;
  return String(env.OWNER_EMAILS || "").toLowerCase().split(/[\s,]+/).filter(Boolean).includes(email.toLowerCase());
}
