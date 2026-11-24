#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { publish } from "../lib/publish.js";
import { secret } from "../lib/secret.js";
import { die, parseArgs } from "../lib/util.js";

const HELP = `sleeksky: publish apps to the SleekSky platform

Usage
  sleeksky create <folder> [--name "My App"] [--id my-app]   start a new app
  sleeksky publish --version <v> [--notes "A|B"] [--data-note "…"] [--security] [--allow-destructive "<why>"] [--app <dir>]
  sleeksky secret set --name <NAME>     (value on standard input)
  sleeksky secret clear --name <NAME>
  sleeksky secret list

Run it in your app's folder (the one with sleeksky.json), or pass --app <dir>.

Environment
  SLEEKSKY_KEY       your publish key (console → Developer → Team & keys)
  SLEEKSKY_CONSOLE   the console to publish to (default https://apps.sleeksky.com); or --console <url>

Docs: https://apps.sleeksky.com/docs`;

const { command, args } = parseArgs(process.argv.slice(2));
if (args.version === true || command === "version") { console.log(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version); process.exit(0); }
if (!command || command === "help" || args.help) { console.log(HELP); process.exit(0); }
if (command === "create") {
  // The template lives in @sleeksky/create-app (npm create @sleeksky/app), so both make the same app.
  const r = spawnSync("npx", ["--yes", "@sleeksky/create-app@latest", ...process.argv.slice(3)], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}

const controller = String(args.console || process.env.SLEEKSKY_CONSOLE || "https://apps.sleeksky.com").replace(/\/$/, "");
const token = process.env.SLEEKSKY_KEY;
if (!token) die("Set SLEEKSKY_KEY to your publish key (console → Developer → Team & keys).");
const ctx = { controller, token };

if (command === "publish") await publish(args, ctx);
else if (command === "secret") await secret(process.argv.slice(3).find((x) => !x.startsWith("--")), args, ctx);
else die(`Unknown command: ${command}\n\n${HELP}`);
