import { invoke } from "@/lib/core";
import type { FileView } from "./kinds";

/** A file in the space (or a course it may see) for the viewer; text comes inline. */
export const fileView = (space: string, path: string) => invoke<FileView>("file_view", { space, path });

/** The viewer's one name for a file however it was written (null when it can't be shown), so each file has one tab. */
export const fileViewPath = (space: string, path: string) => invoke<{ path: string | null }>("file_view_path", { space, path });

/** A PDF's, picture's or document's bytes, for the viewer. */
export const fileBytes = (space: string, path: string) => invoke<ArrayBuffer>("file_bytes", { space, path });

/** Opens the file in its own app, or shows it in the file manager (`reveal`). */
export const fileOpen = (space: string, path: string, reveal = false) => invoke<void>("file_open", { space, path, reveal });
