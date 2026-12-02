import { cn } from "@/lib/utils";

/**
 * The real app's screenshot (site/scripts/shots.spec.ts) as a Mac window. The
 * shot is the window's web content, which leaves room at the top left for the
 * traffic lights the app asks for at 17 px in (src/desktop/main.ts), centred on
 * its 24 px title-bar line; they're drawn here in the shot's own units (1320
 * px across = 100cqw).
 */
export function AppWindow() {
  return (
    <figure data-window className="hero-window relative mx-auto w-[175%] max-w-none overflow-hidden rounded-[max(0.75cqw,8px)] bg-background shadow-[0_40px_80px_-32px_oklch(30%_0.05_260/0.35),0_12px_24px_-12px_oklch(30%_0.05_260/0.2)] ring-1 ring-black/8 [container-type:inline-size] sm:w-full dark:shadow-[0_40px_80px_-24px_oklch(0%_0_0/0.7)] dark:ring-white/10">
      <picture>
        <source srcSet="/shots/chat-dark.webp" media="(prefers-color-scheme: dark)" />
        <img
          src="/shots/chat-light.webp"
          width={2640}
          height={1480}
          className="block h-auto w-full"
          alt="Phaethon's chat in a space called School: the agent explains why strong induction needs two base cases, with the math typeset, and asks a follow-up question."
        />
      </picture>
      <span aria-hidden className="absolute top-[calc(18/1320*100cqw)] left-[calc(17/1320*100cqw)] flex gap-[calc(8/1320*100cqw)]">
        {["bg-[#ff5f57]", "bg-[#febc2e]", "bg-[#28c840]"].map((c) => (
          <span key={c} className={cn("size-[calc(12/1320*100cqw)] rounded-full ring-[0.5px] ring-black/15 ring-inset", c)} />
        ))}
      </span>
    </figure>
  );
}
