# @sleeksky/cli

Publish your app to the [SleekSky](https://apps.sleeksky.com/docs) platform.

```bash
npm i -g @sleeksky/cli        # or run it with npx @sleeksky/cli
cd my-app                      # the folder with sleeksky.json
sleeksky publish                          # publishes "version" from sleeksky.json, notes from CHANGELOG.md
```

`sleeksky.json`'s `id` says which app on SleekSky this is: the platform creates the app with that id and adds you as
one of its people, an **admin** (sleeksky.json changes go live without review) or a **developer**
(they wait for the platform's review).

The first `publish` signs you in through the browser: it prints a link and a code and opens the page. Sign in with
the email the platform added, check the code matches and approve. The CLI then publishes that app as you for 30
days, keeping the sign-in in `~/.sleeksky/credentials.json` (readable by you only).

Commands:

- Release notes: `--notes "A|B"`, or else the app's `CHANGELOG.md` section for the version (`## 1.2.0`, `## [1.2.0] - 2026-12-10`), one note per list item. A release without notes publishes with a warning. Apps show them to their users with `releaseNotes(env)` from `@sleeksky/sky`.
- `sleeksky publish [--notes "A|B"] [--data-note "…"] [--security] [--beta] [--content] [--allow-destructive "<why>"]`: publish the
  `version` in `sleeksky.json` (like package.json's; raise it for each release, it must be higher than the last). Build the app (the `release.build` command in `sleeksky.json`), bundle it with Wrangler, upload it and register the
  release. `--beta` publishes it as a beta: only accounts that turned on beta access get it, until you make it
  generally available (Make GA on the package's Releases page). A release whose `sleeksky.json` changed waits for the platform's review. Migrations must only add to
  the schema; only files that are new or changed since the last release are checked, so a migration that already
  shipped doesn't need `--allow-destructive` again. A release that needs `--allow-destructive` is published as
  breaking and also needs `--data-note`: the platform installs it with the app offline, runs each such migration file as
  one batch, and offers no rollback past it. The platform can edit your products' content (names, descriptions,
  features, links, icon) and set a variant's price on its new-app page; a release keeps those edits unless you pass
  `--content`, which makes `sleeksky.json`'s content and prices replace them once the release's manifest is approved. New products and variants always
  start from `sleeksky.json`.
- `sleeksky create <folder>`: start a new app (the same as `npm create @sleeksky/app <folder>`).
- `sleeksky secret set --name <NAME>` (value on standard input), `sleeksky secret clear --name <NAME>`,
  `sleeksky secret list`: the package's supplied secrets (admins set and clear them).
- `sleeksky login`, `sleeksky logout`: sign in to this app now, or forget this computer's sign-in. `--no-browser`
  prints the sign-in link without opening it.

Needs Node 20+ and Wrangler in the app's folder. `SLEEKSKY_CONSOLE` (or `--console <url>`) picks another console;
the default is `https://apps.sleeksky.com`. `SLEEKSKY_KEY` is for the platform's own CI: it skips signing in.
