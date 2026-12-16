# SleekSky developer tools

| Package | |
|---|---|
| [`@sleeksky/cli`](packages/cli) | `sleeksky publish`, `sleeksky secret`, `sleeksky create` |
| [`@sleeksky/create-app`](packages/create-app) | `npm create @sleeksky/app my-app`: a new app from the template |
| [`@sleeksky/sky`](packages/sky) | The SKY client, and the stand-in that lets an app run on its own with the same code |
| [`sleeksky`](packages/sleeksky) | Points to `@sleeksky/cli` |

Claude Code plugin: [sleeksky-apps/plugins](https://github.com/sleeksky-apps/plugins). Docs: https://apps.sleeksky.com/docs

## Publishing

Raising a package's `version` in its `package.json` and pushing to `main` publishes it. `.github/workflows/publish.yml`
tests every push and pull request; on `main` it publishes every package whose version isn't on npm yet, in order
(`cli` and `sky` first, since new apps depend on them, then `create-app`, then `sleeksky`), and skips the rest
(`scripts/unpublished.sh` says which). Never reuse a version: npm refuses it.

It signs in with npm trusted publishing, so there's no npm token. Set it up once per package on npmjs.com › the
package › Settings › Trusted publisher: GitHub Actions, organization `sleeksky-apps`, repository `sleeksky`, workflow
`publish.yml`, environment `npm`. Packages published this way show provenance on npm.

By hand (only if GitHub can't): `cd packages/<name> && npm publish --auth-type=web`.

`cli/lib/migrations.js` must match the platform's own check; the controller's tests compare them against the
published `@sleeksky/cli`.
