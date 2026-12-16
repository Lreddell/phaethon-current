import fs from "node:fs";
import path from "node:path";
import { expect, startCore, test, type Core } from "./core";

/** Settings against the real core: the theme is saved in the vault, a bad key gets a field error, Esc goes back. */

let core: Core | undefined;

/**
 * ⌘, opens Settings. On a slow runner the first press can land before the shell's shortcuts listen, and ⌘, toggles,
 * so press again only while Settings is still closed (its title slot shows as soon as it opens, before its page loads).
 */
async function openSettings(page: import("@playwright/test").Page) {
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
  await expect(async () => {
    if (await page.locator('[data-slot="settings-title"]').isHidden()) await page.keyboard.press("ControlOrMeta+Comma");
    await expect(page.getByRole("navigation", { name: "Settings" })).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 20_000 });
}
test.afterEach(async () => {
  await core?.stop();
  core = undefined;
});

test("the theme is saved in the vault and applied", async ({ page }) => {
  core = await startCore();
  await core.open(page);
  await openSettings(page);
  await page.getByRole("button", { name: "Appearance" }).click();
  await page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: /Dark/ }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  // The renderer applies the theme before the core finishes writing the vault.
  const settings = path.join(core.home, "Phaethon", "default", ".phaethon", "settings.json");
  await expect.poll(() => fs.existsSync(settings) && JSON.parse(fs.readFileSync(settings, "utf8")).appearance?.theme).toBe("dark");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("navigation", { name: "Spaces and conversations" })).toBeVisible();
});

test("a key in the wrong format is refused under the field and never saved", async ({ page }) => {
  core = await startCore();
  await core.open(page);
  await openSettings(page);
  await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: /^AI & Models/ }).click();
  // Expand Claude and switch to the API key tab.
  await page.getByTestId("models-brands").getByRole("button", { name: /^Claude/ }).click();
  await page.getByRole("tab", { name: /^API key/ }).click();
  const key = page.getByPlaceholder("sk-ant-…");
  await key.fill("not-a-key");
  await page.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("alert").first()).toBeVisible();
  await expect(page.getByText("Saved", { exact: true })).toHaveCount(0);
});

test("AI & Models lists every service without a menu, and a row opens in place to set it up", async ({ page }) => {
  core = await startCore();
  await core.open(page);
  await openSettings(page);
  await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: /^AI & Models/ }).click();
  // Every service is a visible row: the big three, more services, local models and a custom server.
  for (const [group, names] of [
    ["models-brands", ["Claude", "ChatGPT", "Google Gemini"]],
    ["models-cloud", ["OpenRouter", "Groq", "Together AI", "Mistral", "DeepSeek", "xAI"]],
    ["models-local", ["Ollama", "LM Studio"]],
    ["models-custom", ["Your own server"]],
  ] as const) {
    for (const name of names) await expect(page.getByTestId(group).getByRole("button", { name: new RegExp(`^${name}`) })).toBeVisible();
  }
  await expect(page.getByRole("button", { name: /^Add (service|provider)/ })).toHaveCount(0);
  // A service that isn't set up says so, and opens to its key.
  const groq = page.getByTestId("models-cloud").getByRole("button", { name: /^Groq/ });
  await expect(groq).toContainText("Set up");
  await groq.click();
  await expect(groq).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByPlaceholder(/gsk_|Paste your key/)).toBeVisible();
});

test("IU REALLMS uses IU browser sign-in, shows expiry when signed in, and lists its models", async ({ page }) => {
  // A stand-in for reallms.rescloud.iu.edu/api/v1: /auths/ answers 200 only to the right token.
  const http = await import("node:http");
  const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const token = (days: number) => `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${b64({ id: "x".repeat(260), exp: Math.floor(Date.now() / 1000) + days * 86_400 + 3600 })}.${"s".repeat(43)}`;
  const good = token(3);
  expect(good.length).toBeGreaterThan(400);
  const server = http.createServer((req, res) => {
    const ok = req.headers.authorization === `Bearer ${good}`;
    res.setHeader("content-type", "application/json");
    if (!ok) return res.writeHead(401).end(JSON.stringify({ detail: "Your session has expired or the token is invalid. Please sign in again." }));
    if (req.url === "/api/v1/auths/") return res.end(JSON.stringify({ id: "u", token: good }));
    if (req.url === "/api/v1/models")
      return res.end(
        JSON.stringify({
          data: [
            { id: "glm-5.3-flash", name: "GLM 5.3 Flash" },
            { id: "gemma-4-31B-it", name: "Gemma4 31B IT", info: {}, tags: [] },
            { id: "qwen3.8-27b", name: "Qwen3.8 27b" },
            { id: "gpt-oss-120b", name: "GPT OSS 120B" },
          ],
        }),
      );
    res.writeHead(404).end("{}");
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as { port: number }).port;
  try {
    core = await startCore({ env: { PHAETHON_REALLMS_BASE_URL: `http://127.0.0.1:${port}/api/v1` } });
    await core.open(page);
    await openSettings(page);
    const nav = page.getByRole("navigation", { name: "Settings" });
    await nav.getByRole("button", { name: /^AI & Models/ }).click();
    // Non-IU users don't see IU REALLMS in the main cloud list; it's tucked under School & campus AI.
    await expect(page.getByTestId("models-cloud").getByRole("button", { name: /^IU REALLMS/ })).toHaveCount(0);
    await page.getByRole("button", { name: /School & campus AI/ }).click();
    const row = page.getByTestId("models-campus").getByRole("button", { name: /^IU REALLMS/ });
    await expect(row).toContainText("IU sign-in");
    await row.click();

    // Uses browser sign-in, not manual DevTools token paste.
    await expect(page.getByText(/copy the token from Application › Local Storage/)).toHaveCount(0);
    await expect(page.getByPlaceholder("Paste your key")).toHaveCount(0);
    await expect(page.getByText("Sign in with IU to see the models.")).toBeVisible();
    const signInButton = page.getByRole("button", { name: "Sign in with IU" });
    await expect(signInButton).toBeVisible();

    // In headless standalone mode without the desktop shell, clicking Sign in with IU shows a clear refusal.
    await signInButton.click();
    await expect(page.getByRole("alert").filter({ hasText: "That needs the Phaethon desktop app." })).toBeVisible();

    // Seed a valid token via api_key_set to verify IU promotion, expiry pill, and semantically ranked model list.
    await page.evaluate(async (key) => {
      const tok = sessionStorage.getItem("phaethon.token") ?? "";
      const ws = new WebSocket(`ws://${location.host}/ws?token=${encodeURIComponent(tok)}`);
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => ws.send(JSON.stringify({ t: "req", id: 1, cmd: "api_key_set", args: { provider: "reallms", key } }));
        ws.onmessage = (ev) => {
          const frame = JSON.parse(String(ev.data)) as { t: string; id?: number; error?: string };
          if (frame.id !== 1) return;
          ws.close();
          if (frame.t === "ok") resolve();
          else reject(new Error(frame.error ?? "api_key_set failed"));
        };
        ws.onerror = () => reject(new Error("WebSocket error"));
      });
    }, good);

    // Reload the page: IU REALLMS is now promoted directly to the Indiana University section.
    await page.reload();
    await openSettings(page);
    await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: /^AI & Models/ }).click();
    await page.getByTestId("models-campus").getByRole("button", { name: /^IU REALLMS/ }).click();

    await expect(page.getByText("Signed in", { exact: true })).toBeVisible();
    await expect(page.getByText("Expires in 3 days")).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign in again" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await page.getByRole("button", { name: "Choose a model", exact: true }).click();
    const options = page.getByRole("listbox", { name: "IU REALLMS models" }).getByRole("option");
    await expect(options.first()).toContainText("GLM 5.3 Flash");
    await expect(options.nth(1)).toContainText("Qwen 3.8 27B");
    await expect(options.nth(2)).toContainText("Gemma 4 31B");
    await expect(options.nth(3)).toContainText("GPT-OSS 120B");
    await page.screenshot({ path: test.info().outputPath("reallms.png") });
  } finally {
    server.close();
  }
});

test("provider connector setup links and space access are available in Settings", async ({ page }) => {
  const { nodeCli } = await import("../tests/cli");
  const { pathToFileURL } = await import("node:url");
  const fake = pathToFileURL(path.resolve(import.meta.dirname, "../src/server/cli/__tests__/fakes/fake-codex.mjs")).href;
  core = await startCore({
    setup: (home) => {
      fs.mkdirSync(path.join(home, "fake"));
      nodeCli(home, "codex", `import ${JSON.stringify(fake)};\n`);
    },
    env: {
      PHAETHON_CODEX_BIN: path.join("__HOME__", process.platform === "win32" ? "codex.cmd" : "codex"),
      FAKE_DIR: path.join("__HOME__", "fake"),
    },
  });
  await core.open(page);
  await openSettings(page);
  await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "Mail & connectors" }).click();
  await page.getByRole("button", { name: "Manage Claude connectors in Claude Code" }).click();
  await expect(page.getByRole("link", { name: "Open Claude connectors" })).toHaveAttribute("href", "https://claude.ai/customize/connectors");
  await page.getByRole("button", { name: /^Google Gemini/ }).click();
  await expect(page.getByRole("link", { name: "Open Gemini apps" })).toBeVisible();
  await page.getByRole("button", { name: "Manage ChatGPT apps in Codex" }).click();
  await expect(page.getByRole("link", { name: "Open ChatGPT apps" })).toHaveAttribute("href", "https://chatgpt.com/apps");
  const apps = page.getByRole("combobox", { name: /^ChatGPT apps for / });
  await expect(apps).toBeEnabled();
  await expect(apps).toHaveAccessibleName(/Choose apps$/);
  await apps.click();
  const calendar = page.getByRole("option", { name: "Fixture Calendar" });
  await expect(calendar).toHaveAttribute("aria-selected", "false");
  await calendar.click();
  await expect(calendar).toHaveAttribute("aria-selected", "true");
  await expect(apps).toHaveAccessibleName(/Fixture Calendar$/);
  await expect(page.getByRole("option", { name: "Fixture Slack" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("combobox", { name: "Space for provider connectors" }).click();
  await page.getByRole("option", { name: "Work", exact: true }).click();
  await apps.click();
  await expect(calendar).toHaveAttribute("aria-selected", "false");
});
