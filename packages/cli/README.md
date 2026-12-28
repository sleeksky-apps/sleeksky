# @sleeksky/cli

Publish your app to the [SleekSky](https://apps.sleeksky.com/docs) platform.

```bash
npm i -g @sleeksky/cli        # or run it with npx @sleeksky/cli
cd my-app                      # the folder with sleeksky.json
sleeksky publish                          # publishes "version" from sleeksky.json, notes from CHANGELOG.md
```

`sleeksky.json`'s `id` says which app on SleekSky this is: the platform creates the app with that id and adds you as
one of its people, an **admin** or a **developer** (both publish; only admins promote to ga and set secrets).
`sleeksky.json` describes the package: what it needs and the `params` it takes. Products (names, prices, param values)
are made from the package in the platform admin, never by a release.

The first `publish` signs you in through the browser: it prints a link and a code and opens the page. Sign in with
the email the platform added, check the code matches and approve. The CLI then publishes that app as you for 30
days, keeping the sign-in in `~/.sleeksky/credentials.json` (readable by you only).

Commands:

- Git source: publish sends the app folder's `origin` remote as `org/name` and its HEAD commit (publish refuses uncommitted changes, before and after the build, and lists the files; release from a tag through the repo's publish workflow). The platform shows them, with the version, on every line of the app's logs.
- Release notes: `--notes "A|B"`, or else the app's `CHANGELOG.md` section for the version (`## 1.2.0`, `## [1.2.0] - 2026-12-10`), one note per list item. A release without notes publishes with a warning. Apps show them to their users with `releaseNotes(env)` from `@sleeksky/sky`.
- `sleeksky publish [--notes "A|B"] [--data-note "…"] [--security]`: publish the
  `version` in `sleeksky.json` to the **dev** channel. Build the app (the `release.build` command in `sleeksky.json`), bundle it with Wrangler, upload it and register the
  release. Versions are `MAJOR.MINOR.PATCH` and say what the release does to data: raise **PATCH** for code only,
  **MINOR** for migrations that only add, **MAJOR** for destructive ones; the platform refuses a bump that doesn't match
  the release's new migrations. A changed `sleeksky.json` ships with its release: each
  app runs under the `sleeksky.json` of the release it's on, and publish lists what changed. A release that removes a
  param, or an option of one, that a product or app is set to is refused, naming it. Migrations
  must only add to the schema unless the release is a MAJOR one; only files that are new or changed since the last
  release are checked, so a migration that already shipped isn't checked again. A MAJOR release with destructive
  migrations also needs `--data-note`: the platform installs it with the app offline, runs each such migration file as
  one batch, and offers no rollback past it. `--content` is gone and does
  nothing: product content is edited in the platform admin.
- `sleeksky promote <version> --to stg|ga [--notes "A|B"]`: move a published release forward, dev → stg → ga. Accounts
  on dev get every publish at once, stg accounts (Early access) get what's promoted to stg at once, and every account
  gets a GA release in batches. Only the app's admins promote to ga; `--notes` replaces the notes customers see (for a
  GA release: everything since the previous GA release). Promotions never go back, or to a version older than the
  channel has, and an app never moves to a lower version. `--beta` is gone.
- `sleeksky create <folder>`: start a new app (the same as `npm create @sleeksky/app <folder>`).
- `sleeksky secret set --name <NAME>` (value on standard input), `sleeksky secret clear --name <NAME>`,
  `sleeksky secret list`: the package's supplied secrets (admins set and clear them).
- `sleeksky login`, `sleeksky logout`: sign in to this app now, or forget this computer's sign-in. `--no-browser`
  prints the sign-in link without opening it.

Needs Node 20+ and Wrangler in the app's folder. `SLEEKSKY_CONSOLE` (or `--console <url>`) picks another console;
the default is `https://apps.sleeksky.com`. `SLEEKSKY_KEY` is for the platform's own CI: it skips signing in.
