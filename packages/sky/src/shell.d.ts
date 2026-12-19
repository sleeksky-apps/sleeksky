/** @sleeksky/sky/shell: a generic channel to the SleekSky mobile app from an app's pages. */

export interface ShellError extends Error { code: "unavailable" | "unsupported" | string }

/** True inside the SleekSky mobile app. */
export function isShell(): boolean;
/** "ios" | "android" inside the app, else null. */
export function platform(): "ios" | "android" | null;
/** Whether this build of the app understands call(name). */
export function has(name: string): boolean;
/** Ask the app to do something; rejects with a ShellError ("unavailable" outside the app, "unsupported"). */
export function call<T = unknown>(name: string, args?: Record<string, unknown>): Promise<T>;
/** Listen for an app event ("back", "navigate", ...); return true to mark it handled. Returns an unsubscribe fn. */
export function on(event: string, fn: (detail: { type: string; [k: string]: unknown }) => boolean | void): () => void;

/** @deprecated call("ready") */ export function ready(): void;
/** @deprecated call("share", o) */ export function share(o: { title?: string; text?: string; url?: string; files?: unknown[] }): Promise<"shared" | "unavailable">;
/** @deprecated call("saveFile", o) */ export function saveFile(o: { name?: string; type?: string; data?: Blob | string; url?: string }): Promise<void>;
/** @deprecated call("theme", o) */ export function setTheme(o: { color: string; dark?: boolean }): void;
/** @deprecated on("back", fn) */ export function onBack(fn: () => boolean | void): () => void;
/** @deprecated on("navigate", fn) */ export function onNavigate(fn: (url: string) => boolean | void): () => void;
/** @deprecated call("openApp", { id, path }) */ export function openApp(id: string, path?: string): void;
/** @deprecated call("setBadge", { count }) */ export function setBadge(count: number): void;
/** @deprecated call("haptic", { style }) */ export function haptic(style?: string): void;
/** @deprecated call("getPushToken") */ export function getPushToken(): Promise<{ token: string; platform: "ios" | "android" } | null>;
