/**
 * The viewer's open files, kept per space: each space has its own tabs and its
 * own file on show, so leaving a space (or a chat, or going to another page)
 * and coming back finds them as they were. They are saved, and so survive the
 * app closing. Pure: the store (app/store.ts) holds and saves the result.
 */

/**
 * A tab is a file's path, or a person from People as `person:<id>` (their
 * card, opened from a name in chat). Only a file named exactly like that at
 * the top of a space could be taken for one.
 */
export const PERSON_TAB = "person:";
export const personTab = (id: string): string => `${PERSON_TAB}${id}`;
/** The person a tab shows, or null for a file. */
export function personOfTab(tab: string): string | null {
  return tab.startsWith(PERSON_TAB) && /^[a-z0-9][a-z0-9-]{0,63}$/.test(tab.slice(PERSON_TAB.length)) ? tab.slice(PERSON_TAB.length) : null;
}

/** One space's tabs: paths in tab order, and the one on show (null when its viewer is shut). */
export type SpaceTabs = { files: string[]; active: string | null };
/** Every space's tabs, by space id. A space with none isn't listed. */
export type FileTabs = Record<string, SpaceTabs>;

/** The most file tabs a space keeps open; past it the oldest one not on show closes. */
export const MAX_FILES = 12;
export const NO_TABS: SpaceTabs = { files: [], active: null };

/** Opens `path`: in its tab when it is open already, else in a new tab after the one on show. */
export function openIn(tabs: SpaceTabs, path: string): SpaceTabs {
  if (tabs.files.includes(path)) return tabs.active === path ? tabs : { ...tabs, active: path };
  const at = tabs.active === null ? tabs.files.length : tabs.files.indexOf(tabs.active) + 1;
  let files = [...tabs.files.slice(0, at), path, ...tabs.files.slice(at)];
  while (files.length > MAX_FILES) {
    const drop = files.findIndex((f) => f !== path && f !== tabs.active);
    files = files.filter((_, i) => i !== drop);
  }
  return { files, active: path };
}

export function showIn(tabs: SpaceTabs, path: string): SpaceTabs {
  return tabs.files.includes(path) && tabs.active !== path ? { ...tabs, active: path } : tabs;
}

/** Closes `path`'s tab. Closing the one on show shows its neighbour (the next, else the previous), as a browser does. */
export function closeIn(tabs: SpaceTabs, path: string): SpaceTabs {
  const at = tabs.files.indexOf(path);
  if (at === -1) return tabs;
  const files = tabs.files.filter((_, i) => i !== at);
  return { files, active: tabs.active !== path ? tabs.active : (files[at] ?? files[at - 1] ?? null) };
}

export function closeOthersIn(tabs: SpaceTabs, path: string): SpaceTabs {
  return tabs.files.includes(path) ? { files: [path], active: path } : tabs;
}

/** `all` with `space`'s tabs replaced; a space left with none is dropped. */
export function withSpace(all: FileTabs, space: string, tabs: SpaceTabs): FileTabs {
  if (all[space] === tabs) return all;
  const { [space]: _was, ...rest } = all;
  return tabs.files.length ? { ...rest, [space]: tabs } : rest;
}

/** Saved tabs read back, keeping only what is well formed (and, given `spaces`, only theirs). */
export function parseTabs(raw: unknown, spaces?: readonly string[]): FileTabs {
  const out: FileTabs = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [space, value] of Object.entries(raw as Record<string, unknown>)) {
    if (spaces && !spaces.includes(space)) continue;
    const v = value as { files?: unknown; active?: unknown } | null;
    if (!v || typeof v !== "object" || !Array.isArray(v.files)) continue;
    const files = [...new Set(v.files.filter((f): f is string => typeof f === "string" && f.trim() !== ""))].slice(0, MAX_FILES);
    if (!files.length) continue;
    // A viewer that was shut stays shut; one whose file on show is gone from the list shows the first.
    const active = v.active === null ? null : typeof v.active === "string" && files.includes(v.active) ? v.active : files[0]!;
    out[space] = { files, active };
  }
  return out;
}
