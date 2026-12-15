import { accountsFor } from "../mail/access.ts";
import { describePerson, historyIn, type Interaction, type Person } from "./people.ts";

/** The mail accounts assigned to `space`, by key; none when mail isn't set up. */
function mailAccountsOf(space: string): string[] {
  try {
    return accountsFor(space).map((a) => a.key);
  } catch {
    return [];
  }
}

/** What of `p`'s history `space` is shown (people.ts › historyIn). */
export function historyFor(p: Person, space: string): Interaction[] {
  return historyIn(p, space, mailAccountsOf(space));
}

/** `p` as text for the model in `space`, with only that space's history. */
export function describeIn(p: Person, space: string, recent = 12): string {
  return describePerson(p, recent, historyFor(p, space));
}
