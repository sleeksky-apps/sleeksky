// GitHub repositories (the platform's `github` binding; claude-artifacts/PLAN-code-repos.md): POST /_sky/github, the
// platform telling the app that a repository was taken away or that the account's GitHub connections changed. Signed
// like /_sky/users (sky-call.js); withSky serves it with the `github` option. The binding's stand-in: github-local.js.

import { SIGNATURE_HEADER, verifySkyCall } from "./sky-call.js";

export const GITHUB_PATH = "/_sky/github";
const TYPES = ["unlinked", "connection_changed"];
const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** POST /_sky/github, as withSky serves it. `github`: withSky's option ({ onEvent(env, { type, event }) }). */
export async function serveGithub(req, env, github, key, ctx) {
  if (!github || typeof github.onEvent !== "function") return new Response("Not found", { status: 404 });
  if (req.method !== "POST") return jsonRes({ ok: false, error: "Use POST." }, 405);
  const url = new URL(req.url), body = await req.text();
  if (!(await verifySkyCall(key, req.headers.get(SIGNATURE_HEADER), { method: "POST", path: url.pathname, body })))
    return jsonRes({ ok: false, error: "Bad or missing x-sky-signature." }, 401);
  let v;
  try { v = JSON.parse(body); } catch { return jsonRes({ ok: false, error: "Send JSON." }, 400); }
  if (!TYPES.includes(v?.type) || !v.event || typeof v.event !== "object") return jsonRes({ ok: false, error: "type must be unlinked or connection_changed, with event." }, 400);
  try {
    const r = await github.onEvent(env, { type: v.type, event: v.event }, ctx);
    if (r && r.ok === false) return jsonRes({ ok: false, error: String(r.error || "The app refused.") }, 422);
    return jsonRes({ ok: true });
  } catch (e) {
    // Not 2xx: the platform tries again later, so handlers must be idempotent.
    return jsonRes({ ok: false, error: String(e?.message || e).slice(0, 300) }, 500);
  }
}
