/** @sleeksky/sky/shell: calls into the SleekSky mobile app from an app's pages; browser fallbacks everywhere else. */

export type Haptic = "light" | "medium" | "heavy" | "success" | "warning" | "error" | "selection";
export type ShellFile = File | Blob | { name: string; type?: string; data: Blob | string };

/** True inside the SleekSky mobile app. */
export function isShell(): boolean;
/** "ios" | "android" inside the app, else null. */
export function platform(): "ios" | "android" | null;
/** The first screen has rendered: lift the app's loading screen now. */
export function ready(): void;
/** The native share sheet; in a browser navigator.share, else the URL or text is copied. */
export function share(o: { title?: string; text?: string; url?: string; files?: ShellFile[] }): Promise<"shared" | "copied" | "unavailable">;
/** View, save or share a file: natively in the app, a download in a browser. data is a Blob or base64. */
export function saveFile(o: { name?: string; type?: string; data?: Blob | string; url?: string }): Promise<void>;
/** Status bar and handle colour; dark: light text on it. Overrides <meta name="theme-color">. */
export function setTheme(o: { color: string; dark?: boolean }): void;
/** Android Back, before history: return true when you used it. Returns an unsubscribe function. */
export function onBack(handler: () => boolean | void): () => void;
/** The app is about to load url here: return true to route to it yourself. Returns an unsubscribe function. */
export function onNavigate(handler: (url: string) => boolean | void): () => void;
/** Switch to another app of the account. */
export function openApp(id: string, path?: string): void;
/** This app's count on its card in the app switcher (0 clears). */
export function setBadge(count: number): void;
/** A tap of feedback. */
export function haptic(style?: Haptic): void;
/** The device's push token, or null when refused or outside the app. */
export function getPushToken(): Promise<{ token: string; platform: "ios" | "android" } | null>;
