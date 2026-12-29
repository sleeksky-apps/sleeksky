// The stand-in's location picker: the platform's page (location-page.js) served on the app's own address, with the app's
// own Google Maps key (GOOGLE_MAPS_KEY). Locally without a key it's the page's practice map. Tickets are signed, not
// stored, so unlike the platform's one can be opened again until it expires (two minutes).

import { ALLOWANCE_USED, LocalError, localMode, outOfCredit } from "./local.js";
import { locationErrorPage, locationHeaders, locationPage, locationViewHeaders, locationViewPage } from "./location-page.js";
import { devSignin, isLocal, secretOf, sign, verify } from "./tokens.js";
import { meterLocal } from "./usage-local.js";

export const LOCATION_PATH = "/_sky/console/location";
/** Google's paid price per use, as the platform meters it (sky-controller/src/location-core.ts), without its markup. */
export const LOCATION_PRICES = { map: 7 / 1000, search: 2.83 / 1000, place: 5 / 1000 };

/** Whether maps work here: a key, or the practice map locally. */
export const locationReady = (env, key) => !!key || localMode(env);

const secretFor = (env, origin) => {
  const s = secretOf(env, devSignin(env, origin));
  if (!s) throw new LocalError("Set SKY_SECRET to use the location picker.", 503);
  return s;
};

/** POST https://sky/api/app/location/ticket { origin } */
export async function locationTicketLocal(env, key, caller, b) {
  if (!locationReady(env, key)) throw new LocalError("Maps aren't set up: set GOOGLE_MAPS_KEY.", 503);
  let origin;
  try { origin = new URL(String(b?.origin ?? "")).origin; } catch { throw new LocalError("origin must be one of this app's own addresses."); }
  const own = env.APP_URL ? new URL(env.APP_URL).origin : null;
  if (origin !== own && !(localMode(env) && isLocal(origin))) throw new LocalError("origin must be one of this app's own addresses.");
  if (b.view === true) {
    const view = await sign(secretFor(env, origin), { kind: "location-view", origin }, 120);
    return { url: `${origin}${LOCATION_PATH}/view?ticket=${encodeURIComponent(view)}`, expires_at: Date.now() + 120_000 };
  }
  if (localMode(env) && (await outOfCredit(env))) throw new LocalError(ALLOWANCE_USED, 402);
  const ticket = await sign(secretFor(env, origin), { kind: "location", origin, email: caller.email, name: caller.name || "" }, 120);
  return { url: `${origin}${LOCATION_PATH}?ticket=${encodeURIComponent(ticket)}`, expires_at: Date.now() + 120_000 };
}

/** The page and its usage report. origin: the app's, as the browser sees it. */
export async function serveLocation(req, env, key, sub, search, origin) {
  const secret = secretFor(env, origin);
  if (sub === "/usage" && req.method === "POST") {
    const b = await req.json().catch(() => ({}));
    const p = await verify(secret, b.token, "location-usage");
    if (!p) return Response.json({ error: "Not a usage report." }, { status: 400 });
    const n = (x, max) => (Number.isInteger(x) && x > 0 ? Math.min(x, max) : 0), searches = n(b.searches, 200), places = n(b.places, 50);
    if (searches || places) await meterLocal(env.DB, "location", "Address search", { cost: searches * LOCATION_PRICES.search + places * LOCATION_PRICES.place }, p);
    return new Response(null, { status: 204 });
  }
  if (sub === "/view" && req.method === "GET") {
    const nonce = crypto.randomUUID().replace(/-/g, ""), v = await verify(secret, new URLSearchParams(search).get("ticket"), "location-view");
    if (!v) return new Response(locationErrorPage({ nonce, origin: null, message: "This map has expired. Reload the page to see it." }), { status: 410, headers: locationHeaders({ nonce, origin: "'none'" }) });
    return new Response(locationViewPage({ nonce, origin: v.origin, key }), { headers: locationViewHeaders({ nonce, origin: v.origin }) });
  }
  if (sub || req.method !== "GET") return new Response("Not found", { status: 404 });
  const nonce = crypto.randomUUID().replace(/-/g, "");
  const p = await verify(secret, new URLSearchParams(search).get("ticket"), "location");
  if (!p) return new Response(locationErrorPage({ nonce, origin, message: "This map link has expired. Close it and open the map again." }), { status: 410, headers: locationHeaders({ nonce, origin }) });
  await meterLocal(env.DB, "location", "Map", { cost: LOCATION_PRICES.map }, p);
  const usage = await sign(secret, { kind: "location-usage", email: p.email, name: p.name }, 7200);
  return new Response(locationPage({ nonce, origin: p.origin, key, usage: { url: `${LOCATION_PATH}/usage`, token: usage } }), { headers: locationHeaders({ nonce, origin: p.origin }) });
}
