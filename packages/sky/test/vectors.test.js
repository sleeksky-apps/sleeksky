import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { vectors, isVectorizeIndex, VECTOR_LIMITS } from "../src/vectors.js";
import { vectorsLocal } from "../src/vectors-local.js";
import { SkyError } from "../src/index.js";

register("./stubs/hooks.mjs", import.meta.url);
const { Vectors } = await import("../src/standalone.js");

// A D1 database over node:sqlite: prepare/bind/first/all/run and batch, as the stand-in uses them.
function d1() {
  const db = new DatabaseSync(":memory:");
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    async first() { return db.prepare(sql).get(...args) ?? null; },
    async all() { return { results: db.prepare(sql).all(...args) }; },
    async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; },
  });
  return { prepare: (sql) => stmt(sql), async batch(list) { const out = []; for (const s of list) out.push(await s.run()); return out; } };
}

// The stand-in entrypoint, as an app would reach it over a service binding, wrapped the way apps use it.
const local = (env = { DB: d1() }, props) => vectors(new Vectors({ props }, env));
const vec = (...xs) => xs;

const code = (c) => (e) => e instanceof SkyError && e.code === c;

test("checks ids, groups, sizes and limits", async () => {
  const v = local();
  await assert.rejects(v.upsert([{ id: "", values: [1, 0] }]), code("vectors_invalid"));
  await assert.rejects(v.upsert([{ id: "a/b", values: [1, 0] }]), code("vectors_invalid"));
  await assert.rejects(v.upsert([{ id: "x".repeat(49), values: [1, 0] }]), code("vectors_invalid"));
  await v.upsert([{ id: "x".repeat(48), values: [1, 0] }]);
  await assert.rejects(v.upsert([{ id: "a", values: [1, 0], group: "g".repeat(65) }]), code("vectors_invalid"));
  await assert.rejects(v.upsert([{ id: "a", values: [1, Infinity] }]), code("vectors_invalid"));
  await assert.rejects(v.upsert([{ id: "a", values: [0, 0] }]), code("vectors_invalid"));
  await assert.rejects(v.upsert([{ id: "a", values: [1, 0, 0] }]), (e) => code("vectors_invalid")(e) && /dimensions/.test(e.message) && e.status === 400);
  await assert.rejects(v.upsert(Array.from({ length: 501 }, (_, i) => ({ id: `i${i}`, values: [1, 0] }))), code("vectors_invalid"));
  await assert.rejects(v.query([1, 0], { topK: 0 }), code("vectors_invalid"));
  await assert.rejects(v.query([1, 0], { topK: 101 }), code("vectors_invalid"));
  await assert.rejects(v.query([1, 0], { groups: Array.from({ length: 51 }, (_, i) => `g${i}`) }), code("vectors_invalid"));
  await assert.rejects(v.query([1, 0, 0]), code("vectors_invalid"));
  await assert.rejects(v.deleteByIds(Array.from({ length: 1001 }, (_, i) => `i${i}`)), code("vectors_invalid"));
  assert.equal(VECTOR_LIMITS.upsert, 500);
});

test("dimensions from props are checked before anything is stored", async () => {
  const v = local({ DB: d1() }, { dimensions: 3 });
  await assert.rejects(v.upsert([{ id: "a", values: [1, 0] }]), /3/);
  assert.deepEqual(await v.upsert([{ id: "a", values: [1, 0, 0] }]), { count: 1 });
  assert.deepEqual(await v.query([1, 0, 0]), { matches: [{ id: "a", score: 1 }] });
});

test("upsert replaces, query ranks by cosine, filters by group and honours topK", async () => {
  const v = local();
  assert.deepEqual(await v.query([1, 0]), { matches: [] }); // empty index
  assert.deepEqual(await v.upsert([
    { id: "east", values: vec(1, 0), group: "a" },
    { id: "north", values: vec(0, 5), group: "b" },
    { id: "ne", values: vec(3, 3), group: "a" },
    { id: "west", values: new Float32Array([-2, 0]) },
  ]), { count: 4 });
  assert.equal(await v.count(), 4);

  const all = (await v.query([1, 0.1])).matches;
  assert.deepEqual(all.map((m) => m.id), ["east", "ne", "north", "west"]);
  assert.ok(Math.abs(all[0].score - 1 / Math.hypot(1, 0.1)) < 1e-6);
  assert.equal(all[0].group, "a"); assert.equal("group" in all[3], false);
  assert.ok(Math.abs(all[3].score + 1 / Math.hypot(1, 0.1)) < 1e-6);

  assert.deepEqual((await v.query([1, 0.1], { topK: 2 })).matches.map((m) => m.id), ["east", "ne"]);
  assert.deepEqual((await v.query([0, 1], { groups: ["a"] })).matches.map((m) => m.id), ["ne", "east"]);
  assert.deepEqual((await v.query([0, 1], { groups: ["b", "zzz"] })).matches.map((m) => [m.id, m.group]), [["north", "b"]]);
  assert.deepEqual(await v.query([0, 1], { groups: [] }), { matches: [] });

  // Replace: east now points north and moves to group b.
  await v.upsert([{ id: "east", values: [0, 1], group: "b" }]);
  assert.equal(await v.count(), 4);
  assert.deepEqual((await v.query([0, 1], { groups: ["b"] })).matches.map((m) => m.id), ["east", "north"]);
  assert.deepEqual((await v.query([0, 1], { groups: ["a"] })).matches.map((m) => m.id), ["ne"]);
});

test("bindings are kept apart, deleteByIds ignores unknown ids, clear runs in batches", async () => {
  const env = { DB: d1() };
  const a = local(env), b = local(env, { binding: "OTHER" });
  await a.upsert([{ id: "1", values: [1, 0] }, { id: "2", values: [0, 1] }]);
  await b.upsert([{ id: "1", values: [1, 0, 0] }]); // its own dimensions
  assert.equal(await a.count(), 2); assert.equal(await b.count(), 1);

  assert.deepEqual(await a.deleteByIds(["1", "1", "nope"]), { count: 1 });
  assert.equal(await a.count(), 1); assert.equal(await b.count(), 1);
  assert.deepEqual(await a.deleteByIds([]), { count: 0 });

  for (let i = 0; i < 5; i++) await a.upsert(Array.from({ length: 500 }, (_, j) => ({ id: `v${i}-${j}`, values: [1, j + 1] })));
  assert.equal(await a.count(), 2501);
  const rounds = [];
  for (;;) { const r = await a.clear(); rounds.push(r); if (r.done) break; }
  assert.deepEqual(rounds, [{ done: false, count: 1000 }, { done: false, count: 1000 }, { done: true, count: 501 }]);
  assert.equal(await a.count(), 0); assert.equal(await b.count(), 1);
  assert.deepEqual(await a.clear(), { done: true, count: 0 });
});

test("the stand-in's raw errors carry their code; vectors() turns them into SkyErrors", async () => {
  const raw = vectorsLocal(d1());
  await assert.rejects(raw.upsert([{ id: "?", values: [1] }]), (e) => !(e instanceof SkyError) && /^vectors_invalid: /.test(e.message));
  // As an RPC error arrives from the platform: a plain Error whose message leads with the code.
  const stub = new Proxy({ async upsert() { throw new Error("vectors_quota: This app has stored its 100000 vectors."); } }, { has: () => true });
  await assert.rejects(vectors(stub).upsert([]), (e) => e instanceof SkyError && e.code === "vectors_quota" && e.status === 429 && /100000/.test(e.message));
  const other = { async count() { throw new Error("boom"); } };
  await assert.rejects(vectors(other).count(), (e) => !(e instanceof SkyError) && e.message === "boom");
  await assert.rejects(local({}).count(), code("vectors_unsupported")); // no DB
});

// A Vectorize index of the app's own, faked: the class name is how vectors() knows it.
class VectorizeIndexImpl {
  constructor() { this.calls = []; this.store = new Map(); }
  async upsert(vs) { this.calls.push(["upsert", vs]); for (const x of vs) this.store.set(x.id, x); return { mutationId: "m1" }; }
  async deleteByIds(ids) { this.calls.push(["deleteByIds", ids]); for (const id of ids) this.store.delete(id); return { mutationId: "m2" }; }
  async describe() { return { vectorCount: this.store.size, dimensions: 2 }; }
  async query(values, opts) {
    this.calls.push(["query", values, opts]);
    const ok = (x) => !opts.filter || opts.filter.g.$in.includes(x.metadata?.g);
    const norm = (v) => Math.hypot(...v);
    const matches = [...this.store.values()].filter(ok)
      .map((x) => ({ id: x.id, score: (x.values[0] * values[0] + x.values[1] * values[1]) / (norm(x.values) * norm(values)), ...(opts.returnMetadata !== "none" && x.metadata ? { metadata: x.metadata } : {}) }))
      .sort((a, b) => b.score - a.score).slice(0, opts.topK);
    return { matches, count: matches.length };
  }
}

test("a Vectorize index is adapted: group as metadata g, $in filter, describe for count, no clear", async () => {
  const index = new VectorizeIndexImpl();
  assert.equal(isVectorizeIndex(index), true);
  assert.equal(isVectorizeIndex(new Proxy({}, { has: () => true })), false);
  const v = vectors(index, { dimensions: 2 });

  assert.deepEqual(await v.upsert([{ id: "a", values: [1, 0], group: "g1" }, { id: "b", values: new Float32Array([0, 1]) }]), { count: 2 });
  assert.deepEqual(index.calls[0], ["upsert", [{ id: "a", values: [1, 0], metadata: { g: "g1" } }, { id: "b", values: [0, 1] }]]);
  await assert.rejects(v.upsert([{ id: "c", values: [1, 0, 0] }]), code("vectors_invalid"));
  await assert.rejects(v.upsert([{ id: "bad id", values: [1, 0] }]), code("vectors_invalid"));

  const all = await v.query([1, 0.2], { topK: 5 });
  assert.deepEqual(all.matches.map((m) => [m.id, m.group]), [["a", "g1"], ["b", undefined]]);
  assert.equal("group" in all.matches[1], false);
  assert.deepEqual(index.calls.at(-1)[2], { topK: 5, returnValues: false, returnMetadata: "indexed" });

  const g = await v.query([0, 1], { groups: ["g1"] });
  assert.deepEqual(g.matches.map((m) => m.id), ["a"]);
  assert.deepEqual(index.calls.at(-1)[2], { topK: 10, returnValues: false, returnMetadata: "indexed", filter: { g: { $in: ["g1"] } } });
  const n = index.calls.length;
  assert.deepEqual(await v.query([0, 1], { groups: [] }), { matches: [] });
  assert.equal(index.calls.length, n); // not sent

  assert.equal(await v.count(), 2);
  assert.deepEqual(await v.deleteByIds(["a", "a", "zz"]), { count: 2 });
  assert.deepEqual(index.calls.at(-1), ["deleteByIds", ["a", "zz"]]);
  assert.equal(await v.count(), 1);
  await assert.rejects(v.clear(), (e) => code("vectors_unsupported")(e) && e.status === 501);

  // opts.vectorize forces the adapter for an index whose class isn't recognised.
  const plain = Object.assign(Object.create(null), { describe: async () => ({ vectorsCount: 7 }) });
  assert.equal(await vectors(plain, { vectorize: true }).count(), 7);
});
