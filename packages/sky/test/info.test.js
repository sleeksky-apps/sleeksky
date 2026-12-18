// skyInfo: the init answer is cached per isolate, but a call in flight is never shared between requests (Workers drop
// a promise settled after the request that made it ended: SKY-5MDDK).
import { test } from "node:test";
import assert from "node:assert/strict";
import { skyInfo } from "../src/index.js";

test("a request doesn't wait on another request's init call; the answer is cached and shared", async () => {
  const calls = [];
  const env = {
    SKY: {
      fetch(url, init) {
        calls.push(url);
        // The first request's call never settles here (as when its request has ended).
        if (calls.length === 1) return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
        return Promise.resolve(Response.json({ ttl: 300, app: { id: "a1" } }));
      },
    },
  };
  const first = skyInfo(env).catch(() => null);
  const second = await skyInfo(env);
  assert.deepEqual(second, { ttl: 300, app: { id: "a1" } });
  assert.equal(calls.length, 2);
  // Cached: a later request doesn't ask again.
  assert.equal((await skyInfo(env)).app.id, "a1");
  assert.equal(calls.length, 2);
  void first;
});

test("no SKY binding: null", async () => {
  assert.equal(await skyInfo({}), null);
});
