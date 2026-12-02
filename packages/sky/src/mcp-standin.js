// The platform's MCP OAuth (sky-controller docs/mcp.md), played by withSky when the app runs on its own (local
// development, or a self-hosted deploy), so an app's /_mcp works the same with and without the platform: an MCP
// client discovers the server from the 401, registers, signs in through the stand-in's sign-in page (/_sky/console,
// straight in with DEV_SIGNIN=1 locally), approves, and every call reaches the app with the same x-sky-user-*
// headers the platform's dispatch Worker sets.
//
// Nothing is stored: clients, requests, codes and tokens are all HMAC-signed with SKY_SECRET (the development secret
// with DEV_SIGNIN=1 on a local address), like the stand-in's sign-in. So revoking does nothing: a token lasts until it
// expires (an hour; the refresh token 30 days). Changing SKY_SECRET ends every connection.

import { MCP_STANDIN, sign, verify } from "./tokens.js";
import { MCP_TTL, TOKEN_HEADER, signUserToken } from "./users.js";

const MCP_PATH = /^\/_mcp(?:\/([a-z0-9-]{1,64}))?\/?$/;
const ACCESS_TTL = 3600, REFRESH_TTL = 30 * 86400;
const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type, authorization, mcp-protocol-version", "access-control-expose-headers": "www-authenticate" };
const json = (data, status = 200, headers = {}) => Response.json(data, { status, headers: { ...CORS, "cache-control": "no-store", ...headers } });
const oauthError = (error, error_description, status = 400) => json({ error, error_description }, status);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const redirect = (location, cookie) => {
  const h = new Headers({ location, "cache-control": "no-store", "referrer-policy": "no-referrer" });
  if (cookie) h.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers: h });
};
const sha = async (s) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const COOKIE = "sky_mcp_consent";

/** The resource for a requested URL: this origin's /_mcp[/<key>], or null. */
export function mcpResource(origin, raw) {
  if (!raw) return `${origin}/_mcp`;
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.origin !== origin || u.search || u.hash) return null;
  const m = MCP_PATH.exec(u.pathname);
  return m ? `${origin}/_mcp${m[1] ? "/" + m[1] : ""}` : null;
}

/** https, or http on loopback. */
export function redirectUriOk(raw) {
  if (typeof raw !== "string" || raw.length > 500) return false;
  let u;
  try { u = new URL(raw); } catch { return false; }
  if (u.hash || u.username || u.password) return false;
  return u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname));
}

function page(title, body, status = 200, cookie) {
  const h = new Headers({ "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY" });
  if (cookie) h.append("set-cookie", cookie);
  return new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:420px;margin:12vh auto;padding:0 16px;color:#222}
h1{font-size:1.3rem}ul{padding-left:20px}.row{display:flex;gap:8px}button{font:inherit;padding:8px 14px;cursor:pointer;flex:1}
p.note{color:#666;font-size:.9rem}</style></head><body>${body}</body></html>`, { status, headers: h });
}

/**
 * Handle the platform's MCP paths off the platform. Returns a Response for the OAuth paths and refused /_mcp calls,
 * { req } (the request to pass to the app, with x-sky-* set) for an authorized /_mcp call, or null for anything else.
 */
export async function mcpStandin(req, env, url, { mcp, secret, name, consolePath }) {
  const p = url.pathname, origin = url.origin;
  const isOauth = p.startsWith("/_sky/oauth/") || p.startsWith("/.well-known/oauth-protected-resource") || p.startsWith("/.well-known/oauth-authorization-server");
  const guarded = MCP_PATH.test(p) || (mcp.api && (p === mcp.api || p.startsWith(mcp.api + "/")));
  if (!isOauth && !guarded) return null;
  if (!secret) return json({ error: "MCP isn't set up here: set the SKY_SECRET secret (or DEV_SIGNIN=1 locally)." }, 503);
  if (req.method === "OPTIONS") return isOauth ? new Response(null, { status: 204, headers: CORS }) : null;
  if (guarded) return guard(req, env, url, mcp, secret);

  if (p.startsWith("/.well-known/oauth-protected-resource")) {
    const resource = mcpResource(origin, origin + (p.slice("/.well-known/oauth-protected-resource".length) || "/_mcp"));
    if (!resource) return json({ error: "not_found" }, 404);
    return json({ resource, authorization_servers: [origin], bearer_methods_supported: ["header"], resource_name: name });
  }
  if (p.startsWith("/.well-known/oauth-authorization-server")) {
    return json({
      issuer: origin, authorization_endpoint: `${origin}/_sky/oauth/authorize`, token_endpoint: `${origin}/_sky/oauth/token`,
      registration_endpoint: `${origin}/_sky/oauth/register`, revocation_endpoint: `${origin}/_sky/oauth/revoke`,
      response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"], revocation_endpoint_auth_methods_supported: ["none"],
    });
  }

  if (p === "/_sky/oauth/register" && req.method === "POST") {
    const b = await req.json().catch(() => null);
    const uris = Array.isArray(b?.redirect_uris) ? b.redirect_uris : [];
    if (!uris.length || uris.length > 10 || !uris.every(redirectUriOk)) return oauthError("invalid_redirect_uri", "redirect_uris must be https (or http on localhost) URLs.");
    const clientName = String(b.client_name || "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 40) || "AI assistant";
    const client_id = await sign(secret, { kind: "mcp-client", origin, name: clientName, uris }, 10 * 365 * 86400);
    return json({ client_id, client_name: clientName, redirect_uris: uris, token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }, 201);
  }
  const client = async (id) => { const c = await verify(secret, id, "mcp-client"); return c && c.origin === origin ? c : null; };

  if (p === "/_sky/oauth/authorize" && req.method === "GET") {
    const q = url.searchParams, c = await client(q.get("client_id"));
    const to = q.get("redirect_uri") || "";
    if (!c) return page("Can't connect", "<h1>Can't connect</h1><p>This assistant isn't registered here. Start connecting again.</p>", 400);
    if (!c.uris.includes(to)) return page("Can't connect", "<h1>Can't connect</h1><p>The assistant asked to send you somewhere it didn't register.</p>", 400);
    const back = (error, d) => { const u = new URL(to); u.searchParams.set("error", error); u.searchParams.set("error_description", d); if (q.get("state")) u.searchParams.set("state", q.get("state")); return redirect(u.toString()); };
    if (q.get("response_type") !== "code") return back("unsupported_response_type", "Only response_type=code is supported.");
    if (q.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9\-_]{43}$/.test(q.get("code_challenge") || "")) return back("invalid_request", "PKCE with S256 is required.");
    const resource = mcpResource(origin, q.get("resource"));
    if (!resource) return back("invalid_target", "resource must be this host's /_mcp address.");
    const request = await sign(secret, { kind: "mcp-req", origin, client: q.get("client_id"), clientName: c.name, to, state: q.get("state") || "", challenge: q.get("code_challenge"), resource }, 900);
    // The stand-in's sign-in page, as the platform hops to its console's /auth.
    const hop = new URL(consolePath + "/auth", origin);
    hop.searchParams.set("redirect", `${origin}/_sky/oauth/callback`);
    hop.searchParams.set("state", request);
    return redirect(hop.toString());
  }

  if (p === "/_sky/oauth/callback") {
    const secure = url.protocol === "https:" ? "; Secure" : "";
    if (req.method === "GET") {
      const r = await verify(secret, url.searchParams.get("state"), "mcp-req");
      const who = await verify(secret, url.searchParams.get("code"), "auth");
      if (!r || r.origin !== origin || !who || who.redirect !== `${origin}/_sky/oauth/callback`)
        return page("Can't connect", "<h1>Can't connect</h1><p>This request expired. Start connecting again from your assistant.</p>", 400);
      const consent = await sign(secret, { kind: "mcp-consent", req: await sha(url.searchParams.get("state")), email: who.email, name: who.name || "", role: who.owner ? "owner" : "user" }, 900);
      const lines = (mcp.consent?.length ? mcp.consent : [`use ${name} as you, with your access`]).map((l) => `<li>${esc(l)}</li>`).join("");
      return page(`Allow ${r.clientName}?`, `<h1>Allow <b>${esc(r.clientName)}</b> to use ${esc(name)}?</h1>
<p>Signed in as <b>${esc(who.email)}</b>.</p><p>It will be able to:</p><ul>${lines}</ul>
<p class="note">Running on its own: this page stands in for SleekSky's. Access goes to <b>${esc(new URL(r.to).host)}</b>.</p>
<form method="post" action="/_sky/oauth/callback"><input type="hidden" name="request" value="${esc(url.searchParams.get("state"))}">
<div class="row"><button name="decision" value="deny">Cancel</button><button name="decision" value="allow">Allow</button></div></form>`,
      200, `${COOKIE}=${consent}; Path=/_sky/oauth; HttpOnly; SameSite=Lax; Max-Age=900${secure}`);
    }
    if (req.method !== "POST") return json({ error: "not_found" }, 404);
    const o = req.headers.get("origin");
    if (o && o !== origin) return page("Can't connect", "<h1>Can't connect</h1><p>Start connecting again from your assistant.</p>", 403);
    const form = await req.formData();
    const raw = String(form.get("request") || "");
    const r = await verify(secret, raw, "mcp-req");
    const cookie = (req.headers.get("cookie") || "").split(";").map((s) => s.trim()).find((s) => s.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1);
    const consent = await verify(secret, cookie, "mcp-consent");
    if (!r || r.origin !== origin || !consent || consent.req !== (await sha(raw)))
      return page("Can't connect", "<h1>Can't connect</h1><p>Your session for this request ended. Start connecting again.</p>", 403);
    const clear = `${COOKIE}=; Path=/_sky/oauth; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
    const back = new URL(r.to);
    if (r.state) back.searchParams.set("state", r.state);
    back.searchParams.set("iss", origin);
    if (form.get("decision") !== "allow") { back.searchParams.set("error", "access_denied"); return redirect(back.toString(), clear); }
    back.searchParams.set("code", await sign(secret, { kind: "mcp-code", origin, client: r.client, clientName: r.clientName, to: r.to, challenge: r.challenge, resource: r.resource, email: consent.email, name: consent.name, role: consent.role }, 60));
    return redirect(back.toString(), clear);
  }

  if (p === "/_sky/oauth/token" && req.method === "POST") {
    const f = await req.formData().catch(() => null);
    if (!f) return oauthError("invalid_request", "Send the request as application/x-www-form-urlencoded.");
    const g = (k) => String(f.get(k) ?? "");
    if (!(await client(g("client_id")))) return oauthError("invalid_client", "Unknown client.", 401);
    let grant;
    if (g("grant_type") === "authorization_code") {
      const c = await verify(secret, g("code"), "mcp-code");
      if (!c || c.origin !== origin || c.client !== g("client_id") || c.to !== g("redirect_uri")) return oauthError("invalid_grant", "The code is invalid or expired.");
      if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(g("code_verifier")) || (await sha(g("code_verifier"))) !== c.challenge) return oauthError("invalid_grant", "code_verifier doesn't match.");
      grant = { origin, client: c.client, clientName: c.clientName, resource: c.resource, email: c.email, name: c.name, role: c.role, grant: "g_" + crypto.randomUUID().slice(0, 18) };
    } else if (g("grant_type") === "refresh_token") {
      const r = await verify(secret, g("refresh_token"), "mcp-refresh");
      if (!r || r.origin !== origin || r.client !== g("client_id")) return oauthError("invalid_grant", "Connect again from your assistant.");
      const { kind: _k, exp: _e, ...rest } = r;
      grant = rest;
    } else return oauthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
    return json({
      access_token: await sign(secret, { ...grant, kind: "mcp-access" }, ACCESS_TTL), token_type: "Bearer", expires_in: ACCESS_TTL,
      refresh_token: await sign(secret, { ...grant, kind: "mcp-refresh" }, REFRESH_TTL), scope: "mcp",
    }, 200, { pragma: "no-cache" });
  }
  // Nothing is stored, so there's nothing to revoke: tokens run out on their own (RFC 7009 answers 200 either way).
  if (p === "/_sky/oauth/revoke" && req.method === "POST") return new Response(null, { status: 200, headers: CORS });
  return json({ error: "not_found" }, 404);
}

/** A call to /_mcp or the API prefix: check the token, then pass it on with the platform's headers. */
async function guard(req, env, url, mcp, secret) {
  const origin = url.origin;
  const m = MCP_PATH.exec(url.pathname);
  const fits = (aud) => (m ? aud === `${origin}/_mcp${m[1] ? "/" + m[1] : ""}` : typeof aud === "string" && (aud === `${origin}/_mcp` || (aud.startsWith(`${origin}/_mcp/`) && MCP_PATH.test(aud.slice(origin.length)))));
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") || "")?.[1];
  const t = bearer ? await verify(secret, bearer, "mcp-access") : null;
  if (!t || t.origin !== origin || !fits(t.resource)) {
    const res = m ? url.pathname.replace(/\/$/, "") : "/_mcp";
    return new Response(JSON.stringify({ error: "invalid_token", error_description: "Connect with OAuth: this server's sign-in is described at the resource_metadata URL." }), {
      status: 401,
      headers: { ...CORS, "content-type": "application/json", "cache-control": "no-store", "www-authenticate": `Bearer${bearer ? ' error="invalid_token",' : ""} resource_metadata="${origin}/.well-known/oauth-protected-resource${res}"` },
    });
  }
  const fwd = new Request(req);
  for (const h of [...fwd.headers.keys()]) if (h.startsWith("x-sky-")) fwd.headers.delete(h);
  fwd.headers.delete("authorization");
  // The same call as a user token (docs/sky-users.md), signed like the stand-in's sessions (standalone.js).
  const iat = Math.floor(Date.now() / 1000);
  fwd.headers.set(TOKEN_HEADER, await signUserToken({
    iss: "sky", aud: env?.SKY_APP_ID || "local", sub: "0", email: t.email, name: t.name || "", role: t.role === "user" || !t.role ? "member" : t.role,
    dev: t.role === "owner", sid: t.grant, kind: "mcp", via: t.via || `mcp:${t.clientName}`, ...(t.via ? {} : { grant: t.grant }), iat, exp: iat + MCP_TTL,
  }, `${secret}:user-token`));
  fwd.headers.set("x-sky-user-id", "0");
  fwd.headers.set("x-sky-user-email", t.email);
  fwd.headers.set("x-sky-user-name", encodeURIComponent(t.name || ""));
  fwd.headers.set("x-sky-user-role", t.role || "user");
  fwd.headers.set("x-sky-grant", t.grant);
  fwd.headers.set("x-sky-client", encodeURIComponent(t.clientName));
  fwd.headers.set("x-sky-scopes", "mcp");
  const key = /\/_mcp\/([a-z0-9-]+)$/.exec(t.resource)?.[1];
  if (key) fwd.headers.set("x-sky-mcp-key", key);
  return { req: fwd };
}

export { MCP_STANDIN };
