// Signing in to publish one app (sleeksky.json's id), through the browser:
//   1. make a random token here (it never leaves this computer except as the Authorization header to the console);
//   2. register it for the app (POST /api/cli/login), which gives a sign-in code and a page;
//   3. the person opens the page, signs in, checks the code and approves (they must be one of the app's people);
//   4. the token now publishes that app as them for 30 days, kept in ~/.sleeksky/credentials.json (readable by you only).
// SLEEKSKY_KEY (the platform's ADMIN_TOKEN, for its own CI) skips all of this.
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { die } from "./util.js";

const DIR = process.env.SLEEKSKY_HOME || join(homedir(), ".sleeksky");
const FILE = join(DIR, "credentials.json");

function readAll() { try { return JSON.parse(readFileSync(FILE, "utf8")); } catch { return {}; } }
function writeAll(all) {
  if (!existsSync(DIR)) mkdirSync(DIR, { recursive: true, mode: 0o700 });
  writeFileSync(FILE, JSON.stringify(all, null, 2) + "\n", { mode: 0o600 });
  chmodSync(FILE, 0o600);
}
const keyOf = (controller, pkg) => `${controller} ${pkg}`;
export const savedToken = (controller, pkg) => readAll()[keyOf(controller, pkg)] || null;
function save(controller, pkg, entry) { const all = readAll(); all[keyOf(controller, pkg)] = entry; writeAll(all); }
function forget(controller, pkg) { const all = readAll(); delete all[keyOf(controller, pkg)]; writeAll(all); }

async function call(controller, token, method, json) {
  let res;
  try {
    res = await fetch(`${controller}/api/cli/login`, {
      method, headers: { authorization: `Bearer ${token}`, ...(json ? { "content-type": "application/json" } : {}) }, body: json ? JSON.stringify(json) : undefined,
    });
  } catch (e) { die(`Couldn't reach ${controller}: ${e.message}`); }
  return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
}

function openBrowser(url) {
  const cmd = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try { spawn(cmd[0], cmd[1], { stdio: "ignore", detached: true }).on("error", () => {}).unref(); } catch {}
}

/**
 * A token that may publish the app with this id: SLEEKSKY_KEY, a saved sign-in that still works, or a new sign-in
 * through the browser. `quiet` skips the "Signed in as" line for a saved sign-in.
 */
export async function tokenFor(controller, pkg, { browser = true, quiet = false } = {}) {
  if (process.env.SLEEKSKY_KEY) return process.env.SLEEKSKY_KEY;
  if (!pkg) die('sleeksky.json needs "id": the app\'s id on SleekSky.');
  const saved = savedToken(controller, pkg);
  if (saved) {
    const r = await call(controller, saved.token, "GET");
    if (r.ok && r.data.status === "active") {
      if (!quiet) console.log(`Signed in to ${r.data.package.name} as ${r.data.email} (${r.data.role}).`);
      return saved.token;
    }
    forget(controller, pkg);
    if (r.data.error) console.log(r.data.error);
  }
  return signIn(controller, pkg, { browser });
}

/** A new sign-in: register a fresh token, send the person to approve it, wait until they do. */
export async function signIn(controller, id, { browser = true } = {}) {
  const token = "sst_" + randomBytes(32).toString("base64url");
  const r = await call(controller, token, "POST", { package: id, host: hostname() });
  if (!r.ok) die(r.data.error || `Couldn't start signing in (HTTP ${r.status}).`);
  const { code, url, expiresAt, package: pkg } = r.data;
  console.log(`\nTo publish ${pkg.name}, sign in and approve this computer:\n\n  ${url}\n\nCheck the page shows the code ${code}.${browser ? " Opening your browser …" : ""}\n`);
  if (browser) openBrowser(url);
  while (Date.now() < expiresAt) {
    await new Promise((ok) => setTimeout(ok, 2000));
    const s = await call(controller, token, "GET");
    const st = s.data.status;
    if (st === "active") {
      save(controller, id, { token, email: s.data.email, package: pkg.id, expiresAt: s.data.expiresAt });
      console.log(`Signed in to ${pkg.name} as ${s.data.email} (${s.data.role}).\n`);
      return token;
    }
    if (st === "denied") die(s.data.error || "The sign-in was turned down.");
    if (st === "expired" || (!s.ok && s.status !== 429)) break;
  }
  die("The sign-in code expired before it was approved. Run the command again.");
}

/** sleeksky logout: forget this app's sign-in here and on the console. */
export async function signOut(controller, pkg) {
  const saved = pkg && savedToken(controller, pkg);
  if (!saved) { console.log("Not signed in to this app."); return; }
  await call(controller, saved.token, "DELETE");
  forget(controller, pkg);
  console.log("Signed out.");
}
