#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { promote, publish, versionProblem } from "../lib/publish.js";
import { secret } from "../lib/secret.js";
import { signOut, tokenFor } from "../lib/auth.js";
import { die, parseArgs } from "../lib/util.js";

const HELP = `sleeksky: publish apps to the SleekSky platform

Usage
  sleeksky create <folder> [--name "My App"] [--id my-app]   start a new app
  sleeksky publish [--notes "A|B"] [--data-note "…"] [--security] [--content] [--app <dir>]
                                        publishes the "version" in sleeksky.json to the dev channel;
                                        raise PATCH for code only, MINOR for migrations that add,
                                        MAJOR for destructive ones (needs --data-note);
                                        --content: its products' names, descriptions and features replace
                                        what the platform edited on the new-app page
  sleeksky promote <version> --to stg|ga [--notes "A|B"]
                                        move a release to the next channel (dev → stg → ga);
                                        only the app's admins promote to ga
  sleeksky secret set --name <NAME>     (value on standard input; app admins only)
  sleeksky secret clear --name <NAME>
  sleeksky secret list
  sleeksky login                        sign in to publish this app (publish does it when needed)
  sleeksky logout                       forget this computer's sign-in for this app
  sleeksky --version                    this CLI's version

Run it in your app's folder (the one with sleeksky.json), or pass --app <dir>. sleeksky.json's "id" says which
app on SleekSky it is: the platform creates the app and adds you as one of its people.

Signing in: the first time, publish opens a page in your browser (--no-browser just prints it). Sign in with the
email the platform added, check the code matches and approve. The sign-in lasts 30 days, kept in ~/.sleeksky.

Environment
  SLEEKSKY_CONSOLE   the console to publish to (default https://apps.sleeksky.com); or --console <url>
  SLEEKSKY_KEY       the platform's own token, for its CI (skips signing in)

Docs: https://apps.sleeksky.com/docs/releases`;

const { command, args } = parseArgs(process.argv.slice(2));
if (typeof args.version === "string") die(`--version is gone: put "version": "${args.version}" in sleeksky.json and run sleeksky publish.`);
if (args.version === true || command === "version") { console.log(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version); process.exit(0); }
if (!command || command === "help" || args.help) { console.log(HELP); process.exit(0); }
if (command === "create") {
  // The template lives in @sleeksky/create-app (npm create @sleeksky/app), so both make the same app.
  const r = spawnSync("npx", ["--yes", "@sleeksky/create-app@latest", ...process.argv.slice(3)], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}

const controller = String(args.console || process.env.SLEEKSKY_CONSOLE || "https://apps.sleeksky.com").replace(/\/$/, "");
const manifestFile = join(resolve(args.app || "."), "sleeksky.json");
const manifest = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, "utf8")) : null;
const needApp = () => { if (!manifest) die(`No sleeksky.json in ${resolve(args.app || ".")}. Run this in your app's folder, or pass --app <dir>.`); return manifest; };
const browser = !args["no-browser"];

if (args.beta) die("--beta is gone: every publish goes to the dev channel. Then run sleeksky promote <version> --to stg.");
if (command === "publish") { if (versionProblem(needApp())) die(versionProblem(manifest)); await publish(args, { controller, token: await tokenFor(controller, manifest.id, { browser }) }); }
else if (command === "secret") {
  const token = process.env.SLEEKSKY_KEY || (await tokenFor(controller, needApp().id, { browser }));
  await secret(process.argv.slice(3).find((x) => !x.startsWith("--")), args, { controller, token });
}
else if (command === "promote") {
  const m = needApp();
  await promote(process.argv.slice(3).find((x) => !x.startsWith("--") && /^\d/.test(x)), args, { controller, pkg: m.id, token: process.env.SLEEKSKY_KEY || (await tokenFor(controller, m.id, { browser })) });
}
else if (command === "login") { const m = needApp(); await tokenFor(controller, m.id, { browser }); }
else if (command === "logout") await signOut(controller, needApp().id);
else die(`Unknown command: ${command}\n\n${HELP}`);
