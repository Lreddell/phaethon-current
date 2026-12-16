/**
 * Whisper's initial prompt: a few clean sentences naming where the audio was
 * recorded, then the end of what was already transcribed. Whisper spells the
 * names it was shown and copies the prompt's punctuated style. It reads at
 * most 224 tokens; 600 characters stays well inside that.
 */
export const PROMPT_CHARS = 600;
const NAME_CHARS = 80;

export type SpeechContext = { space?: string; folder?: string; course?: boolean; title?: string };

function clean(value: string | undefined, limit = NAME_CHARS): string {
  if (!value) return "";
  const text = value.replace(/[\p{Cc}\p{Cf}[\]{}<>"“”*_#|\\]+/gu, " ").replace(/\s+/g, " ").trim();
  return text.length > limit ? text.slice(0, limit).replace(/\s+\S*$/, "") : text;
}
const sentence = (text: string) => (/[.?!]$/.test(text) ? text : `${text}.`);

/**
 * The part of the prompt that names the recording's space, folder and title: English sentences when
 * the speech is English or detected, only the names (each its own sentence) when another language was chosen.
 */
export function contextSentences({ space, folder, course, title }: SpeechContext, dictation: boolean, english = true): string {
  const where = clean(space);
  const group = clean(folder);
  const name = clean(title);
  if (!english) return [where, group, name].filter(Boolean).map(sentence).join(" ");
  const parts: string[] = [];
  if (where || group) {
    const place = [where && `in ${where}`, group && (course ? `for the course ${group}` : `in the folder ${group}`)].filter(Boolean).join(", ");
    parts.push(sentence(`${dictation ? "A message written" : "A recording made"} ${place}`));
  }
  if (name) parts.push(sentence(`Title: ${name}`));
  return parts.join(" ");
}

/** The context sentences, then as much of the previous text's end as fits, starting at a word. */
export function speechPrompt(head: string, previous = ""): string | undefined {
  const room = PROMPT_CHARS - head.length - (head ? 1 : 0);
  let tail = clean(previous, Number.MAX_SAFE_INTEGER);
  if (room <= 0) tail = "";
  else if (tail.length > room) {
    tail = tail.slice(tail.length - room);
    const sentenceStart = tail.search(/[.?!]\s+\p{Lu}/u);
    tail = sentenceStart >= 0 && sentenceStart < room / 2 ? tail.slice(sentenceStart + 1) : tail.replace(/^\S*\s+/, "");
    tail = tail.trim();
  }
  const prompt = [head, tail].filter(Boolean).join(" ").slice(0, PROMPT_CHARS);
  return prompt || undefined;
}

const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** On silence Whisper can read its prompt back. Drop a result that is only text from the prompt. */
export function echoesPrompt(text: string, prompt: string | undefined): boolean {
  const said = words(text);
  return !!prompt && said.split(" ").length >= 3 && words(prompt).includes(said);
}
