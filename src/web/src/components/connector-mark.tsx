import atlassian from "@/assets/connectors/atlassian.svg";
import canva from "@/assets/connectors/canva.svg";
import eventbrite from "@/assets/connectors/eventbrite.svg";
import figma from "@/assets/connectors/figma.svg";
import github from "@/assets/connectors/github.svg";
import googleCalendar from "@/assets/connectors/google-calendar.svg";
import googleDocs from "@/assets/connectors/google-docs.svg";
import googleDrive from "@/assets/connectors/google-drive.svg";
import googleSheets from "@/assets/connectors/google-sheets.svg";
import googleSlides from "@/assets/connectors/google-slides.svg";
import microsoft365 from "@/assets/connectors/microsoft-365.svg";
import teams from "@/assets/connectors/microsoft-teams.svg";
import notion from "@/assets/connectors/notion.svg";
import slack from "@/assets/connectors/slack.svg";
import zoom from "@/assets/connectors/zoom.svg";
import gmail from "@/assets/mail/gmail.svg";
import outlook from "@/assets/mail/outlook.svg";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { ProviderIcon } from "@/components/provider-icon";
import { LmsMark } from "@/components/site-mark";
import { cn } from "@/lib/utils";

/** Connector logos by app name. Single-colour marks are drawn in `currentColor` (black in an image) and inverted in dark mode, as provider-icon does. */
const MARKS = new Map<string, { src: string; mono?: boolean }>([
  ["atlassian", { src: atlassian }], ["canva", { src: canva }], ["eventbrite", { src: eventbrite }], ["figma", { src: figma }],
  ["github", { src: github, mono: true }], ["gmail", { src: gmail }], ["google gmail", { src: gmail }], ["google calendar", { src: googleCalendar }],
  ["google docs", { src: googleDocs }], ["google drive", { src: googleDrive }], ["google sheets", { src: googleSheets }],
  ["google slides", { src: googleSlides }], ["microsoft 365", { src: microsoft365 }], ["microsoft office", { src: microsoft365 }],
  ["microsoft teams", { src: teams }], ["teams", { src: teams }], ["notion", { src: notion, mono: true }], ["outlook", { src: outlook }],
  ["microsoft outlook", { src: outlook }], ["slack", { src: slack }], ["zoom", { src: zoom }],
]);

export function ConnectorMark({ name }: { name: string }) {
  const key = name.trim().toLowerCase();
  if (key === "canvas" || key === "personal canvas") return <LmsMark kind="canvas" />;
  if (key === "chatgpt space") return <ProviderIcon id="openai" />;
  if (key === "claude docs") return <ProviderIcon id="claude" />;
  const mark = MARKS.get(key);
  return mark
    ? <img src={mark.src} alt="" draggable={false} className={cn("size-4 shrink-0 object-contain", mark.mono && "dark:invert")} data-connector-mark={key} />
    : <Icon icon={icons.server} className="size-4 shrink-0 text-muted-foreground" />;
}
