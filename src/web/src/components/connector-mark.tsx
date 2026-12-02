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

const logos = new Map([
  ["atlassian", atlassian], ["canva", canva], ["eventbrite", eventbrite], ["figma", figma],
  ["github", github], ["gmail", gmail], ["google gmail", gmail], ["google calendar", googleCalendar],
  ["google docs", googleDocs], ["google drive", googleDrive], ["google sheets", googleSheets],
  ["google slides", googleSlides], ["microsoft 365", microsoft365], ["microsoft office", microsoft365],
  ["microsoft teams", teams], ["teams", teams], ["notion", notion], ["outlook", outlook],
  ["microsoft outlook", outlook], ["slack", slack], ["zoom", zoom],
]);

export function ConnectorMark({ name }: { name: string }) {
  const key = name.trim().toLowerCase();
  if (key === "canvas" || key === "personal canvas") return <LmsMark kind="canvas" />;
  if (key === "chatgpt space") return <ProviderIcon id="openai" />;
  if (key === "claude docs") return <ProviderIcon id="claude" />;
  const logo = logos.get(key);
  return logo
    ? <img src={logo} alt="" draggable={false} className={cn("size-4 shrink-0 object-contain", key === "github" && "dark:invert")} data-connector-mark={key} />
    : <Icon icon={icons.server} className="size-4 shrink-0 text-muted-foreground" />;
}
