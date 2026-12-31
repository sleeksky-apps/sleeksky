// The local console (local.js): the Sky entrypoint's outbox, phone, domains, billing and team, and withSky's
// /_sky/local page and its signed calls into the app.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { verifySkyCall } from "../src/sky-call.js";

register("./stubs/hooks.mjs", import.meta.url);
let Sky, withSky;
before(async () => ({ Sky, withSky } = await import("../src/standalone.js")));

function d1() {
  const db = new DatabaseSync(":memory:");
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    async first() { return db.prepare(sql).get(...args) ?? null; },
    async all() { return { results: db.prepare(sql).all(...args) }; },
    async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: r.changes } }; },
  });
  return { prepare: (sql) => stmt(sql) };
}

const baseEnv = () => ({ DEV_SIGNIN: "1", DB: d1(), OWNER_EMAILS: "owner@example.com" });
const sky = (env) => new Sky({}, env);
const call = async (env, path, body, method = body ? "POST" : "GET") => {
  const r = await sky(env).fetch(new Request(`https://sky${path}`, { method, headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }));
  return { status: r.status, body: r.headers.get("content-type")?.includes("json") ? await r.json() : await r.text() };
};

/** An app that records what reaches it, and checks signatures with the SKY_CALL_KEY withSky gives it. */
function recordingApp() {
  const got = [];
  return {
    got,
    async fetch(req, env) {
      const url = new URL(req.url), body = req.method === "POST" ? await req.text() : "";
      const signed = await verifySkyCall(env.SKY_CALL_KEY, req.headers.get("x-sky-signature"), { path: url.pathname, body });
      got.push({ path: url.pathname, body: body ? JSON.parse(body) : null, signed, key: env.SKY_CALL_KEY });
      return Response.json({ ok: true });
    },
  };
}
const manifest = { email: { transactional: true, conversational: { endpoint: "/_sky/mail" } }, phone: { sms: true, voice: true, endpoint: "/_sky/phone" }, schedules: [{ every: "15m", path: "/_sky/tick" }] };
const consoleAct = async (w, env, action, body, headers = { "x-local-console": "1" }) => {
  const r = await w.fetch(new Request(`http://localhost:8787/_sky/local/api/${action}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }), env, { waitUntil() {} });
  return { status: r.status, body: await r.json() };
};
const state = async (w, env) => (await w.fetch(new Request("http://localhost:8787/_sky/local/api/state"), env, {})).json();

test("off: without DEV_SIGNIN or SKY_LOCAL there's no phone, domains or console", async () => {
  const env = { DB: d1() };
  assert.equal((await call(env, "/api/app/domains")).status, 501);
  assert.equal((await call(env, "/api/app/phone/numbers")).status, 404);
  const w = withSky({ fetch: () => new Response("app") });
  assert.equal((await w.fetch(new Request("http://localhost:8787/_sky/local"), env, {})).status, 404);
  // DEV_SIGNIN kept on a deploy (APP_URL not local): no local stand-ins.
  assert.equal((await call({ DEV_SIGNIN: "1", APP_URL: "https://desk.example.com", DB: d1() }, "/api/app/domains")).status, 501);
  // Local mode, but not a local address: no console either.
  assert.equal((await w.fetch(new Request("https://app.example.com/_sky/local"), baseEnv(), {})).status, 404);
});

test("init: mail addresses, allowance and the console's team link", async () => {
  const { body } = await call(baseEnv(), "/api/app/init");
  assert.equal(body.mail.transactional, "noreply@inbox.localhost");
  assert.equal(body.mail.conversational, "*@inbox.localhost");
  assert.deepEqual(body.allowance, { total: 10, spent: 0, left: 10 });
  assert.equal(body.console.team, "http://localhost:8787/_sky/local#team");
});

test("the outbox: transactional and conversational mail are recorded, with threading", async () => {
  const env = baseEnv();
  assert.equal((await call(env, "/api/app/mail/send", { to: "a@x.com", subject: "Hi", text: "Body", replyTo: "me@x.com" })).body.from, "noreply@inbox.localhost");
  const c = await call(env, "/api/app/mail/conversation/send", { from: "t-1042", to: "a@x.com", subject: "Re: help", html: "<p>Hello</p>", inReplyTo: "<m1@x.com>" });
  assert.equal(c.body.from, "t-1042@inbox.localhost");
  const s = await state(withSky({ fetch: () => new Response() }), env);
  assert.equal(s.mail.length, 2);
  const conv = s.mail.find((m) => m.kind === "conversational");
  assert.equal(conv.from, "t-1042@inbox.localhost");
  assert.equal(conv.inReplyTo, "<m1@x.com>");
  assert.match(conv.messageId, /^<mail-[a-z0-9]+@inbox\.localhost>$/);
  assert.equal(s.mail.find((m) => m.kind === "transactional").replyTo, "me@x.com");
});

test("texts: the platform's checks, opt-outs, approval and the balance", async () => {
  const env = baseEnv();
  const nums = (await call(env, "/api/app/phone/numbers")).body;
  assert.equal(nums.numbers[0].number, "+15555550100");
  assert.equal(nums.numbers[0].texting.status, "approved");
  const sent = await call(env, "/api/app/phone/sms", { from: "+15555550100", to: "555-555-0123", text: "Hello" });
  assert.equal(sent.status, 201);
  assert.match(sent.body.id, /^msg-/);
  assert.equal((await call(env, "/api/app/phone/sms", { from: "+15555550111", to: "+15555550123", text: "x" })).status, 404);
  assert.equal((await call(env, "/api/app/phone/numbers/search")).status, 410);

  const w = withSky(recordingApp(), manifest);
  // STOP from the customer: delivered with optOut, and the app's next text is refused.
  await consoleAct(w, env, "sms.send", { from: "+15555550123", to: "+15555550100", text: "stop" });
  assert.equal((await call(env, "/api/app/phone/sms", { from: "+15555550100", to: "+15555550123", text: "Hi" })).status, 409);
  await consoleAct(w, env, "sms.send", { from: "+15555550123", to: "+15555550100", text: "START" });
  assert.equal((await call(env, "/api/app/phone/sms", { from: "+15555550100", to: "+15555550123", text: "Hi" })).status, 201);

  // Texting pending approval, then no balance.
  await consoleAct(w, env, "number.update", { number: "+15555550100", texting: "pending" });
  const pending = await call(env, "/api/app/phone/sms", { from: "+15555550100", to: "+15555550123", text: "Hi" });
  assert.equal(pending.status, 409);
  assert.match(pending.body.error, /approval/);
  await consoleAct(w, env, "number.update", { number: "+15555550100", texting: "approved" });
  await consoleAct(w, env, "billing.update", { balance: 0 });
  assert.equal((await call(env, "/api/app/phone/sms", { from: "+15555550100", to: "+15555550123", text: "Hi" })).status, 402);
  assert.equal((await call(env, "/api/app/init")).body.allowance.left, 0);
  // The AI proxy is refused too, before any key is needed.
  const ai = await sky(env).fetch(new Request("https://openrouter.ai/api/v1/chat/completions", { method: "POST", body: "{}" }));
  assert.equal(ai.status, 402);
});

test("the console delivers mail, texts, call events, team changes and schedules, signed", async () => {
  const env = baseEnv(), app = recordingApp(), w = withSky(app, { ...manifest, users: { upsert: async () => {} }, roles: { list: [{ id: "agent", name: "Agent" }] } });

  // Mail in, then a reply to what the app sent (threaded), then a bounce.
  const m = await consoleAct(w, env, "mail.send", { from: "Sam <sam@example.com>", to: "support@inbox.localhost", subject: "Help", text: "My order", dmarc: "fail", attachments: [{ filename: "a.txt", mime_type: "text/plain", content: btoa("hi") }] });
  assert.equal(m.body.ok, true);
  const mail = app.got.at(-1);
  assert.equal(mail.path, "/_sky/mail");
  assert.ok(mail.signed, "signed with the SKY_CALL_KEY the app gets");
  assert.ok(mail.key);
  assert.deepEqual(Object.keys(mail.body).sort(), ["attachments", "cc", "date", "dmarc", "from", "header_from", "html", "in_reply_to", "local", "message_id", "references", "reply_to", "subject", "text", "to"].sort());
  assert.equal(mail.body.local, "support");
  assert.equal(mail.body.dmarc, "fail");
  assert.deepEqual(mail.body.header_from, { address: "sam@example.com", name: "Sam" });
  assert.deepEqual(mail.body.attachments[0], { filename: "a.txt", mime_type: "text/plain", content_id: null, content: btoa("hi") });
  await consoleAct(w, env, "mail.send", { from: "sam@example.com", to: "t-7@inbox.localhost", subject: "Re: Help", text: "Thanks", inReplyTo: "<x@inbox.localhost>", references: "<w@x> <x@inbox.localhost>" });
  assert.equal(app.got.at(-1).body.local, "t-7");
  assert.equal(app.got.at(-1).body.references, "<w@x> <x@inbox.localhost>");
  const n = app.got.length;
  const bounce = await consoleAct(w, env, "mail.send", { from: "sam@example.com", to: "x@elsewhere.com", subject: "s", text: "t" });
  assert.equal(bounce.body.ok, false);
  assert.equal(app.got.length, n);
  // A live mail domain receives.
  await consoleAct(w, env, "domain.add", { hostname: "help.acme.test", mail: true });
  await consoleAct(w, env, "mail.send", { from: "sam@example.com", to: "billing@help.acme.test", subject: "s", text: "t" });
  assert.equal(app.got.at(-1).body.local, "billing");

  // A text in.
  await consoleAct(w, env, "sms.send", { from: "+15555550123", to: "+15555550100", text: "Hi there" });
  assert.deepEqual({ ...app.got.at(-1).body, id: "", at: "" }, { type: "sms.received", id: "", from: "+15555550123", to: "+15555550100", text: "Hi there", media: [], optOut: null, at: "" });

  // A click-to-call, recorded with consent, answered: call.completed then call.recording.
  const placed = await call(env, "/api/app/phone/call", { from: "+15555550100", to: "+15555550123", connect: "+15555550199" });
  assert.equal(placed.body.status, "ringing");
  assert.equal((await call(env, `/api/app/phone/calls/${placed.body.id}/record`, { consent: true })).body.call.consent.byUser, null);
  await consoleAct(w, env, "call.end", { id: placed.body.id, status: "completed", talkSec: 42 });
  const [done, rec] = app.got.slice(-2).map((x) => x.body);
  assert.equal(done.type, "call.completed");
  assert.equal(done.talkSec, 42);
  assert.equal(rec.type, "call.recording");
  assert.match(rec.recordingUrl, /\/_sky\/local\/recording\/call-/);
  const view = (await call(env, `/api/app/phone/calls/${placed.body.id}`)).body.call;
  assert.equal(view.ended, true);
  assert.equal((await sky(env).fetch(new Request(`https://sky/api/app/phone/calls/${placed.body.id}/recording`))).headers.get("content-type"), "audio/wav");

  // A voicemail.
  await consoleAct(w, env, "call.incoming", { from: "+15555550123", to: "+15555550100", outcome: "voicemail", sec: 12 });
  assert.deepEqual(app.got.slice(-2).map((x) => x.body.type), ["voicemail", "call.completed"]);

  // Team: users handler gets the upsert (signed, through serveUsers), and the team list and sign-in see it.
  const t = await consoleAct(w, env, "team.upsert", { email: "Jo@Example.com", name: "Jo", account_role: "admin", initial_role: "agent" });
  assert.equal(t.body.ok, true);
  const team = (await call(env, "/api/app/team")).body.team;
  assert.deepEqual(team.map((x) => [x.email, x.team.account_role]), [["owner@example.com", "owner"], ["jo@example.com", "admin"]]);
  assert.equal((await consoleAct(w, env, "team.leave", { email: "jo@example.com" })).body.ok, false, "no teamLeft handler: the app answers 501");

  // Schedules, run now.
  await consoleAct(w, env, "schedule.run", { path: "/_sky/tick" });
  assert.equal(app.got.at(-1).path, "/_sky/tick");

  const s = await state(w, env);
  assert.ok(s.log.length >= 8);
  assert.equal(s.schedules[0].last.status, 200);
});

test("console actions need x-local-console (no other site can drive them)", async () => {
  const w = withSky(recordingApp(), manifest);
  assert.equal((await consoleAct(w, baseEnv(), "billing.update", { balance: 0 }, {})).status, 403);
});

test("domains and billing: what the app reads", async () => {
  const env = baseEnv(), w = withSky(recordingApp(), manifest);
  await consoleAct(w, env, "domain.add", { hostname: "studio52.localhost" });
  await consoleAct(w, env, "domain.update", { hostname: "studio52.localhost", status: "problem", problem: "CNAME missing" });
  const d = (await call(env, "/api/app/domains")).body;
  assert.equal(d.address, "localhost:8787");
  assert.deepEqual([d.domains[0].hostname, d.domains[0].status, d.domains[0].problem], ["studio52.localhost", "problem", "CNAME missing"]);
  assert.equal((await call(env, "/api/app/mail-domains")).body.address, "support@inbox.localhost");

  assert.equal((await call(env, "/api/app/billing")).body.balance, 10);
  assert.equal((await call(env, "/api/app/billing/auto-topup", {})).status, 401);
  await consoleAct(w, env, "billing.update", { balance: 1, below: 2, amount: 10 });
  // As an owner (a session token from the stand-in's own sign-in).
  const { body: init } = await call(env, "/api/app/init");
  assert.ok(init.user_token_key);
});

test("withSky gives the app SKY_CALL_KEY off the platform, and not on it", async () => {
  const seen = [];
  const w = withSky({ fetch: (req, env) => { seen.push(env.SKY_CALL_KEY); return new Response("ok"); } });
  await w.fetch(new Request("http://localhost:8787/"), { DEV_SIGNIN: "1" }, {});
  await w.fetch(new Request("https://app.example.com/"), { SKY_SECRET: "s" }, {});
  await w.fetch(new Request("https://app.example.com/"), { APP_ID: "a1", SKY_CALL_KEY: "platform" }, {});
  await w.fetch(new Request("https://app.example.com/"), {}, {});
  assert.match(seen[0], /^[0-9a-f]{64}$/);
  assert.match(seen[1], /^[0-9a-f]{64}$/);
  assert.equal(seen[2], "platform");
  assert.equal(seen[3], undefined);
});

test("local mail: dev@localhost can get mail and be the reply-to; off local mode it can't", async () => {
  const env = baseEnv();
  const sent = await call(env, "/api/app/mail/send", { to: "dev@localhost", subject: "Completed", text: "Everyone signed.", replyTo: "dev@localhost" });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const mail = (await state(withSky({ fetch: () => new Response("app") }), env)).mail;
  assert.ok(mail.some((m) => [].concat(m.to).includes("dev@localhost")));
  const off = { DB: d1(), RESEND_API_KEY: "x", MAIL_FROM: "noreply@example.com" };
  assert.equal((await call(off, "/api/app/mail/send", { to: "dev@localhost", subject: "Hi", text: "x" })).status, 400);
  assert.equal((await call(off, "/api/app/mail/send", { to: "pat@example.com", subject: "Hi", text: "x", replyTo: "dev@localhost" })).status, 400);
});

test("local origin: links and console addresses follow the port the app is served on", async () => {
  const env = baseEnv();
  const w = withSky({ fetch: () => new Response("app") });
  await w.fetch(new Request("http://localhost:5191/"), env, {});
  // The Sky entrypoint answers with the console on that port.
  assert.equal((await call(env, "/api/app/domains")).body.manageUrl, "http://localhost:5191/_sky/local#domains");
  // APP_URL still wins.
  assert.equal((await call({ ...baseEnv(), APP_URL: "http://localhost:9000" }, "/api/app/domains")).body.manageUrl, "http://localhost:9000/_sky/local#domains");
  // A non-local request doesn't move it.
  await w.fetch(new Request("https://app.example.com/"), env, {});
  assert.equal((await call(env, "/api/app/domains")).body.manageUrl, "http://localhost:5191/_sky/local#domains");
  await w.fetch(new Request("http://localhost:8787/"), env, {});
});

test("the page's script runs on its own when the bundler has wrapped its functions in __name()", async () => {
  const w = withSky({ fetch: () => new Response("app") });
  const html = await (await w.fetch(new Request("http://localhost:8787/_sky/local"), baseEnv(), {})).text();
  const script = /<script>(.*)<\/script>/s.exec(html)[1].replace("function client() {", "function client() { __name(() => {}, 'x');");
  const { runInNewContext } = await import("node:vm");
  runInNewContext(script, { location: { hash: "#repos" }, window: { addEventListener() {} }, document: {}, fetch: async () => { throw new Error("offline"); }, setInterval() {} });
});

test("the account's name: saved in the console, else SKY_ACCOUNT_NAME, else a sample; off local mode only the setting", async () => {
  const env = baseEnv(), w = withSky(recordingApp(), manifest);
  const name = async (e) => (await call(e, "/api/app/init")).body.app.account_name;
  assert.equal(await name(env), "Local account");
  env.SKY_ACCOUNT_NAME = " Ridgeline ";
  assert.equal(await name(env), "Ridgeline");
  assert.equal((await consoleAct(w, env, "account.update", { name: " Studio 52 " })).body.ok, true);
  assert.equal(await name(env), "Studio 52");
  assert.equal((await state(w, env)).account, "Studio 52");
  assert.equal((await call(env, "/api/app/me/apps")).body.account.name, "Studio 52");
  await consoleAct(w, env, "account.update", { name: "" });
  assert.equal(await name(env), "Ridgeline");
  assert.equal(await name({ DB: env.DB }), null);
});
