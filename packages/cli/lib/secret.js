// sleeksky secret: set, clear or list a package's supplied secrets (sleeksky.json secrets of kind "supplied").
// The value is read from standard input, so it never appears in shell history or the process list.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { die, request } from "./util.js";

export async function secret(sub, args, { controller, token }) {
  let pkg = args.package;
  if (!pkg) {
    const f = join(resolve(args.app || "."), "sleeksky.json");
    if (existsSync(f)) pkg = JSON.parse(readFileSync(f, "utf8")).id;
  }
  if (!pkg) die("Run this in your app's folder (with sleeksky.json), or pass --package <id>.");
  const url = `${controller}/api/packages/${pkg}/secrets`;

  if (sub === "list") {
    const d = await request(url, { token });
    for (const s of d.secrets) console.log(`${s.name}: ${s.set ? "set" : "NOT SET"}`);
    return;
  }
  const name = args.name;
  if (!name) die(`sleeksky secret ${sub ?? "set"} needs --name <SECRET_NAME>`);
  let value = "";
  if (sub === "set") {
    if (process.stdin.isTTY) die(`Pipe the value in, e.g. printf %s "$VALUE" | sleeksky secret set --name ${name}`);
    for await (const c of process.stdin) value += c;
    value = value.replace(/\r?\n$/, "");
    if (!value) die("No value on standard input (use `sleeksky secret clear` to remove it).");
  } else if (sub !== "clear") die("Use: sleeksky secret set|clear|list");
  const d = await request(url, { method: "POST", token, json: { name, value } });
  console.log(`${name} ${d.set ? "set" : "cleared"} for ${pkg}. Live apps without their own value get it right away.`);
}
