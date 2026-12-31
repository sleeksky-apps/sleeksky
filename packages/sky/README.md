# @sleeksky/sky

The `SKY` binding for [SleekSky](https://one.sleeksky.com/docs) apps, so one app runs on the platform and on its
own (`npm run dev`, or a deploy on someone's own Cloudflare account) **with the same code**.

- `@sleeksky/sky`: the client. `sky(env, path, { body })` calls the platform API; `skyInfo(env)` is init, cached for
  its `ttl`; `skyHas(env, "ai")` checks a service; `skyManages(env, "domains")` says whether the platform runs it; `skyRelease(env)` gives the version the instance runs and the approved releases newer than it (`pending`, empty when up to date), its update `channel`, whether the owner `paused` updates and, for manual apps, `forced_at`. Show versions by their `label` (`latest_label`, each pending release's `label`): a release not yet on GA reads `<version>-dev` or `<version>-stg` (its `channel`). `releaseNotes(env, { limit })` is for a "What's new" page: the releases the app has had, up to the version it runs, newest first, each `{ version, label, security, notes: [...], at, installed_at }` (notes come from `sleeksky publish`: `--notes` or the app's `CHANGELOG.md`). `skyUsage(env, { as })` is what the app has cost the account (AI, SEO data, texts and calls), as the console's Usage shows it: this month, last month, all time, and this month by feature, model and person (`byPerson`: calls the app made as someone, plus "the app itself"); a member asking as themselves gets only their own row.
- `@sleeksky/sky/standalone`: the stand-in for the platform. `Sky` is a `WorkerEntrypoint` that answers the same SKY
  calls with the app's own keys; `withSky(app)` adds the sign-in page and runs `sleeksky.json` schedules from a cron.

On the platform, `SKY` is the platform's own binding and none of the stand-in runs.

- `@sleeksky/sky/vectors`: `vectors(env.VECTORS)` gives one vector-search API (`upsert`, `query`, `deleteByIds`,
  `count`, `clear`) on the platform's vector storage, the local `Vectors` stand-in and a Vectorize index of your own.
  See **Vectors** below.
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
export default withSky(app, { schedules: manifest.schedules, email: manifest.email, phone: manifest.phone, name: manifest.name });
```

```jsonc
// wrangler.jsonc: running on its own only (the platform never reads it)
"services": [{ "binding": "SKY", "service": "<this worker's name>", "entrypoint": "Sky" }],
"triggers": { "crons": ["*/15 * * * *"] }
```

## People: sign-in, and calls made as a person

A SKY call can be made **as a person** (the platform's docs/sky-users.md): the platform then knows who it's for, logs
it to them, and checks what they may do. The person comes as a signed user token, one of three kinds:

- **session**: from sign-in. `skySignIn` swaps the code and gives you the cookie; the cookie *is* the session.
- **mcp**: on every MCP call the platform forwards to you (`x-sky-user-token`).
- **job**: made from either (or from another job token) for work that runs after the request.

```js
import { skySignIn, skySignOut, skyUser, sky, jobToken } from "@sleeksky/sky";

// GET /auth/callback?code=…: the platform's /auth sends people back here
const { setCookie } = await skySignIn(env, req);
return new Response(null, { status: 303, headers: { location: "/", "set-cookie": setCookie } });

const me = await skyUser(env, req);          // { email, name, role, dev, kind, … } or null: checked locally, no call
await sky(env, "/api/app/mail/send", { body, as: req });           // as the person on this request
const job = await jobToken(env, req, { purpose: "build g_1", ttl: "2h" });
ctx.waitUntil(build(env, job.token));          // later: sky(env, path, { as: job.token }), skyFetch(env, url, init, { as })

const clear = await skySignOut(env, req);      // ends the session; Set-Cookie that clears the cookie
```

Each interface has a mode, `none`, `optional` or `required`; `sky.users` in `sleeksky.json` can raise it, e.g.
`"sky": { "users": { "services.openrouter": { "mode": "required" } } }`. A call refused for its person throws a
`SkyError` with `code` (`user_required`, `user_expired`, `user_invalid`, `user_forbidden`; and for any call `platform_timeout` (504, no answer within `timeout`) or `platform_unreachable` (503), with the original error as `cause`; `isPlatformDown(e)` tells those two apart, and they are worth a `console.warn`, not `console.error`, since only errors become issues) and `action`. The error's `name` carries the code: `SkyError[platform_timeout]`. A bad token
is never treated as a call from the app. Sessions renew themselves: `withSky` writes the renewed cookie on the
response (or use `renewedSessionCookie(req)`).

## Your team and your app's own users

The platform keeps the account's **team** (owners, admins and members, with the apps each may use). Everyone else who signs in is your app's own user: a customer, player, guest. The platform never adds those to the team, and your app never adds team members: membership only flows from the platform to the app. At sign-in (`skySignIn`'s answer) and in every push, `team` says which one a person is:

```js
team: null                                                          // your app's own user
team: { account_role: "owner" | "admin" | "member", access: true, initial_role: "editor" | null }
```

**Coworkers are added in the console, not in your app.** Only the account's owners and admins add people to the team, on the console's Members page. Where your app has an "Add person" for staff, make it a link to `skyInfo(env).console.team` (add `&add=<email>` to fill in the form), shown to team owners and admins (`team.account_role`), with "Ask an account admin to add them" for anyone else. Your app still adds its own users (customers, patients, guests), with roles that aren't staff roles.

Roles are yours. The platform only says where a team member starts: `initial_role` (picked in the console from your roles) or, when it's null ("Let the app decide"), your mapping. After that your app owns the role; keep a `from_team` flag so you can drop it when they leave the team. `applyTeam` does the bookkeeping:

```js
import { withSky, applyTeam } from "@sleeksky/sky/standalone";

const roles = {
  list: [
    { id: "admin", name: "Admin", description: "Everything, including settings", top: true }, // owners and admins get top
    { id: "editor", name: "Editor", description: "Write and publish" },
    { id: "viewer", name: "Viewer", description: "Read only" },
  ],
  fromPlatform: (team) => (team.account_role === "member" ? "editor" : "admin"), // optional
};

export default withSky(app, {
  roles, // serves GET /_sky/roles, which the console shows when adding someone to the team
  users: {
    async upsert(env, { email, name, platform_user_id, team, reason }) {
      const current = await findPerson(env, email); // { role, from_team } or null
      const next = applyTeam(roles, current, team);
      if (next.changed) await savePerson(env, { email, name, platform_user_id, role: next.role, from_team: next.from_team });
      return { ok: true };
    },
    async teamLeft(env, { platform_user_id, email, reason }) {
      // Removed from the team, or lost this app: drop roles that came from the team. They may still sign in as your own user.
      const current = await findPerson(env, email);
      const next = applyTeam(roles, current, null); // role null: your default for your own users (or refuse them)
      if (next.changed) await savePerson(env, { email, role: next.role, from_team: false });
    },
    async remove(env, { platform_user_id, email }) {
      // Blocked by the account: end their sessions. Keep their record and content.
      await endSessions(env, email);
    },
  },
});
```

- `startingRole(roles, team)`: `initial_role` if you have it, else `fromPlatform`, else owner/admin → the `top` role and member → the first other role.
- `applyTeam(roles, current, team)`: new team member → starting role; owner/admin with access → never below top; existing member → kept; not on the team (or no access) with a role from the team → `role: null`.
- `mayChangeRole(roles, team, role)`: check it before your own UI changes a role (owners and admins keep the top role).
- Roles changed in a release? The platform fetches `/_sky/roles` again on install; call `rolesChanged(env)` (from `@sleeksky/sky`) if they change at runtime.
- `team(env)`: the team members with access to this app, read-only. `signin.allow(env, email, { as })` / `signin.disallow`: the app's allow list when its access mode is "your team and people you allow", called as a team member.

## Being told about people (`POST /_sky/users`)

With `"users_endpoint": true` in `sleeksky.json`, the platform tells your app about people before they ever open it: the owner who set the app up, team members who get access (at setup, at each release, and when the console changes their access), and people who leave the team or are blocked.

- Bodies: `{ "op": "upsert", "user": { email, name, platform_user_id, role }, "team": {...} | null, "reason": "provision" }`; `{ "op": "team_left" | "remove", "platform_user_id", "email", "reason" }`. `role` is the platform role, kept for older apps; use `team`. `withSky` checks the body (400) and the signature (401), calls `upsert`, `teamLeft` or `remove` and answers `{ ok: true }` (422 for `{ ok: false }`, 500 if it throws, 501 if you have no handler for that op). Without `users`, `/_sky/users` is 404.
- `GET /_sky/roles` (with `roles`): `{ "team_roles": [{ id, name, description, top? }] }`, signed the same way (`"<t>.GET /_sky/roles."`). Without `roles`, 404, and the console only offers "Let the app decide".
- Signature: `x-sky-signature: t=<unix seconds>,v1=<hex HMAC-SHA256(key, "<t>.POST /_sky/users.<body>")>`, good for 5 minutes. The key is `SKY_CALL_KEY`, which the platform sets on every app; off the platform it's derived from `SKY_SECRET` (or the development secret with `DEV_SIGNIN=1` locally). `signSkyCall` / `verifySkyCall` are exported if you need them.
- Keep your join-on-sign-in: the push can fail (the platform retries), and the app must still let its team in. Run `applyTeam` with the sign-in answer's `team` too.
- Locally: `POST https://sky/_standalone/users` with `{ "op": "upsert", "user": { "email": "...", "role": "owner" }, "team": {...} }` on the SKY binding (or `callSkyUsers(origin, await skyCallKey(env, true), user, { op, team })` from `@sleeksky/sky/standalone`) calls your app's `/_sky/users` at `APP_URL` (default: the address the app was last served on locally, else `http://localhost:8787`), signed. Off the platform, `OWNER_EMAILS` are the team (owners) and everyone else is your own user.

## Payments (`payments` binding, `POST /_sky/payments`)

Ask for it in `sleeksky.json`: `"platform_bindings": [{ "type": "payments", "binding": "PAYMENTS" }]`. The owner connects
Stripe once in the console (Account › Payments); every app on the account takes payments with it, and until then (or on
the dev release channel) in test mode on the platform's test account. You build the checkout; the platform holds the
keys and passes the calls to Stripe on the connected account.

```js
const pi = await env.PAYMENTS.stripe("POST", "/payment_intents", { amount: 2500, currency: "usd", metadata: { order: id } }, { idempotencyKey: id });
if (pi.error) throw new Error(pi.error.message);
const { publishableKey, stripeAccount } = await env.PAYMENTS.client(); // Stripe(publishableKey, { stripeAccount }) in the browser
const s = await env.PAYMENTS.status(); // { connected, test_mode, charges_enabled, manage_url, change_url, … }
```

- Allowed: PaymentIntents, SetupIntents, Checkout Sessions, Payment Links, Customers, Products, Prices, Subscriptions,
  Invoices, Coupons, Promotion codes, Refunds, Tax calculations and transactions; reading Charges, Balance transactions
  and Disputes. Never accounts, payouts, transfers, webhooks or fees. Answers are Stripe's objects, or `{ error }`.
- Only your app's own objects: the platform adds `metadata.sky_app` to everything you create and refuses calls on
  others' (customers are shared, read-only, by the account's apps). Lists only return yours.
- Events: `withSky(app, { payments: { onEvent(env, { type, event, livemode }) } })`. `stripe_event` is a verified Stripe
  event about one of your objects; `connection_changed` says the app's Stripe changed (its new `status()`). Answer
  without throwing once handled: anything else is retried for up to 3 days, so key your work on `event.id`.
- Off the platform: put `STRIPE_TEST_SECRET_KEY` (and `STRIPE_TEST_PUBLISHABLE_KEY`) in `.dev.vars` and `env.PAYMENTS`
  is a stand-in on your own Stripe test account (no allowlist; Stripe's own events don't reach the app).

## GitHub repositories (`github` binding, `POST /_sky/github`)

(0.30.0+) Read the code of GitHub repositories the account shares. Ask for it in `sleeksky.json`:
`"platform_bindings": [{ "type": "github", "binding": "GITHUB" }]`. GitHub is connected once for the
account, from your app (`connectUrl`, 0.31.0+) or in the console (Account › Repositories), where owners and admins see who
connected what and can remove any of it. Which repositories are shared is chosen on GitHub.
Access is read-only and the app never gets a GitHub token.

```js
import { tokenOf } from "@sleeksky/sky";
const { connected, connections } = await env.GITHUB.status();      // connections[].settings_url: choose what that GitHub account shares
// Not connected: send an admin of your app to GitHub. They come back to return_to with ?github=connected, or what went wrong.
const c = await env.GITHUB.connectUrl({ return_to: `${origin}/code` }, tokenOf(req)); // { url }
const { repos, failed } = await env.GITHUB.repos({ query: "api" }); // for a picker
// Someone adds one to a place in your app. Check that they may, then pass their token.
const r = await env.GITHUB.link({ connection_id: repo.connection_id, repo_id: repo.id, context: { id: space.id, label: space.name } }, tokenOf(req));
if (r.error) throw new Error(r.error.message);
const h = await env.GITHUB.head(r.link.id);                        // { repo, commit: { sha, date } | null }
const a = await env.GITHUB.archive(r.link.id, h.commit.sha);       // { body }: a .tar.gz stream, files under one top folder
```

- Every call but `status` and `repos` can answer `{ error: { code, message } }` instead of throwing. `not_linked`,
  `repo_not_shared` and `disconnected` mean the app has lost the repository; `suspended`, `rate_limited` and
  `github_error` mean try later.
- `connectUrl` connects for the whole account, so check that the person is an admin of your app. `return_to` must be one of
  the app's own https addresses. With `installed: true` the person only signs in to GitHub, for when SleekSky is installed
  there already.
- Keep `link.id` with your record. Repositories are known by number (`repo_id`), so a rename changes only `full_name`.
- To follow changes, compare `head()`'s `sha` with the one you last read, and fetch the archive only when it differs.
- `unlink(link_id, tokenOf(req))` takes it off the register; leave the token out when the app does it by itself (a space
  was deleted). Delete your copy yourself: no event comes for your own `unlink`.
- Events: `withSky(app, { github: { onEvent(env, { type, event }) } })`. `unlinked` (`link_id`, `context_id`, `reason`:
  `removed`, `not_shared`, `disconnected`, `moved`) means **delete the copied code**; `connection_changed` carries the new
  `status()`. Retried for up to 3 days until it returns, so make it safe to run twice.
- Who may see the code is up to the app: people who can't open the repository on GitHub can read what the app shows.
- Off the platform: `export { Sky, Github } from "@sleeksky/sky/standalone"` and, in `wrangler.jsonc`, add
  `{ "binding": "GITHUB", "service": "<this worker's name>", "entrypoint": "Github" }` to `services`. Durable Objects and
  workflows get it too. Share repositories in the local console's **Repositories** tab; they're read from GitHub, public
  ones without a token (60 requests an hour), private ones with a read-only `GITHUB_TOKEN` in `.dev.vars`. Local
  development only: deployed on its own, nothing is connected.

## Large files (multipart uploads)

(0.26.0+) A file too big for one request goes up in parts, with R2's own API on every R2 binding. An upload can span requests:
keep its `key` and `uploadId`, and each part's `{ partNumber, etag }`.

```js
const bucket = files(env.FILES);
const up = await bucket.createMultipartUpload("scans/1.dcm", { httpMetadata: { contentType: "application/dicom" } });
// one request per part, from the browser: part n is the request's body
const part = await bucket.resumeMultipartUpload(key, uploadId).uploadPart(n, req.body, { size: Number(req.headers.get("content-length")) });
await bucket.resumeMultipartUpload(key, uploadId).complete(parts);   // or .abort()
```

- Every part but the last is the same size, at least 5 MB; at most 10,000 parts, and 4 GB a file on the platform.
- Give a streamed part's `size`: without it the platform reads the part into memory, and refuses one over 25 MB.
- Parts count toward the app's storage as they arrive. Abort an upload you give up on; R2 drops it after 7 days.
- Only `httpMetadata` and `customMetadata` are kept from the options. In a shared folder (below) pass `as` to
  `createMultipartUpload` and `resumeMultipartUpload`: only the person who began an upload can go on with it.
- Check who may use an `uploadId` a browser sends back: keep it with your own record of the file.

## Shared files (account, package, user)

An R2 binding with a `scope` in `sleeksky.json` is a folder shared with the package's other apps (the platform's
docs/shared-files.md): `account` (this customer's apps), `package` (every app of the package) or `user` (one person,
across the apps they use). Reads are open to the app, except a user folder; writes need a person:

```js
await files(env.PACKAGE_FILES).get("assets/logo.png");
await files(env.ACCOUNT_FILES).put("brand/logo.png", body, { as: req });   // an owner (or anyone, with readwrite)
await files(env.USER_FILES).get("prefs.json", { as: req });                // only the person
```

Running on its own, declare each as a local R2 bucket in `wrangler.jsonc` and pass the manifest's bindings to
`withSky(app, { r2: manifest.resources.r2, package: manifest.id })`: it wraps them with the same rules.

## Vectors (semantic search)

Declare a vector index in `sleeksky.json` and the platform gives the app a binding to its vector storage:

```json
"resources": { "vectorize": [{ "binding": "VECTORS", "dimensions": 512 }] }
```

Use it through `vectors()` from `@sleeksky/sky/vectors`, which gives the same five calls on the platform, with the
local stand-in, and on a Vectorize index of your own:

```js
import { vectors } from "@sleeksky/sky/vectors";
const v = vectors(env.VECTORS);
await v.upsert([{ id: "doc_1:0", values: embedding, group: "space_7" }]);   // ≤ 500 a call; an existing id is replaced
const { matches } = await v.query(queryEmbedding, { topK: 20, groups: ["space_7", "space_9"] }); // [{ id, score, group }]
await v.deleteByIds(["doc_1:0"]);                                          // ≤ 1000; unknown ids are ignored
await v.count();
while (!(await v.clear()).done);                                           // deletes in batches
```

- `id`: 1–48 bytes of `A-Z a-z 0-9 . _ : -`. `values`: exactly the declared `dimensions`. `group`: optional, at most 64
  bytes, and the only thing a query filters on (`groups`, at most 50). `topK`: 1–100, default 10. `score` is cosine
  similarity, best first.
- Errors are `SkyError`s with `code` `vectors_invalid` (400), `vectors_quota` (429), `vectors_unsupported` (501), ….
- **It's an index, not a store.** Vectors aren't cloned with the app or kept in its backups: keep the text you embed in
  your own tables and be able to rebuild the index from them (e.g. an admin "reindex" that runs `clear()` and upserts again).

**Running locally.** Vectorize can't run under `wrangler dev`, so the stand-in answers instead: export it and bind it
(it keeps vectors in a `sky_vectors` table it makes in `env.DB`, and searches them by brute force: fine for development,
not for millions of vectors):

```js
export { Sky, Vectors } from "@sleeksky/sky/standalone";
```

```jsonc
// wrangler.jsonc: running on its own only (the platform never reads it)
"services": [
  { "binding": "SKY", "service": "<this worker's name>", "entrypoint": "Sky" },
  { "binding": "VECTORS", "service": "<this worker's name>", "entrypoint": "Vectors", "props": { "binding": "VECTORS", "dimensions": 512 } }
]
```

`props` is optional: `binding` keeps each vector binding's vectors apart (default `"VECTORS"`), and `dimensions` is
checked on every call (default: the size of the first vector stored).

**On your own Cloudflare account** you can bind a real Vectorize index instead (`"vectorize": [{ "binding": "VECTORS",
"index_name": "…" }]`); `vectors()` recognises it and adapts it (`opts.vectorize: true` forces that). Create it with the
cosine metric and a metadata index on `g`, where the group is kept:

```bash
npx wrangler vectorize create my-index --dimensions=512 --metric=cosine
npx wrangler vectorize create-metadata-index my-index --property-name=g --type=string
```

On a raw index `count()` comes from `describe()`, `deleteByIds` reports how many ids it was given, writes show up in
queries a few seconds later, and `clear()` throws `vectors_unsupported` (Vectorize can't list its ids): delete the ids
you stored, or recreate the index. Test with `node --test test/vectors.test.js`.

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

## A place on a map (`@sleeksky/sky/location`)

Ask a person for a location: a pop-up map (full screen on phones) with the pin on the address, where they can
search for another, move the pin and confirm. You get the point and the address, and store them; the platform keeps neither the address nor the point.

```json
{ "location": true }
```

```js
// Worker: a one-time link for the person signed in on this request
import { locationTicket, SkyError } from "@sleeksky/sky";
if (url.pathname === "/api/location" && req.method === "POST") {
  try { return Response.json(await locationTicket(env, req)); }
  catch (e) { return Response.json({ error: e.message }, { status: e instanceof SkyError ? e.status : 500 }); }
}

// Page
import { pickLocation, directionsUrl } from "@sleeksky/sky/location";
const point = await pickLocation({ address: project.address, lat: project.lat, lng: project.lng, color: "#0f766e" });
if (point) await save(point);              // { lat, lng, address }, 5 decimals (about a meter); null when they closed it
link.href = directionsUrl(point);          // opens their maps app; free, no key
```

To show a point you saved, put a small map in the page (0.29+). It uses Google's embedded map, which is free: nothing is
charged, so unlike the picker it may load with the page.

```js
// Worker, for GET /api/location/view
return Response.json(await locationTicket(env, req, { view: true }));
// Page: fills the element, so give it a height; loads when it's about to be seen
const remove = showLocation(el, { lat, lng, color: "#0f766e", onError: () => { el.hidden = true; } });
```

The map stays still, with your pin in the middle and no coordinates shown; link to `directionsUrl` for the rest.

For many places on one map, pass `points` instead of `lat` and `lng`. The map fits them all (up to 500), it's still one
free map, and `onPick` makes the pins clickable, with each one's `label` on hover. Pins that would
cover each other show as one with their number; clicking it zooms in on them:

```js
showLocation(el, { points: jobs.map((j) => ({ id: j.id, lat: j.lat, lng: j.lng, color: j.color, label: j.name })), onPick: (id) => open(id) });
```

- `ticket`: your route when it isn't `/api/location`, or a function that returns `{ url }`. `dark` and `label` are optional.
- `address` (0.29+) is what the search box held when they confirmed: the address you passed, or the one they chose or typed instead; `""` when empty. Put it in your address field, where they can still edit it.
- The pin starts on the address you pass, or the one they choose in the search (0.29.1+): they check it, drag it or click elsewhere if it's off, and confirm. A town or another wide area gets no pin until they place one. When the address has changed since the pin was saved, leave out `lat` and `lng`, so the pin starts on the new address.
- Each opening is charged to the account as usage (**Maps**), plus any searching. With no balance left the ticket is refused (`402`), and the pop-up shows your route's `error`.
- `skyHas(env, "location")`: hide the button when it's false.
- An app with a Content-Security-Policy needs `frame-src https://maps.sleeksky.com`.
- On its own: set `GOOGLE_MAPS_KEY` (Maps JavaScript API, Places API (New) and Maps Embed API, limited to your address). Without it you get a practice map with made-up results.

## Reports from people (`reportProblem`)

Give people a way to tell you something's wrong, or what they'd like: a "Report a problem" item in your app's menu
that posts to your Worker, which calls

```js
import { reportProblem } from "@sleeksky/sky";
await reportProblem(env, req, { type: "bug", text, page, image }); // type: "bug" | "annoyance" | "idea"
```

`image` (0.22+) is one optional picture, such as a screenshot: a `File` or `Blob` from a form, or `{ type, data }` in
base64; PNG, JPEG or WebP, under 5 MB. The platform shrinks it and strips its metadata (such as location).

It needs the person signed in (`req`, or their token). The report goes to SleekSky's issues list with your app's
release and git commit (publish from a committed checkout). Obvious bugs may get a fix as a pull request on your repo;
anything else is looked at by people first. At most 5 per person per app a day (`SkyError` 429); text 5 to 4000
characters; only the path of `page` is kept; `browser` defaults to the request's user agent. When it arrives, the
platform classifies it (bug or feature, how serious, spam) and tells the person what happens next (`updates` below).
Running on its own, the stand-in checks the same, logs the report and keeps it (and its image) in memory.

Your app's AI can report too: what it keeps failing at (a tool that errors, a request it can't do). Pass
`from: "ai"` (and the `tool`, if one) with the person it was helping as `as`. AI reports are merged with repeats of the
same complaint, at most 20 per app a day, and always wait for an admin before anything is changed. An agent app
(`mcp_client`, like SleekAgent) reports what it noticed in another of the person's apps with
`reportAppProblem(env, req, appId, { type, text, tool })`, and the issue is on that app.

Show people what became of their reports with `myReports(env, req)`: their reports in this app, newest first, each
`{ id, ref, type, text, sent_at, state, fixed_in, reason, image, updates }`. `ref` (0.22.1+) is its short reference,
like `SKY-HD73H`: show it so people can quote it, and the same reference appears in the commits that fix it. `state` is `"open"`, `"fixed"` (only once your
app runs `fixed_in` or later, so it's true for them) or `"declined"` (`reason` is what the admin chose to share, else
null). `updates` (0.22+) is what happened so far, `{ at, message }` oldest first, in plain words for them ("We found the
cause … the fix will reach your app in the next update"): show them as a timeline. `image` is true when they attached
one; `reportImage(env, req, id)` returns it as a `Response` to pass on from one of your routes (only to the person who
sent it). A "Your reports" list is enough. Nothing is emailed.

## Preferences (`prefs`)

A person's preferences, kept by the platform so they follow them between apps (0.25.1+): onboarding tours seen,
layouts, view settings. One JSON object per **scope**:

- `global`: the person everywhere on SleekSky.
- `account`: the person in this app's account (every app of the account reads the same one).
- `product`: the person in every app of this product, in any account (a tour seen once for SleekSite).

Anything that belongs to one app only goes in the app's own database, not here.

```js
import { prefs } from "@sleeksky/sky";
const { merged } = await prefs.all(env, { as: req });       // { global, account, product, merged }
if (!merged.tour_done) showTour();
await prefs.set(env, "product", { tour_done: true }, { as: req });
const product = await prefs.get(env, "product", { as: req });
```

A write **merges at the top level only**: `{ a: 1, b: 2 }` set with `{ b: 3 }` becomes `{ a: 1, b: 3 }`. A key's value,
an object or array too, is replaced whole, so keep things that change apart in their own keys (`tour_done`,
`tour_step`, not `tour: { done, step }` written from two places). `null` removes a key. `merged` is
`{ ...global, ...account, ...product }`, also one level. Keys are letters, numbers, `_` and `-` (up to 64), at most
100 per write, 64 KB per scope. Every call is made as the person (`as`; `SkyError` 401 `user_required` without one);
support staff can read but not write. A scope the app hasn't got (no account or product) reads as `{}` and refuses
writes (409).

Your preferences are your package's: other packages never see them. `ns: "sky"` reads the platform's own, which every
app can read: `theme`, `locale`, `timezone`, `app_names` (`{ [appId]: name }`, the names the person gave apps on
"Your apps") and `layout`. Apps may set only `theme`, `locale` and `timezone`; the rest is the console's.

Running on its own, the stand-in keeps every scope in memory until the Worker restarts, with the same rules.

## The mobile app (`@sleeksky/sky/shell`, browser code)

People can use your app inside the SleekSky app for iOS and Android, each app in its own web view. Import
`@sleeksky/sky/shell` in your **pages** (the Vite/React side, never the Worker). It is a generic channel: the app's
features are names, so new ones need no new version of this package.

```js
import { call, on, has, isShell } from "@sleeksky/sky/shell";

useEffect(() => { call("ready").catch(() => {}); }, []);   // first real screen rendered: lift the loading screen
if (has("share")) await call("share", { title: "Q3 plan", url: location.href, files: [pdfBlob] });
await call("saveFile", { name: "contract.pdf", data: blob });    // Quick Look / Android viewer
useEffect(() => on("back", () => (panelOpen ? (closePanel(), true) : false)), [panelOpen]);  // Android Back
```

`call` rejects with `err.code` `"unavailable"` outside the app and `"unsupported"` when that build of the app doesn't
know the name; `has(name)` checks first. Blobs and Files in `data` / `files` are sent for you.

| call | args | answer |
|---|---|---|
| `ready` | | the loading screen lifts |
| `share` | `title?, text?, url?, files?` | native share sheet |
| `saveFile` | `name?, type?, data (Blob or base64) or url` | the file opens natively to view, save or share |
| `theme` | `color, dark?` | status bar and handle colour |
| `setBadge` | `count` | this app's badge in the app switcher |
| `haptic` | `style` (`light`, `medium`, `heavy`, `success`, `warning`, `error`, `selection`) | |
| `openApp` | `id, path?` | switches to another app of the account |
| `getPushToken` | | `{ token, platform }` or `null` |

| event | detail | return true to |
|---|---|---|
| `back` | | say the page used Android's Back (closed a panel) |
| `navigate` | `url` | route to it yourself instead of a page load |

Without any code the app already lifts its loading screen once the page settles, sends Back to an open dialog first,
opens `<a download>` and `blob:` links natively, makes `navigator.share` work on Android, and takes its colours from
the top of the page. The 0.24 helpers (`ready()`, `share()`, `onBack()`, …) still work and are each one `call`/`on`.

## What the stand-in does

| SKY call | Running on its own |
|---|---|
| `GET https://sky/api/app/init` | `app` from `APP_NAME` (id `local`, or `SKY_APP_ID`), with `account_name` from `SKY_ACCOUNT_NAME` or `null` (locally, the name saved in the local console's Team tab comes first, and with neither it's "Local account"); `services` = those with keys; `allowance: null` (locally, from the local console's balance); `storage: "ok"`; `managed: []`; `mail` = `MAIL_FROM` and `*@MAIL_CONVERSATION_DOMAIN` (or `null`; locally `noreply@inbox.localhost` and `*@inbox.localhost` when unset); locally `console.team` is the local console's Team tab; `ttl: 30`, so a newly saved key shows up soon (`forgetSkyInfo()` for at once) |
| `GET https://sky/api/app/usage` | From the stand-in's own meter: every OpenRouter and DataForSEO call it passes on is recorded in a `sky_usage` table of `env.DB` (with the person, when the app called as someone), at the providers' own prices |
| `GET https://sky/api/app/billing`, `POST …/billing/auto-topup` | Locally: the local console's balance, card and top-up settings, with the platform's answers (`401`/`403` unless an owner calls as themselves, `409 no_card`, `402 card_declined`, `result: "charged"` or `"enough"`). Deployed on its own: not offered (`404`) |
| `https://sky/api/app/phone/…` | Locally: the local console's numbers (one to start, `+15555550100`, texting approved), with the platform's checks: `sms` (`201 {id, status, segments, priceCents: 0}`; `409` for a number not approved or a person who replied STOP, `402` without a card or balance), `call` (click-to-call, `ringing` until the console says how it ended; not `browser`), `calls/<id>`, `calls/<id>/record` and `calls/<id>/recording` (a WAV). Buying and releasing: `410`, as on the platform. Deployed on its own: `404` |
| `/api/app/location/ticket` | A link to the location picker, served by your app at `/_sky/console/location`; the link works until it expires (2 minutes), not just once. |
| `https://openrouter.ai/api/v1/…`, `https://api.dataforseo.com/v3/…` | The same endpoints the platform offers, with your keys; no key → `503`. DataForSEO: any endpoint, `GET` or `POST`, except `appendix/…`, `tasks_ready`, `tasks_fixed`, `id_list` and `errors` (0.27+). Chat completions report their usage, as on the platform |
| `POST https://sky/auth/token` | Swaps a code from the sign-in page below; the answer carries a `session` |
| `POST https://sky/auth/signout`, `POST https://sky/api/app/jobs/token` | As on the platform. User tokens are signed with a key derived from `SKY_SECRET` (the development secret with `DEV_SIGNIN=1`), and modes come from `createSky({ users: manifest.sky?.users })`. Nothing is stored, so a signed-out session stays valid until it expires |
| `POST https://sky/api/app/mail/send` | Transactional mail: the platform's checks, then `mail` (Resend by default) from `MAIL_FROM` |
| `POST https://sky/api/app/mail/conversation/send` | Conversational mail: the platform's checks (`from` required, no `replyTo`, `inReplyTo`/`references` as Message-IDs), then `mail` from `<from>@MAIL_CONVERSATION_DOMAIN` (else `MAIL_FROM`, and replies can't come back), with the threading headers |
| `POST https://sky/api/app/mail/signin-code` | Sends with `mail` (Resend by default) |
| `POST https://sky/api/app/analytics/sql` | The platform's query rules, then the Analytics Engine SQL API (`FORMAT JSON`, as on the platform) |
| `https://sky/api/app/connections…` | Connections with your own OAuth client: the start link is on your app (`/_sky/console/connect`, served by `withSky`), tokens are sealed (with `SKY_SECRET`, or a key it makes and keeps in the same D1) in a `sky_connections` table of `env.DB`. Register `<app>/_sky/console/connect/google/callback` (and `/microsoft/callback`) as redirect URIs |
| `https://sky/api/app/agent/apps`, `…/agent/mcp/<app>[/<key>]` | For agent apps (`mcp_client`): the apps named in `SKY_AGENT_APPS` (or `createSky({ agentApps })`), each called at its own `<url>/_mcp` as the person, through that app's stand-in. See **Agent apps** below |
| `cache/invalidate`, `signins/remove` | `200`, nothing to do |
| `GET https://sky/api/app/slugs`, `PUT https://sky/api/app/slugs` | Extra address slugs, as on the platform: `PUT {slugs: string[]}` replaces the set (same rules: 3–20 lowercase letters and numbers, at most one dash, not all digits, not reserved, up to 25; `400` otherwise). Answers `{slugs, base, address}` with `base` = `<SKY_APP_ID or local>.<PLATFORM_DOMAIN or localhost>` and `address` = `<APP_SUBDOMAIN or id>.<same>`. Kept in memory (lost on restart); nothing routes on them locally |
| `GET https://sky/api/app/domains`, `…/mail-domains` | Locally: the local console's domains and their states (`pending`, `certificate`, `active`, `problem`, `moved`), `address` the app's own host; mail domains with `address` = `support@inbox.localhost`. Changes: `410`, as on the platform. Deployed on its own: `501`, set up domains in your own Cloudflare account |
| `GET https://sky/api/app/team` | `OWNER_EMAILS` as owners, plus (locally) the people added in the local console |

## The local console: mail, texts, calls, domains, team, repositories, schedules and billing

Running locally (`DEV_SIGNIN=1`, or `SKY_LOCAL=1`, on a local address, with `APP_URL` unset or local), `withSky` serves a console at
**`/_sky/local`** on the app's own address (`http://localhost:8787/_sky/local` with `wrangler dev`, or whatever port Vite
serves it on), where you see what the app sent and play the platform's side, so none of this needs deploying to try.
Without `APP_URL`, the stand-in uses the local address the app was last opened on for the console's links, the mail log
and schedule requests. Mail may go to `dev@localhost` (the development sign-in) as well as real addresses:

| Tab | What it does |
|---|---|
| Email | Every email the app sends (transactional, conversational, sign-in codes and links), with its HTML rendered and links that work. **Send an email to the app**, or **Reply** to one it sent (`In-Reply-To` and `References` set): it reaches `email.conversational.endpoint` parsed and signed exactly as the platform delivers it (`{to, local, from, dmarc, header_from, reply_to, cc, subject, message_id, in_reply_to, references, date, text, html, attachments}`), with the `dmarc` you pick. Mail to `<anything>@inbox.localhost` (or `MAIL_CONVERSATION_DOMAIN`) or to an active mail domain reaches the app; anything else bounces |
| Texts | The app's texts as threads; text the app from a test number (`sms.received` to `phone.endpoint`), STOP/START/HELP (opt-outs then refuse the app's texts, as on the platform), mark a sent text delivered or failed (`sms.status`) |
| Calls | Click-to-calls the app placed, ringing until you say how they ended (`call.completed`; with recording consent, then `call.recording`); calls to the app's number: answered, missed, or a voicemail (`voicemail`, with a playable recording) |
| Numbers | The app's numbers: add, remove, texting approval (`approved`, `pending`, `rejected`, `needs_details`), can text, can call, voicemail, forwarding |
| Domains | Web and mail domains and their states. Browsers send any `*.localhost` name to your computer, so `studio52.localhost` opens the app with that hostname, as a custom domain does on the platform |
| Team | The **account's name** (what apps show as whose they are), then `OWNER_EMAILS` and the people you add, with account role, access and starting role: each change is a signed `POST /_sky/users` (upsert, `team_left`, `remove`), `GET /api/app/team` lists them, and signing in with their email gives them that place on the team |
| Repositories | What the account shares with the `github` binding: share a GitHub repository, stop sharing, suspend or disconnect its owner, and remove one the app uses. Each change is a signed `POST /_sky/github` |
| Schedules | The manifest's schedules, with **Run now** |
| Billing | The usage balance, card, automatic top-ups and a declining card. At $0, AI and SEO calls, texts and calls get `402`, as on the platform |
| Log | Every call the console made into the app, what it sent and what the app answered |

Pass `email: manifest.email` and `phone: manifest.phone` to `withSky` so mail and phone events reach the app's
endpoints. What the console sends is signed with `x-sky-signature`, and `withSky` sets `env.SKY_CALL_KEY` off the
platform (derived from `SKY_SECRET`, or the development secret) the way the platform sets it, so
`verifySkyCall(env.SKY_CALL_KEY, …)` checks it in both places. It all keeps state in a `sky_local` table of `env.DB`
(in memory without one), so it outlasts restarts. The console is never served on the platform or on a non-local
address, and its actions need an `x-local-console` header, so no other site can drive it. Prices are `0` and nothing
is sent to a carrier or a mail server (except mail through Resend when `RESEND_API_KEY` and `MAIL_FROM` are set: it's
recorded in the console too).

**Sign-in.** `withSky` sets `CONSOLE_URL` to the app's own `/_sky/console` when it isn't set, so the app's platform
sign-in works unchanged: build the URL as `` `${env.CONSOLE_URL}/auth` `` (not `new URL("/auth", CONSOLE_URL)`). The
page emails a sign-in link; owners are the emails in `OWNER_EMAILS`. With `DEV_SIGNIN=1` on a local address, it signs
you in straight away as an owner.

**MCP.** Pass the manifest's `mcp` to `withSky` (`withSky(app, { …, mcp: manifest.mcp })`) and it plays the
platform's MCP OAuth too: discovery (`/.well-known/oauth-*`), `/_sky/oauth/*` (register, authorize, consent, token)
and the token check on `/_mcp` and `mcp.api`, with the same `x-sky-user-token` (and older `x-sky-user-*`) headers, so
`skyUser` and `mcpIdentity` work unchanged. Connecting signs in through the page above (straight in with `DEV_SIGNIN=1` locally). Nothing is stored:
it's all signed with `SKY_SECRET`, so revoking does nothing (tokens run out: an hour, 30 days for refresh) and changing
`SKY_SECRET` ends every connection. `x-sky-*` headers sent from outside are always dropped. With static assets, add
`/_mcp`, `/_mcp/*`, `/.well-known/*` and `/_sky/*` to `run_worker_first` in your local `wrangler.jsonc`. Try it with
`npx @modelcontextprotocol/inspector` at `http://localhost:<port>/_mcp`.

**Agent apps.** An app with `mcp_client` uses the person's other apps through `/api/app/agent/*` (the platform's
docs/mcp-client.md). Running on its own there's no "Your apps" list, so name the apps it may use, each running with
its own `withSky({ mcp })`:

```bash
SKY_AGENT_APPS=[{"id":"sleektasks","name":"SleekTasks","url":"http://localhost:9001","secret":"<its SKY_SECRET>"}]
```

`/agent/apps` lists them for the signed-in person; `/agent/mcp/<id>` calls `<url>/_mcp` as them, with an access token
the stand-in signs with that app's secret (leave `secret` out when both run with `DEV_SIGNIN=1`). The app sees the
person in `x-sky-user-token` with `via: agent:<agent app name>`, as on the platform, and its own rules still apply
(e.g. whether the person is on its team).

**Gateway tools** (`@sleeksky/sky/agent`). Rather than giving the model every tool of every app up front, give it three
fixed tools and let it load an app's tools when a task needs them:

```js
import { agentGateway } from "@sleeksky/sky/agent";
const gw = agentGateway(env, { as: req, client: "SleekSite" }); // one per person and conversation
// tools for the model: gw.definitions  (apps_list, app_tools, app_call)
// when the model calls one: const result = await gw.run(name, input);
```

`apps_list` lists the account's other apps with MCP; `app_tools(app, query?)` gives one app's tools with their
schemas (cached for the gateway); `app_call(app, tool, args)` runs one as the person. Results longer than 20,000
characters are cut with a note, and errors come back as `{ error }` for the model to read. Write your own tools only
where the model would just be copying data (hundreds of records, a fixed daily flow).

## Settings (running on its own)

| Name | |
|---|---|
| `SKY_SECRET` | Secret, any long random string: signs sign-in links and codes. Required unless `DEV_SIGNIN=1` locally. |
| `OWNER_EMAILS` | Who signs in as an owner (comma separated). |
| `DEV_SIGNIN` | `1`: on `localhost`, sign in without email, as an owner. Ignored on any other address. |
| `RESEND_API_KEY`, `MAIL_FROM` | Sign-in emails and `/api/app/mail/send`, sent from `MAIL_FROM` (the platform uses `noreply+<subdomain>@mail.sleeksky.app`). Locally without them, emails are logged. Or pass `mail` to `createSky`. |
| `MAIL_CONVERSATION_DOMAIN` | `/api/app/mail/conversation/send` sends from `<from>@` this domain (the platform uses `<from>--<subdomain>@sleeksky.app`). Verify it with your mail provider, and route its mail to your app yourself if you want replies. Without it, conversational mail comes from `MAIL_FROM`. |
| `OPENROUTER_API_KEY`, `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD` | Your own service keys. Or pass `keys` to `createSky`. |
| `GOOGLE_MAPS_KEY` | The location picker. Without it, a practice map. Or pass `keys.maps` to `createSky`. |
| `CF_ACCOUNT_ID`, `CF_ANALYTICS_TOKEN`, `SKY_DATASETS` | Reading Analytics Engine; `SKY_DATASETS` maps binding to dataset (`{"PAGEVIEWS":"my_pageviews"}`). |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` | Your own OAuth clients for connections (on the platform, the platform's are used). Or pass `oauth` to `createSky`. |
| `SKY_ACCOUNT_NAME` | The account's name in init (`app.account_name`) and `myApps`, for apps that show whose they are. |
| `APP_NAME`, `APP_URL` | Shown in init and emails; the origin used when running schedules. |
| `SKY_AGENT_APPS` | For an agent app (`mcp_client`): the apps it may use here, as JSON (see **Agent apps**). Or pass `agentApps` to `createSky`. |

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
