/**
 * A deterministic pass over Whisper's text: drop non-speech annotations and
 * the stock phrases it invents on silence; in English, also drop filler words,
 * stutters and immediate repeats. It never adds words.
 */

const NON_SPEECH = "music|applause|laughter|laughs|laughing|silence|inaudible|indistinct|noise|static|coughs?|coughing|sighs?|clapping|beeps?|blank[ _]audio|no audio|foreign language";
const ARTEFACTS = [
  /\[[^\]\n]{0,60}\]/g, // [BLANK_AUDIO], [MUSIC], [ Silence ]
  new RegExp(`\\((?:[^()\\n]{0,30}\\s)?(?:${NON_SPEECH})\\b[^()\\n]{0,30}\\)`, "gi"), // (music), (upbeat music)
  new RegExp(`\\*(?:[^*\\n]{0,30}\\s)?(?:${NON_SPEECH})\\b[^*\\n]{0,30}\\*`, "gi"), // *laughs*
  /[♪♫][^♪♫\n]{0,80}[♪♫]/g,
  /[♪♫]/g,
];
/** What Whisper writes for silence or noise when nothing was said. */
const INVENTED = new Set(["you", "thank you", "thanks for watching", "thank you for watching", "thank you so much for watching"]);

const FILLER = /^(?:u+m+|u+h+|uhm+|er|e+r+m+|h+m+)$/i;
/** Words people do say twice on purpose ("that that", "no no", "five five five"). */
const DOUBLES = new Set([
  "that", "had", "is", "bye", "no", "very", "really", "so", "ha", "yeah", "yes", "well", "now", "go", "come", "knock", "hey", "oh", "wow", "please", "more",
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
]);

type Token = { lead: string; core: string; trail: string };

function token(word: string): Token {
  const match = /^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/su.exec(word)!;
  return { lead: match[1]!, core: match[2]!, trail: match[3]! };
}
const text = (t: Token) => t.lead + t.core + t.trail;
const norm = (t: Token) => t.core.toLowerCase();
/** A full stop, question or exclamation ends a sentence; an ellipsis is only a pause. */
const endsSentence = (t: Token) => /[.?!]["'”’)\]]*$/.test(t.trail) && !/(?:\.\.\.|…)["'”’)\]]*$/.test(t.trail);
const capitalise = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const isUpper = (word: string) => word.charAt(0) !== word.charAt(0).toLowerCase();

function dropFillers(tokens: Token[]): Token[] {
  const out: Token[] = [];
  let capitaliseNext = false;
  let trailing = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const prev = out.at(-1);
    const atStart = !prev || endsSentence(prev);
    const next = tokens[i + 1];
    const fragment = /^[-–—]+$/.test(t.trail) && t.core && next?.core.toLowerCase().startsWith(t.core.toLowerCase());
    if (FILLER.test(t.core) || fragment) {
      if (prev && !atStart) {
        // "it, um." → "it."; "was, um, thinking" and "to... uh, talk" lose the pause marks.
        if (endsSentence(t)) prev.trail = prev.trail.replace(/[,;:….\s]+$/, "") + t.trail.replace(/^[^.?!]*/, "");
        else if (t.trail.includes(",") || /(?:\.\.\.|…)$/.test(prev.trail)) prev.trail = prev.trail.replace(/(?:,|…|\.\.\.)+$/, "");
      }
      if (atStart && isUpper(t.core)) capitaliseNext = true;
      trailing = true;
      continue;
    }
    if (capitaliseNext) t.core = capitalise(t.core);
    capitaliseNext = false;
    trailing = false;
    out.push(t);
  }
  const last = out.at(-1);
  if (trailing && last) last.trail = last.trail.replace(/[,;:]+$/, "");
  return out;
}

/** "I I think", "the the", "I think I think" → keep the last copy. */
function dropRepeats(tokens: Token[]): Token[] {
  const out = tokens.slice();
  for (let changed = true; changed;) {
    changed = false;
    for (let n = 3; n >= 1 && !changed; n--) {
      for (let i = 0; i + 2 * n <= out.length; i++) {
        const first = out.slice(i, i + n);
        const second = out.slice(i + n, i + 2 * n);
        if (first.some((t, k) => !norm(t) || norm(t) !== norm(second[k]!) || endsSentence(t))) continue;
        if (n === 1 && (DOUBLES.has(norm(first[0]!)) || /^\p{N}+$/u.test(first[0]!.core))) continue;
        const head = second[0]!;
        if (isUpper(first[0]!.core)) head.core = capitalise(head.core);
        head.lead = first[0]!.lead || head.lead;
        out.splice(i, n);
        changed = true;
        break;
      }
    }
  }
  return out;
}

export function cleanTranscript(raw: string, { english }: { english: boolean }): string {
  let value = raw;
  for (const pattern of ARTEFACTS) value = value.replace(pattern, " ");
  value = value.replace(/\s+/g, " ").trim();
  if (english && value) value = dropRepeats(dropFillers(value.split(" ").map(token))).map(text).join(" ");
  const words = value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return !words || INVENTED.has(words) ? "" : value;
}

// Distinctly English words only: "um", "so", "was", "in", "on", "a", "i" and "do" are also German, Dutch, French, Italian or Portuguese.
const ENGLISH = new Set(["the", "and", "to", "of", "you", "that", "it", "we", "this", "what", "for", "are", "with", "have", "not", "can", "they", "be",
  "i'm", "it's", "don't", "uh", "uhm", "erm", "there", "just", "like", "think", "going", "about", "would", "should", "because"]);
/** For "detect automatically": enough common English words to treat the text as English. */
export function looksEnglish(value: string): boolean {
  const words = value.toLowerCase().replace(/[’]/g, "'").match(/[\p{L}']+/gu) ?? [];
  if (!words.length || words.filter((word) => /[^a-z']/.test(word)).length > words.length / 10) return false;
  const common = words.filter((word) => ENGLISH.has(word)).length;
  return common >= Math.min(2, words.length) && common / words.length >= 0.15;
}
