// Gateway tools for an agent app (manifest mcp_client, docs/mcp-client.md): three fixed tools that let its model use
// the other apps in the account through their MCP servers, loading an app's tools only when a task needs them.
//
//   const gw = agentGateway(env, { as: req, client: "SleekSite" });
//   tools: gw.definitions                       apps_list, app_tools, app_call (name, description, input_schema)
//   on a tool call: await gw.run(name, input)   → a JSON-able result for the model
//
// Every call is made as the person (`as`: their request, session or job token) over SKY; the platform checks that
// they may still use the target app and calls it inside the platform.
import { SkyError, skyFetch } from "./index.js";

const SKY = "https://sky";
const PROTOCOL = "2025-06-18";
const MAX_RESULT = 20_000; // characters of a tool result passed back to the model

export const GATEWAY_TOOLS = [
  {
    name: "apps_list",
    description: "List the other apps in this account that you can use (id, name, product, the person's role there). Call it before app_tools.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "app_tools",
    description: "List one app's tools with their input schemas. Pass query to keep only tools whose name or description contains it.",
    input_schema: { type: "object", properties: { app: { type: "string", description: "App id from apps_list" }, query: { type: "string" } }, required: ["app"] },
  },
  {
    name: "app_call",
    description: "Run one of an app's tools, as the person, and return its result. Ask the person first before anything that deletes, publishes, sends or pays.",
    input_schema: {
      type: "object",
      properties: { app: { type: "string" }, tool: { type: "string" }, args: { type: "object", description: "The tool's arguments, per its input schema" } },
      required: ["app", "tool"],
    },
  },
];

/** The gateway for one person. `client` is the name the target apps' MCP servers see in initialize. */
export function agentGateway(env, { as, client = "agent", send } = {}) {
  const sessions = new Map(); // app → mcp-session-id ("-" when the server keeps none)
  const instructions = new Map();
  const toolCache = new Map();
  let apps = null;

  // `send(app, init)` replaces the transport, e.g. for MCP servers the agent app reaches itself.
  const transport = send ?? ((app, init) => skyFetch(env, `${SKY}/api/app/agent/mcp/${encodeURIComponent(app)}`, init, { as }));
  const post = (app, body, sid, signal) => transport(app, {
    method: "POST",
    headers: {
      "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": PROTOCOL,
      ...(sid && sid !== "-" ? { "mcp-session-id": sid } : {}),
    },
    body: JSON.stringify(body),
    signal,
  });

  async function rpc(app, method, params, signal, retried = false) {
    if (method !== "initialize" && !sessions.has(app)) await initialize(app);
    const sid = sessions.get(app);
    const res = await post(app, { jsonrpc: "2.0", id: crypto.randomUUID(), method, params }, sid, signal);
    if ((res.status === 404 || res.status === 400) && sid && sid !== "-" && !retried && method !== "initialize") {
      sessions.delete(app); // their session ended: start again
      return rpc(app, method, params, signal, true);
    }
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      throw new SkyError(String(d.error || `The app answered ${res.status}.`), res.status, d);
    }
    if (method === "initialize") sessions.set(app, res.headers.get("mcp-session-id") || "-");
    const msg = (res.headers.get("content-type") || "").includes("text/event-stream") ? lastSse(await res.text()) : await res.json();
    if (msg?.error) throw new SkyError(String(msg.error.message || "The app's MCP server refused the call."), 502, msg.error);
    return msg?.result;
  }

  async function initialize(app) {
    const r = await rpc(app, "initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: client, version: "1" } });
    instructions.set(app, r?.instructions ? String(r.instructions) : "");
    await post(app, { jsonrpc: "2.0", method: "notifications/initialized" }, sessions.get(app)).catch(() => {});
  }

  async function list() {
    if (apps) return apps;
    const res = await skyFetch(env, `${SKY}/api/app/agent/apps`, {}, { as });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new SkyError(String(d.error || `The platform answered ${res.status}.`), res.status, d);
    apps = (d.apps ?? []).filter((a) => a.mcp).map(({ id, name, product, role }) => ({ id, name, product, role }));
    return apps;
  }

  async function tools(app, query) {
    if (!toolCache.has(app)) {
      const all = [];
      let cursor;
      do { const r = await rpc(app, "tools/list", cursor ? { cursor } : {}); all.push(...(r?.tools ?? [])); cursor = r?.nextCursor; } while (cursor);
      toolCache.set(app, all);
    }
    const q = query?.toLowerCase();
    return toolCache.get(app).filter((t) => !q || t.name.toLowerCase().includes(q) || (t.description || "").toLowerCase().includes(q));
  }

  async function call(app, tool, args = {}, { signal } = {}) {
    const r = await rpc(app, "tools/call", { name: tool, arguments: args }, signal);
    return { isError: !!r?.isError, content: clip(r?.structuredContent ?? textOf(r?.content)) };
  }

  /** Run a gateway tool by name. Errors come back as { error } so the model can read and recover. */
  async function run(name, input = {}) {
    try {
      if (name === "apps_list") return { apps: await list() };
      if (!input.app || !(await list()).some((a) => a.id === input.app)) return { error: "Unknown app. Call apps_list for the ids." };
      if (name === "app_tools") return { tools: (await tools(input.app, input.query)).map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations })) };
      if (name === "app_call") return await call(input.app, String(input.tool || ""), input.args ?? {});
      return { error: `No gateway tool ${name}.` };
    } catch (e) {
      return { error: e?.message || String(e), status: e?.status };
    }
  }

  /** What the app's MCP server says about using it (initialize's instructions), or "". */
  async function notes(app) {
    if (!sessions.has(app)) await initialize(app);
    return instructions.get(app) ?? "";
  }

  return { definitions: GATEWAY_TOOLS, run, apps: list, tools, call, notes };
}

const textOf = (content) => (Array.isArray(content)
  ? content.map((c) => (c.type === "text" ? c.text : c.type === "resource" && c.resource?.text ? c.resource.text : `[${c.type}]`)).join("\n")
  : content ?? null);

function clip(v) {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  if (s == null || s.length <= MAX_RESULT) return v;
  return `${s.slice(0, MAX_RESULT)}\n… (cut: ${s.length} characters in all; ask the tool for less, or the next page)`;
}

function lastSse(text) {
  let out = null;
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
    if (!data) continue;
    try { const m = JSON.parse(data); if (m && ("result" in m || "error" in m)) out = m; } catch { /* keep going */ }
  }
  return out;
}
