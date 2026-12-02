import type { WorkerEntrypoint } from "cloudflare:workers";

export interface SkyKeys {
  openrouter?: string | null;
  /** { login, password }, or the base64 of "login:password". */
  dataforseo?: { login: string; password: string } | string | null;
}

export interface SkyOptions {
  /** The app's own service keys (default: env OPENROUTER_API_KEY, DATAFORSEO_LOGIN, DATAFORSEO_PASSWORD). */
  keys?: (env: any) => SkyKeys | Promise<SkyKeys>;
  /**
   * Send an email (default: Resend with RESEND_API_KEY and MAIL_FROM; logged with DEV_SIGNIN=1). `to` is an array for
   * the app's own mail. `kind` and `from` are set for it: conversational mail has `from` (<from>@MAIL_CONVERSATION_DOMAIN)
   * and threading `headers`; without `from`, send from your default address.
   */
  mail?: (env: any, msg: {
    to: string | string[]; subject: string; text: string; html?: string; replyTo?: string; fromName?: string; local?: boolean;
    kind?: "transactional" | "conversational"; from?: string; headers?: Record<string, string>;
  }) => Promise<void>;
  /** The app's name in init and emails (default: env.APP_NAME). */
  name?: string;
  /** sleeksky.json's sky.users: which calls need a person, and which tokens they take (docs/sky-users.md). */
  users?: Record<string, { mode?: "none" | "optional" | "required"; tokens?: ("session" | "mcp" | "job")[] }>;
  /** The app's analytics_engine binding names, for analytics/sql (or SKY_DATASETS: {"BINDING":"dataset"}). */
  analytics?: string[];
  /** { BINDING: "dataset" } for analytics/sql (SKY_DATASETS, when set, wins). */
  datasets?: (env: any) => Record<string, string> | Promise<Record<string, string>>;
  /** sleeksky.json's `connections`: the scopes a connect may ask for (default: any known scope). */
  connections?: Partial<Record<"google" | "microsoft", { scopes: string[] }>>;
  /** The app's own OAuth clients for connections (default: env GOOGLE_CLIENT_ID/_SECRET, MICROSOFT_CLIENT_ID/_SECRET). */
  oauth?: (env: any) => SkyOAuth | Promise<SkyOAuth>;
  /** The D1 database that keeps connections, in a sky_connections table (default: env.DB). */
  db?: (env: any) => any;
  /**
   * An agent app's (mcp_client) apps here, for /api/app/agent/* (default: env SKY_AGENT_APPS, the same list as JSON).
   * url is the app's own address (its withSky serves <url>/_mcp); secret is its SKY_SECRET, needed unless both run
   * with development sign-in.
   */
  agentApps?: (env: any) => AgentAppSpec[] | Promise<AgentAppSpec[]>;
}

export interface AgentAppSpec {
  id: string; name?: string; url: string; product?: string; color?: string; icon?: string;
  role?: "owner" | "staff" | "member"; secret?: string;
}

export interface SkyOAuth {
  google?: { id: string; secret: string } | null;
  microsoft?: { id: string; secret: string } | null;
}

/** The SKY binding's stand-in: bind SKY to this Worker's own "Sky" entrypoint when running on its own. */
export const Sky: typeof WorkerEntrypoint;
export function createSky(options?: SkyOptions): typeof WorkerEntrypoint;

export interface Schedule { every: string; path: string }
/** A sleeksky.json secret; `random` ones are made from SKY_SECRET when env doesn't set them. */
export interface Secret { name: string; kind: string }
type Handler = { fetch(req: Request, env: any, ctx: ExecutionContext): Response | Promise<Response>; [k: string]: any };

/** Wrap the app's default export: sign-in page, /_sky/* refused from outside, schedules from a cron, random secrets. No-op on the platform. */
/** sleeksky.json's `mcp`: with it, withSky plays the platform's MCP OAuth for /_mcp (and mcp.api) off the platform. */
export interface McpSpec { consent?: string[]; api?: string }
/**
 * r2 and package: sleeksky.json's resources.r2 and id. Off the platform, each binding with a shared scope (account,
 * package, user) is a local R2 bucket in wrangler.jsonc, which withSky wraps with the platform's rules.
 */
export function withSky<T extends Handler>(app: T, options?: { schedules?: Schedule[]; secrets?: Secret[]; name?: string; mcp?: McpSpec; r2?: { binding: string; scope?: string; access?: string }[]; package?: string }): ExportedHandler<any>;
