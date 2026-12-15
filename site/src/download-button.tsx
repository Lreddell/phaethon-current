import { Menu } from "@base-ui/react/menu";
import { ArrowDown01Icon, ArrowRight02Icon } from "@hugeicons/core-free-icons";
import { Icon } from "@/components/icon";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { trackSiteEvent, type SitePath } from "./analytics.ts";
import { platformName, size } from "./format.ts";
import { RELEASES_URL, type Platform, type Snapshot } from "./github.ts";
import { PLATFORMS } from "./layout.tsx";
import { PlatformLogo } from "./logos.tsx";

const primary = buttonVariants({ size: "xl", shape: "pill" });
const menuItem = "flex min-h-8 cursor-pointer select-none items-center gap-3 rounded-sm px-2 py-1 text-foreground text-sm outline-none data-highlighted:bg-accent sm:min-h-7";

/** The visitor's installer, with every other one (and the downloads page) a click away in its menu. */
export function DownloadButton({ snap, platform, source = "hero", path }: { snap: Snapshot; platform: Platform; source?: string; path?: SitePath }) {
  const all = snap.release?.installers ?? [];
  const first = all.find((i) => i.platform === platform);
  return (
    <div className="inline-flex">
      <a
        href={first?.url ?? "/download"}
        onClick={() =>
          trackSiteEvent(first ? "download_click" : "cta_click", {
            path,
            platform,
            target: first ? `${source}-${platform}-${first.arch}` : `${source}-all-downloads`,
          })
        }
        className={cn(primary, "rounded-r-none pr-3.5 before:rounded-r-none")}
      >
        <PlatformLogo platform={platform} className="size-4" />
        Download for {platformName[platform]}
      </a>
      <Menu.Root>
        <Menu.Trigger aria-label="Other downloads" className={cn(primary, "rounded-l-none border-l-ink-foreground/20 pr-3.5 pl-3 before:rounded-l-none")}>
          <Icon icon={ArrowDown01Icon} />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner sideOffset={8} align="end" className="z-50">
            <Menu.Popup className="dropdown-glass min-w-64 origin-(--transform-origin) rounded-lg p-1 shadow-popup outline-none transition-[opacity,scale] duration-150 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0">
              {PLATFORMS.map((p) => {
                const files = all.filter((i) => i.platform === p);
                if (!files.length) return null;
                return (
                  <Menu.Group key={p}>
                    <Menu.GroupLabel className="flex items-center gap-1.5 px-2 pt-2 pb-1 font-medium text-muted-foreground text-xs">
                      <PlatformLogo platform={p} className="size-3" />
                      {platformName[p]}
                    </Menu.GroupLabel>
                    {files.map((f) => (
                      <Menu.LinkItem
                        key={f.url}
                        href={f.url}
                        onClick={() =>
                          trackSiteEvent("download_click", {
                            path,
                            platform: f.platform,
                            target: `${source}-menu-${f.platform}-${f.arch}-${f.kind}`,
                          })
                        }
                        className={menuItem}
                      >
                        {f.label}
                        <span className="sr-only">, </span>
                        <span className="ml-auto text-muted-foreground text-xs tabular-nums">
                          {f.kind} · {size(f.size)}
                        </span>
                      </Menu.LinkItem>
                    ))}
                  </Menu.Group>
                );
              })}
              <Menu.Separator className="mx-2 my-1 h-px bg-border" />
              <Menu.LinkItem
                href={all.length ? "/download" : RELEASES_URL}
                onClick={() => trackSiteEvent("cta_click", { path, platform, target: `${source}-all-downloads` })}
                className={menuItem}
              >
                All downloads and notes
                <Icon icon={ArrowRight02Icon} className="ml-auto size-4 text-muted-foreground" />
              </Menu.LinkItem>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </div>
  );
}
