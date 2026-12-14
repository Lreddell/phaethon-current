import fs from "node:fs";
import path from "node:path";
import { readJson, realpath, writeJsonAtomic } from "../core/fsx.ts";
import { keychainDelete, keychainGet, keychainSet } from "../core/secrets.ts";
import { appFiles, isValidSpaceId, vaultName, vaultRoot } from "../core/vault.ts";
import { persistedPath } from "../fullaccess/fullaccess.ts";
import { Refusal } from "../rpc/registry.ts";

/**
 * The MCP servers a vault's agents may use. Kept on this computer only, in app
 * data (`mcp.json`), keyed by the vault's real path: a server is a command
 * Phaethon runs or an address it sends credentials to, so a synced vault file
 * must never be able to add one. Environment variable and header values are
 * secrets in the keychain (`<vault>/mcp/<server>/env|header/<name>`); the
 * file holds their names only.
 */

export type Transport = "stdio" | "http";
/** ask: every call waits for the person; reads: tools the server marks read-only run without asking; never: nothing asks. */
export type Approval = "ask" | "reads" | "never";

export type ServerConfig = {
  /** Lowercase letters, digits and `_`; tools are offered as `<id>__<tool>`. */
  id: string;
  enabled: boolean;
  transport: Transport;
  /** stdio: the program, its arguments and the folder it starts in (null: the home folder). */
  command: string;
  args: string[];
  cwd: string | null;
  /** http: the streamable HTTP endpoint. */
  url: string;
  /** Names of environment variables (stdio) and headers (http) whose values are in the keychain. */
  env: string[];
  headers: string[];
  /** Spaces whose agents get this server's tools; "*" is every space. */
  spaces: string[];
  approval: Approval;
  /** Tools that run without asking ("Always allow"). */
  allowed: string[];
  /** Tools never offered. */
  disabled: string[];
};

type FileShape = { version: 1; vaults: Record<string, unknown[]> };

export const SERVER_ID = /^[a-z][a-z0-9_]{0,31}$/;
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
export const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/;
const APPROVALS: readonly Approval[] = ["ask", "reads", "never"];
const MAX_SERVERS = 64;
const MAX_ARGS = 256;
const MAX_TEXT = 4096;
const MAX_SECRET = 16 * 1024;
/** Variables the agent's environment must not take from a server's settings. */
const RESERVED_ENV = /^(PHAETHON_|ELECTRON_|NODE_OPTIONS$)/;

function file(): string {
  return path.join(appFiles.dir(), "mcp.json");
}

function vaultKey(): string {
  try {
    return persistedPath(realpath(vaultRoot()));
  } catch {
    return vaultRoot();
  }
}

const strings = (v: unknown, max = MAX_TEXT): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length <= max) : []);
const uniq = (xs: string[]) => [...new Set(xs)];

/** A stored entry as a server, or null when it can't be one (it is dropped rather than half-used). */
export function parseServer(raw: unknown): ServerConfig | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== "string" || !SERVER_ID.test(o.id)) return null;
  const transport: Transport = o.transport === "http" ? "http" : "stdio";
  const command = typeof o.command === "string" ? o.command.slice(0, MAX_TEXT) : "";
  const url = typeof o.url === "string" ? o.url.slice(0, MAX_TEXT) : "";
  if (transport === "stdio" ? !command.trim() : !url.trim()) return null;
  return {
    id: o.id,
    enabled: o.enabled !== false,
    transport,
    command,
    args: strings(o.args).slice(0, MAX_ARGS),
    cwd: typeof o.cwd === "string" && o.cwd.trim() ? o.cwd.slice(0, MAX_TEXT) : null,
    url,
    env: uniq(strings(o.env).filter((n) => ENV_NAME.test(n) && !RESERVED_ENV.test(n))),
    headers: uniq(strings(o.headers).filter((n) => HEADER_NAME.test(n))),
    spaces: uniq(strings(o.spaces).filter((s) => s === "*" || isValidSpaceId(s))),
    approval: APPROVALS.includes(o.approval as Approval) ? (o.approval as Approval) : "ask",
    allowed: uniq(strings(o.allowed, 256)),
    disabled: uniq(strings(o.disabled, 256)),
  };
}

function readFile(): FileShape {
  try {
    const v = readJson<Partial<FileShape>>(file(), { version: 1, vaults: {} });
    const vaults = v && typeof v.vaults === "object" && v.vaults && !Array.isArray(v.vaults) ? (v.vaults as Record<string, unknown[]>) : {};
    return { version: 1, vaults };
  } catch {
    return { version: 1, vaults: {} };
  }
}

/** This vault's servers, in the order they were added. */
export function readServers(): ServerConfig[] {
  const list = readFile().vaults[vaultKey()];
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: ServerConfig[] = [];
  for (const raw of list) {
    const s = parseServer(raw);
    if (s && !seen.has(s.id)) {
      seen.add(s.id);
      out.push(s);
    }
  }
  return out;
}

function writeServers(list: ServerConfig[]): void {
  const f = readFile();
  f.vaults[vaultKey()] = list;
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  writeJsonAtomic(file(), f, { newline: true });
}

export function serverNamed(id: string): ServerConfig | undefined {
  return readServers().find((s) => s.id === id);
}

/** Whether `space`'s agents get the server's tools. */
export function reaches(s: ServerConfig, space: string): boolean {
  return s.enabled && (s.spaces.includes("*") || s.spaces.includes(space));
}

// ---- Secrets ------------------------------------------------------------------

type SecretKind = "env" | "header";

function secretAccount(id: string, kind: SecretKind, name: string): string {
  const vault = vaultName();
  if (!SERVER_ID.test(id) || !vault || vault.includes("/")) throw new Refusal("That isn’t an MCP server Phaethon knows.");
  return `${vault}/mcp/${id}/${kind}/${name}`;
}

/** The values for a server's variables or headers, read from the keychain. A name with nothing saved is left out. */
export function secretValues(s: ServerConfig, kind: SecretKind): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of kind === "env" ? s.env : s.headers) {
    const v = keychainGet(secretAccount(s.id, kind, name));
    if (v !== null) out[name] = v;
  }
  return out;
}

function forgetSecrets(id: string, kind: SecretKind, names: string[]): void {
  for (const name of names) {
    try {
      keychainDelete(secretAccount(id, kind, name));
    } catch {
      // Nothing saved under that name, or the keychain refused: the file no longer names it either way.
    }
  }
}

// ---- Changes ------------------------------------------------------------------

/** What Settings sends for a new or changed server. Secret values: a string saves it, null removes it, absent keeps it. */
export type ServerInput = {
  id: string;
  transport: Transport;
  command?: string;
  args?: string[];
  cwd?: string | null;
  url?: string;
  env?: Record<string, string | null>;
  headers?: Record<string, string | null>;
  spaces?: string[];
  approval?: Approval;
  enabled?: boolean;
};

function checkUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Refusal("That address isn’t a URL.");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Refusal("An MCP server’s address starts with https://.");
  if (u.username || u.password) throw new Refusal("Put credentials in a header, not in the address.");
  if (u.protocol === "http:" && !isLocalHost(u.hostname)) throw new Refusal("Plain http:// is only allowed for this computer and the local network; use https:// for anything else.");
  return u.toString();
}

/** Loopback, private IPv4 ranges, Tailscale's 100.64/10, and `.local` names: places an http:// header can't be read on the open internet. */
export function isLocalHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h === "::1" || h.endsWith(".localhost") || h.endsWith(".local")) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

function checkSecrets(kind: SecretKind, map: Record<string, string | null> | undefined): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const [name, value] of Object.entries(map ?? {})) {
    if (kind === "env" ? !ENV_NAME.test(name) : !HEADER_NAME.test(name)) throw new Refusal(`“${name}” can’t be ${kind === "env" ? "an environment variable" : "a header"} name.`);
    if (kind === "env" && RESERVED_ENV.test(name)) throw new Refusal(`${name} is kept for Phaethon itself.`);
    if (value !== null && typeof value !== "string") throw new Refusal(`The value for ${name} must be text.`);
    if (typeof value === "string" && value.length > MAX_SECRET) throw new Refusal(`The value for ${name} is too long.`);
    if (typeof value === "string" && (kind === "header" ? /[\r\n\0]/ : /\0/).test(value)) throw new Refusal(`The value for ${name} can’t hold ${kind === "header" ? "a line break" : "a null character"}.`);
    out[name] = value;
  }
  return out;
}

/**
 * Adds a server or changes one (`previous` is its id before a rename). Secrets
 * are saved first, so a server is never stored naming a value that wasn't.
 * Returns the stored server.
 */
export function saveServer(input: ServerInput, previous?: string): ServerConfig {
  const id = String(input.id ?? "").trim();
  if (!SERVER_ID.test(id)) throw new Refusal("A server’s name is lowercase letters, digits and _, starting with a letter (at most 32).");
  const list = readServers();
  const prevId = previous && SERVER_ID.test(previous) ? previous : id;
  const old = list.find((s) => s.id === prevId);
  if (previous && !old) throw new Refusal("That server is gone; open Settings again.");
  if (id !== prevId && list.some((s) => s.id === id)) throw new Refusal(`There is already a server named ${id}.`);
  if (!old && list.some((s) => s.id === id)) throw new Refusal(`There is already a server named ${id}.`);
  if (!old && list.length >= MAX_SERVERS) throw new Refusal(`Phaethon keeps at most ${MAX_SERVERS} MCP servers.`);
  const transport: Transport = input.transport === "http" ? "http" : "stdio";
  const command = String(input.command ?? "").trim();
  const args = Array.isArray(input.args) ? input.args.map(String) : [];
  if (transport === "stdio" && !command) throw new Refusal("Give the command that starts the server.");
  if (command.length > MAX_TEXT || args.length > MAX_ARGS || args.some((a) => a.length > MAX_TEXT || a.includes("\0"))) throw new Refusal("That command is too long.");
  const url = transport === "http" ? checkUrl(String(input.url ?? "")) : "";
  const env = checkSecrets("env", input.env);
  const headers = checkSecrets("header", input.headers);
  const approval = input.approval === undefined ? (old?.approval ?? "ask") : input.approval;
  if (!APPROVALS.includes(approval)) throw new Refusal("That isn’t an approval setting Phaethon knows.");

  // Names kept: the old ones not removed, plus the ones given a value. A rename moves every kept value.
  const names = (given: Record<string, string | null>, before: string[]) => {
    const kept = before.filter((n) => given[n] !== null);
    for (const [n, v] of Object.entries(given)) if (typeof v === "string" && !kept.includes(n)) kept.push(n);
    return kept;
  };
  const oldEnv = old && old.transport === "stdio" ? old.env : [];
  const oldHeaders = old && old.transport === "http" ? old.headers : [];
  const envNames = transport === "stdio" ? names(env, oldEnv) : [];
  const headerNames = transport === "http" ? names(headers, oldHeaders) : [];
  const carried = (kind: SecretKind, n: string) => (old ? keychainGet(secretAccount(old.id, kind, n)) : null);
  for (const n of envNames) {
    const v = typeof env[n] === "string" ? env[n] : carried("env", n);
    if (v !== null && v !== undefined) keychainSet(secretAccount(id, "env", n), v, "couldn’t save the variable to the keychain");
  }
  for (const n of headerNames) {
    const v = typeof headers[n] === "string" ? headers[n] : carried("header", n);
    if (v !== null && v !== undefined) keychainSet(secretAccount(id, "header", n), v, "couldn’t save the header to the keychain");
  }

  const next: ServerConfig = {
    id,
    enabled: input.enabled ?? old?.enabled ?? true,
    transport,
    command: transport === "stdio" ? command : "",
    args: transport === "stdio" ? args : [],
    cwd: transport === "stdio" && typeof input.cwd === "string" && input.cwd.trim() ? input.cwd.trim() : null,
    url,
    env: envNames,
    headers: headerNames,
    spaces: uniq((input.spaces ?? old?.spaces ?? []).filter((s) => s === "*" || isValidSpaceId(s))),
    approval,
    allowed: old?.allowed ?? [],
    disabled: old?.disabled ?? [],
  };
  const stored = parseServer(next);
  if (!stored) throw new Refusal("That server couldn’t be saved.");
  writeServers(old ? list.map((s) => (s.id === old.id ? stored : s)) : [...list, stored]);

  // Values nobody names any more go, and a renamed server's old entries with them.
  if (old) {
    forgetSecrets(old.id, "env", old.id === id ? oldEnv.filter((n) => !envNames.includes(n)) : old.env);
    forgetSecrets(old.id, "header", old.id === id ? oldHeaders.filter((n) => !headerNames.includes(n)) : old.headers);
  }
  return stored;
}

/** Changes the parts of a server that don't touch how it starts. */
export function updateServer(id: string, change: (s: ServerConfig) => void): ServerConfig {
  const list = readServers();
  const s = list.find((x) => x.id === id);
  if (!s) throw new Refusal("That server is gone; open Settings again.");
  change(s);
  const stored = parseServer(s);
  if (!stored) throw new Refusal("That change couldn’t be saved.");
  writeServers(list.map((x) => (x.id === id ? stored : x)));
  return stored;
}

export function removeServer(id: string): void {
  const list = readServers();
  const s = list.find((x) => x.id === id);
  if (!s) return;
  writeServers(list.filter((x) => x.id !== id));
  forgetSecrets(s.id, "env", s.env);
  forgetSecrets(s.id, "header", s.headers);
}

// ---- Import -------------------------------------------------------------------

/** A server name from another app's config ("GitHub Copilot", "brave-search") as an id: `github_copilot`, `brave_search`. */
export function idFrom(name: string): string {
  let id = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!/^[a-z]/.test(id)) id = `mcp_${id}`;
  return id.slice(0, 32).replace(/_+$/, "") || "mcp";
}

/**
 * Reads the `mcpServers` JSON Claude Desktop, Claude Code, Cursor and others
 * use (or the bare map inside it, or VS Code's `servers`): stdio entries with
 * `command`, `args`, `env`, `cwd`; remote ones with `url` and `headers`.
 * Legacy SSE entries are refused by name, since only streamable HTTP is spoken.
 */
export function parseImport(text: string): { servers: ServerInput[]; skipped: { name: string; reason: string }[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new Refusal(`That isn’t JSON: ${(e as Error).message}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Refusal("Paste an object with an mcpServers map.");
  const o = raw as Record<string, unknown>;
  const map = (o.mcpServers ?? o.servers ?? (o.mcp && typeof o.mcp === "object" ? (o.mcp as Record<string, unknown>).servers : undefined) ?? o) as Record<string, unknown>;
  if (!map || typeof map !== "object" || Array.isArray(map)) throw new Refusal("Paste an object with an mcpServers map.");
  const servers: ServerInput[] = [];
  const skipped: { name: string; reason: string }[] = [];
  const taken = new Set<string>();
  for (const [name, v] of Object.entries(map)) {
    if (!v || typeof v !== "object" || Array.isArray(v)) {
      skipped.push({ name, reason: "not a server entry" });
      continue;
    }
    const e = v as Record<string, unknown>;
    let id = idFrom(name);
    for (let n = 2; taken.has(id); n++) id = `${idFrom(name).slice(0, 29)}_${n}`;
    const textMap = (m: unknown) => (m && typeof m === "object" && !Array.isArray(m) ? Object.fromEntries(Object.entries(m as Record<string, unknown>).filter(([, x]) => typeof x === "string" || typeof x === "number" || typeof x === "boolean").map(([k, x]) => [k, String(x)])) : {});
    const type = typeof e.type === "string" ? e.type.toLowerCase() : "";
    if (typeof e.command === "string" && e.command.trim()) {
      taken.add(id);
      servers.push({ id, transport: "stdio", command: e.command, args: strings(e.args), cwd: typeof e.cwd === "string" ? e.cwd : null, env: textMap(e.env) });
    } else if (typeof (e.url ?? e.serverUrl) === "string") {
      if (type === "sse") {
        skipped.push({ name, reason: "legacy SSE; run it through mcp-remote as a command instead" });
        continue;
      }
      taken.add(id);
      servers.push({ id, transport: "http", url: String(e.url ?? e.serverUrl), headers: textMap(e.headers) });
    } else skipped.push({ name, reason: "no command or url" });
  }
  return { servers, skipped };
}
