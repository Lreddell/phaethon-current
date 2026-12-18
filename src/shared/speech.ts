export const SPEECH_SAMPLE_RATE = 16_000;
// Bound a single IPC payload. Continuous sessions send successive segments.
const MAX_SEGMENT_SECONDS = 60;
export const SPEECH_WAV_BYTES = 44 + SPEECH_SAMPLE_RATE * MAX_SEGMENT_SECONDS * 2;

export const SPEECH_LANGUAGES = [
  ["auto", "Detect automatically"], ["en", "English"], ["es", "Spanish"], ["fr", "French"],
  ["de", "German"], ["it", "Italian"], ["pt", "Portuguese"], ["ja", "Japanese"],
  ["zh", "Chinese"], ["ko", "Korean"], ["ar", "Arabic"], ["hi", "Hindi"],
] as const;
export type SpeechLanguage = (typeof SPEECH_LANGUAGES)[number][0];
export const isSpeechLanguage = (value: unknown): value is SpeechLanguage => SPEECH_LANGUAGES.some(([id]) => id === value);

/** The models a user can choose, best last. A missing choice means Standard. */
export const SPEECH_MODEL_CHOICES = [["fast", "Fast"], ["standard", "Standard"], ["best", "Best"]] as const;
export type SpeechModelChoice = (typeof SPEECH_MODEL_CHOICES)[number][0];
export const isSpeechModelChoice = (value: unknown): value is SpeechModelChoice => SPEECH_MODEL_CHOICES.some(([id]) => id === value);

export type SpeechStatus = {
  desktop: boolean;
  canPrepare: boolean;
  /** The chosen model: its name, download size and whether it is on this device and verified. */
  choice: SpeechModelChoice;
  model: string;
  modelBytes: number;
  modelInstalled: boolean;
  /** Download size of each choice, for the picker. */
  choiceBytes: Record<SpeechModelChoice, number>;
  /** The model behind each choice, by name: "Whisper Large v3 Turbo". */
  choiceNames: Record<SpeechModelChoice, string>;
  /** Another verified model that transcribes until the chosen one is downloaded. */
  fallback?: { name: string; older: boolean };
  /** Any speech model file is on this device. */
  downloaded: boolean;
  language: SpeechLanguage;
  ready: boolean;
  reason?: string;
};
