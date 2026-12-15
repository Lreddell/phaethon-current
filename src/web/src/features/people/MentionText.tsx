import { useNav } from "@/app/store";
import { cn } from "@/lib/utils";
import { splitMentions } from "./mentions";

/**
 * A sent message's words with each @mention as the person's name on a chip;
 * the chip opens their card beside the chat. Text without mentions comes
 * back as it was.
 */
export function MentionText({ text, space, className }: { text: string; space: string; className?: string }) {
  const openPerson = useNav((s) => s.openPerson);
  const parts = splitMentions(text);
  if (parts.length === 1 && "text" in parts[0]!) return <>{text}</>;
  return (
    <>
      {parts.map((p, i) =>
        "text" in p ? (
          p.text
        ) : (
          <button
            key={i}
            type="button"
            data-slot="mention"
            data-person={p.mention.id}
            onClick={() => openPerson(space, p.mention.id)}
            aria-label={`Show ${p.mention.name}`}
            className={cn("rounded-sm bg-current/10 px-1 font-medium underline-offset-2 [box-decoration-break:clone] hover:bg-current/20 focus-visible:underline", className)}
          >
            @{p.mention.name}
          </button>
        ),
      )}
    </>
  );
}
