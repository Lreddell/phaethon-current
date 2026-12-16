import type { Page, WebSocketRoute } from "@playwright/test";
import type { ExplorerSelection, ExplorerStatus } from "../src/shared/explorer";
import type { AccessibleWindow, WindowInspection } from "../src/shared/window-automation";
import type { DesktopFlow, WorkflowRegistration, WorkflowRun, WorkflowSelection } from "../src/shared/workflows";
import { expect, openSettings, startCore, test, type Core } from "./core";

/**
 * Settings › Desktop integrations and the Windows parts of Automations,
 * against the real core with the Windows side faked: the core answers as if
 * it ran on Windows, and File Explorer, UI Automation, scripts and Power
 * Automate answer from the fixtures below (as calendar.spec.ts does).
 */

let core: Core | undefined;
test.afterEach(async () => {
  await core?.stop();
  core = undefined;
});

type Respond = (args: Record<string, unknown>) => unknown;

/** Answers `responses`' commands in the page's socket; everything else goes to the real core. Returns a way to send the window an app event. */
async function fakeWindows(page: Page, responses: Record<string, Respond>) {
  let socket: WebSocketRoute | undefined;
  const listeners = new Set<number>();
  const all: Record<string, Respond> = {
    core_info: () => ({ version: "0.0.0-test", platform: "win32", desktop: true, messages: false }),
    ...responses,
  };
  await page.routeWebSocket(/\/ws(?:\?|$)/, (ws) => {
    socket = ws;
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const request = JSON.parse(String(message));
      if (request.t === "close") listeners.delete(request.ch);
      if (request.t === "req" && request.cmd === "app_events") listeners.add(request.args.onEvent.__phaethonChannel);
      const respond = all[request.cmd];
      if (request.t !== "req" || !respond) return server.send(message);
      try {
        ws.send(JSON.stringify({ t: "ok", id: request.id, value: respond(request.args ?? {}) ?? null }));
      } catch (e) {
        ws.send(JSON.stringify({ t: "err", id: request.id, error: (e as Error).message }));
      }
    });
  });
  return {
    /** What the core sends when something asks to be opened (files arriving from File Explorer open Desktop integrations). */
    open: (target: Record<string, unknown>) => {
      for (const ch of listeners) socket?.send(JSON.stringify({ t: "ch", ch, msg: { kind: "open", target } }));
    },
  };
}

const notepad: AccessibleWindow = { id: "w1", title: "Untitled - Notepad", app: "notepad.exe" };
const inspection = (): WindowInspection => ({
  title: notepad.title,
  app: notepad.app,
  truncated: false,
  expires: Date.now() + 5 * 60_000,
  controls: [
    { id: "c1", name: "File", role: "menu item", depth: 1, actions: ["invoke"] },
    { id: "c2", name: "Search box", role: "edit", depth: 2, actions: ["set-value"] },
    { id: "c3", name: "", role: "pane", depth: 1, actions: [] },
  ],
});

test("Desktop integrations: copy files from File Explorer, turn Send to on, and control another app after review", async ({ page }) => {
  let link: ExplorerStatus = { state: "off" };
  let selection: ExplorerSelection | null = {
    id: "sel-1",
    files: [
      { name: "Lab report draft.docx", dir: "C:\\Users\\student\\Documents\\Chemistry", size: 482_304 },
      { name: "photo-of-whiteboard.jpg", dir: "C:\\Users\\student\\Pictures", size: 2_831_155 },
    ],
    skipped: 1,
  };
  let imported: Record<string, unknown> | undefined;
  let reviewed: Record<string, unknown> | undefined;
  const cancelled: unknown[] = [];
  let applied = 0;
  const app = await fakeWindows(page, {
    explorer_status: () => link,
    explorer_set: ({ enabled }) => (link = { state: enabled ? "active" : "off" }),
    explorer_pending: () => selection,
    explorer_import: (args) => {
      imported = args;
      selection = null;
      return { files: 2 };
    },
    explorer_dismiss: () => (selection = null),
    window_automation_status: () => ({ available: true }),
    window_automation_list: () => [notepad],
    window_automation_inspect: () => inspection(),
    window_automation_refresh: () => inspection(),
    window_automation_close: () => null,
    window_automation_review: (args) => {
      reviewed = args;
      return { id: `review-${cancelled.length + applied}`, title: notepad.title, name: "Search box", role: "edit", action: args.action, value: args.value };
    },
    window_automation_cancel: ({ id }) => cancelled.push(id),
    window_automation_apply: ({ id }) => {
      expect(id).toBe(`review-${cancelled.length + applied}`);
      applied++;
      return null;
    },
  });
  core = await startCore();
  await core.open(page);
  await openSettings(page, "Desktop integrations");

  // Files sent from File Explorer: where they come from, what was skipped, and a space to copy them to.
  const files = page.locator("section").filter({ has: page.getByRole("heading", { name: "Files from File Explorer" }) });
  await expect(files.getByText("Lab report draft.docx")).toBeVisible();
  await expect(files.getByText("471 KB")).toBeVisible();
  await expect(files.getByText("1 item was skipped: Phaethon copies up to 20 local files, 256 MB in all.")).toBeVisible();
  const copy = files.getByRole("button", { name: "Copy to space" });
  await expect(copy).toBeDisabled();
  await files.getByRole("combobox", { name: "Space" }).click();
  await page.getByRole("option").first().click();
  await copy.click();
  await expect(page.getByText("2 files copied")).toBeVisible();
  expect(imported).toMatchObject({ id: "sel-1" });
  expect(typeof imported?.space).toBe("string");

  await openSettings(page, "Desktop integrations");
  await expect(page.getByRole("heading", { name: "Files from File Explorer" })).toBeHidden();
  const sendTo = page.getByRole("switch", { name: "Send to Phaethon" });
  await expect(sendTo).not.toBeChecked();
  await sendTo.click();
  await expect(sendTo).toBeChecked();
  expect(link.state).toBe("active");

  // More files sent while the section is open show up without leaving it.
  selection = { id: "sel-2", files: [{ name: "notes.txt", dir: "C:\\Users\\student", size: 1200 }], skipped: 0 };
  app.open({ kind: "settings", section: "desktop" });
  await expect(page.getByText("notes.txt")).toBeVisible();
  await page.getByRole("button", { name: "Dismiss" }).click();
  await expect(page.getByText("notes.txt")).toBeHidden();

  // Control another app: list the windows, show one's controls, pick one, review the action, then apply it.
  await page.getByRole("button", { name: "List open windows" }).click();
  await page.getByRole("combobox", { name: "Window" }).click();
  await page.getByRole("option", { name: "Untitled - Notepad · notepad.exe" }).click();
  await page.getByRole("button", { name: "Show controls" }).click();
  const controls = page.getByRole("group", { name: "Controls" });
  await expect(controls.getByRole("button")).toHaveCount(3);
  // A control with no name shows its role alone, once.
  await expect(controls.getByRole("button", { name: "pane", exact: true })).toBeDisabled();
  await page.getByRole("searchbox", { name: "Search controls" }).fill("search");
  await expect(controls.getByRole("button")).toHaveCount(1);
  const search = controls.getByRole("button", { name: /^Search box/ });
  await search.click();
  await expect(search).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("textbox", { name: "New text" }).fill("hello");
  await page.getByRole("button", { name: "Set text" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm.getByRole("heading", { name: "Change this control’s text?" })).toBeVisible();
  await expect(confirm.getByText("Untitled - Notepad")).toBeVisible();
  await expect(confirm.getByText("hello")).toBeVisible();
  expect(reviewed).toMatchObject({ id: "c2", action: "set-value", value: "hello" });

  // Cancelling tells the core to forget the review; nothing is applied.
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect.poll(() => cancelled).toEqual(["review-0"]);
  expect(applied).toBe(0);

  await search.click();
  await page.getByRole("textbox", { name: "New text" }).fill("hello");
  await page.getByRole("button", { name: "Set text" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Set text" }).click();
  await expect(page.getByText("Action applied")).toBeVisible();
  expect(applied).toBe(1);
  expect(cancelled).toEqual(["review-0"]);
  await expect(page.getByText("Refresh to see this window’s controls.")).toBeVisible();
  // Refreshing reads the controls again; the search stays.
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(controls.getByRole("button")).toHaveCount(1);
  await expect(search).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "End access" }).click();
  await expect(controls).toBeHidden();
});

test("Automations on Windows: add, run and remove a script, and open a Power Automate flow", async ({ page }) => {
  const workflows: WorkflowRegistration[] = [];
  const runs: WorkflowRun[] = [];
  let flows: DesktopFlow[] = [];
  const picked: WorkflowSelection = { token: "pick-1", provider: "powershell", path: "C:\\Users\\student\\scripts\\backup-notes.ps1", name: "backup-notes", digest: "abc" };
  let ran: Record<string, unknown> | undefined;
  await fakeWindows(page, {
    workflows_get: () => ({ platform: "powershell", canRegister: true, shortcuts: false, workflows, runs }),
    workflow_choose: () => picked,
    workflow_register: ({ token }) => {
      expect(token).toBe("pick-1");
      workflows.push({ id: "wf-1", provider: picked.provider, path: picked.path, name: picked.name, digest: picked.digest });
      return null;
    },
    workflow_run: (args) => {
      ran = args;
      const run: WorkflowRun = { id: "run-1", workflow: "wf-1", name: "backup-notes", started: Date.now(), finished: Date.now(), status: "completed", provider: "powershell" };
      runs.unshift(run);
      return { run, output: "Backed up 3 notes." };
    },
    workflow_remove: ({ id }) => {
      workflows.splice(workflows.findIndex((w) => w.id === id), 1);
      return null;
    },
    desktop_flows_get: () => ({ available: true, flows }),
    desktop_flow_register: ({ name }) => {
      flows.push({ id: "flow-1", name: String(name), environmentId: "env", workflowId: "wf" });
      return null;
    },
    desktop_flow_launch: ({ id }) => {
      flows = flows.map((f) => (f.id === id ? { ...f, lastRequest: { id: "req-1", at: Date.now() } } : f));
      runs.unshift({ id: "run-2", workflow: "flow-1", name: "Weekly timesheet", started: Date.now(), status: "launch-requested", provider: "power-automate" });
      return null;
    },
    desktop_flow_remove: ({ id }) => {
      flows = flows.filter((f) => f.id !== id);
      return null;
    },
  });
  core = await startCore();
  await core.open(page);
  await openSettings(page, "Automations");

  // Scripts: added after seeing its path, run with an input, its output shown.
  const scripts = page.locator("section").filter({ has: page.getByRole("heading", { name: "Scripts" }) });
  await expect(scripts.getByText("No scripts yet.")).toBeVisible();
  await scripts.getByRole("button", { name: "Add script" }).click();
  const add = page.getByRole("dialog");
  await expect(add.getByRole("heading", { name: "Add backup-notes?" })).toBeVisible();
  await expect(add.getByText(picked.path)).toBeVisible();
  await add.getByRole("button", { name: "Add script" }).click();
  await expect(add).toBeHidden();
  await scripts.getByRole("button", { name: "Run backup-notes" }).click();
  const run = page.getByRole("dialog");
  await expect(run.getByRole("heading", { name: "Run backup-notes" })).toBeVisible();
  await run.getByLabel("Input (JSON)").fill('{"folder":"notes"}');
  await run.getByRole("button", { name: "Run script" }).click();
  await expect(run.getByText("Backed up 3 notes.")).toBeVisible();
  expect(ran).toMatchObject({ id: "wf-1", digest: "abc", input: '{"folder":"notes"}' });
  await run.getByRole("button", { name: "Cancel" }).click();
  await expect(run).toBeHidden();
  const recent = page.locator("section").filter({ has: page.getByRole("heading", { name: "Recent runs" }) });
  await expect(recent.getByText("Completed")).toBeVisible();

  // Power Automate: a flow added by its run link, opened after a confirm, its request shown.
  const flowsGroup = page.locator("section").filter({ has: page.getByRole("heading", { name: "Power Automate flows" }) });
  await expect(flowsGroup.getByText("No flows yet.")).toBeVisible();
  await flowsGroup.getByRole("button", { name: "Add flow" }).click();
  const addFlow = page.getByRole("dialog");
  await addFlow.getByLabel("Name").fill("Weekly timesheet");
  await addFlow.getByLabel("Run link").fill("ms-powerautomate:/console/flow/run?environmentid=env&workflowid=wf");
  await addFlow.getByRole("button", { name: "Add flow" }).click();
  await expect(addFlow).toBeHidden();
  await flowsGroup.getByRole("button", { name: "Open Weekly timesheet" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Open in Power Automate" }).click();
  await expect(flowsGroup.getByText("Requested just now")).toBeVisible();
  await expect(recent.getByText("Opened in Power Automate")).toBeVisible();

  // Removing asks first, from each row's menu.
  await flowsGroup.getByRole("button", { name: "More for Weekly timesheet" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(flowsGroup.getByText("No flows yet.")).toBeVisible();
  await scripts.getByRole("button", { name: "More for backup-notes" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(scripts.getByText("No scripts yet.")).toBeVisible();
});
