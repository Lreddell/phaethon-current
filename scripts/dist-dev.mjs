// `pnpm dist:dev [--install] [--sign]`: builds Phaethon Dev for this machine
// (see electron-builder.dev.yml and src/shared/channel.ts) into release-dev/.
// --install installs alongside the release on Windows or macOS.
// On macOS it's signed ad hoc, which runs on the machine that built it and
// needs no keychain (so it builds over SSH too); --sign uses the keychain's
// signing identity instead.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const install = process.argv.includes("--install");
const windowsInstall = install && process.platform === "win32";
const adHoc = process.platform === "darwin" && !process.argv.includes("--sign");
const env = { ...process.env, PHAETHON_CHANNEL: "dev" };
delete env.PHAETHON_TELEMETRY_BUILD_ENDPOINT;
// Ad hoc builds turn hardened runtime off: its library validation rejects frameworks without a Team ID.
if (adHoc) env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
const signArgs = adHoc ? ["-c.mac.identity=-", "-c.mac.hardenedRuntime=false"] : [];

function run(cmd, args) {
  const r = spawnSync(cmd, args, { cwd: root, env, stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

function requireDevClosed() {
  const tasklist = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tasklist.exe");
  const tasks = execFileSync(tasklist, ["/FI", "IMAGENAME eq Phaethon Dev.exe", "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true });
  if (/^"Phaethon Dev\.exe",/im.test(tasks)) {
    console.error("Quit Phaethon Dev before installing the update.");
    process.exit(1);
  }
}

if (windowsInstall) requireDevClosed();
run("pnpm", ["build"]);
const target = windowsInstall ? ["--win", "nsis", "--x64"] : ["--dir"];
run("pnpm", ["exec", "electron-builder", "--config", "electron-builder.dev.yml", ...target, "--publish", "never", ...signArgs]);

const out = path.join(root, "release-dev");
const built = fs.readdirSync(out).map((d) => path.join(out, d)).filter((d) => fs.statSync(d).isDirectory() && /-unpacked$|^mac/.test(path.basename(d)));
const app = built.map((d) => path.join(d, "Phaethon Dev.app")).find((p) => fs.existsSync(p));
console.log(`\nPhaethon Dev is in ${app ?? built.join(", ")}`);

if (windowsInstall) {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const installer = path.join(out, "Phaethon Dev-" + version + "-win-x64.exe");
  requireDevClosed();
  execFileSync(installer, ["/S"], { stdio: "inherit", windowsHide: true });
  console.log("Installed Phaethon Dev. Open it from the Windows Start menu.");
} else if (install) {
  if (process.platform !== "darwin" || !app) {
    console.error("--install is available on Windows and macOS.");
    process.exit(1);
  }
  const target = "/Applications/Phaethon Dev.app";
  const running = spawnSync("pgrep", ["-f", `${target}/Contents/MacOS/`]).status === 0;
  if (running) {
    console.error("Phaethon Dev is open. Quit it, then run this again.");
    process.exit(1);
  }
  fs.rmSync(target, { recursive: true, force: true });
  execFileSync("ditto", [app, target]);
  console.log(`Installed ${target}`);
}
