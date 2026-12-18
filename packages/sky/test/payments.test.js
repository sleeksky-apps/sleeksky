import { test } from "node:test";
import assert from "node:assert/strict";
import { servePayments, PAYMENTS_PATH } from "../src/payments.js";
import { signSkyCall } from "../src/sky-call.js";

const KEY = "k".repeat(64);
const call = async (body, { key = KEY, sign = true } = {}) => {
  const text = JSON.stringify(body);
  const headers = sign ? { "x-sky-signature": await signSkyCall(key, { path: PAYMENTS_PATH, body: text }) } : {};
  return new Request("https://app.example" + PAYMENTS_PATH, { method: "POST", headers, body: text });
};

test("no handler: 404", async () => {
  assert.equal((await servePayments(await call({}), {}, undefined, KEY)).status, 404);
});

test("unsigned or badly signed: 401", async () => {
  const h = { onEvent() {} };
  assert.equal((await servePayments(await call({ type: "stripe_event", event: {} }, { sign: false }), {}, h, KEY)).status, 401);
  assert.equal((await servePayments(await call({ type: "stripe_event", event: {} }, { key: "x".repeat(64) }), {}, h, KEY)).status, 401);
});

test("a stripe event reaches onEvent; a throw asks for a retry", async () => {
  const seen = [];
  const h = { onEvent(_env, e) { seen.push(e); } };
  const ev = { id: "evt_1", type: "payment_intent.succeeded", data: { object: { id: "pi_1" } }, livemode: false };
  const r = await servePayments(await call({ type: "stripe_event", event: ev, livemode: false }), {}, h, KEY);
  assert.equal(r.status, 200);
  assert.deepEqual(seen, [{ type: "stripe_event", event: ev, livemode: false }]);
  const bad = await servePayments(await call({ type: "stripe_event", event: ev }), {}, { onEvent() { throw new Error("db down"); } }, KEY);
  assert.equal(bad.status, 500);
});

test("unknown type: 400", async () => {
  assert.equal((await servePayments(await call({ type: "nope", event: {} }), {}, { onEvent() {} }, KEY)).status, 400);
});
