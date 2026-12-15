import { commands, Refusal } from "../rpc/registry.ts";
import { isValidSpaceId } from "../core/vault.ts";
import { conversationsFor } from "../messages/access.ts";
import { onStart } from "../lifecycle.ts";
import { allPeople, canSee, deletePerson, mergeDuplicates, newPerson, parsePerson, readPerson, savePerson, type Person } from "./people.ts";
import { historyFor } from "./scope.ts";

// Cards made twice before an agent could find a card another space had: one card each.
onStart("people: merge duplicate cards", () => mergeDuplicates());

/** Settings › People. */

commands({
  people_list: ({ space }: { space?: string }) => {
    const all = allPeople();
    if (!space) return all.map((p) => ({ ...p, interactions: p.interactions.slice(-1), interactionCount: p.interactions.length }));
    return all
      .filter((p) => canSee(p, space))
      .map((p) => {
        const seen = historyFor(p, space);
        return { ...p, interactions: seen.slice(-1), interactionCount: seen.length };
      });
  },

  person_get: ({ id }: { id: string }) => {
    const p = readPerson(id);
    if (!p) throw new Refusal("That person no longer exists.");
    return p;
  },

  /**
   * A person as one space sees them, for the side panel a name in chat opens:
   * the card, and the Messages conversations verified for the space that they
   * are in. Refuses a person the space isn't allowed to see.
   */
  person_view: ({ id, space }: { id: string; space: string }) => {
    const p = readPerson(id);
    if (!p || !isValidSpaceId(space) || !canSee(p, space)) throw new Refusal("That person isn’t in People for this space.");
    let conversations: { ref: string; name: string; group: boolean; members: number; last: number; service: string }[] = [];
    try {
      conversations = conversationsFor(space)
        .filter((c) => c.members.some((m) => m.personId === p.id))
        .sort((a, b) => b.last - a.last)
        .map((c) => ({ ref: c.ref, name: c.name, group: c.group, members: c.members.length, last: c.last, service: c.service }));
    } catch {
      // Messages off, or its database out of reach: the card stands alone.
    }
    return { person: { ...p, interactions: historyFor(p, space) }, conversations };
  },

  person_create: ({ name, space }: { name: string; space: string }) => {
    if (typeof name !== "string" || !name.trim()) throw new Refusal("A person needs a name.");
    if (!isValidSpaceId(space)) throw new Refusal("That isn’t a space.");
    return newPerson({ name: name.trim() }, space, "user");
  },

  person_save: ({ person }: { person: Person }) => {
    const existing = readPerson(person?.id);
    if (!existing) throw new Refusal("That person no longer exists.");
    const p = parsePerson({ ...existing, ...person, id: existing.id, created: existing.created, interactions: person.interactions ?? existing.interactions });
    if (!p) throw new Refusal("A person needs a name.");
    if (!p.spaces.length) throw new Refusal("Choose at least one space that may see this person.");
    return savePerson(p);
  },

  person_delete: ({ id }: { id: string }) => deletePerson(id),
});
