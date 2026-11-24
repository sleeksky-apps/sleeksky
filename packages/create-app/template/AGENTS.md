# {{name}}: notes for AI coding agents

This is a SleekSky app: one Cloudflare Worker that each customer gets their own copy of. `sleeksky.json` is its
manifest, which the platform reviews. Docs: https://apps.sleeksky.com/docs (manifest, runtime, sky-api, sign-in).
With Claude Code, the `sleeksky` plugin has the full guide:
`/plugin marketplace add sleeksky-apps/plugins`, then `/plugin install sleeksky@sleeksky`.

Rules:
- Platform code runs only when both `env.APP_ID` and `env.SKY` are set; `npm run dev` must work without them.
- Talk to the platform only with `env.SKY.fetch("https://sky/...")` (no keys). Cache `GET /api/app/init` for `ttl`.
- Migrations in `migrations/` only add: new tables, nullable or defaulted columns, indexes. Never drop or rename.
- Keep `GET /_health` and each schedule's `/_platform/...` path working. No crons, routes or `workers_dev` in
  `wrangler.jsonc`; use `schedules` in `sleeksky.json`.
- Owners come from platform sign-in (`owner: true`). Never add a "first user is admin" path.
- New hosts to fetch go in `egress`, new keys in `secrets`, new storage in `resources`: each is a manifest change
  that the platform reviews.
- Publish: `SLEEKSKY_KEY=<key> npx sleeksky publish --version <v>`. Never print, commit or write down the key.
