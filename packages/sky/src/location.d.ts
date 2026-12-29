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
/** Open the picker: the point the person placed (5 decimals) and, in 0.29+, the address in the search box as they confirmed (the one you passed, or one they chose or typed; "" when empty). Null when they closed it. Never rejects for a problem it showed them. */
export function pickLocation(options?: PickLocationOptions): Promise<{ lat: number; lng: number; address: string } | null>;
export interface MapPoint {
  id: string;
  lat: number;
  lng: number;
  color?: string;
  /** Its name, shown on hover or focus when pins can be clicked, and read by screen readers. */
  label?: string;
}
export interface ShowLocationOptions {
  /** The point, or `points` for many. */
  lat?: number;
  lng?: number;
  /** Many pins on one map, which fits them all (up to 500). */
  points?: MapPoint[];
  /** A pin of `points` was clicked. */
  onPick?: (id: string) => void;
  /** The app's route that answers with locationTicket(env, req, { view: true }) (a GET), or a function that gets one. Default "/api/location/view". */
  ticket?: string | (() => Promise<{ url: string }>);
  /** The pin's color, as a CSS color. Default red. */
  color?: string;
  /** What screen readers call the map. Default "Map". */
  label?: string;
  /** The map couldn't be shown: hide the space for it. */
  onError?: (e: Error) => void;
}
/** A small map of a saved point, or of many, filling `el` (0.29+). Free. Returns a function that takes it away. */
export function showLocation(el: HTMLElement, options: ShowLocationOptions): () => void;
/** A link to directions in the person's maps app. No key, nothing charged. */
export function directionsUrl(point: { lat: number; lng: number }, options?: { app?: "google" | "apple" }): string;
