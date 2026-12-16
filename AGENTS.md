# sleeksky-packages

The SleekSky developer tools on npm, one folder each under `packages/`. None has dependencies or a build step: the
files in each folder are what's published (its `files` in `package.json`). Read `README.md`; `../AGENTS.md`
describes the local workspace (if it exists).

| Package | Folder | What it is | Tests |
|---|---|---|---|
| `@sleeksky/cli` | `packages/cli` | `sleeksky publish`, `promote`, `secret`, `create`: talks to the controller's `/api/cli/login`, `/api/releases`, `/api/packages` | `cd packages/cli && node --test test/*.test.js` |
| `@sleeksky/sky` | `packages/sky` | The SKY client apps import, and the stand-in (`/standalone`) that runs an app without the platform, with its local console (`src/local.js`) | `cd packages/sky && node --test test/*.test.js` |
| `@sleeksky/create-app` | `packages/create-app` | `npm create @sleeksky/app`: copies `template/` into a new app | none: try it (below) |
| `sleeksky` | `packages/sleeksky` | Holds the unscoped name; its `bin` points people to `@sleeksky/cli` | none |

## Rules for each package

**`@sleeksky/sky` mirrors the controller.** The stand-in answers the same calls as the platform's controller
(`sky-controller/src/sky-api.ts` and its calls into apps: schedules, `/_sky/users`, mail, phone), so apps run and test
the same way without the platform. A change to that interface lands in both, in the same piece of work: the
stand-in's behaviour, its `.d.ts` types, its `README.md` (apps' agents read it from `node_modules`) and the local
console where the platform's side is played. Update the skill's
[reference/runtime.md](https://github.com/sleeksky-apps/plugins/blob/main/skills/sleeksky/reference/runtime.md) if the
contract changed. Keep the API backward compatible within a `0.x` minor: apps pin `^0.<minor>`.

**`@sleeksky/cli` speaks the controller's API and carries its rules.**
- `lib/migrations.js` is the same check the platform runs (`sky-controller/src/migrations.ts`); the controller's
  tests compare them against the *published* CLI, so change both and publish the CLI.
- The release rules are in the `sleeksky` skill
  ([reference/releases.md](https://github.com/sleeksky-apps/plugins/blob/main/skills/sleeksky/reference/releases.md);
  enforced by `sky-controller/src/release-channels.ts`): `publish` goes to dev and refuses destructive migrations
  without a MAJOR version and `--data-note`; `promote` moves a release forward. Keep its `--help`, README and the
  skill in step.
- A change to the endpoints it calls lands in the controller first (deploy it), then here.
- It never prints or copies `~/.sleeksky/credentials.json`.

**`@sleeksky/create-app` ships a working app.** `template/` is a complete SleekSky app, including its own
`AGENTS.md` for the agents working on new apps: keep that in step with the skill. The template's `package.json`
should depend on the current `@sleeksky/sky` and `@sleeksky/cli` minor (for `0.x`, `^0.1.0` means 0.1.x only).
npm drops `.gitignore` from packages, so the template ships it as `gitignore` and `bin/create-app.js` renames it.

**`sleeksky`** only points to `@sleeksky/cli`; keep its message's command valid.

## Test before publishing

1. The package's tests (table above).
2. Try it the way people use it, from a packed copy so you test exactly what npm gets:
   `cd packages/<name> && npm pack` then, in a scratch folder outside the repo, `npm i <path to the .tgz>`.
   - **`sky`:** install the packed copy into an app (`npm i <tgz>` in `../apps/<app>`, without committing that
     change) and test the app in a browser the way the skill's
     [reference/testing.md](https://github.com/sleeksky-apps/plugins/blob/main/skills/sleeksky/reference/testing.md)
     says: sign-in, the change, and the local console at `/_sky/local`. Put the app's `package.json` and lockfile back.
   - **`create-app`:** `node packages/create-app/bin/create-app.js <scratch folder>/test-app`, then in it
     `npm install`, apply local migrations, `npm run dev`, and open it in a browser: sign in and use the notes page.
   - **`cli`:** `node packages/cli/bin/sleeksky.js --help`; anything that calls the platform, against a local
     controller (`SLEEKSKY_CONSOLE=http://localhost:8792`, see `sky-controller/AGENTS.md`).
3. `npm pack --dry-run` in the package shows the files that will ship.

## Publishing

Raising a package's `version` and pushing to `main` publishes it to npm (`.github/workflows/publish.yml`, with npm
trusted publishing; details in `README.md`). Tests run on every push and pull request. So raise a version only when
the change is ready to ship, in the same commit as the change: patch for fixes, minor for anything new (and for any
change apps must opt into). A controller change that needs a new stand-in: publish `@sleeksky/sky` first, then deploy
the controller, then raise the dependency in the apps that need it.
