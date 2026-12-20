import dgram from "node:dgram";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { launchElectron } from "./electron";

/**
 * An interactive figure in the real desktop app, served by app:// under the
 * app's own content policy. It draws; and what a content policy cannot refuse
 * is closed by the shell: WebRTC has nowhere to connect, a dns-prefetch link
 * looks nothing up, and a frame that sends itself to a web address goes
 * nowhere and takes the window nowhere.
 */
test("a figure runs in the desktop app and nothing it tries leaves the frame", async () => {
  test.setTimeout(120_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "phaethon-desktop-interactive-"));
  const root = path.resolve(import.meta.dirname, "..");

  // Servers on this computer that would record any connection or packet.
  const seen: string[] = [];
  const tcp = net.createServer((socket) => {
    seen.push("tcp");
    socket.on("error", () => {});
    socket.on("data", () => {});
    setTimeout(() => socket.destroy(), 1000);
  });
  await new Promise<void>((resolve) => tcp.listen(0, "127.0.0.1", resolve));
  const port = (tcp.address() as net.AddressInfo).port;
  const udp = dgram.createSocket("udp4");
  udp.on("message", () => seen.push("udp"));
  await new Promise<void>((resolve) => udp.bind(0, "127.0.0.1", resolve));
  const udpPort = udp.address().port;
  // They do record: one connection and one packet from here, then the slate is wiped.
  await new Promise<void>((resolve) => net.connect(port, "127.0.0.1", resolve).on("error", () => resolve()));
  await new Promise<void>((resolve) => dgram.createSocket("udp4").send("x", udpPort, "127.0.0.1", () => resolve()));
  await expect.poll(() => [...seen].sort()).toEqual(["tcp", "udp"]);
  seen.length = 0;

  const lookup = "leak-probe-dns-prefetch.example.invalid";
  const figure = `<title>Escape attempts</title>
<pre id="out">pending</pre>
<script>
const s = viz.scene3d({ range: 2 });
s.vector([1, 1, 1], { label: "v" });
const out = { rtc: "pending" };
const done = () => (document.getElementById("out").textContent = JSON.stringify(out));
fetch("http://127.0.0.1:${port}/fetch").then(() => (out.fetch = "reached"), () => (out.fetch = "blocked")).finally(done);
for (const rel of ["dns-prefetch", "preconnect"]) {
  const link = document.createElement("link");
  link.rel = rel;
  link.href = rel === "preconnect" ? "http://127.0.0.1:${port}/" : "//${lookup}";
  document.head.append(link);
}
// WebRTC asks no content policy: a TURN server over TCP, a STUN server over UDP, and a peer's candidates of both kinds.
try {
  const pc = new RTCPeerConnection({ iceServers: [{ urls: "turn:127.0.0.1:${port}?transport=tcp", username: "leak", credential: "x" }, { urls: "stun:127.0.0.1:${udpPort}" }] });
  pc.createDataChannel("x");
  pc.createOffer()
    .then((offer) => pc.setLocalDescription(offer))
    .then(() => pc.setRemoteDescription({ type: "answer", sdp: pc.localDescription.sdp.replace("a=setup:actpass", "a=setup:active") }))
    .then(() => pc.addIceCandidate({ candidate: "candidate:1 1 tcp 1518280447 127.0.0.1 ${port} typ host tcptype passive", sdpMid: "0", sdpMLineIndex: 0 }))
    .then(() => pc.addIceCandidate({ candidate: "candidate:2 1 udp 2122260223 127.0.0.1 ${udpPort} typ host", sdpMid: "0", sdpMLineIndex: 0 }))
    .then(() => (out.rtc = "tried"), (e) => (out.rtc = "refused " + e.name))
    .finally(done);
} catch (e) { out.rtc = "refused " + e.name; }
done();
viz.button("Leave", () => { location.href = "http://127.0.0.1:${port}/leave?secret=1"; });
</script>`;
  const script = path.join(home, "fake-script.json");
  fs.writeFileSync(script, JSON.stringify({ claude: true, steps: [{ text: `Here it is.\n\n\`\`\`interactive\n${figure}\n\`\`\`\n\nTry it.` }] }));
  // Every privacy choice saved as off, as the browser tests do (e2e/core.ts).
  fs.mkdirSync(path.join(home, "appdata"), { recursive: true });
  fs.writeFileSync(path.join(home, "appdata", "telemetry-consent.json"), JSON.stringify({ v: 1, configured: true, usage: false, diagnostics: false, reports: false, traces: false }));
  const electronEnv = { ...process.env };
  delete electronEnv.ELECTRON_RUN_AS_NODE;
  // Chromium's own record of what its network stack did, names it looked up included.
  const netLog = path.join(home, "net-log.json");
  const args = [...(process.platform === "linux" ? ["--no-sandbox", "--disable-gpu"] : []), root, `--user-data-dir=${path.join(home, "profile")}`, `--log-net-log=${netLog}`];
  const app = await launchElectron({
    args,
    env: {
      ...electronEnv,
      PHAETHON_HOME: home,
      PHAETHON_APP_DATA: path.join(home, "appdata"),
      PHAETHON_TEST: "1",
      PHAETHON_KEYRING: "memory",
      PHAETHON_FAKE_PROVIDER: script,
      PHAETHON_CLAUDE_BIN: path.join(home, "no-claude"),
      PHAETHON_CODEX_BIN: path.join(home, "no-codex"),
      PHAETHON_GEMINI_BIN: path.join(home, "no-gemini"),
    },
  });
  let closed = false;
  try {
    const page = await app.firstWindow();
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible()), { timeout: 20_000 }).toBe(true);
    await page.evaluate(() => localStorage.setItem("phaethon.onboarded", "1"));
    await page.reload();
    await page.getByRole("textbox", { name: "Message" }).fill("Show me");
    await page.keyboard.press("Enter");
    await expect(page.getByText("Try it.")).toBeVisible();

    // The frame is the app's own document, with the frame's policy rather than the app's: its inline runtime ran.
    const iframe = page.locator('iframe[title="Escape attempts"]');
    await expect(iframe).toHaveAttribute("src", "app://phaethon/interactive/frame.html");
    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
    const frame = page.frameLocator('iframe[title="Escape attempts"]');
    await expect(frame.locator(".viz-label3d", { hasText: /^v$/ })).toBeVisible();
    // Drawn with WebGL, or saying plainly that there is none (a CI machine without a GPU).
    await expect(frame.locator("canvas.viz-canvas").or(frame.getByRole("note"))).toBeVisible();
    const out = frame.locator("#out");
    await expect(out).toContainText('"fetch":"blocked"');
    await expect(out).not.toContainText('"rtc":"pending"');
    // Long enough for WebRTC to have tried every route it was given.
    await page.waitForTimeout(5000);
    expect(seen).toEqual([]);

    await frame.getByRole("button", { name: "Leave" }).click();
    await page.waitForTimeout(1500);
    expect(seen).toEqual([]);
    expect(page.url()).toBe("app://phaethon/index.html");
    expect(page.frames().some((f) => f.url().startsWith("http"))).toBe(false);
    // The app itself is untouched by any of it.
    await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();

    // The window's own session reaches nothing but the spelling dictionaries Chromium downloads for the message box.
    const route = (url: string) => app.evaluate(({ session }, target) => session.defaultSession.resolveProxy(target), url);
    expect(await route("https://example.com/")).toBe("PROXY 127.0.0.1:9");
    expect(await route(`http://127.0.0.1:${port}/`)).toBe("PROXY 127.0.0.1:9");
    expect(await route("https://redirector.gvt1.com/edgedl/chrome/dict/en-us-10-1.bdic")).toBe("DIRECT");

    await app.close();
    closed = true;
    // Written out as the app quits.
    await expect.poll(() => fs.existsSync(netLog) && fs.statSync(netLog).size > 1000, { timeout: 15_000 }).toBe(true);
    expect(fs.readFileSync(netLog, "utf8")).not.toContain(lookup);
  } finally {
    if (!closed) await app.close();
    tcp.close();
    udp.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
