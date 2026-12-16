# Phaethon

Desktop-first, accessible AI workspace. MIT. Everything is TypeScript; the old Tauri/Rust version is gone (some docs still mention Rust file names: trust the code).

## Layout
- `src/desktop/`: Electron main (windows, `app://` protocol + CSP, course sign-in windows, updater, tray).
- `src/server/`: Node core, run as an Electron utility process. Vault, spaces, threads, providers, Phaethon's agent loop, CLI backends (`cli/`: claude, codex, gemini), LMS, study, mail, messages, MCP.
- `src/web/`: React 19 + Vite UI, shadcn on `@base-ui/react`, Tailwind v4. Talks to the core over a MessagePort; no network port.
- `src/shared/`: wire types shared by all three (import as `#shared/*`).
- `e2e/`: Playwright specs against the real core with fake backends. `tests/`: cross-cutting vitest tests.
- Design notes: `docs/ARCHITECTURE.md`, `docs/TYPESCRIPT-REWRITE.md`.

## Commands
```sh
pnpm dev          # app with hot reload
pnpm typecheck    # all tsconfigs
pnpm test         # vitest, no network, no real keychain
pnpm test:ui      # build + Playwright e2e (scripted fake model)
```
CI runs typecheck, test, then e2e in 2 shards. Run the relevant one before calling a change done; for UI changes run the affected e2e spec (`pnpm build && pnpm exec playwright test e2e/<name>.spec.ts`).

Fakes for tests and manual runs: `PHAETHON_FAKE_PROVIDER`, `PHAETHON_FAKE_MAIL`, `PHAETHON_CLAUDE_BIN` / `PHAETHON_CODEX_BIN` / `PHAETHON_GEMINI_BIN` (fake CLIs in `src/server/cli/__tests__/fakes/`), `PHAETHON_HOME` for a throwaway vault.

## Model
- A vault is a plain folder (`~/Phaethon/<vault>`): `MANUAL.md`, `memory/`, `skills/`, `spaces/<name>/`. Files are the database; keep formats human-readable and don't break existing users' files.
- A space is an isolation boundary. Agents only see their space (plus read-only grants and course access the user gave). Changes to file tools, CLI flags or prompts must keep that wall; there are tests for it.
- Courses live at the vault root (`<vault>/courses/`), not inside a space.

## Hard rules
- Never read, store or relay a user's Claude/Codex/Gemini subscription credentials. Subscriptions are used only by spawning the official CLI the user logged into themselves. API keys live in the OS keychain, held by the core, never sent to the renderer.
- Accessibility is a requirement, not polish: keyboard reachable, labelled, works with forced colors and large UI scale.
- Kill only PIDs you started. Never `pkill -f` by name: it has taken down the user's editor and browser before.
- Commits: lowercase conventional (`feat:`, `fix:`, `test:`, `chore:`), plain-English subject. No AI attribution.
