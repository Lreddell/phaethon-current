import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useId, useState, type ReactNode } from "react";
import { useNav } from "@/app/store";
import { FieldError, cleanMessage } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { SkeletonRows } from "@/components/skeletons";
import { toast } from "@/components/toast";
import { Truncate } from "@/components/truncate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Toggle, ToggleGroup } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { SmallSelect, SpacesPicker, useSpaceList, type SpaceLite } from "../life/shared";
import { ConfirmDialog, EmptyRow, Loader, Row, RowDetail, SettingsGroup, Status, useLoad, type Loaded } from "../ui";
import {
  MCP_KEY,
  joinCommand,
  mcpApproval,
  mcpEnable,
  mcpImport,
  mcpList,
  mcpRemove,
  mcpRestart,
  mcpSave,
  mcpSpaces,
  mcpTool,
  splitCommand,
  type Approval,
  type McpServer,
  type McpServerInput,
  type McpView,
  type ToolMode,
} from "./api";

/**
 * Settings › MCP servers: the Model Context Protocol servers this vault's
 * agents may use. Each reaches the spaces it is given; every agent in such a
 * space (Phaethon's own, Claude Code, Codex, Antigravity) gets its tools, and
 * a call asks first unless the server or the tool says otherwise. No
 * walkthrough: a list, a form, and a box for pasting `mcpServers` JSON.
 */

const APPROVALS: { value: Approval; label: string }[] = [
  { value: "ask", label: "Every call" },
  { value: "reads", label: "Unless read-only" },
  { value: "never", label: "Never" },
];

const TOOL_MODES: { value: ToolMode; label: string }[] = [
  { value: "default", label: "Server setting" },
  { value: "allow", label: "Always allow" },
  { value: "off", label: "Off" },
];

const where = (s: McpServer) => (s.transport === "http" ? s.url : joinCommand([s.command, ...s.args]));

function statusOf(s: McpServer): { tone: "ready" | "warning" | "neutral" | "error" | "busy"; text: string } {
  if (!s.enabled) return { tone: "neutral", text: "Off" };
  switch (s.status.state) {
    case "ready": {
      const n = (s.status.tools ?? []).filter((t) => !s.disabled.includes(t.name)).length;
      return { tone: "ready", text: `${n} ${n === 1 ? "tool" : "tools"}` };
    }
    case "starting":
      return { tone: "busy", text: "Starting" };
    case "error":
      return { tone: "error", text: "Not working" };
    default:
      return { tone: "neutral", text: "Starts when used" };
  }
}

/** Runs a change, shows the new list, and says what went wrong if it did. */
function useChange(state: Loaded<McpView>) {
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, f: () => Promise<McpView>, failed: string) => {
    setBusy(key);
    try {
      state.setData(await f());
    } catch (e) {
      toast.error(failed, cleanMessage(e));
    } finally {
      setBusy(null);
    }
  };
  return { busy, run };
}

function Panel({ id, open, children }: { id: string; open: boolean; children: ReactNode }) {
  const reduce = useReducedMotion();
  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.div
          id={id}
          initial={reduce ? false : { height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={reduce ? { opacity: 0 } : { height: 0, opacity: 0 }}
          transition={{ duration: reduce ? 0 : 0.18 }}
          className="overflow-hidden"
        >
          <RowDetail>{children}</RowDetail>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

function ServerRow({ server: s, state, spaces, onEdit }: { server: McpServer; state: Loaded<McpView>; spaces: SpaceLite[]; onEdit: () => void }) {
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const { busy, run } = useChange(state);
  const panel = useId();
  const st = statusOf(s);
  const tools = s.status.tools ?? [];
  const modeOf = (name: string): ToolMode => (s.disabled.includes(name) ? "off" : s.allowed.includes(name) ? "allow" : "default");
  return (
    <div data-slot="mcp-server" data-server={s.id}>
      <div className="flex min-h-12 items-center gap-2 pe-2">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panel}
          onClick={() => setOpen((v) => !v)}
          className="flex min-h-12 min-w-0 flex-1 items-center gap-3 py-1.5 ps-3 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <Icon icon={icons.chevronDown} className={cn("size-4 shrink-0 text-muted-foreground transition-transform duration-200", !open && "-rotate-90")} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-mono text-sm">{s.id}</span>
            <Truncate className="font-mono text-muted-foreground text-xs">{where(s)}</Truncate>
            {s.spaces.length ? null : <span className="text-subtle-foreground text-xs">No space can use this server</span>}
          </span>
          <Status tone={st.tone}>{st.text}</Status>
        </button>
        <SpacesPicker every value={s.spaces} spaces={spaces} label={`Spaces that may use ${s.id}`} onChange={(next) => void run("spaces", () => mcpSpaces(s.id, next), "Couldn’t change which spaces use it")} />
        <Switch
          aria-label={`Use ${s.id}`}
          checked={s.enabled}
          disabled={busy === "enable"}
          aria-busy={busy === "enable" || undefined}
          onCheckedChange={(v) => void run("enable", () => mcpEnable(s.id, v), v ? `Couldn’t start ${s.id}` : `Couldn’t turn off ${s.id}`)}
        />
      </div>
      <Panel id={panel} open={open}>
        {s.status.state === "error" ? (
          <div className="flex flex-col gap-1.5 px-3 py-2.5" role="alert">
            <FieldError>{s.status.message ?? "The server stopped."}</FieldError>
            {s.status.log ? <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md border bg-card p-2 font-mono text-2xs text-muted-foreground wrap-anywhere">{s.status.log}</pre> : null}
          </div>
        ) : null}
        <Row label="Ask before a tool runs">
          <SmallSelect value={s.approval} label={`When ${s.id} asks first`} className="w-40" disabled={busy === "approval"} options={APPROVALS} onChange={(v) => void run("approval", () => mcpApproval(s.id, v as Approval), "Couldn’t change that")} />
        </Row>
        {s.status.server?.name ? (
          <Row label="Server">
            <span className="truncate font-mono text-muted-foreground text-xs">
              {s.status.server.name}
              {s.status.server.version ? ` ${s.status.server.version}` : ""}
            </span>
          </Row>
        ) : null}
        {s.transport === "stdio" && s.cwd ? (
          <Row label="Starts in">
            <Truncate className="font-mono text-muted-foreground text-xs">{s.cwd}</Truncate>
          </Row>
        ) : null}
        {(s.transport === "http" ? s.headers : s.env).length ? (
          <Row label={s.transport === "http" ? "Headers" : "Environment"} description="Values are in the keychain.">
            <span className="truncate font-mono text-muted-foreground text-xs">{(s.transport === "http" ? s.headers : s.env).join(", ")}</span>
          </Row>
        ) : null}
        <div className="flex flex-col" role="group" aria-label={`Tools of ${s.id}`}>
          <div className="flex h-8 items-center px-3 text-subtle-foreground text-xs">Tools</div>
          {tools.length ? (
            tools.map((t) => (
              <div key={t.name} className={cn("flex min-h-11 items-center gap-3 border-t px-3 py-1.5", modeOf(t.name) === "off" && "opacity-60")}>
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-mono text-sm">{t.name}</span>
                    {t.destructive ? (
                      <Badge variant="outline" className="shrink-0 font-normal text-error-foreground">
                        Destructive
                      </Badge>
                    ) : t.readOnly ? (
                      <Badge variant="outline" className="shrink-0 font-normal">
                        Read only
                      </Badge>
                    ) : null}
                  </span>
                  {t.description ? <Truncate className="text-muted-foreground text-xs">{t.description}</Truncate> : null}
                </div>
                <SmallSelect value={modeOf(t.name)} label={`${t.name}`} className="w-36" disabled={busy === `tool:${t.name}`} options={TOOL_MODES} onChange={(v) => void run(`tool:${t.name}`, () => mcpTool(s.id, t.name, v as ToolMode), "Couldn’t change that tool")} />
              </div>
            ))
          ) : (
            <EmptyRow>{s.enabled ? "Start the server to see its tools." : "Turn the server on to see its tools."}</EmptyRow>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-1.5 px-3 py-2">
          <Button size="xs" variant="ghost-destructive" onClick={() => setRemoving(true)}>
            <Icon icon={icons.delete} />
            Remove
          </Button>
          <Button size="xs" variant="outline" onClick={onEdit}>
            <Icon icon={icons.edit} />
            Edit
          </Button>
          {s.enabled ? (
            <Button size="xs" variant="outline" pending={busy === "restart"} onClick={() => void run("restart", () => mcpRestart(s.id), `Couldn’t start ${s.id}`)}>
              <Icon icon={icons.reload} />
              {s.status.state === "ready" ? "Restart" : "Start"}
            </Button>
          ) : null}
        </div>
      </Panel>
      <ConfirmDialog open={removing} onOpenChange={setRemoving} title={`Remove ${s.id}?`} confirm="Remove" destructive onConfirm={() => void run("remove", () => mcpRemove(s.id), `Couldn’t remove ${s.id}`)}>
        <p>Its settings and the values saved in the keychain for it go. Agents stop getting its tools.</p>
      </ConfirmDialog>
    </div>
  );
}

// ---- The form ---------------------------------------------------------------------

type Pair = { key: number; name: string; value: string; saved: boolean };
let pairKey = 0;
const pairs = (names: string[]): Pair[] => names.map((name) => ({ key: ++pairKey, name, value: "", saved: true }));

function SecretPairs({ kind, list, onChange }: { kind: "env" | "header"; list: Pair[]; onChange: (next: Pair[]) => void }) {
  const what = kind === "env" ? "variable" : "header";
  const set = (key: number, patch: Partial<Pair>) => onChange(list.map((p) => (p.key === key ? { ...p, ...patch } : p)));
  return (
    <div className="flex flex-col gap-1.5">
      {list.map((p) => (
        <div key={p.key} className="flex items-center gap-1.5">
          <Input
            size="sm"
            className="w-2/5 font-mono"
            value={p.name}
            readOnly={p.saved}
            aria-label={`${kind === "env" ? "Variable" : "Header"} name`}
            placeholder={kind === "env" ? "API_KEY" : "Authorization"}
            onChange={(e) => set(p.key, { name: e.target.value })}
          />
          <Input
            size="sm"
            type="password"
            autoComplete="off"
            className="flex-1 font-mono"
            value={p.value}
            aria-label={`Value of ${p.name || `the ${what}`}`}
            placeholder={p.saved ? "Saved; type to replace" : kind === "env" ? "value" : "Bearer …"}
            onChange={(e) => set(p.key, { value: e.target.value })}
          />
          <Button size="icon-sm" variant="ghost-muted" aria-label={`Remove ${p.name || `this ${what}`}`} onClick={() => onChange(list.filter((x) => x.key !== p.key))}>
            <Icon icon={icons.close} />
          </Button>
        </div>
      ))}
      <Button size="xs" variant="ghost" className="self-start" onClick={() => onChange([...list, { key: ++pairKey, name: "", value: "", saved: false }])}>
        <Icon icon={icons.add} />
        Add {what}
      </Button>
    </div>
  );
}

function ServerDialog({ server, open, onOpenChange, onSaved }: { server: McpServer | null; open: boolean; onOpenChange: (o: boolean) => void; onSaved: (v: McpView) => void }) {
  const spaces = useSpaceList();
  const active = useNav((s) => s.activeSpace);
  const [id, setId] = useState(server?.id ?? "");
  const [transport, setTransport] = useState<"stdio" | "http">(server?.transport ?? "stdio");
  const [command, setCommand] = useState(server && server.transport === "stdio" ? joinCommand([server.command, ...server.args]) : "");
  const [cwd, setCwd] = useState(server?.cwd ?? "");
  const [url, setUrl] = useState(server?.url ?? "");
  const [env, setEnv] = useState<Pair[]>(pairs(server?.env ?? []));
  const [headers, setHeaders] = useState<Pair[]>(pairs(server?.headers ?? []));
  const [reach, setReach] = useState<string[]>(server?.spaces ?? (active ? [active] : []));
  const [approval, setApproval] = useState<Approval>(server?.approval ?? "ask");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const f = useId();

  const secrets = (list: Pair[], before: string[]) => {
    const out: Record<string, string | null> = {};
    for (const n of before) if (!list.some((p) => p.saved && p.name === n)) out[n] = null;
    for (const p of list) {
      const name = p.name.trim();
      if (!name) continue;
      if (!p.saved || p.value) out[name] = p.value;
    }
    return out;
  };

  const submit = async () => {
    setError(null);
    let input: McpServerInput;
    try {
      if (!id.trim()) throw new Error("Give the server a name.");
      if (transport === "stdio") {
        const words = splitCommand(command.trim());
        if (!words.length) throw new Error("Give the command that starts the server.");
        input = { id: id.trim(), transport, command: words[0]!, args: words.slice(1), cwd: cwd.trim() || null, env: secrets(env, server?.transport === "stdio" ? server.env : []), spaces: reach, approval };
      } else {
        if (!url.trim()) throw new Error("Give the server’s address.");
        input = { id: id.trim(), transport, url: url.trim(), headers: secrets(headers, server?.transport === "http" ? server.headers : []), spaces: reach, approval };
      }
    } catch (e) {
      setError((e as Error).message);
      return;
    }
    setBusy(true);
    try {
      const v = await mcpSave(input, server?.id);
      onSaved(v);
      const saved = v.servers.find((s) => s.id === v.saved);
      if (saved?.status.state === "error") toast.error(`${v.saved} was saved, but didn’t start`, saved.status.message);
      else toast.success(server ? `${v.saved} saved` : `${v.saved} added`, saved?.status.state === "ready" ? `${saved.status.tools?.length ?? 0} tools` : undefined);
      onOpenChange(false);
    } catch (e) {
      setError(cleanMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{server ? `Edit ${server.id}` : "Add an MCP server"}</DialogTitle>
        </DialogHeader>
        <DialogPanel className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor={`${f}-id`}>Name</Label>
            <Input id={`${f}-id`} className="font-mono" autoFocus={!server} value={id} maxLength={32} placeholder="github" onChange={(e) => setId(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_"))} />
            <p className="text-muted-foreground text-xs">Tools are offered as {id || "name"}__tool.</p>
          </div>
          <ToggleGroup variant="segmented" aria-label="How Phaethon reaches it" value={[transport]} onValueChange={(v) => v.length && setTransport(v[v.length - 1] as "stdio" | "http")}>
            <Toggle value="stdio">Command</Toggle>
            <Toggle value="http">URL</Toggle>
          </ToggleGroup>
          {transport === "stdio" ? (
            <>
              <div className="space-y-1.5">
                <Label htmlFor={`${f}-cmd`}>Command</Label>
                <Input id={`${f}-cmd`} className="font-mono" value={command} placeholder="npx -y @modelcontextprotocol/server-filesystem ~/Documents" onChange={(e) => setCommand(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${f}-cwd`}>Starts in</Label>
                <Input id={`${f}-cwd`} className="font-mono" value={cwd} placeholder="~ (home folder)" onChange={(e) => setCwd(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label>Environment</Label>
                <SecretPairs kind="env" list={env} onChange={setEnv} />
              </div>
            </>
          ) : (
            <>
              <div className="space-y-1.5">
                <Label htmlFor={`${f}-url`}>Streamable HTTP endpoint</Label>
                <Input id={`${f}-url`} className="font-mono" type="url" value={url} placeholder="https://example.com/mcp" onChange={(e) => setUrl(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label>Headers</Label>
                <SecretPairs kind="header" list={headers} onChange={setHeaders} />
              </div>
            </>
          )}
          <div className="flex items-center justify-between gap-3">
            <Label>Spaces</Label>
            <SpacesPicker every value={reach} spaces={spaces} label="Spaces that may use this server" onChange={setReach} />
          </div>
          <div className="flex items-center justify-between gap-3">
            <Label>Ask before a tool runs</Label>
            <SmallSelect value={approval} label="Ask before a tool runs" options={APPROVALS} onChange={(v) => setApproval(v as Approval)} />
          </div>
          <FieldError>{error}</FieldError>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button size="sm" pending={busy} onClick={() => void submit()}>
            {server ? "Save" : "Add server"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

const IMPORT_EXAMPLE = `{
  "mcpServers": {
    "github": {
      "type": "http",
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": { "Authorization": "Bearer …" }
    },
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "~/Documents"]
    }
  }
}`;

function ImportDialog({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; onDone: (v: McpView) => void }) {
  const spaces = useSpaceList();
  const active = useNav((s) => s.activeSpace);
  const [json, setJson] = useState("");
  const [reach, setReach] = useState<string[]>(active ? [active] : []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const f = useId();
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await mcpImport(json, reach);
      onDone(r);
      if (r.added.length) toast.success(`Added ${r.added.join(", ")}`, r.skipped.length ? `Skipped ${r.skipped.map((s) => `${s.name} (${s.reason})`).join("; ")}` : undefined);
      else toast.error("Nothing was added", r.skipped.map((s) => `${s.name}: ${s.reason}`).join("; ") || undefined);
      if (r.added.length) {
        setJson("");
        onOpenChange(false);
      }
    } catch (e) {
      setError(cleanMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Import MCP servers</DialogTitle>
          <DialogDescription>The mcpServers JSON from Claude Desktop, Claude Code, Cursor or VS Code. Values go to the keychain.</DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor={`${f}-json`}>JSON</Label>
            <Textarea id={`${f}-json`} className="font-mono" rows={12} value={json} placeholder={IMPORT_EXAMPLE} spellCheck={false} onChange={(e) => setJson(e.target.value)} />
            <FieldError>{error}</FieldError>
          </div>
          <div className="flex items-center justify-between gap-3">
            <Label>Spaces</Label>
            <SpacesPicker every value={reach} spaces={spaces} label="Spaces that may use the imported servers" onChange={setReach} />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button size="sm" pending={busy} disabled={!json.trim()} onClick={() => void submit()}>
            Import
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function McpSection() {
  const spaces = useSpaceList();
  const state = useLoad(mcpList, [], MCP_KEY);
  const [editing, setEditing] = useState<McpServer | "new" | null>(null);
  const [importing, setImporting] = useState(false);
  return (
    <>
      <SettingsGroup
        label="Servers"
        note="Servers and their values stay on this computer. Every agent in a space gets the tools of the servers that reach it."
        action={
          <>
            <Button size="xs" variant="ghost" onClick={() => setImporting(true)}>
              <Icon icon={icons.upload} />
              Import JSON
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setEditing("new")}>
              <Icon icon={icons.add} />
              Add server
            </Button>
          </>
        }
      >
        <Loader state={state} errorTitle="Couldn’t read the MCP servers" skeleton={<SkeletonRows count={2} className="px-3 py-2" />}>
          {(v) => (v.servers.length ? v.servers.map((s) => <ServerRow key={s.id} server={s} state={state} spaces={spaces} onEdit={() => setEditing(s)} />) : <EmptyRow>No MCP servers yet.</EmptyRow>)}
        </Loader>
      </SettingsGroup>
      {editing ? (
        <ServerDialog
          key={editing === "new" ? "new" : editing.id}
          server={editing === "new" ? null : editing}
          open
          onOpenChange={(o) => !o && setEditing(null)}
          onSaved={(v) => state.setData(v)}
        />
      ) : null}
      <ImportDialog open={importing} onOpenChange={setImporting} onDone={(v) => state.setData(v)} />
    </>
  );
}
