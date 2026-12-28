# {{name}}

A [SleekSky](https://apps.sleeksky.com/docs) app: one Cloudflare Worker. On the platform each customer gets their own
copy, with its own database, at `<name>.sleeksky.app`.

```bash
npm install
npm run dev          # http://localhost:8787: "Sign in" signs you in as a local developer (DEV_SIGNIN=1)
```

## What's here

| File | |
|---|---|
| `sleeksky.json` | The manifest: what the app is, what it uses (a D1 database), sign-in with the platform and an hourly schedule. Products are made from it in the platform admin. |
| `wrangler.jsonc` | Running on its own (local development, or your own deploy): `SKY` bound to this Worker's own `Sky` stand-in, and a cron for the schedules. On the platform, SleekSky supplies the bindings. |
| `src/index.js` | The app: `/_health`, `/_sky/tick` (the schedule), platform sign-in (`/auth/start`, `/auth/callback`), and a small notes page. The same code runs on the platform and on its own ([`@sleeksky/sky`](https://www.npmjs.com/package/@sleeksky/sky)). |
| `migrations/` | The database schema. Migrations may only add (new tables and columns). |

## Deploy it on your own

```bash
npx wrangler d1 create {{id}}         # then put its id in wrangler.jsonc
npx wrangler secret put SKY_SECRET    # any long random string: signs the sign-in links
npx wrangler secret put RESEND_API_KEY
npx wrangler deploy --var OWNER_EMAILS:you@example.com --var MAIL_FROM:"{{name}} <signin@example.com>"
```

`DEV_SIGNIN=1` only works on `localhost`; deployed, people sign in with an emailed link and the emails in
`OWNER_EMAILS` are owners.

## Publish

The platform creates your app on SleekSky with the `id` in `sleeksky.json` and adds you to it by email. Then:

```bash
npx sleeksky publish
```

It publishes the `version` in `sleeksky.json`: raise it before each release, and add a `## <version>` section to
`CHANGELOG.md` with what changed. Those are the release notes: shown in the console and, through `releaseNotes(env)`,
to your app's users (or pass `--notes "First change|Second change"` instead). The first time, it opens a page in your browser: sign in with the email the platform added, check the code matches
your terminal, and approve. The sign-in lasts 30 days.

Each release goes to the dev channel first. People can set the app up once the platform makes a product from it.
