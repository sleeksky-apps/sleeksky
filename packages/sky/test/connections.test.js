import { test } from "node:test";
import assert from "node:assert/strict";
import { _test, connectionsApi } from "../src/connections.js";

const { scopesFor, short, full, seal, unseal } = _test;

test("scopes: a subset of what the app allows; base scopes added", () => {
  assert.deepEqual(scopesFor({ google: { scopes: ["gmail.send", "gmail.readonly"] } }, "google"), ["gmail.send", "gmail.readonly"]);
  assert.deepEqual(scopesFor(null, "google", ["calendar"]), ["calendar"]);
  assert.throws(() => scopesFor({ google: { scopes: ["gmail.send"] } }, "google", ["calendar"]), /isn't allowed/);
  assert.throws(() => scopesFor({ google: { scopes: ["gmail.send"] } }, "microsoft"), /doesn't include microsoft/);
  assert.ok(full("microsoft", ["Mail.Send"]).includes("offline_access"));
  assert.deepEqual(short("microsoft", "Mail.Send User.Read openid"), ["Mail.Send"]);
});

test("tokens are sealed at rest", async () => {
  const s = await seal("secret", "1//refresh");
  assert.notEqual(s, "1//refresh");
  assert.equal(await unseal("secret", s), "1//refresh");
  await assert.rejects(unseal("other", s));
});

test("start makes a signed link on the app's own origin", async () => {
  const env = { SKY_SECRET: "x".repeat(32), GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "s" };
  const req = new Request("https://sky/api/app/connections/start", { method: "POST", body: JSON.stringify({ provider: "google", redirect: "https://app.example/back", state: "abc" }) });
  const r = await connectionsApi(req, env, { connections: { google: { scopes: ["gmail.send"] } } }, "/api/app/connections/start");
  const { url } = await r.json();
  assert.match(url, /^https:\/\/app\.example\/_sky\/console\/connect\?t=/);
});
