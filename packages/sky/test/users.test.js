import { test, before } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { forgetSkyInfo, jobToken, renewedSessionCookie, sky, skySignIn, skySignOut, skyUser, SkyError } from "../src/index.js";
import { interfaceOf, parseTtl, readUserToken, signUserToken, signingKey, userSettings, modeRefusal, sessionCookie, tokenOf } from "../src/users.js";
import { sign } from "../src/tokens.js";

register("./stubs/hooks.mjs", import.meta.url);
let createSky;
before(async () => ({ createSky } = await import("../src/standalone.js")));

const O = "http://localhost:8787";
const env0 = { SKY_SECRET: "x".repeat(40) };
function world(options = {}) {
  const Sky = createSky(options);
  const s = new Sky({}, env0);
  return { ...env0, SKY: { fetch: (u, init) => s.fetch(new Request(u, init)) } };
}
async function signIn(env) {
  const redirect = `${O}/auth/callback`;
  const code = await sign(env0.SKY_SECRET, { kind: "auth", email: "ana@example.com", name: "Ana", owner: false, redirect }, 120);
  return skySignIn(env, new Request(`${redirect}?code=${encodeURIComponent(code)}&state=s1`));
}
const withCookie = (setCookie) => new Request(`${O}/`, { headers: { cookie: setCookie.split(";")[0] } });

test("users core: tokens, ttl, interfaces, modes", async () => {
  const { publicKey } = await signingKey("k");
  const iat = Math.floor(Date.now() / 1000);
  const t = await signUserToken({ iss: "sky", aud: "local", sub: "1", email: "a@b.c", name: "A", role: "member", dev: false, sid: "s", kind: "job", iat, exp: iat + 60 }, "k");
  assert.equal((await readUserToken(t, publicKey)).kind, "job");
  assert.equal(await readUserToken(t, (await signingKey("other")).publicKey), null);
  assert.equal(parseTtl("2h"), 7200);
  assert.equal(interfaceOf("sky", "POST", "/api/app/jobs/token"), "jobs.token");
  assert.equal(modeRefusal(userSettings()["jobs.token"], null).code, "user_required");
  assert.equal(modeRefusal(userSettings({ "mail.send": { mode: "required" } })["mail.send"], null).code, "user_required");
  assert.equal(tokenOf(new Request(O, { headers: { cookie: `a=1; ${sessionCookie("tok").split(";")[0]}` } })), "tok");
  assert.match(sessionCookie(null), /Max-Age=0/);
});

test("stand-in: sign in, who's signed in, job tokens, sign out", async () => {
  forgetSkyInfo();
  const env = world();
  const { who, setCookie, state } = await signIn(env);
  assert.equal(who.email, "ana@example.com");
  assert.equal(state, "s1");
  assert.match(setCookie, /^__sky_session=.+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=/);

  const req = withCookie(setCookie);
  const me = await skyUser(env, req);
  assert.equal(me.email, "ana@example.com");
  assert.equal(me.kind, "session");
  assert.equal(me.role, "member");
  assert.equal(await skyUser(env, new Request(O)), null, "no cookie, nobody");

  // jobs need a person; a job token can make another
  await assert.rejects(jobToken(env, null, { purpose: "x" }), (e) => e instanceof SkyError && e.code === "user_required");
  await assert.rejects(jobToken(env, req, {}), /purpose is required/);
  const job = await jobToken(env, req, { purpose: "build g_1", ttl: "2h" });
  const jobMe = await skyUser(env, new Request(O, { headers: { "x-sky-user-token": job.token } }));
  assert.equal(jobMe.kind, "job");
  assert.equal(jobMe.purpose, "build g_1");
  assert.equal(jobMe.via, "session");
  assert.ok(Math.abs(job.expires_at - (Date.now() + 7200_000)) < 5000);
  const child = await jobToken(env, job.token, { purpose: "follow-up" });
  assert.ok(child.token);

  // sign-out takes a session only
  await assert.rejects(sky(env, "/auth/signout", { method: "POST", as: job.token }), (e) => e.code === "user_forbidden");
  assert.match(await skySignOut(env, req), /Max-Age=0/);
});

test("stand-in: bad tokens are refused, never treated as the app", async () => {
  forgetSkyInfo();
  const env = world();
  await assert.rejects(sky(env, "/api/app/init", { as: "nope" }), (e) => e.code === "user_invalid" && e.action?.signin);
  const { setCookie } = await signIn(env);
  const other = world();
  other.SKY_SECRET = env.SKY_SECRET;
  // a token from another key
  const iat = Math.floor(Date.now() / 1000);
  const forged = await signUserToken({ iss: "sky", aud: "local", sub: "1", email: "a@b.c", name: "", role: "owner", dev: true, sid: "s", kind: "session", iat, exp: iat + 60 }, "someone-else");
  await assert.rejects(sky(env, "/api/app/init", { as: forged }), (e) => e.code === "user_invalid");
  // expired
  const old = await signUserToken({ iss: "sky", aud: "local", sub: "1", email: "a@b.c", name: "", role: "member", dev: false, sid: "s", kind: "session", iat: iat - 100, exp: iat - 1 }, `${env0.SKY_SECRET}:user-token`);
  await assert.rejects(sky(env, "/api/app/init", { as: old }), (e) => e.code === "user_expired");
  assert.ok(await sky(env, "/api/app/init", { as: withCookie(setCookie) }));
});

test("stand-in: the manifest's sky.users raises modes; init reports them", async () => {
  forgetSkyInfo();
  const env = world({ users: { "cache.invalidate": { mode: "required" } } });
  await assert.rejects(sky(env, "/api/app/cache/invalidate", { method: "POST" }), (e) => e.status === 401 && e.code === "user_required");
  const { setCookie } = await signIn(env);
  assert.deepEqual(await sky(env, "/api/app/cache/invalidate", { method: "POST", as: withCookie(setCookie) }), { ok: true });
  const init = await sky(env, "/api/app/init");
  assert.equal(init.users["cache.invalidate"].mode, "required");
  assert.equal(init.users["mail.send"].mode, "optional");
  assert.equal(init.user_token_key, (await signingKey(`${env0.SKY_SECRET}:user-token`)).publicKey);
});

test("a session past half its life is renewed, and the renewal is kept for the cookie", async () => {
  forgetSkyInfo();
  const env = world();
  const iat = Math.floor(Date.now() / 1000) - 20 * 86400;
  const aging = await signUserToken({ iss: "sky", aud: "local", sub: "0", email: "a@b.c", name: "", role: "member", dev: false, sid: "local", kind: "session", iat, exp: iat + 30 * 86400 }, `${env0.SKY_SECRET}:user-token`);
  const req = new Request(`${O}/`, { headers: { cookie: `__sky_session=${aging}` } });
  await sky(env, "/api/app/init", { as: req });
  const renewed = renewedSessionCookie(req);
  assert.match(renewed, /^__sky_session=/);
  const fresh = decodeURIComponent(renewed.split(";")[0].split("=")[1]);
  const c = await readUserToken(fresh, (await signingKey(`${env0.SKY_SECRET}:user-token`)).publicKey);
  assert.ok(c.exp > iat + 30 * 86400, "a later expiry");
});

// ---------------- shared folders: files() with `as`, and the local stand-in (shared-local.js)

import { files } from "../src/files.js";
import { wrapShared } from "../src/shared-local.js";

function memBucket() {
  const m = new Map();
  const obj = (key, v) => v && ({ key, size: v.body.length, customMetadata: v.meta, text: async () => v.body });
  return { m,
    async head(k) { return obj(k, m.get(k)); }, async get(k) { return obj(k, m.get(k)); },
    async put(k, body, o = {}) { m.set(k, { body: String(body), meta: o.customMetadata }); return obj(k, m.get(k)); },
    async delete(ks) { for (const k of [ks].flat()) m.delete(k); },
    async list(o = {}) { return { objects: [...m.keys()].filter((k) => k.startsWith(o.prefix ?? "")).sort().map((k) => obj(k, m.get(k))), truncated: false, delimitedPrefixes: [] }; },
  };
}

test("shared folders off the platform: same folders and rules, the person from the stand-in's tokens", async () => {
  const env = { ...env0, PKG: memBucket(), USR: memBucket(), FILES: memBucket() };
  const r2 = [{ binding: "FILES" }, { binding: "PKG", scope: "package" }, { binding: "USR", scope: "user" }];
  const e = wrapShared(env, r2, "zappy");
  assert.equal(e.FILES, env.FILES, "the app's own bucket is left alone");
  const iat = Math.floor(Date.now() / 1000);
  const tok = (over = {}) => signUserToken({ iss: "sky", aud: "local", sub: "5", email: "ana@x.com", name: "", role: "member", dev: false, sid: "local", kind: "session", iat, exp: iat + 600, ...over }, `${env0.SKY_SECRET}:user-token`);

  const pkg = files(e.PKG);
  await assert.rejects(pkg.put("a.txt", "x"), (err) => err instanceof SkyError && err.code === "user_required");
  await assert.rejects(pkg.put("a.txt", "x", { as: await tok() }), (err) => err.code === "user_forbidden" && err.status === 403);
  const req = new Request(O, { headers: { cookie: `__sky_session=${await tok({ role: "owner" })}` } });
  const o = await pkg.put("a.txt", "hi", { as: req });
  assert.equal(o.key, "a.txt");
  assert.deepEqual(env.PKG.m.get("_pkg/zappy/a.txt").meta, { by: "ana@x.com", app: "local" });
  assert.equal(await (await pkg.get("a.txt")).text(), "hi");
  assert.deepEqual((await pkg.list()).objects.map((x) => x.key), ["a.txt"]);

  const usr = files(e.USR);
  await assert.rejects(usr.get("p.json"), (err) => err.code === "user_required");
  await usr.put("p.json", "{}", { as: await tok({ sub: "9" }) });
  assert.ok(env.USR.m.has("_user/9/zappy/p.json"));
  assert.equal((await usr.list({ as: await tok({ sub: "10" }) })).objects.length, 0, "another person sees none of it");
});

test("skyUser: a token names its master key (kid); init's user_token_keys picks the key, user_token_key alone still works", async () => {
  const { keyFor, tokenKid } = await import("../src/users.js");
  const k1 = await signingKey("k1-secret-".repeat(4)), k2 = await signingKey("k2-secret-".repeat(4));
  const b64u = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: "sky", aud: "t-app", sub: "7", email: "a@b.co", name: "A", role: "member", dev: false, sid: "s1", kind: "session", iat: now, exp: now + 600 };
  const make = async (key, kid) => {
    const head = b64u(JSON.stringify({ alg: "EdDSA", typ: "JWT", ...(kid ? { kid } : {}) })), body = b64u(JSON.stringify(claims));
    const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key.privateKey, new TextEncoder().encode(`${head}.${body}`)));
    return `${head}.${body}.${btoa(String.fromCharCode(...sig)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
  };
  const old = await make(k1), fresh = await make(k2, "k2");
  assert.equal(tokenKid(old), "k1");
  assert.equal(tokenKid(fresh), "k2");
  const keys = [{ kid: "k2", key: k2.publicKey }, { kid: "k1", key: k1.publicKey }];
  assert.equal(keyFor(old, keys, k2.publicKey), k1.publicKey);
  assert.equal(keyFor(fresh, [{ kid: "k1", key: k1.publicKey }]), null, "a key the list doesn't hold");
  assert.equal(keyFor(fresh, null, k2.publicKey), k2.publicKey, "an older platform: the single key");

  const envFor = (init) => ({ SKY: { fetch: async () => Response.json({ app: { id: "t-app" }, ttl: 300, ...init }) } });
  const req = (t) => new Request(O, { headers: { "x-sky-user-token": t } });
  forgetSkyInfo();
  const both = envFor({ user_token_key: k2.publicKey, user_token_keys: keys });
  assert.equal((await skyUser(both, req(old)))?.email, "a@b.co", "a k1 token while k2 is current");
  assert.equal((await skyUser(both, req(fresh)))?.email, "a@b.co", "a k2 token");
  forgetSkyInfo();
  const single = envFor({ user_token_key: k1.publicKey });
  assert.equal((await skyUser(single, req(old)))?.email, "a@b.co", "an older platform without the list");
  assert.equal(await skyUser(single, req(fresh)), null);
  forgetSkyInfo();
});

test("stand-in: address slugs, kept in memory, with the platform's rules", async () => {
  const env = world();
  const call = (init) => env.SKY.fetch("https://sky/api/app/slugs", init);
  assert.deepEqual(await (await call()).json(), { slugs: [], base: "local.localhost", address: "local.localhost" });
  const put = (slugs) => call({ method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ slugs }) });
  const r = await put(["portal", "Acme-Help", "portal"]);
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).slugs, ["acme-help", "portal"]);
  assert.deepEqual((await (await call()).json()).slugs, ["acme-help", "portal"]);
  for (const bad of [["ab"], ["a--b"], ["12345"], ["admin"], "portal"]) assert.equal((await put(bad)).status, 400, String(bad));
  assert.deepEqual((await (await put([])).json()).slugs, []);
});
