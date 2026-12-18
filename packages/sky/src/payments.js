// Payments (the platform's `payments` binding; sky-controller claude-artifacts/PLAN-payments.md):
//  - POST /_sky/payments: the platform passing the app a Stripe event for one of its objects, or telling it its Stripe
//    connection changed. Signed like /_sky/users (sky-call.js). withSky serves it with the `payments` option.
//  - paymentsStandin(env): env.PAYMENTS off the platform, on a Stripe test key (STRIPE_TEST_SECRET_KEY,
//    STRIPE_TEST_PUBLISHABLE_KEY in .dev.vars), with the same calls and answers as the platform's binding.

import { SIGNATURE_HEADER, verifySkyCall } from "./sky-call.js";

export const PAYMENTS_PATH = "/_sky/payments";
const TYPES = ["stripe_event", "connection_changed"];
const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** POST /_sky/payments, as withSky serves it. `payments`: withSky's option ({ onEvent(env, { type, event, livemode }) }). */
export async function servePayments(req, env, payments, key, ctx) {
  if (!payments || typeof payments.onEvent !== "function") return new Response("Not found", { status: 404 });
  if (req.method !== "POST") return jsonRes({ ok: false, error: "Use POST." }, 405);
  const url = new URL(req.url), body = await req.text();
  if (!(await verifySkyCall(key, req.headers.get(SIGNATURE_HEADER), { method: "POST", path: url.pathname, body })))
    return jsonRes({ ok: false, error: "Bad or missing x-sky-signature." }, 401);
  let v;
  try { v = JSON.parse(body); } catch { return jsonRes({ ok: false, error: "Send JSON." }, 400); }
  if (!TYPES.includes(v?.type) || !v.event || typeof v.event !== "object") return jsonRes({ ok: false, error: "type must be stripe_event or connection_changed, with event." }, 400);
  try {
    const r = await payments.onEvent(env, { type: v.type, event: v.event, livemode: !!v.livemode }, ctx);
    if (r && r.ok === false) return jsonRes({ ok: false, error: String(r.error || "The app refused.") }, 422);
    return jsonRes({ ok: true });
  } catch (e) {
    // Not 2xx: the platform tries again later, so handlers must be idempotent (event.id).
    return jsonRes({ ok: false, error: String(e?.message || e).slice(0, 300) }, 500);
  }
}

// Stripe's form encoding: a[b]=c, a[0]=x.
function form(params, prefix = "", out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((x, i) => (x && typeof x === "object" ? form(x, `${key}[${i}]`, out) : out.append(`${key}[${i}]`, String(x))));
    else if (typeof v === "object") form(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

/**
 * env.PAYMENTS off the platform: Stripe test mode on your own test key. Calls go straight to Stripe (no allowlist or
 * ownership check: there's only your app), new objects get metadata.sky_app = "local". Without a key every call
 * answers { error: { code: "sky_not_connected" } }, as the platform does before the platform's test key is set.
 */
export function paymentsStandin(env) {
  const secret = env.STRIPE_TEST_SECRET_KEY, publishable = env.STRIPE_TEST_PUBLISHABLE_KEY || null;
  const noKey = { error: { type: "invalid_request_error", code: "sky_not_connected", status: 503, message: "Payments off the platform need STRIPE_TEST_SECRET_KEY (sk_test_…) in .dev.vars." } };
  return {
    async status() {
      return { connected: false, livemode: false, test_mode: true, status: "not_connected", charges_enabled: !!secret, payouts_enabled: false, name: null, stripe_account: null, manage_url: null, change_url: null, connect_url: null };
    },
    async client() { return { publishableKey: publishable, stripeAccount: null, livemode: false }; },
    async stripe(method, path, params = {}, opts = {}) {
      if (!secret) return noKey;
      const m = String(method).toUpperCase(), p = "/v1/" + String(path).replace(/^\/+/, "").replace(/^v1\//, "");
      if (m === "POST" && !/\/[a-z]+_[A-Za-z0-9]+/.test(p.slice(4))) params = { ...params, ...(p.startsWith("/v1/tax/") ? {} : { metadata: { ...(params.metadata || {}), sky_app: "local" } }) };
      const q = form(params).toString();
      const r = await fetch(`https://api.stripe.com${p}${m === "GET" && q ? `?${q}` : ""}`, {
        method: m,
        headers: { authorization: `Bearer ${secret}`, "content-type": "application/x-www-form-urlencoded", ...(opts.idempotencyKey ? { "idempotency-key": opts.idempotencyKey } : {}) },
        body: m === "GET" || m === "DELETE" ? undefined : q,
      });
      const body = await r.json().catch(() => ({}));
      return r.status >= 400 ? { error: { ...(body.error || {}), status: r.status } } : body;
    },
  };
}
