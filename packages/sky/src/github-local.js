// The `github` binding off the platform, with the same calls and answers as the platform's (sky-controller
// src/github-rpc.ts). Local development only. What the account shares is set in the local console's Repositories tab:
// each owner there is one connected GitHub account. Code is read from GitHub itself, with GITHUB_TOKEN from .dev.vars
// when it's set (needed for private repositories; anonymous reads are limited to 60 an hour).

import { LocalError, consoleUrl, getState, knowOrigin, localMode, setState } from "./local.js";

const API = "https://api.github.com";
const refuse = (code, message) => ({ error: { code, message } });
const rid = (p) => `${p}-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
const linkView = ({ id, repo_id, full_name, private: priv, context_id, added_by, added_at }) => ({ id, repo_id, full_name, private: priv, context_id, added_by, added_at });
const repoOf = (r) => ({ id: r.id, full_name: r.full_name, private: !!r.private, description: r.description ?? null, default_branch: r.default_branch, archived: !!r.archived });
const NONE = { connections: [], repos: [], links: [] };

class GithubError extends Error { constructor(code, message) { super(message); this.code = code; } }

async function read(env, path) {
  const headers = { accept: "application/vnd.github+json", "user-agent": "SleekSky", "x-github-api-version": "2022-11-28" };
  if (env.GITHUB_TOKEN) headers.authorization = `Bearer ${env.GITHUB_TOKEN}`;
  // Redirects aren't followed: the archive's goes to another host, which must not get the token.
  const r = await fetch(API + path, { headers, redirect: "manual" }).catch(() => null);
  if (!r) throw new GithubError("github_error", "GitHub didn't answer. Try again in a moment.");
  if (r.ok || r.status === 302) return r;
  if (r.status === 429 || (r.status === 403 && r.headers.get("x-ratelimit-remaining") === "0"))
    throw new GithubError("rate_limited", `GitHub is limiting requests for this connection. Try again later.${env.GITHUB_TOKEN ? "" : " (Locally: set GITHUB_TOKEN in .dev.vars.)"}`);
  if (r.status === 404) throw new GithubError("not_found", "GitHub couldn't find that.");
  const message = (await r.json().catch(() => ({}))).message;
  throw Object.assign(new GithubError("github_error", `GitHub refused the request (${r.status}${message ? `: ${message}` : ""}).`), { status: r.status });
}

const load = async (env) => (localMode(env) ? getState(env, "github") : NONE);
const save = (env, s) => setState(env, "github", s);

async function statusOf(env, s) {
  await knowOrigin(env);
  return { connected: s.connections.some((c) => c.status === "connected"), connections: s.connections.map((c) => ({ ...c, settings_url: consoleUrl(env, "repos") })), manage_url: consoleUrl(env, "repos") };
}

/** The binding's calls. person(token) → their email, or throws: checked by the caller (standalone.js), as the platform does. */
export function githubLocal(env, person) {
  const tried = async (run) => {
    try { return await run(); } catch (e) { if (e instanceof GithubError) return refuse(e.code, e.message); throw e; }
  };
  const who = async (as) => { try { return { by: await person(as) }; } catch (e) { return refuse("user_invalid", e.message); } };
  const live = async (id) => {
    const s = await load(env), l = s.links.find((x) => x.id === id), c = l && s.connections.find((x) => x.id === l.connection_id);
    if (!c) return refuse("not_linked", "This repository isn't connected to this app any more.");
    return c.status === "suspended" ? refuse("suspended", "SleekSky is suspended on this GitHub account.") : { s, l };
  };
  return {
    async status() { return statusOf(env, await load(env)); },
    async repos({ query = "" } = {}) {
      const s = await load(env), q = String(query).trim().toLowerCase();
      const on = (r) => s.connections.find((c) => c.id === r.connection_id)?.status === "connected";
      return {
        repos: s.repos.filter((r) => on(r) && r.full_name.toLowerCase().includes(q)).sort((a, b) => a.full_name.localeCompare(b.full_name)),
        failed: s.connections.filter((c) => c.status === "suspended").map((c) => ({ login: c.login, code: "suspended", message: "SleekSky is suspended on this GitHub account." })),
      };
    },
    // No GitHub App here: repositories are shared in the local console instead.
    async connectUrl(input, as) {
      if (!/^https?:\/\//.test(String(input?.return_to ?? ""))) return refuse("bad_request", "return_to must be one of the app's own addresses.");
      const p = await who(as);
      if (p.error) return p;
      await knowOrigin(env);
      return { url: consoleUrl(env, "repos") };
    },
    async link(input, as) {
      const id = String(input?.context?.id ?? "").trim().slice(0, 100), label = String(input?.context?.label ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
      if (!id || !label || !Number.isSafeInteger(input.repo_id)) return refuse("bad_request", "connection_id, repo_id and context { id, label } are required.");
      const p = await who(as);
      if (p.error) return p;
      const s = await load(env), c = s.connections.find((x) => x.id === input.connection_id);
      if (!c) return refuse("disconnected", "That GitHub account isn't connected any more.");
      if (c.status === "suspended") return refuse("suspended", "SleekSky is suspended on this GitHub account.");
      const r = s.repos.find((x) => x.id === input.repo_id && x.connection_id === c.id);
      if (!r) return refuse("repo_not_shared", "This repository isn't shared with SleekSky on GitHub any more.");
      let l = s.links.find((x) => x.repo_id === r.id && x.context_id === id);
      if (l) l.context = label;
      else s.links.push(l = { id: rid("rl"), connection_id: c.id, repo_id: r.id, full_name: r.full_name, private: r.private, context_id: id, context: label, added_by: p.by, added_at: Date.now(), last_read_at: null });
      await save(env, s);
      return { link: linkView(l) };
    },
    async unlink(id, as) {
      if (as) { const p = await who(as); if (p.error) return p; }
      const s = await load(env);
      if (s.links.some((x) => x.id === id)) await save(env, { ...s, links: s.links.filter((x) => x.id !== id) });
      return { ok: true };
    },
    async head(id) {
      const x = await live(id);
      if (x.error) return x;
      return tried(async () => {
        const repo = repoOf(await (await read(env, `/repositories/${x.l.repo_id}`)).json());
        if (repo.full_name !== x.l.full_name || repo.private !== x.l.private) { Object.assign(x.l, { full_name: repo.full_name, private: repo.private }); await save(env, x.s); }
        let commit = null;
        try {
          const c = await (await read(env, `/repositories/${repo.id}/commits/${encodeURIComponent(repo.default_branch)}`)).json();
          commit = { sha: c.sha, date: c.commit?.committer?.date ?? null };
        } catch (e) { if (e.code !== "not_found" && e.status !== 409) throw e; } // an empty repository
        return { repo, commit };
      });
    },
    async archive(id, sha) {
      if (!/^[0-9a-f]{40}$/.test(String(sha))) return refuse("bad_request", "sha must be a full commit id.");
      const x = await live(id);
      if (x.error) return x;
      return tried(async () => {
        const to = (await read(env, `/repositories/${x.l.repo_id}/tarball/${sha}`)).headers.get("location");
        const a = to?.startsWith("https://codeload.github.com/") ? await fetch(to, { headers: { "user-agent": "SleekSky" } }).catch(() => null) : null;
        if (!a?.ok || !a.body) throw new GithubError("github_error", "GitHub didn't return the repository's code.");
        x.l.last_read_at = Date.now();
        await save(env, x.s);
        return { body: a.body };
      });
    },
  };
}

// ---------------------------------------------------------------- the local console's Repositories tab

/** Plays the account's side. tell(type, event) → an error or null: the app hears of it at POST /_sky/github. */
export async function githubAction(name, b, env, tell) {
  const s = await getState(env, "github");
  const said = (note, errors) => { const e = errors.find(Boolean); return e ? { ok: false, error: `${note} ${e} (The platform tries again for 3 days.)` } : { ok: true, note }; };
  const changed = async () => tell("connection_changed", await statusOf(env, s));
  // Ends links, saving before telling, as the platform does.
  const end = async (gone, reason) => {
    s.links = s.links.filter((l) => !gone.includes(l));
    await save(env, s);
    const out = [];
    for (const l of gone) out.push(await tell("unlinked", { link_id: l.id, repo_id: l.repo_id, full_name: l.full_name, context_id: l.context_id, reason }));
    return out;
  };
  switch (name) {
    case "repo.share": {
      const m = /^(?:https?:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(String(b.repo || "").trim());
      if (!m) throw new LocalError("Enter a repository as owner/name.");
      let r;
      try { r = repoOf(await (await read(env, `/repos/${m[1]}/${m[2]}`)).json()); }
      catch (e) { throw new LocalError(e.code === "not_found" ? `GitHub couldn't find ${m[1]}/${m[2]}.${env.GITHUB_TOKEN ? " GITHUB_TOKEN may not reach it." : " For a private repository, set GITHUB_TOKEN in .dev.vars."}` : e.message); }
      const login = r.full_name.split("/")[0], old = s.connections.find((x) => x.login === login), c = old ?? { id: rid("gc"), login, status: "connected" };
      if (!old) s.connections.push(c);
      s.repos = [...s.repos.filter((x) => x.id !== r.id), { ...r, connection_id: c.id }];
      await save(env, s);
      return said(`${r.full_name} is shared.`, [old ? null : await changed()]);
    }
    case "repo.unshare": {
      s.repos = s.repos.filter((x) => x.id !== b.id);
      return said("Not shared any more.", await end(s.links.filter((l) => l.repo_id === b.id), "not_shared"));
    }
    case "repo.unlink": return said("Removed.", await end(s.links.filter((l) => l.id === b.id), "removed"));
    case "github.status": {
      const c = s.connections.find((x) => x.id === b.id);
      if (!c) throw new LocalError("No such connection.");
      c.status = b.status === "suspended" ? "suspended" : "connected";
      await save(env, s);
      return said(`${c.login} is ${c.status}.`, [await changed()]);
    }
    case "github.disconnect": {
      s.connections = s.connections.filter((x) => x.id !== b.id);
      s.repos = s.repos.filter((x) => x.connection_id !== b.id);
      const errors = await end(s.links.filter((l) => l.connection_id === b.id), "disconnected");
      return said("Disconnected.", [...errors, await changed()]);
    }
  }
  throw new LocalError("No such action.", 404);
}
