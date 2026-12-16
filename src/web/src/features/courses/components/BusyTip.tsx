import type { ReactElement } from "react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * A control that waits for the course work under way, with why on hover. A
 * disabled button takes no pointer events, so the tooltip hangs on a wrapper.
 */
export function BusyTip({ why, className, children }: { why: string | null; className?: string; children: ReactElement }) {
  if (!why) return children;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className={cn("inline-flex", className)} />}>{children}</TooltipTrigger>
      <TooltipPopup>{why}</TooltipPopup>
    </Tooltip>
  );
}
