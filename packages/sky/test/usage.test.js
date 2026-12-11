import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { meterLocal, meterResponse, usageLocal } from "../src/usage-local.js";
import { interfaceOf } from "../src/users.js";

function d1() {
  const db = new DatabaseSync(":memory:");
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    async first() { return db.prepare(sql).get(...args) ?? null; },
    async all() { return { results: db.prepare(sql).all(...args) }; },
    async run() { db.prepare(sql).run(...args); return { meta: {} }; },
  });
  return { prepare: (sql) => stmt(sql) };
}

test("usage is an interface", () => assert.equal(interfaceOf("sky", "GET", "/api/app/usage"), "usage"));

test("the stand-in meters calls and reports them per feature, model and person", async () => {
  const db = d1();
  const ann = { email: "ann@x.com", name: "Ann", role: "member" };
  await meterLocal(db, "openrouter", "m/a", { cost: 0.5, tokensIn: 10, tokensOut: 2 }, ann);
  await meterLocal(db, "openrouter", "m/a", { cost: 0.25 }, ann);
  await meterLocal(db, "dataforseo", "seo-data/x", { cost: 1 }, null);
  // A JSON response passes through unchanged and is metered when read.
  const res = meterResponse(db, "openrouter", "m/b", new Response(JSON.stringify({ model: "m/b", usage: { cost: 2, prompt_tokens: 5, completion_tokens: 1 } }), { headers: { "content-type": "application/json" } }), { email: "bo@x.com", role: "owner" });
  assert.equal((await res.json()).usage.cost, 2);
  // A stream: the usage in its last chunk.
  const sse = 'data: {"choices":[]}\n\ndata: {"model":"m/c","usage":{"cost":0.5}}\n\ndata: [DONE]\n\n';
  await (meterResponse(db, "openrouter", "m/c", new Response(sse, { headers: { "content-type": "text/event-stream" } }), null)).text();

  const r = await usageLocal(db, null);
  assert.equal(r.month, 4.25);
  assert.equal(r.monthCalls, 5);
  assert.deepEqual(r.byFeature.map((f) => [f.feature, f.name, f.cost]), [["openrouter", "AI", 3.25], ["dataforseo", "SEO data", 1]]);
  assert.equal(r.byModel[0].model, "m/b");
  assert.deepEqual(r.byPerson.map((p) => [p.name, p.cost]), [["bo@x.com", 2], ["Ann", 0.75], ["The app itself (no person signed in)", 1.5]]);
  assert.equal(r.daily.length, 30);
  assert.equal(r.daily.at(-1).cost, 4.25);
  // A member sees only their own row.
  assert.deepEqual((await usageLocal(db, ann)).byPerson.map((p) => p.email), ["ann@x.com"]);
});
