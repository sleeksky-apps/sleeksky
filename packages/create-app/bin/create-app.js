#!/usr/bin/env node
// npm create @sleeksky/app <folder> [-- --name "My App" --id my-app]
// Also run by `sleeksky create <folder>`. Copies template/ into a new folder, filling in the app's id and name.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";

const argv = process.argv.slice(2);
const opt = (k) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const dirArg = argv.find((x, i) => !x.startsWith("--") && !argv[i - 1]?.startsWith("--"));
if (!dirArg || argv.includes("--help")) {
  console.log("Usage: npm create @sleeksky/app <folder> [-- --name \"My App\" --id my-app]\n   or: sleeksky create <folder> [--name \"My App\"] [--id my-app]");
  process.exit(dirArg ? 0 : 1);
}
const dir = resolve(dirArg);
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "").slice(0, 31);
const id = opt("id") || slug(basename(dir));
const name = opt("name") || basename(dir).replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
if (!/^[a-z][a-z0-9-]{1,30}$/.test(id)) { console.error(`"${id}" can't be an app id: lowercase letters, digits and dashes, starting with a letter. Pass --id.`); process.exit(1); }
if (existsSync(dir) && readdirSync(dir).length) { console.error(`${dirArg} already exists and isn't empty.`); process.exit(1); }

const tpl = new URL("../template/", import.meta.url).pathname;
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
for (const f of walk(tpl)) {
  // npm leaves .gitignore out of packages, so the template ships it as gitignore.
  const rel = relative(tpl, f).replace(/^gitignore$/, ".gitignore");
  const out = join(dir, rel);
  mkdirSync(join(out, ".."), { recursive: true });
  writeFileSync(out, readFileSync(f, "utf8").replaceAll("{{id}}", id).replaceAll("{{name}}", name.replace(/"/g, "'")));
}
console.log(`Created ${name} (id ${id}) in ${relative(process.cwd(), dir) || "."}

Next:
  cd ${relative(process.cwd(), dir) || "."}
  npm install
  npm run dev                         # try it at http://localhost:8787

When it's ready (the platform creates the app with id ${id} on SleekSky and adds you to it):
  npx sleeksky publish   # publishes "version" from sleeksky.json; opens your browser to sign in the first time

Docs: https://apps.sleeksky.com/docs`);
