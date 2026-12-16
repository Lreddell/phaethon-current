import { useQuery } from "@/lib/query";
import { platform } from "@/lib/platform";
import { api, type CoreInfo } from "./api";

/** The core's version and computer, read once and shared (Settings › About reads the same key). */
export function useCoreInfo(): CoreInfo | undefined {
  return useQuery<CoreInfo>(["about:core"], () => api.coreInfo()).data;
}

/**
 * Whether the core's computer can read Messages (a Mac), so Settings › Messages
 * and its buttons are left out elsewhere rather than shown as unavailable.
 * Until the core answers, this window's own system stands in, so nothing
 * flickers in the desktop app; a browser on another computer follows the core.
 */
export function useCorePlatform(): string {
  return useCoreInfo()?.platform ?? platform();
}

export function useMessagesHere(): boolean {
  const info = useCoreInfo();
  return info?.messages ?? (info ? info.platform === "darwin" : platform() === "darwin");
}
