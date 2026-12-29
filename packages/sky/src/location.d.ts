/** @sleeksky/sky/location: ask a person for a place on a map (browser code, not the Worker). */

export interface PickLocationOptions {
  /** The app's route that answers with locationTicket(env, req) (POSTed to), or a function that gets one. Default "/api/location". */
  ticket?: string | (() => Promise<{ url: string }>);
  /** Where the map opens, and what the search box starts with. */
  address?: string | null;
  /** The point saved before, shown with its pin. */
  lat?: number | null;
  lng?: number | null;
  /** The app's accent, as a CSS color, for the pin and the button. */
  color?: string;
  /** Dark colors. Default: the page's own color-scheme. */
  dark?: boolean;
  /** What screen readers call the pop-up. Default "Choose a location". */
  label?: string;
}
/** Open the picker: the point the person placed (5 decimals), or null when they closed it. Never rejects for a problem it showed them. */
export function pickLocation(options?: PickLocationOptions): Promise<{ lat: number; lng: number } | null>;
/** A link to directions in the person's maps app. No key, nothing charged. */
export function directionsUrl(point: { lat: number; lng: number }, options?: { app?: "google" | "apple" }): string;
