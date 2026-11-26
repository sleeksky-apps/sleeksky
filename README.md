# SleekSky developer tools

| Package | |
|---|---|
| [`@sleeksky/cli`](packages/cli) | `sleeksky publish`, `sleeksky secret`, `sleeksky create` |
| [`@sleeksky/create-app`](packages/create-app) | `npm create @sleeksky/app my-app`: a new app from the template |
| [`@sleeksky/sky`](packages/sky) | The SKY client, and the stand-in that lets an app run on its own with the same code |
| [`sleeksky`](packages/sleeksky) | Points to `@sleeksky/cli` |

Claude Code plugin: [sleeksky-apps/plugins](https://github.com/sleeksky-apps/plugins). Docs: https://apps.sleeksky.com/docs

## Publishing

Publish `cli` and `sky` first (new apps depend on them), then `create-app`, then `sleeksky`:

```bash
cd packages/cli && npm publish
```

Bump `version` in the package's `package.json` for each new publish. `cli/lib/migrations.js` must match the
platform's own check; the controller's tests compare them against the published `@sleeksky/cli`.
