# @sleeksky/sky

The `SKY` binding for [SleekSky](https://apps.sleeksky.com/docs) apps, so one app runs on the platform and on its
own (`npm run dev`, or a deploy on someone's own Cloudflare account) **with the same code**.

- `@sleeksky/sky`: the client. `sky(env, path, { body })` calls the platform API; `skyInfo(env)` is init, cached for
  its `ttl`; `skyHas(env, "ai")` checks a service; `skyManages(env, "domains")` says whether the platform runs it; `skyRelease(env)` gives the version the instance runs and the approved releases newer than it (`pending`, empty when up to date), its update `channel`, whether the owner `paused` updates and, for manual apps, `forced_at`.
- `@sleeksky/sky/standalone`: the stand-in for the platform. `Sky` is a `WorkerEntrypoint` that answers the same SKY
  calls with the app's own keys; `withSky(app)` adds the sign-in page and runs `sleeksky.json` schedules from a cron.

On the platform, `SKY` is the platform's own binding and none of the stand-in runs.

- `@sleeksky/sky/files`: `files(env.SITE)` makes an R2 binding behave the same on the platform's shared storage
  (where results arrive as plain objects) and on a real bucket (returned unchanged). Use it for every R2 binding:
  `const site = files(env.SITE); const o = await site.get("a.json"); await o.json();`. Test with
  `node --test test/files.test.js`.

```js
// src/index.js
import { sky, skyInfo } from "@sleeksky/sky";
import { withSky } from "@sleeksky/sky/standalone";
import manifest from "../sleeksky.json";

export { Sky } from "@sleeksky/sky/standalone";
export default withSky(app, { schedules: manifest.schedules, name: manifest.name });
```

```jsonc
// wrangler.jsonc: running on its own only (the platform never reads it)
"services": [{ "binding": "SKY", "service": "<this worker's name>", "entrypoint": "Sky" }],
"triggers": { "crons": ["*/15 * * * *"] }
```

## Connections (Gmail, Google Calendar, Microsoft 365)

With `connections` in `sleeksky.json`, people connect their Google or Microsoft account and the app gets access
tokens without OAuth credentials of its own:

```js
import { connections } from "@sleeksky/sky";
const { url } = await connections.start(env, { provider: "google", redirect: `${origin}/connected`, state });
// …browser comes back to /connected?connection=c-…&state=…
const c = await connections.get(env, id);              // { id, provider, email, name, scopes, status }
const { access_token } = await connections.token(env, id);
await connections.remove(env, id);                      // disconnect
```

A `SkyError` with status `409` and `data.action.reconnect` from `token` means the person revoked access.

## MCP (who an assistant is acting for)

Add an `mcp` block to `sleeksky.json` and serve your MCP server at `/_mcp` (or `/_mcp/<key>`). The platform does the
whole OAuth flow on your app's own hosts (sign-in with email or Google, consent, tokens) and checks every call's token
before it reaches you. Read who the call is for:

```js
import { mcpIdentity, mcpConnections } from "@sleeksky/sky";

const who = mcpIdentity(request, env); // { userId, email, name, role, grant, client, scopes, key } or null
if (!who) return new Response("Unauthorized", { status: 401 });

await mcpConnections.list(env, who.email);   // that person's connected assistants
await mcpConnections.revoke(env, id, email);  // disconnect one
```

`mcpIdentity` trusts the headers only on the platform (`APP_ID`) or behind `withSky({ mcp })`, which plays the
platform's part when the app runs on its own (see **MCP** below). See the platform docs (MCP) for the manifest block.

## What the stand-in does

| SKY call | Running on its own |
|---|---|
| `GET https://sky/api/app/init` | `app` from `APP_NAME` (id `local`, or `SKY_APP_ID`); `services` = those with keys; `allowance: null`; `storage: "ok"`; `managed: []`; `mail` = `MAIL_FROM` and `*@MAIL_CONVERSATION_DOMAIN` (or `null`); `ttl: 30`, so a newly saved key shows up soon (`forgetSkyInfo()` for at once) |
| `https://openrouter.ai/api/v1/…`, `https://api.dataforseo.com/v3/…` | The same endpoints the platform offers, with your keys; no key → `503`. Chat completions report their usage, as on the platform |
| `POST https://sky/auth/token` | Swaps a code from the sign-in page below |
| `POST https://sky/api/app/mail/send` | Transactional mail: the platform's checks, then `mail` (Resend by default) from `MAIL_FROM` |
| `POST https://sky/api/app/mail/conversation/send` | Conversational mail: the platform's checks (`from` required, no `replyTo`, `inReplyTo`/`references` as Message-IDs), then `mail` from `<from>@MAIL_CONVERSATION_DOMAIN` (else `MAIL_FROM`, and replies can't come back), with the threading headers |
| `POST https://sky/api/app/mail/signin-code` | Sends with `mail` (Resend by default) |
| `POST https://sky/api/app/analytics/sql` | The platform's query rules, then the Analytics Engine SQL API (`FORMAT JSON`, as on the platform) |
| `https://sky/api/app/connections…` | Connections with your own OAuth client: the start link is on your app (`/_sky/console/connect`, served by `withSky`), tokens are sealed (with `SKY_SECRET`, or a key it makes and keeps in the same D1) in a `sky_connections` table of `env.DB`. Register `<app>/_sky/console/connect/google/callback` (and `/microsoft/callback`) as redirect URIs |
| `cache/invalidate`, `signins/remove` | `200`, nothing to do |
| `domains` | `501`: set up domains in your own Cloudflare account |

**Sign-in.** `withSky` sets `CONSOLE_URL` to the app's own `/_sky/console` when it isn't set, so the app's platform
sign-in works unchanged: build the URL as `` `${env.CONSOLE_URL}/auth` `` (not `new URL("/auth", CONSOLE_URL)`). The
page emails a sign-in link; owners are the emails in `OWNER_EMAILS`. With `DEV_SIGNIN=1` on a local address, it signs
you in straight away as an owner.

**MCP.** Pass the manifest's `mcp` to `withSky` (`withSky(app, { …, mcp: manifest.mcp })`) and it plays the
platform's MCP OAuth too: discovery (`/.well-known/oauth-*`), `/_sky/oauth/*` (register, authorize, consent, token)
and the token check on `/_mcp` and `mcp.api`, with the same `x-sky-user-*` headers, so `mcpIdentity` works
unchanged. Connecting signs in through the page above (straight in with `DEV_SIGNIN=1` locally). Nothing is stored:
it's all signed with `SKY_SECRET`, so revoking does nothing (tokens run out: an hour, 30 days for refresh) and changing
`SKY_SECRET` ends every connection. `x-sky-*` headers sent from outside are always dropped. With static assets, add
`/_mcp`, `/_mcp/*`, `/.well-known/*` and `/_sky/*` to `run_worker_first` in your local `wrangler.jsonc`. Try it with
`npx @modelcontextprotocol/inspector` at `http://localhost:<port>/_mcp`.

## Settings (running on its own)

| Name | |
|---|---|
| `SKY_SECRET` | Secret, any long random string: signs sign-in links and codes. Required unless `DEV_SIGNIN=1` locally. |
| `OWNER_EMAILS` | Who signs in as an owner (comma separated). |
| `DEV_SIGNIN` | `1`: on `localhost`, sign in without email, as an owner. Ignored on any other address. |
| `RESEND_API_KEY`, `MAIL_FROM` | Sign-in emails and `/api/app/mail/send`, sent from `MAIL_FROM` (the platform uses `noreply+<subdomain>@mail.sleeksky.app`). Locally without them, emails are logged. Or pass `mail` to `createSky`. |
| `MAIL_CONVERSATION_DOMAIN` | `/api/app/mail/conversation/send` sends from `<from>@` this domain (the platform uses `<from>--<subdomain>@sleeksky.app`). Verify it with your mail provider, and route its mail to your app yourself if you want replies. Without it, conversational mail comes from `MAIL_FROM`. |
| `OPENROUTER_API_KEY`, `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD` | Your own service keys. Or pass `keys` to `createSky`. |
| `CF_ACCOUNT_ID`, `CF_ANALYTICS_TOKEN`, `SKY_DATASETS` | Reading Analytics Engine; `SKY_DATASETS` maps binding to dataset (`{"PAGEVIEWS":"my_pageviews"}`). |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` | Your own OAuth clients for connections (on the platform, the platform's are used). Or pass `oauth` to `createSky`. |
| `APP_NAME`, `APP_URL` | Shown in init and emails; the origin used when running schedules. |

Keys and datasets kept somewhere else (the app's own settings table):

```js
import { createSky } from "@sleeksky/sky/standalone";
export const Sky = createSky({
  keys: async (env) => ({
    openrouter: await mySetting(env, "openrouter_key"),
    dataforseo: await mySetting(env, "dataforseo_auth"), // { login, password }, or base64 of "login:password"
  }),
  analytics: ["PAGEVIEWS"],                                // the app's analytics_engine bindings
  datasets: (env) => ({ PAGEVIEWS: env.ANALYTICS_DATASET }), // binding → dataset (SKY_DATASETS wins)
});
```

SleekSite (`sleeksite-app/src/sky.ts`) is a full example.
