# {{name}}: notes for AI coding agents

This is a SleekSky app: one Cloudflare Worker that each customer gets their own copy of. `sleeksky.json` is its
manifest. Docs: https://apps.sleeksky.com/docs (manifest, runtime, sky-api, sign-in).
With Claude Code, the `sleeksky` plugin has the full guide:
`/plugin marketplace add sleeksky-apps/plugins`, then `/plugin install sleeksky@sleeksky`.

Rules:
- The same code runs on the platform and on its own. Talk to the platform only over `env.SKY` (no keys), with
  `sky(env, path, { body })` and `skyInfo(env)` (cached init) from `@sleeksky/sky`. Running on its own, SKY is this
  Worker's own `Sky` entrypoint (`@sleeksky/sky/standalone`, bound in `wrangler.jsonc`), so never branch on
  `APP_ID`/`SKY`; what really differs comes from init's `managed`.
- Migrations in `migrations/` only add: new tables, nullable or defaulted columns, indexes. Never drop or rename.
- Keep `GET /_health` and each schedule's `/_sky/...` path working. Scheduled work goes in `schedules` in
  `sleeksky.json`; the `wrangler.jsonc` cron only runs them when the app runs on its own (`withSky`). No routes or
  `workers_dev`.
- Owners come from platform sign-in (`owner: true`). Never add a "first user is admin" path.
- To know the owner before their first visit (for example so an assistant can act for them right away), set
  `"users_endpoint": true` in `sleeksky.json` and pass `withSky(app, { users: { async upsert(env, { email, name, role })
  { ...; return { ok: true }; } } })` (`@sleeksky/sky` 0.10+). `role` is the platform role (`owner`/`staff`/`member`);
  map it to yours, idempotently, reusing your sign-in upsert. Keep join-on-sign-in: the push can fail.
- New hosts to fetch go in `egress`, new keys in `secrets`, new storage in `resources`: each is a manifest change
  that reaches an app with the release. What it's sold as (products, prices) isn't in `sleeksky.json`.
- Publish: raise `version` in `sleeksky.json`, then `npx sleeksky publish`. The first publish opens the browser for the person to sign in and
  approve (`--no-browser` prints the link). Never change `id`, and never print or copy `~/.sleeksky/credentials.json`.
