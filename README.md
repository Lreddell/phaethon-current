> **Logan's personal build:** [Download installers](https://github.com/Lreddell/phaethon-current/releases). The `personal` branch combines PRs #23 through #26. See [PERSONAL_BUILD.md](PERSONAL_BUILD.md) for downloads and release instructions. Upstream: [jerynv/phaethon](https://github.com/jerynv/phaethon).

<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/banner-dark.png">
    <img src="docs/brand/banner-light.png" width="100%" alt="Phaethon: a minimal, desktop-first AI workspace that teaches you why, not just what.">
  </picture>
</h1>

An open-source, desktop-first life OS: a workspace where an AI agent helps you run the parts of your life you choose to give it.

**Status: pre-alpha.** Each space chats through Phaethon's own agent with a provider you choose (Anthropic, OpenAI, OpenRouter, Groq, local models through Ollama or LM Studio, and more; keys stay in the system keychain), or through a coding agent you signed in to yourself (Claude Code, Codex or Gemini CLI). Either way the agent sees only that space's folder under `~/Phaethon/default/spaces/`, and Phaethon's agent asks before changing any file. Nothing here is ready for real data.

## What it is

- **Vaults.** Each person has a vault: a plain folder of files (`MANUAL.md`, `memory/`, `skills/`, `spaces/<name>/`). The files are the database. You can read, edit, back up and sync them with tools you already use.
- **Spaces.** Isolated compartments inside a vault (for example `school`, `work`). An agent working in one space cannot see another.
- **Bring your own agent backend.** Either the official `claude` CLI that you logged into yourself, or your own API key stored in the OS keychain. Phaethon never reads, stores or relays a subscription OAuth token.
- **Messages (Mac).** Agents can read and text only the Messages conversations, people or groups, that you verify for a space in Settings › Messages, with each member shown as Phaethon knows them (People, Contacts, or an unknown number). A text an agent was asked to send counts down on its card first, like email. Needs Full Disk Access.
- **MCP servers.** Add Model Context Protocol servers (a command or a streamable HTTP address, or paste an `mcpServers` JSON) in Settings › MCP servers and choose the spaces they reach. Every agent in those spaces gets their tools, Phaethon's own and the coding agents alike, and a call asks you first unless you say otherwise.

## Stack

Everything is TypeScript:

- [Electron](https://www.electronjs.org) shell (`src/desktop/`): windows, native dialogs, course-site sign-in windows, the updater. The UI is served from `app://phaethon` under a strict CSP.
- A Node core (`src/server/`) running as an Electron utility process: the vault, spaces, conversations, providers and Phaethon's agent loop, the coding-agent backends, course import, study tools. The renderer reaches it over a MessagePort; no network port is opened.
- React 19 + Vite UI (`src/web/`), [shadcn/ui](https://ui.shadcn.com) in its Base UI style on [`@base-ui/react`](https://base-ui.com), Tailwind CSS v4. Several primitives and patterns are adapted from [T3 Code](https://github.com/pingdotgg/t3code) (MIT; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).
- The agent's teaching method (measuring before teaching, grounded and motivated steps, lesson plans, graded questions and rationed hints) reimplements ideas from [LearnHarness](https://github.com/amosblomqvist/learnharness); no code or prompt text is copied from it.

Design details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/TYPESCRIPT-REWRITE.md](docs/TYPESCRIPT-REWRITE.md).

## Download

Installers for macOS (Apple silicon and Intel `.dmg`), Windows (`-setup.exe`) and Linux (`.AppImage`, `.deb`) are on the [latest release](https://github.com/jerynv/phaethon/releases/latest). Once installed, Phaethon checks for updates itself (Settings › About). Versions before 0.2 were built with Tauri and can't update themselves to this one: install it once by hand.

From 0.3.2 the macOS app is signed with a Developer ID and notarized by Apple, so it opens like any other downloaded app: macOS asks once whether to open it, and you choose **Open**. (0.3.1 and earlier weren't notarized: open them once, then choose **Open Anyway** in System Settings › Privacy & Security.)

## Running it

Prerequisites: Node 22.12+ and pnpm. For a coding-agent backend, install that CLI and sign in to it in a terminal.

```sh
pnpm install
pnpm dev            # desktop app with hot reload
pnpm test           # core and UI unit tests (no network, no real keychain)
pnpm test:ui        # build, then end-to-end UI tests against the real core with a scripted model
pnpm dist           # installer for this machine (release/)
pnpm dist:dev       # Build Phaethon Dev in release-dev/
pnpm dist:dev --install  # Install alongside Phaethon on Windows x64 or macOS
node scripts/capture.mjs shot.png   # screenshot of the real app, headless
```

Phaethon Dev has its own vault (`~/Phaethon Dev`), app data, keychain entries, and settings. Its built-in coding-agent connections use Dev-owned configuration folders by default. Select a system connection explicitly if you want to use one.

On Windows, open **Start → Phaethon Dev** after installing. To update it, quit Phaethon Dev and run `pnpm dist:dev --install` again from this branch. On macOS, add `--sign` to use your signing identity. `pnpm dev` and `pnpm dist` use the release channel.

`node scripts/eval/reasoning.mjs <promptA.txt> <promptB.txt>` grades how two system prompts explain things, blind, through your own Claude Code login (a few short calls; never run in CI).

## License

[MIT](LICENSE) © Jeryn Vicari
