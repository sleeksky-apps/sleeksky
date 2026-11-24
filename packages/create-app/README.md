# @sleeksky/create-app

Start a new [SleekSky](https://apps.sleeksky.com/docs) app:

```bash
npm create @sleeksky/app my-app
# or, with the CLI: sleeksky create my-app
```

It makes a Cloudflare Worker with a `sleeksky.json` manifest, a D1 database, sign-in with the platform, an hourly
schedule and a small notes page. `--name "My App"` and `--id my-app` set its name and package id.
