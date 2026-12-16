export const folderIcons = ["folder", "courses", "study", "plan", "mic", "chat", "fileText", "fileCode", "research", "fileAudio"] as const;
export type FolderIcon = typeof folderIcons[number];
export type Notebook = { id: string; name: string; hue: number; icon: FolderIcon; course?: boolean };
export type Folders = { items: Notebook[]; chats: Record<string, string> };
export type Transcript = { path: string; day: string; title: string; folder: string; time: string; seconds?: number; incomplete?: boolean };
export type RecordingInfo = { space: string; day: string; title: string; folder: string };
