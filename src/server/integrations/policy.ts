import { Refusal } from "../rpc/registry.ts";

/** Capability check only. Confirmation belongs to the user-facing entry point. */
export function authorizeIntegration(allowed: boolean): void {
  if (!allowed) throw new Refusal("This operation isn’t permitted for the selected account or space.");
}
