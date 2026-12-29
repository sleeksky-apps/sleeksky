// The location picker on the stand-in: ticket, page, usage. The page itself is tried in a browser.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { forgetSkyInfo, locationTicket, skyHas, skySignIn, skyUsage } from "../src/index.js";
import { directionsUrl } from "../src/location.js";
import { sign } from "../src/tokens.js";

register("./stubs/hooks.mjs", import.meta.url);
let createSky, withSky;
before(async () => ({ createSky, withSky } = await import("../src/standalone.js")));

const O = "http://localhost:8787";
function d1() {
  const db = new DatabaseSync(":memory:");
  const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), async first() { return db.prepare(sql).get(...args) ?? null; }, async all() { return { results: db.prepare(sql).all(...args) }; }, async run() { db.prepare(sql).run(...args); return { meta: {} }; } });
  return { prepare: (sql) => stmt(sql) };
}
function world(vars = {}) {
  forgetSkyInfo();
  const env = { SKY_SECRET: "x".repeat(40), DEV_SIGNIN: "1", DB: d1(), ...vars };
  const Sky = createSky(), s = new Sky({}, env);
  return { ...env, SKY: { fetch: (u, init) => s.fetch(new Request(u, init)) } };
}
async function person(env) {
  const redirect = `${O}/cb`, code = await sign(env.SKY_SECRET, { kind: "auth", email: "ann@x.com", name: "Ann", redirect }, 60);
  const { setCookie } = await skySignIn(env, new Request(`${redirect}?code=${encodeURIComponent(code)}`));
  return (origin = O) => new Request(`${O}/api/location`, { method: "POST", headers: { cookie: setCookie.split(";")[0], origin } });
}

test("a signed-in person gets a ticket whose page only their app can frame, and it's metered", async () => {
  const env = world(), req = await person(env), app = withSky({ fetch: () => new Response("app") });
  assert.equal(await skyHas(env, "location"), true);
  await assert.rejects(locationTicket(env, new Request(`${O}/api/location`, { method: "POST" })), { status: 401 });
  await assert.rejects(locationTicket(env, req("https://evil.example")), { status: 400 });
  const { url } = await locationTicket(env, req());
  assert.ok(url.startsWith(`${O}/_sky/console/location?ticket=`));
  const res = await app.fetch(new Request(url), env, {});
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-security-policy"), /frame-ancestors http:\/\/localhost:8787$/);
  const html = await res.text(), token = /"token":"([^"]+)"/.exec(html)[1];
  const report = (t) => app.fetch(new Request(`${O}/_sky/console/location/usage`, { method: "POST", body: JSON.stringify({ token: t, searches: 3, places: 1 }) }), env, {});
  assert.equal((await report(token)).status, 204);
  assert.equal((await report("nope")).status, 400);
  const u = await skyUsage(env);
  assert.equal(u.byFeature[0].name, "Maps");
  assert.ok(Math.abs(u.month - (0.007 + 3 * 0.00283 + 0.005)) < 1e-9);
  assert.equal((await app.fetch(new Request(`${O}/_sky/console/location?ticket=bad`), env, {})).status, 410);
});

test("the small map of a saved point is free, and only the app can frame it", async () => {
  const env = world(), req = await person(env), app = withSky({ fetch: () => new Response("app") });
  await assert.rejects(locationTicket(env, new Request(`${O}/api/location/view`), { view: true }), { status: 401 });
  const { url } = await locationTicket(env, req(), { view: true });
  assert.ok(url.startsWith(`${O}/_sky/console/location/view?ticket=`));
  const res = await app.fetch(new Request(url), env, {});
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-security-policy"), /frame-src https:\/\/www\.google\.com;.*frame-ancestors http:\/\/localhost:8787$/);
  assert.equal((await skyUsage(env)).month, 0);
  // Its ticket doesn't open the picker, which is charged.
  assert.equal((await app.fetch(new Request(url.replace("/view", "")), env, {})).status, 410);
  assert.equal((await app.fetch(new Request(`${O}/_sky/console/location/view?ticket=bad`), env, {})).status, 410);
});

test("deployed on its own it needs a key", async () => {
  const env = world({ DEV_SIGNIN: undefined, APP_URL: "https://app.example.com" });
  assert.equal(await skyHas(env, "location"), false);
  const keyed = world({ DEV_SIGNIN: undefined, APP_URL: "https://app.example.com", GOOGLE_MAPS_KEY: "k" });
  assert.equal(await skyHas(keyed, "location"), true);
});

test("directions links", () => {
  assert.equal(directionsUrl({ lat: 40.5, lng: -89.1 }), "https://www.google.com/maps/dir/?api=1&destination=40.5%2C-89.1");
  assert.match(directionsUrl({ lat: 1, lng: 2 }, { app: "apple" }), /^https:\/\/maps\.apple\.com/);
});
