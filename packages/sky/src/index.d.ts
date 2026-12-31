export interface SkyEnv {
  /** The platform's Gateway on the platform; the app's own `Sky` entrypoint when it runs on its own. */
  SKY?: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
}

export interface SkyInfo {
  /** account_name: the account this app belongs to, to show whose it is (missing on an older platform). */
  app: { id: string; name: string; subdomain: string | null; product: string | null; account: string | null; account_name?: string | null };
  /** Services the app can use right now, e.g. "ai", "dataforseo". */
  services: string[];
  allowance: { total: number; spent: number; left: number } | null;
  storage: "ok" | "warn" | "over";
  /**
   * Where coworkers are added: the console's Team page with this app picked (add `&add=<email>` to fill in the form).
   * Only account owners and admins can add to the team; an app adds only its own users (customers, guests). null off the platform.
   */
  console?: { team: string } | null;
  ttl: number;
  /** What the platform runs for the app ("domains", "edge_cache", "billing"); [] when running on its own. */
  managed?: string[];
  /** The release this instance runs and what an update would bring; absent on platforms that don't say yet. */
  release?: SkyRelease;
  /** Each SKY interface's mode and the token kinds it takes (docs/sky-users.md). */
  users?: Record<string, { mode: "none" | "optional" | "required"; tokens: SkyTokenKind[] }>;
  /** The current public key (Ed25519, raw, base64url) that checks user tokens. */
  user_token_key?: string;
  /** Every public key the platform trusts for user tokens, by the master key id a token names in its header (kid). */
  user_token_keys?: { kid: string; key: string }[];
}

export type SkyTokenKind = "session" | "mcp" | "job";
/** Who a request is for: its session cookie, or the user token on an MCP call or a job. */
export interface SkyUser {
  userId: number; email: string; name: string;
  /** owner: a member of the app's account; staff: SleekSky support; member: anyone else the app lets in. */
  role: "owner" | "staff" | "member";
  /** One of the people of the app's package (its developers). */
  dev: boolean;
  kind: SkyTokenKind;
  /** What started an mcp or job token: "mcp:<client>", "agent:<app>" or "session". */
  via: string | null;
  /** A job token's label. */
  purpose: string | null;
  grant: string | null;
  expiresAt: number;
}
/** A request (its session cookie or MCP token) or a token string: the person a SKY call is made as. */
export type SkyAs = Request | string | null | undefined;

export interface SkyRelease {
  /** The version this instance runs (null while it's first being set up). */
  version: string | null;
  /** How to show `version`: "<version>-dev" or "<version>-stg" before it reaches GA. Compare and install by `version`. */
  label?: string | null;
  /** When it moved to that version (ms). */
  since: number | null;
  /** How it gets updates: "auto" (in waves), "early", "manual" (the owner installs them) or "pinned". */
  channel: "auto" | "early" | "manual" | "pinned" | (string & {});
  /** The owner paused updates for this app. */
  paused: boolean;
  /** The newest approved release (= version when up to date). */
  latest: string | null;
  /** How to show `latest` ("-dev" / "-stg" before it reaches GA); null when up to date. */
  latest_label?: string | null;
  /** Approved releases newer than this one, oldest first. Empty: up to date. */
  pending: { version: string; label?: string; channel?: "dev" | "stg" | "ga"; /** @deprecated true for dev and stg: use `channel`. */ beta?: boolean; notes: string; security: boolean; at: number }[];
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
  /** The person's id on the platform (null off the platform). */
  platform_user_id?: string | null;
  /** Their place on the account's team: null for the app's own users; undefined from an older platform. */
  team?: Team | null;
  /** The person's session: keep it as the sign-in cookie (skySignIn does). */
  session?: { value: string; expires_at: number };
}

/** Whether a call failed because the platform didn't answer in time or couldn't be reached: log it with console.warn, not console.error. */
export function isPlatformDown(e: unknown): boolean;

export class SkyError extends Error {
  status: number;
  data: Record<string, unknown>;
  /** user_required, user_expired, user_invalid, user_forbidden, platform_timeout (504: no answer in time), platform_unreachable (503: the call failed), or another of the platform's codes. */
  code: string | null;
  action: { signin?: boolean; reconnect?: boolean; [k: string]: unknown } | null;
  constructor(message: string, status?: number, data?: Record<string, unknown>);
}

export function sky<T = any>(env: SkyEnv, path: string, init?: { method?: string; body?: unknown; timeout?: number; as?: SkyAs }): Promise<T>;
export function skyFetch(env: SkyEnv, url: string, init?: RequestInit, opts?: { as?: SkyAs }): Promise<Response>;
export function skyUser(env: SkyEnv, req: Request): Promise<SkyUser | null>;
export function skySignIn(env: SkyEnv, req: Request): Promise<{ who: SkyWho; setCookie: string; state: string | null }>;
export function skySignOut(env: SkyEnv, req: Request): Promise<string>;
export function jobToken(env: SkyEnv, as: SkyAs, opts: { purpose: string; ttl?: string | number }): Promise<{ token: string; expires_at: number }>;
export function renewedSessionCookie(req: Request): string | null;
export function sessionCookie(value: string | null, opts?: { secure?: boolean }): string;
export function tokenOf(req: Request): string | null;
export const SESSION_COOKIE: "__sky_session";
export const TOKEN_HEADER: "x-sky-user-token";
export function skyInfo(env: SkyEnv): Promise<SkyInfo | null>;
export function skyHas(env: SkyEnv, service: string): Promise<boolean>;
export function skyManages(env: SkyEnv, what: "domains" | "edge_cache" | "billing" | (string & {})): Promise<boolean>;
export function skyRelease(env: SkyEnv): Promise<SkyRelease | null>;
export function forgetSkyInfo(): void;
/** The app's icon on its "Your apps" tile (PNG, JPEG, WebP, GIF or SVG, up to 200 KB); null: the product's icon. */
export function setAppIcon(env: SkyEnv, image: Uint8Array | ArrayBuffer | null): Promise<{ ok: true; version: string | null }>;
/** A picture of what the app holds, shown on its tile in place of the icon (PNG, JPEG or WebP, up to 2 MB); null removes it. */
export function setAppPreview(env: SkyEnv, image: Uint8Array | ArrayBuffer | null): Promise<{ ok: true; version: string | null }>;

/** Where a preference applies: the person everywhere, in this app's account, or in every app of this product. */
export type PrefScope = "global" | "account" | "product";
export type Prefs = Record<string, unknown>;
export interface PrefsOptions {
  /** The person (their request or token). Required: preferences are always someone's. */
  as: SkyAs;
  /** "sky": the platform's own preferences (theme, locale, timezone, app_names, layout). Default: this app's package's. */
  ns?: "sky";
}
/**
 * The person's preferences, kept by the platform. A write merges at the top level only: `{ a: 1, b: 2 }` set with
 * `{ b: 3 }` becomes `{ a: 1, b: 3 }`; a key's value (object or array too) is replaced whole; null removes the key.
 * Up to 64 KB per scope; keys are letters, numbers, _ and - (up to 64). Apps may set only theme, locale and timezone in ns "sky".
 */
export const prefs: {
  /** Every scope, and merged = { ...global, ...account, ...product }. A scope the app hasn't got (no account or product) is {}. */
  all<T extends Prefs = Prefs>(env: SkyEnv, opts: PrefsOptions): Promise<{ global: T; account: T; product: T; merged: T }>;
  /** One scope's preferences ({} when none). */
  get<T extends Prefs = Prefs>(env: SkyEnv, scope: PrefScope, opts: PrefsOptions): Promise<T>;
  /** Merge keys into one scope (null removes a key). Returns that scope's preferences after the write. */
  set<T extends Prefs = Prefs>(env: SkyEnv, scope: PrefScope, patch: Prefs, opts: PrefsOptions): Promise<T>;
};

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

/** Who an MCP call is for, from the platform's x-sky-* headers (null off the platform or without a token). */
export interface McpIdentity { userId: number; email: string; name: string; /** owner: a member of the app's account; staff: SleekSky support; user: anyone else the account's sign-in rule admits. */ role: "owner" | "staff" | "user"; grant: string; client: string; scopes: string[]; key: string | null }
export function mcpIdentity(req: Request, env: SkyEnv & { APP_ID?: string }): McpIdentity | null;
export interface McpConnection { id: string; client: string; resource: string; origin: string; email: string; created_at: number; last_used_at: number | null }
export const mcpConnections: {
  list(env: SkyEnv, email?: string): Promise<McpConnection[]>;
  revoke(env: SkyEnv, id: string, email?: string): Promise<boolean>;
};

/** The x-sky-signature value for a platform call: t=<unix s>,v1=<hex HMAC-SHA256(key, "<t>.<METHOD> <path>.<body>")>. */
export function signSkyCall(key: string, call: { method?: string; path: string; body?: string; now?: number }): Promise<string>;
/** Whether an x-sky-signature header is a good signature of this call, made within the last 5 minutes. */
export function verifySkyCall(key: string | null | undefined, header: string | null | undefined, call: { method?: string; path: string; body?: string; now?: number }): Promise<boolean>;
export const SIGNATURE_HEADER: "x-sky-signature";

/** A person's place on the account's team, as the platform says it (null: the app's own user). */
export interface Team { account_role: "owner" | "admin" | "member"; access: boolean; initial_role: string | null }
/** A role the app gives team members, shown in the platform's console when adding someone. top: owners and admins get it. */
export interface AppRole { id: string; name: string; description?: string; top?: boolean }
/** withSky's roles option: the list GET /_sky/roles serves, and how a platform role maps to one when none was picked. */
export interface Roles { list: AppRole[]; fromPlatform?(team: Team): string | null | undefined }
/** Checks a team value: the cleaned team, null, or what's wrong. */
export function teamValue(t: unknown): Team | null | string;
/** The list as GET /_sky/roles answers it. */
export function rolesAnswer(roles: Roles | undefined): { team_roles: { id: string; name: string; description: string; top?: true }[] };
/** The role a team member starts with: initial_role, else fromPlatform, else owner/admin → top, member → first non-top. */
export function startingRole(roles: Roles | undefined, team: Team | null): string | null;
/**
 * What to store after the platform says `team` about a person (current: { role, from_team } or null if new).
 * role null with changed: give them the app's default for its own users (or refuse them in a team-only app).
 */
export function applyTeam(roles: Roles | undefined, current: { role: string | null; from_team: boolean } | null, team: Team | null): { role: string | null; from_team: boolean; changed: boolean };
/** Whether a role change keeps the team rules (owners and admins with access keep the top role). */
export function mayChangeRole(roles: Roles | undefined, targetTeam: Team | null, role: string): { ok: true } | { ok: false; error: string };
/** The account's team members with access to this app (read-only; apps never add team members). */
export function team(env: any): Promise<{ platform_user_id: string | null; email: string; name: string; team: Team }[]>;
/** The app's allow list (access mode "invite"), called as a team member with access. */
export const signin: {
  allow(env: any, email: string, opts?: { as?: any }): Promise<{ ok: boolean; changed: boolean }>;
  disallow(env: any, email: string, opts?: { as?: any }): Promise<{ ok: boolean; changed: boolean }>;
};
/** Tell the platform the app's roles changed (it fetches GET /_sky/roles again). */
export function rolesChanged(env: any): Promise<{ ok: boolean }>;

/** One release as releaseNotes gives it. installed_at: when this app moved to it (only for the version it runs). */
export interface ReleaseNote { version: string; label: string; channel?: "dev" | "stg" | "ga"; /** @deprecated true for dev and stg: use `channel`. */ beta: boolean; security: boolean; notes: string[]; at: number; installed_at: number | null }
export interface UsageRow { cost: number; calls: number; tokensIn: number; tokensOut: number; unpriced: number }
/** What the app has cost (US dollars, as charged): this month, last month, all time; this month by feature, model and person; 30 days. */
export interface SkyUsage {
  month: number; monthCalls: number; lastMonth: number; all: number;
  byFeature: (UsageRow & { feature: string; name: string })[];
  byModel: (UsageRow & { model: string })[];
  /** user: the platform user id (the email off the platform); 0 for "the app itself". */
  byPerson: { user: number | string; name: string; email: string | null; cost: number; calls: number }[];
  daily: { day: number; cost: number }[];
}
/** A person's report of a problem or an idea: an issue for SleekSky to look at. Needs the person (as: their request). 5 a day each. */
export function reportProblem(env: SkyEnv, as: SkyAs, report: { type: "bug" | "annoyance" | "idea"; text: string; page?: string; browser?: string; /** One picture: PNG, JPEG or WebP, under 5 MB (a File or Blob, or base64). People's reports only. */ image?: Blob | ArrayBuffer | Uint8Array | { type: string; data: string }; /** The app's own assistant noticed it (merged with repeats; always needs an admin's approval). */ from?: "ai"; tool?: string }): Promise<{ ok: true; id: string }>;
export type MyReport = { id: string; /** Its short reference, like SKY-HD73H: show it, so the person can quote it. */ ref: string | null; type: "bug" | "annoyance" | "idea"; text: string; sent_at: number; state: "open" | "fixed" | "declined"; fixed_in: string | null; reason: string | null;
  /** They attached a picture: reportImage(env, as, id). */
  image: boolean;
  /** What happened so far, in plain words for them, oldest first. */
  updates: { at: number; message: string }[] };
/** The picture the person attached to one of their reports, as the platform's Response (pass it on to the browser). */
export function reportImage(env: SkyEnv, as: SkyAs, id: string): Promise<Response>;
/** The person's own reports in this app and what became of them (fixed only once this app runs the fix). */
export function myReports(env: SkyEnv, as: SkyAs): Promise<MyReport[]>;
/** An agent app reporting a problem it noticed in another of the person's apps (issue on that app, source ai). */
export function reportAppProblem(env: SkyEnv, as: SkyAs, appId: string, report: { type: "bug" | "annoyance" | "idea"; text: string; tool?: string }): Promise<{ ok: true; id: string }>;
/** A one-time link to the location picker for the person on this request (manifest `location: true`), for @sleeksky/sky/location pickLocation. SkyError 402: no balance left. view: true gets one for showLocation instead: a small map of a saved point, free. */
export function locationTicket(env: SkyEnv, req: Request, options?: { view?: boolean }): Promise<{ url: string; expires_at: number }>;
export function skyUsage(env: any, opts?: { as?: Request | string | null }): Promise<SkyUsage>;

/** One app in the switcher list. url opens it (signed in, through the platform's sign-in where it has one). */
export interface AccountApp { id: string; name: string; product: string | null; productKey: string | null; color: string | null; url: string; productIcon: string | null; productIconUrl: string | null; current: boolean }
/** The person's apps in this app's account, oldest first (a fixed order, for keyboard shortcuts). Call it as the person. */
export function myApps(env: any, as: Request | string): Promise<{ account: { id: string; name: string | null } | null; apps: AccountApp[] }>;

/** Release notes for a "What's new" page: releases up to the running version, newest first. */
export function releaseNotes(env: any, opts?: { limit?: number }): Promise<{ version: string | null; releases: ReleaseNote[] }>;

// ---------------------------------------------------------------- payments (platform binding)

/** Stripe's error, as Stripe sent it (or the platform's refusal: code sky_not_allowed, sky_charges_disabled, sky_not_connected). */
export type StripeErrorBody = { error: { type: string; code?: string; message: string; status: number; decline_code?: string; param?: string } };

/**
 * sleeksky.json `platform_bindings: [{ type: "payments", binding: "PAYMENTS" }]`: Stripe on the Stripe account the
 * owner connected in the console (Account › Payments), or test mode on the platform's test account until then.
 * Allowed: PaymentIntents, SetupIntents, Checkout Sessions, Payment Links, Customers and payment methods, Products,
 * Prices, Subscriptions, Invoices, Coupons, Promotion codes, Refunds, Tax calculations and transactions, and reading
 * Charges, Balance transactions and Disputes, on the app's own objects (metadata.sky_app, which the platform sets).
 */
export interface PaymentsBinding {
  /** One Stripe API call, e.g. stripe("POST", "/payment_intents", { amount: 1200, currency: "usd" }). Stripe's object, or { error }. */
  stripe<T = any>(method: "GET" | "POST" | "DELETE", path: string, params?: Record<string, unknown>, opts?: { idempotencyKey?: string }): Promise<T | StripeErrorBody>;
  /** For Stripe.js in the browser: Stripe(publishableKey, { stripeAccount }). */
  client(): Promise<{ publishableKey: string | null; stripeAccount: string | null; livemode: boolean }>;
  /** Where the app's Stripe stands, and the console links to connect or change it. */
  status(): Promise<PaymentsStatus>;
}
export type PaymentsStatus = {
  connected: boolean; livemode: boolean; test_mode: boolean;
  status: "not_connected" | "pending" | "restricted" | "paused" | "connected";
  charges_enabled: boolean; payouts_enabled: boolean; name: string | null; stripe_account: string | null;
  manage_url: string | null; change_url: string | null;
  /** "Connect Stripe": straight to Stripe's sign-in when the person may connect and the account has none yet, else Account › Payments. Add `&return=<a page of this app>` (https, one of its own addresses) to come back there with `?stripe=connected` or what went wrong. Null locally. */
  connect_url?: string | null;
};
/** POST /_sky/payments: withSky's payments.onEvent gets these. stripe_event: a verified Stripe event for one of the app's objects. */
export type PaymentsEvent =
  | { type: "stripe_event"; event: { id: string; type: string; data: { object: any }; account?: string; livemode: boolean }; livemode: boolean }
  | { type: "connection_changed"; event: PaymentsStatus; livemode: boolean };
/** withSky's payments option. Retried for up to 3 days until it returns (or throws); be idempotent on event.id. */
export type PaymentsHandler = { onEvent(env: any, e: PaymentsEvent, ctx?: ExecutionContext): Promise<void | { ok: false; error: string }> | void };

// ---------------------------------------------------------------- GitHub repositories (platform binding)

/** A refusal. not_linked, repo_not_shared, disconnected: the app has lost it for good; suspended, rate_limited, github_error: try later. */
export type GithubRefusal = { error: { code: GithubErrorCode; message: string } };
export type GithubErrorCode = "not_configured" | "disconnected" | "suspended" | "repo_not_shared" | "not_linked" | "not_found" | "rate_limited" | "github_error" | "user_invalid" | "bad_request";
/** `id` stays the same when the repository is renamed; full_name doesn't. */
export type GithubRepo = { id: number; full_name: string; private: boolean; description: string | null; default_branch: string; archived: boolean };
export type GithubLink = { id: string; repo_id: number; full_name: string; private: boolean; context_id: string; added_by: string; added_at: number };
export type GithubStatus = {
  connected: boolean; /** settings_url: that GitHub account's page for choosing which repositories are shared (its own admins can open it). */
  connections: { id: string; login: string; status: "connected" | "suspended"; settings_url: string }[];
  /** The console page where owners and admins of the account see and manage every connection. */
  manage_url: string;
};

/**
 * sleeksky.json `platform_bindings: [{ type: "github", binding: "GITHUB" }]`: the GitHub repositories the account shares
 * (console: Account › Repositories), read-only. Code is read only through a link the app made. The app never gets a
 * GitHub token.
 */
export interface GithubBinding {
  status(): Promise<GithubStatus>;
  /** What the account shares, for a picker. `failed`: connected GitHub accounts that couldn't be read just now. */
  repos(opts?: { query?: string }): Promise<{ repos: (GithubRepo & { connection_id: string })[]; failed: { login: string; code: GithubErrorCode; message: string }[] }>;
  /**
   * Where to send a person to connect a GitHub account: GitHub's install page, or with `installed` only its sign-in (when
   * SleekSky is on GitHub already). They come back to `return_to`, one of the app's own addresses, with ?github= connected,
   * requested, waiting, cancelled, expired, none, not_installer, forbidden or error (with &message=). `as`: the person's
   * token; check first that they may (an admin of the app): the connection is the whole account's.
   */
  connectUrl(input: { return_to: string; installed?: boolean }, as: string): Promise<{ url: string } | GithubRefusal>;
  /** Registers a repository for one place in the app (a space, a project), once per place. `as`: the person's token (tokenOf(req)); check first that they may. */
  link(input: { connection_id: string; repo_id: number; context: { id: string; label: string } }, as: string): Promise<{ link: GithubLink } | GithubRefusal>;
  /** Takes it off the register; the app deletes its own copy (no event comes). Leave out `as` when the app does it by itself. */
  unlink(link_id: string, as?: string): Promise<{ ok: true } | GithubRefusal>;
  /** The repository now and the latest commit on its default branch (null while it's empty). */
  head(link_id: string): Promise<{ repo: GithubRepo; commit: { sha: string; date: string | null } | null } | GithubRefusal>;
  /** The code at a full commit id: a .tar.gz stream whose files sit under one top folder. */
  archive(link_id: string, sha: string): Promise<{ body: ReadableStream<Uint8Array> } | GithubRefusal>;
}
/** POST /_sky/github. unlinked: delete the app's copy of the code. connection_changed carries the new status(). */
export type GithubEvent =
  | { type: "unlinked"; event: { link_id: string; repo_id: number; full_name: string; context_id: string; reason: "removed" | "not_shared" | "disconnected" | "moved" } }
  | { type: "connection_changed"; event: GithubStatus };
/** withSky's github option. Retried for up to 3 days until it returns, so it must be safe to run twice. */
export type GithubHandler = { onEvent(env: any, e: GithubEvent, ctx?: ExecutionContext): Promise<void | { ok: false; error: string }> | void };
