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
  /** The app's analytics_engine binding names, for analytics/sql (or SKY_DATASETS: {"BINDING":"dataset"}). */
  analytics?: string[];
  /** { BINDING: "dataset" } for analytics/sql (SKY_DATASETS, when set, wins). */
  datasets?: (env: any) => Record<string, string> | Promise<Record<string, string>>;
}

/** The SKY binding's stand-in: bind SKY to this Worker's own "Sky" entrypoint when running on its own. */
export const Sky: typeof WorkerEntrypoint;
export function createSky(options?: SkyOptions): typeof WorkerEntrypoint;

export interface Schedule { every: string; path: string }
type Handler = { fetch(req: Request, env: any, ctx: ExecutionContext): Response | Promise<Response>; [k: string]: any };

/** Wrap the app's default export: sign-in page, /_sky/* refused from outside, schedules from a cron. No-op on the platform. */
export function withSky<T extends Handler>(app: T, options?: { schedules?: Schedule[]; name?: string }): ExportedHandler<any>;
