// Gateway tools (src/agent.js): apps_list, app_tools, app_call over a fake SKY binding.
import { test } from "node:test";
import assert from "node:assert/strict";
import { agentGateway, GATEWAY_TOOLS } from "../src/agent.js";

function fakeEnv(log) {
  return { SKY: { fetch: async (url, init = {}) => {
    const u = new URL(url), h = new Headers(init.headers);
    log.push({ path: u.pathname, token: h.get("x-sky-user-token"), session: h.get("mcp-session-id"), body: init.body ? JSON.parse(init.body) : null });
    if (u.pathname === "/api/app/agent/apps") return Response.json({ apps: [
      { id: "t-tasks", name: "Tasks", product: "SleekTasks", role: "member", mcp: true },
      { id: "t-nomcp", name: "Plain", product: "X", role: "owner", mcp: false },
    ] });
    const b = JSON.parse(init.body);
    if (!b.id) return new Response(null, { status: 202 });
    const r = (result) => Response.json({ jsonrpc: "2.0", id: b.id, result }, { headers: { "mcp-session-id": "s1" } });
    if (b.method === "initialize") return r({ protocolVersion: "2025-06-18" });
    if (b.method === "tools/list") return r({ tools: [{ name: "list_tasks", description: "List tasks" }, { name: "delete_task", description: "Delete one" }] });
    if (b.method === "tools/call") return r({ content: [{ type: "text", text: `ran ${b.params.name}` }] });
    return Response.json({ jsonrpc: "2.0", id: b.id, error: { message: "no" } });
  } } };
}

test("gateway: three fixed tools", () => {
  assert.deepEqual(GATEWAY_TOOLS.map((t) => t.name), ["apps_list", "app_tools", "app_call"]);
});

test("gateway: lists MCP apps, loads tools on demand, calls as the person", async () => {
  const log = [];
  const gw = agentGateway(fakeEnv(log), { as: "tok-ana", client: "SleekSite" });
  assert.deepEqual((await gw.run("apps_list")).apps.map((a) => a.id), ["t-tasks"], "apps without MCP are left out");
  assert.equal(log.filter((l) => l.path.startsWith("/api/app/agent/mcp")).length, 0, "no MCP calls until a tool is needed");
  const t = await gw.run("app_tools", { app: "t-tasks", query: "delete" });
  assert.deepEqual(t.tools.map((x) => x.name), ["delete_task"]);
  assert.deepEqual(await gw.run("app_call", { app: "t-tasks", tool: "list_tasks" }), { isError: false, content: "ran list_tasks" });
  assert.ok(log.every((l) => l.token === "tok-ana"), "every call carries the person's token");
  const calls = log.filter((l) => l.body?.method === "tools/call");
  assert.equal(calls[0].session, "s1", "keeps the MCP session");
  assert.equal(log.filter((l) => l.body?.method === "initialize").length, 1, "initializes once");
});

test("gateway: unknown apps and refusals come back as errors for the model", async () => {
  const gw = agentGateway(fakeEnv([]), { as: "t" });
  assert.match((await gw.run("app_call", { app: "t-other", tool: "x" })).error, /apps_list/);
  assert.match((await gw.run("app_tools", { app: "t-nomcp" })).error, /apps_list/);
  assert.match((await gw.run("nope", { app: "t-tasks" })).error, /No gateway tool/);
});

test("gateway: notes, resource text, and a custom transport", async () => {
  const sent = [];
  const gw = agentGateway({}, { as: "t", send: async (app, init) => {
    sent.push(app);
    const b = JSON.parse(init.body);
    if (!b.id) return new Response(null, { status: 202 });
    const r = (result) => Response.json({ jsonrpc: "2.0", id: b.id, result });
    if (b.method === "initialize") return r({ instructions: "Call get_docs first." });
    return r({ content: [{ type: "resource", resource: { text: "file body" } }, { type: "image" }] });
  } });
  assert.equal(await gw.notes("srv-1"), "Call get_docs first.");
  assert.deepEqual(await gw.call("srv-1", "read", {}), { isError: false, content: "file body\n[image]" });
  assert.ok(sent.every((a) => a === "srv-1"));
});
