# {{name}}

A [SleekSky](https://apps.sleeksky.com/docs) app: one Cloudflare Worker. On the platform each customer gets their own
copy, with its own database, at `<name>.sleeksky.app`.

```bash
npm install
npm run dev          # http://localhost:8787, signed in as a local developer
```

## What's here

| File | |
|---|---|
| `sleeksky.json` | The manifest: what the app is, what it uses (a D1 database), sign-in with the platform, an hourly schedule, and the product it's sold as. The platform reviews it. |
| `wrangler.jsonc` | Local development. On the platform, SleekSky supplies the bindings. |
| `src/index.js` | The app: `/_health`, `/_platform/tick` (the schedule), platform sign-in (`/auth/start`, `/auth/callback`), and a small notes page. |
| `migrations/` | The database schema. Migrations may only add (new tables and columns). |

## Publish

Get a publish key in the console (**Developer → Team & keys**), then:

```bash
SLEEKSKY_KEY=<your key> npx sleeksky publish --version 1.0.0 --notes "First release"
```

The first release waits for the platform's review. Once approved, your product appears on the new-app page.
