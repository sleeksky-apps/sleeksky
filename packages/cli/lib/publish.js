// sleeksky publish: build an app's release, upload it to the console and register it.
// The app's sleeksky.json says what it is and which version this is ("version", like package.json's, higher than the
// last release); its "release" part says how to build it:
//   { "build": "<shell command>", "config": "<wrangler config to bundle with>", "assets_dir": "<built static files>" }
// Steps: check migrations only add to the schema (refused otherwise, unless --allow-destructive gives a reason);
// build; `wrangler deploy --dry-run --outdir` for the modules; upload modules, migrations and static files
// (PUT <console>/api/releases/<package>/<version>/<file>); register (POST <console>/api/releases).
// The token is the person's sign-in for this app (auth.js). If sleeksky.json differs from the approved manifest, the
// release waits for the platform's review, unless the person is an admin of the app.
import { createHash } from "node:crypto";
import { execFileSync, execSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, relative, resolve, sep } from "node:path";
import { checkAdditive } from "./migrations.js";
import { die, request } from "./util.js";

/** What's wrong with sleeksky.json's version, if anything. */
export function versionProblem(manifest) {
  if (manifest.version === undefined) return 'sleeksky.json needs "version" (like 1.0.0 or 2026.11.3): the release to publish. Raise it for each release.';
  if (!/^\d{1,4}\.\d{1,3}\.\d{1,4}$/.test(String(manifest.version))) return `sleeksky.json's "version" is ${JSON.stringify(manifest.version)}: it must look like 1.0.0 or 2026.11.3.`;
  return null;
}

export async function publish(args, { controller, token }) {
  const app = resolve(args.app || ".");
  const readJsonc = (f) => JSON.parse(readFileSync(f, "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/,\s*([}\]])/g, "$1"));
  if (!existsSync(join(app, "sleeksky.json"))) die(`No sleeksky.json in ${app}`);
  const manifest = JSON.parse(readFileSync(join(app, "sleeksky.json"), "utf8"));
  const version = versionProblem(manifest) ? die(versionProblem(manifest)) : manifest.version;
  const pkg = manifest.id;
  const relCfg = manifest.release || {};
  if (!pkg) die("sleeksky.json needs an id");

  // 0. migrations must only add to the schema
  const migDir = join(app, "migrations");
  const migrations = existsSync(migDir) ? readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort() : [];
  const problems = migrations.flatMap((f) => checkAdditive(f, readFileSync(join(migDir, f), "utf8")));
  if (problems.length) {
    console.error(`${problems.length} migration statement${problems.length === 1 ? " isn't" : "s aren't"} additive:`);
    for (const p of problems) console.error(`  ${p.file} #${p.statement}: ${p.reason}\n      ${p.sql}`);
    if (typeof args["allow-destructive"] !== "string")
      die("\nApps run old code against the new schema during an update, and rollbacks keep the schema.\nAdd instead of changing (new column or table), or pass --allow-destructive \"<reason>\" if this is safe.");
    console.error(`Continuing: --allow-destructive "${args["allow-destructive"]}"`);
  }

  // 1. build and bundle
  if (relCfg.build) { console.log(`Building: ${relCfg.build}`); execSync(relCfg.build, { cwd: app, stdio: ["ignore", "inherit", "inherit"] }); }
  const config = relCfg.config ? join(app, relCfg.config) : join(app, "wrangler.jsonc");
  const out = mkdtempSync(join(tmpdir(), `${pkg}-release-`));
  console.log(`Bundling ${pkg} …`);
  execFileSync("npx", ["wrangler", "deploy", "--dry-run", "--outdir", out, "-c", config], { cwd: app, stdio: ["ignore", "pipe", "inherit"] });
  // Modules can sit in subfolders (e.g. code-split chunks in assets/); their names keep the relative path.
  const walkOut = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walkOut(p) : [relative(out, p).split(sep).join("/")]; });
  const files = walkOut(out).filter((f) => !f.endsWith(".map") && f !== "README.md" && !f.endsWith(".json"));
  if (!files.length) die("wrangler produced no modules");
  const typeOf = (f) => (f.endsWith(".js") || f.endsWith(".mjs")) ? "application/javascript+module" : f.endsWith(".wasm") ? "application/wasm" : "text/plain";
  const modules = files.map((name) => ({ name, type: typeOf(name) }));
  const main = modules.find((m) => m.name === "index.js") ? "index.js" : modules[0].name;
  // Compatibility date and flags from the app's wrangler config (.json, .jsonc or .toml).
  const readToml = (f) => {
    const t = readFileSync(f, "utf8");
    const date = /^\s*compatibility_date\s*=\s*"([^"]+)"/m.exec(t)?.[1];
    const flags = /^\s*compatibility_flags\s*=\s*\[([^\]]*)\]/m.exec(t)?.[1];
    return { compatibility_date: date, compatibility_flags: flags ? [...flags.matchAll(/"([^"]+)"/g)].map((m) => m[1]) : [] };
  };
  const cfg = config.endsWith(".toml") ? readToml(config) : config.endsWith(".json") ? JSON.parse(readFileSync(config, "utf8")) : readJsonc(config);

  // static files: path → { hash, size }; the same content is uploaded once
  const assets = {}, blobs = new Map();
  if (manifest.assets) {
    const dir = join(app, relCfg.assets_dir || "dist/client");
    const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
    for (const f of walk(dir)) {
      const path = "/" + relative(dir, f).split(sep).join("/");
      if (path.endsWith("/.assetsignore") || path.startsWith("/.wrangler")) continue;
      const body = readFileSync(f);
      // Like wrangler: the file's base64 plus its extension (the same bytes served as another type get their own hash).
      const hash = createHash("sha256").update(body.toString("base64") + extname(f).slice(1)).digest("hex").slice(0, 32);
      assets[path] = { hash, size: body.length };
      blobs.set(hash, f);
    }
    console.log(`  ${Object.keys(assets).length} static files`);
  }

  // 2. upload
  const put = async (key, file) => {
    const url = `${controller}/api/releases/${pkg}/${version}/${key.split("/").map(encodeURIComponent).join("/")}`;
    await request(url, { method: "PUT", token, body: readFileSync(file), headers: { "content-type": "application/octet-stream" } });
  };
  const uploads = [
    ...modules.map((m) => [`modules/${m.name}`, join(out, m.name)]),
    ...migrations.map((f) => [`migrations/${f}`, join(migDir, f)]),
    ...[...blobs].map(([hash, f]) => [`assets/${hash}`, f]),
  ];
  console.log(`Uploading ${uploads.length} files to ${controller} …`);
  for (let i = 0; i < uploads.length; i += 6) await Promise.all(uploads.slice(i, i + 6).map(([k, f]) => put(k, f)));
  rmSync(out, { recursive: true, force: true });

  // 3. register
  const body = await request(`${controller}/api/releases`, {
    method: "POST", token,
    json: {
      notes: String(args.notes || "").split("|").join("\n"), dataNote: args["data-note"] || null, security: !!args.security,
      migrations, mainModule: main, modules, compatibilityDate: cfg.compatibility_date, compatibilityFlags: cfg.compatibility_flags || [],
      manifest, assets: manifest.assets ? assets : null,
    },
  });
  console.log(`${manifest.name} ${version} registered with ${controller}${body.message ? `. ${body.message}` : "."}`);
}
