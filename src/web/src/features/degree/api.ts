/** Typed calls for the degree audit (Stellic): the vault's one connection, its saved copy, and which spaces may read it. */
import { Channel, invoke } from "@/lib/core";
import type { DegreeEvent, DegreeView } from "#shared/degree.ts";

export const degreeStatus = () => invoke<DegreeView>("degree_status");

/**
 * Signs in to the school's Stellic in a window of the core's own, kept out of
 * sight while it signs in by itself and shown only when the school waits for
 * the person (`onShown`), then reads the audit. Rejects "cancelled" when the
 * window is closed or `degreeCancel` stops it.
 */
export function degreeConnect(address: string, options: { space?: string; useSavedCredentials?: boolean } = {}, onShown?: (e: DegreeEvent) => void): Promise<DegreeView> {
  const onEvent = new Channel<DegreeEvent>((e) => onShown?.(e));
  return invoke<DegreeView>("degree_connect", {
    address,
    ...(options.space ? { space: options.space } : {}),
    ...(options.useSavedCredentials !== undefined ? { useSavedCredentials: options.useSavedCredentials } : {}),
    onEvent,
  }).finally(() => onEvent.close());
}

/** Reads the audit again; a sign-in the school needs the person for opens its window (`onShown`). */
export function degreeRefresh(onShown?: (e: DegreeEvent) => void): Promise<DegreeView> {
  const onEvent = new Channel<DegreeEvent>((e) => onShown?.(e));
  return invoke<DegreeView>("degree_refresh", { onEvent }).finally(() => onEvent.close());
}

/** Stops the sign-in or the read under way and closes its window. */
export const degreeCancel = () => invoke<null>("degree_connect_cancel");
export const degreeDisconnect = () => invoke<null>("degree_disconnect");
export const degreeAccessSet = (space: string, allow: boolean) => invoke<DegreeView>("degree_access_set", { space, allow });
