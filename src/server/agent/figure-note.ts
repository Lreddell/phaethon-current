import type { Block, Message } from "../core/thread.ts";
import { figureReportNote } from "./figure-report.ts";

/**
 * A note sent with a message that asks for a picture, telling the model to
 * draw it as an interactive figure (prompts/60-rich-output.md).
 *
 * The system prompt already says so, and in a new conversation that is
 * enough. In one that has drawn with TikZ before, a smaller model copies its
 * own earlier replies whatever the instructions above them say: on a
 * conversation with three TikZ replies, Claude Haiku drew TikZ again under the
 * prompt alone and an interactive figure with this note; Sonnet switched
 * either way. The note says it outright, so whether it applies is decided here.
 *
 * The note goes to the model with the message and is never saved or shown.
 */
export const FIGURE_NOTE =
  "(Phaethon: this asks for a picture. Draw it as an ```interactive figure with `viz` (`viz.scene3d` for 3D, `viz.plot2d` for 2D), which the user can turn and drag, even though earlier replies here used TikZ. TikZ is only for a figure inside a LaTeX document, a picture with nothing to move, or when they ask for TikZ or for print.)";

/**
 * Words that ask to see something drawn. Kept to the ones that rarely mean anything else: "show me" and
 * "looks like" ask for far more than pictures, and a proof is sketched and a conclusion drawn without one.
 */
const ASKS = /\b(visuali[sz]\w*|animat\w*|interactive|3-?d|(plot|graph|draw|sketch)(s|ted|ting|ed|ing|n)?(?! (a |an |the )?(proof|conclusion|twist|theory|algorithm|search|traversal|database))|(a|the) picture of)\b/i;
/** After a TikZ picture: words that ask for it again or say what was wrong with it. */
const AGAIN = /\b(render\w*|redo|redraw|again|better|label\w*|overlap\w*|ugly|bad|badly|mess|messy|unreadable|fix|clearer|(can'?t|cannot|hard to) (see|read|tell))\b/i;
/** What stays a still picture or a document: the user named it, so it is theirs to choose. */
const STILL = /\b(tikz|latex|pdf|print\w*|mermaid|flow ?chart|handout|worksheet|study guide|cheat ?sheet)\b/i;
const DREW_TIKZ = /```tikz\b/;

/** The note for a message, or null. `previousReply` is the reply the message answers. */
export function figureNote(text: string, previousReply = ""): string | null {
  if (!text.trim() || STILL.test(text)) return null;
  if (ASKS.test(text)) return FIGURE_NOTE;
  // "that is badly rendered" names no picture, but it answers one.
  if (DREW_TIKZ.test(previousReply) && text.length < 300 && AGAIN.test(text)) return FIGURE_NOTE;
  return null;
}

const textOf = (m: Message) =>
  m.content
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => String(b.text))
    .join("\n");

/**
 * Everything about figures that goes with a message in `space`: how the figures of the reply it answers ran
 * (figure-report.ts), then the note to draw this one as an interactive figure, if either applies.
 */
export function figureNotes(space: string, text: string, previousReply = ""): string | null {
  const notes = [figureReportNote(space, previousReply), figureNote(text, previousReply)].filter(Boolean);
  return notes.length ? notes.join("\n\n") : null;
}

/**
 * The notes for the message a turn is about to answer: the conversation's last message, when the user wrote
 * it. Read once, before the turn's first step; an answer to a question card or a continued reply has none.
 */
export function figureNoteFor(msgs: Message[], space: string): string | null {
  const last = msgs.at(-1);
  if (!last || last.role !== "user") return null;
  const text = textOf(last);
  if (!text.trim()) return null;
  let previous = "";
  for (let j = msgs.length - 2; j >= 0 && !previous; j--) if (msgs[j]!.role === "assistant") previous = textOf(msgs[j]!);
  return figureNotes(space, text, previous);
}

/** `wire` with the note after the text of the newest message the user wrote; the same array when there is no note. */
export function withFigureNote<T extends { role: string; content: Block[] }>(wire: T[], note: string | null): T[] {
  if (!note) return wire;
  for (let i = wire.length - 1; i >= 0; i--) {
    const m = wire[i]!;
    if (m.role !== "user") continue;
    let at = -1;
    m.content.forEach((b, k) => {
      if (b.type === "text" && typeof b.text === "string" && b.text.trim()) at = k;
    });
    if (at < 0) continue;
    const content = m.content.map((b, k) => (k === at ? { ...b, text: `${String(b.text)}\n\n${note}` } : b));
    return [...wire.slice(0, i), { ...m, content }, ...wire.slice(i + 1)];
  }
  return wire;
}
