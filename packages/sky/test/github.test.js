// The github binding off the platform (github.js, github-local.js): the event endpoint, the Github entrypoint, and the
// local console's Repositories tab. Only GitHub itself is stood in for.
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { GITHUB_PATH, serveGithub } from "../src/github.js";
import { signSkyCall } from "../src/sky-call.js";

register("./stubs/hooks.mjs", import.meta.url);
let Github, withSky, mcpUserToken;
before(async () => ({ Github, withSky, mcpUserToken } = await import("../src/standalone.js")));

const KEY = "k".repeat(64), SHA = "a".repeat(40), realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function d1() {
  const db = new DatabaseSync(":memory:");
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    async first() { return db.prepare(sql).get(...args) ?? null; },
    async all() { return { results: db.prepare(sql).all(...args) }; },
    async run() { return { meta: { changes: db.prepare(sql).run(...args).changes } }; },
  });
  return { prepare: (sql) => stmt(sql) };
}

function setup({ token, onEvent } = {}) {
  const env = { DEV_SIGNIN: "1", DB: d1(), ...(token ? { GITHUB_TOKEN: token } : {}) }, calls = [], events = [];
  const repo = (id, name, priv = false) => ({ id, full_name: name, private: priv, description: null, default_branch: "main", archived: false, extra: 1 });
  const all = { "acme/web": repo(5, "acme/web"), "acme/api": repo(6, "acme/api", true), "other/lib": repo(7, "other/lib") };
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url), h = new Headers(init.headers), p = u.pathname;
    calls.push({ url: String(url), auth: h.get("authorization"), method: init.method || "GET" });
    if (u.host === "codeload.github.com") return new Response("tarball");
    let m = /^\/repos\/(.+)$/.exec(p);
    if (m) { const r = all[m[1]]; return r && (!r.private || h.get("authorization")) ? Response.json(r) : Response.json({}, { status: 404 }); }
    m = /^\/repositories\/(\d+)(.*)$/.exec(p);
    const r = Object.values(all).find((x) => x.id === Number(m?.[1]));
    if (!r) return Response.json({}, { status: 404 });
    if (r.id === 7) return m[2] ? Response.json({ message: "Git Repository is empty." }, { status: 409 }) : Response.json(r);
    if (m[2].startsWith("/commits/")) return Response.json({ sha: SHA, commit: { committer: { date: "2026-12-30T00:00:00Z" } } });
    if (m[2] === `/tarball/${SHA}`) return new Response(null, { status: 302, headers: { location: "https://codeload.github.com/x?token=t" } });
    return m[2] ? Response.json({}, { status: 404 }) : Response.json(r);
  };
  const w = withSky({ fetch: () => new Response("app") }, { github: { onEvent: onEvent || ((_e, e) => { events.push(e); }) } });
  const act = async (name, body) => (await w.fetch(new Request(`http://localhost:8787/_sky/local/api/${name}`, { method: "POST", headers: { "x-local-console": "1" }, body: JSON.stringify(body) }), env, { waitUntil() {} })).json();
  const gh = new Github({}, env);
  const link = async (repo_id = 5, ctx = "s1") => {
    const r = (await gh.repos()).repos.find((x) => x.id === repo_id);
    return gh.link({ connection_id: r.connection_id, repo_id, context: { id: ctx, label: "Engineering" } }, await mcpUserToken(env, { email: "ana@example.com", name: "Ana", role: "user" }));
  };
  return { env, w, act, gh, link, calls, events, all };
}

test("POST /_sky/github: signed, known types only; a throw asks for a retry", async () => {
  const post = async (body, key = KEY) => { const b = JSON.stringify(body); return new Request("https://app.example" + GITHUB_PATH, { method: "POST", headers: key ? { "x-sky-signature": await signSkyCall(key, { path: GITHUB_PATH, body: b }) } : {}, body: b }); };
  const seen = [], h = { onEvent: (_e, e) => { seen.push(e); } }, e = { type: "unlinked", event: { link_id: "rl-1" } };
  assert.equal((await serveGithub(await post(e), {}, undefined, KEY)).status, 404);
  assert.equal((await serveGithub(await post(e, null), {}, h, KEY)).status, 401);
  assert.equal((await serveGithub(await post(e, "x".repeat(64)), {}, h, KEY)).status, 401);
  assert.equal((await serveGithub(await post({ type: "nope", event: {} }), {}, h, KEY)).status, 400);
  assert.equal(seen.length, 0);
  assert.equal((await serveGithub(await post(e), {}, h, KEY)).status, 200);
  assert.deepEqual(seen, [e]);
  assert.equal((await serveGithub(await post(e), {}, { onEvent() { throw new Error("db"); } }, KEY)).status, 500);
});

test("on the platform, withSky serves the event with the app's key and env", async () => {
  const seen = [], w = withSky({ fetch: () => new Response("app") }, { github: { onEvent: (env, e) => { seen.push([env.APP_ID, e.type]); } } });
  const b = JSON.stringify({ type: "connection_changed", event: { connected: false } });
  const go = async (key) => (await w.fetch(new Request("https://a.example" + GITHUB_PATH, { method: "POST", headers: { "x-sky-signature": await signSkyCall(key, { path: GITHUB_PATH, body: b }) }, body: b }), { APP_ID: "t-1", SKY_CALL_KEY: KEY }, {})).status;
  assert.equal(await go("x".repeat(64)), 401);
  assert.equal(await go(KEY), 200);
  assert.deepEqual(seen, [["t-1", "connection_changed"]]);
});

test("nothing shared: not connected, with the console to go to", async () => {
  const { gh } = setup();
  assert.deepEqual(await gh.status(), { connected: false, connections: [], manage_url: "http://localhost:8787/_sky/local#repos" });
  assert.deepEqual(await gh.repos(), { repos: [], failed: [] });
});

test("share, list, link as a person, and read", async () => {
  const x = setup();
  assert.equal((await x.act("repo.share", { repo: "https://github.com/acme/web.git" })).ok, true);
  assert.equal(x.events[0].type, "connection_changed"); assert.equal(x.events[0].event.connected, true);
  const [r] = (await x.gh.repos({ query: "WEB" })).repos;
  assert.deepEqual(Object.keys(r).sort(), ["archived", "connection_id", "default_branch", "description", "full_name", "id", "private"]);
  const input = { connection_id: r.connection_id, repo_id: 5, context: { id: "s1", label: "Eng" } };
  assert.equal((await x.gh.link(input)).error.code, "user_invalid");
  assert.equal((await x.gh.link(input, "made.up.token")).error.code, "user_invalid");
  assert.equal((await x.gh.link({ ...input, context: {} }, "x")).error.code, "bad_request");
  const { link } = await x.link();
  assert.equal(link.added_by, "ana@example.com");
  assert.equal((await x.link()).link.id, link.id);
  assert.notEqual((await x.link(5, "s2")).link.id, link.id);
  assert.deepEqual((await x.gh.head(link.id)).commit, { sha: SHA, date: "2026-12-30T00:00:00Z" });
  assert.equal(await new Response((await x.gh.archive(link.id, SHA)).body).text(), "tarball");
  assert.equal((await x.gh.archive(link.id, "main")).error.code, "bad_request");
  assert.equal((await x.gh.archive(link.id, "b".repeat(40))).error.code, "not_found");
  assert.deepEqual(await x.gh.unlink(link.id), { ok: true });
  assert.equal((await x.gh.head(link.id)).error.code, "not_linked");
  assert.equal(x.events.length, 1, "the app isn't told of what it did itself");
});

test("a private repository needs GITHUB_TOKEN, which only GitHub's API gets", async () => {
  assert.match((await setup().act("repo.share", { repo: "acme/api" })).error, /GITHUB_TOKEN/);
  const x = setup({ token: "tk" });
  await x.act("repo.share", { repo: "acme/api" });
  const { link } = await x.link(6);
  await x.gh.archive(link.id, SHA);
  assert.deepEqual([...new Set(x.calls.map((c) => `${new URL(c.url).host} ${c.auth} ${c.method}`))], ["api.github.com Bearer tk GET", "codeload.github.com null GET"]);
});

test("an empty repository has no commit; a rename shows", async () => {
  const x = setup();
  await x.act("repo.share", { repo: "other/lib" });
  const { link } = await x.link(7);
  x.all["other/lib"].full_name = "other/lib2";
  const h = await x.gh.head(link.id);
  assert.equal(h.commit, null); assert.equal(h.repo.full_name, "other/lib2");
});

test("the console takes things away, and the app hears why", async () => {
  const x = setup();
  await x.act("repo.share", { repo: "acme/web" }); await x.act("repo.share", { repo: "other/lib" });
  const c = (await x.gh.status()).connections.find((k) => k.login === "acme");
  const a = (await x.link()).link, b = (await x.link(5, "s2")).link;
  await x.act("github.status", { id: c.id, status: "suspended" });
  assert.equal((await x.gh.head(a.id)).error.code, "suspended");
  assert.deepEqual((await x.gh.repos()).failed.map((f) => f.login), ["acme"]);
  await x.act("github.status", { id: c.id, status: "connected" });
  x.events.length = 0;
  await x.act("repo.unlink", { id: a.id });
  await x.act("repo.unshare", { id: 5 });
  assert.equal((await x.gh.head(b.id)).error.code, "not_linked");
  await x.act("repo.share", { repo: "acme/web" });
  await x.link();
  await x.act("github.disconnect", { id: c.id });
  assert.deepEqual(x.events.map((e) => [e.type, e.event.reason, e.event.context_id]), [["unlinked", "removed", "s1"], ["unlinked", "not_shared", "s2"], ["unlinked", "disconnected", "s1"], ["connection_changed", undefined, undefined]]);
  assert.deepEqual((await x.gh.status()).connections.map((k) => k.login), ["other"]);
});

test("an app that fails to handle an event is shown", async () => {
  const x = setup({ onEvent() { throw new Error("index is busy"); } });
  assert.match((await x.act("repo.share", { repo: "acme/web" })).error, /index is busy.*tries again/);
});

test("not local: nothing is shared, whatever the database holds", async () => {
  const x = setup();
  await x.act("repo.share", { repo: "acme/web" });
  assert.equal((await new Github({}, { ...x.env, APP_URL: "https://wiki.example.com" }).status()).connected, false);
});

test("connectUrl: to the local console's Repositories tab, for a signed-in person", async () => {
  const { env } = setup(), gh = new Github({}, env);
  assert.equal((await gh.connectUrl({ return_to: "http://localhost:8787/code" }, "")).error.code, "user_invalid");
  assert.equal((await gh.connectUrl({ return_to: "javascript:x" }, "")).error.code, "bad_request");
});
