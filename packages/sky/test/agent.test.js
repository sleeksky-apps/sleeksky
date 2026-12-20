// The stand-in's agent API (docs/mcp-client.md): an agent app lists the person's apps and calls their MCP servers as
// them, and the target app's own stand-in lets the call in as that person, marked as the agent's.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { skySignIn } from "../src/index.js";
import { mcpStandin } from "../src/mcp-standin.js";
import { sign } from "../src/tokens.js";
import { readUserToken, signingKey } from "../src/users.js";

register("./stubs/hooks.mjs", import.meta.url);
let createSky;
before(async () => ({ createSky } = await import("../src/standalone.js")));

const AGENT = "http://localhost:8787", TASKS = "http://localhost:9001";
const AGENT_SECRET = "a".repeat(40), TASKS_SECRET = "t".repeat(40);

// The target app: its withSky's MCP stand-in in front of an app that reports who called.
const seen = [];
const realFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    if (!req.url.startsWith(TASKS)) return realFetch(input, init);
    const r = await mcpStandin(req, {}, new URL(req.url), { mcp: { consent: [] }, secret: TASKS_SECRET, name: "Tasks", consolePath: "/_sky/console" });
    if (r instanceof Response) return r;
    const body = await r.req.json();
    seen.push({ url: r.req.url, token: r.req.headers.get("x-sky-user-token"), session: r.req.headers.get("mcp-session-id"), body });
    return Response.json({ jsonrpc: "2.0", id: body.id, result: { ok: true } }, { headers: { "mcp-session-id": "sess-1" } });
  };
});
after(() => { globalThis.fetch = realFetch; });

function agent(apps) {
  const Sky = createSky({ name: "SleekAgent", agentApps: () => apps });
  const s = new Sky({}, { SKY_SECRET: AGENT_SECRET });
  return { SKY_SECRET: AGENT_SECRET, SKY: { fetch: (u, init) => s.fetch(new Request(u, init)) } };
}
async function session(env) {
  const redirect = `${AGENT}/auth/callback`;
  const code = await sign(AGENT_SECRET, { kind: "auth", email: "ana@example.com", name: "Ana", owner: true, redirect }, 120);
  const { setCookie } = await skySignIn(env, new Request(`${redirect}?code=${encodeURIComponent(code)}&state=s`));
  return decodeURIComponent(setCookie.split(";")[0].split("=").slice(1).join("="));
}
const call = (env, path, token, init = {}) => env.SKY.fetch(`https://sky${path}`, { ...init, headers: { ...(token ? { "x-sky-user-token": token } : {}), ...init.headers } });

test("lists the apps, only for a person", async () => {
  const env = agent([{ id: "tasks", name: "SleekTasks", url: TASKS + "/", product: "sleektasks", secret: TASKS_SECRET }, { name: "no id" }]);
  assert.equal((await call(env, "/api/app/agent/apps")).status, 401);
  const d = await (await call(env, "/api/app/agent/apps", await session(env))).json();
  assert.deepEqual(d.user, { email: "ana@example.com", name: "Ana" });
  assert.deepEqual(d.apps, [{ id: "tasks", name: "SleekTasks", product: "sleektasks", color: null, icon: null, url: TASKS, account: null, role: "owner", mcp: true }]);
  assert.deepEqual(d.accounts, []);
});

test("calls an app's MCP server as the person, marked as the agent's call", async () => {
  const env = agent([{ id: "tasks", name: "SleekTasks", url: TASKS, secret: TASKS_SECRET }]);
  const tok = await session(env);
  const res = await call(env, "/api/app/agent/mcp/tasks", tok, {
    method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-session-id": "sess-0" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }),
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("mcp-session-id"), "sess-1");
  assert.deepEqual(await res.json(), { jsonrpc: "2.0", id: 7, result: { ok: true } });
  const got = seen.at(-1);
  assert.equal(got.url, `${TASKS}/_mcp`);
  assert.equal(got.session, "sess-0");
  assert.equal(got.body.method, "tools/list");
  // The target sees the person, via the agent, in a token it can check with its own key.
  const c = await readUserToken(got.token, (await signingKey(`${TASKS_SECRET}:user-token`)).publicKey);
  assert.equal(c.email, "ana@example.com");
  assert.equal(c.kind, "mcp");
  assert.equal(c.via, "agent:SleekAgent");
  assert.equal(c.role, "owner");
});

test("an unknown app, a wrong secret, an app that isn't running", async () => {
  const env = agent([
    { id: "tasks", name: "SleekTasks", url: TASKS, secret: "w".repeat(40) },
    { id: "down", name: "Down", url: "http://127.0.0.1:1", secret: "d".repeat(40) },
  ]);
  const tok = await session(env);
  const post = (id) => call(env, `/api/app/agent/mcp/${id}`, tok, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal((await post("nope")).status, 404);
  assert.equal((await post("tasks")).status, 401);   // the target refuses a token it didn't sign
  const down = await post("down");
  assert.equal(down.status, 502);
  assert.match((await down.json()).error, /isn't answering/);
});

test("reportProblem: only for a signed-in person, with a type and some text", async () => {
  const env = agent([]);
  const post = (token, body) => call(env, "/api/app/issues/report", token, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await post(null, { type: "bug", text: "Saving fails" })).status, 401);
  const tok = await session(env);
  assert.equal((await post(tok, { type: "feature", text: "Saving fails" })).status, 400);
  const ok = await post(tok, { type: "bug", text: "Saving a task fails" });
  assert.equal(ok.status, 201);
  assert.equal((await ok.json()).ok, true);
});

test("reportAppProblem: only about an app the person can use", async () => {
  const env = agent([{ id: "tasks", name: "SleekTasks", url: TASKS, secret: TASKS_SECRET }]);
  const tok = await session(env);
  const post = (app, body) => call(env, `/api/app/agent/report/${app}`, tok, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await post("other", { type: "bug", text: "move_task fails" })).status, 404);
  assert.equal((await post("tasks", { type: "bug", text: "move_task fails", tool: "move_task" })).status, 201);
});

test("myReports: only for a signed-in person", async () => {
  const env = agent([]);
  assert.equal((await call(env, "/api/app/issues/mine")).status, 401);
  const t = await session(env);
  assert.equal((await call(env, "/api/app/issues/report", t, { method: "POST", body: JSON.stringify({ type: "idea", text: "Export as CSV" }) })).status, 201);
  const { reports } = await (await call(env, "/api/app/issues/mine", t)).json();
  assert.equal(reports[0].text, "Export as CSV"); assert.equal(reports[0].state, "open");
});

test("a report's image: kept with it, shown only to the person who sent it, with updates", async () => {
  const env = agent([]);
  const t = await session(env);
  const png = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 1, 2, 3));
  const send = (image) => call(env, "/api/app/issues/report", t, { method: "POST", body: JSON.stringify({ type: "bug", text: "The button overlaps", image }) });
  assert.equal((await send({ type: "image/gif", data: png })).status, 400);
  const { id } = await (await send({ type: "image/png", data: png })).json();
  const { reports } = await (await call(env, "/api/app/issues/mine", t)).json();
  const mine = reports.find((r) => r.id === id);
  assert.equal(mine.image, true); assert.equal(mine.imageData, undefined); assert.equal(mine.updates.length, 1);
  const img = await call(env, `/api/app/issues/mine/${id}/image`, t);
  assert.equal(img.headers.get("content-type"), "image/png");
  assert.equal(new Uint8Array(await img.arrayBuffer())[0], 0x89);
  assert.equal((await call(env, `/api/app/issues/mine/${id}/image`)).status, 401);
});

test("prefs: a person's, merged at the top level, null removes, sky keys limited", async () => {
  const { prefs, SkyError } = await import("../src/index.js");
  const env = agent([]);
  const as = await session(env);
  await assert.rejects(prefs.all(env, {}), (e) => e instanceof SkyError && e.status === 401);
  assert.deepEqual(await prefs.set(env, "product", { a: 1, b: 2, tour: { done: false, step: 2 } }, { as }), { a: 1, b: 2, tour: { done: false, step: 2 } });
  assert.deepEqual(await prefs.set(env, "product", { b: 3, tour: { done: true } }, { as }), { a: 1, b: 3, tour: { done: true } });
  assert.deepEqual(await prefs.set(env, "product", { a: null }, { as }), { b: 3, tour: { done: true } });
  await prefs.set(env, "global", { b: 1, g: 1 }, { as });
  const all = await prefs.all(env, { as });
  assert.deepEqual(all.merged, { b: 3, g: 1, tour: { done: true } });
  assert.deepEqual(await prefs.get(env, "account", { as }), {});
  await assert.rejects(prefs.set(env, "global", { "a.b": 1 }, { as }), /valid key/);
  await prefs.set(env, "global", { theme: "dark" }, { as, ns: "sky" });
  await assert.rejects(prefs.set(env, "account", { layout: [] }, { as, ns: "sky" }), /can't change layout/);
  assert.deepEqual(await prefs.get(env, "global", { as, ns: "sky" }), { theme: "dark" });
  assert.equal((await prefs.get(env, "global", { as })).theme, undefined);
});
