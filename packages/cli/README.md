# @sleeksky/cli

Publish your app to the [SleekSky](https://apps.sleeksky.com/docs) platform.

```bash
npm i -g @sleeksky/cli        # or run it with npx @sleeksky/cli
export SLEEKSKY_KEY=…          # console → Developer → Team & keys
cd my-app                      # the folder with sleeksky.json
sleeksky publish --version 1.0.0 --notes "First release"
```

Commands:

- `sleeksky publish --version <v> [--notes "A|B"] [--data-note "…"] [--security] [--allow-destructive "<why>"]`:
  build the app (the `release.build` command in `sleeksky.json`), bundle it with Wrangler, upload it and register the
  release. A release whose `sleeksky.json` changed waits for the platform's review.
- `sleeksky create <folder>`: start a new app (the same as `npm create @sleeksky/app <folder>`).
- `sleeksky secret set --name <NAME>` (value on standard input), `sleeksky secret clear --name <NAME>`,
  `sleeksky secret list`: the package's supplied secrets.

Needs Node 20+ and Wrangler in the app's folder. `SLEEKSKY_CONSOLE` (or `--console <url>`) picks another console;
the default is `https://apps.sleeksky.com`.
