import { commands, Refusal } from "../rpc/registry.ts";
import { onStart, onStop } from "../lifecycle.ts";
import { MAX_REPORT_CHARS } from "../../shared/telemetry.ts";
import { vaultRoot } from "../core/vault.ts";
import { load as loadLms } from "../lms/store.ts";
import { providerSettingsView } from "../providers/build.ts";
import { readSettings } from "../settings/settings.ts";
import { listSpaces } from "../spaces/meta.ts";
import { collectorEndpoint, telemetry } from "./client.ts";
import { redactText } from "./redact.ts";

let opened = false;

function appOpenedData(includeBootMs = false): Record<string, unknown> {
  const data: Record<string, unknown> = { count: 1 };
  if (includeBootMs) data.bootMs = Math.min(300_000, Math.round(performance.now()));
  try {
    const settings = readSettings();
    data.school = settings.school === "iu" ? "iu" : settings.school ? "other" : "none";
    const providers = providerSettingsView(settings).providers;
    data.readyProviders = Math.min(100, providers.filter((p) => p.hasKey || (p.key !== "required" && Boolean(p.model))).length);
  } catch {
    // Settings may not be initialized in isolated unit tests.
  }
  try {
    data.spaceCount = Math.min(10_000, listSpaces().length);
  } catch {
    // Vault may not exist yet on fresh launch.
  }
  try {
    data.lmsCount = Math.min(10_000, loadLms(vaultRoot()).connections.length);
  } catch {
    // Ignore when vault LMS file is absent.
  }
  return data;
}

/** Once per launch, as soon as usage is allowed (at startup, or when first saved). */
function appOpened(includeBootMs = false) {
  if (!opened && telemetry.enabled("usage")) {
    opened = telemetry.capture("usage", "app_opened", appOpenedData(includeBootMs));
  }
}

function view() {
  return { ...telemetry.consent(), collectorConfigured: collectorEndpoint() !== null };
}

function reportText(text: unknown): string {
  if (typeof text !== "string" || !text.trim() || text.length > MAX_REPORT_CHARS) {
    throw new Refusal("Write a report of up to 4,000 characters.");
  }
  return text;
}

commands({
  telemetry_get: () => view(),
  telemetry_set: ({ choices }: { choices: unknown }) => {
    try {
      telemetry.save(choices);
    } catch (error) {
      throw new Refusal((error as Error).message);
    }
    appOpened();
    return view();
  },
  /** Usage events emitted by the renderer (views, file opens, onboarding steps, integrations). */
  telemetry_usage: ({ event, data }: { event: unknown; data: unknown }) =>
    typeof event === "string" && telemetry.capture("usage", event, data),
  /** Crash / error diagnostics reported by the renderer without raw stacks or text. */
  telemetry_diagnostic: ({ event, data }: { event: unknown; data: unknown }) =>
    event === "app_error" && telemetry.capture("diagnostics", event, data),
  /** The report as it would be sent, so the person can check what redaction missed. */
  telemetry_report_preview: ({ text }: { text: unknown }) => redactText(reportText(text), MAX_REPORT_CHARS),
  telemetry_report_send: ({ text }: { text: unknown }) => {
    if (!telemetry.capture("reports", "testing_report", { text: reportText(text) })) {
      throw new Refusal("The report couldn’t be sent. Turn on testing reports in Privacy settings first.");
    }
    return null;
  },
});

onStart("telemetry", () => {
  setImmediate(() => appOpened(true));
});
onStop("telemetry", async () => {
  const stats = telemetry.sessionStats();
  if (telemetry.enabled("usage") && stats.durationMs >= 2000 && (stats.viewsVisited > 0 || stats.actionsCount > 0)) {
    telemetry.capture("usage", "session_summary", stats);
  }
  await telemetry.flush(1500);
});
