// The local console (/_sky/local): what the platform does around an app, for local development, so mail, texts, calls,
// domains, the team, schedules and billing can be tried without deploying.
//
// - The Sky entrypoint (standalone.js) answers the platform's phone, domains, billing and team calls from the state
//   kept here, and records every email and text the app sends (the outbox).
// - withSky serves the console page at /_sky/local, which shows what the app sent and plays the platform's side:
//   mail and texts coming in, call events, domain and number states, team changes, schedules and the usage balance.
//   What it sends the app goes the way the platform sends it: signed POSTs to the manifest's endpoints.
//
// Only in local mode (off the platform, with DEV_SIGNIN=1 or SKY_LOCAL=1) and, for the page, on a local address.
// State lives in a sky_local table of env.DB (in memory without one), so it outlasts reloads and restarts.

import { githubAction } from "./github-local.js";
import { isLocal } from "./tokens.js";

export const LOCAL_PATH = "/_sky/local";
/** Where the app's conversational mail comes from locally, without MAIL_CONVERSATION_DOMAIN: <from>@inbox.localhost. */
export const LOCAL_MAIL_DOMAIN = "inbox.localhost";
/** The test phone the console texts and calls from (555-01xx numbers are set aside for fiction). */
export const TEST_PHONE = "+15555550123";
export const ALLOWANCE_USED = "This account's usage balance is used up. An owner can add funds in the SleekSky console, under Billing.";

/**
 * Off the platform, in development: DEV_SIGNIN=1 (or SKY_LOCAL=1 for a local setup without development sign-in), and
 * APP_URL, when set, a local address, so a deploy that kept DEV_SIGNIN=1 doesn't get the local stand-ins.
 */
export const localMode = (env) => !env.APP_ID && (env.DEV_SIGNIN === "1" || env.SKY_LOCAL === "1") && (!env.APP_URL || isLocal(env.APP_URL));
// Where the app is served locally: APP_URL, else the origin its last local request came in on (seeOrigin), so links
// and console addresses follow the port in use (vite, wrangler dev on another port), else wrangler dev's default.
let seenOrigin = null;
export const appOrigin = (env) => String(env.APP_URL || seenOrigin || "http://localhost:8787").replace(/\/+$/, "");
/** Note the origin a local request came in on (withSky), kept in sky_local so the Sky entrypoint sees it too. */
export async function seeOrigin(env, origin) {
  if (env.APP_URL || !localMode(env) || !isLocal(origin) || seenOrigin === origin) return;
  seenOrigin = origin;
  await setState(env, "origin", origin).catch(() => {});
}
/** Before answering for the app (the Sky entrypoint may run apart from the request that set it): load the origin. */
export async function knowOrigin(env) {
  if (env.APP_URL || seenOrigin || !localMode(env)) return;
  const o = await getState(env, "origin").catch(() => null);
  if (typeof o === "string" && isLocal(o)) seenOrigin = o;
}
/** An address mail may go to: a real one, or locally one at localhost (dev@localhost, the development sign-in). */
export const mailable = (env, e) => EMAIL_RE.test(e) || (localMode(env) && /^[^@\s]+@localhost$/.test(e));
/** The domain of the app's conversational addresses: MAIL_CONVERSATION_DOMAIN, or locally inbox.localhost. */
export const convDomain = (env) => env.MAIL_CONVERSATION_DOMAIN || (localMode(env) ? LOCAL_MAIL_DOMAIN : null);
export const consoleUrl = (env, tab) => `${appOrigin(env)}${LOCAL_PATH}${tab ? "#" + tab : ""}`;

export class LocalError extends Error {
  constructor(message, status = 400, code, action) { super(message); this.status = status; this.code = code; this.action = action; }
}

const rid = (prefix) => prefix + "-" + [...crypto.getRandomValues(new Uint8Array(10))].map((b) => b.toString(36).padStart(2, "0")).join("").slice(0, 16);
const json = (data, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });
const iso = (t) => new Date(t).toISOString();
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const cut = (s, n) => (s.length > n ? s.slice(0, n) + `… (${s.length - n} more characters)` : s);

// ---------------------------------------------------------------- the store

const mem = new Map();
const ready = new WeakSet();

async function table(db) {
  if (ready.has(db)) return;
  await db.prepare("CREATE TABLE IF NOT EXISTS sky_local (id TEXT PRIMARY KEY, kind TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS sky_local_kind ON sky_local (kind, at)").run();
  ready.add(db);
}

/** Items (mail, sms, call, log) and state, in env.DB's sky_local table or, without a database, in memory. */
export function store(env) {
  const db = env.DB && typeof env.DB.prepare === "function" ? env.DB : null;
  return {
    async put(kind, item) {
      const at = item.at ?? Date.now();
      const data = { ...item, at };
      if (!db) { mem.set(item.id, { kind, at, data }); return data; }
      await table(db);
      await db.prepare("INSERT OR REPLACE INTO sky_local (id, kind, at, data) VALUES (?, ?, ?, ?)").bind(item.id, kind, at, JSON.stringify(data)).run();
      return data;
    },
    async get(id) {
      if (!db) return mem.get(id)?.data ?? null;
      await table(db);
      const r = await db.prepare("SELECT data FROM sky_local WHERE id = ?").bind(id).first();
      return r ? JSON.parse(r.data) : null;
    },
    async list(kind, limit = 200) {
      if (!db) return [...mem.values()].filter((x) => x.kind === kind).sort((a, b) => b.at - a.at).slice(0, limit).map((x) => x.data);
      await table(db);
      const { results } = await db.prepare("SELECT data FROM sky_local WHERE kind = ? ORDER BY at DESC LIMIT ?").bind(kind, limit).all();
      return results.map((r) => JSON.parse(r.data));
    },
    async clear(kind) {
      if (!db) { for (const [k, v] of mem) if (v.kind === kind) mem.delete(k); return; }
      await table(db);
      await db.prepare("DELETE FROM sky_local WHERE kind = ?").bind(kind).run();
    },
  };
}

const DEFAULTS = {
  numbers: () => [{
    number: "+15555550100", kind: "local", country: "US", sms: true, voice: true, texting: "approved",
    forwardTo: ["+15555550199"], greeting: null, voicemail: true, since: Date.now(),
  }],
  optouts: () => [],
  domains: () => [],
  mailDomains: () => [],
  billing: () => ({ balance: 10, hasCard: true, ownKey: false, auto: false, amount: 10, below: 2, declines: false }),
  team: () => [],
  account: () => ({ name: null }),
  schedules: () => ({}),
  origin: () => null,
  github: () => ({ connections: [], repos: [], links: [] }),
};

export async function getState(env, key) {
  const v = await store(env).get(`state:${key}`);
  return v ? v.value : DEFAULTS[key]();
}
export const setState = (env, key, value) => store(env).put("state", { id: `state:${key}`, value });

/**
 * The account's name, as the platform's init and myApps send it: locally the one saved in the local console (Team),
 * else SKY_ACCOUNT_NAME, else a sample, so apps have one to show. Off local mode, SKY_ACCOUNT_NAME or null.
 */
export async function accountName(env) {
  const set = String(env.SKY_ACCOUNT_NAME || "").trim() || null;
  return localMode(env) ? (await getState(env, "account")).name || set || "Local account" : set;
}

// ---------------------------------------------------------------- phone helpers (the platform's rules, phone-core.ts)

/** +E.164, from "+1 (555) 555-0100", "5555550100" (US) or "15555550100". null if it isn't a number. */
export function e164(x) {
  const s = String(x ?? "").replace(/[\s().-]/g, "");
  const d = s.startsWith("+") ? s : /^\d{10}$/.test(s) ? "+1" + s : /^1\d{10}$/.test(s) ? "+" + s : s;
  return /^\+[1-9]\d{7,14}$/.test(d) ? d : null;
}

const GSM7 = new Set("@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà");
const GSM7_EXT = new Set("^{}\\[~]|€\f");
export function smsSegments(text) {
  if (!text) return 1;
  const chars = [...text];
  if (chars.every((c) => GSM7.has(c) || GSM7_EXT.has(c))) {
    const units = chars.reduce((n, c) => n + (GSM7_EXT.has(c) ? 2 : 1), 0);
    return units <= 160 ? 1 : Math.ceil(units / 153);
  }
  return text.length <= 70 ? 1 : Math.ceil(text.length / 67);
}

const STOP_WORDS = new Set(["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "OPTOUT", "REVOKE"]);
const START_WORDS = new Set(["START", "UNSTOP", "YES", "SUBSCRIBE", "OPTIN"]);
const HELP_WORDS = new Set(["HELP", "INFO"]);
export function optKeyword(text) {
  const w = String(text || "").trim().replace(/[.!\s]+$/, "").toUpperCase().replace(/[\s-]/g, "");
  return STOP_WORDS.has(w) ? "stop" : START_WORDS.has(w) ? "start" : HELP_WORDS.has(w) ? "help" : null;
}

const numberView = (n) => ({
  number: n.number, kind: n.kind || "local", country: n.country || "US", sms: !!n.sms, voice: !!n.voice, monthlyCents: 0,
  texting: n.sms ? { status: n.texting || "approved", note: n.texting === "rejected" ? "Rejected in the local console." : null, text: null } : null,
  calls: n.voice ? { forwardTo: n.forwardTo || [], greeting: n.greeting ?? null, voicemail: !!n.voicemail } : null,
  since: n.since ?? 0,
});

const NOT_APPROVED = {
  needs_details: "Texting from this number isn't set up yet: the account's business details are needed (Phone in the console).",
  pending: "Texting from this number is waiting for the carriers' approval. Texts can be sent once it's approved.",
  rejected: "Texting from this number wasn't approved by the carriers. See Phone in the console.",
};

export const callView = (env, c) => ({
  id: c.id, direction: c.direction, from: c.from, to: c.to, ...(c.connect ? { connect: c.connect } : {}),
  status: c.status, ended: !!c.ended, answered: !!c.answered, durationSec: c.durationSec || 0, talkSec: c.talkSec || 0, priceCents: 0,
  consent: c.consent || null,
  recording: c.recording ? { url: `${c.origin || appOrigin(env)}${LOCAL_PATH}/recording/${c.id}`, durationSec: c.recording.durationSec } : null,
  at: iso(c.at),
});

/** A short recording: a WAV of a tone, so players and transcription have something real to open. */
export function toneWav(sec = 2) {
  const rate = 8000, n = Math.max(1, Math.min(10, sec)) * rate;
  const buf = new DataView(new ArrayBuffer(44 + n));
  const str = (o, s) => [...s].forEach((c, i) => buf.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); buf.setUint32(4, 36 + n, true); str(8, "WAVE"); str(12, "fmt ");
  buf.setUint32(16, 16, true); buf.setUint16(20, 1, true); buf.setUint16(22, 1, true); buf.setUint32(24, rate, true);
  buf.setUint32(28, rate, true); buf.setUint16(32, 1, true); buf.setUint16(34, 8, true); str(36, "data"); buf.setUint32(40, n, true);
  for (let i = 0; i < n; i++) buf.setUint8(44 + i, 128 + Math.round(40 * Math.sin((2 * Math.PI * 440 * i) / rate) * Math.min(1, (n - i) / 800)));
  return new Response(buf.buffer, { headers: { "content-type": "audio/wav", "cache-control": "no-store" } });
}

// ---------------------------------------------------------------- what the Sky entrypoint asks of the store

/** Record an email the app sent (sign-in codes and links included), with a Message-ID for replies. */
export async function recordMail(env, msg) {
  const id = rid("mail");
  return store(env).put("mail", {
    id, dir: "out", kind: msg.kind || "transactional", from: msg.from || env.MAIL_FROM || `noreply@${LOCAL_MAIL_DOMAIN}`,
    fromName: msg.fromName || "", to: [].concat(msg.to), subject: msg.subject || "", text: msg.text || "", html: msg.html || "",
    replyTo: msg.replyTo || null, inReplyTo: msg.headers?.["In-Reply-To"] ?? null, references: msg.headers?.References ?? null,
    messageId: `<${id}@${LOCAL_MAIL_DOMAIN}>`,
  });
}

/** The usage balance is used up (the platform answers 402 to paid calls then). */
export const outOfCredit = async (env) => (await getState(env, "billing")).balance <= 0;

/** init's allowance, from the local balance. */
export async function localAllowance(env) {
  const b = await getState(env, "billing");
  return { total: Math.max(0, b.balance), spent: 0, left: Math.max(0, b.balance) };
}

/** The account's team here: OWNER_EMAILS (owners) and the people added in the console. */
export async function localTeam(env) {
  const owners = String(env.OWNER_EMAILS || "").split(/[\s,]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
  const team = await getState(env, "team");
  return [
    ...owners.filter((e) => !team.some((t) => t.email === e)).map((email) => ({ platform_user_id: null, email, name: "", team: { account_role: "owner", access: true, initial_role: null } })),
    ...team.map((t) => ({ platform_user_id: t.platform_user_id, email: t.email, name: t.name || "", team: { account_role: t.account_role, access: !!t.access, initial_role: t.initial_role ?? null } })),
  ];
}

/** A person's place on the team, for sign-in: what the console says about them, else null. */
export async function teamOf(env, email) {
  const t = (await getState(env, "team")).find((x) => x.email === String(email || "").toLowerCase());
  return t ? { account_role: t.account_role, access: !!t.access, initial_role: t.initial_role ?? null } : undefined;
}

const billingView = (env, b, caller) => ({
  balance: b.balance, left: Math.max(0, b.balance), ownKey: !!b.ownKey,
  autoTopup: { on: !!b.auto, amount: b.amount, below: b.below }, hasCard: !!b.hasCard,
  canEnable: caller?.role === "owner", manageUrl: consoleUrl(env, "billing"),
});

/**
 * The platform's phone, domains, billing and team calls, answered from the local state. null: not one of them.
 * readJson(req) reads the body as the Sky entrypoint does.
 */
export async function localApi(req, env, path, caller, readJson) {
  const m = req.method, st = store(env);

  // ---- phone numbers, texts and calls (the platform's phone.ts and phone-calls.ts)
  if (path === "/api/app/phone/numbers" && m === "GET")
    return json({ manageUrl: consoleUrl(env, "numbers"), numbers: (await getState(env, "numbers")).map(numberView) });
  if (path === "/api/app/phone/numbers/search" || (path === "/api/app/phone/numbers" && m === "POST") || /^\/api\/app\/phone\/numbers\/[^/]+$/.test(path))
    throw new LocalError(`Phone numbers are bought, set up and released in the SleekSky console. Locally, add them in the local console: ${consoleUrl(env, "numbers")}`, 410);

  if (path === "/api/app/phone/sms" && m === "POST") {
    const b = await readJson(req);
    const from = e164(b.from), to = e164(b.to);
    if (!from) throw new LocalError("from must be one of the app's phone numbers, like +14155550123.");
    if (!to) throw new LocalError("to must be a phone number with its country code, like +14155550123 or +447700900123.");
    if (to === from) throw new LocalError("to and from are the same number.");
    const text = typeof b.text === "string" ? b.text : typeof b.body === "string" ? b.body : "";
    const media = b.mediaUrls === undefined ? [] : b.mediaUrls;
    if (!Array.isArray(media) || media.length > 10 || !media.every((u) => typeof u === "string" && /^https:\/\/[^\s]+$/.test(u))) throw new LocalError("mediaUrls must be up to 10 https addresses.");
    if (!text.trim() && !media.length) throw new LocalError("text is required.");
    if (text.length > 1600) throw new LocalError("text is too long (up to 1600 characters).");
    const n = (await getState(env, "numbers")).find((x) => x.number === from);
    if (!n) throw new LocalError(`${from} isn't one of this app's phone numbers.`, 404);
    if (!n.sms) throw new LocalError("This number can't send texts.", 409);
    if ((n.texting || "approved") !== "approved") throw new LocalError(NOT_APPROVED[n.texting] || NOT_APPROVED.pending, 409);
    const bill = await getState(env, "billing");
    if (!bill.hasCard) throw new LocalError("Add a card to the account before sending texts (Billing in the console).", 402);
    if (bill.balance <= 0) throw new LocalError(ALLOWANCE_USED, 402);
    if ((await getState(env, "optouts")).includes(to)) throw new LocalError("This person has opted out of texts from this account (they replied STOP). They can reply START to opt back in.", 409);
    const id = rid("msg"), segments = smsSegments(text);
    await st.put("sms", { id, dir: "out", from, to, text, media, segments, status: "sent", by: caller?.email ?? null });
    return json({ id, status: "sent", segments, priceCents: 0 }, 201);
  }

  if (path === "/api/app/phone/call" && m === "POST") {
    const b = await readJson(req);
    if (b.browser === true) throw new LocalError("Calls from the browser need the platform. Locally, use connect (the person's own phone).", 409);
    const from = e164(b.from), to = e164(b.to), connect = e164(b.connect);
    if (!from) throw new LocalError("from must be one of the app's phone numbers, like +18335550142.");
    if (!to) throw new LocalError("to must be a phone number, with its country code.");
    if (!connect) throw new LocalError("connect must be the phone of the person making the call: it rings first.");
    if (to === from || connect === from || to === connect) throw new LocalError("from, to and connect must be three different numbers.");
    if (b.whisper != null && typeof b.whisper !== "string") throw new LocalError("whisper must be text.");
    const whisper = typeof b.whisper === "string" ? b.whisper.trim() : "";
    if (whisper.length > 200) throw new LocalError("whisper is too long (up to 200 characters).");
    const n = (await getState(env, "numbers")).find((x) => x.number === from);
    if (!n) throw new LocalError(`${from} isn't one of this app's phone numbers.`, 404);
    if (!n.voice) throw new LocalError("This number can't make calls.", 409);
    const bill = await getState(env, "billing");
    if (!bill.hasCard) throw new LocalError("Add a card to the account before making calls (Billing in the console).", 402);
    if (bill.balance <= 0) throw new LocalError(ALLOWANCE_USED, 402);
    const id = rid("call");
    await st.put("call", { id, direction: "out", from, to, connect, whisper: whisper || null, status: "ringing", answered: false, durationSec: 0, talkSec: 0, consent: null, recording: null, ended: false, by: caller?.email ?? null });
    return json({ id, status: "ringing" }, 201);
  }

  const pc = /^\/api\/app\/phone\/calls\/(call-[a-z0-9]+)(\/record|\/recording)?$/.exec(path);
  if (pc) {
    const c = await st.get(pc[1]);
    if (!c || !c.direction) throw new LocalError("No such call.", 404);
    if (!pc[2] && m === "GET") return json({ call: callView(env, c) });
    if (pc[2] === "/recording" && m === "GET") {
      if (!c.recording) throw new LocalError("This call has no recording yet.", 404);
      return toneWav(Math.min(10, c.recording.durationSec || 2));
    }
    if (pc[2] === "/record" && m === "POST") {
      const b = await readJson(req);
      if (b.consent !== true) throw new LocalError("Recording needs the customer's consent: send { consent: true } once they've agreed.", 400);
      if (c.direction !== "out") throw new LocalError("Only click-to-call calls can be recorded.", 409);
      if (c.consent) return json({ call: callView(env, c) });
      if (c.ended) throw new LocalError("The call isn't in progress.", 409);
      const next = await st.put("call", { ...c, consent: { at: iso(Date.now()), byUser: caller?.email ?? null } });
      return json({ call: callView(env, next) });
    }
  }

  // ---- custom domains and mail domains, read only (owners manage them in the console)
  if (path === "/api/app/domains" && m === "GET") {
    const host = new URL(appOrigin(env)).host;
    return json({
      manageUrl: consoleUrl(env, "domains"), address: host,
      domains: (await getState(env, "domains")).map((d) => ({
        hostname: d.hostname, status: d.status, problem: d.problem ?? null, checkedAt: d.checkedAt ?? null, createdAt: d.createdAt,
        legacySite: null, legacyPin: null, legacyPrimary: false,
      })),
    });
  }
  if (path === "/api/app/mail-domains" && m === "GET") {
    return json({
      manageUrl: consoleUrl(env, "domains"), address: `support@${convDomain(env)}`,
      domains: (await getState(env, "mailDomains")).map((d) => ({ domain: d.domain, status: d.status, problem: d.problem ?? null, checkedAt: d.checkedAt ?? null, createdAt: d.createdAt })),
    });
  }
  if (path === "/api/app/domains" || path.startsWith("/api/app/domains/") || path.startsWith("/api/app/mail-domains"))
    throw new LocalError(`Domains are added and removed in the SleekSky console. Locally, in the local console: ${consoleUrl(env, "domains")}`, 410);

  // ---- the usage balance and automatic top-ups
  if (path === "/api/app/billing" && m === "GET") return json(billingView(env, await getState(env, "billing"), caller));
  if (path === "/api/app/billing/auto-topup" && m === "POST") {
    if (!caller) throw new LocalError("Call this as the person: an owner of the app's account, with their session.", 401, "user_required", { signin: true });
    if (caller.role !== "owner") throw new LocalError("Only an owner of the account can turn on automatic top-ups.", 403, "user_forbidden");
    const b = await getState(env, "billing");
    if (!b.hasCard) throw new LocalError("Add a card to the account first, in Billing in the SleekSky console.", 409, "no_card");
    b.auto = true;
    let result = "enough";
    if (b.balance < b.below) {
      if (b.declines) { await setState(env, "billing", b); throw new LocalError("Automatic top-ups are on, but the card was declined. Update the card in Billing in the SleekSky console.", 402, "card_declined"); }
      b.balance = Math.round((b.balance + b.amount) * 100) / 100;
      result = "charged";
    }
    await setState(env, "billing", b);
    return json({ result, ...billingView(env, b, caller) });
  }

  if (path === "/api/app/team" && m === "GET") return json({ team: await localTeam(env) });
  return null;
}

// ---------------------------------------------------------------- the console: what the platform sends the app

/**
 * The page and its actions. h: { name, email, phone, schedules, roles, users, deliver(path, body, method) → { status,
 * text, ms }, run(path) → { status, text, ms } }. Actions are POSTs with x-local-console: 1 (a header a page elsewhere
 * can't send without asking), so no other site can drive them.
 */
export async function localConsole(req, env, url, h) {
  const st = store(env), sub = url.pathname.slice(LOCAL_PATH.length) || "/";
  const origin = url.origin;

  if (sub === "/" && req.method === "GET") return consolePage(h.name);
  const rec = /^\/recording\/(call-[a-z0-9]+)$/.exec(sub);
  if (rec && req.method === "GET") {
    const c = await st.get(rec[1]);
    return c?.recording ? toneWav(c.recording.durationSec || 2) : new Response("Not found", { status: 404 });
  }
  if (sub === "/api/state" && req.method === "GET") return json(await consoleState(env, h, origin));

  const a = /^\/api\/([a-z.-]+)$/.exec(sub);
  if (!a || req.method !== "POST") return new Response("Not found", { status: 404 });
  if (req.headers.get("x-local-console") !== "1") return json({ error: "Missing x-local-console header." }, 403);
  let b = {};
  try { b = await req.json(); } catch { /* empty */ }
  try {
    return json(await action(a[1], b, env, h, origin));
  } catch (e) {
    if (e instanceof LocalError) return json({ error: e.message }, e.status);
    console.error(`[sky] local console ${a[1]}: ${e?.stack || e}`);
    return json({ error: String(e?.message || e) }, 500);
  }
}

async function consoleState(env, h, origin) {
  const st = store(env);
  const [mail, sms, calls, log, numbers, optouts, domains, mailDomains, billing, team, runs, github] = await Promise.all([
    st.list("mail"), st.list("sms"), st.list("call"), st.list("log", 100), getState(env, "numbers"), getState(env, "optouts"),
    getState(env, "domains"), getState(env, "mailDomains"), getState(env, "billing"), getState(env, "team"), getState(env, "schedules"), getState(env, "github"),
  ]);
  const owners = String(env.OWNER_EMAILS || "").split(/[\s,]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
  return {
    name: h.name, origin, port: new URL(origin).port,
    email: { endpoint: h.email?.conversational?.endpoint ?? null, transactional: !!h.email?.transactional },
    phone: h.phone ? { sms: !!h.phone.sms, voice: !!h.phone.voice, endpoint: h.phone.endpoint ?? null } : null,
    schedules: (h.schedules || []).map((s) => ({ ...s, last: runs[s.path] ?? null })),
    users: !!h.users, roles: Array.isArray(h.roles?.list) ? h.roles.list.map((r) => ({ id: r.id, name: r.name || r.id })) : [],
    convDomain: convDomain(env), mailFrom: env.MAIL_FROM || `noreply@${LOCAL_MAIL_DOMAIN}`, resend: !!(env.RESEND_API_KEY && env.MAIL_FROM),
    testPhone: TEST_PHONE, mail, sms, calls: calls.map((c) => ({ ...callView(env, { ...c, origin }), whisper: c.whisper ?? null, by: c.by ?? null })),
    log, numbers, optouts, domains, mailDomains, billing, owners, team, account: await accountName(env),
    github: { ...github, handler: !!h.github, token: !!env.GITHUB_TOKEN },
  };
}

/** Log a delivery into the app (and return what the console shows). */
async function delivered(env, what, path, body, r) {
  await store(env).put("log", { id: rid("log"), what, path, request: cut(body, 4000), status: r.status, response: cut(r.text || "", 2000), ms: r.ms });
  return r;
}

async function send(env, h, what, path, payload, method = "POST") {
  const body = method === "GET" ? "" : JSON.stringify(payload);
  return delivered(env, what, path, body, await h.deliver(path, body, method));
}

const result = (r, ok) => (r.status >= 200 && r.status < 300 ? { ok: true, note: ok } : { ok: false, error: `The app answered ${r.status}${r.text ? `: ${r.text.slice(0, 300)}` : ""}` });

/** Where mail to an address goes here: the app's conversational domain, or one of its live mail domains. */
async function mailRecipient(env, to) {
  const at = to.lastIndexOf("@");
  if (at < 1) return null;
  const local = to.slice(0, at), domain = to.slice(at + 1);
  if (domain === convDomain(env)) return { local };
  const md = (await getState(env, "mailDomains")).find((d) => d.domain === domain);
  return md && md.status === "active" ? { local } : null;
}

const addr = (s) => { const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(String(s || "")); return m ? { address: m[2].trim().toLowerCase(), name: m[1].trim() } : { address: String(s || "").trim().toLowerCase(), name: "" }; };

async function action(name, b, env, h, origin) {
  const st = store(env);
  switch (name) {
    // ---- mail in: parsed the way the platform parses it (sky-controller inbound-mail.ts), signed, to the endpoint
    case "mail.send": {
      const endpoint = h.email?.conversational?.endpoint;
      if (!endpoint) throw new LocalError("The app doesn't receive email: pass email: manifest.email to withSky, with email.conversational.endpoint in sleeksky.json.");
      const from = addr(b.from), to = String(b.to || "").trim().toLowerCase();
      if (!EMAIL_RE.test(from.address)) throw new LocalError("From must be an email address.");
      if (!EMAIL_RE.test(to)) throw new LocalError("To must be an email address.");
      const target = await mailRecipient(env, to);
      const id = rid("mail"), messageId = `<${id}@example.com>`;
      const refs = [].concat(b.references ?? []).flatMap((r) => String(r).split(/\s+/)).filter(Boolean);
      if (b.inReplyTo && !refs.includes(b.inReplyTo)) refs.push(b.inReplyTo);
      const attachments = (Array.isArray(b.attachments) ? b.attachments : []).slice(0, 10).map((x) => ({
        filename: String(x.filename || "file"), mime_type: String(x.mime_type || "application/octet-stream"), content_id: null, content: String(x.content || ""),
      }));
      const payload = {
        to, local: target?.local ?? "", from: from.address, dmarc: ["pass", "fail", "none"].includes(b.dmarc) ? b.dmarc : "pass",
        header_from: { address: from.address, name: from.name }, reply_to: [], cc: [],
        subject: String(b.subject || ""), message_id: messageId, in_reply_to: b.inReplyTo || null, references: refs.length ? refs.join(" ") : null,
        date: iso(Date.now()), text: String(b.text || ""), html: String(b.html || ""), attachments,
      };
      const item = { id, dir: "in", kind: "in", from: from.address, fromName: from.name, to: [to], subject: payload.subject, text: payload.text, html: payload.html, messageId, inReplyTo: payload.in_reply_to, references: payload.references, dmarc: payload.dmarc, attachments: attachments.map((x) => x.filename) };
      if (!target) {
        await st.put("mail", { ...item, delivery: { status: 550, text: "Bounced: no such address (mail reaches the app at its conversational domain, or a live mail domain)." } });
        return { ok: false, error: `Bounced: ${to} isn't one of the app's addresses. Use <anything>@${convDomain(env)}, or a mail domain that's active.` };
      }
      const r = await send(env, h, "Email in", endpoint, payload);
      await st.put("mail", { ...item, delivery: { status: r.status, text: (r.text || "").slice(0, 500) } });
      return r.status === 404 ? { ok: false, error: "The app answered 404: on the platform the sender gets a bounce (no such address)." } : result(r, "Delivered to the app.");
    }

    // ---- texts in, and delivery reports for texts the app sent
    case "sms.send": {
      const from = e164(b.from), to = e164(b.to);
      if (!from || !to) throw new LocalError("From and To must be phone numbers, like +15555550123.");
      const n = (await getState(env, "numbers")).find((x) => x.number === to);
      if (!n) throw new LocalError(`${to} isn't one of the app's numbers (Numbers tab).`);
      const text = String(b.text || "");
      if (!text.trim()) throw new LocalError("Write a text.");
      const kw = optKeyword(text);
      let opt = await getState(env, "optouts");
      if (kw === "stop" && !opt.includes(from)) opt = [...opt, from];
      if (kw === "start") opt = opt.filter((x) => x !== from);
      await setState(env, "optouts", opt);
      const id = rid("msg");
      const item = { id, dir: "in", from, to, text, media: [], segments: smsSegments(text), status: "received" };
      const endpoint = h.phone?.endpoint;
      if (!endpoint) { await st.put("sms", { ...item, delivery: { status: 0, text: "Kept for the console's inbox: the app has no phone.endpoint." } }); return { ok: true, note: "The app has no phone.endpoint: on the platform this text would wait in the console's inbox." }; }
      const r = await send(env, h, "Text in", endpoint, { type: "sms.received", id, from, to, text, media: [], optOut: kw === "stop" ? "stop" : kw === "start" ? "start" : null, at: iso(Date.now()) });
      await st.put("sms", { ...item, delivery: { status: r.status, text: (r.text || "").slice(0, 500) } });
      return result(r, kw === "stop" ? `${from} is opted out: the app's texts to it are refused now.` : kw === "start" ? `${from} is opted back in.` : "Delivered to the app.");
    }
    case "sms.status": {
      const m = await st.get(String(b.id || ""));
      if (!m || m.dir !== "out") throw new LocalError("No such text.");
      if (m.status === "delivered" || m.status === "failed") throw new LocalError(`It's already ${m.status}.`);
      const status = b.status === "failed" ? "failed" : "delivered", error = status === "failed" ? String(b.error || "Unknown destination handset (30005)") : null;
      await st.put("sms", { ...m, status, error });
      if (!h.phone?.endpoint) return { ok: true, note: "Marked. The app has no phone.endpoint to tell." };
      return result(await send(env, h, `Text ${status}`, h.phone.endpoint, { type: "sms.status", id: m.id, to: m.to, status, error, at: iso(Date.now()) }), `Told the app it was ${status}.`);
    }
    case "optout.remove": await setState(env, "optouts", (await getState(env, "optouts")).filter((x) => x !== b.number)); return { ok: true };

    // ---- calls: how a click-to-call ends, and calls coming in
    case "call.end": {
      const c = await st.get(String(b.id || ""));
      if (!c || c.direction !== "out") throw new LocalError("No such call.");
      if (c.ended) throw new LocalError("That call has ended.");
      const status = ["completed", "no-answer", "busy", "failed", "canceled"].includes(b.status) ? b.status : "completed";
      const talkSec = status === "completed" ? Math.max(1, Math.round(Number(b.talkSec) || 60)) : 0;
      const durationSec = status === "completed" ? talkSec + 8 : status === "no-answer" ? 20 : 0;
      const done = await st.put("call", { ...c, status, answered: status === "completed", talkSec, durationSec, ended: true, origin, recording: c.consent && talkSec ? { durationSec: talkSec } : null });
      if (!h.phone?.endpoint) return { ok: true, note: "Ended. The app has no phone.endpoint to tell." };
      const v = callView(env, done);
      const r = await send(env, h, `Call ${status}`, h.phone.endpoint, {
        type: "call.completed", id: v.id, direction: v.direction, from: v.from, to: v.to, connect: v.connect, status, answered: v.answered,
        durationSec, talkSec, priceCents: 0, at: iso(Date.now()),
      });
      if (done.recording) await send(env, h, "Call recording", h.phone.endpoint, { type: "call.recording", id: v.id, from: v.from, to: v.to, durationSec: talkSec, recordingUrl: v.recording.url, at: iso(Date.now()) });
      return result(r, done.recording ? "Told the app it ended, then sent the recording." : "Told the app it ended.");
    }
    case "call.incoming": {
      const from = e164(b.from), to = e164(b.to);
      if (!from || !to) throw new LocalError("From and To must be phone numbers.");
      const n = (await getState(env, "numbers")).find((x) => x.number === to);
      if (!n) throw new LocalError(`${to} isn't one of the app's numbers (Numbers tab).`);
      if (!n.voice) throw new LocalError("That number can't take calls.");
      const outcome = ["answered", "missed", "voicemail"].includes(b.outcome) ? b.outcome : "answered";
      if (outcome === "voicemail" && !n.voicemail) throw new LocalError("Voicemail is off on that number (Numbers tab).");
      const sec = Math.max(1, Math.min(600, Math.round(Number(b.sec) || 30)));
      const id = rid("call");
      const talkSec = outcome === "answered" ? sec : 0;
      const c = await st.put("call", {
        id, direction: "in", from, to, connect: outcome === "answered" ? n.forwardTo?.[0] ?? null : null, status: "completed", answered: outcome === "answered",
        durationSec: outcome === "answered" ? sec + 10 : outcome === "voicemail" ? sec + 12 : 20, talkSec, ended: true, origin,
        recording: outcome === "voicemail" ? { durationSec: sec } : null, consent: null,
      });
      if (!h.phone?.endpoint) return { ok: true, note: "Recorded. The app has no phone.endpoint to tell." };
      const v = callView(env, c);
      let r;
      if (outcome === "voicemail") r = await send(env, h, "Voicemail", h.phone.endpoint, { type: "voicemail", id, from, to, durationSec: sec, recordingUrl: v.recording.url, at: iso(Date.now()) });
      const r2 = await send(env, h, "Call in", h.phone.endpoint, {
        type: "call.completed", id, direction: "in", from, to, ...(v.connect ? { connect: v.connect } : {}), status: "completed", answered: v.answered,
        durationSec: v.durationSec, talkSec, priceCents: 0, at: iso(Date.now()),
      });
      return result(r && (r.status < 200 || r.status >= 300) ? r : r2, outcome === "voicemail" ? "Sent the voicemail, then the call." : "Told the app about the call.");
    }

    // ---- numbers
    case "number.add": {
      const number = e164(b.number);
      if (!number) throw new LocalError("Enter a phone number, like +15555550142.");
      const list = await getState(env, "numbers");
      if (list.some((x) => x.number === number)) throw new LocalError("The app has that number already.");
      list.push({ number, kind: b.kind === "toll_free" ? "toll_free" : "local", country: number.startsWith("+44") ? "GB" : number.startsWith("+1") ? "US" : "US", sms: true, voice: true, texting: "approved", forwardTo: [], greeting: null, voicemail: true, since: Date.now() });
      await setState(env, "numbers", list);
      return { ok: true };
    }
    case "number.update": {
      const list = await getState(env, "numbers");
      const n = list.find((x) => x.number === b.number);
      if (!n) throw new LocalError("No such number.");
      if (b.texting !== undefined) n.texting = ["approved", "pending", "rejected", "needs_details"].includes(b.texting) ? b.texting : "approved";
      if (b.sms !== undefined) n.sms = !!b.sms;
      if (b.voice !== undefined) n.voice = !!b.voice;
      if (b.voicemail !== undefined) n.voicemail = !!b.voicemail;
      if (b.greeting !== undefined) n.greeting = String(b.greeting || "").trim().slice(0, 300) || null;
      if (b.forwardTo !== undefined) {
        const nums = String(b.forwardTo || "").split(/[\s,]+/).filter(Boolean).map(e164);
        if (nums.some((x) => !x)) throw new LocalError("Forward to: phone numbers with their country code, separated by commas.");
        n.forwardTo = [...new Set(nums)].slice(0, 3);
      }
      await setState(env, "numbers", list);
      return { ok: true };
    }
    case "number.remove": await setState(env, "numbers", (await getState(env, "numbers")).filter((x) => x.number !== b.number)); return { ok: true };

    // ---- domains
    case "domain.add": {
      const mail = !!b.mail, host = String(b.hostname || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/:].*$/, "");
      if (!/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(host)) throw new LocalError("Enter a domain, like studio52.localhost.");
      const key = mail ? "mailDomains" : "domains", list = await getState(env, key);
      if (list.some((d) => (d.hostname || d.domain) === host)) throw new LocalError("It's there already.");
      list.push({ [mail ? "domain" : "hostname"]: host, status: b.status || "active", problem: null, checkedAt: Date.now(), createdAt: Date.now() });
      await setState(env, key, list);
      return { ok: true };
    }
    case "domain.update": {
      const key = b.mail ? "mailDomains" : "domains", list = await getState(env, key);
      const d = list.find((x) => (x.hostname || x.domain) === b.hostname);
      if (!d) throw new LocalError("No such domain.");
      if (b.status) d.status = String(b.status);
      if (b.problem !== undefined) d.problem = String(b.problem || "").trim() || null;
      d.checkedAt = Date.now();
      await setState(env, key, list);
      return { ok: true };
    }
    case "domain.remove": {
      const key = b.mail ? "mailDomains" : "domains";
      await setState(env, key, (await getState(env, key)).filter((x) => (x.hostname || x.domain) !== b.hostname));
      return { ok: true };
    }

    // ---- the team: the console's people, told to the app over POST /_sky/users as the platform tells it
    case "account.update": {
      await setState(env, "account", { name: String(b.name ?? "").trim().slice(0, 100) || null });
      return { ok: true, note: `The account is called ${await accountName(env)}. The app sees it within 30 seconds.` };
    }
    case "team.upsert": {
      const email = String(b.email || "").trim().toLowerCase();
      if (!EMAIL_RE.test(email)) throw new LocalError("Enter an email address.");
      const account_role = ["owner", "admin", "member"].includes(b.account_role) ? b.account_role : "member";
      const list = await getState(env, "team");
      const old = list.find((x) => x.email === email);
      const t = { email, name: String(b.name ?? old?.name ?? "").slice(0, 200), account_role, access: b.access !== false, initial_role: b.initial_role || null, platform_user_id: old?.platform_user_id || `local-${email}` };
      await setState(env, "team", [...list.filter((x) => x.email !== email), t]);
      if (!h.users) return { ok: true, note: "Saved. The app has no users handler (withSky's users), so there was nothing to tell it." };
      const team = { account_role: t.account_role, access: t.access, initial_role: t.initial_role };
      const r = await send(env, h, old ? "Team: changed" : "Team: added", "/_sky/users", { op: "upsert", user: { email, name: t.name, platform_user_id: t.platform_user_id, role: account_role }, team, reason: "local" });
      return result(r, `Told the app about ${email}.`);
    }
    case "team.leave":
    case "team.remove": {
      const list = await getState(env, "team");
      const t = list.find((x) => x.email === b.email);
      if (!t) throw new LocalError("No such person.");
      const op = name === "team.leave" ? "team_left" : "remove";
      await setState(env, "team", list.filter((x) => x.email !== b.email));
      if (!h.users) return { ok: true, note: "Removed. The app has no users handler to tell." };
      const r = await send(env, h, op === "team_left" ? "Team: left" : "Team: blocked", "/_sky/users", { op, platform_user_id: t.platform_user_id, email: t.email, reason: "local" });
      return result(r, op === "team_left" ? `Told the app ${t.email} left the team.` : `Told the app ${t.email} is blocked.`);
    }

    // ---- schedules, run now
    case "schedule.run": {
      const s = (h.schedules || []).find((x) => x.path === b.path);
      if (!s) throw new LocalError("No such schedule.");
      const r = await delivered(env, `Schedule ${s.every}`, s.path, "", await h.run(s.path));
      const runs = await getState(env, "schedules");
      runs[s.path] = { at: Date.now(), status: r.status, ms: r.ms };
      await setState(env, "schedules", runs);
      return result(r, `Ran ${s.path}.`);
    }

    // ---- GitHub: what the account shares, and what the app hears of it (github-local.js)
    case "repo.share": case "repo.unshare": case "repo.unlink": case "github.status": case "github.disconnect":
      return githubAction(name, b, env, async (type, event) => {
        if (!h.github) return null;
        const r = result(await send(env, h, `GitHub: ${type}`, "/_sky/github", { type, event }));
        return r.ok ? null : r.error;
      });

    // ---- billing
    case "billing.update": {
      const cur = await getState(env, "billing");
      const num = (x, d) => (x === undefined || x === "" || !Number.isFinite(Number(x)) ? d : Math.round(Number(x) * 100) / 100);
      await setState(env, "billing", {
        ...cur, balance: num(b.balance, cur.balance), hasCard: b.hasCard ?? cur.hasCard, auto: b.auto ?? cur.auto, amount: Math.max(5, num(b.amount, cur.amount)),
        below: Math.max(0, num(b.below, cur.below)), declines: b.declines ?? cur.declines, ownKey: b.ownKey ?? cur.ownKey,
      });
      return { ok: true };
    }

    case "clear": {
      if (!["mail", "sms", "call", "log"].includes(b.what)) throw new LocalError("Clear what?");
      await st.clear(b.what);
      return { ok: true };
    }
  }
  throw new LocalError("No such action.", 404);
}

// ---------------------------------------------------------------- the page

// __name: wrangler's bundler wraps functions in this helper of its own, which client.toString() carries into the page.
function consolePage(name) {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  return new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(name)} · local console</title><style>${CSS}</style></head><body>
<header><div><b>${esc(name)}</b> <span class="muted">local console</span></div><nav id="tabs"></nav></header>
<main><section id="forms"></section><section id="lists"></section></main><div id="toast"></div>
<script>const __name=(f)=>f,BASE=${JSON.stringify(LOCAL_PATH)};(${client.toString()})()</script></body></html>`, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "content-security-policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src * data:; media-src 'self'; frame-src 'self' data: about:" },
  });
}

const CSS = `*{box-sizing:border-box}body{margin:0;font:14px/1.45 system-ui,sans-serif;color:#1d1d1f;background:#f6f6f4}
header{position:sticky;top:0;z-index:2;background:#fff;border-bottom:1px solid #e4e4e0;padding:10px 20px 0}
header>div{margin-bottom:8px}nav{display:flex;gap:2px;flex-wrap:wrap}
nav a{padding:7px 12px;border-radius:8px 8px 0 0;color:#555;text-decoration:none;border-bottom:2px solid transparent}
nav a.on{color:#111;border-color:#c2410c;font-weight:600}nav a .n{font-size:11px;background:#eee;border-radius:9px;padding:1px 6px;margin-left:4px;color:#555}
main{max-width:1100px;margin:0 auto;padding:18px 20px 60px}.muted{color:#777}.small{font-size:12px}
.card{background:#fff;border:1px solid #e4e4e0;border-radius:10px;padding:14px 16px;margin-bottom:14px}
.card h3{margin:0 0 10px;font-size:14px}.row{display:flex;gap:8px;flex-wrap:wrap;align-items:end}.row>label{flex:1;min-width:140px}
label{display:block;font-size:12px;color:#555}input,select,textarea{font:inherit;width:100%;padding:6px 8px;border:1px solid #d4d4cf;border-radius:6px;background:#fff;margin-top:2px}
textarea{min-height:70px;resize:vertical}input[type=checkbox]{width:auto;margin:0 4px 0 0}
button{font:inherit;padding:6px 12px;border-radius:6px;border:1px solid #d4d4cf;background:#fff;cursor:pointer;white-space:nowrap}
button.primary{background:#c2410c;border-color:#c2410c;color:#fff}button:hover{filter:brightness(.96)}button.link{border:0;background:none;color:#c2410c;padding:2px 4px}
table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:7px 8px;border-top:1px solid #eee;vertical-align:top}th{font-size:12px;color:#777;font-weight:500;border:0}
tr.sel td{background:#fff7ed}tr.click{cursor:pointer}tr.click:hover td{background:#fafaf8}
.tag{display:inline-block;font-size:11px;padding:1px 7px;border-radius:9px;background:#eee;color:#444}.tag.in{background:#e0f2fe;color:#075985}.tag.out{background:#fef3c7;color:#92400e}
.tag.ok{background:#dcfce7;color:#166534}.tag.bad{background:#fee2e2;color:#991b1b}
.detail{background:#fafaf8;border:1px solid #eee;border-radius:8px;padding:12px;margin:4px 0 8px}
.detail iframe{width:100%;height:420px;border:1px solid #e4e4e0;border-radius:6px;background:#fff}
pre{white-space:pre-wrap;word-break:break-word;margin:0;font:12px/1.45 ui-monospace,monospace}
#toast{position:fixed;bottom:18px;left:50%;transform:translateX(-50%);display:none;padding:9px 16px;border-radius:8px;background:#111;color:#fff;max-width:80vw}
#toast.bad{background:#991b1b}.bubble{max-width:70%;padding:7px 11px;border-radius:14px;margin:4px 0}.bubble.in{background:#e5e7eb}.bubble.out{background:#c2410c;color:#fff;margin-left:auto}
.thread{display:flex;flex-direction:column}.hint{font-size:12px;color:#777;margin:6px 0 0}`;

// Runs in the browser: plain DOM, polling /api/state.
function client() {
  const $ = (s, el = document) => el.querySelector(s);
  const h = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const when = (t) => { const d = new Date(typeof t === "number" ? t : Date.parse(t)); return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) + (Date.now() - d > 864e5 ? " " + d.toLocaleDateString() : ""); };
  const ok = (s) => s >= 200 && s < 300;
  const TABS = [["email", "Email"], ["texts", "Texts"], ["calls", "Calls"], ["numbers", "Numbers"], ["domains", "Domains"], ["team", "Team"], ["repos", "Repositories"], ["schedules", "Schedules"], ["billing", "Billing"], ["log", "Log"]];
  let S = null, tab = TABS.some((t) => t[0] === location.hash.slice(1)) ? location.hash.slice(1) : "email", open = null, formsFor = null;

  function toast(msg, bad) { const t = $("#toast"); t.textContent = msg; t.className = bad ? "bad" : ""; t.style.display = "block"; clearTimeout(t._t); t._t = setTimeout(() => (t.style.display = "none"), bad ? 7000 : 3000); }
  async function load() { try { S = await (await fetch(BASE + "/api/state")).json(); render(); } catch (e) { /* the dev server restarting */ } }
  async function act(name, body, quiet) {
    const r = await fetch(BASE + "/api/" + name, { method: "POST", headers: { "content-type": "application/json", "x-local-console": "1" }, body: JSON.stringify(body || {}) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.ok === false) toast(j.error || "HTTP " + r.status, true); else if (!quiet) toast(j.note || "Done.");
    await load();
    return j;
  }
  window.addEventListener("hashchange", () => { tab = location.hash.slice(1) || "email"; open = null; render(); });

  function render() {
    if (!S) return;
    const counts = { email: S.mail.length, texts: S.sms.length, calls: S.calls.length, numbers: S.numbers.length, domains: S.domains.length + S.mailDomains.length, team: S.team.length + S.owners.length, repos: S.github.repos.length, schedules: S.schedules.length, log: S.log.length };
    $("#tabs").innerHTML = TABS.map(([id, n]) => `<a href="#${id}" class="${id === tab ? "on" : ""}">${n}${counts[id] ? `<span class="n">${counts[id]}</span>` : ""}</a>`).join("");
    if (formsFor !== tab) { formsFor = tab; $("#forms").innerHTML = (FORMS[tab] || (() => ""))(); wire(); }
    $("#lists").innerHTML = (LISTS[tab] || (() => ""))();
  }
  const opts = (list, sel) => list.map((v) => `<option ${v === sel ? "selected" : ""}>${h(v)}</option>`).join("");
  const val = (id) => { const el = $("#" + id); return el ? (el.type === "checkbox" ? el.checked : el.value) : undefined; };

  // ---- forms (rendered once per tab, so typing isn't lost when the lists refresh)
  const FORMS = {
    email: () => !S.email.endpoint
      ? `<div class="card"><h3>Send an email to the app</h3><p class="muted">The app doesn't receive email here. Add <code>email.conversational.endpoint</code> to sleeksky.json and pass <code>email: manifest.email</code> to <code>withSky</code>.</p></div>`
      : `<div class="card"><h3>Send an email to the app</h3>
<div class="row"><label>From<input id="m-from" value="Sam Customer &lt;sam@example.com&gt;"></label><label>To<input id="m-to" list="m-addrs" value="support@${h(S.convDomain)}"></label>
<label style="flex:0 0 120px">DMARC<select id="m-dmarc"><option>pass</option><option>fail</option><option>none</option></select></label></div>
<datalist id="m-addrs"><option value="support@${h(S.convDomain)}">${S.mailDomains.filter((d) => d.status === "active").map((d) => `<option value="support@${h(d.domain)}">`).join("")}</datalist>
<div class="row"><label>Subject<input id="m-subject" placeholder="Subject"></label></div>
<div class="row"><label>Text<textarea id="m-text"></textarea></label></div>
<div class="row"><label>Attachments<input id="m-files" type="file" multiple></label><input type="hidden" id="m-irt"><input type="hidden" id="m-refs">
<button class="primary" id="m-send">Send to the app</button></div><p class="hint" id="m-hint">Mail to any address at ${h(S.convDomain)} reaches the app (the part before @ is <code>local</code>), and so does mail to an active mail domain.</p></div>`,
    texts: () => `<div class="card"><h3>Text the app</h3>${S.phone?.endpoint ? "" : `<p class="muted">The app has no <code>phone.endpoint</code> (pass <code>phone: manifest.phone</code> to <code>withSky</code>): texts are kept here only.</p>`}
<div class="row"><label>From<input id="s-from" value="${h(S.testPhone)}"></label><label>To<select id="s-to">${opts(S.numbers.map((n) => n.number))}</select></label></div>
<div class="row"><label>Text<input id="s-text" placeholder="Hi, my order hasn't arrived"></label><button class="primary" id="s-send">Send</button>
<button data-kw="STOP">STOP</button><button data-kw="START">START</button><button data-kw="HELP">HELP</button></div></div>`,
    calls: () => `<div class="card"><h3>Call the app's number</h3>
<div class="row"><label>From<input id="c-from" value="${h(S.testPhone)}"></label><label>To<select id="c-to">${opts(S.numbers.map((n) => n.number))}</select></label>
<label>What happens<select id="c-outcome"><option value="answered">Answered (forwarded)</option><option value="missed">Missed</option><option value="voicemail">Leaves a voicemail</option></select></label>
<label style="flex:0 0 110px">Seconds<input id="c-sec" type="number" value="30"></label><button class="primary" id="c-send">Call</button></div>
<p class="hint">Click-to-call from the app (POST /api/app/phone/call) shows below as ringing: say how it ended. With the customer's consent recorded, the recording follows.</p></div>`,
    numbers: () => `<div class="card"><h3>Add a number</h3><div class="row"><label>Number<input id="n-number" placeholder="+15555550142"></label><button class="primary" id="n-add">Add</button></div>
<p class="hint">On the platform, owners buy numbers in the console; the app lists them (GET /api/app/phone/numbers).</p></div>`,
    domains: () => `<div class="card"><h3>Add a domain</h3><div class="row"><label>Domain<input id="d-host" placeholder="studio52.localhost"></label>
<label style="flex:0 0 180px">Kind<select id="d-kind"><option value="web">Web (site)</option><option value="mail">Mail (receives email)</option></select></label><button class="primary" id="d-add">Add</button></div>
<p class="hint">Browsers send any *.localhost name to this computer, so a web domain like studio52.localhost opens the app with that hostname, the way a custom domain does on the platform.</p></div>`,
    team: () => `<div class="card"><h3>Account name</h3><div class="row"><label>Name<input id="a-name" maxlength="100" value="${h(S.account)}"></label>
<button class="primary" id="a-save">Save</button></div><p class="hint">Apps that show whose they are get it from init (app.account_name). Save it empty to go back to SKY_ACCOUNT_NAME, or the sample name.</p></div>
<div class="card"><h3>Add someone to the team</h3><div class="row"><label>Email<input id="t-email" placeholder="jo@example.com"></label><label>Name<input id="t-name"></label>
<label style="flex:0 0 130px">Account role<select id="t-role"><option>member</option><option>admin</option><option>owner</option></select></label>
${S.roles.length ? `<label style="flex:0 0 160px">Starts as<select id="t-initial"><option value="">(app decides)</option>${S.roles.map((r) => `<option value="${h(r.id)}">${h(r.name)}</option>`).join("")}</select></label>` : ""}
<button class="primary" id="t-add">Add</button></div><p class="hint">${S.users ? "The app is told over POST /_sky/users, signed, as on the platform." : "The app has no users handler (withSky's users option), so it isn't told."} Signing in with an email here gives that person their team place.</p></div>`,
    repos: () => `<div class="card"><h3>Share a GitHub repository</h3><div class="row"><label>Repository<input id="g-repo" placeholder="owner/name"></label><button class="primary" id="g-add">Share</button></div>
<p class="hint">What the account shares with SleekSky on the platform, read from GitHub ${S.github.token ? "with GITHUB_TOKEN" : "without a token: public repositories only, 60 requests an hour. Set GITHUB_TOKEN in .dev.vars for more"}. Each owner counts as one connected GitHub account. ${S.github.handler ? "The app hears of changes over POST /_sky/github, signed, as on the platform." : "The app has no github handler (withSky's github option), so it isn't told of changes."}</p></div>`,
    billing: () => { const b = S.billing; return `<div class="card"><h3>Usage balance</h3><div class="row"><label>Balance ($)<input id="b-balance" type="number" step="0.01" value="${b.balance}"></label>
<label>Top up by ($)<input id="b-amount" type="number" value="${b.amount}"></label><label>When below ($)<input id="b-below" type="number" value="${b.below}"></label></div>
<div class="row" style="margin-top:8px"><label><input type="checkbox" id="b-card" ${b.hasCard ? "checked" : ""}>Has a card</label><label><input type="checkbox" id="b-auto" ${b.auto ? "checked" : ""}>Automatic top-ups on</label>
<label><input type="checkbox" id="b-declines" ${b.declines ? "checked" : ""}>The card declines</label><label><input type="checkbox" id="b-own" ${b.ownKey ? "checked" : ""}>Own AI key</label><button class="primary" id="b-save">Save</button></div>
<p class="hint">At $0 or less, AI and SEO calls, texts and calls get 402 as on the platform, and init's allowance shows nothing left.</p></div>`; },
  };

  function wire() {
    const on = (id, fn) => { const el = $("#" + id); if (el) el.onclick = fn; };
    on("m-send", async () => {
      const files = [...($("#m-files")?.files || [])];
      const attachments = await Promise.all(files.map((f) => new Promise((res) => { const r = new FileReader(); r.onload = () => res({ filename: f.name, mime_type: f.type || "application/octet-stream", content: String(r.result).split(",")[1] || "" }); r.readAsDataURL(f); })));
      const j = await act("mail.send", { from: val("m-from"), to: val("m-to"), subject: val("m-subject"), text: val("m-text"), dmarc: val("m-dmarc"), inReplyTo: val("m-irt") || null, references: val("m-refs") || null, attachments });
      if (j.ok !== false) { $("#m-subject").value = ""; $("#m-text").value = ""; $("#m-irt").value = ""; $("#m-refs").value = ""; $("#m-files").value = ""; $("#m-hint").textContent = "Sent."; }
    });
    on("s-send", async () => { const j = await act("sms.send", { from: val("s-from"), to: val("s-to"), text: val("s-text") }); if (j.ok !== false) $("#s-text").value = ""; });
    document.querySelectorAll("[data-kw]").forEach((b) => (b.onclick = () => act("sms.send", { from: val("s-from"), to: val("s-to"), text: b.dataset.kw })));
    on("c-send", () => act("call.incoming", { from: val("c-from"), to: val("c-to"), outcome: val("c-outcome"), sec: val("c-sec") }));
    on("n-add", async () => { const j = await act("number.add", { number: val("n-number") }); if (j.ok !== false) { $("#n-number").value = ""; formsFor = null; render(); } });
    on("d-add", async () => { const j = await act("domain.add", { hostname: val("d-host"), mail: val("d-kind") === "mail" }); if (j.ok !== false) $("#d-host").value = ""; });
    on("a-save", async () => { const j = await act("account.update", { name: val("a-name") }); if (j.ok) { formsFor = null; render(); } });
    on("t-add", async () => { const j = await act("team.upsert", { email: val("t-email"), name: val("t-name"), account_role: val("t-role"), initial_role: val("t-initial") || null }); if (j.ok !== false) { $("#t-email").value = ""; $("#t-name").value = ""; } });
    on("g-add", async () => { const j = await act("repo.share", { repo: val("g-repo") }); if (j.ok !== false && !j.error) $("#g-repo").value = ""; });
    on("b-save", () => act("billing.update", { balance: val("b-balance"), amount: val("b-amount"), below: val("b-below"), hasCard: val("b-card"), auto: val("b-auto"), declines: val("b-declines"), ownKey: val("b-own") }));
  }

  // ---- lists (refreshed every few seconds)
  const clearBtn = (what) => `<button class="link" onclick="__act('clear',{what:'${what}'})">Clear</button>`;
  const deliveryTag = (d) => !d ? "" : d.status === 0 ? `<span class="tag">kept</span>` : `<span class="tag ${ok(d.status) ? "ok" : "bad"}" title="${h(d.text)}">${d.status === 550 ? "bounced" : "app: " + d.status}</span>`;
  const LISTS = {
    email: () => `<div class="card"><h3>Mail ${clearBtn("mail")}</h3>${!S.mail.length ? `<p class="muted">Nothing yet. Mail the app sends (sign-in codes, notifications, replies) shows here${S.resend ? ", and also goes out through Resend" : ""}.</p>` : `<table><tr><th></th><th>From</th><th>To</th><th>Subject</th><th>When</th></tr>${S.mail.map((m) => `
<tr class="click ${open === m.id ? "sel" : ""}" onclick="__open('${m.id}')"><td><span class="tag ${m.dir}">${m.dir === "in" ? "to app" : m.kind}</span> ${deliveryTag(m.delivery)}</td><td>${h(m.fromName ? m.fromName + " <" + m.from + ">" : m.from)}</td><td>${h(m.to.join(", "))}</td><td>${h(m.subject)}</td><td class="muted">${when(m.at)}</td></tr>
${open === m.id ? `<tr><td colspan="5"><div class="detail">${mailDetail(m)}</div></td></tr>` : ""}`).join("")}</table>`}</div>`,
    texts: () => {
      const threads = {};
      for (const m of [...S.sms].reverse()) { const other = m.dir === "in" ? m.from : m.to, ours = m.dir === "in" ? m.to : m.from; (threads[other + " · " + ours] ||= []).push(m); }
      return `<div class="card"><h3>Texts ${clearBtn("sms")}</h3>${!S.sms.length ? `<p class="muted">Nothing yet. Texts the app sends (POST /api/app/phone/sms) and texts to it show here.</p>` : Object.entries(threads).map(([k, list]) => `<p class="small muted">${h(k)}</p><div class="thread">${list.map((m) => `
<div class="bubble ${m.dir}">${h(m.text)}<div class="small" style="opacity:.75">${when(m.at)} · ${m.dir === "in" ? deliveryTag(m.delivery) : h(m.status) + (m.status === "sent" ? ` <button class="link" style="color:#fff" onclick="__act('sms.status',{id:'${m.id}',status:'delivered'})">delivered</button><button class="link" style="color:#fff" onclick="__act('sms.status',{id:'${m.id}',status:'failed'})">failed</button>` : "") + (m.error ? " · " + h(m.error) : "")}</div></div>`).join("")}</div>`).join("<hr style='border:0;border-top:1px solid #eee'>")}</div>
${S.optouts.length ? `<div class="card"><h3>Opted out (replied STOP)</h3>${S.optouts.map((n) => `${h(n)} <button class="link" onclick="__act('optout.remove',{number:'${h(n)}'})">remove</button>`).join("<br>")}</div>` : ""}`;
    },
    calls: () => `<div class="card"><h3>Calls ${clearBtn("call")}</h3>${!S.calls.length ? `<p class="muted">Nothing yet.</p>` : `<table><tr><th></th><th>From</th><th>To</th><th>Status</th><th>Recording</th><th>When</th></tr>${S.calls.map((c) => `
<tr><td><span class="tag ${c.direction === "in" ? "in" : "out"}">${c.direction === "in" ? "in" : "click-to-call"}</span></td><td>${h(c.from)}${c.connect ? `<div class="small muted">rings ${h(c.connect)} first</div>` : ""}</td><td>${h(c.to)}</td>
<td>${h(c.status)}${c.talkSec ? ` · ${c.talkSec}s talk` : ""}${c.consent ? ` <span class="tag ok">recording consent</span>` : ""}${!c.ended ? `<div><button onclick="__act('call.end',{id:'${c.id}',status:'completed',talkSec:90})">Answered, 90s</button> <button onclick="__act('call.end',{id:'${c.id}',status:'no-answer'})">No answer</button> <button onclick="__act('call.end',{id:'${c.id}',status:'busy'})">Busy</button> <button onclick="__act('call.end',{id:'${c.id}',status:'failed'})">Failed</button></div>` : ""}${c.whisper ? `<div class="small muted">whisper: ${h(c.whisper)}</div>` : ""}</td>
<td>${c.recording ? `<audio controls preload="none" src="${h(c.recording.url)}" style="height:30px;width:180px"></audio>` : ""}</td><td class="muted">${when(c.at)}</td></tr>`).join("")}</table>`}</div>`,
    numbers: () => `<div class="card"><h3>The app's numbers</h3><table><tr><th>Number</th><th>Texts</th><th>Calls</th><th>Forward to</th><th></th></tr>${S.numbers.map((n) => `<tr><td>${h(n.number)}</td>
<td><label><input type="checkbox" ${n.sms ? "checked" : ""} onchange="__act('number.update',{number:'${n.number}',sms:this.checked},1)">can text</label>${n.sms ? `<select onchange="__act('number.update',{number:'${n.number}',texting:this.value},1)">${["approved", "pending", "rejected", "needs_details"].map((s) => `<option ${s === (n.texting || "approved") ? "selected" : ""}>${s}</option>`).join("")}</select>` : ""}</td>
<td><label><input type="checkbox" ${n.voice ? "checked" : ""} onchange="__act('number.update',{number:'${n.number}',voice:this.checked},1)">can call</label><label><input type="checkbox" ${n.voicemail ? "checked" : ""} onchange="__act('number.update',{number:'${n.number}',voicemail:this.checked},1)">voicemail</label></td>
<td><input value="${h((n.forwardTo || []).join(", "))}" onchange="__act('number.update',{number:'${n.number}',forwardTo:this.value},1)"></td><td><button class="link" onclick="__act('number.remove',{number:'${n.number}'})">remove</button></td></tr>`).join("")}</table></div>`,
    domains: () => {
      const row = (d, mail) => { const host = mail ? d.domain : d.hostname; const states = mail ? ["pending", "active", "problem"] : ["pending", "certificate", "active", "problem", "moved"]; return `<tr><td>${!mail && /\.localhost$/.test(host) ? `<a href="http://${h(host)}${S.port ? ":" + S.port : ""}/" target="_blank">${h(host)}</a>` : h(host)}</td>
<td><select onchange="__act('domain.update',{hostname:'${host}',mail:${mail},status:this.value},1)">${states.map((s) => `<option ${s === d.status ? "selected" : ""}>${s}</option>`).join("")}</select></td>
<td><input placeholder="problem shown to the owner" value="${h(d.problem || "")}" onchange="__act('domain.update',{hostname:'${host}',mail:${mail},problem:this.value},1)"></td><td><button class="link" onclick="__act('domain.remove',{hostname:'${host}',mail:${mail}})">remove</button></td></tr>`; };
      return `<div class="card"><h3>Web domains</h3>${S.domains.length ? `<table><tr><th>Hostname</th><th>Status</th><th>Problem</th><th></th></tr>${S.domains.map((d) => row(d, false)).join("")}</table>` : `<p class="muted">None. The app's own address is ${h(new URL(S.origin).host)}.</p>`}</div>
<div class="card"><h3>Mail domains</h3>${S.mailDomains.length ? `<table><tr><th>Domain</th><th>Status</th><th>Problem</th><th></th></tr>${S.mailDomains.map((d) => row(d, true)).join("")}</table>` : `<p class="muted">None. The app receives mail at *@${h(S.convDomain)}.</p>`}</div>`;
    },
    team: () => `<div class="card"><h3>The account's team</h3><table><tr><th>Person</th><th>Account role</th><th>Access</th><th></th></tr>
${S.owners.filter((e) => !S.team.some((t) => t.email === e)).map((e) => `<tr><td>${h(e)}</td><td>owner</td><td>yes</td><td class="muted small">from OWNER_EMAILS</td></tr>`).join("")}
${S.team.map((t) => `<tr><td>${h(t.name ? t.name + " · " : "")}${h(t.email)}${t.initial_role ? `<div class="small muted">starts as ${h(t.initial_role)}</div>` : ""}</td>
<td><select onchange="__act('team.upsert',{email:'${t.email}',account_role:this.value,access:${t.access},initial_role:${JSON.stringify(t.initial_role)}})">${["owner", "admin", "member"].map((r) => `<option ${r === t.account_role ? "selected" : ""}>${r}</option>`).join("")}</select></td>
<td><label><input type="checkbox" ${t.access ? "checked" : ""} onchange="__act('team.upsert',{email:'${t.email}',account_role:'${t.account_role}',access:this.checked,initial_role:${JSON.stringify(t.initial_role)}})">this app</label></td>
<td><button class="link" onclick="__act('team.leave',{email:'${t.email}'})">leaves the team</button><button class="link" onclick="__act('team.remove',{email:'${t.email}'})">block</button></td></tr>`).join("")}</table>
${!S.owners.length && !S.team.length ? `<p class="muted">No one yet. OWNER_EMAILS are owners; add others above.</p>` : ""}</div>`,
    repos: () => { const g = S.github; return `<div class="card"><h3>Connected GitHub accounts</h3>${!g.connections.length ? `<p class="muted">None. Share a repository above to connect its owner.</p>` : g.connections.map((c) => `
<div class="row" style="margin-bottom:6px"><b style="flex:1">${h(c.login)}</b><select style="width:auto" aria-label="Status of ${h(c.login)}" onchange="__act('github.status',{id:'${c.id}',status:this.value})">${opts(["connected", "suspended"], c.status)}</select><button class="link" onclick="__act('github.disconnect',{id:'${c.id}'})">disconnect</button></div>
<table style="margin-bottom:12px">${g.repos.filter((r) => r.connection_id === c.id).map((r) => `<tr><td>${h(r.full_name)}${r.private ? ` <span class="tag">private</span>` : ""}</td><td class="muted">${h(r.default_branch)}</td><td><button class="link" onclick="__act('repo.unshare',{id:${r.id}})">stop sharing</button></td></tr>`).join("") || `<tr><td class="muted">Shares no repositories.</td></tr>`}</table>`).join("")}</div>
<div class="card"><h3>In use by the app</h3>${!g.links.length ? `<p class="muted">None. The app adds them with env.GITHUB.link().</p>` : `<table><tr><th>Repository</th><th>Used in</th><th>Added by</th><th>Last read</th><th></th></tr>${g.links.map((l) => `<tr><td>${h(l.full_name)}</td><td>${h(l.context)}</td><td>${h(l.added_by)}</td><td class="muted">${l.last_read_at ? when(l.last_read_at) : "not yet"}</td><td><button class="link" onclick="__act('repo.unlink',{id:'${l.id}'})">remove</button></td></tr>`).join("")}</table>`}</div>`; },
    schedules: () => `<div class="card"><h3>Schedules</h3>${!S.schedules.length ? `<p class="muted">None. Pass <code>schedules: manifest.schedules</code> to withSky.</p>` : `<table><tr><th>Path</th><th>Every</th><th>Last run here</th><th></th></tr>${S.schedules.map((s) => `<tr><td><code>${h(s.path)}</code></td><td>${h(s.every)}</td>
<td>${s.last ? `<span class="tag ${ok(s.last.status) ? "ok" : "bad"}">${s.last.status}</span> ${when(s.last.at)} · ${s.last.ms} ms` : `<span class="muted">never</span>`}</td><td><button onclick="__act('schedule.run',{path:'${h(s.path)}'})">Run now</button></td></tr>`).join("")}</table>`}
<p class="hint">The cron trigger in wrangler.jsonc runs them on time too (wrangler dev: curl "http://localhost:${h(S.port || 8787)}/__scheduled?cron=*/15+*+*+*+*" with --test-scheduled).</p></div>`,
    billing: () => `<div class="card"><h3>What the app sees</h3><pre>${h(JSON.stringify({ balance: S.billing.balance, left: Math.max(0, S.billing.balance), ownKey: S.billing.ownKey, autoTopup: { on: S.billing.auto, amount: S.billing.amount, below: S.billing.below }, hasCard: S.billing.hasCard }, null, 2))}</pre></div>`,
    log: () => `<div class="card"><h3>Calls into the app ${clearBtn("log")}</h3>${!S.log.length ? `<p class="muted">Nothing yet. Everything the console sends the app is listed here, with its answer.</p>` : `<table><tr><th>What</th><th>Path</th><th>Answer</th><th>When</th></tr>${S.log.map((l) => `
<tr class="click ${open === l.id ? "sel" : ""}" onclick="__open('${l.id}')"><td>${h(l.what)}</td><td><code>${h(l.path)}</code></td><td><span class="tag ${ok(l.status) ? "ok" : "bad"}">${l.status}</span> <span class="muted small">${l.ms} ms</span></td><td class="muted">${when(l.at)}</td></tr>
${open === l.id ? `<tr><td colspan="4"><div class="detail"><b class="small">Sent</b><pre>${h(pretty(l.request))}</pre><br><b class="small">Answer</b><pre>${h(pretty(l.response))}</pre></div></td></tr>` : ""}`).join("")}</table>`}</div>`,
  };
  const pretty = (s) => { try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return s || "(empty)"; } };

  function mailDetail(m) {
    const replyTo = m.dir === "in" ? null : m.replyTo || m.from;
    return `<div class="small"><b>From</b> ${h(m.fromName ? m.fromName + " <" + m.from + ">" : m.from)} · <b>To</b> ${h(m.to.join(", "))}${m.replyTo ? ` · <b>Reply-To</b> ${h(m.replyTo)}` : ""}${m.dmarc ? ` · <b>DMARC</b> ${h(m.dmarc)}` : ""}</div>
<div class="small muted">Message-ID ${h(m.messageId)}${m.inReplyTo ? ` · In-Reply-To ${h(m.inReplyTo)}` : ""}${m.attachments?.length ? ` · attachments: ${h(m.attachments.join(", "))}` : ""}</div>
${m.delivery ? `<p class="small">The app answered <b>${m.delivery.status}</b> ${h(m.delivery.text)}</p>` : ""}
${replyTo ? `<p><button onclick="__reply('${m.id}')">Reply as the recipient</button> <span class="small muted">to ${h(replyTo)}</span></p>` : ""}
${m.html ? `<iframe sandbox="allow-popups allow-popups-to-escape-sandbox" srcdoc="${h('<base target="_blank">' + m.html)}"></iframe>` : `<pre>${h(m.text)}</pre>`}`;
  }

  window.__act = (n, b, quiet) => act(n, b, quiet);
  window.__open = (id) => { open = open === id ? null : id; render(); };
  window.__reply = (id) => {
    const m = S.mail.find((x) => x.id === id);
    if (!m || !$("#m-to")) return;
    $("#m-from").value = m.to[0];
    $("#m-to").value = m.replyTo || m.from;
    $("#m-subject").value = /^re:/i.test(m.subject) ? m.subject : "Re: " + m.subject;
    $("#m-text").value = "\n\nOn " + new Date(m.at).toUTCString() + ", " + (m.fromName || m.from) + " wrote:\n" + (m.text || "").split("\n").map((l) => "> " + l).join("\n");
    $("#m-irt").value = m.messageId;
    $("#m-refs").value = [m.references, m.messageId].filter(Boolean).join(" ");
    $("#m-hint").textContent = "Replying to " + m.messageId + " (In-Reply-To and References are set).";
    window.scrollTo({ top: 0, behavior: "smooth" });
    $("#m-text").focus();
  };
  load();
  setInterval(() => { if (!document.hidden && !document.activeElement?.matches?.("#lists input, #lists select")) load(); }, 2500);
}
