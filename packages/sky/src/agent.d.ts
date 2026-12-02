import type { SkyAs, SkyEnv } from "./index.js";

export type GatewayToolDef = { name: "apps_list" | "app_tools" | "app_call"; description: string; input_schema: Record<string, unknown> };
export const GATEWAY_TOOLS: GatewayToolDef[];
export type GatewayApp = { id: string; name: string; product: string; role: "owner" | "staff" | "member" };
export type McpToolInfo = { name: string; description?: string; inputSchema?: Record<string, unknown>; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } };

export interface AgentGateway {
  /** The three tool definitions to give the model. */
  definitions: GatewayToolDef[];
  /** Run a gateway tool the model called; errors come back as { error } for the model to read. */
  run(name: string, input?: Record<string, any>): Promise<unknown>;
  apps(): Promise<GatewayApp[]>;
  tools(app: string, query?: string): Promise<McpToolInfo[]>;
  call(app: string, tool: string, args?: Record<string, unknown>, opts?: { signal?: AbortSignal }): Promise<{ isError: boolean; content: unknown }>;
  /** What the app's MCP server says about using it (initialize's instructions), or "". */
  notes(app: string): Promise<string>;
}

/** Gateway tools over the other apps in the account, as the person (docs/mcp-client.md). Make one per person and conversation. */
export function agentGateway(env: SkyEnv, opts: {
  as: SkyAs; client?: string;
  /** Replace the transport (default: the platform's /api/app/agent/mcp/<app>), e.g. for servers the agent reaches itself. */
  send?: (app: string, init: RequestInit) => Promise<Response>;
}): AgentGateway;
