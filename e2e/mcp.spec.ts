import fs from "node:fs";
import path from "node:path";
import { persistedPath } from "../src/server/fullaccess/fullaccess.ts";
import { expect, startCore, test, type Core } from "./core";

/**
 * MCP servers against the real core and the scripted fake MCP server: one is
 * added in Settings and shows its tools; pasted JSON adds another; and in a
 * conversation the agent's call waits on a card with the arguments, and
 * "Always allow" runs it and is remembered.
 */

const FAKE = path.resolve(import.meta.dirname, "../src/server/mcp/testing/fake-server.mjs");

/** The vault's key in mcp.json, made the way the app makes it (on Windows, the long `\\?\` form). */
const vaultKey = (vault: string) => persistedPath(fs.realpathSync.native(vault));

let core: Core | undefined;
test.afterEach(async () => {
  await core?.stop();
  core = undefined;
});

async function openMcp(page: import("@playwright/test").Page) {
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
  await expect(async () => {
    if (await page.locator('[data-slot="settings-title"]').isHidden()) await page.keyboard.press("ControlOrMeta+Comma");
    await expect(page.getByRole("navigation", { name: "Settings" })).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 20_000 });
  await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "MCP servers" }).click();
}

test("a server added in Settings starts and lists its tools; pasted JSON adds another", async ({ page }) => {
  core = await startCore();
  await core.open(page);
  await openMcp(page);
  await expect(page.getByText("No MCP servers yet.")).toBeVisible();

  await page.getByRole("button", { name: "Add server" }).click();
  const dialog = page.getByRole("dialog", { name: "Add an MCP server" });
  await dialog.getByLabel("Name").fill("fake");
  await dialog.getByLabel("Command").fill(`'${process.execPath}' '${FAKE}'`);
  await dialog.getByRole("button", { name: "Add variable" }).click();
  await dialog.getByLabel("Variable name").fill("SECRET_TOKEN");
  await dialog.getByLabel("Value of SECRET_TOKEN").fill("shh-123");
  await dialog.getByRole("button", { name: "Add server" }).click();
  await expect(dialog).toBeHidden();

  const row = page.locator('[data-slot="mcp-server"][data-server="fake"]');
  await expect(row.getByText("7 tools")).toBeVisible();
  // The value went to the keychain, never into the settings file.
  const file = fs.readFileSync(path.join(core.home, "appdata", "mcp.json"), "utf8");
  expect(file).toContain("SECRET_TOKEN");
  expect(file).not.toContain("shh-123");

  await row.getByRole("button", { name: /^fake/ }).click();
  const tools = row.getByRole("group", { name: "Tools of fake" });
  await expect(tools.getByText("echo", { exact: true })).toBeVisible();
  await expect(tools.getByText("Read only")).toBeVisible();
  await tools.getByRole("combobox", { name: "boom" }).click();
  await page.getByRole("option", { name: "Off" }).click();
  await expect(row.getByText("6 tools")).toBeVisible();
  expect(JSON.parse(fs.readFileSync(path.join(core.home, "appdata", "mcp.json"), "utf8")).vaults).toMatchObject({ [vaultKey(path.join(core.home, "Phaethon", "default"))]: [{ id: "fake", disabled: ["boom"] }] });

  await page.getByRole("button", { name: "Import JSON" }).click();
  const imp = page.getByRole("dialog", { name: "Import MCP servers" });
  await imp.getByLabel("JSON").fill(JSON.stringify({ mcpServers: { "Second Fake": { command: process.execPath, args: [FAKE] }, old: { type: "sse", url: "https://example.com/sse" } } }));
  await imp.getByRole("button", { name: "Import" }).click();
  await expect(imp).toBeHidden();
  await expect(page.locator('[data-slot="mcp-server"][data-server="second_fake"]').getByText("7 tools")).toBeVisible();
});

test("the agent's call of a server tool waits on a card; Always allow runs it and is remembered", async ({ page }) => {
  const calls = () => {
    const f = path.join(core!.home, "calls.jsonl");
    return fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
  };
  core = await startCore({
    setup: (home) => {
      const vault = path.join(home, "Phaethon", "default");
      fs.mkdirSync(vault, { recursive: true });
      fs.mkdirSync(path.join(home, "appdata"), { recursive: true });
      fs.writeFileSync(
        path.join(home, "appdata", "mcp.json"),
        JSON.stringify({ version: 1, vaults: { [vaultKey(vault)]: [{ id: "fake", transport: "stdio", command: process.execPath, args: [FAKE], spaces: ["*"], approval: "ask" }] } }),
      );
    },
    env: { FAKE_MCP_LOG: "__HOME__/calls.jsonl" },
    script: {
      claude: true,
      steps: [{ tools: [{ name: "fake__add", id: "a1", input: { a: 20, b: 22 } }] }, { text: "That makes 42." }],
    },
  });
  await core.open(page);
  await page.getByRole("textbox", { name: "Message" }).fill("add 20 and 22 with the fake server");
  await page.keyboard.press("Enter");

  const card = page.locator('[data-slot="pending-card"]');
  await expect(card.getByText("fake · add")).toBeVisible();
  await expect(card.getByLabel("Arguments")).toContainText('"a": 20');
  expect(calls()).toEqual([]);
  await card.getByRole("button", { name: /Always allow/ }).click();
  await expect(page.getByText("That makes 42.")).toBeVisible();
  await expect(card).toHaveCount(0);
  expect(calls()).toEqual([{ name: "add", args: { a: 20, b: 22 } }]);
  const stored = JSON.parse(fs.readFileSync(path.join(core.home, "appdata", "mcp.json"), "utf8"));
  expect(Object.values(stored.vaults)[0]).toMatchObject([{ id: "fake", allowed: ["add"] }]);
  // The model got the tools and the result.
  const reqs = core.requests();
  expect(JSON.stringify(reqs[0])).toContain("fake__add");
  expect(JSON.stringify(reqs[1])).toContain("42");
});
