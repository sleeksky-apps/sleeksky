// @sleeksky/sky/shell: the SleekSky mobile app, for an app's pages (browser code, not the Worker).
//
// In the SleekSky app for iOS and Android every page gets `window.SleekShell` (shared/bridge.js in sky-mobile). These
// wrappers call it there and fall back to the browser's own behaviour everywhere else, so pages can call them
// unconditionally. Without any of this, the shell already lifts its loading screen once the page settles, sends Back
// to open dialogs first, opens <a download> and blob: links natively and reads the theme from <meta name="theme-color">;
// these calls make each of those exact.

const bridge = () => (typeof window !== "undefined" && window.SleekShell && window.SleekShell.isShell ? window.SleekShell : null);

/** True inside the SleekSky mobile app. */
export const isShell = () => !!bridge();

/** 'ios' | 'android' inside the app, else null. */
export const platform = () => bridge()?.platform ?? null;

/** The first screen has rendered: the app lifts its loading screen now. Call it once, after the first real render. */
export function ready() {
  bridge()?.ready?.();
}

/**
 * The native share sheet. files: File/Blob objects, or { name, type, data: Blob | base64 string }.
 * In a browser: navigator.share when it can share this, else the URL (or text) is copied to the clipboard.
 * Resolves to "shared" | "copied" | "unavailable".
 */
export async function share({ title, text, url, files } = {}) {
  const b = bridge();
  if (b?.share) { await b.share({ title, text, url, files }); return "shared"; }
  if (typeof navigator === "undefined") return "unavailable";
  const asFiles = files?.length ? await Promise.all(files.map(toFile)) : undefined;
  const data = { title, text, url, ...(asFiles ? { files: asFiles } : {}) };
  if (navigator.share && (!navigator.canShare || navigator.canShare(data))) {
    try { await navigator.share(data); return "shared"; } catch (e) { if (e?.name === "AbortError") return "shared"; }
  }
  const copy = url || text;
  if (copy && navigator.clipboard) { await navigator.clipboard.writeText(copy); return "copied"; }
  return "unavailable";
}

/**
 * Open a file so the person can view, save or share it: the app shows it natively (Quick Look on iOS, a viewer or the
 * share sheet on Android); a browser downloads it. Give data (Blob or base64) or a url on your app.
 */
export async function saveFile({ name, type, data, url } = {}) {
  const b = bridge();
  if (b?.saveFile) return b.saveFile({ name, type, data, url });
  if (typeof document === "undefined") return;
  const href = url ?? URL.createObjectURL(typeof data === "string" ? base64ToBlob(data, type) : data);
  const a = Object.assign(document.createElement("a"), { href, download: name || "" });
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (!url) setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

/** The status bar and the app's handle follow this colour; dark: light text on it. Overrides theme-color. */
export function setTheme({ color, dark = false } = {}) {
  bridge()?.setTheme?.({ color, dark });
}

/**
 * Android's Back button, before the app goes back in history: return true when you used it (closed a panel, a menu,
 * a step), and the app does nothing more. Returns a function that removes the handler. No-op elsewhere.
 */
export function onBack(handler) {
  if (typeof window === "undefined") return () => {};
  const listener = (e) => { if (e.detail?.type === "back" && handler() === true) e.preventDefault(); };
  window.addEventListener("sleekshell", listener);
  return () => window.removeEventListener("sleekshell", listener);
}

/**
 * The app is about to load url in this page (a link from another app, a notification): return true to route to it
 * yourself (an SPA) instead of a full page load. Returns a function that removes the handler.
 */
export function onNavigate(handler) {
  if (typeof window === "undefined") return () => {};
  const listener = (e) => { if (e.detail?.type === "navigate" && handler(e.detail.url) === true) e.preventDefault(); };
  window.addEventListener("sleekshell", listener);
  return () => window.removeEventListener("sleekshell", listener);
}

/** Switch to another app of the account (opens it if needed). No-op outside the app. */
export function openApp(id, path) {
  bridge()?.openApp?.(String(id), path);
}

/** This app's count on its card in the app switcher (0 clears). */
export function setBadge(count) {
  bridge()?.setBadge?.(count);
}

/** A tap of feedback. */
export function haptic(style = "light") {
  bridge()?.haptic?.(style);
}

/** The device's push token, after asking the person for permission; null when refused or outside the app. */
export async function getPushToken() {
  return (await bridge()?.getPushToken?.()) ?? null;
}

async function toFile(f) {
  if (typeof File !== "undefined" && f instanceof File) return f;
  const blob = typeof f.data === "string" ? base64ToBlob(f.data, f.type) : (f.data ?? f);
  return new File([blob], f.name || blob.name || "file", { type: f.type || blob.type });
}

function base64ToBlob(b64, type) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: type || "application/octet-stream" });
}
