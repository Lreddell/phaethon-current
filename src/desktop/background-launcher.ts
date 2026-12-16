import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { IDENTITY } from "../shared/channel.ts";
import { SCHEDULER_CONSENT, schedulerLabel, type SchedulerAction, type SchedulerProvider, type SchedulerStatus } from "../shared/os-scheduler.ts";
import { windowsRegistration } from "./windows-scheduler.ts";
import { linuxRegistration, macRegistration } from "./unix-scheduler.ts";

const consent = "enabled\n";
const registrations = { "task-scheduler": windowsRegistration, launchd: macRegistration, systemd: linuxRegistration };
const providerForPlatform = (): SchedulerProvider | null => process.platform === "win32" ? "task-scheduler" :
  process.platform === "darwin" ? "launchd" : process.platform === "linux" ? "systemd" : null;

export class BackgroundLauncher {
  private pending?: Promise<SchedulerStatus>;

  constructor(private readonly profile: () => string, private readonly packaged: boolean) {}

  private consentFile() { return path.join(this.profile(), SCHEDULER_CONSENT); }

  optedIn(): boolean {
    if (!providerForPlatform() || !this.packaged) return false;
    try {
      const file = this.consentFile();
      const stat = fs.lstatSync(file);
      return stat.isFile() && stat.size === consent.length && fs.readFileSync(file, "utf8") === consent;
    } catch { return false; }
  }

  async configure(action: SchedulerAction): Promise<SchedulerStatus> {
    const provider = providerForPlatform();
    if (!provider || !this.packaged) return { provider: null, state: "unsupported", enabled: false };
    if (this.pending) {
      if (action === "status") return this.pending;
      throw new Error("Wait for the current change to finish.");
    }
    const operation = this.change(provider, action);
    this.pending = operation;
    try { return await operation; }
    finally { this.pending = undefined; }
  }

  private writeConsent(): void {
    const file = this.consentFile();
    fs.mkdirSync(this.profile(), { recursive: true });
    const existing = fs.lstatSync(file, { throwIfNoEntry: false });
    if (existing && !existing.isFile()) throw new Error("Consent path is not a regular file.");
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, consent, { encoding: "utf8", flag: "wx", mode: 0o600 });
      fs.renameSync(tmp, file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  private async change(provider: SchedulerProvider, action: SchedulerAction): Promise<SchedulerStatus> {
    const registration = (operation: SchedulerAction) => registrations[provider](IDENTITY.appIdentifier, process.execPath, operation);
    try {
      if (action === "disable") {
        await registration("disable");
        fs.rmSync(this.consentFile(), { force: true });
        return { provider, state: "off", enabled: false };
      }
      const installed = await registration(action);
      if (action === "enable") {
        if (installed !== "active") throw new Error(`${schedulerLabel[provider]} did not register scheduled relaunch.`);
        if (!this.optedIn()) {
          try {
            this.writeConsent();
          } catch {
            await registration("disable").catch(() => {});
            throw new Error("Phaethon could not save your background launch preference.");
          }
        }
      }
      const enabled = this.optedIn();
      if (enabled && installed === "active") return { provider, state: "active", enabled };
      if (!enabled && installed === "missing") return { provider, state: "off", enabled };
      return { provider, state: "repair", enabled, reason: "The system scheduler registration and Phaethon preference no longer match." };
    } catch (error) {
      return { provider, state: "unavailable", enabled: this.optedIn(), reason: error instanceof Error ? error.message : `${schedulerLabel[provider]} is unavailable.` };
    }
  }
}
