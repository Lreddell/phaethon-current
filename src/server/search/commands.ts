import { commands, messageOf, Refusal } from "../rpc/registry.ts";
import { spaceDir } from "../core/vault.ts";
import { listSpaces } from "../spaces/meta.ts";
import { telemetry } from "../telemetry/client.ts";
import { search } from "./search.ts";

commands({
  conversations_search: async ({ space, query, allSpaces }: { space: string; query: string; allSpaces?: boolean }) => {
    let scope: [string, string][];
    if (allSpaces) {
      scope = [];
      for (const s of listSpaces()) {
        try {
          scope.push([s.id, spaceDir(s.id)]);
        } catch {
          // Gone since it was listed.
        }
      }
    } else scope = [[space, spaceDir(space)]];
    telemetry.capture("usage", "action_completed", { action: "search_used" });
    const started = performance.now();
    try {
      const results = await search(scope, String(query ?? ""));
      telemetry.capture("diagnostics", "perf_metric", {
        metric: "search_query",
        durationMs: Math.min(86_400_000, Math.round(performance.now() - started)),
        count: Math.min(10_000, results.conversations.length),
        outcome: "succeeded",
      });
      return results;
    } catch (e) {
      telemetry.capture("diagnostics", "perf_metric", {
        metric: "search_query",
        durationMs: Math.min(86_400_000, Math.round(performance.now() - started)),
        outcome: "failed",
      });
      throw new Refusal(`The search stopped unexpectedly: ${messageOf(e)}`);
    }
  },
});
