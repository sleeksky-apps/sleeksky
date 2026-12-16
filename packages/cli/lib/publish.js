// sleeksky publish: build an app's release, upload it to the console and register it.
// The app's sleeksky.json says what it is and which version this is ("version", like package.json's, higher than the
// last release); its "release" part says how to build it:
//   { "build": "<shell command>", "config": "<wrangler config to bundle with>", "assets_dir": "<built static files>" }
// Steps: check new or changed migrations only add to the schema (refused otherwise, unless --allow-destructive gives
// a reason; files earlier releases shipped unchanged are skipped). A release with destructive migrations is published
// as breaking: the platform installs it with the app offline, runs each such file as one batch and offers no rollback
// past it, so it needs a --data-note telling owners what changes;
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

/**
 * The migration files earlier releases shipped (file → sha256 of its text), or null when the controller can't say
 * (an older controller, or a package's first release): then every file is checked.
 */
export async function releasedMigrations(controller, token, pkg) {
  try {
    const r = await fetch(`${controller}/api/releases/${pkg}/migrations`, { headers: { authorization: `Bearer ${token}` } });
    if (!r.ok) return null;
    const { files } = await r.json();
    return files && typeof files === "object" ? files : null;
  } catch { return null; }
}

/** The migrations to check: all of them without a released list, else those not released or changed since. */
export function migrationsToCheck(migrations, released, text) {
  if (!released) return migrations;
  const sha = (s) => createHash("sha256").update(s, "utf8").digest("hex");
  return migrations.filter((f) => !released[f] || released[f] !== sha(text(f)));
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
  // Never publish uncommitted changes: the release must be traceable to a commit (checked again after the build).
  const dirty = (when) => { const g = gitSource(app); if (g.changed) die(`Uncommitted changes ${when}, so this can't be published:\n${g.changed.split("\n").slice(0, 10).map((l) => "  " + l).join("\n")}\nCommit them, then tag the release and push the tag (git tag v${version} && git push origin v${version}); the repo's publish workflow releases it.`); return g; };
  dirty("in the app folder");

  // 0. migrations must only add to the schema
  const migDir = join(app, "migrations");
  const migrations = existsSync(migDir) ? readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort() : [];
  // Only new or changed files: one that already shipped unchanged is applied everywhere, so it's not this release's risk.
  const released = await releasedMigrations(controller, token, pkg);
  const text = (f) => readFileSync(join(migDir, f), "utf8");
  const toCheck = migrationsToCheck(migrations, released, text);
  if (released && toCheck.length < migrations.length) console.log(`Checking ${toCheck.length} new or changed migration${toCheck.length === 1 ? "" : "s"} (${migrations.length - toCheck.length} already released).`);
  const problems = toCheck.flatMap((f) => checkAdditive(f, text(f)));
  const breaking = problems.length > 0;
  if (problems.length) {
    console.error(`${problems.length} migration statement${problems.length === 1 ? " isn't" : "s aren't"} additive:`);
    for (const p of problems) console.error(`  ${p.file} #${p.statement}: ${p.reason}\n      ${p.sql}`);
    // Versioning: a destructive migration needs a MAJOR release (x.0.0). The platform checks the bump against the last
    // release too (sky-controller release-channels.ts versionBumpCheck).
    if (!/^\d+\.0\.0$/.test(version) && typeof args["allow-destructive"] !== "string")
      die(`\nApps run old code against the new schema during an update, and rollbacks keep the schema.\nAdd instead of changing (new column or table), or make this a MAJOR release (raise the first number: ${String(version).split(".")[0] * 1 + 1}.0.0).`);
    if (!args["data-note"] || typeof args["data-note"] !== "string")
      die("\nA release with destructive migrations is breaking: it can't be rolled back. Pass --data-note \"<what changes for owners>\".");
    console.error("Continuing as a destructive MAJOR release (no pin-back past it).");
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
  // Which @sleeksky/sky the bundle was built with (the one installed in the app), so the platform can tell apps that
  // can't yet check tokens signed with a newer master key (sky-controller: claude-artifacts/PLAN-rotatable-keys.md).
  let skyVersion = null;
  for (let d = resolve(app); ; d = resolve(d, "..")) {
    const f = join(d, "node_modules", "@sleeksky", "sky", "package.json");
    if (existsSync(f)) { try { skyVersion = JSON.parse(readFileSync(f, "utf8")).version || null; } catch { /* unreadable */ } break; }
    if (resolve(d, "..") === d) break;
  }
  // The git repo ("org/name") and commit it was built from, so each app's logs say where its code lives.
  const git = dirty("after the build (it changed tracked files; use npm ci, not npm install, in release.build)");
  // Release notes, shown in the console and to the app's users (releaseNotes in @sleeksky/sky): --notes "A|B", or the
  // app's CHANGELOG.md section for this version.
  let notes = String(args.notes || "").split("|").map((x) => x.trim()).filter(Boolean);
  if (!notes.length && existsSync(join(app, "CHANGELOG.md"))) {
    notes = changelogNotes(readFileSync(join(app, "CHANGELOG.md"), "utf8"), version);
    if (notes.length) console.log(`Release notes from CHANGELOG.md (${notes.length}).`);
  }
  if (!notes.length) console.warn(`Warning: no release notes. Add a "## ${version}" section to CHANGELOG.md, or pass --notes "First change|Second change". The app's users see them under "What's new".`);
  const body = await request(`${controller}/api/releases`, {
    method: "POST", token,
    json: {
      notes: notes.join("\n"), dataNote: args["data-note"] || null, security: !!args.security, notDestructive: !!args["not-destructive"], content: !!args.content, breaking,
      migrations, mainModule: main, modules, compatibilityDate: cfg.compatibility_date, compatibilityFlags: cfg.compatibility_flags || [],
      manifest, assets: manifest.assets ? assets : null, skyVersion, gitRepo: git.repo, gitCommit: git.commit,
    },
  });
  console.log(`${manifest.name} ${version} published to dev on ${controller}${body.message ? `. ${body.message}` : "."}`);
  if (body.warning) for (const w of String(body.warning).split("\n")) console.warn(`Warning: ${w}`);
  console.log(`Accounts on the dev channel get it now. Promote it with: sleeksky promote ${version} --to stg`);
}

/**
 * The app's git origin as "org/name" (GitHub, GitLab or any host; https or ssh remotes) and its HEAD commit. Nulls when
 * the folder isn't a git repo or has no origin. `changed`: `git status --porcelain` (publish refuses when it isn't empty).
 */
export function gitSource(dir) {
  const git = (...a) => { try { return execFileSync("git", a, { cwd: dir, stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return ""; } };
  const head = git("rev-parse", "HEAD"), changed = head ? git("status", "--porcelain") : "";
  return { repo: repoName(git("remote", "get-url", "origin")), commit: head || null, changed };
}
/** "git@github.com:org/name.git", "https://github.com/org/name", "ssh://git@host/org/name.git" → "org/name". */
export function repoName(url) {
  const m = /[:/]([^/:]+\/[^/]+?)(?:\.git)?\/?$/.exec(String(url || "").trim());
  return m ? m[1] : null;
}

/**
 * The notes for `version` in a CHANGELOG.md: the section under a heading naming it ("## 1.2.0", "## [1.2.0] - 2026-12-10",
 * "## v1.2.0 (unreleased)"), up to the next heading of the same or a higher level. Its list items, one note each (or its
 * lines, if it has no list). Empty when there is no such section.
 */
export function changelogNotes(text, version) {
  const lines = String(text).split(/\r?\n/);
  const esc = version.replace(/\./g, "\\.");
  const head = new RegExp(`^(#{1,6})\\s*\\[?v?${esc}\\]?(?![\\d.])`);
  const start = lines.findIndex((l) => head.test(l));
  if (start < 0) return [];
  const level = head.exec(lines[start])[1].length;
  const body = [];
  for (const l of lines.slice(start + 1)) {
    const h = /^(#{1,6})\s/.exec(l);
    if (h && h[1].length <= level) break;
    body.push(l);
  }
  const items = [];
  for (const l of body) {
    const m = /^\s{0,3}[-*+]\s+(.*)$/.exec(l);
    if (m) items.push(m[1].trim());
    else if (items.length && /^\s{2,}\S/.test(l) && !/^#/.test(l.trim())) items[items.length - 1] += " " + l.trim();
  }
  const out = items.length ? items : body.map((l) => l.trim()).filter((l) => l && !/^#/.test(l));
  return out.map((n) => n.slice(0, 500)).slice(0, 50);
}

/**
 * `sleeksky promote <version> --to stg|ga [--notes "…"]`: move a published release to the next channel. dev → stg →
 * ga, forward only; the same bundle moves, nothing is rebuilt. Only the package's admins promote to ga; --notes
 * replaces the release notes customers see (for ga: everything since the previous GA release).
 */
export async function promote(version, args, { controller, token, pkg }) {
  if (!/^\d+\.\d+\.\d+$/.test(String(version || ""))) die("Usage: sleeksky promote <version> --to stg|ga [--notes \"A|B\"]");
  const to = args.to;
  if (to !== "stg" && to !== "ga") die("Say where to: --to stg or --to ga.");
  const notes = typeof args.notes === "string" ? args.notes.split("|").map((x) => x.trim()).filter(Boolean).join("\n") : undefined;
  await request(`${controller}/api/releases/${pkg}/${version}/promote`, { method: "POST", token, json: { to, notes, override: !!args.hotfix } });
  console.log(`${pkg} ${version} is on ${to}.${to === "stg" ? " Accounts on stg get it now." : " GA apps get it in batches over three days."}`);
}
