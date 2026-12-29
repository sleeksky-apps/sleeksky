// @sleeksky/sky/location: ask a person for a place on a map (browser code, not the Worker).
//
//   const at = await pickLocation({ ticket: "/api/location", address: project.address, lat: project.lat, lng: project.lng });
//   if (at) await save(at.lat, at.lng, at.address);        // null: they closed it
//
// The map, its search and its key are the platform's: pickLocation opens the platform's picker (location-page.js) in an
// iframe over the page. `ticket` is the app's own route, which answers with locationTicket(env, req) from @sleeksky/sky.
// The app keeps the point; the platform keeps nothing but what the use cost.

const TYPE = "sky:location";
let open = null;

const style = (el, s) => { Object.assign(el.style, s); return el; };
const num = (x) => (x === null || x === undefined || x === "" ? undefined : Number(x));

async function getTicket(ticket, method = "POST") {
  if (typeof ticket === "function") return ticket();
  const res = await fetch(ticket, { method, headers: { accept: "application/json" } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "The map isn't available right now. Please try again.");
  return data;
}

/** Whether the app is showing its dark theme, from the page's own color-scheme (Mantine and most themes set it). */
function pageIsDark() {
  const s = getComputedStyle(document.documentElement).colorScheme || "";
  return s.includes("dark") && (!s.includes("light") || matchMedia("(prefers-color-scheme: dark)").matches);
}

/**
 * Open the picker and wait for the person: { lat, lng, address } (5 decimals; the address as the search box had it, "" when
 * empty), or null when they close it. Problems (no balance,
 * no connection) are shown to the person in the pop-up, and resolve to null when they close it.
 */
export function pickLocation({ ticket = "/api/location", address, lat, lng, color, dark = pageIsDark(), label = "Choose a location" } = {}) {
  if (open) return open;
  open = run({ ticket, address, lat: num(lat), lng: num(lng), color, dark, label }).finally(() => { open = null; });
  return open;
}

function run({ ticket, address, lat, lng, color, dark, label }) {
  return new Promise((resolve) => {
    const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const root = document.documentElement, before = { overflow: root.style.overflow, focus: document.activeElement };
    const bg = dark ? "#1f2023" : "#fff", fg = dark ? "#f1f2f4" : "#1c1e21";
    // A real <dialog>: above everything the app shows (its own pop-ups too), with the page behind it inert.
    const dialog = style(document.createElement("dialog"), {
      position: "fixed", inset: "0", width: "100vw", height: "100dvh", maxWidth: "none", maxHeight: "none", margin: "0", padding: "0", border: "0",
      background: "rgba(0,0,0,.5)", overflow: "hidden", overscrollBehavior: "none",
    });
    dialog.setAttribute("aria-label", label);
    const panel = style(document.createElement("div"), { position: "absolute", overflow: "hidden", background: bg, color: fg, font: "15px/1.45 system-ui, sans-serif" });
    const wait = style(document.createElement("div"), { position: "absolute", inset: "0", display: "grid", placeContent: "center", justifyItems: "center", gap: "14px", padding: "24px", textAlign: "center" });
    const spin = style(document.createElement("div"), { width: "26px", height: "26px", borderRadius: "50%", border: "3px solid currentColor", borderTopColor: "transparent", opacity: ".45" });
    const text = document.createElement("div");
    text.setAttribute("role", "status"); text.textContent = "Opening the map…";
    const close = style(document.createElement("button"), { font: "inherit", height: "44px", padding: "0 20px", borderRadius: "10px", border: `1px solid ${dark ? "#3a3c41" : "#e2e4e8"}`, background: "none", color: "inherit", cursor: "pointer" });
    close.type = "button"; close.textContent = "Cancel";
    wait.append(spin, text, close); panel.append(wait); dialog.append(panel); document.body.append(dialog);
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) spin.animate?.([{ transform: "rotate(0)" }, { transform: "rotate(360deg)" }], { duration: 900, iterations: Infinity });

    // The whole screen on a phone, a panel otherwise. With a keyboard up, only what's left above it.
    const fit = () => {
      const v = window.visualViewport, w = v?.width ?? innerWidth, h = v?.height ?? innerHeight, top = v?.offsetTop ?? 0;
      const small = w < 700 || h < 480;
      const W = small ? w : Math.min(820, w - 48), H = small ? h : Math.min(680, h - 48);
      style(panel, { width: `${W}px`, height: `${H}px`, left: `${(w - W) / 2}px`, top: `${top + (h - H) / 2}px`, borderRadius: small ? "0" : "14px" });
    };
    fit();

    let frame = null, origin = null, over = false, slow = 0;
    const problem = (message) => { spin.remove(); clearTimeout(slow); frame?.remove(); frame = null; wait.style.visibility = ""; text.textContent = message; close.textContent = "Close"; close.focus(); };

    // The phone's (or browser's) Back closes the picker, not the page behind it.
    let pushed = false;
    const popped = () => { pushed = false; finish(null); };
    try { history.pushState({ ...(history.state && typeof history.state === "object" ? history.state : {}), skyLocation: id }, ""); pushed = true; } catch { /* a page that can't */ }

    const finish = (answer) => {
      if (over) return;
      over = true;
      clearTimeout(slow);
      removeEventListener("message", heard); removeEventListener("popstate", popped); removeEventListener("resize", fit);
      window.visualViewport?.removeEventListener("resize", fit); window.visualViewport?.removeEventListener("scroll", fit);
      dialog.close(); dialog.remove(); root.style.overflow = before.overflow;
      before.focus?.focus?.({ preventScroll: true });
      if (!pushed) return resolve(answer);
      // Answer once our history entry is gone, so an app that navigates next isn't sent back by it.
      const go = () => { clearTimeout(t); removeEventListener("popstate", go); resolve(answer); };
      const t = setTimeout(go, 400);
      addEventListener("popstate", go);
      history.back();
    };
    const heard = (e) => {
      // Only our iframe, on the platform's address, about this pick.
      const d = e.data;
      if (!frame || e.source !== frame.contentWindow || e.origin !== origin || d?.type !== TYPE) return;
      if (d.event === "ready") {
        clearTimeout(slow);
        frame.contentWindow.postMessage({ type: TYPE, event: "open", id, address: address ? String(address) : "", lat, lng, color, dark }, origin);
        wait.style.visibility = "hidden"; frame.style.visibility = "visible"; frame.focus();
      } else if (d.event === "failed") problem(String(d.message || "The map isn't available right now. Please try again."));
      else if (d.id !== id) return;
      else if (d.event === "canceled") finish(null);
      else if (d.event === "confirmed" && Number.isFinite(d.lat) && Number.isFinite(d.lng) && Math.abs(d.lat) <= 90 && Math.abs(d.lng) <= 180) finish({ lat: d.lat, lng: d.lng, address: typeof d.address === "string" ? d.address.trim().slice(0, 300) : "" });
    };

    addEventListener("message", heard); addEventListener("popstate", popped); addEventListener("resize", fit);
    window.visualViewport?.addEventListener("resize", fit); window.visualViewport?.addEventListener("scroll", fit);
    close.addEventListener("click", () => finish(null));
    dialog.addEventListener("cancel", (e) => { e.preventDefault(); finish(null); });
    // Escape is the picker's here: the app's own pop-up underneath stays open.
    dialog.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Escape") { e.preventDefault(); finish(null); } });
    for (const t of ["mousedown", "touchstart", "pointerdown", "click"]) dialog.addEventListener(t, (e) => e.stopPropagation());
    root.style.overflow = "hidden";
    dialog.showModal();

    Promise.resolve().then(() => getTicket(ticket)).then((t) => {
      if (over) return;
      const url = new URL(t.url);
      origin = url.origin;
      frame = style(document.createElement("iframe"), { position: "absolute", inset: "0", width: "100%", height: "100%", border: "0", visibility: "hidden", colorScheme: "normal" });
      frame.title = label; frame.allow = "geolocation"; frame.src = url.toString();
      panel.append(frame);
      slow = setTimeout(() => problem("The map is taking too long to open. Check your connection and try again."), 25_000);
    }).catch((e) => { if (!over) problem(e?.message || "The map isn't available right now. Please try again."); });
  });
}

/**
 * A small map of a point the app saved, or of many (`points`), filling `el` (give it a size). Free, so it may load with the page; it loads when
 * it's about to be seen. Returns a function that takes it away. onPick(id): a
 * pin was clicked. onError: it couldn't be shown, so hide the space for it.
 */
export function showLocation(el, { ticket = "/api/location/view", lat, lng, points, color, label = "Map", onPick, onError } = {}) {
  const at = points ? { points: points.map((p) => ({ id: p.id, lat: num(p.lat), lng: num(p.lng), color: p.color, label: p.label })), pick: !!onPick } : { lat: num(lat), lng: num(lng) };
  let frame = null, origin = null, over = false, slow = 0, seen = null;
  const remove = () => { over = true; clearTimeout(slow); seen?.disconnect(); removeEventListener("message", heard); frame?.remove(); frame = null; };
  const failed = (message) => { if (over) return; remove(); onError?.(new Error(message)); };
  const heard = (e) => {
    if (!frame || e.source !== frame.contentWindow || e.origin !== origin || e.data?.type !== TYPE) return;
    if (e.data.event === "ready") { clearTimeout(slow); frame.contentWindow.postMessage({ type: TYPE, event: "show", ...at, color }, origin); }
    else if (e.data.event === "picked" && points?.some((p) => p.id === e.data.id)) onPick?.(e.data.id);
  };
  const load = async () => {
    seen?.disconnect(); seen = null;
    try {
      const t = await getTicket(ticket, "GET");
      if (over) return;
      const url = new URL(t.url);
      origin = url.origin;
      addEventListener("message", heard);
      frame = style(document.createElement("iframe"), { display: "block", width: "100%", height: "100%", border: "0", colorScheme: "normal" });
      frame.title = label; frame.allow = "fullscreen"; frame.src = url.toString();
      slow = setTimeout(() => failed("The map is taking too long to open."), 25_000);
      el.append(frame);
    } catch (e) { failed(e?.message || "The map isn't available right now."); }
  };
  if (typeof IntersectionObserver === "function") {
    seen = new IntersectionObserver((es) => { if (es.some((x) => x.isIntersecting)) load(); }, { rootMargin: "200px" });
    seen.observe(el);
  } else load();
  return remove;
}

/**
 * A link that opens directions to a point in the person's maps app (or the website): no key, nothing charged.
 * app: "google" (default) or "apple".
 */
export function directionsUrl({ lat, lng }, { app = "google" } = {}) {
  const at = encodeURIComponent(`${Number(lat)},${Number(lng)}`);
  return app === "apple" ? `https://maps.apple.com/?daddr=${at}` : `https://www.google.com/maps/dir/?api=1&destination=${at}`;
}
