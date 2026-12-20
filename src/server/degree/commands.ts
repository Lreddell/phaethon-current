import type { DegreeEvent } from "#shared/degree.ts";
import type { Channel } from "../rpc/channel.ts";
import { commands, Refusal } from "../rpc/registry.ts";
import { cancelConnect, connect, disconnect, refreshForPerson, setAccess, view } from "./service.ts";

/** The `degree_*` commands: the vault's degree audit, for Settings › Courses. */

function str(v: unknown, what: string): string {
  if (typeof v !== "string" || !v.trim()) throw new Refusal(`${what} is missing.`);
  return v;
}

commands({
  degree_status: () => view(),

  degree_connect: (a: { address: unknown; space?: unknown; useSavedCredentials?: unknown; onEvent?: Channel<DegreeEvent> }) =>
    connect(str(a.address, "The address"), {
      ...(typeof a.space === "string" && a.space ? { space: a.space } : {}),
      ...(typeof a.useSavedCredentials === "boolean" ? { useSavedCredentials: a.useSavedCredentials } : {}),
      onEvent: (e) => a.onEvent?.send(e),
    }),

  /** Stops the sign-in or the read the person started, and closes its window. */
  degree_connect_cancel: async () => {
    await cancelConnect();
    return null;
  },

  // The person is waiting on this one, so a sign-in that needs them is shown to them.
  degree_refresh: (a: { onEvent?: Channel<DegreeEvent> }) => refreshForPerson((e) => a.onEvent?.send(e)),

  degree_disconnect: async () => {
    await disconnect();
    return null;
  },

  degree_access_set: (a: { space: unknown; allow: unknown }) => setAccess(str(a.space, "The space"), a.allow === true),
});
