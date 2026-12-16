import type { ToolDef } from "../providers/types.ts";
import {
  CLAUDE_CONNECTOR_PERMISSION_CHECK, CLAUDE_CONNECTOR_UPDATE,
  claudeServerKey, connectorRecord, connectorRows,
  waitForClaudeServers, withProviderConnectors, type ConnectorRpc,
} from "./provider-connector-protocol.ts";
import { PROVIDER_CONNECTOR_LINKS } from "#shared/provider-connectors.ts";

const setup = "Manage Claude connectors at " + PROVIDER_CONNECTOR_LINKS.claude + " with the account used by Claude Code.";

const definitions: ToolDef[] = [
  {
    name: "list_claude_connectors",
    description: "List the provider-connected Claude services enabled for this space and their available read-only tools. Call this before using a Claude connector. Pass nextOffset as offset for more connectors. For more tools, pass the connector ID and its nextToolOffset as toolOffset.",
    input_schema: {
      type: "object", additionalProperties: false,
      properties: {
        connector: { type: "string", description: "Limit the result to this connector ID." },
        offset: { type: "integer", minimum: 0, description: "Connector list offset." },
        toolOffset: { type: "integer", minimum: 0, description: "Tool offset within the selected connector." },
      },
    },
  },
  {
    name: "read_claude_connector",
    description: "Read through a tool returned by list_claude_connectors. Pass its connector ID, exact tool name, and the input object for the read you want.",
    input_schema: {
      type: "object", required: ["connector", "tool", "arguments"], additionalProperties: false,
      properties: { connector: { type: "string" }, tool: { type: "string" }, arguments: { type: "object" } },
    },
  },
];

const offset = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
const MAX_TOOL_SCHEMA_BYTES = 4096;
const toolDescription = (value: unknown) =>
  typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, 500) : "";
function boundedInputSchema(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  try {
    const serialized = JSON.stringify(value);
    if (serialized && Buffer.byteLength(serialized, "utf8") <= MAX_TOOL_SCHEMA_BYTES) return value as Record<string, unknown>;
  } catch {
    // Ignore non-serializable schemas.
  }
  return undefined;
}

type Server = Awaited<ReturnType<typeof waitForClaudeServers>>[number];
const readTools = (server: Server) => server.tools.filter((tool) => {
  const hints = connectorRecord(tool.annotations);
  return typeof tool.name === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(tool.name)
    && hints.readOnly === true && hints.destructive !== true && hints.destructiveHint !== true;
});

function qualifiedName(server: Server, toolName: string) {
  const prefix = "mcp__" + claudeServerKey(server.serverName) + "__";
  return toolName.startsWith(prefix) ? toolName : prefix + toolName;
}

export function claudeConnectorTools(ids: readonly string[], signal: AbortSignal, configDir?: string | null) {
  if (!ids.length) return null;
  return {
    defs: definitions,
    async call(name: string, args: unknown): Promise<string> {
      const input = connectorRecord(args);
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(55_000)]);
      const find = async (request: ConnectorRpc) =>
        (await waitForClaudeServers(request, deadline)).filter((server) => ids.includes(server.id) && server.status === "connected");
      const servers = await withProviderConnectors("claude", deadline, find, configDir);
      if (name === "list_claude_connectors") {
        const single = typeof input.connector === "string" && input.connector.length > 0;
        const all = single ? servers.filter((server) => server.id === input.connector) : servers;
        const start = single ? 0 : offset(input.offset);
        const from = single ? offset(input.toolOffset) : 0;
        const connectors = all.slice(start, start + 30).map((server) => {
          const tools = readTools(server);
          return {
            id: server.id, name: server.name,
            tools: tools.slice(from, from + 20).map((tool) => {
              const inputSchema = boundedInputSchema(tool.inputSchema ?? tool.input_schema);
              return { name: tool.name, description: toolDescription(tool.description), ...(inputSchema ? { inputSchema } : {}) };
            }),
            nextToolOffset: from + 20 < tools.length ? from + 20 : undefined,
          };
        });
        return JSON.stringify({ connectors, nextOffset: start + 30 < all.length ? start + 30 : undefined, setup });
      }
      if (name !== "read_claude_connector") throw new Error("Unknown Claude connector operation.");
      const chosen = servers.find((server) => server.id === input.connector);
      const tool = chosen && readTools(chosen).find((entry) => entry.name === input.tool);
      if (!chosen || typeof tool?.name !== "string") throw new Error("That read tool isn’t available in this space. " + setup);
      const toolName = qualifiedName(chosen, tool.name);

      // A separate restricted worker gets permission for exactly this read. Recheck the
      // connector ID and tool annotations in the same process before dispatching it.
      return withProviderConnectors("claude", deadline, async (request, initialized) => {
        if (!Array.isArray(initialized.capabilities) || !initialized.capabilities.includes(CLAUDE_CONNECTOR_PERMISSION_CHECK)) {
          throw new Error(CLAUDE_CONNECTOR_UPDATE);
        }
        const refreshed = (await find(request)).find((server) => server.id === chosen.id && server.serverName === chosen.serverName);
        if (!refreshed || !readTools(refreshed).some((entry) => entry.name === tool.name)) {
          throw new Error("That read tool changed or isn’t available. " + setup);
        }
        const result = connectorRecord(await request("mcp_call", {
          tool: toolName, arguments: connectorRecord(input.arguments), check_permissions: true, result_not_for_model: true, soft_error_result: true,
        }));
        if (result.isError === true) throw new Error("Claude’s connector couldn’t complete that read. " + setup);
        if (typeof result.toolResult === "string") return result.toolResult.slice(0, 32_000);
        const content = connectorRows(result.content).flatMap((block) => block.type === "text" && typeof block.text === "string" ? [block.text] : []);
        if (content.length) return content.join("\n").slice(0, 32_000);
        if (result.structuredContent !== undefined) return JSON.stringify(result.structuredContent).slice(0, 32_000);
        throw new Error("Claude’s connector returned no readable text.");
      }, configDir, toolName);
    },
  };
}
