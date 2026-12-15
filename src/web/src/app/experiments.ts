import { create } from "zustand";
import { isDevChannel } from "@/lib/platform";

export const experiments = {
  record: ["Record", "Record lectures and meetings in this space."],
  folders: ["Chat folders", "Group conversations in the sidebar."],
  courses: ["Automatic course folders", "Show a folder for each course this space can access."],
  spaceDelete: ["Space deletion", "Show Delete space in space settings."],
  canvas: ["Course updates", "Show one-click updates in Courses and the Canvas reminder in chat."],
  sync: ["Canvas sync progress", "Show background progress in chat and Courses."],
  voice: ["Chat dictation", "Show the microphone beside the attachment button."],
} as const;

type Flag = keyof typeof experiments;
const key = "phaethon.dev.features";
function initial() {
  try { if (isDevChannel()) return JSON.parse(localStorage.getItem(key) ?? "{}") ?? {}; } catch { /* storage unavailable */ }
  return {};
}
// Switch UI entry points only. Never roll back a data format, security check
// or running job when comparing features with the upstream interface.
export const useExperiments = create<{ flags: Partial<Record<Flag, boolean>>; set: (flag: Flag, value: boolean) => void }>((set) => ({
  flags: initial(),
  set: (flag, value) => set((state) => {
    const flags = { ...state.flags, [flag]: value };
    if (isDevChannel()) localStorage.setItem(key, JSON.stringify(flags));
    return { flags };
  }),
}));
export const enabled = (flag: Flag) => useExperiments.getState().flags[flag] !== false;
export const useFeature = (flag: Flag) => useExperiments((s) => s.flags[flag] !== false);
