import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tempHome } from "../../../tests/harness.ts";
import { appFiles, ensureVault } from "../core/vault.ts";
import { vaultKey } from "../integrations/accounts.ts";
import { accountsFor, type MailSettings } from "./access.ts";
import { gmailRead } from "./google-auth.ts";
import type { MailAccount } from "./types.ts";

const env = tempHome("phaethon-mail-access-");
beforeAll(() => ensureVault());
afterAll(env.cleanup);

const graph = "graph:" + "a".repeat(32);
const gmail = "google-mail:" + "b".repeat(32);
const imap = "imap-smtp:" + "c".repeat(32);

function local(kind: string, accounts: unknown[]): void {
  const file = appFiles.integrationAccounts(kind, vaultKey());
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 1, accounts }));
}

function connectAll(): void {
  local("graph", [{ key: graph, clientId: "00000000-0000-4000-8000-000000000000", homeId: "home", name: "Work", email: "me@work.example", scopes: ["Mail.Read"] }]);
  local("google-mail", [{ key: gmail, clientId: "123-test.apps.googleusercontent.com", subject: "fixture-user", email: "me@gmail.example", scopes: [gmailRead] }]);
  local("standards-mail", [{ key: imap, email: "me@imap.example", imapHost: "imap.example.com" }]);
}

const known = (key: string, app: MailAccount["app"]): MailAccount => ({ key, app, name: key, emails: [`${app}@example.com`], provider: "other", enabled: true });

function settings(change: (s: MailSettings) => void = () => {}): MailSettings {
  const s: MailSettings = {
    connectors: { graph: true, "google-mail": true, "imap-smtp": true },
    access: { [graph]: ["school"], [gmail]: ["school"], [imap]: ["school"] },
    known: [known(graph, "graph"), known(gmail, "google-mail")],
    allowSend: false,
    sendDelaySeconds: 10,
    indexForPeople: false,
    addPeopleFromMail: false,
  };
  change(s);
  return s;
}

const keys = (space: string, s: MailSettings) => accountsFor(space, s).map((a) => a.key).sort();

describe("connected mail accounts stay in the spaces they're assigned to", () => {
  it("offers Microsoft, Gmail and IMAP accounts only in their space", () => {
    connectAll();
    expect(keys("school", settings())).toEqual([gmail, graph, imap]);
    expect(keys("work", settings())).toEqual([]);
  });

  it("drops an account disconnected on this computer, even while Settings still remembers it", () => {
    connectAll();
    local("graph", []);
    local("google-mail", []);
    local("standards-mail", []);
    expect(keys("school", settings())).toEqual([]);
  });

  it("drops every account of a connector that is off", () => {
    connectAll();
    expect(keys("school", settings((s) => { s.connectors.graph = false; }))).toEqual([gmail, imap]);
    expect(keys("school", settings((s) => { s.connectors["google-mail"] = false; }))).toEqual([graph, imap]);
    expect(keys("school", settings((s) => { s.connectors["imap-smtp"] = false; }))).toEqual([gmail, graph]);
  });
});
