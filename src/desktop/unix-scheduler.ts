import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SCHEDULER_FLAG, SCHEDULER_INTERVAL, type SchedulerAction } from "../shared/os-scheduler.ts";

type Registration = "active" | "missing" | "mismatch";
type CommandResult = { code: number; out: string };
const managed = "Phaethon managed scheduler";
const validAppId = /^[a-z0-9.-]{1,120}$/;
const intervalSeconds = SCHEDULER_INTERVAL * 60;

function call(program: string, args: string[]): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    execFile(program, args, { timeout: 10_000, maxBuffer: 96 * 1024, env: { ...process.env, LC_ALL: "C" } }, (error, out) => {
      if (error && typeof error.code !== "number") reject(new Error("The desktop scheduler could not be reached."));
      else resolve({ code: typeof error?.code === "number" ? error.code : 0, out });
    });
  });
}

async function existing(file: string): Promise<string | null> {
  try {
    const info = await fs.lstat(file);
    if (!info.isFile() || info.size > 16_384) throw new Error("A different file is using Phaethon’s scheduler path.");
    const local = await fs.readFile(file, "utf8");
    if (!local.slice(0, 160).includes(managed)) throw new Error("A different service is using Phaethon’s scheduler path.");
    return local;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function store(file: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmp, content, { flag: "wx", mode: 0o600 });
    await fs.rename(tmp, file);
  } finally { await fs.rm(tmp, { force: true }).catch(() => {}); }
}

function absolute(value: string): boolean { return path.isAbsolute(value) && !/[\x00-\x1f\x7f]/.test(value); }

export function launchAgentPlist(label: string, bundle: string): string {
  const xml = bundle.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- ${managed} -->
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>
    <string>/usr/bin/open</string><string>-g</string><string>-a</string><string>${xml}</string>
    <string>--args</string><string>${SCHEDULER_FLAG}</string>
  </array>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
  <key>StartInterval</key><integer>${intervalSeconds}</integer>
</dict>
</plist>
`;
}

export async function macRegistration(appId: string, executable: string, action: SchedulerAction): Promise<Registration> {
  if (process.platform !== "darwin") throw new Error("LaunchAgents are available on macOS.");
  if (!validAppId.test(appId)) throw new Error("Phaethon needs a valid application identifier to register scheduled relaunch.");
  const bundle = path.resolve(path.dirname(executable), "../..");
  const label = `${appId}.scheduler`;
  const file = path.join(os.homedir(), "Library", "LaunchAgents", `${label}.plist`);
  const domain = `gui/${process.getuid!()}`;
  const key = `${domain}/${label}`;
  const launch = (args: string[]) => call("/bin/launchctl", args);
  if ((await launch(["print-disabled", domain])).code !== 0) throw new Error("A signed-in macOS desktop session is required to manage this LaunchAgent.");
  const current = await existing(file);
  const registered = (await launch(["print", key])).code === 0;
  if (registered && !current && action !== "status") throw new Error("Another LaunchAgent is using Phaethon’s scheduler label.");
  if (action === "disable") {
    let unloadFailed = false;
    if (registered && (await launch(["bootout", key])).code !== 0) unloadFailed = true;
    if (current) await fs.rm(file, { force: true });
    if (unloadFailed && (await launch(["print", key])).code === 0) throw new Error("macOS couldn’t unload the Phaethon LaunchAgent.");
    return "missing";
  }
  if (!absolute(bundle) || !bundle.endsWith(".app") || bundle.startsWith("/private/var/folders/") || bundle.includes("/AppTranslocation/"))
    throw new Error("Move Phaethon to Applications before registering scheduled relaunch.");
  const content = launchAgentPlist(label, bundle);
  if (action === "status") return current === null && !registered ? "missing" : current === content && registered ? "active" : "mismatch";
  if (registered && (await launch(["bootout", key])).code !== 0) throw new Error("macOS couldn’t repair the Phaethon LaunchAgent.");
  await store(file, content);
  if ((await launch(["bootstrap", domain, file])).code !== 0) throw new Error("macOS couldn’t register the Phaethon LaunchAgent. Check Login Items in System Settings.");
  return "active";
}

export function systemdUnits(name: string, executable: string) {
  const quoted = executable.replace(/[\\"]/g, "\\$&").replace(/%/g, "%%");
  return {
    // systemd restricts the executable token on some releases. The fixed wrapper
    // takes the app path as an argument, with no interpolation into the script.
    service: `# ${managed}\n[Unit]\nDescription=Phaethon scheduled task check\nRequisite=graphical-session.target\nAfter=graphical-session.target\nPartOf=graphical-session.target\n\n[Service]\nType=exec\nExecStart=:/bin/sh -c 'exec "$@"' phaethon-scheduler "${quoted}" ${SCHEDULER_FLAG}\n`,
    timer: `# ${managed}\n[Unit]\nDescription=Check Phaethon schedules while signed in\nPartOf=graphical-session.target\n\n[Timer]\nOnActiveSec=${SCHEDULER_INTERVAL}min\nOnUnitInactiveSec=${SCHEDULER_INTERVAL}min\nUnit=${name}.service\n\n[Install]\nWantedBy=graphical-session.target\n`,
  };
}

export async function linuxRegistration(appId: string, executable: string, action: SchedulerAction): Promise<Registration> {
  if (process.platform !== "linux") throw new Error("Systemd user timers are available on Linux.");
  if (!validAppId.test(appId)) throw new Error("Phaethon needs a valid application identifier to register scheduled relaunch.");
  const name = `${appId}.scheduler`;
  const timer = `${name}.timer`;
  const config = process.env.XDG_CONFIG_HOME;
  const directory = path.join(config && absolute(config) ? config : path.join(os.homedir(), ".config"), "systemd", "user");
  const serviceFile = path.join(directory, `${name}.service`);
  const timerFile = path.join(directory, timer);
  const systemd = (args: string[]) => call("/usr/bin/systemctl", ["--user", ...args]);
  const [service, timerConfig] = await Promise.all([existing(serviceFile), existing(timerFile)]);
  const active = (await systemd(["is-active", timer])).out.trim() === "active";
  if (active && !timerConfig && action !== "status") throw new Error("Another service is using Phaethon’s timer name.");
  if (action === "disable") {
    let disableFailed = false;
    if (timerConfig && (await systemd(["disable", "--now", timer])).code !== 0) disableFailed = true;
    if (timerConfig) await fs.rm(timerFile, { force: true });
    if (service) await fs.rm(serviceFile, { force: true });
    if ((timerConfig || service) && (await systemd(["daemon-reload"])).code !== 0) throw new Error("Systemd couldn’t reload the current user’s units.");
    if (disableFailed && (await systemd(["is-active", timer])).out.trim() === "active") throw new Error("Systemd couldn’t remove the Phaethon timer.");
    return "missing";
  }
  if ((await systemd(["is-active", "graphical-session.target"])).out.trim() !== "active")
    throw new Error("A systemd graphical user session is required. Phaethon schedules still run while the app is open.");
  const appDir = process.env.APPDIR;
  const mountedImage = /^\/tmp\/\.mount_/.test(executable) || (appDir && absolute(appDir) && executable.startsWith(`${appDir}/`));
  const launch = mountedImage ? process.env.APPIMAGE ?? "" : executable;
  if (!absolute(launch) || /^\/tmp\/\.mount_/.test(launch)) throw new Error("Use a Phaethon installation or an AppImage in a permanent location.");
  const contents = systemdUnits(name, launch);
  if (action === "status") return !active && !service && !timerConfig ? "missing" : active && service === contents.service && timerConfig === contents.timer ? "active" : "mismatch";
  if (!(await fs.stat(launch)).isFile()) throw new Error("Phaethon needs a stable executable to register scheduled relaunch.");
  await fs.access(launch, fs.constants.X_OK);
  await store(serviceFile, contents.service);
  await store(timerFile, contents.timer);
  if ((await systemd(["daemon-reload"])).code !== 0 || (await systemd(["enable", "--now", timer])).code !== 0)
    throw new Error("Systemd couldn’t register the Phaethon timer for this user.");
  return "active";
}
