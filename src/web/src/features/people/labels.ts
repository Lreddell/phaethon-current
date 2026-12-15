import type { IconData } from "@/components/icon";
import { icons } from "@/components/icons";
import type { Interaction, Person } from "@/features/life/api";

/** How each kind of interaction is marked, in Settings › People and a person's panel. */
export const CHANNEL: Record<Interaction["channel"], { icon: IconData; label: string }> = {
  email: { icon: icons.mail, label: "Email" },
  chat: { icon: icons.chat, label: "Chat" },
  meeting: { icon: icons.event, label: "Meeting" },
  call: { icon: icons.message, label: "Call" },
  message: { icon: icons.message, label: "Message" },
  other: { icon: icons.time, label: "Other" },
};

/** "lab partner · TA, Luddy": how they're known, and where they work. */
export const subtitle = (p: Pick<Person, "relation" | "org" | "title">) => [p.relation, p.title && p.org ? `${p.title}, ${p.org}` : (p.org ?? p.title)].filter(Boolean).join(" · ");

/** Whether `space` may see the person. */
export const seenIn = (p: Pick<Person, "spaces">, space: string) => p.spaces.includes("*") || p.spaces.includes(space);
