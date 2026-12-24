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

test("multipart: R2's upload object over the platform's calls", async () => {
  const calls = [];
  const s = {
    async createMultipartUpload(key, o) { calls.push(["create", key, o]); return { key, uploadId: "u1" }; },
    async uploadPart(key, id, n, value, o) { calls.push(["part", key, id, n, (await new Response(value).arrayBuffer()).byteLength, value instanceof ReadableStream, o]); return { partNumber: n, etag: "e" + n }; },
    async completeMultipartUpload(key, id, parts, o) { calls.push(["complete", key, id, parts, o]); return { key, size: 3, httpMetadata: {} }; },
    async abortMultipartUpload(key, id, o) { calls.push(["abort", key, id, o]); },
  };
  const b = files(s);
  const up = await b.createMultipartUpload("a", { httpMetadata: { contentType: "x/y" } });
  assert.equal(up.key, "a"); assert.equal(up.uploadId, "u1");
  const p1 = await up.uploadPart(1, "abc");
  await up.uploadPart(2, new Blob(["hello"]));
  await up.uploadPart(3, new Uint8Array(17 * 1024 * 1024)); // too big to send whole
  await up.uploadPart(4, new Response("stream").body, { size: 6 });
  const o = await up.complete([p1]);
  assert.equal(typeof o.writeHttpMetadata, "function");
  await b.resumeMultipartUpload("a", "u1", { as: "tok" }).abort();
  assert.deepEqual(calls, [
    ["create", "a", { httpMetadata: { contentType: "x/y" } }],
    ["part", "a", "u1", 1, 3, false, {}],
    ["part", "a", "u1", 2, 5, true, { size: 5 }],
    ["part", "a", "u1", 3, 17 * 1024 * 1024, true, { size: 17 * 1024 * 1024 }],
    ["part", "a", "u1", 4, 6, true, { size: 6 }],
    ["complete", "a", "u1", [{ partNumber: 1, etag: "e1" }], undefined],
    ["abort", "a", "u1", { as: "tok" }],
  ]);
});

test("multipart in a local shared folder: needs a person, records them, and only they can go on with it", async () => {
  const { sharedLocal } = await import("../src/shared-local.js");
  const { signUserToken } = await import("../src/users.js");
  const { DEV_SECRET } = await import("../src/tokens.js");
  const now = Math.floor(Date.now() / 1000);
  const tok = (sub) => signUserToken({ iss: "sky", aud: "local", sub, email: sub + "@x.com", role: "owner", kind: "session", iat: now, exp: now + 600 }, `${DEV_SECRET}:user-token`);
  const seen = [];
  const bucket = {
    async createMultipartUpload(key, o) { seen.push([key, o.customMetadata.by]); return { key, uploadId: "up-1" }; },
    resumeMultipartUpload: (key) => ({ uploadPart: async (n) => ({ partNumber: n, etag: "e" }), complete: async () => ({ key, size: 1, text() {} }), abort: async () => {} }),
  };
  const b = files(sharedLocal(bucket, { scope: "package" }, {}, "zappy"));
  await assert.rejects(b.createMultipartUpload("a"), (e) => e.code === "user_required");
  const ana = await tok("1"), bob = await tok("2");
  const up = await b.createMultipartUpload("a", { as: ana, customMetadata: { by: "forged" } });
  assert.deepEqual(seen, [["_pkg/zappy/a", "1@x.com"]]);
  await assert.rejects(b.resumeMultipartUpload("a", up.uploadId, { as: bob }).uploadPart(1, "x"), /no such upload/);
  const part = await up.uploadPart(1, new Response("x").body);
  assert.equal((await up.complete([part])).key, "a");
});
