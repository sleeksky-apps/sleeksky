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
export function forgetSkyInfo(): void;
