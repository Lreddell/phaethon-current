import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { folderIcons, type Folders, type Notebook } from "#shared/notebooks.ts";
import { isValidThreadId } from "../core/thread.ts";
import { spaceDir, spaceStateDir } from "../core/vault.ts";
import { lstatOrNull, prettyJson, readJson, writeFileAtomic } from "../core/fsx.ts";
import { freeName } from "../files/add.ts";
import { visible } from "../lms/access.ts";
import { Refusal } from "../rpc/registry.ts";

/** `<space>/.phaethon/folders.json`: the space's chat folders, which chat is in which, and each folder's working folder in Files. */
function file(space: string, create = false) {
  const dir = spaceStateDir(space);
  if (create && !lstatOrNull(dir)) fs.mkdirSync(dir, { mode: 0o700 });
  const target = path.join(dir, "folders.json");
  if ((lstatOrNull(dir) && !fs.lstatSync(dir).isDirectory()) || (lstatOrNull(target) && !fs.lstatSync(target).isFile()))
    throw new Refusal("This space’s folder list isn’t a regular file.");
  return target;
}

function valid(f: Notebook) {
  return f && typeof f.name === "string" && f.name.trim() && f.name.length <= 100 && !/[\x00-\x1f]/.test(f.name)
    && folderIcons.includes(f.icon) && Number.isInteger(f.hue) && f.hue >= 0 && f.hue < 360;
}

type Stored = Folders & { roots?: Record<string, string> };
function read(space: string): Stored {
  let data: Stored;
  try {
    data = readJson<Stored>(file(space), { items: [], chats: {} });
  } catch {
    throw new Refusal("Couldn’t read this space’s chat folders.");
  }
  if (!Array.isArray(data?.items) || !data.items.every((f) => valid(f) && /^(f|c)-[a-f0-9]{16}$/.test(f.id)) ||
      !data.chats || typeof data.chats !== "object" || Array.isArray(data.chats))
    throw new Refusal("Couldn’t read this space’s chat folders.");
  if (data.roots && (typeof data.roots !== "object" || Array.isArray(data.roots) ||
      Object.entries(data.roots).some(([id, dir]) => !/^[fc]-[a-f0-9]{16}$/.test(id) ||
        typeof dir !== "string" || !dir || dir.startsWith(".") || /[\\/:\x00-\x1f]/.test(dir))))
    throw new Refusal("This space’s folder paths are invalid.");
  return data;
}

function save(space: string, data: Stored) {
  const target = file(space, true);
  writeFileAtomic(target, prettyJson(data) + "\n", { mode: 0o600, beforeCommit() { file(space); } });
}

// The chat index is per space. Its optional working folders live directly
// in Files. Keep the first path stable across label edits and never adopt,
// rename or delete somebody's pre-existing files.
export function folderRoots(space: string) {
  return read(space).roots ?? {};
}

function ensureRoot(space: string, notebook: Notebook, data: Stored) {
  const root = spaceDir(space);
  const roots = data.roots ??= {};
  const known = roots[notebook.id];
  if (known) {
    if (!lstatOrNull(path.join(root, known))?.isDirectory()) throw new Refusal("The folder moved. Restore it in Files or choose a different folder.");
    return known;
  }
  let label = Array.from(notebook.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, " ").replace(/^[. ]+/, "").replace(/\s+/g, " "))
    .slice(0, 60).join("").replace(/[. ]+$/, "") || "Folder";
  if (/^(?:con|nul|aux|prn|com[0-9]|lpt[0-9]|transcripts|files|notes|study|courses|attachments)(?:\.|$)/i.test(label)) label = "_" + label;
  const name = freeName(root, label, true);
  fs.mkdirSync(path.join(root, name), { mode: 0o700 });
  roots[notebook.id] = name;
  return name;
}

export function workingFolder(space: string, notebook: Notebook) {
  const data = read(space);
  const existed = data.roots?.[notebook.id];
  const name = ensureRoot(space, notebook, data);
  if (!existed) save(space, data);
  return name;
}

// Derive course folders from current grants, never from the full course catalogue.
// This keeps imports idempotent, even when courses have identical display names.
export function folders(space: string, data = read(space)): Folders {
  const items = data.items.filter((f) => f.id.startsWith("f-"));
  const overrides = new Map(data.items.map((f) => [f.id, f]));
  for (const c of visible(space).courses) {
    const id = "c-" + createHash("sha256").update(c.key).digest("hex").slice(0, 16);
    const name = c.state.folder || c.state.name;
    items.push({ id, name: name.slice(0, 100), icon: "courses", hue: 262, ...overrides.get(id), course: true });
  }
  const ids = new Set(items.map((f) => f.id));
  return { items, chats: Object.fromEntries(Object.entries(data.chats).filter(([k,v]) => isValidThreadId(k) && ids.has(v))) };
}

export function chatFolder(space: string, thread: string) {
  const data = read(space);
  const id = data.chats[thread];
  if (!id) return;
  return folders(space, data).items.find((f) => f.id === id);
}

export function lookup(space: string, id: string, data?: Folders) {
  const found = folders(space, data).items.find((f) => f.id === id);
  if (!found) throw new Refusal("This folder is no longer available in this space.");
  return found;
}

export function editFolder({ space, folder, remove }: { space: string; folder: Notebook; remove?: boolean }) {
  const data = read(space);
  const existing = folder.id ? lookup(space, folder.id, data) : null;
  const id = existing?.id ?? "f-" + randomUUID().replaceAll("-", "").slice(0,16);
  if (remove) {
    if (!existing || existing.course) throw new Refusal("Course folders follow this space’s Courses settings.");
    data.items = data.items.filter((f) => f.id !== id);
    for (const [k, v] of Object.entries(data.chats)) if (v === id) delete data.chats[k];
  } else {
    if (!valid(folder)) throw new Refusal("Choose a folder name, colour and icon.");
    const item = { id, name: folder.name.trim(), hue: folder.hue, icon: folder.icon };
    if (data.items.some((f) => f.id === id)) data.items = data.items.map((f) => f.id === id ? item : f);
    else data.items.push(item);
    if (!existing) ensureRoot(space, item, data);
  }
  save(space, data);
  return { id, folders: folders(space, data) };
}

export function fileChat(space: string, thread: string, folder: string) {
  if (!isValidThreadId(thread)) throw new Refusal("Choose a conversation.");
  const data = read(space);
  if (folder) data.chats[thread] = lookup(space, folder, data).id;
  else delete data.chats[thread];
  save(space, data);
}

export function forgetChat(space: string, thread: string) {
  const data = read(space);
  if (data.chats[thread]) { delete data.chats[thread]; save(space, data); }
}
