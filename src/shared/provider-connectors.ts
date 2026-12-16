export const PROVIDER_CONNECTOR_LINKS = {
  codex: "https://chatgpt.com/apps",
  claude: "https://claude.ai/customize/connectors",
  gemini: "https://gemini.google.com/apps",
  geminiCli: "https://antigravity.google/docs/cli/mcp/",
} as const;

export type ConnectorProvider = "codex" | "claude";
export type ProviderConnector = {
  id: string;
  name: string;
  available: boolean;
};
export type ProviderConnectorCatalog = { connectors: ProviderConnector[]; note?: string; connection?: string };
export type ProviderConnectorAccess = string[];
