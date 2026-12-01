export interface SkyEnv {
  /** The platform's Gateway on the platform; the app's own `Sky` entrypoint when it runs on its own. */
  SKY?: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
}

export interface SkyInfo {
  app: { id: string; name: string; subdomain: string | null; product: string | null; account: string | null };
  /** Services the app can use right now, e.g. "ai", "dataforseo". */
  services: string[];
  allowance: { total: number; spent: number; left: number } | null;
  storage: "ok" | "warn" | "over";
  ttl: number;
  /** What the platform runs for the app ("domains", "edge_cache", "billing"); [] when running on its own. */
  managed?: string[];
  /** The release this instance runs and what an update would bring; absent on platforms that don't say yet. */
  release?: SkyRelease;
}

export interface SkyRelease {
  /** The version this instance runs (null while it's first being set up). */
  version: string | null;
  /** When it moved to that version (ms). */
  since: number | null;
  /** How it gets updates: "auto" (in waves), "early", "manual" (the owner installs them) or "pinned". */
  channel: "auto" | "early" | "manual" | "pinned" | (string & {});
  /** The owner paused updates for this app. */
  paused: boolean;
  /** The newest approved release (= version when up to date). */
  latest: string | null;
  /** Approved releases newer than this one, oldest first. Empty: up to date. */
  pending: { version: string; notes: string; security: boolean; at: number }[];
  /** For "manual": when the platform installs the latest anyway (a security fix or too far behind), else null. */
  forced_at: number | null;
}

/** Who signed in: the answer to POST /auth/token. */
export interface SkyWho {
  email: string;
  name: string | null;
  /** An owner of the account that holds the app. */
  owner: boolean;
  /** Platform staff, signing in for support. */
  staff: boolean;
}

export class SkyError extends Error {
  status: number;
  data: Record<string, unknown>;
  constructor(message: string, status?: number, data?: Record<string, unknown>);
}

export function sky<T = any>(env: SkyEnv, path: string, init?: { method?: string; body?: unknown; timeout?: number }): Promise<T>;
export function skyInfo(env: SkyEnv): Promise<SkyInfo | null>;
export function skyHas(env: SkyEnv, service: string): Promise<boolean>;
export function skyManages(env: SkyEnv, what: "domains" | "edge_cache" | "billing" | (string & {})): Promise<boolean>;
export function skyRelease(env: SkyEnv): Promise<SkyRelease | null>;
export function forgetSkyInfo(): void;

export type SkyProvider = "google" | "microsoft";
export interface SkyConnection {
  id: string; provider: SkyProvider; email: string; name: string | null; scopes: string[];
  status: "active" | "revoked"; error: string | null; createdAt: number; updatedAt: number; usedAt: number | null;
}
export interface SkyAccessToken { access_token: string; token_type: "Bearer"; expires_at: number; provider: SkyProvider; email: string; scopes: string[] }
export const connections: {
  start(env: SkyEnv, body: { provider: SkyProvider; redirect: string; state?: string; scopes?: string[]; login_hint?: string }): Promise<{ url: string; expiresAt: number }>;
  list(env: SkyEnv): Promise<SkyConnection[]>;
  get(env: SkyEnv, id: string): Promise<SkyConnection>;
  token(env: SkyEnv, id: string): Promise<SkyAccessToken>;
  remove(env: SkyEnv, id: string): Promise<{ ok: true }>;
};
