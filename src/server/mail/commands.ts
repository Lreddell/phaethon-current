import { commands, messageOf, Refusal } from "../rpc/registry.ts";
import { isValidSpaceId } from "../core/vault.ts";
import { onStart, onStop } from "../lifecycle.ts";
import { log } from "../log.ts";
import { telemetry } from "../telemetry/client.ts";
import { completeText } from "../providers/complete.ts";
import { listSpaces } from "../spaces/meta.ts";
import { canSee, findByEmail } from "../people/people.ts";
import { describeIn } from "../people/scope.ts";
import { profilesForPrompt } from "../memory/profile.ts";
import { describeItem, itemsFor } from "../memory/items.ts";
import { selectRelevant } from "../memory/relevance.ts";
import { SEND_DELAYS, connector, offeredApps, readMailSettings, refreshAccounts, updateMailSettings, type MailSettings } from "./access.ts";
import { EMAIL_LIMITS, MANUAL_DELAY_SECONDS, discardDraft, disarmAll, overLimit, listDrafts, openDraft, readDraft, recoverOutbox, sendDraft, setReview, stopSend, updateDraft, type Draft, type DraftFields } from "./outbox.ts";
import type { MailApp } from "./types.ts";
import { accountsFor } from "./access.ts";
import { draftForBlock } from "./block.ts";
import { approveAction, declineAction, readAction, recoverActions } from "./actions.ts";
import { appIcon } from "./app-icons.ts";
import { cancelGraphSignIn, connectGraph, disconnectGraph, graphAccounts } from "./graph-auth.ts";
import { gmailAuth } from "./google-auth.ts";
import { standardsAuth, standardsPromptAvailable } from "./standards-auth.ts";
import { standardsMailAccounts } from "./standards.ts";
import { allowedShortcuts, listShortcuts, readShortcutsSettings, setAllowedShortcuts, shortcutsAvailable } from "../shortcuts/shortcuts.ts";
import { host } from "../host.ts";
import { IntegrationFailure, type Health } from "../integrations/registry.ts";
import { removeAttachments, saveFiles } from "../attachments/attachments.ts";

/** Settings › Mail & connectors, and the draft card's buttons. */

async function appsView() {
  const s = readMailSettings();
  const apps = offeredApps().filter((app) => {
    if (app === "apple-mail" || app === "outlook") return process.platform === "darwin";
    if (app === "outlook-win") return process.platform === "win32";
    return true;
  });
  return Promise.all(apps.map(async (app) => {
    const provider = connector(app);
    let health: Health;
    try {
      if (app === "graph" && !s.connectors.graph) health = { state: "not-connected", reason: "Connect an Outlook or Microsoft 365 account through Microsoft Graph." };
      else if (provider.health) health = await provider.health();
      else {
        const available = await provider.available();
        health = available.ok
          ? { state: s.connectors[app] && s.known.some((a) => a.app === app) ? "ready" : "setup" }
          : { state: process.platform === "darwin" ? "not-installed" : "unsupported", reason: available.reason };
      }
    } catch (e) {
      health = e instanceof IntegrationFailure ? { state: e.state, reason: e.message } : { state: "offline", reason: "Couldn’t check this mail provider." };
    }
    return { app, label: provider.label, enabled: s.connectors[app] === true, state: health.state,
      ok: health.state === "ready" || (health.state === "setup" && app !== "outlook-win"), reason: health.reason,
      data: app === "graph" || app === "google-mail" || app === "imap-smtp" ? "cloud" : "local" };
  }));
}

function spaceIds(): string[] {
  try {
    return listSpaces().map((s) => s.id);
  } catch {
    return [];
  }
}

const REVIEW_SYSTEM = `You check an email before it is sent, for the person sending it. Reply with one JSON object and nothing else:
{"tone":"two to four words for how it reads, e.g. Warm, brief","summary":"one sentence on what it asks or says","issues":["…"]}
Issues are only real problems a careful friend would flag: the wrong person or address for what it says, a name or date that contradicts the context, a promised attachment that isn't there, a tone that doesn't fit the relationship, something unclear, a typo. At most four, each one short sentence. An empty list when it is ready to send.`;

const REWRITE_SYSTEM = `You rewrite the body of an email as asked, in the sender's own voice. Keep every fact, date, name and commitment; keep the greeting and sign-off style unless asked otherwise. Reply with the new body only: no subject line, no quotes, no commentary.`;

function draftContext(d: Draft): string {
  const parts: string[] = [];
  const profile = profilesForPrompt(d.space);
  if (profile) parts.push(profile);
  const people = [...d.to, ...d.cc].map((a) => findByEmail(a, d.space)).filter((p) => !!p && canSee(p, d.space));
  if (people.length) parts.push(`# Recipients Phaethon knows\n\n${people.map((p) => describeIn(p!, d.space, 6)).join("\n\n")}`);
  const now = Date.now();
  const picked = selectRelevant(itemsFor(d.space), { text: `${d.subject}\n${d.body}`, now });
  if (picked.length) parts.push(`# On the person's front burner\n\n${picked.map((p) => `- ${describeItem(p.item, now)}`).join("\n")}`);
  parts.push(`It is now ${new Date(now).toString()}.`);
  return parts.join("\n\n");
}

const emailText = (d: Draft) => `From: ${d.sender}\nTo: ${d.to.join(", ")}${d.cc.length ? `\nCc: ${d.cc.join(", ")}` : ""}\nSubject: ${d.subject}\n\n${d.body}`;

function parseReview(text: string): { tone: string; summary: string; issues: string[] } {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  try {
    const v = JSON.parse(text.slice(a, b + 1)) as Record<string, unknown>;
    return {
      tone: typeof v.tone === "string" ? v.tone.slice(0, 60) : "",
      summary: typeof v.summary === "string" ? v.summary.slice(0, 300) : "",
      issues: Array.isArray(v.issues) ? v.issues.filter((x): x is string => typeof x === "string").map((x) => x.slice(0, 240)).slice(0, 4) : [],
    };
  } catch {
    throw new Refusal("The review didn’t come back in a form Phaethon could read. Try again.");
  }
}

const space_ = (s: unknown) => {
  if (!isValidSpaceId(s)) throw new Refusal("That isn’t a space.");
  return s;
};

/** Other mail providers are set up only in the desktop app, through its password prompt. */
function standardsHere(): void {
  if (!host().available) throw new Refusal("That needs the Phaethon desktop app.");
  if (!offeredApps().includes("imap-smtp")) throw new Refusal("Other mail providers aren’t offered while Phaethon uses test mail.");
}

function syncStandardsMail(disconnected?: string) {
  const accounts = standardsMailAccounts();
  updateMailSettings((s) => {
    if (disconnected) delete s.access[disconnected];
    s.connectors["imap-smtp"] = accounts.length > 0;
    s.known = [...s.known.filter((a) => a.app !== "imap-smtp"), ...accounts];
  });
}

commands({
  mail_settings_get: async () => ({ settings: readMailSettings(), apps: await appsView(), delays: SEND_DELAYS, spaces: spaceIds(), shortcuts: shortcutsAvailable() }),

  mail_graph_status: () => ({ desktop: host().available, accounts: graphAccounts() }),
  mail_graph_connect: async (input: { clientId?: unknown; key?: unknown; scope?: unknown }, ctx) => {
    if (!offeredApps().includes("graph")) throw new Refusal("Microsoft Graph isn’t available in this session.");
    const account = await connectGraph(input ?? {}, ctx.signal);
    const accounts = await connector("graph").accounts();
    updateMailSettings((s) => {
      s.connectors.graph = true;
      s.known = [...s.known.filter((a) => a.app !== "graph"), ...accounts];
    });
    return account;
  },
  mail_graph_cancel: () => { cancelGraphSignIn(); },
  mail_graph_disconnect: async ({ key }: { key: string }) => {
    await disconnectGraph(key);
    updateMailSettings((s) => {
      delete s.access[key];
      s.known = s.known.filter((a) => a.key !== key);
      if (!s.known.some((a) => a.app === "graph")) s.connectors.graph = false;
    });
  },

  mail_gmail_status: () => ({ desktop: host().available, accounts: gmailAuth.accounts() }),
  mail_gmail_connect: async (input: { key?: unknown; scope?: unknown; replaceClient?: unknown }, ctx) => {
    if (!offeredApps().includes("google-mail")) throw new Refusal("Gmail isn’t available in this session.");
    const account = await gmailAuth.connect({ key: input.key, scope: input.scope, replaceClient: input.replaceClient }, ctx.signal);
    const accounts = await connector("google-mail").accounts();
    updateMailSettings((s) => {
      s.connectors["google-mail"] = true;
      s.known = [...s.known.filter((a) => a.app !== "google-mail"), ...accounts];
    });
    return account;
  },
  mail_gmail_cancel: () => gmailAuth.cancel(),
  mail_gmail_disconnect: async ({ key }: { key: string }) => {
    await gmailAuth.disconnect(key);
    updateMailSettings((s) => {
      delete s.access[key];
      s.known = s.known.filter((a) => a.key !== key);
      if (!s.known.some((a) => a.app === "google-mail")) s.connectors["google-mail"] = false;
    });
  },

  mail_standards_status: async () => ({ desktop: await standardsPromptAvailable(), accounts: standardsAuth.accounts() }),
  mail_standards_connect: async (input: { key?: unknown; email?: unknown; server?: unknown; smtp?: unknown; port?: unknown }, ctx) => {
    standardsHere();
    const account = await standardsAuth.connect(input ?? {}, ctx.signal);
    syncStandardsMail();
    return account;
  },
  mail_standards_disable_smtp: ({ key }: { key: string }) => {
    standardsHere();
    standardsAuth.disableSmtp(key);
    syncStandardsMail();
  },
  mail_standards_disconnect: ({ key }: { key: string }) => {
    standardsHere();
    standardsAuth.disconnect(key);
    syncStandardsMail(key);
  },

  mail_settings_set: ({ patch }: { patch: Partial<Pick<MailSettings, "allowSend" | "sendDelaySeconds" | "indexForPeople" | "addPeopleFromMail">> }) =>
    updateMailSettings((s) => {
      for (const k of ["allowSend", "indexForPeople", "addPeopleFromMail"] as const) if (typeof patch?.[k] === "boolean") s[k] = patch[k]!;
      if (typeof patch?.sendDelaySeconds === "number") s.sendDelaySeconds = patch.sendDelaySeconds;
    }),

  /** Turning a connector on asks the app for its accounts (and macOS for permission, the first time). */
  mail_connector_set: async ({ app, enabled }: { app: MailApp; enabled: boolean }) => {
    if (!offeredApps().includes(app)) throw new Refusal("That mail app isn’t offered here.");
    if (enabled) {
      const a = await connector(app).available();
      if (!a.ok) throw new Refusal(a.reason ?? "That app can’t be used here.");
    }
    updateMailSettings((s) => {
      s.connectors[app] = enabled === true;
    });
    if (!enabled) return { accounts: readMailSettings().known.filter((x) => x.app !== app), errors: [] };
    const r = await refreshAccounts();
    const err = r.errors.find((e) => e.app === app);
    if (err) {
      updateMailSettings((s) => {
        s.connectors[app] = false;
      });
      throw new Refusal(err.message);
    }
    telemetry.capture("usage", "action_completed", { action: "mail_connected" });
    return r;
  },

  mail_accounts_refresh: () => refreshAccounts(),

  mail_access_set: ({ account, spaces }: { account: string; spaces: string[] }) =>
    updateMailSettings((s) => {
      if (!s.known.some((a) => a.key === account)) throw new Refusal("That account isn’t known; refresh the accounts first.");
      const list = (spaces ?? []).filter((x) => isValidSpaceId(x));
      if (list.length) s.access[account] = [...new Set(list)];
      else delete s.access[account];
    }),

  mail_drafts: ({ space }: { space: string }) => listDrafts(space_(space)),
  /** The draft a `phaethon-email` block stands for: found by its fingerprint, or made now (never sent here). */
  mail_draft_for_block: ({ space, code, thread }: { space: string; code: string; thread?: string }) => draftForBlock(space_(space), String(code ?? ""), typeof thread === "string" && /^[0-9-]+$/.test(thread) ? thread : undefined),
  /** The installed app's own icon (Mail, Outlook, Shortcuts) as a data URL, or null. */
  mail_app_icon: async ({ app }: { app: string }) => ({ dataUrl: await appIcon(String(app ?? "")) }),
  /** The accounts a space may send from (the card's From). */
  mail_accounts_for: ({ space }: { space: string }) => accountsFor(space_(space)),
  mail_draft_get: ({ space, id }: { space: string; id: string }) => readDraft(space_(space), id),
  mail_draft_update: ({ space, id, patch }: { space: string; id: string; patch: Partial<DraftFields> }) => updateDraft(space_(space), id, patch ?? {}),
  /** Files the person picked on the card: saved in the space, then added to the email. */
  mail_draft_attach: ({ space, id, files }: { space: string; id: string; files: { name: string; data: string }[] }) => {
    const s = space_(space);
    const d = readDraft(s, id);
    const added = saveFiles(s, files, { maxBytes: EMAIL_LIMITS.maxBytes, tooBig: overLimit(EMAIL_LIMITS) });
    try {
      return updateDraft(s, id, { attachments: [...(d.attachments ?? []).map((a) => a.path), ...added] });
    } catch (e) {
      // Not added after all (too many, too big): the saved copies go again.
      removeAttachments(s, added);
      throw e;
    }
  },
  /** `now` sends at once; otherwise a short undo window. */
  mail_draft_send: ({ space, id, now, revision }: { space: string; id: string; now?: boolean; revision?: number }) => {
    const scoped = space_(space);
    const draft = readDraft(scoped, id);
    if (!Number.isSafeInteger(revision)) throw new Refusal("Review the current draft before sending.");
    const result = sendDraft(scoped, id, now ? 0 : draft.intent === "send" ? readMailSettings().sendDelaySeconds : MANUAL_DELAY_SECONDS, revision);
    telemetry.capture("usage", "action_completed", { action: "mail_sent" });
    return result;
  },
  mail_draft_stop: ({ space, id }: { space: string; id: string }) => stopSend(space_(space), id),
  mail_draft_discard: ({ space, id }: { space: string; id: string }) => discardDraft(space_(space), id),
  mail_draft_open: ({ space, id }: { space: string; id: string }) => openDraft(space_(space), id),

  // A move or a saved attachment the agent asked for: only the person's click here does it.
  mail_action_get: ({ space, id }: { space: string; id: string }) => readAction(space_(space), id),
  mail_action_approve: ({ space, id }: { space: string; id: string }) => approveAction(space_(space), id),
  mail_action_decline: ({ space, id }: { space: string; id: string }) => declineAction(space_(space), id),

  mail_draft_review: async ({ space, id }: { space: string; id: string }, ctx) => {
    const d = readDraft(space_(space), id);
    const reply = await completeText({
      space,
      ...(d.thread ? { thread: d.thread } : {}),
      system: REVIEW_SYSTEM,
      messages: [{ role: "user", content: `${draftContext(d)}\n\n<email>\n${emailText(d)}\n</email>` }],
      effort: "low",
      maxTokens: 800,
      signal: ctx.signal,
    });
    return setReview(space, id, { ...parseReview(reply.text), at: Date.now() });
  },

  mail_draft_rewrite: async ({ space, id, instruction }: { space: string; id: string; instruction: string }, ctx) => {
    const d = readDraft(space_(space), id);
    const ask = String(instruction ?? "").trim().slice(0, 500);
    if (!ask) throw new Refusal("Say how to change it.");
    const reply = await completeText({
      space,
      ...(d.thread ? { thread: d.thread } : {}),
      system: REWRITE_SYSTEM,
      messages: [{ role: "user", content: `${draftContext(d)}\n\n<email>\n${emailText(d)}\n</email>\n\nRewrite the body: ${ask}` }],
      effort: "low",
      maxTokens: 2000,
      signal: ctx.signal,
    });
    const body = reply.text.trim();
    if (!body) throw new Refusal("The rewrite came back empty.");
    return updateDraft(space, id, { body });
  },

  shortcuts_get: async ({ space }: { space?: string }, ctx) => {
    try { return { names: [...new Set(await listShortcuts(ctx.signal))], allowed: space ? allowedShortcuts(space) : readShortcutsSettings().allowed }; }
    catch (error) { return { names: [], error: messageOf(error), allowed: space ? allowedShortcuts(space) : readShortcutsSettings().allowed }; }
  },
  shortcuts_allowed_set: ({ space, names }: { space: string; names: string[] }) => {
    if (!shortcutsAvailable()) throw new Refusal("Shortcuts are only on a Mac with the Shortcuts app.");
    if (!isValidSpaceId(space)) throw new Refusal("That isn’t a space.");
    return setAllowedShortcuts(space, Array.isArray(names) ? names.filter((name) => typeof name === "string") : []);
  },
});

onStart("recover the outbox", () => {
  const r = recoverOutbox(spaceIds());
  if (r.reverted || r.armed) log.info("outbox recovered", r);
  recoverActions(spaceIds());
});

onStop("stop pending sends", () => disarmAll());
onStop("cancel Microsoft sign-in", () => cancelGraphSignIn());
onStop("cancel Gmail sign-in", () => gmailAuth.cancel());
