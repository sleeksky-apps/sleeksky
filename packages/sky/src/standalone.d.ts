import { WorkerEntrypoint } from "cloudflare:workers";

export interface SkyKeys {
  openrouter?: string | null;
  /** { login, password }, or the base64 of "login:password". */
  dataforseo?: { login: string; password: string } | string | null;
  /** A Google Maps key for the location picker. */
  maps?: string | null;
}

export interface SkyOptions {
  /** The app's own service keys (default: env OPENROUTER_API_KEY, DATAFORSEO_LOGIN, DATAFORSEO_PASSWORD, GOOGLE_MAPS_KEY). */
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

/**
 * The platform's vector storage (resources.vectorize) when running on its own: brute-force cosine search over a
 * sky_vectors table in env.DB. Bind it in wrangler.jsonc:
 * "services": [{ "binding": "VECTORS", "service": "<this worker's name>", "entrypoint": "Vectors", "props": { "binding": "VECTORS", "dimensions": 512 } }]
 * (props optional: binding defaults to "VECTORS", dimensions to the first vector stored). Use via vectors(env.VECTORS).
 */
export class Vectors extends WorkerEntrypoint {
  upsert(items: import("./vectors").VectorItem[]): Promise<{ count: number }>;
  query(values: number[] | Float32Array | Float64Array, opts?: import("./vectors").VectorQueryOptions): Promise<{ matches: import("./vectors").VectorMatch[] }>;
  deleteByIds(ids: string[]): Promise<{ count: number }>;
  count(): Promise<number>;
  clear(): Promise<{ done: boolean; count: number }>;
}

/**
 * The platform's `github` binding in local development; repositories are shared in the local console's Repositories
 * tab and read from GitHub (GITHUB_TOKEN in .dev.vars for private ones). Bind it in wrangler.jsonc:
 * "services": [{ "binding": "GITHUB", "service": "<this worker's name>", "entrypoint": "Github" }]
 */
export class Github extends WorkerEntrypoint implements GithubBinding {
  status: GithubBinding["status"]; repos: GithubBinding["repos"]; link: GithubBinding["link"]; connectUrl: GithubBinding["connectUrl"];
  unlink: GithubBinding["unlink"]; head: GithubBinding["head"]; archive: GithubBinding["archive"];
}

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
/** A person the platform tells the app about (POST /_sky/users). role is the platform role; the app maps it to its own. */
export interface SkyUserUpsert {
  email: string; name: string; platform_user_id: string | null; role: "owner" | "admin" | "staff" | "member";
  /** Their place on the account's team: null = not on it; undefined = an older platform (use role). Apply it with applyTeam. */
  team?: Team | null;
  /** Why: "provision" (app set up), "agent" (before an agent call), "release", "resync", "dev". */
  reason: string | null;
}
export interface SkyUsersHandler {
  /** Add or update the person; idempotent. Return { ok: false, error } to refuse. Needs sleeksky.json "users_endpoint": true. */
  upsert(env: any, user: SkyUserUpsert): { ok: boolean; error?: string } | void | Promise<{ ok: boolean; error?: string } | void>;
  /** They left the account's team, or lost this app's access: drop roles that came from the team (applyTeam with null). */
  teamLeft?(env: any, user: SkyUserLeft): { ok: boolean; error?: string } | void | Promise<{ ok: boolean; error?: string } | void>;
  /** The account blocked them: end their sessions in the app. Their record and content stay. */
  remove?(env: any, user: SkyUserLeft): { ok: boolean; error?: string } | void | Promise<{ ok: boolean; error?: string } | void>;
}
export interface SkyUserLeft { platform_user_id: string; email: string | null; reason: string | null }
/** sleeksky.json's `email`: with a conversational endpoint, the local console delivers mail to it. */
export interface EmailSpec { transactional?: boolean; conversational?: { endpoint: string } }
/** sleeksky.json's `phone`: with an endpoint, the local console delivers texts and call events to it. */
export interface PhoneSpec { sms?: boolean; voice?: boolean; endpoint?: string; [k: string]: unknown }
/**
 * Wrap the app's default export. Locally (DEV_SIGNIN=1 or SKY_LOCAL=1) it also serves the local console at
 * /_sky/local: pass email and phone (sleeksky.json's) so it can send the app mail, texts and call events.
 */
export function withSky<T extends Handler>(app: T, options?: { schedules?: Schedule[]; secrets?: Secret[]; name?: string; mcp?: McpSpec; r2?: { binding: string; scope?: string; access?: string }[]; package?: string; users?: SkyUsersHandler; roles?: Roles; email?: EmailSpec | null; phone?: PhoneSpec | null; payments?: import("./index").PaymentsHandler; github?: import("./index").GithubHandler }): ExportedHandler<any>;
export { applyTeam, mayChangeRole, rolesAnswer, startingRole, teamValue } from "./index";
import type { GithubBinding, Team, Roles } from "./index";
export { signSkyCall, verifySkyCall, SIGNATURE_HEADER } from "./index";
/** The key platform calls are signed with: env.SKY_CALL_KEY, or off the platform one derived from SKY_SECRET. */
export function skyCallKey(env: any, local?: boolean): Promise<string | null>;
/** Call an app's POST /_sky/users as the platform does (local development, tests). */
export function callSkyUsers(appUrl: string, key: string, user: { email: string; name?: string; role?: "owner" | "admin" | "staff" | "member"; platform_user_id?: string }, opts?: { reason?: string; op?: "upsert" | "team_left" | "remove"; team?: Team | null; fetch?: typeof fetch }): Promise<Response>;
