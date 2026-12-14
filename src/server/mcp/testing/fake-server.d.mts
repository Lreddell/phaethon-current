import type { Server } from "node:http";

/** Serves the scripted MCP server over streamable HTTP on 127.0.0.1. */
export function startHttp(port?: number): Promise<{ server: Server; port: number; sessions: Set<string> }>;
