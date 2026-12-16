import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { SCHEDULER_FLAG, SCHEDULER_INTERVAL } from "../../shared/os-scheduler.ts";
import { launchAgentPlist, linuxRegistration, macRegistration, systemdUnits } from "../../desktop/unix-scheduler.ts";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "phaethon-scheduler-fixtures-"));
const id = "io.github.jerynv.phaethon.fixture.scheduler";
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

it("quotes the macOS bundle, runs in the desktop session, and passes only the scheduler flag", () => {
  const bundle = "/Applications/Phaethon & <Mail>.app";
  const plist = launchAgentPlist(id, bundle);
  expect(plist).toContain("<string>/Applications/Phaethon &amp; &lt;Mail&gt;.app</string>");
  expect(plist).not.toContain("<string>-n</string>");
  expect(plist).toContain(`<string>--args</string><string>${SCHEDULER_FLAG}</string>`);
  expect(plist).toContain("<key>LimitLoadToSessionType</key><string>Aqua</string>");
  if (process.platform === "darwin") {
    const file = path.join(home, "fixture.plist");
    fs.writeFileSync(file, plist);
    const parsed = JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", file], { encoding: "utf8" }));
    expect(parsed).toMatchObject({ Label: id, ProgramArguments: ["/usr/bin/open", "-g", "-a", bundle, "--args", SCHEDULER_FLAG], StartInterval: 60 * SCHEDULER_INTERVAL });
  }
});

it("rejects invalid app identifiers on macOS and Linux registrations", async () => {
  const register = process.platform === "darwin" ? macRegistration : process.platform === "linux" ? linuxRegistration : null;
  if (!register) return;
  for (const bad of ["", "../escape", "HasUpperCase", "bad id", "a".repeat(121)]) {
    await expect(register(bad, "/Applications/Phaethon.app/Contents/MacOS/Phaethon", "status")).rejects.toThrow("Scheduled relaunch isn’t available in this build.");
  }
});

it("quotes the Linux executable in a desktop-session user timer", () => {
  const longName = 'Phaethon "$100%"';
  const { service, timer } = systemdUnits(id, `/opt/Apps/${longName}`);
  expect(service).toContain(`ExecStart=:/bin/sh -c 'exec "$@"' phaethon-scheduler "/opt/Apps/Phaethon \\"$100%%\\"" ${SCHEDULER_FLAG}`);
  expect(service).toContain("Requisite=graphical-session.target");
  expect(timer).toContain(`OnUnitInactiveSec=${SCHEDULER_INTERVAL}min`);
  expect(timer).toContain("WantedBy=graphical-session.target");
});

it.skipIf(process.platform !== "linux" || !fs.existsSync("/usr/bin/systemd-analyze"))("loads the unit definitions in the native systemd parser", () => {
  const executable = path.join(home, 'Phaethon "$100%"');
  const serviceFile = path.join(home, `${id}.service`);
  const timerFile = path.join(home, `${id}.timer`);
  const { service, timer } = systemdUnits(id, executable);
  fs.writeFileSync(executable, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  fs.writeFileSync(serviceFile, service);
  fs.writeFileSync(timerFile, timer);
  execFileSync("/usr/bin/systemd-analyze", ["--user", "verify", serviceFile, timerFile], {
    env: { ...process.env, XDG_RUNTIME_DIR: home }, stdio: "pipe", timeout: 12_000,
  });
});
