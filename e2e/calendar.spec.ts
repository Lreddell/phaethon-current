import type { CalendarAccount } from "../src/shared/calendar";
import { expect, openSettings, startCore, test, type Core } from "./core";

let core: Core | undefined;
test.afterEach(async () => {
  await core?.stop();
  core = undefined;
});

test("calendar settings hold connections only, with a confirmed disconnect", async ({ page }) => {
  const account: CalendarAccount = { key: "fixture-account", provider: "microsoft", name: "Example", email: "me@example.invalid", canWrite: false };
  let accounts = [account];
  const disconnected: unknown[] = [];
  const responses: Record<string, (args: Record<string, unknown>) => unknown> = {
    calendar_status: () => ({ desktop: false, accounts }),
    calendar_microsoft_disconnect: (args) => {
      disconnected.push(args);
      accounts = [];
      return null;
    },
  };
  await page.routeWebSocket(/\/ws(?:\?|$)/, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      const request = JSON.parse(String(message));
      const respond = responses[request.cmd];
      if (request.t === "req" && respond) socket.send(JSON.stringify({ t: "ok", id: request.id, value: respond(request.args) }));
      else server.send(message);
    });
  });
  core = await startCore();
  await core.open(page);
  await openSettings(page, "Calendar");
  await expect(page.getByText("Google Calendar", { exact: true })).toBeVisible();
  // Settings is preferences: no event list, search or event editing here.
  await expect(page.getByRole("combobox", { name: "Calendar account" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New event" })).toHaveCount(0);

  await page.getByRole("button", { name: /Outlook or Microsoft 365/ }).click();
  await expect(page.getByText(account.email)).toBeVisible();
  await page.getByRole("button", { name: `${account.name} actions` }).click();
  await page.getByRole("menuitem", { name: "Disconnect" }).click();
  await expect(page.getByRole("alertdialog")).toContainText(`Disconnect ${account.name}?`);
  expect(disconnected).toHaveLength(0);
  await page.getByRole("alertdialog").getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByText(account.email)).toBeHidden();
  expect(disconnected).toEqual([{ key: account.key }]);
});

test("settings has no calendar section until a calendar account is connected directly", async ({ page }) => {
  core = await startCore();
  await core.open(page);
  await openSettings(page, "Mail & connectors");
  const nav = page.getByRole("navigation", { name: "Settings" });
  await expect(nav.getByRole("button", { name: /^Mail & connectors/ })).toBeVisible();
  await expect(nav.getByRole("button", { name: /^Calendar/ })).toHaveCount(0);
});
