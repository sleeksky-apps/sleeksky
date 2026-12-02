import { test } from "node:test";
import assert from "node:assert/strict";
import { mcpStandin } from "../src/mcp-standin.js";
import { sign } from "../src/tokens.js";
import { mcpIdentity } from "../src/index.js";
import { readUserToken, signingKey } from "../src/users.js";

const O = "http://localhost:8787", SECRET = "s".repeat(40);
const opts = { mcp: { consent: ["see your tasks"], api: "/v1" }, secret: SECRET, name: "Tasks", consolePath: "/_sky/console" };
const call = (path, init = {}) => { const req = new Request(O + path, init); return mcpStandin(req, {}, new URL(req.url), opts); };
const b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

test("the whole connect flow, then calls carry the platform's headers", async () => {
  // 401 points at the metadata
  const anon = await call("/_mcp", { method: "POST" });
  assert.equal(anon.status, 401);
  assert.match(anon.headers.get("www-authenticate"), /resource_metadata="http:\/\/localhost:8787\/\.well-known\/oauth-protected-resource\/_mcp"/);
  assert.deepEqual((await (await call("/.well-known/oauth-protected-resource/_mcp")).json()).authorization_servers, [O]);
  assert.equal((await (await call("/.well-known/oauth-authorization-server")).json()).token_endpoint, `${O}/_sky/oauth/token`);

  // register
  assert.equal((await call("/_sky/oauth/register", { method: "POST", body: JSON.stringify({ redirect_uris: ["http://evil.com/cb"] }) })).status, 400);
  const redirect = "http://localhost:6274/cb";
  const reg = await (await call("/_sky/oauth/register", { method: "POST", body: JSON.stringify({ client_name: "Inspector", redirect_uris: [redirect] }) })).json();

  // authorize → the stand-in's sign-in page
  const verifier = "v".repeat(50);
  const challenge = b64(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const q = new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", state: "xyz" });
  const auth = await call(`/_sky/oauth/authorize?${q}`);
  const hop = new URL(auth.headers.get("location"));
  assert.equal(hop.pathname, "/_sky/console/auth");
  assert.equal(hop.searchParams.get("redirect"), `${O}/_sky/oauth/callback`);

  // sign-in hands back a code (what the console page does), then consent
  const code = await sign(SECRET, { kind: "auth", email: "dev@localhost", name: "Developer", owner: true, redirect: `${O}/_sky/oauth/callback` }, 120);
  const state = hop.searchParams.get("state");
  const consent = await call(`/_sky/oauth/callback?${new URLSearchParams({ code, state })}`);
  const html = await consent.text();
  assert.match(html, /Allow <b>Inspector<\/b> to use Tasks/);
  assert.match(html, /see your tasks/);
  const cookie = consent.headers.get("set-cookie").split(";")[0];
  const post = (c, origin = O) => call("/_sky/oauth/callback", { method: "POST", headers: { cookie: c, origin, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ request: state, decision: "allow" }) });
  assert.equal((await post("")).status, 403);           // no consent cookie
  assert.equal((await post(cookie, "http://evil.com")).status, 403);
  const back = new URL((await post(cookie)).headers.get("location"));
  assert.equal(back.origin + back.pathname, redirect);
  assert.equal(back.searchParams.get("state"), "xyz");

  // token
  const token = (body) => call("/_sky/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
  assert.equal((await token({ grant_type: "authorization_code", code: back.searchParams.get("code"), client_id: reg.client_id, redirect_uri: redirect, code_verifier: "w".repeat(50) })).status, 400);
  const t = await (await token({ grant_type: "authorization_code", code: back.searchParams.get("code"), client_id: reg.client_id, redirect_uri: redirect, code_verifier: verifier })).json();
  assert.equal(t.token_type, "Bearer");

  // a call: passed on with the platform's headers, identity readable with mcpIdentity
  const r = await call("/_mcp", { method: "POST", headers: { authorization: `Bearer ${t.access_token}`, "x-sky-user-email": "forged@x.com" } });
  assert.ok(r.req);
  assert.equal(r.req.headers.get("authorization"), null);
  const who = mcpIdentity(r.req, { [Symbol.for("sleeksky.mcp-standin")]: true });
  assert.equal(who.email, "dev@localhost");
  assert.equal(who.role, "owner");
  assert.equal(who.client, "Inspector");
  assert.equal(mcpIdentity(r.req, {}), null); // not vouched for: no APP_ID, no stand-in mark
  // the same call as a user token (docs/sky-users.md)
  const ut = await readUserToken(r.req.headers.get("x-sky-user-token"), (await signingKey(`${SECRET}:user-token`)).publicKey);
  assert.equal(ut.kind, "mcp");
  assert.equal(ut.via, "mcp:Inspector");

  // the API prefix takes it; another key doesn't; refresh works
  assert.ok((await call("/v1/bootstrap", { headers: { authorization: `Bearer ${t.access_token}` } })).req);
  assert.equal((await call("/_mcp/other", { method: "POST", headers: { authorization: `Bearer ${t.access_token}` } })).status, 401);
  const t2 = await (await token({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: reg.client_id })).json();
  assert.ok((await call("/_mcp", { method: "POST", headers: { authorization: `Bearer ${t2.access_token}` } })).req);

  // other paths are the app's
  assert.equal(await call("/api/tasks"), null);
});

test("without a secret it says how to set it up", async () => {
  const req = new Request(O + "/_mcp", { method: "POST" });
  assert.equal((await mcpStandin(req, {}, new URL(req.url), { ...opts, secret: null })).status, 503);
});
