// POST /_sky/users (sky-call.js, withSky's users option).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { signSkyCall, verifySkyCall, skyCallKey, callSkyUsers, usersBody } from "../src/sky-call.js";

register("./stubs/hooks.mjs", import.meta.url);
let withSky;
before(async () => ({ withSky } = await import("../src/standalone.js")));

const app = { fetch: () => new Response("app") };
const user = { email: "Owner@Example.com", name: "Owner", role: "owner", platform_user_id: "7" };

test("sign/verify: good, tampered, stale, wrong key", async () => {
  const call = { path: "/_sky/users", body: '{"a":1}' };
  const sig = await signSkyCall("k1", call);
  assert.match(sig, /^t=\d+,v1=[0-9a-f]{64}$/);
  assert.ok(await verifySkyCall("k1", sig, call));
  assert.ok(!(await verifySkyCall("k2", sig, call)));
  assert.ok(!(await verifySkyCall("k1", sig, { ...call, body: '{"a":2}' })));
  assert.ok(!(await verifySkyCall("k1", sig, { ...call, path: "/_sky/other" })));
  assert.ok(!(await verifySkyCall("k1", sig, { ...call, now: Date.now() + 301_000 })));
  assert.ok(!(await verifySkyCall("k1", null, call)));
  assert.ok(!(await verifySkyCall(null, sig, call)));
});

test("key: SKY_CALL_KEY wins; derived from SKY_SECRET off the platform; none on the platform without it", async () => {
  assert.equal(await skyCallKey({ SKY_CALL_KEY: "abc" }), "abc");
  const d = await skyCallKey({ SKY_SECRET: "s" });
  assert.match(d, /^[0-9a-f]{64}$/);
  assert.equal(await skyCallKey({ SKY_SECRET: "s" }), d);
  assert.equal(await skyCallKey({ APP_ID: "a", SKY_SECRET: "s" }), null);
  assert.equal(await skyCallKey({}), null);
  assert.ok(await skyCallKey({ DEV_SIGNIN: "1" }, true));
  assert.equal(await skyCallKey({ DEV_SIGNIN: "1" }, false), null);
});

test("body validation", () => {
  assert.equal(typeof usersBody({ op: "delete", user }), "string");
  assert.equal(typeof usersBody({ op: "upsert", user: { ...user, role: "superuser" } }), "string");
  assert.equal(usersBody({ op: "upsert", user: { ...user, role: "admin" } }).user.role, "admin");
  assert.equal(typeof usersBody({ op: "upsert", user: { ...user, email: "nope" } }), "string");
  assert.deepEqual(usersBody({ op: "upsert", user, reason: "provision" }).user.email, "owner@example.com");
});

function via(wrapped, env) {
  return (u, init) => wrapped.fetch(new Request(u, init), env, {});
}

test("withSky: on the platform, a signed upsert reaches the handler", async () => {
  const seen = [];
  const env = { APP_ID: "a1", SKY_CALL_KEY: "key-1" };
  const w = withSky(app, { users: { upsert: async (e, u) => { seen.push([e.APP_ID, u]); return { ok: true }; } } });
  const r = await callSkyUsers("https://x.sleeksky.app", "key-1", user, { reason: "provision", fetch: via(w, env) });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
  assert.deepEqual(seen, [["a1", { email: "owner@example.com", name: "Owner", platform_user_id: "7", role: "owner", team: undefined, reason: "provision" }]]);
  const bad = await callSkyUsers("https://x.sleeksky.app", "other", user, { fetch: via(w, env) });
  assert.equal(bad.status, 401);
  assert.equal(seen.length, 1);
  const noKey = await callSkyUsers("https://x.sleeksky.app", "key-1", user, { fetch: via(w, { APP_ID: "a1" }) });
  assert.equal(noKey.status, 401, "no SKY_CALL_KEY on the instance: refused");
});

test("withSky: 404 without a handler; other /_sky/* untouched; bad body 400; handler errors 500/422", async () => {
  const env = { APP_ID: "a1", SKY_CALL_KEY: "k" };
  assert.equal((await callSkyUsers("https://x", "k", user, { fetch: via(withSky(app), env) })).status, 404);
  assert.equal((await callSkyUsers("https://x", "k", { ...user, role: "boss" }, { fetch: via(withSky(app, { users: { upsert: () => ({ ok: true }) } }), env) })).status, 400);
  assert.equal((await callSkyUsers("https://x", "k", user, { fetch: via(withSky(app, { users: { upsert: () => { throw new Error("db down"); } } }), env) })).status, 500);
  assert.equal((await callSkyUsers("https://x", "k", user, { fetch: via(withSky(app, { users: { upsert: () => ({ ok: false, error: "no" }) } }), env) })).status, 422);
});

test("withSky: off the platform, signed with the key derived from SKY_SECRET", async () => {
  const env = { SKY_SECRET: "x".repeat(40) };
  const seen = [];
  const w = withSky(app, { users: { upsert: (e, u) => { seen.push(u.email); } } });
  const key = await skyCallKey(env, true);
  assert.equal((await callSkyUsers("http://localhost:8787", key, user, { fetch: via(w, env) })).status, 200);
  assert.deepEqual(seen, ["owner@example.com"]);
  assert.equal((await callSkyUsers("http://localhost:8787", "guess", user, { fetch: via(w, env) })).status, 401);
});
