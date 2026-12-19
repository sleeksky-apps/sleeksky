// @sleeksky/sky/shell: talk to the SleekSky mobile app from an app's pages (browser code, not the Worker).
//
// A thin, generic channel over window.SleekShell, which the app injects into every page: call(name, args) sends a
// request, on(event, fn) listens. New features in the app are new names, not new versions of this package; has(name)
// says whether this build of the app supports one. Outside the app call() rejects with code "unavailable" and on() is a
// no-op. The names the app understands are listed in its spec and in the package README ("The mobile app").

const bridge = () => (typeof window !== "undefined" && window.SleekShell && window.SleekShell.isShell ? window.SleekShell : null);

/** True inside the SleekSky mobile app. */
export const isShell = () => !!bridge();

/** "ios" | "android" inside the app, else null. */
export const platform = () => bridge()?.platform ?? null;

/** Whether this build of the app understands call(name). */
export const has = (name) => !!bridge()?.features?.includes(name);

/**
 * Ask the app to do something. Blobs and Files in args.data / args.files are sent for you. Resolves with the app's
 * answer; rejects with err.code "unavailable" outside the app, "unsupported" when this build doesn't know the name.
 */
export function call(name, args) {
  const b = bridge();
  if (!b?.call) return Promise.reject(Object.assign(new Error("SleekShell: unavailable"), { code: "unavailable" }));
  return b.call(name, args);
}

/**
 * Listen for an event from the app ("back", "navigate", ...). Return true from fn to mark it handled (the app then
 * does nothing more). Returns a function that stops listening.
 */
export function on(event, fn) {
  const b = bridge();
  if (b?.on) return b.on(event, fn);
  if (typeof window === "undefined") return () => {};
  const l = (e) => { const d = e.detail || {}; if (d.type === event && fn(d) === true && e.cancelable) e.preventDefault(); };
  window.addEventListener("sleekshell", l);
  return () => window.removeEventListener("sleekshell", l);
}

// ---- 0.24 helpers, kept for compatibility: each is one call(). Prefer call()/on() in new code. ----
const quiet = (p) => p.catch(() => undefined);
/** @deprecated call("ready") */
export const ready = () => { void quiet(call("ready")); };
/** @deprecated call("share", o) */
export const share = (o) => call("share", o).then(() => "shared", () => "unavailable");
/** @deprecated call("saveFile", o) */
export const saveFile = (o) => quiet(call("saveFile", o));
/** @deprecated call("theme", o) */
export const setTheme = (o) => { void quiet(call("theme", o)); };
/** @deprecated on("back", fn) */
export const onBack = (fn) => on("back", () => fn() === true);
/** @deprecated on("navigate", d => fn(d.url)) */
export const onNavigate = (fn) => on("navigate", (d) => fn(d.url) === true);
/** @deprecated call("openApp", { id, path }) */
export const openApp = (id, path) => { void quiet(call("openApp", { id: String(id), path })); };
/** @deprecated call("setBadge", { count }) */
export const setBadge = (count) => { void quiet(call("setBadge", { count })); };
/** @deprecated call("haptic", { style }) */
export const haptic = (style = "light") => { void quiet(call("haptic", { style })); };
/** @deprecated call("getPushToken") */
export const getPushToken = () => call("getPushToken").then((v) => v ?? null, () => null);
