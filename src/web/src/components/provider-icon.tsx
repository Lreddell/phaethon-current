import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import anthropic from "@/assets/providers/anthropic.svg";
import claude from "@/assets/providers/claude.svg";
import deepseek from "@/assets/providers/deepseek.svg";
import gemini from "@/assets/providers/gemini.svg";
import groq from "@/assets/providers/groq.svg";
import lmstudio from "@/assets/providers/lmstudio.svg";
import mistral from "@/assets/providers/mistral.svg";
import ollama from "@/assets/providers/ollama.svg";
import openai from "@/assets/providers/openai.svg";
import openrouterDark from "@/assets/providers/openrouter-dark.svg";
import openrouterLight from "@/assets/providers/openrouter-light.svg";
import together from "@/assets/providers/together.svg";
import xai from "@/assets/providers/xai.svg";
import { cn } from "@/lib/utils";

/**
 * A provider's or coding agent's mark. Monochrome marks are drawn black and
 * inverted in dark mode; OpenRouter has its own light and dark artwork.
 * Anything unknown (a self-hosted server) gets a plain server glyph.
 */
const MARKS: Record<string, { src: string; mono?: boolean; dark?: string }> = {
  anthropic: { src: anthropic, mono: true },
  "claude-cli": { src: claude },
  claude: { src: claude },
  openai: { src: openai, mono: true },
  "codex-cli": { src: openai, mono: true },
  codex: { src: openai, mono: true },
  google: { src: gemini },
  "gemini-cli": { src: gemini },
  gemini: { src: gemini },
  openrouter: { src: openrouterLight, dark: openrouterDark },
  groq: { src: groq },
  together: { src: together },
  mistral: { src: mistral },
  deepseek: { src: deepseek },
  xai: { src: xai, mono: true },
  ollama: { src: ollama, mono: true },
  lmstudio: { src: lmstudio },
};

export function IuEmblem({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 129 150" aria-hidden="true" className={cn("size-4 shrink-0 rounded-[3px]", className)}>
      <rect fill="#990000" width="129" height="150" rx="18" />
      <polygon
        fill="#FFFFFF"
        points="79.084,36.088 79.084,44.075 84.607,44.075 84.607,88.548 72.922,88.548 72.922,29.975 79.131,29.975 79.131,21.991 49.984,21.991 49.984,29.975 56.197,29.975 56.197,88.548 44.379,88.548 44.379,44.075 49.902,44.075 49.902,36.088 22.485,36.088 22.485,44.075 28.678,44.075 28.678,95.573 38.756,105.855 56.197,105.855 56.197,117.729 50.008,117.729 50.008,128.009 79.113,128.009 79.113,117.729 72.922,117.729 72.922,105.855 90.23,105.855 100.309,95.573 100.309,44.075 106.516,44.075 106.516,36.088"
      />
    </svg>
  );
}

export function ProviderIcon({ id, className }: { id: string; className?: string }) {
  if (id === "reallms") return <IuEmblem className={className} />;
  const mark = MARKS[id];
  // Wrapped, so containers that nudge bare svgs (menu rows) line it up with the image marks.
  if (!mark)
    return (
      <span aria-hidden className={cn("flex size-4 shrink-0 items-center justify-center text-muted-foreground [&>svg]:size-full", className)}>
        <Icon icon={icons.server} />
      </span>
    );
  if (mark.dark) {
    return (
      <>
        <img alt="" aria-hidden src={mark.src} className={cn("size-4 shrink-0 dark:hidden", className)} draggable={false} />
        <img alt="" aria-hidden src={mark.dark} className={cn("hidden size-4 shrink-0 dark:block", className)} draggable={false} />
      </>
    );
  }
  return <img alt="" aria-hidden src={mark.src} className={cn("size-4 shrink-0", mark.mono && "dark:invert", className)} draggable={false} />;
}
