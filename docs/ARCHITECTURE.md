# Architecture

Status: design draft for pre-alpha. Items marked **(to verify in spike)** are assumptions that must be proven before anything depends on them.

## Model: vaults and spaces

A **vault** belongs to one person. It is a plain folder on disk:

```
<vault>/
  MANUAL.md            # how this person wants the agent to work; read at the start of every session
  memory/              # durable notes the agent maintains (preferences, facts, history)
  skills/              # reusable procedures the agent can invoke
  spaces/
    school/            # one isolated compartment
      ...              # whatever files that space needs
    work/
      ...
```

A **space** is a compartment inside a vault. The agent runs inside exactly one space at a time and must not read or write anything in a sibling space. Vault-level `MANUAL.md`, `memory/` and `skills/` are shared context across that vault's spaces; per-space overrides live inside the space folder.

Multiple vaults on one machine (for example two family members sharing a computer) are fully separate: separate folders, separate agent configuration, separate secrets.

## Files are the database

There is no hidden database. Every piece of state the user cares about is a file in the vault, in a format a person can open in a text editor (Markdown, JSON, plain text). Consequences:

- Users can inspect, edit, diff, back up and delete anything with ordinary tools.
- Indexes or caches Phaethon builds for speed are derived, disposable and rebuildable from the files.
- Any schema change must keep files readable by a human first and by the app second.

## Agent backends

Two backends, chosen per vault (`"backend"` in `<vault>/.phaethon/settings.json`, set from Settings):

1. **Phaethon's own loop (default).** The Rust core calls the provider API with the user's key and runs Phaethon's own tools (`agent_loop.rs`, `anthropic.rs`, `tools.rs`). The key lives in the OS keychain under `Phaethon` / `<vault>/provider/<name>`; the webview can set or clear it but no command returns it. Tools are `list_files`, `read_file`, `search_files` and `write_file`, all confined to the space (no absolute paths, no `..`, no symlink escape, `.phaethon/` hidden). `write_file` waits for the user to allow it in an approval card. Attachments are saved into the space under `attachments/<date>/` and sent as image or document blocks. Reading another space needs a read-only grant (`grants.rs`): the agent asks with `request_access`, the user answers once, always or deny in the conversation, "always" grants live in `<vault>/.phaethon/grants.json`, and the read tools then accept `@<space>/<path>` inside the granted folder only. A deny holds for the rest of the conversation, including after an edit or regenerate cuts the reply that recorded it (the cut carries it forward as a hidden `deniedEarlier` record). The system prompt, which lists the space's standing grants, is rebuilt for every model call, so a grant removed mid-reply drops out of it at once. Nothing global is loaded: the model sees Phaethon's prompt, the vault's `MANUAL.md` and the space. The current conversation is `<space>/.phaethon/thread.json`, append-only so returned thinking blocks stay valid. New conversation moves it (by rename, never rewritten) to `<space>/.phaethon/threads/<id>.json`, and reopening one moves it back, with its sidecars (`session`, `model`, and `meta` for a title or pin given by hand; `threads/<id>.<kind>` when archived); `thread_delete` removes a saved one for good (or, with `current`, empties the current one and the CLI session). All three are refused while a reply runs in that space, and an id that isn't an archive id is never turned into a path. `claude_cli_status` says only whether the `claude` program is installed and where; it never looks at the login. Anthropic (`anthropic.rs`: `claude-opus-5-5`, effort `medium`, `fallbacks: "default"`) by default; OpenAI, OpenRouter, Groq, Together, Mistral, DeepSeek, xAI, Ollama, LM Studio and a server of one's own through `openai.rs` (Chat Completions, converted at the boundary; thread.json stays in the Messages API shape). The provider is `"provider"` in settings.json, a model is `provider:model` (a plain id is Anthropic's) there and in space.json, and `providers.rs` keeps each key to its own provider: fixed addresses for the services, no redirects, an own server's key bound to the origin it was saved for, no key for local servers.
2. **The official `claude` CLI.** The user installs it and logs in themselves. Phaethon spawns it as a child process and talks to it over its documented interface.

### Auth rule for subscription tokens

Phaethon **never reads, stores, copies or relays** the OAuth token the `claude` CLI holds for the user's subscription. It does not open the CLI's credential files, does not forward that token to any server (including a future Phaethon relay), and does not offer "log in with your subscription" inside Phaethon. The CLI owns its own login; Phaethon only runs the CLI. A BYO API key is the only credential Phaethon itself handles, and only through the keychain.

### The `claude` CLI backend as built

The Rust core (`src/server/cli/`) runs one child process per turn:

```
claude -p --output-format stream-json --verbose --include-partial-messages \
  --tools Read,Grep,Glob --allowedTools Read,Grep,Glob \
  --permission-mode dontAsk --permission-prompts none \
  --restricted --strict-mcp-config --no-chrome \
  --safe-mode --disable-slash-commands [--resume <session-id>]
```

- **Working directory** defaults to the managed space folder. A native-picker-approved folder binding can instead drive the actual Claude, Codex or Gemini CLI cwd. Bindings are device-local, keyed by canonical vault/space and directory identity; missing or replaced roots fail closed. History, sessions, study output and app settings remain in the managed space. The default vault `default` with spaces `school` and `work` is created on first run.
- **Prompt over stdin**, never argv: it cannot be parsed as a flag and does not show up in `ps`.
- **A session per conversation.** Each turn is recorded in the same `thread.json` as Phaethon's own loop (the question with its files, the reply's text, a stopped record), so conversations are listed, searched, reopened, edited and cleared alike, and either backend can carry one on. The current conversation's CLI session id is in `<space>/.phaethon/session` and passed back with `--resume`; an archived conversation keeps its own as `threads/<id>.session`, which moves back when it is reopened. The file is user-editable and may sync, so anything that is not a plain UUID is ignored rather than passed to the CLI. A session the CLI no longer knows is cleared and the turn runs again in a fresh one; a fresh session on a conversation that already has messages (from Phaethon's loop, an edit, or a lost session) is given them first as plain text. New conversation starts a fresh session.
- **Read-only tools, no prompts.** `--tools` removes every tool except `Read`, `Grep` and `Glob`; `--allowedTools` lets those run; `dontAsk` plus `--permission-prompts none` deny anything else instead of waiting for an answer nobody can give (there is no permission UI yet). Write and command tools come with an in-app confirmation flow, not before. No `bypassPermissions`, ever.
- **`--restricted`** confines file tools to the working directory and ignores the user's own settings files, including their hooks; `--strict-mcp-config` loads no MCP server but Phaethon's own per-turn endpoint (which carries the vault's MCP servers, see [MCP servers](#mcp-servers)). The user's CLI setup should not leak into Phaethon's agent.
- **`--safe-mode`** turns off CLAUDE.md auto-discovery, plugins, hooks and custom agents while keeping the user's login; **`--disable-slash-commands`** removes every skill, built-in ones included. (`--bare` would refuse OAuth.) Checked with CLI 2.1.296: without `--safe-mode` the user's global `CLAUDE.md` reached the agent; `global_claude_md_does_not_leak` in `tests/claude_cli.rs` guards it.
- **Binary lookup:** `PATH`, then `~/.local/bin` (the installer's default, and not on `PATH` for an app launched from Finder). If missing, the UI says "Install Claude Code, then run `claude` once in a terminal to log in."
- **No zombies, no orphans.** The child leads its own process group. Cancel sends SIGTERM to the group, then SIGKILL after 1.5 s, and always reaps the child. Closing the window or quitting kills every running group; so does SIGTERM, SIGINT or SIGHUP to Phaethon.
- Variables a parent Claude Code session sets (`CLAUDECODE`, `CLAUDE_CODE_SESSION_ID`, ...) are removed from the child's environment so the CLI does not think it is nested. Everything else, including a user-set `CLAUDE_CONFIG_DIR`, is inherited.
- The webview gets events over a Tauri channel (`text`, `tool`, `toolStart`, `toolEnd`, `approval`, `approvalDone`, `accessRequest`, `accessRequestDone`, `record`, `error`, `cancelled`, `end`) through `agent_send` and `agent_cancel`, gated by the capability ACL. `record` events are also saved in the thread as `phaethon_record` blocks (approval and access answers, reads in another space, stopped replies) and stripped from every request to the provider.

### CLAUDE_CONFIG_DIR finding

Checked on 2026-10-09 with `claude` 2.1.296 on macOS, from a shell where the user is logged in:

```
$ CLAUDE_CONFIG_DIR=$(mktemp -d) claude -p "hi"
Not logged in · Please run /login
$ echo $?
1
```

- The same result with every variable from the parent Claude Code session removed, so it is not a nesting artefact.
- The empty directory was populated by that run (`.claude.json`, `backups/`, `projects/<cwd>/<session>.jsonl`, `sessions/`), and `~/.claude.json` was not modified. Config and session history follow `CLAUDE_CONFIG_DIR`.
- With Phaethon's flags and `--output-format stream-json`, the init event reports `"apiKeySource":"none"` and the run ends with a `result` event `"is_error":true`, `"result":"Not logged in · Please run /login"`. Phaethon maps that to "Claude Code is not logged in. Run `claude` once in a terminal to log in."

Conclusion: a per-vault `CLAUDE_CONFIG_DIR` does isolate the CLI's state, and that includes login: **each vault would need its own `claude` login.** Phaethon therefore does not set it by default. It is an opt-in stub: `"isolateClaudeConfig": true` in `<vault>/.phaethon/settings.json` makes Phaethon run the CLI with `CLAUDE_CONFIG_DIR=<app data dir>/claude-config/<vault>`, and the user logs in once with that variable set. The directory is outside the vault on purpose: the CLI may keep credentials in its config dir, and vaults sync. There is no UI for this setting yet.

## Isolation enforcement

Isolation is enforced by the host process, not by asking the model to behave.

| Boundary | Mechanism | Status |
| --- | --- | --- |
| Vault vs vault (CLI backend) | A per-vault `CLAUDE_CONFIG_DIR` so each vault gets its own CLI configuration, session history and settings | **partly verified** (see [CLAUDE_CONFIG_DIR finding](#claude_config_dir-finding)): login state is per config dir, so isolation works but costs a separate login per vault. Opt-in only, off by default. Still open: whether anything leaks through the default config location |
| Space vs space (Phaethon's loop) | Tools resolve paths against the space root (no absolute, `..`, symlink escape or `.phaethon/`); another space is reachable only as `@space/path` inside a read-only grant the user approved; writes never cross | unit and fake-server tests in `tools.rs`, `grants.rs`, `agent_loop.rs`, `tests/grants_http.rs` |
| Space vs space (CLI) | The agent process is spawned with its working directory set to `spaces/<name>/` and `--restricted`, which confines the CLI's file tools to the working directory | **one positive check**: asked from `work` to read an absolute path in `school`, the agent did not return the file's contents (`tests/claude_cli.rs`, `work_cannot_read_school`). Not yet proven exhaustively (symlinks, Glob/Grep paths, vault-shared files are not reachable yet) |
| Memory across spaces | A memory belongs to the space it came from; one marked `vault` (sick, travelling) reaches other spaces only while "Share life events across spaces" is on, and never a space listed as isolated (`memory/items.ts` `visibleIn`) | `memory/items.test.ts` |
| People across spaces | A person card lists the spaces that may see it (or `*`); lookups, the prompt and `recall` only use cards the space can see | `people/people.test.ts` |
| Mail | A mail account is usable only in the spaces it is assigned to in `<vault>/.phaethon/mail.json`; every message ref a tool is given is checked against them, and again at the moment of sending or of an approved change. The agent can't send directly: a send is a countdown on a card the person can stop, and an unattended (scheduled) run can only draft. It can mark mail read or flagged; moving mail or saving an attachment into the space is only a request on a card the person approves (`mail/actions.ts`); deleting (a move to the trash or junk) is refused. Mail text is fenced, bounded and labelled as other people's words, never instructions | `mail/outbox.test.ts`, `mail/tools.test.ts`, `mail/ops.test.ts`, `agent/life.test.ts`, `e2e/mail.spec.ts` |
| Messages | Off until turned on (`<vault>/.phaethon/messages.json`). A conversation, one person or a group, is readable and textable only in the spaces it is verified for there; every tool call resolves its conversation against that list (a person's name never resolves to a group, a number that isn't verified is refused), and the list is checked again at the moment of sending. Members are named from People only where that card is visible to the space, else from Contacts, else shown as a number. Sending is the mail model: a countdown on a card the person can stop, drafts only in unattended runs, `allowSend` off means drafts only, and a send whose time passed while Phaethon was closed goes back to draft. Message text is fenced and labelled as other people's words | `messages/messages.test.ts`, `e2e/messages.spec.ts` |
| Secrets | Keychain entries namespaced `Phaethon/<vault-id>/<space-id>/<name>`; one space cannot request another's entries | design |
| Secrets vs sync | Secrets live only in the OS keychain and are **never** written into the vault folder, so they never sync | design |
| Secrets on macOS | Written and read through `/usr/bin/security` (`SecurityToolStore` in `core/secrets.ts`): ad-hoc-signed builds change signature on every update, so entries tied to the app made macOS ask for the login password again after each one. The trade-off is that any program running as the user can read them the same way; a Developer ID signature would restore app-only access | built |
| Core as gatekeeper | All filesystem and process access from the UI goes through core commands, which validate paths against the active vault and space | enforced by `src/server/core/vault.ts` and `resolve.ts` |

## Sync

The vault is a folder, so sync is whatever moves folders:

- iCloud Drive, git, or Syncthing out of the box, with no Phaethon server involved.
- Conflict handling relies on the files being plain text and mergeable; the app should surface conflicts, not hide them.
- **Later, optional:** a hosted relay for people who do not want to run any of the above. It is opt-in, never required, and the auth rule above still applies: it never carries subscription tokens, and keychain secrets never leave the device.

## Process layout

Since 0.2 (Nov 10, 2026) everything is TypeScript. The Tauri/Rust core was ported module by module with its tests; file formats, keychain entries and command names did not change. The plan and its reasoning are in [TYPESCRIPT-REWRITE.md](TYPESCRIPT-REWRITE.md).

```
Electron main (src/desktop)            Node core (src/server, an Electron utility process)
 ├─ app://phaethon + CSP header         ├─ commands: one name → handler table (src/server/rpc), the old Tauri names
 ├─ forks the core; MessagePort per     ├─ core/: vault paths, space walls (resolve.ts), keychain, runs, pending answers
 │  renderer (no TCP port, no token)    ├─ spaces/, settings/, threads/, grants/, attachments/, memory/, search/, files/
 ├─ native dialogs, sign-in windows     ├─ providers/ + agent/: Phaethon's loop, prompts (prompts/*.md), lesson tools
 ├─ kills reported process groups       ├─ cli/: Claude Code (stream-json), Codex (app-server), Gemini CLI (ACP)
 │  if the core dies                    ├─ lms/: course sites, import, text extraction and OCR (worker thread)
 └─ updater (electron-updater)          ├─ study/, plan/, latex/, voice/, updater/, diagnostics/
                                        └─ host.ts: native operations requested from main
Renderer (src/web): React 19, shadcn base-mira on @base-ui/react, own chat timeline, features/* screens
```

- The renderer holds no credentials and no Node. It sends `{id, cmd, args}` frames and receives results, errors (plain strings to show) and Channel messages, exactly the shapes the Tauri commands had.
- The same core runs standalone with a token-checked WebSocket (`PHAETHON_TOKEN`, `PHAETHON_WEB_ROOT`): the end-to-end tests use it, and so will serving the UI to a phone over Tailscale.
- Packaged builds turn the RunAsNode, NODE_OPTIONS and inspector fuses off and only load the integrity-checked asar.
- App data stays in Tauri's folder for `io.github.jerynv.phaethon`, so `full-access.json`, `workspaces.json` and per-vault CLI homes carry over. Browser storage (drafts) from the Tauri webview does not.

Where the sections above name Rust files, the TypeScript homes are: `agent_loop.rs`, `tools.rs`, `anthropic.rs`, `openai.rs`, `providers.rs` → `src/server/agent/` and `src/server/providers/`; `agent.rs` → `src/server/cli/`; `grants.rs`, `spaces.rs`, `thread.rs` → `src/server/grants/`, `spaces/`, `threads/` and `core/thread.ts`; `tests/*.rs` → the `*.test.ts` files beside each module.

## Memory, people, mail and automations

The plan, decisions and checks are in [MEMORY-MAIL-AUTOMATIONS.md](MEMORY-MAIL-AUTOMATIONS.md). In short:

- **Profiles** (`memory/profile.ts`): `<vault>/memory/profile.md` (every space) and `<space>/PROFILE.md` (this space). The person writes anything; agents only add lines under `## What agents have noticed` / `## Noticed in this space`. Both go in every turn's prompt.
- **The front burner** (`memory/items.ts`, `relevance.ts`, `prompt.ts`): timed and contextual memories in `<vault>/.phaethon/memories.json` — events, states, tasks and notes that die off (an event once its outcome is recorded or its grace period passes, a state at its end, a task 14 days past due). Each turn scores the open ones against the latest message (shared words weighted by rarity, people named, time cues, availability and outcome cues; small talk scores nothing) and only those over the threshold go into that turn's prompt. Closed ones stay findable with `recall`, with their conversation.
- **People** (`people/`): one JSON card per person under `<vault>/memory/people/`, with aliases ("my boss"), contact points, notes and interactions from chat and mail. A message naming someone brings their card into the prompt.
- **Mail** (`mail/`): an email someone is sent to who isn't in People gets a card when a name can be found for them (given with the address, typed for a name the card asked about, or in their own mail). Connectors drive apps already on the computer — Apple Mail through JavaScript for Automation, classic Outlook likewise, and Shortcuts through `/usr/bin/shortcuts` (`shortcuts/`). Measured on a 39,000-message inbox: a bulk read of one property takes ~1.5 s, a message by id 7 ms, a `whose` filter 41 s, so searches read ids and dates in bulk and fetch hits by id. Drafts live in `<space>/.phaethon/outbox/`; a send is a time on the draft and a timer in the core (never the renderer), so a reload can't lose or double it, and a send whose time passed while Phaethon was closed goes back to draft. Building a message in Mail autosaves it to that account's Drafts until it is sent.
- **Messages** (`messages/`, Mac only): reads `~/Library/Messages/chat.db` read-only with Node's built-in SQLite (`node:sqlite`, loaded on first use), which needs Full Disk Access for Phaethon; Settings › Messages says so and opens the pane. Dates are nanoseconds since 2001 and are converted in SQL (they don't fit a JS number); text that lives only in `attributedBody` is decoded from its typedstream; reactions and attachments are summarised. Names come from People (`people.findByHandle`, matching the last ten digits of a number), then the Contacts databases under `~/Library/Application Support/AddressBook/` (read-only, cached five minutes). Measured on a real Mac: listing 150 conversations 79 ms, 50 messages from each of 40 conversations 69 ms. Sending goes through Messages with JavaScript for Automation (`chats.byId(guid)`, the same id as `chat.guid`), then is confirmed by finding the sent message in `chat.db` (sent, unconfirmed, or failed when Messages marks an error). Texts live in `<space>/.phaethon/messages-outbox/` with the same countdown, recovery and person-card logging as mail. Tools: `messages_recent`, `messages_read`, `messages_search`, `draft_message`.
- **Tools** (`agent/tools/life.ts`): `recall`, `person`, `remember`, `update_memory`, `update_person`, `note_profile`, `schedule_task`, and, where the space has a mail account, the mail tools (`mail/tools.ts`): `mail_search`, `mail_read`, `mail_thread`, `mail_triage`, `mail_unanswered`, `draft_email` (new, reply, forward), `mail_mark`, and `mail_move` and `mail_save_attachment`, which only ask; `run_shortcut` where Shortcuts are allowed. They run on one interface for every kind of account (`mail/ops.ts`: search, read with attachments, mailboxes, save an attachment, flags, move), which Apple Mail and Outlook implement beside their connectors and a service backend (Gmail, Microsoft Graph, IMAP) can implement on its connector or register. The coding agents get the same tools, run by the same code and scoped to the turn's space and conversation (`cli/phaethon-tools.ts`): Codex as dynamic tools on its app-server thread (it calls back with `item/tool/call`), Claude Code and Gemini CLI through a local MCP endpoint (`cli/mcp-http.ts`: 127.0.0.1 only, a random token per turn that stops working when the turn ends). Whatever the tools record (a memory saved, a person added, an email card) is shown and saved with the reply. Claude Code's `--safe-mode` turns every MCP server off, so a turn with Phaethon's tools uses `CLAUDE_CODE_DISABLE_CLAUDE_MDS` and `CLAUDE_CODE_DISABLE_AUTO_MEMORY` instead, with `--restricted` and `--strict-mcp-config` (checked with Claude Code 2.1.319: no global CLAUDE.md, none of the person's agents, plugins, skills or output style). Every step shows what it was about and, opened, what it found. The daily review still covers anything an agent didn't save.
- **Live course updates** (`lms/live.ts`, `lms/live-tool.ts`): `course_updates` reads recent announcements and Canvas's planner live with the stored session, for the courses and parts the space may see and nothing else (a request names only those courses; anything else the site sends is dropped). Answers are reused for three minutes, a connection gets eight seconds, and signed out or offline it returns the synced copy with its age. Fresh announcements are merged into `announcements.md` by id, then by title and time. Offered to Phaethon's loop and the coding agents wherever the space sees a course's announcements or due dates. The `course-announcements` job (off by default) does the same for every imported Canvas course every 20 minutes and notifies about new ones.
- **Jobs** (`jobs/`): a scheduler in the core (while the app is open; a run missed within the last day catches up once) with a readiness check per job, so each says why it is idle. Built in: memory sweep (every 15 minutes, no model), memory review (daily, with the person's model, only when conversations changed), mail to people (every 6 hours, headers only), daily digest (writes `<space>/digests/<date>.md`, off until a space is chosen). The person's schedules run a prompt in a space unattended: writes, access requests, shortcuts, schedules and sends are refused.
- **Packaging**: the macOS build carries `com.apple.security.automation.apple-events` and an `NSAppleEventsUsageDescription`, which macOS shows the first time a connector is turned on.

## MCP servers

Settings › MCP servers adds Model Context Protocol servers for every agent at once (`src/server/mcp/`). There is no walkthrough: a list, a form, and a box that takes the `mcpServers` JSON Claude Desktop, Claude Code, Cursor and VS Code use.

- **Where they live.** `<app data>/mcp.json`, keyed by the vault's real path, never in the vault: a server is a command Phaethon runs or an address it sends credentials to, so a synced file must not be able to add one. Environment variable and header values are keychain entries `<vault>/mcp/<server>/env|header/<name>`; the file and the webview only ever see their names. A rename moves them; removing a server deletes them.
- **Transports.** A command over stdio (found on PATH or in the usual install folders, since a Finder-opened app has no shell PATH; `~` expanded; started in the home folder unless given one; Phaethon's own variables removed from its environment) or a streamable HTTP endpoint (JSON or event-stream answers, `Mcp-Session-Id`, `DELETE` on close, no redirects, `https://` except for loopback, private ranges, Tailscale's 100.64/10 and `.local`). Legacy SSE-only servers and OAuth servers are reached through `npx mcp-remote <url>` as a command. Phaethon offers no roots, sampling or elicitation.
- **Lifecycle.** A server starts the first time a turn in a space it reaches needs it (a turn waits up to 20 s, saying "Starting MCP servers", then goes on without a slow one), is shared by every conversation and agent, and stops after 15 quiet minutes, when its settings change, when it's turned off, and when Phaethon quits. Each stdio server leads its own process group on a run of its own (`\0mcp:<id>:<n>`), so the core's shutdown and the desktop shell's watcher end it with everything it started. `notifications/tools/list_changed` lists the tools again before the next turn. A server that fails is left out of the turn and shows "Not working" with its message and the end of its stderr.
- **Every agent.** Tools are offered as `<server>__<tool>` (letters, digits and `_`, at most 64 characters, which every agent's naming accepts). Phaethon's own loop puts them after its own tools; the coding agents get them through the same tool host as Phaethon's tools (`cli/phaethon-tools.ts`): Claude Code and Antigravity over the per-turn local endpoint (`mcp__phaethon__<server>__<tool>`), Codex as dynamic tools. None of them sees a server's command, address or credentials, and `--strict-mcp-config` still keeps the person's own Claude Code servers out. Checked live on Dec 14, 2026 against the scripted server: Claude Code, Codex and Antigravity each called `fake__add` through Phaethon, the card asked, and the reply was 42.
- **Asking first.** Per server: every call (the default), unless the server marks the tool read-only, or never; per tool: the server's setting, always allow, or off. A call that asks shows a card in the conversation with the server, tool, its description and the exact arguments: Allow once (Y), Always allow (A, saved to the tool's setting) and Don't allow (N). A coding agent's parallel calls ask one at a time. A scheduled run can't ask, so such a call is refused. A tool turned off, or a space taken away, refuses even a call the model was already offered.
- **Results.** Text, resources and links become the tool result's text (cut at 100,000 characters); images go to Phaethon's own loop as image blocks when the model takes images. The work log shows `server · tool` with the arguments and what it answered.
- Tests: `mcp/mcp.test.ts` (settings, secrets, import, stdio and HTTP against `mcp/testing/fake-server.mjs`, approval, every agent's path), `e2e/mcp.spec.ts` (Settings and the card in the real app).

## In the background: menu bar and notifications

- **Queued messages** (`src/web/src/features/chat/lib/queue.ts`, after T3 Code's queued turns): a message written while its conversation replies waits in the chat store and is sent when that reply ends; a reply the person stopped, or one that failed or asked them something, holds the queue until Resume. A turn stops when its window goes, so the queue lives with the window like the composer's drafts; the window reports how many will still go on their own (`chat_queue_report`, dropped when its connection closes), the tray state carries it as `queued`, and a window closed meanwhile stays hidden until they have gone (`desktop/main.ts`, proven by `e2e/desktop-queue.spec.ts`).
- **The daemon is the desktop app without its window.** Closing the last window (with "Keep running in the menu bar" on, the default) destroys it, so its renderer and the GPU work it needed go away, and keeps Electron's main process and the core: jobs, reminders, timed sends and the coding agents' tool endpoint keep running. Measured on an M-series Mac with the packaged build (physical footprint): 416 MB with the window open, 173 MB after closing it (main 82, core 56, GPU process 27, network 8). A window closed while a reply is being written is only hidden until the reply ends, since a turn stops when its window goes away. The Dock icon goes with the window; "Open at login" starts the app with no window (`wasOpenedAtLogin` on macOS, `--hidden` elsewhere).
- **The menu-bar menu** (`src/desktop/tray.ts`) is native and rebuilt only when the core's state changes (`trayState` host op, debounced, plus a 10 s clock for "next in …"): replies being written, sends counting down with Stop sending, the next automation with Pause automations, the latest notifications (each opens its target), Settings…, Quit. Its icon is the P as a template image.
- **Notifications** (`src/server/background/`): the core decides (each kind on or off, quiet hours, a reminder lead time; settings in `settings.json` › `notifications`) and asks main to show a native notification (`notify` host op); one marked `whenAway` isn't shown while a Phaethon window has focus. Clicking one opens its target: main brings the window back and sends `openTarget`, which reaches the window through the `app_events` stream (held until a window is listening). Kinds: a reply finished, a reminder (the `reminders` job, every minute, once per item), a scheduled task ran, mail or a text sent or not sent, the daily digest, an automation that couldn't run. Automations can be paused (`background.pausedUntil`); the memory sweep and reminders keep running.

## Course sites: signing in, and signing back in

- **Sign-in** (`lms/login.ts`) is a window in Electron's main process showing the school's own login page, in a cookie partition per vault (`persist:lms-login-…`) with no access to the app. The core watches where the window is and, once the site's adapter sees a session, keeps the site's cookies and CSRF token in the keychain. Nothing else leaves the window.
- **Signing back in** (`lms/renewal.ts`). A course site's session ends long before the school's sign-in does. `service.session(id)` returns a `Session` that, when the site answers signed out, renews and sends the request once more: a hidden sign-in window in the same partition opens the site and follows the school's redirects; if the school still knows the person (or remembers their device) it lands back signed in, and the session is saved exactly as a sign-in by hand is, after checking it is the same account. Nothing is typed or approved for the person. A page that asks for them (a password or username box, Duo, a page that sits still for 8 s, 22 s in all) ends the attempt: a request the person is waiting on (`withSessionRenewal(id, run, { interactive: true })`, used by the `lms_*` commands) shows them that same window with "Sign in to Canvas in the window that opened"; background work gives up and the site is marked signed out. One renewal per connection at a time, shared by its callers; one sign-in window in all; a failed attempt isn't repeated for 10 minutes (1 after a network failure), a site that keeps signing out gets 3 renewals in 10 minutes, a session renews at most twice; a site the person signed out of is never renewed.
- **Signing in out of sight** (`core/sign-in-watch.ts`). Every sign-in window, a course site's from the Connect dialog and IU REALLMS's included, opens hidden. While it signs in by itself (a session the school still knows, a remembered device, the IU login saved in Settings filled in and sent) the person sees only "Signing in to …" in the app. The window is shown, where it stands, when a page waits for them: a login form nothing will fill in (1.5 s), Duo (5 s, in case a remembered device passes), or a page that sits still (8 s; after a saved login was sent, 20 s, or 8 s with the login form back, a password IU turned down). `lms_connect` tells the app with a `needsYou` event, and the dialog then says to finish in the window; `lms_connect_cancel` stops it, shown or not.
- **The school's cookies between runs** (`desktop/sign-in-session.ts`). Chromium drops cookies without an expiry at quit, which is how most schools mark "signed in". When a sign-in window closes, such cookies in its partition are given two weeks, as a browser that reopens its tabs keeps them. They stay in that partition's store on this computer; the school still ends the session on its side.
- Tests use a fake Canvas behind a fake school login (`lms/testing/fake-sso.ts`): `lms/renewal.test.ts` with a stand-in for the window, `e2e/sign-in-again.spec.ts` in the real Electron app, restart included.

## Teaching and reasoning

Phaethon's agent (and the coding agents, through their appended system prompt) follows a written method: start from where the user stands, ground the answer in facts they can accept as stated (real definitions, cited course files), reach the result one motivated step at a time, and close with an application question. The method is how the agent thinks, not a template it prints. In tutor modes the agent measures what the student already knows (`check` with role `probe`), makes a lesson plan (`plan_lesson`, a validated prerequisite map), then teaches in predict, teach, check cycles (`check`, `explain_back`). Questions end the turn; the student's answer, confidence and own reasoning come back as the tool result. Tutor and planning turns use high effort, ordinary chat medium. `node scripts/eval/reasoning.mjs` compares two prompts blind on real questions.
