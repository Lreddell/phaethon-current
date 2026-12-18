import path from "node:path";
import { appGuideCliSection, REASONING_PROMPT, RICH_OUTPUT_PROMPT, tutorModeSection } from "../agent/prompt-sections.ts";
import { NORMAL_MODE_CONTINUATION } from "../agent/tutor.ts";
import type { Block, Message } from "../core/thread.ts";
import { studyPromptForCli } from "../study/prompt.ts";
import { toUi } from "../threads/store.ts";
import { FULL_ACCESS_NOTE } from "./cli.ts";
import { profilesForPrompt } from "../memory/profile.ts";
import { transcriptContext } from "../notebooks/transcripts.ts";
import { memoryPromptSection, type TurnContext } from "../memory/prompt.ts";
import { emailBlockPrompt } from "../mail/block.ts";
import { mailEnabledFor } from "../mail/access.ts";
import { degreePromptSection } from "../degree/tool.ts";
import { courseUpdatesPromptSection } from "../lms/live-tool.ts";

/** Said to a fresh session before a conversation it never saw. */
export const HISTORY_INTRO =
  'This conversation began before this session, so you haven\'t seen it. Here it is so far, as plain text ("Phaethon" is you). Carry on from it.';

const TRANSCRIPT_CAP = 48_000;
const OPENING_CAP = 4_000;

function trimToUtf8BoundaryEnd(buf: Buffer, maxBytes: number): string {
  if (buf.length <= maxBytes) return buf.toString("utf8");
  let start = buf.length - maxBytes;
  // Move forward to a character boundary (skip UTF-8 continuation bytes).
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++;
  return buf.subarray(start).toString("utf8");
}

function trimToUtf8BoundaryStart(buf: Buffer, maxBytes: number): string {
  if (buf.length <= maxBytes) return buf.toString("utf8");
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString("utf8");
}

/**
 * The conversation as plain text: `User:`/`Phaethon:` lines. Short conversations
 * stay completely intact; long multi-turn conversations preserve the opening
 * request plus as many recent turns as fit within ~48 000 bytes so another
 * provider never hits context limits during a handoff.
 */
export function transcript(msgs: Message[]): string {
  const entries = toUi(msgs).map((m) => {
    const who = m.role === "user" ? "User" : "Phaethon";
    const files = m.attachments.length ? ` [attached: ${m.attachments.map((a) => a.name).join(", ")}]` : "";
    return `${who}:${files} ${m.text.trim()}\n\n`;
  });
  const out = entries.join("");
  const bytes = Buffer.from(out, "utf8");
  if (bytes.length <= TRANSCRIPT_CAP) return out;
  if (entries.length >= 3) {
    const openingRaw = entries[0]!;
    const openingBuf = Buffer.from(openingRaw, "utf8");
    const opening =
      openingBuf.length <= OPENING_CAP
        ? openingRaw
        : `${trimToUtf8BoundaryStart(openingBuf, OPENING_CAP).trimEnd()}…\n\n`;
    const gap = "[Earlier turns in the middle of the conversation were left out.]\n\n";
    const budget = TRANSCRIPT_CAP - Buffer.byteLength(opening, "utf8") - Buffer.byteLength(gap, "utf8");
    if (budget > 0) {
      const kept: string[] = [];
      let used = 0;
      for (let i = entries.length - 1; i >= 1; i--) {
        const entry = entries[i]!;
        const len = Buffer.byteLength(entry, "utf8");
        if (used + len <= budget) {
          kept.unshift(entry);
          used += len;
        } else if (kept.length === 0) {
          kept.unshift(trimToUtf8BoundaryEnd(Buffer.from(entry, "utf8"), budget));
          break;
        } else {
          break;
        }
      }
      return `${opening}${gap}${kept.join("")}`;
    }
  }
  return `[The start of the conversation is left out.]\n\n${trimToUtf8BoundaryEnd(bytes, TRANSCRIPT_CAP)}`;
}

/** The latest message and the user's message before it, for picking memories. */
export function cliTurn(prompt: string, msgs: Message[]): TurnContext {
  const prev = [...toUi(msgs)].reverse().find((m) => m.role === "user" && m.text.trim());
  return { text: prompt, ...(prev ? { recent: prev.text } : {}) };
}

/** What the CLI is asked: the new message, after the conversation so far when the session starts fresh on one that has messages. */
export function cliPrompt(ask: string, msgs: Message[], fresh: boolean): string {
  if (!fresh || toUi(msgs).length === 0) return ask;
  return `${HISTORY_INTRO}\n\n<conversation>\n${transcript(msgs)}</conversation>\n\nThe user's new message:\n\n${ask}`;
}

function attachmentPaths(attachments: Block[]): string[] {
  return attachments.map((a) => a.path).filter((p): p is string => typeof p === "string");
}

/** The note naming the message's saved files: space-relative, or absolute when the CLI works in an outside project folder. */
export function attachmentNote(attachments: Block[], spaceDir: string, external: boolean): string {
  const paths = attachmentPaths(attachments);
  if (!paths.length) return "";
  if (external) {
    return `\n\nThe user attached these files in the managed Phaethon space context, not the project folder:\n${paths.map((p) => `- ${path.join(spaceDir, p)}`).join("\n")}`;
  }
  return `\n\nThe user attached these files, saved in this folder:\n${paths.map((p) => `- ${p}`).join("\n")}`;
}

/**
 * The text added to the CLI's own system prompt: how to reason and explain,
 * how replies are shown, the app guide, study (course scope, study files and
 * exam dates, the study-chat block), the tutor mode (in that order), then the
 * workspace block for an outside project folder and the full-access note in
 * front.
 */
/** The heading the no-tutor-mode note goes under for a coding agent. */
export const NORMAL_MODE_HEADING = "# Teaching mode";

const CLI_WEB_NOTE =
  "# Web lookup\n\nWhen external network access is restricted or you need live public information (campus policies, parking, hours, documentation), use Phaethon's read-only `web_search` and `web_fetch` tools, follow relevant links across pages when needed, and cite the exact URLs you read.";

/**
 * A coding agent arrives with its own tools and its own habits, and reaches for those first. This says what
 * Phaethon's tools are for and that the rest of the prompt names them without the prefix its harness adds.
 */
const CLI_TOOLS_NOTE =
  "# Phaethon's tools\n\nBesides your own file and shell tools you have Phaethon's tools. Your harness may list them with a prefix (`mcp__phaethon__check`) or under a `phaethon` server; this prompt uses the short names (`check`), and they are the same tools. They are the only way anything reaches Phaethon's own screens and records: what it remembers about the user, their people, mail, schedules and course updates, and in a study conversation the study plan, the record of what the student has and hasn't got, and questions the student answers on a card.\n\nWhen this prompt tells you to use one of these tools, call it. Writing the same thing in your reply is not a substitute: a question typed as text is not a card the user can answer and is never graded or recorded, a plan typed as a list is not tracked, and something you say you'll remember is forgotten. Don't use your own question, to-do or planning tools for these jobs; the user never sees those.";

/**
 * Where the folders a CLI may read besides its working folder are on disk.
 * Courses and other spaces' grants are named `courses/<folder>` or
 * `<space>/<path>` everywhere else in the prompt, but they sit outside the
 * working folder, so a CLI that reads `courses/…` relative to it finds
 * nothing and goes looking with `ls`.
 */
export function foldersSection(workingDir: string, folders: { label: string; path: string }[]): string | null {
  if (!folders.length) return null;
  const list = folders.map((f) => `- \`${f.label}/\` is ${JSON.stringify(f.path)}`).join("\n");
  return `# Where files are\n\nYour working folder is ${JSON.stringify(workingDir)}. These folders are not inside it, so a relative path such as \`${folders[0]!.label}/…\` won't open there. Read and list them by their absolute paths:\n${list}\n\nDon't look for them with ls or pwd. When you cite or name one of their files to the user, use the short name on the left (\`${folders[0]!.label}/<file>\`), never the absolute path.`;
}

export function systemText(o: { thread?: string; space: string; spaceDir: string; workingDir: string; fullAccess: boolean; turn?: TurnContext; folders?: { label: string; path: string }[] }): string {
  const parts = [REASONING_PROMPT, RICH_OUTPUT_PROMPT, CLI_TOOLS_NOTE, CLI_WEB_NOTE, appGuideCliSection()];
  const where = foldersSection(o.workingDir, o.folders ?? []);
  if (where) parts.push(where);
  // Live course updates: Phaethon's `course_updates` tool, where this space sees a course's announcements or due dates.
  try {
    const live = courseUpdatesPromptSection(o.space);
    if (live) parts.push(live);
  } catch {
    // the course folders still answer
  }
  // The degree audit: Phaethon's `degree_progress` tool, where the person let this space see it.
  try {
    const degree = degreePromptSection(o.space);
    if (degree) parts.push(degree);
  } catch {
    // the turn goes on without it
  }
  // Who the user is, and only the memories this message touches (the CLI has no memory tools; the daily review keeps memory current).
  for (const f of [() => transcriptContext(o.space, o.thread), () => profilesForPrompt(o.space), () => memoryPromptSection(o.space, o.turn, { cli: true }), () => (mailEnabledFor(o.space) ? undefined : emailBlockPrompt(o.space))]) {
    try {
      const t = f();
      if (t) parts.push(t);
    } catch {
      // memory is a nicety for a CLI turn
    }
  }
  const study = studyPromptForCli(o.space);
  if (study) parts.push(study);
  const tutor = tutorModeSection(o.space);
  if (tutor) parts.push(tutor);
  // Said from the first turn, not only once there is history: a coding agent keeps the instructions its session
  // began with, so a section that appeared on the second turn would have to be sent to every conversation then
  // (prompt-updates.ts). Under its own heading it takes the tutor mode's place when one is switched off.
  else parts.push(`${NORMAL_MODE_HEADING}\n\n${NORMAL_MODE_CONTINUATION}`);
  let mode = parts.join("\n\n");
  if (o.workingDir !== o.spaceDir) {
    mode = `# Workspace\n\nProject working folder: ${JSON.stringify(o.workingDir)}\nPhaethon space context: ${JSON.stringify(o.spaceDir)}\nRelative project paths resolve under the project working folder. Saved message attachments and app-generated study, notes and practice belong to the Phaethon space context; use its absolute path to read or reference them. Keep Phaethon's conversation and internal metadata in that managed context, not in the project.\n\n${mode}`;
  }
  if (o.fullAccess) mode = `${FULL_ACCESS_NOTE}\n\n${mode}`;
  return mode;
}
