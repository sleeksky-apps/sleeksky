import { test } from "node:test";
import assert from "node:assert/strict";
import { files, isR2Bucket } from "../src/files.js";

// A shared-storage stub: results are plain objects, as they arrive over RPC.
const stub = () => {
  const m = new Map();
  return new Proxy({
    async put(k, v, o = {}) { m.set(k, { v, o }); return { key: k, size: String(v).length, httpEtag: '"e"', httpMetadata: o.httpMetadata }; },
    async get(k) { const e = m.get(k); return e ? { key: k, size: String(e.v).length, httpEtag: '"e"', httpMetadata: e.o.httpMetadata, body: new Response(e.v).body } : null; },
    async head(k) { const e = m.get(k); return e ? { key: k, size: String(e.v).length } : null; },
    async delete(k) { m.delete(k); },
    async list() { return { objects: [...m.keys()].map(key => ({ key })), truncated: false, delimitedPrefixes: [] }; },
  }, { has: () => true }); // like a real stub, it claims every property
};
class R2Bucket { get() {} }

test("a real bucket passes through, a stub is wrapped", () => {
  const real = new R2Bucket();
  assert.equal(isR2Bucket(real), true); assert.equal(files(real), real);
  const s = stub(); assert.equal(isR2Bucket(s), false); assert.equal("createMultipartUpload" in s, true);
  assert.notEqual(files(s), s);
});

test("results get R2's methods back", async () => {
  const site = files(stub());
  await site.put("a.json", '{"hi":1}', { httpMetadata: { contentType: "application/json", cacheControl: "max-age=60" } });
  const o = await site.get("a.json");
  assert.equal(typeof o.httpEtag, "string");
  const h = new Headers(); o.writeHttpMetadata(h);
  assert.equal(h.get("content-type"), "application/json"); assert.equal(h.get("cache-control"), "max-age=60");
  assert.equal(o.bodyUsed, false); assert.deepEqual(await o.json(), { hi: 1 }); assert.equal(o.bodyUsed, true);
  await assert.rejects(async () => o.text(), /already read/);
  assert.equal(await site.get("missing"), null);
  assert.deepEqual((await site.list()).objects.map(x => x.key), ["a.json"]);
});
