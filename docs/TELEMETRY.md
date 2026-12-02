# Telemetry

Phaethon can send its developers four kinds of data. Each is a separate switch,
and the team reads what arrives in a private console at
<https://telemetry.phaethon.app>. How the collector and console are run is in
[telemetry/README.md](../telemetry/README.md).

## What people choose

| Switch | What it sends |
| --- | --- |
| Anonymous usage | App opens (counts of spaces, connected course sites, configured AI providers, school profile), views opened, product action counts, onboarding step funnel events, integration health (LMS connect/import/auto-sync, CLI install/sign-in, IU REALLMS sign-in, updater checks), session summaries, an ephemeral per-launch `sessionId`, and a rotating 30-day anonymous `cohortId` (deleted immediately if Anonymous usage is turned off). |
| Diagnostics | Reply attempts (`turn_completed` with backend, provider, model ID, outcome, latency, time to first token, step count, fallback metadata, error code, attachment count, school profile), non-fatal/fatal `app_error` codes (never raw error messages or file paths), and operation `perf_metric` timings (LMS import/sync, LaTeX compile, search). Carries `sessionId` (and `cohortId` only if Anonymous usage is enabled). |
| Testing reports | Text the person writes, reviews after redaction, and sends from Settings → Privacy. Never carries `sessionId` or `cohortId`. |
| Chat traces | The new prompt and the streamed reply of each completed turn. Never tool calls, reasoning, system prompts, files, earlier messages, `sessionId`, or `cohortId`. |

- Onboarding shows all four switched on. Nothing is sent until the person saves
  their choices, and each switch can be turned off then or later in
  Settings → Privacy. Installs that finished onboarding before telemetry existed
  get the same screen once, before the app opens.
- Turning a switch off drops that category's queued events and cancels its
  upload in flight. Turning Anonymous usage off immediately deletes
  `<app data>/telemetry-cohort.json`. A trace needs the switch on from the start
  of the turn to its end.
- Choices live in `<app data>/telemetry-consent.json`: outside the vault, never
  synced. Missing or malformed means no choice yet, so nothing is sent.
- The app works the same with everything off.

## What makes it anonymous, and what doesn't

- No email address, username, account ID, or persistent hardware/OS device ID is
  sent or stored.
- Anonymous usage and Diagnostics support funnels, reliability per provider, and
  active cohorts via two random UUIDs generated client-side: an in-memory
  per-launch `sessionId` and an opt-in 30-day rotating `cohortId`.
- Testing reports and Chat traces are never linked to `sessionId` or `cohortId`.
- Usage and diagnostics carry only values from allowlists (see
  `src/shared/telemetry.ts`); both the app and the collector reject extra keys,
  URLs, home-directory paths, or unapproved values.
- Reports and traces are free text. The app redacts email addresses, common API
  keys and tokens, private keys, URLs and home-folder paths before signing
  (`src/server/telemetry/redact.ts`), but names and other details in prose can
  remain. The Privacy screen says so.

## Marketing site analytics (`phaethon.app`)

The website (`site/`) sends cookieless funnel events (`page_view`,
`download_click`, `cta_click`, `outbound_click`) to
`POST https://telemetry.phaethon.app/api/site` (with `referrerHost` domain only,
allowlisted UTM slugs, detected OS platform, and a tab-only `sessionStorage` ID).
No cookies, `localStorage`, IP addresses, or fingerprinting are stored.

## Signing

Each app event is sent as an envelope signed with an Ed25519 key made for that
envelope alone and then discarded:

```text
{ v: 1, id, sentAt, publicKey, payload, signature }
signature = Ed25519(publicKey, "phaethon.telemetry.v1\n" + id + "\n" + sentAt + "\n" + payload)
```

A valid signature shows the payload wasn't altered after it was signed. It
doesn't show which app sent it: anyone can sign an envelope, and a per-install
key isn't used for signing. When the collector stores an event it also signs a
receipt with its own secret key, so a stored record can't be edited later
without detection.

## Sending

Events wait in a memory queue (at most 64 events / 512 KiB) and are sent one at a
time. A network error, 429 or 5xx is retried twice, after 1 s and 5 s, with the
same envelope so the collector can recognise a repeat. During graceful shutdown,
Phaethon attempts a brief (up to 1.5 s) flush before closing.

Only installed release builds have a collector. The release workflow builds with
`PHAETHON_TELEMETRY_BUILD_ENDPOINT=https://telemetry.phaethon.app/api/ingest`;
dev, test and CI builds have none. `PHAETHON_TELEMETRY_ENDPOINT` overrides the
address at runtime (empty disables it), and a dev run can send to a loopback
collector with `PHAETHON_TELEMETRY_ALLOW_LOCAL=1`.

## Code

| Path | |
| --- | --- |
| `src/shared/telemetry.ts` | Wire format and strict validation, shared by app, Worker collector, and site schema. |
| `src/server/telemetry/` | Consent, cohort rotation, queue and signing (`client.ts`), chat-turn recording (`turn.ts`), redaction, IPC commands. |
| `src/web/src/features/telemetry/Privacy.tsx` | Onboarding privacy dialog, first-choice gate, usage observer, renderer crash hook, Settings → Privacy. |
| `telemetry/` | The Cloudflare Worker collector, D1 migrations (`0001_telemetry.sql`, `0002_rich_analytics.sql`), staff console, and operator scripts. |
| `site/src/analytics.ts` | Cookieless funnel tracking for `phaethon.app`, `/iu`, `/download`, and `/status`. |

Tests: `src/server/telemetry/*.test.ts` (unit and an end-to-end flow through real
turns), `e2e/telemetry.spec.ts` (the app against a local collector),
`telemetry/worker/backend.test.ts`, `telemetry/console/tests/`, and
`pnpm telemetry:test:pipeline` (the built app, the real Worker in workerd, and
the console in a browser).
