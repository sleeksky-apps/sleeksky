// The team vs app users (team.js), the new /_sky/users ops and GET /_sky/roles (sky-call.js).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { applyTeam, mayChangeRole, rolesAnswer, startingRole, teamValue } from "../src/team.js";
import { signSkyCall, usersBody } from "../src/sky-call.js";

register("./stubs/hooks.mjs", import.meta.url);
let withSky;
before(async () => ({ withSky } = await import("../src/standalone.js")));

const roles = { list: [{ id: "editor", name: "Editor" }, { id: "admin", name: "Admin", top: true }, { id: "viewer", name: "Viewer" }] };
const T = (account_role, extra = {}) => ({ account_role, access: true, initial_role: null, ...extra });

test("teamValue", () => {
  assert.equal(teamValue(null), null);
  assert.deepEqual(teamValue(T("member")), T("member"));
  assert.equal(typeof teamValue({ account_role: "boss", access: true }), "string");
  assert.equal(typeof teamValue({ account_role: "member" }), "string");
});

test("rolesAnswer: dedupes, one top, bad ids dropped", () => {
  const r = rolesAnswer({ list: [...roles.list, { id: "editor" }, { id: "x y" }, { id: "boss", top: true }] }).team_roles;
  assert.deepEqual(r.map((x) => x.id), ["editor", "admin", "viewer", "boss"]);
  assert.equal(r.filter((x) => x.top).length, 1);
});

test("startingRole", () => {
  assert.equal(startingRole(roles, T("owner")), "admin");
  assert.equal(startingRole(roles, T("admin")), "admin");
  assert.equal(startingRole(roles, T("member")), "editor");
  assert.equal(startingRole(roles, T("member", { initial_role: "viewer" })), "viewer");
  assert.equal(startingRole(roles, T("member", { initial_role: "nope" })), "editor");
  assert.equal(startingRole({ ...roles, fromPlatform: () => "viewer" }, T("member")), "viewer");
  assert.equal(startingRole(roles, null), null);
  assert.equal(startingRole({ list: [] }, T("member")), null);
});

test("applyTeam", () => {
  assert.deepEqual(applyTeam(roles, null, T("member")), { role: "editor", from_team: true, changed: true });
  assert.deepEqual(applyTeam(roles, { role: "viewer", from_team: true }, T("member")), { role: "viewer", from_team: true, changed: false });
  assert.deepEqual(applyTeam(roles, { role: "viewer", from_team: true }, T("admin")), { role: "admin", from_team: true, changed: true });
  assert.deepEqual(applyTeam(roles, { role: "editor", from_team: true }, null), { role: null, from_team: false, changed: true });
  assert.deepEqual(applyTeam(roles, { role: "editor", from_team: true }, { ...T("member"), access: false }), { role: null, from_team: false, changed: true });
  assert.deepEqual(applyTeam(roles, { role: "customer", from_team: false }, null), { role: "customer", from_team: false, changed: false });
  assert.deepEqual(applyTeam(roles, null, null), { role: null, from_team: false, changed: false });
});

test("mayChangeRole", () => {
  assert.equal(mayChangeRole(roles, T("owner"), "viewer").ok, false);
  assert.equal(mayChangeRole(roles, T("owner"), "admin").ok, true);
  assert.equal(mayChangeRole(roles, T("member"), "viewer").ok, true);
  assert.equal(mayChangeRole(roles, null, "viewer").ok, true);
});

test("usersBody: ops", () => {
  const u = { email: "a@b.co", role: "member", platform_user_id: "7" };
  assert.deepEqual(usersBody({ op: "upsert", user: u, team: T("member") }).team, T("member"));
  assert.equal(usersBody({ op: "upsert", user: u }).team, undefined);
  assert.equal(usersBody({ op: "upsert", user: u, team: null }).team, null);
  assert.equal(typeof usersBody({ op: "upsert", user: u, team: { account_role: "x" } }), "string");
  assert.deepEqual(usersBody({ op: "team_left", platform_user_id: 7, email: "A@B.co", reason: "removed" }),
    { op: "team_left", reason: "removed", team: null, user: { platform_user_id: "7", email: "a@b.co" } });
  assert.equal(typeof usersBody({ op: "remove" }), "string");
});

const KEY = "k";
const signed = async (method, path, body = "") =>
  new Request("http://localhost" + path, { method, body: method === "GET" ? undefined : body, headers: { "content-type": "application/json", "x-sky-signature": await signSkyCall(KEY, { method, path, body }) } });

test("withSky: team ops reach the right handler; missing handler is 501", async () => {
  const seen = [];
  const app = withSky({ fetch: () => new Response("app") }, {
    users: { upsert: (env, u) => { seen.push(["upsert", u.team]); }, teamLeft: (env, u) => { seen.push(["team_left", u.platform_user_id]); } },
  });
  const env = { SKY_CALL_KEY: KEY };
  let r = await app.fetch(await signed("POST", "/_sky/users", JSON.stringify({ op: "upsert", user: { email: "a@b.co", role: "member" }, team: T("member") })), env, {});
  assert.equal(r.status, 200);
  r = await app.fetch(await signed("POST", "/_sky/users", JSON.stringify({ op: "team_left", platform_user_id: "9" })), env, {});
  assert.equal(r.status, 200);
  r = await app.fetch(await signed("POST", "/_sky/users", JSON.stringify({ op: "remove", platform_user_id: "9" })), env, {});
  assert.equal(r.status, 501);
  assert.deepEqual(seen, [["upsert", T("member")], ["team_left", "9"]]);
});

test("withSky: GET /_sky/roles signed; 404 without roles", async () => {
  const env = { SKY_CALL_KEY: KEY };
  const app = withSky({ fetch: () => new Response("app") }, { roles });
  let r = await app.fetch(await signed("GET", "/_sky/roles"), env, {});
  assert.equal(r.status, 200);
  assert.equal((await r.json()).team_roles.length, 3);
  r = await app.fetch(new Request("http://localhost/_sky/roles"), env, {});
  assert.equal(r.status, 401);
  r = await withSky({ fetch: () => new Response("app") }).fetch(await signed("GET", "/_sky/roles"), env, {});
  assert.equal(r.status, 404);
});
