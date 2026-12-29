// The location picker's page: a search box, a map and one pin, shown in an iframe by pickLocation (@sleeksky/sky/location).
// The same file in two places, byte for byte: sky-controller/src/location-page.js (the platform's picker) and
// sleeksky-packages/packages/sky/src/location-page.js (the stand-in's). Change both together.
//
// Messages with the page that opened it, all { type: "sky:location", event, … }, checked by origin on both sides:
//   picker → app   ready | confirmed { id, lat, lng, address } | canceled { id } | failed { id, message }
//   app → picker   open { id, address?, lat?, lng?, color?, dark? }: never in the URL, so addresses stay out of logs
//   app → view     show { lat, lng, color? } or { points: [{ id, lat, lng, color?, label? }], pick? }, to the small map (locationViewPage)
//   view → app     ready | picked { id }: a pin was clicked, when the app asked for that
//
// An address gets its pin at once, where Google says it is, since a person who knows only the address can't tell where to
// click; they see it on the map, move it if it's off, and confirm it. A whole area (a town, a long street) gets no pin.
// With the point goes the address as it stands in the search box: the one they came with, chose or typed. Nothing else
// leaves the page.
//
// With no Google key (local development) it draws a practice map with made-up search results and the same behavior.

/** The headers for the page: framed only by the app the ticket was made for, scripts only by nonce. */
export function locationHeaders({ nonce, origin }) {
  return {
    "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "x-robots-tag": "noindex",
    // The host only: Google checks its key by it, and the ticket never goes further.
    "referrer-policy": "strict-origin", "permissions-policy": "geolocation=(self)",
    // As Google documents for the Maps JavaScript API with a nonce.
    "content-security-policy": [
      "default-src 'none'", `script-src 'nonce-${nonce}' 'strict-dynamic' https: 'unsafe-eval' blob:`, "style-src 'unsafe-inline' https://fonts.googleapis.com",
      "img-src 'self' https://*.googleapis.com https://*.gstatic.com https://*.google.com https://*.googleusercontent.com data:",
      "font-src https://fonts.gstatic.com", "connect-src 'self' https://*.googleapis.com https://*.google.com https://*.gstatic.com data: blob:",
      "frame-src https://*.google.com", "worker-src blob:", "base-uri 'none'", "form-action 'none'", `frame-ancestors ${origin}`,
    ].join("; "),
  };
}

/** A page that only says what went wrong, and tells the app so. origin: null when it isn't known (a bad ticket). */
export function locationErrorPage({ nonce, origin, message }) {
  return page(nonce, `<div class="fail"><p>${esc(message)}</p></div>`, origin ? `parent.postMessage({ type: "sky:location", event: "failed", id: null, message: ${lit(message)} }, ${lit(origin)});` : "");
}

/**
 * The picker. origin: the app's. key: Google Maps (null: the practice map). usage: where the page reports the searches
 * and place lookups it made (POST { token, searches, places }), and its token. near: roughly where the person is, to start the map.
 */
export function locationPage({ nonce, origin, key = null, usage = null, near = null }) {
  return page(nonce, BODY, `const C = ${lit({ origin, key, usage, near })};\n${SCRIPT}`);
}

/** The headers for the small map: like the picker's, but it runs no script of Google's, only frames its embedded map. */
export function locationViewHeaders({ nonce, origin }) {
  return {
    ...locationHeaders({ nonce, origin }), "permissions-policy": "geolocation=()",
    "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; frame-src https://www.google.com; base-uri 'none'; form-action 'none'; frame-ancestors ${origin}`,
  };
}

/** A small map of the points the app saved (showLocation), with Google's free embedded map. key: null for the practice map. */
export function locationViewPage({ nonce, origin, key = null }) {
  return page(nonce, `<div class="map" id="map"></div>`, `const C = ${lit({ origin, key })};\n${VIEW}`);
}

const VIEW = String.raw`
let shown = false;
const TILE = 256, MAX = 16, CLOSE = 18;
// Google's map projection: where a point is on a world one unit wide.
const mx = (lng) => (lng + 180) / 360;
const my = (lat) => { const s = Math.sin(Math.max(-85, Math.min(85, lat)) * Math.PI / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };
const lngOf = (x) => ((((x % 1) + 1) % 1) * 360) - 180;
const latOf = (y) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI;
const okPoint = (p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180;

/** The closest zoom and its center that show every point, clear of Google's links and with room for the pins. */
function fit(pts, w, h, max = MAX) {
  if (pts.length === 1) return { z: MAX, x: pts[0].x, y: pts[0].y };
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y), pad = { t: 60, b: 40, s: 40 };
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  let z = max;
  while (z > 1 && ((x1 - x0) * TILE * 2 ** z > Math.max(40, w - pad.s * 2) || (y1 - y0) * TILE * 2 ** z > Math.max(40, h - pad.t - pad.b))) z--;
  return { z, x: (x0 + x1) / 2, y: (y0 + y1) / 2 - (pad.t - pad.b) / 2 / (TILE * 2 ** z) };
}

addEventListener("message", (e) => {
  const d = e.data;
  if (shown || e.source !== parent || e.origin !== C.origin || !d || d.type !== "sky:location" || d.event !== "show") return;
  const pts = (Array.isArray(d.points) ? d.points : [d]).filter(okPoint).slice(0, 500).map((p) => ({ ...p, color: p.color || d.color, x: mx(p.lng), y: my(p.lat) }));
  if (!pts.length) return;
  shown = true;
  // Points on both sides of the 180th meridian: measure from the widest empty stretch, so they stay together.
  const xs = pts.map((p) => p.x).sort((a, b) => a - b);
  let cut = 0, gap = xs[0] + 1 - xs[xs.length - 1];
  for (let i = 1; i < xs.length; i++) if (xs[i] - xs[i - 1] > gap) { gap = xs[i] - xs[i - 1]; cut = xs[i]; }
  for (const p of pts) if (p.x < cut) p.x += 1;

  const el = document.getElementById("map"), pins = document.createElement("div");
  const all = document.createElement("button");
  all.type = "button"; all.className = "vall"; all.textContent = "Show all"; all.hidden = true;
  all.addEventListener("click", () => { view = pts; draw(); });
  let frame = null, at = "", view = pts; // view: the points it's fitted to, all of them or one group
  if (C.key) {
    // The plain map with pins of ours: Google's own comes with a box that shows the coordinates, and there's only one.
    frame = document.createElement("iframe"); const still = document.createElement("div");
    frame.title = "Map"; frame.style.cssText = "position:absolute;inset:0;width:100%;height:100%;border:0";
    // It doesn't pan, or the pins would be wrong; scrolling over it scrolls the page. Google's links stay usable: along the bottom, top left, and the satellite switch.
    still.style.cssText = "position:absolute;inset:0 0 28px 0;clip-path:polygon(170px 0,100% 0,100% 100%,60px 100%,60px calc(100% - 34px),0 calc(100% - 34px),0 56px,170px 56px)";
    el.append(frame, still);
  } else {
    const box = document.createElement("div"), note = document.createElement("i");
    box.className = "practice"; box.style.cssText = "cursor:default;touch-action:auto"; note.textContent = "Practice map: no Google key is set up here";
    box.append(note); el.append(box);
  }
  el.append(pins, all);
  /** Where each pin goes, in pixels from the middle, with the ones that would overlap together. */
  function group(v) {
    const k = TILE * 2 ** v.z, out = [];
    for (const p of pts) {
      const x = (p.x - v.x) * k, y = (p.y - v.y) * k, near = out.find((g) => Math.hypot(g.x - x, g.y - y) < 24);
      if (near) near.of.push(p); else out.push({ x, y, of: [p] });
    }
    // As close as it gets, places at one spot stand side by side instead.
    if (v.z < CLOSE) return out;
    return out.flatMap((g) => g.of.map((p, i) => ({ x: g.x + (i - (g.of.length - 1) / 2) * 28, y: g.y, of: [p] })));
  }
  function draw() {
    const v = fit(view, el.clientWidth, el.clientHeight, view === pts ? MAX : CLOSE), next = v.z + "&center=" + encodeURIComponent(latOf(v.y).toFixed(6) + "," + lngOf(v.x).toFixed(6));
    if (next === at) return;
    at = next;
    // replace: a map that's redrawn mustn't add a step to the person's Back button.
    if (frame) { const src = "https://www.google.com/maps/embed/v1/view?key=" + encodeURIComponent(C.key) + "&zoom=" + next; if (frame.src) { const f = frame.cloneNode(); f.src = src; frame.replaceWith(f); frame = f; } else frame.src = src; }
    all.hidden = view === pts;
    // The lowest on the map last, so its pin is in front.
    pins.replaceChildren(...group(v).sort((a, b) => a.y - b.y).map((g) => {
      // The point is at the pin's tip. Pins that would hide each other are one, with their number, which opens closer up.
      const many = g.of.length > 1, p = g.of[0], press = many || d.pick;
      const pin = document.createElement(press ? "button" : "div"), drop = document.createElement("span");
      pin.className = many ? "vpin many" : "vpin"; pin.style.left = "calc(50% + " + g.x.toFixed(1) + "px)"; pin.style.top = "calc(50% + " + g.y.toFixed(1) + "px)";
      if (many) drop.textContent = g.of.length; else drop.style.background = CSS.supports("color", p.color || "") ? p.color : "#ea4335";
      pin.append(drop);
      const names = g.of.map((x) => x.label).filter(Boolean).map((x) => String(x).slice(0, 120));
      if (names.length) { const b = document.createElement("b"); b.textContent = names.slice(0, 4).join("\n") + (names.length > 4 ? "\nand " + (names.length - 4) + " more" : ""); pin.append(b); }
      if (press) { pin.type = "button"; pin.addEventListener("click", () => { if (many) { view = g.of; draw(); all.focus(); } else parent.postMessage({ type: "sky:location", event: "picked", id: p.id }, C.origin); }); }
      return pin;
    }));
    // A name near a side opens away from it.
    for (const b of pins.querySelectorAll("b")) { const r = b.getBoundingClientRect(), over = Math.max(0, 6 - r.left) || Math.min(0, el.clientWidth - 6 - r.right); if (over) b.style.marginLeft = over + "px"; if (r.top < 4) b.classList.add("under"); }
  }
  draw();
  let later = 0;
  addEventListener("resize", () => { clearTimeout(later); later = setTimeout(draw, 250); });
});
// The ticket stays out of anything that reads this page's address.
try { history.replaceState(null, "", location.pathname); } catch (e) { /* not important */ }
if (parent !== window) parent.postMessage({ type: "sky:location", event: "ready" }, C.origin);
`;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const lit = (v) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/[\u2028\u2029]/g, (c) => "\\u" + c.charCodeAt(0).toString(16));
const page = (nonce, body, script) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex"><title>Choose a location</title>
<style>${STYLE}</style></head><body>${body}${script ? `<script nonce="${nonce}">${script}</script>` : ""}</body></html>`;

const STYLE = `
:root{color-scheme:light;--bg:#fff;--fg:#1c1e21;--dim:#6b7280;--line:#e2e4e8;--field:#f4f5f7;--hover:#eef0f3;--accent:#2563eb;--on:#fff}
:root.dark{color-scheme:dark;--bg:#1f2023;--fg:#f1f2f4;--dim:#a2a7b0;--line:#3a3c41;--field:#2b2d31;--hover:#34363b}
*{box-sizing:border-box}
.vpin{position:absolute;width:26px;height:32px;margin:-32px 0 0 -13px;padding:0;border:0;background:none;pointer-events:none}
.vpin>span{display:block;width:26px;height:26px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);border:3px solid #fff;box-shadow:0 1px 5px rgba(0,0,0,.45)}
.vpin>b{position:absolute;bottom:calc(100% + 5px);left:50%;transform:translateX(-50%);width:max-content;max-width:220px;padding:4px 9px;border-radius:7px;background:rgba(20,22,26,.9);color:#fff;font-size:13px;font-weight:600;line-height:1.3;visibility:hidden;pointer-events:none}
.vpin.many{width:34px;height:34px;margin:-17px 0 0 -17px;pointer-events:auto}
.vpin.many>span{width:34px;height:34px;border-radius:50%;transform:none;display:grid;place-items:center;background:#1c1e21;color:#fff;font-size:14px;font-weight:700}
.vpin>b{white-space:pre-line}
.vpin.many>b{max-width:320px}
.vall{position:absolute;top:10px;right:10px;z-index:3;height:36px;padding:0 14px;border:0;border-radius:8px;background:#fff;color:#1c1e21;font-size:14px;font-weight:600;box-shadow:0 1px 5px rgba(0,0,0,.3)}
.vall[hidden]{display:none}
.vpin>b.under{bottom:auto;top:calc(100% + 5px)}
button.vpin{pointer-events:auto}
button.vpin:hover,button.vpin:focus-visible{z-index:2}
button.vpin:hover>b,button.vpin:focus-visible>b{visibility:visible}
html,body{margin:0;height:100%;overflow:hidden;overscroll-behavior:none;background:var(--bg);color:var(--fg);font:15px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-text-size-adjust:100%}
body{display:flex;flex-direction:column}
button{font:inherit;color:inherit;cursor:pointer;-webkit-tap-highlight-color:transparent}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.top{display:flex;gap:6px;align-items:center;padding:calc(10px + env(safe-area-inset-top)) 10px 10px;position:relative;z-index:3;background:var(--bg)}
.box{flex:1;min-width:0;display:flex;align-items:center;gap:8px;height:44px;padding:0 4px 0 12px;border-radius:10px;background:var(--field);border:1px solid transparent}
.box:focus-within{border-color:var(--accent)}
.box svg{flex:none;color:var(--dim)}
#q{flex:1;min-width:0;height:100%;border:0;outline:0;background:none;color:inherit;font:inherit;font-size:16px;text-overflow:ellipsis}
#q::placeholder{color:var(--dim)}#q::-webkit-search-cancel-button{display:none}
.ico{flex:none;width:40px;height:40px;display:grid;place-items:center;border:0;border-radius:10px;background:none;color:var(--dim)}
.ico:hover{background:var(--hover)}
#list{position:absolute;left:10px;right:10px;top:100%;margin:-4px 0 0;padding:4px;list-style:none;max-height:min(320px,55vh);overflow:auto;background:var(--bg);border:1px solid var(--line);border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.18)}
#list li{padding:9px 10px;border-radius:8px;cursor:pointer;min-height:44px}
#list li[aria-selected=true],#list li:hover{background:var(--hover)}
#list b{display:block;font-weight:550;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}#list span{display:block;color:var(--dim);font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.map{flex:1;min-height:0;position:relative;overflow:hidden;background:var(--field)}
#map{position:absolute;inset:0}
#hint{position:absolute;top:12px;left:50%;transform:translateX(-50%);z-index:2;width:max-content;max-width:calc(100% - 24px);padding:7px 14px;border-radius:18px;background:rgba(20,22,26,.86);color:#fff;font-size:14px;text-align:center;pointer-events:none}
#here{position:absolute;right:12px;bottom:30px;z-index:2;width:44px;height:44px;border-radius:50%;background:var(--bg);border:1px solid var(--line);color:var(--fg);box-shadow:0 2px 8px rgba(0,0,0,.2)}
#sat{position:absolute;left:12px;bottom:32px;z-index:2;height:36px;padding:0 14px;border-radius:18px;background:var(--bg);border:1px solid var(--line);color:var(--fg);font-size:14px;font-weight:550;box-shadow:0 2px 8px rgba(0,0,0,.2)}
#sat[aria-pressed=true]{background:var(--accent);border-color:var(--accent);color:var(--on)}
#here[aria-busy=true]{opacity:.55}
.bar{display:flex;gap:8px;justify-content:flex-end;padding:10px 10px calc(10px + env(safe-area-inset-bottom));background:var(--bg)}
.bar button{height:44px;padding:0 18px;border-radius:10px;border:1px solid var(--line);background:none;font-weight:550}
.bar button:hover{background:var(--hover)}
.bar #ok{background:var(--accent);border-color:var(--accent);color:var(--on)}.bar #ok:hover{filter:brightness(1.06)}
.bar #ok:disabled{background:var(--field);border-color:var(--field);color:var(--dim);cursor:default;filter:none}
@media (max-width:480px){.bar button{flex:1;padding:0 8px}.bar #ok{flex:1.7}}
.pin{position:absolute;left:0;top:0;width:44px;height:52px;margin:-50px 0 0 -22px;padding:0;border:0;background:none;color:var(--accent);cursor:grab;touch-action:none;filter:drop-shadow(0 2px 3px rgba(0,0,0,.35))}
.pin:active{cursor:grabbing}.pin svg{display:block;width:100%;height:100%;pointer-events:none}
.practice{position:absolute;inset:0;touch-action:none;cursor:crosshair;background-color:var(--field);background-image:linear-gradient(var(--line) 2px,transparent 2px),linear-gradient(90deg,var(--line) 2px,transparent 2px)}
.practice i{position:absolute;left:10px;bottom:8px;color:var(--dim);font-size:12px;pointer-events:none}
.fail{flex:1;display:grid;place-items:center;align-content:center;gap:8px;padding:24px;text-align:center}.fail p{margin:0;max-width:34em}
[hidden]{display:none!important}
@media (prefers-reduced-motion:no-preference){.pin.drop{animation:drop .22s ease-out}@keyframes drop{from{margin-top:-74px;opacity:0}}}
`;

const icon = (d, n = 20) => `<svg width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const BODY = `
<div class="top"><div class="box">${icon('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>', 18)}
<input id="q" type="search" enterkeyhint="search" autocomplete="off" autocorrect="off" spellcheck="false" maxlength="200" placeholder="Search for an address" aria-label="Search for an address" role="combobox" aria-expanded="false" aria-controls="list" aria-autocomplete="list">
<button id="clear" class="ico" type="button" aria-label="Clear search" hidden>${icon('<path d="m7 7 10 10M17 7 7 17"/>', 18)}</button></div>
<ul id="list" role="listbox" aria-label="Search results" hidden></ul></div>
<div class="map"><div id="map"></div><div id="hint" role="status" hidden></div>
<button id="sat" type="button" aria-pressed="false" hidden>Satellite</button>
<button id="here" class="ico" type="button" aria-label="Use my location" title="Use my location" hidden>${icon('<circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/><path d="M12 2v3.5M12 18.5V22M2 12h3.5M18.5 12H22"/>', 22)}</button></div>
<div class="bar"><button id="no" type="button">Cancel</button><button id="ok" type="button" disabled>Use this location</button></div>`;

// Runs in the page. String.raw and no backticks inside, so what's here is what the browser gets.
const SCRIPT = String.raw`
"use strict";
const NONCE = document.currentScript.nonce;
const $ = (id) => document.getElementById(id);
const q = $("q"), list = $("list"), hint = $("hint"), ok = $("ok"), here = $("here"), sat = $("sat"), clear = $("clear");
const touch = matchMedia("(pointer: coarse)").matches;
let id = null, map = null, pin = null, point = null, done = false;
const say = (event, extra) => parent.postMessage(Object.assign({ type: "sky:location", event: event, id: id }, extra), C.origin);
const tell = (text) => { hint.textContent = text || ""; hint.hidden = !text; };
const valid = (lat, lng) => typeof lat === "number" && typeof lng === "number" && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
// About a meter: 5 decimals.
const round = (n) => Math.round(n * 1e5) / 1e5;
const PLACE = touch ? "Tap the map to place the pin" : "Click the map to place the pin";
const CHECK = "Is this the right spot? Drag the pin if not";
const STREET = "We found the street, not the exact address. Drag the pin to the right spot";

// What Google charges for besides the map itself. Sent when a search ends in a place, and when the page goes away.
const used = { searches: 0, places: 0 };
function report() {
  if (!C.usage || !(used.searches || used.places)) return;
  navigator.sendBeacon(C.usage.url, JSON.stringify({ token: C.usage.token, searches: used.searches, places: used.places }));
  used.searches = used.places = 0;
}
addEventListener("pagehide", report);

function end(event, extra) { if (done) return; done = true; report(); say(event, extra); }
function fail(message) {
  if (done) return;
  report();
  // Said here, with a way out, rather than closing the picker on the person.
  const box = document.createElement("div"), p = document.createElement("p");
  box.className = "fail"; p.textContent = message; box.append(p);
  document.querySelector(".top").remove(); document.querySelector(".map").replaceWith(box);
  ok.remove(); $("no").textContent = "Close"; $("no").focus();
}

// ---------------------------------------------------------------- the pin

const PIN = '<svg viewBox="0 0 44 52" aria-hidden="true"><path fill="currentColor" stroke="#fff" stroke-width="2.5" d="M22 49C22 49 38 31 38 19A16 16 0 1 0 6 19C6 31 22 49 22 49Z"/><circle cx="22" cy="19" r="6" fill="#fff"/></svg>';
function makePin() {
  pin = document.createElement("button");
  pin.type = "button"; pin.className = "pin"; pin.innerHTML = PIN; pin.hidden = true;
  pin.setAttribute("aria-label", "Pin. Drag it, or use the arrow keys, to move it.");
  let grab = null;
  pin.addEventListener("pointerdown", (e) => {
    if (e.button) return;
    const at = map.toXY(point), r = $("map").getBoundingClientRect();
    grab = { dx: at.x - (e.clientX - r.left), dy: at.y - (e.clientY - r.top) };
    pin.setPointerCapture(e.pointerId); e.preventDefault(); e.stopPropagation();
  });
  pin.addEventListener("pointermove", (e) => {
    if (!grab) return;
    const r = $("map").getBoundingClientRect();
    const x = Math.min(r.width - 1, Math.max(1, e.clientX - r.left + grab.dx)), y = Math.min(r.height - 1, Math.max(1, e.clientY - r.top + grab.dy));
    point = map.toLatLng(x, y); map.movePin(point); tell("");
  });
  const drop = () => { grab = null; };
  pin.addEventListener("pointerup", drop); pin.addEventListener("pointercancel", drop);
  pin.addEventListener("click", (e) => e.stopPropagation());
  pin.addEventListener("keydown", (e) => {
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!d) return;
    e.preventDefault(); e.stopPropagation();
    const at = map.toXY(point), n = e.shiftKey ? 20 : 2;
    place(map.toLatLng(at.x + d[0] * n, at.y + d[1] * n), true);
  });
  return pin;
}
function place(ll, quiet) {
  if (!ll || !valid(ll.lat, ll.lng)) return;
  point = { lat: ll.lat, lng: ll.lng };
  const first = pin.hidden;
  pin.hidden = false; map.movePin(point); ok.disabled = false; tell("");
  if (first && !quiet) { pin.classList.remove("drop"); void pin.offsetWidth; pin.classList.add("drop"); }
}
function unplace() { point = null; pin.hidden = true; ok.disabled = true; }

// ---------------------------------------------------------------- the maps: Google's, and one to practice on

function googleMap(el, start, dark) {
  return new Promise((yes, no) => {
    const late = setTimeout(() => no(new Error("The map is taking too long to load. Check your connection and try again.")), 20000);
    window.gm_authFailure = () => { no(new Error("auth")); fail("The map isn't available right now. Please try again later."); };
    window.__skyMap = async () => {
      try {
        const g = google.maps;
        const lib = await g.importLibrary("maps");
        clearTimeout(late);
        const m = new lib.Map(el, {
          center: { lat: start.lat, lng: start.lng }, zoom: start.zoom, gestureHandling: "greedy", clickableIcons: false,
          streetViewControl: false, fullscreenControl: false, cameraControl: false, rotateControl: false,
          mapTypeControl: false,
          zoomControl: !touch, zoomControlOptions: { position: g.ControlPosition.RIGHT_CENTER }, colorScheme: dark ? "DARK" : "LIGHT",
        });
        // The pin is the page's own element in the map's pane, so it moves with the map and looks the same everywhere.
        class Layer extends g.OverlayView {
          onAdd() { this.getPanes().overlayMouseTarget.append(pin); g.OverlayView.preventMapHitsAndGesturesFrom(pin); yes(api); }
          draw() { put(); }
          onRemove() { pin.remove(); }
        }
        const layer = new Layer();
        const put = () => {
          const p = layer.getProjection();
          if (!p || !point) return;
          const at = p.fromLatLngToDivPixel(new g.LatLng(point.lat, point.lng));
          pin.style.transform = "translate(" + at.x + "px," + at.y + "px)";
        };
        const plain = (ll) => ({ lat: ll.lat(), lng: ll.lng() });
        const api = {
          movePin: put,
          toXY: (ll) => layer.getProjection().fromLatLngToContainerPixel(new g.LatLng(ll.lat, ll.lng)),
          toLatLng: (x, y) => plain(layer.getProjection().fromContainerPixelToLatLng(new g.Point(x, y))),
          view: (ll, zoom) => { m.setCenter(ll); m.setZoom(zoom); },
          satellite: (on) => m.setMapTypeId(on ? "hybrid" : "roadmap"),
          async search(text) {
            const places = await g.importLibrary("places");
            api.token = api.token || new places.AutocompleteSessionToken();
            const n = (api.count = (api.count || 0) + 1);
            const ask = { input: text, sessionToken: api.token };
            if (m.getZoom() >= 7 && m.getBounds()) ask.locationBias = m.getBounds();
            const r = await places.AutocompleteSuggestion.fetchAutocompleteSuggestions(ask);
            // Google charges for the first 12 requests of a session, when they're answered.
            if (n <= 12) used.searches++;
            return r.suggestions.filter((s) => s.placePrediction).map((s) => ({
              main: String(s.placePrediction.mainText || s.placePrediction.text), more: String(s.placePrediction.secondaryText || ""), full: String(s.placePrediction.text), p: s.placePrediction,
              // Google answers a house number it doesn't know with the middle of the street.
              street: (s.placePrediction.types || []).includes("route"),
            }));
          },
          async go(s) {
            const spot = s.p.toPlace();
            api.token = null; api.count = 0;
            await spot.fetchFields({ fields: ["location", "viewport"] });
            used.places++; report();
            if (spot.viewport) { m.fitBounds(spot.viewport, 0); if (m.getZoom() > 19) m.setZoom(19); }
            else if (spot.location) api.view(plain(spot.location), 18);
            // Its middle is only the place itself when it's small: about 3 km, so an airport is, a town isn't.
            const box = spot.viewport && spot.viewport.toJSON();
            return spot.location && !(box && box.north - box.south > 0.03) ? plain(spot.location) : null;
          },
        };
        layer.setMap(m);
        m.addListener("click", (e) => { if (e.latLng) { closeList(); place(plain(e.latLng)); } });
        el.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target !== pin) place(plain(m.getCenter())); });
      } catch (e) { no(e); }
    };
    const s = document.createElement("script");
    s.src = "https://maps.googleapis.com/maps/api/js?key=" + encodeURIComponent(C.key) + "&v=weekly&loading=async&callback=__skyMap&language=" + encodeURIComponent(navigator.language || "en");
    s.async = true; s.nonce = NONCE;
    s.onerror = () => { clearTimeout(late); no(new Error("The map couldn't be loaded. Check your connection, or turn off a blocker for this page, and try again.")); };
    document.head.append(s);
  });
}

function practiceMap(el, start) {
  const box = document.createElement("div"), note = document.createElement("i");
  box.className = "practice"; note.textContent = "Practice map: no Google key is set up here"; box.append(note, pin); el.append(box);
  let c = { lat: start.lat, lng: start.lng }, z = start.zoom;
  const size = () => 256 * Math.pow(2, z);
  const px = (ll) => { const s = Math.sin(ll.lat * Math.PI / 180); return { x: (ll.lng + 180) / 360 * size(), y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size() }; };
  const ll = (p) => ({ lat: 360 / Math.PI * Math.atan(Math.exp((0.5 - p.y / size()) * 2 * Math.PI)) - 90, lng: p.x / size() * 360 - 180 });
  const off = () => { const p = px(c); return { x: p.x - el.clientWidth / 2, y: p.y - el.clientHeight / 2 }; };
  const api = {
    toXY: (g) => { const p = px(g), o = off(); return { x: p.x - o.x, y: p.y - o.y }; },
    toLatLng: (x, y) => { const o = off(); return ll({ x: x + o.x, y: y + o.y }); },
    movePin: () => { if (!point) return; const at = api.toXY(point); pin.style.transform = "translate(" + at.x + "px," + at.y + "px)"; },
    view: (g, zoom) => { c = g; z = zoom; draw(); },
    async search(text) {
      used.searches++;
      return ["Practice Town", "Example City", "Sample Village"].map((t, i) => ({ main: text, more: t, full: text + ", " + t, i: i + 1 }));
    },
    async go(s) { used.places++; report(); const at = { lat: 40 + s.i / 7, lng: -89 - s.i / 9 }; api.view(at, 17); return at; },
  };
  const draw = () => { const o = off(); box.style.backgroundSize = "120px 120px"; box.style.backgroundPosition = -(o.x % 120) + "px " + -(o.y % 120) + "px"; api.movePin(); };
  let from = null;
  box.addEventListener("pointerdown", (e) => { from = { x: e.clientX, y: e.clientY, p: px(c), moved: false }; box.setPointerCapture(e.pointerId); });
  box.addEventListener("pointermove", (e) => {
    if (!from) return;
    const dx = e.clientX - from.x, dy = e.clientY - from.y;
    if (Math.abs(dx) + Math.abs(dy) > 6) from.moved = true;
    if (from.moved) { c = ll({ x: from.p.x - dx, y: from.p.y - dy }); draw(); }
  });
  box.addEventListener("pointerup", (e) => {
    const was = from; from = null;
    if (!was || was.moved) return;
    const r = el.getBoundingClientRect(); closeList(); place(api.toLatLng(e.clientX - r.left, e.clientY - r.top));
  });
  box.addEventListener("pointercancel", () => { from = null; });
  box.addEventListener("wheel", (e) => { e.preventDefault(); z = Math.min(20, Math.max(2, z - Math.sign(e.deltaY) * 0.25)); draw(); }, { passive: false });
  addEventListener("resize", draw); draw();
  return api;
}

// ---------------------------------------------------------------- search

let items = [], active = -1, asked = 0, timer = 0;
function closeList() { list.hidden = true; q.setAttribute("aria-expanded", "false"); q.removeAttribute("aria-activedescendant"); items = []; active = -1; }
function mark(i) {
  active = i;
  [...list.children].forEach((li, n) => li.setAttribute("aria-selected", String(n === i)));
  const li = list.children[i];
  if (li) { q.setAttribute("aria-activedescendant", li.id); li.scrollIntoView({ block: "nearest" }); }
}
function show(found) {
  items = found; list.replaceChildren(...found.map((s, i) => {
    const li = document.createElement("li"), b = document.createElement("b"), more = document.createElement("span");
    li.id = "r" + i; li.setAttribute("role", "option"); b.textContent = s.main; more.textContent = s.more; li.append(b, more);
    // Before the box loses focus, so the list is still there.
    li.addEventListener("mousedown", (e) => e.preventDefault());
    li.addEventListener("click", () => choose(s));
    return li;
  }));
  list.hidden = !found.length; q.setAttribute("aria-expanded", String(!!found.length));
  if (found.length) mark(0);
}
async function look(text) {
  const n = ++asked;
  try {
    const found = await map.search(text);
    if (n !== asked || done) return;
    show(found);
    if (!found.length) tell("No matches. Try a street and town, or move the map."); else if (!point) tell("");
  } catch (e) { if (n === asked) { closeList(); tell("Search isn't working right now. Move the map to find the place."); } }
}
/** Shows a found place with the pin on it, for the person to check. */
async function goTo(s) {
  const n = asked;
  try {
    const at = await map.go(s);
    // They searched again, or placed it themselves meanwhile.
    if (n !== asked || point) return;
    if (at) { place(at); tell(s.street ? STREET : CHECK); } else tell("That's a wide area. Search for the street address, or " + PLACE.toLowerCase());
  } catch (e) { if (n === asked && !point) tell("Couldn't open that place. Move the map to find it."); }
}
async function choose(s) {
  asked++; clearTimeout(timer); closeList(); q.value = s.full; clear.hidden = false; q.blur();
  // The pin was for somewhere else.
  unplace();
  await goTo(s);
}
q.addEventListener("input", () => {
  clearTimeout(timer); asked++;
  const text = q.value.trim(); clear.hidden = !q.value;
  if (text.length < 4) return closeList();
  timer = setTimeout(() => look(text), 350);
});
q.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { if (items.length) { e.preventDefault(); mark((active + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length); } }
  else if (e.key === "Enter") {
    e.preventDefault();
    if (items[active]) choose(items[active]);
    else if (q.value.trim().length > 1) { clearTimeout(timer); look(q.value.trim()); }
  }
});
q.addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== q) closeList(); }, 120));
clear.addEventListener("click", () => { q.value = ""; clear.hidden = true; asked++; closeList(); q.focus(); });

// ---------------------------------------------------------------- buttons

$("no").addEventListener("click", () => end("canceled"));
ok.addEventListener("click", () => { if (point) end("confirmed", { lat: round(point.lat), lng: round(point.lng), address: q.value.trim() }); });
addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  e.preventDefault();
  if (!list.hidden) closeList(); else end("canceled");
});
// Satellite helps on sites that have no address yet.
sat.addEventListener("click", () => { const on = sat.getAttribute("aria-pressed") !== "true"; sat.setAttribute("aria-pressed", String(on)); map.satellite(on); });
here.addEventListener("click", () => {
  if (here.getAttribute("aria-busy") === "true") return;
  here.setAttribute("aria-busy", "true"); tell("Finding where you are…");
  navigator.geolocation.getCurrentPosition(
    (p) => { here.removeAttribute("aria-busy"); map.view({ lat: p.coords.latitude, lng: p.coords.longitude }, 18); place({ lat: p.coords.latitude, lng: p.coords.longitude }); tell("Drag the pin if it's not quite right"); },
    (e) => { here.removeAttribute("aria-busy"); tell(e.code === 1 ? "Location is off for this page. Allow it in your browser, or search instead." : "Couldn't find where you are. Search instead."); },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
});

// ---------------------------------------------------------------- start

function dress(o) {
  document.documentElement.classList.toggle("dark", !!o.dark);
  if (typeof o.color !== "string" || !CSS.supports("color", o.color)) return;
  const x = document.createElement("canvas").getContext("2d");
  x.fillStyle = o.color; x.fillRect(0, 0, 1, 1);
  const d = x.getImageData(0, 0, 1, 1).data;
  document.documentElement.style.setProperty("--accent", o.color);
  document.documentElement.style.setProperty("--on", 0.299 * d[0] + 0.587 * d[1] + 0.114 * d[2] > 165 ? "#1c1e21" : "#fff");
}
async function open(o) {
  dress(o);
  const had = valid(o.lat, o.lng), address = String(o.address || "").trim().slice(0, 200);
  const start = had ? { lat: o.lat, lng: o.lng, zoom: 18 } : C.near ? { lat: C.near.lat, lng: C.near.lng, zoom: 10 } : { lat: 25, lng: 0, zoom: 2 };
  q.value = address; clear.hidden = !address;
  makePin();
  try { map = C.key ? await googleMap($("map"), start, !!o.dark) : practiceMap($("map"), start); }
  catch (e) { return e.message === "auth" ? undefined : fail(e.message || "The map couldn't be loaded. Please try again."); }
  here.hidden = !navigator.geolocation; sat.hidden = !map.satellite;
  if (had) { place(start, true); tell("Drag the pin, or " + (touch ? "tap" : "click") + " the map, to move it"); }
  else if (address) {
    // Straight to the address they already gave: the best match, with the pin on it.
    const n = asked;
    try {
      const found = await map.search(address);
      if (n !== asked || point) return;
      if (found[0]) await goTo(found[0]);
      else tell("We couldn't find that address. Search, or move the map.");
    } catch (e) { if (n === asked && !point) tell("Search isn't working right now. Move the map to find the place."); }
  } else tell("Search for an address, or " + PLACE.toLowerCase());
  if (!touch && !address && !had) q.focus();
}
addEventListener("message", (e) => {
  if (e.source !== parent || e.origin !== C.origin || !e.data || e.data.type !== "sky:location" || e.data.event !== "open" || id !== null) return;
  id = String(e.data.id); open(e.data);
});
// The ticket is used up: keep it out of the address Google's script reports.
try { history.replaceState(null, "", location.pathname); } catch (e) { /* not important */ }
if (parent !== window) say("ready");
`;
