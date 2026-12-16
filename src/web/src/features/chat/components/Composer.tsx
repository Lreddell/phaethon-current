import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SpaceView } from "@/app/api";
import { useViewActive } from "@/app/Header";
import { useFiling } from "@/features/record/folders";
import { DRAFT, chatKey, useNav, useOpenThread } from "@/app/store";
import { ConnectionLost, FieldError } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { toast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { FileIcon, kindOfName } from "@/features/viewer/FileIcon";
import { clearDictation, useRecording } from "@/features/record/session";
import { SpeechInput } from "@/features/speech/SpeechInput";
import { MiddleTruncate } from "@/components/ui/middle-truncate";
import { Menu, MenuGroup, MenuGroupLabel, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuRadioItemIndicator, MenuTrigger } from "@/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { useCoreStatus } from "@/hooks/use-core-status";
import { errorText } from "@/lib/core";
import { cn } from "@/lib/utils";
import { tutorModeSet, tutorModesList, type ModelPick, type TutorMode, type Upload } from "../api";
import { groupIdOf, targetForGroup, useCatalog } from "../catalog";
import { admit, attachmentKind, formatBytes, MAX_FILES, mediaTypeOf, toBase64 } from "../lib/attachments";
import type { Attachment } from "../lib/timeline";
import { useChats, useSpaceChat } from "../store";
import { mentionText, rankCommands, rankFiles, rankPeople, replaceTrigger, triggerAt } from "../lib/composer-menu";
import { listPeople } from "@/features/life/api";
import { subtitle } from "@/features/people/labels";
import { decodeMentions, encodeMentions, MENTION_EVENT, type MentionDetail, type Mentioned, stillMentioned } from "@/features/people/mentions";
import { useQuery } from "@/lib/query";
import { switchTarget, usageWarning, warningKey, warningLine } from "../lib/usage-warning";
import { usePlanUsage } from "../usage";
import { ATTACH_EVENT, FILL_EVENT, type FillDetail } from "./ChatActions";
import { ComposerMenu, type MenuItem, useSpaceFiles } from "./ComposerMenu";
import { EffortPicker, ModelPicker, OPEN_MODEL_PICKER } from "./ModelPicker";
import { type SwitchAction, UsageAsk, UsageNotice } from "./UsageNotice";

type Pending = { id: string; file: File; previewUrl?: string };
export type EditTarget = { index: number; text: string; attachments: Attachment[] };

const drafts = new Map<string, string>();

/** Whether the element takes typed text itself. */
const editsText = (el: Element | null): boolean => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || !!(el as HTMLElement | null)?.isContentEditable;

/** Files picked but not sent yet, per conversation (`draftKey`), kept while another conversation is shown. */
const stashes = new Map<string, { files: File[]; kept: Attachment[] }>();
/** What was in the composer before a queued message was opened in it, per conversation; it comes back when the edit ends. */
const queueStash = new Map<string, { text: string; files: File[]; mentioned: Mentioned[] }>();
/** Who each `@Name` in a conversation's unsent message means, picked from the menu (features/people/mentions.ts). */
const mentionStash = new Map<string, Mentioned[]>();
const pending = (file: File): Pending => ({ id: `${file.name}-${file.size}-${Math.random()}`, file, previewUrl: file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined });

const TUTOR: { id: TutorMode; label: string; hint?: string }[] = [
  { id: "normal", label: "Normal" },
  { id: "quiz", label: "Quiz me" },
  { id: "explain", label: "Explain it back", hint: "You teach it, it corrects you" },
  { id: "socratic", label: "Socratic", hint: "Leads with questions, never the answer" },
  { id: "cram", label: "Exam cram", hint: "Fast review of what’s on the exam" },
];

/** Usage warnings the person hid, and those they chose to send past, until the window starts over (lib/usage-warning.ts › warningKey). */
const hiddenWarnings = new Set<string>();
const sentAnyway = new Set<string>();

const tutorModesCache = new Map<string, TutorMode>();
const tutorModeListeners = new Set<() => void>();

function notifyTutorModes(): void {
  for (const listener of tutorModeListeners) listener();
}

/** The space's teaching mode, shared by the picker and the `/quiz`-style commands across every open tab. */
function useTutorMode(space: string) {
  const [, setTick] = useState(0);
  const mode = tutorModesCache.get(space) ?? "normal";

  useEffect(() => {
    const bump = () => setTick((n) => n + 1);
    tutorModeListeners.add(bump);
    void tutorModesList().then(
      (all) => {
        const next = all[space] ?? "normal";
        if (tutorModesCache.get(space) !== next) {
          tutorModesCache.set(space, next);
          notifyTutorModes();
        }
      },
      () => {},
    );
    return () => {
      tutorModeListeners.delete(bump);
    };
  }, [space]);

  const setMode = (next: TutorMode, announce = false) => {
    const prev = tutorModesCache.get(space) ?? "normal";
    tutorModesCache.set(space, next);
    notifyTutorModes();
    tutorModeSet(space, next).then(
      () => announce && toast.success(`Teaching mode: ${TUTOR.find((t) => t.id === next)?.label ?? next}`),
      (e) => {
        tutorModesCache.set(space, prev);
        notifyTutorModes();
        toast.error("Couldn’t change the teaching mode", errorText(e));
      },
    );
  };
  return { mode, setMode };
}

function TutorPicker({ mode, setMode, disabled }: { mode: TutorMode; setMode: (m: TutorMode) => void; disabled: boolean }) {
  const current = TUTOR.find((t) => t.id === mode) ?? TUTOR[0]!;
  const on = mode !== "normal";
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              disabled={disabled}
              aria-label={`Teaching mode: ${current.label}`}
              render={on ? <Button variant="ghost" size="xs" className="text-primary hover:text-primary" /> : <Button variant="ghost-muted" size="icon-xs" />}
            />
          }
        >
          <Icon icon={icons.teacher} />
          {on ? <span>{current.label}</span> : null}
        </TooltipTrigger>
        <TooltipPopup>{on ? current.label : "Teaching mode"}</TooltipPopup>
      </Tooltip>
      <MenuPopup side="top" align="start" className="w-60">
        <MenuGroup>
          <MenuGroupLabel>Teaching mode</MenuGroupLabel>
          <MenuRadioGroup value={mode} onValueChange={(v) => setMode(v as TutorMode)}>
            {TUTOR.map((t) => (
              <MenuRadioItem key={t.id} value={t.id} className="py-1.5">
                <span className="flex items-start gap-2">
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="text-sm">{t.label}</span>
                    {t.hint ? <span className="truncate text-muted-foreground text-xs">{t.hint}</span> : null}
                  </span>
                  <MenuRadioItemIndicator className="mt-1" />
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}

const INLINE_TEXT_LIMIT = 1024 * 1024;

/** A file waiting to be sent, as a pill (ref 8a83: "image.png ×"): thumbnail or kind glyph, name, size, remove. */
function PendingChip({ p, onRemove }: { p: Pending; onRemove: () => void }) {
  const kind = kindOfName(p.file.name);
  const media = mediaTypeOf(p.file);
  const attKind = attachmentKind(p.file);
  const detail =
    media === "application/zip"
      ? " · Includes a limited preview of readable text"
      : attKind === "file" || (attKind === "text" && p.file.size > INLINE_TEXT_LIMIT)
        ? " · Saved in this space as a file reference"
        : "";
  return (
    <motion.div
      layout="position"
      initial={{ opacity: 0, scale: 0.9 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.9 }}
      transition={{ type: "spring", stiffness: 480, damping: 36 }}
      className="group/chip flex h-8 max-w-56 items-center gap-2 rounded-full border bg-card pr-1 pl-1.5 text-sm"
      title={`${p.file.name} · ${formatBytes(p.file.size)}${detail}`}
    >
      {p.previewUrl ? (
        <img src={p.previewUrl} alt="" className="size-5 shrink-0 rounded-full object-cover" />
      ) : (
        <FileIcon kind={kind} className={cn("ml-0.5", kind === "pdf" ? "text-destructive" : kind === "spreadsheet" ? "text-success" : kind === "image" ? "text-primary" : "text-muted-foreground")} />
      )}
      <MiddleTruncate value={p.file.name} className="min-w-0" />
      <span className="shrink-0 type-meta">{formatBytes(p.file.size)}</span>
      <button type="button" aria-label={`Remove ${p.file.name}`} onClick={onRemove} className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
        <Icon icon={icons.close} className="size-3.5" />
      </button>
    </motion.div>
  );
}

export function Composer({
  space,
  draftKey = space.id,
  edit,
  onEditDone,
  hero = false,
  dataControls,
  limitShown = false,
}: {
  space: SpaceView;
  draftKey?: string;
  edit: EditTarget | null;
  onEditDone: () => void;
  hero?: boolean;
  dataControls?: ReactNode;
  /** A limit card sits over the composer and already says the plan ran out. */
  limitShown?: boolean;
}) {
  const chat = useSpaceChat(space.id);
  const chats = useChats.getState;
  const status = useCoreStatus();
  const groups = useCatalog((s) => s.groups);
  const openSettings = useNav((s) => s.openSettings);
  const openThread = useOpenThread(space.id);
  const [text, setTextState] = useState(() => drafts.get(draftKey) ?? "");
  const textRef = useRef(text);
  textRef.current = text;
  const setText = useCallback((next: string) => {
    textRef.current = next;
    setTextState(next);
  }, []);
  const [files, setFiles] = useState<Pending[]>(() => stashes.get(draftKey)?.files.map(pending) ?? []);
  const [kept, setKept] = useState<Attachment[]>(() => stashes.get(draftKey)?.kept ?? []);
  const [mentioned, setMentioned] = useState<Mentioned[]>(() => mentionStash.get(draftKey) ?? []);
  // While a reply is being written, a new message is queued (lib/queue.ts); a queued one can be opened here to edit.
  const convKey = chatKey(space.id, openThread);
  const queue = useChats((s) => s.queues[convKey]);
  const queueEditing = queue?.editing ?? null;
  // Coming back to a conversation with an edit under way keeps what was typed rather than starting the edit over.
  const restored = useRef(drafts.has(draftKey) || stashes.has(draftKey));
  const [problem, setProblem] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const tutor = useTutorMode(space.id);
  const newChat = useNav((s) => s.newChat);

  // `@` and `/` autocomplete: the trigger under the caret, unless Esc dismissed that one.
  const [caret, setCaret] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const found = triggerAt(text, caret);
  const trigger = found && found.start !== dismissed ? found : null;
  const spaceFiles = useSpaceFiles(space.id, trigger?.kind === "mention");
  const people = useQuery(trigger?.kind === "mention" ? ["people:in", space.id] : null, () => listPeople(space.id));
  const personItems: MenuItem[] =
    trigger?.kind === "mention" ? rankPeople(people.data ?? [], trigger.query).map((p) => ({ id: `p:${p.id}`, kind: "person", person: { id: p.id, name: p.name, detail: subtitle(p) } })) : [];
  const items: MenuItem[] =
    trigger?.kind === "mention"
      ? [...personItems, ...rankFiles(spaceFiles.files, trigger.query, personItems.length ? 6 : 8).map((f): MenuItem => ({ id: `f:${f.path}`, kind: "file", path: f.path }))]
      : trigger?.kind === "command"
        ? rankCommands(trigger.query, space.educationEnabled).map((c) => ({ id: `c:${c.id}`, kind: "command", command: c }))
        : [];
  const menuKey = trigger ? `${trigger.kind}:${trigger.start}:${trigger.query}` : "";
  useEffect(() => setActive(0), [menuKey]);
  const syncCaret = (el: HTMLTextAreaElement) => setCaret(el.selectionStart ?? el.value.length);

  // Where the caret goes once new text is in the box: set as it commits, before another key can land
  // (a frame later, keys typed straight after picking from the menu went to the end of the text).
  const caretAfter = useRef<number | null>(null);
  const putText = useCallback(
    (next: string | ((cur: string) => string), at?: number | ((resolved: string) => number)) => {
      const resolved = typeof next === "function" ? next(textRef.current) : next;
      const caretPos = typeof at === "function" ? at(resolved) : (at ?? resolved.length);
      caretAfter.current = caretPos;
      setText(resolved);
      setCaret(caretPos);
    },
    [setText],
  );
  const ask = useFiling((s) => s.ask[space.id]);
  useEffect(() => {
    if (!ask || draftKey !== chatKey(space.id, DRAFT) || useFiling.getState().ask[space.id] !== ask) return;
    useFiling.setState((s) => ({ ask: { ...s.ask, [space.id]: "" } }));
    putText((cur) => [cur.trimEnd(), "Read " + JSON.stringify(ask) + " and summarize the key points, decisions and next steps."].filter(Boolean).join("\n\n"));
  }, [ask, draftKey, space.id, putText]);
  useLayoutEffect(() => {
    const at = caretAfter.current;
    const el = area.current;
    if (at === null || !el) return;
    caretAfter.current = null;
    el.focus();
    el.setSelectionRange(at, at);
  });

  const pickItem = (item: MenuItem) => {
    if (!trigger) return;
    if (item.kind === "person") {
      const r = replaceTrigger(text, trigger, `@${item.person.name}`);
      putText(r.text, r.caret);
      setMentioned((m) => [...m.filter((x) => x.name !== item.person.name), { name: item.person.name, id: item.person.id }]);
      return;
    }
    if (item.kind === "file") {
      const r = replaceTrigger(text, trigger, mentionText(item.path));
      putText(r.text, r.caret);
      return;
    }
    const r = replaceTrigger(text, trigger, "");
    putText(r.text.trimStart() === r.text ? r.text : r.text.replace(/^ /, ""), Math.max(0, r.caret));
    switch (item.command.id) {
      case "quiz":
      case "explain":
      case "socratic":
      case "cram":
      case "normal":
        tutor.setMode(item.command.id, true);
        break;
      case "new":
        void newChat(space.id).catch((e) => toast.error("Couldn’t start a new chat", errorText(e)));
        break;
      case "model":
        window.dispatchEvent(new Event(OPEN_MODEL_PICKER));
        break;
      case "attach":
        picker.current?.click();
        break;
    }
  };

  useEffect(() => {
    drafts.set(draftKey, text);
  }, [draftKey, text]);
  useEffect(() => {
    if (mentioned.length) mentionStash.set(draftKey, mentioned);
    else mentionStash.delete(draftKey);
  }, [draftKey, mentioned]);

  useEffect(() => {
    if (files.length || kept.length) stashes.set(draftKey, { files: files.map((f) => f.file), kept });
    else stashes.delete(draftKey);
  }, [draftKey, files, kept]);

  useEffect(() => {
    const skip = restored.current;
    restored.current = false;
    if (!edit || skip) return;
    const sent = decodeMentions(edit.text);
    setText(sent.text);
    setMentioned(sent.mentioned);
    setKept(edit.attachments);
    setFiles([]);
    area.current?.focus();
  }, [edit]);

  // Opening a queued message puts it here and keeps what was being written; closing the edit brings that back.
  useEffect(() => {
    const item = queueEditing ? queue?.items.find((x) => x.id === queueEditing) : undefined;
    if (item && !queueStash.has(draftKey)) {
      queueStash.set(draftKey, { text, files: files.map((f) => f.file), mentioned });
      const queued = decodeMentions(item.text);
      setText(queued.text);
      setMentioned(queued.mentioned);
      setFiles(item.files.map(pending));
      setKept([]);
      setProblem(null);
      requestAnimationFrame(() => {
        area.current?.focus();
        area.current?.setSelectionRange(queued.text.length, queued.text.length);
      });
    } else if (!item && queueStash.has(draftKey)) {
      const before = queueStash.get(draftKey)!;
      queueStash.delete(draftKey);
      setText(before.text);
      setFiles(before.files.map(pending));
      setMentioned(before.mentioned);
    }
  }, [queueEditing, draftKey]);
  const cancelQueueEdit = () => chats().editQueued(space.id, null, openThread);

  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 224)}px`;
  }, [text]);

  useEffect(() => {
    const open = () => picker.current?.click();
    window.addEventListener(ATTACH_EVENT, open);
    return () => window.removeEventListener(ATTACH_EVENT, open);
  }, []);

  // A welcome starter card puts its words here, caret at the end, ready to finish the sentence.
  useEffect(() => {
    const fill = (e: Event) => {
      const d = (e as CustomEvent<FillDetail>).detail;
      if (d?.draftKey !== draftKey) return;
      putText(d.text, d.text.length);
    };
    window.addEventListener(FILL_EVENT, fill);
    return () => window.removeEventListener(FILL_EVENT, fill);
  });

  useEffect(() => () => files.forEach((f) => f.previewUrl && URL.revokeObjectURL(f.previewUrl)), [files]);

  // The message box has focus whenever its chat is the page on screen and
  // nothing else has it, so typing starts straight away; and a key typed
  // anywhere else on the page (not in another field, dialog or menu) lands
  // here too, like a desktop chat app.
  const onScreen = useViewActive();

  // "Mention in chat" on a person's panel: their name goes in where the caret is, as if picked from the `@` menu.
  useEffect(() => {
    if (!onScreen) return;
    const mention = (e: Event) => {
      const d = (e as CustomEvent<MentionDetail>).detail;
      if (d?.space !== space.id) return;
      const cur = textRef.current;
      const at = Math.min(area.current?.selectionStart ?? cur.length, cur.length);
      const before = cur.slice(0, at);
      const insert = `${before && !/\s$/.test(before) ? " " : ""}@${d.name} `;
      putText(before + insert + cur.slice(at), at + insert.length);
      setMentioned((m) => [...m.filter((x) => x.name !== d.name), { name: d.name, id: d.id }]);
    };
    window.addEventListener(MENTION_EVENT, mention);
    return () => window.removeEventListener(MENTION_EVENT, mention);
  });
  useEffect(() => {
    if (!onScreen) return;
    const el = area.current;
    const a = document.activeElement;
    if (el && (!a || a === document.body)) el.focus({ preventScroll: true });
  }, [onScreen, draftKey]);
  useEffect(() => {
    if (!onScreen) return;
    const onKey = (e: KeyboardEvent) => {
      const el = area.current;
      if (!el || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return;
      const a = document.activeElement;
      if (a === el || editsText(a)) return;
      if (e.key === " " && a && a !== document.body) return; // Space presses the focused button.
      if (document.querySelector("[role=dialog], [role=menu], [role=listbox]")) return;
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onScreen]);

  const add = useCallback(
    (list: File[]) => {
      const { ok, problems } = admit(list, MAX_FILES - files.length - kept.length);
      if ([...files.map((p) => p.file), ...ok].reduce((total, f) => total + f.size, 0) > 30 * 1024 * 1024) {
        const totalProblem = "Choose fewer files. A message can carry up to 30 MB.";
        setProblem(problems.length ? [...problems, totalProblem].join(" ") : totalProblem);
        return;
      }
      setProblem(problems[0] ?? null);
      setFiles((cur) => [...cur, ...ok.map(pending)]);
    },
    [files, kept.length],
  );

  const pick = chat.pick?.pick;
  const setPick = (p: ModelPick) => void chats().setPick(space.id, p).catch((e) => toast.error("Couldn’t change the model", errorText(e)));
  const group = pick ? groups.find((g) => g.id === groupIdOf(pick)) : undefined;
  const hasReady = groups.some((g) => g.ready);
  const loadModels = useCatalog((s) => s.loadModels);
  // The current model's reasoning levels come from its provider's list, so load that one now.
  useEffect(() => {
    if (group?.ready) void loadModels(group.id);
  }, [group, loadModels]);
  const busy = chat.running;
  const hasContent = text.trim().length > 0 || files.length > 0 || kept.length > 0;
  const speechKey = JSON.stringify([space.id, draftKey, edit?.index, queueEditing]);
  const speechPhase = useRecording((s) => s.dictation === speechKey ? s.phase : "idle");
  const dictating = speechPhase !== "idle";
  const showingWave = speechPhase === "recording" || speechPhase === "paused";
  const canSend = !dictating && status === "open" && hasContent && !(busy && edit);

  // The plan of the coding agent that answers here: a quiet line from 80% of a window, and one question before sending from 95%.
  const windows = usePlanUsage(pick?.backend, busy);
  const warning = pick ? usageWarning(windows, Date.now()) : null;
  const warnKey = warning && pick ? warningKey(pick.backend, warning) : null;
  const warnText = warning ? warningLine(group?.name ?? "This assistant", warning, Date.now()) : "";
  const [asking, setAsking] = useState(false);
  const [, setHiddenTick] = useState(0);
  useEffect(() => setAsking(false), [warnKey]);
  const other = switchTarget(groups, group?.id);
  const switchAction: SwitchAction = other
    ? {
        label: `Switch to ${other.name}`,
        run: () => {
          setPick(other.pick);
          setAsking(false);
          area.current?.focus();
        },
      }
    : { label: "Add another AI", run: () => openSettings("models") };

  const send = async () => {
    if (!canSend) return;
    // Each `@Name` picked from the menu goes as `@[Name](person:id)`, so the agent is told exactly who.
    const outgoing = encodeMentions(text, stillMentioned(text, mentioned));
    if (queueEditing) {
      chats().updateQueued(space.id, queueEditing, { text: outgoing, files: files.map((f) => f.file) }, openThread);
      return;
    }
    if (busy) {
      chats().enqueue(space.id, outgoing, files.map((f) => f.file), openThread);
      drafts.set(draftKey, "");
      stashes.delete(draftKey);
      mentionStash.delete(draftKey);
      setText("");
      setFiles([]);
      setKept([]);
      setMentioned([]);
      setProblem(null);
      return;
    }
    if (warning?.level === "critical" && warnKey && !sentAnyway.has(warnKey) && !asking) {
      setAsking(true);
      return;
    }
    if (warnKey && asking) sentAnyway.add(warnKey);
    setAsking(false);
    // Which conversation this goes to is decided now: reading the files takes a moment, and another conversation may be opened meanwhile.
    const thread = openThread;
    let uploads: Upload[];
    try {
      uploads = await Promise.all(files.map(async (f) => ({ name: f.file.name, mediaType: mediaTypeOf(f.file), data: await toBase64(f.file) })));
    } catch (e) {
      setProblem(`An attachment couldn’t be read: ${errorText(e)}`);
      return;
    }
    const shown: Attachment[] = [...kept, ...files.map((f) => ({ name: f.file.name, mediaType: mediaTypeOf(f.file), previewUrl: f.previewUrl, size: f.file.size }))];
    const prompt = outgoing;
    // The hero composer unmounts as the timeline appears, so clear the draft now, not in an effect.
    drafts.set(draftKey, "");
    stashes.delete(draftKey);
    mentionStash.delete(draftKey);
    clearDictation(speechKey);
    setMentioned([]);
    setText("");
    setFiles([]);
    setKept([]);
    setProblem(null);
    const replaceFrom = edit?.index;
    const keepAttachments = edit ? kept.map((k) => k.path!).filter(Boolean) : undefined;
    onEditDone();
    await chats().send(space.id, { prompt, uploads, shown, replaceFrom, keepAttachments }, thread);
  };

  return (
    <div className={cn("@container/composer mx-auto flex w-full max-w-(--chat-max-width) flex-col gap-1.5", !hero && "px-4 pb-4")}>
      {status === "lost" ? <ConnectionLost /> : null}
      {edit ? (
        <div className="flex items-center gap-2 px-1 text-muted-foreground text-xs">
          <Icon icon={icons.edit} className="size-3.5" />
          <span className="flex-1">Editing a message · the conversation continues from here</span>
          <button
            type="button"
            className="font-medium text-foreground hover:underline"
            onClick={() => {
              clearDictation(speechKey);
              onEditDone();
              setText("");
              setKept([]);
            }}
          >
            Cancel
          </button>
        </div>
      ) : null}
      {queueEditing ? (
        <div className="flex items-center gap-2 px-1 text-muted-foreground text-xs" data-slot="queue-edit-bar">
          <Icon icon={icons.edit} className="size-3.5" />
          <span className="flex-1">Editing a queued message · it still sends in its turn</span>
          <button type="button" className="font-medium text-foreground hover:underline" onClick={cancelQueueEdit}>
            Cancel
          </button>
        </div>
      ) : null}
      {asking && warning ? (
        <UsageAsk
          text={warnText}
          action={switchAction}
          onSend={() => void send()}
          onCancel={() => {
            setAsking(false);
            area.current?.focus();
          }}
        />
      ) : null}
      <div
        className={cn("relative rounded-card border bg-card transition-[border-color,box-shadow] focus-within:border-border-strong", dragging && "border-primary/60 ring-2 ring-primary/15")}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => e.currentTarget.contains(e.relatedTarget as Node) || setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          add([...e.dataTransfer.files]);
        }}
      >
        <AnimatePresence>
          {trigger ? (
            <ComposerMenu key={trigger.kind} trigger={trigger} items={items} active={active} loading={spaceFiles.loading} error={spaceFiles.error} onActive={setActive} onPick={pickItem} />
          ) : null}
        </AnimatePresence>
        {dragging ? (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-card bg-card/90 font-medium text-primary text-sm">
            <Icon icon={icons.attach} className="size-4" />
            Drop to attach
          </div>
        ) : null}
        {files.length || kept.length ? (
          <div className="flex flex-wrap gap-1.5 px-3 pt-3">
            {kept.map((k, i) => (
              <PendingChip key={`k${i}`} p={{ id: `k${i}`, file: new File([], k.name, { type: k.mediaType }) }} onRemove={() => setKept((c) => c.filter((_, j) => j !== i))} />
            ))}
            <AnimatePresence initial={false}>
              {files.map((f) => (
                <PendingChip key={f.id} p={f} onRemove={() => setFiles((c) => c.filter((x) => x.id !== f.id))} />
              ))}
            </AnimatePresence>
          </div>
        ) : null}
        <textarea
          ref={area}
          value={text}
          rows={hero ? 3 : 2}
          aria-label="Message"
          data-slot="composer-input"
          placeholder={edit ? "Edit your message" : queueEditing ? "Edit the queued message" : busy ? "Queue a message for when this reply finishes" : "Ask anything…"}
          onChange={(e) => {
            setText(e.target.value);
            syncCaret(e.target);
            if (dismissed !== null && !triggerAt(e.target.value, e.target.selectionStart ?? 0)) setDismissed(null);
          }}
          onSelect={(e) => syncCaret(e.currentTarget)}
          aria-autocomplete="list"
          onPaste={(e) => {
            const pasted = [...e.clipboardData.files];
            if (pasted.length) {
              e.preventDefault();
              add(pasted);
            }
          }}
          onKeyDown={(e) => {
            if (trigger && !e.nativeEvent.isComposing) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                if (items.length) {
                  e.preventDefault();
                  setActive((i) => (i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length);
                }
                return;
              }
              if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && items[active]) {
                e.preventDefault();
                pickItem(items[active]);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setDismissed(trigger.start);
                return;
              }
            }
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
            // Up in an empty box opens the last queued message, as in T3 Code and most chat apps.
            if (e.key === "ArrowUp" && !text && !files.length && !edit && !queueEditing && queue?.items.length) {
              e.preventDefault();
              chats().editQueued(space.id, queue.items.at(-1)!.id, openThread);
            }
            if (e.key === "Escape" && edit) onEditDone();
            if (e.key === "Escape" && queueEditing) {
              e.preventDefault();
              cancelQueueEdit();
            }
          }}
          className="block max-h-56 w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-base outline-none placeholder:text-placeholder [overflow-wrap:anywhere]"
        />
        <div className="flex items-center gap-1 px-2.5 pb-2.5">
          <Tooltip>
            <TooltipTrigger render={<Button className={showingWave ? "hidden" : undefined} variant="ghost-muted" size="icon-xs" aria-label="Attach files" onClick={() => picker.current?.click()} />}>
              <Icon icon={icons.attach} />
            </TooltipTrigger>
            <TooltipPopup>Attach files · up to 30 MB per message</TooltipPopup>
          </Tooltip>
          <input ref={picker} type="file" multiple hidden onChange={(e) => (add([...(e.target.files ?? [])]), (e.target.value = ""))} />
          <SpeechInput key={speechKey} draftKey={speechKey} space={space.id} disabled={busy || status !== "open"} focusComposer={() => area.current?.focus()} openSetup={() => openSettings("general")}
            onTranscript={(transcript) => {
              putText((cur) => `${cur.trimEnd()}${cur.trim() ? " " : ""}${transcript}`);
            }} />
          {!dictating && space.educationEnabled ? <TutorPicker mode={tutor.mode} setMode={(m) => tutor.setMode(m)} disabled={busy} /> : null}
          <div className={cn("ml-auto flex min-w-0 items-center gap-1", showingWave && "hidden")}>
            {dictating ? null : dataControls}
            {pick ? (
              <>
                <ModelPicker pick={pick} onPick={setPick} disabled={busy} />
                <EffortPicker pick={pick} onPick={setPick} disabled={busy} />
              </>
            ) : (
              <span className="h-7 w-28 animate-skeleton rounded-lg bg-muted" />
            )}
            <span className="w-0.5" />
            {queueEditing || (busy && hasContent && !edit) ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={queueEditing ? "Update queued message" : "Queue message"}
                      disabled={!canSend}
                      onClick={() => void send()}
                      className="inline-flex h-7 items-center gap-1 rounded-full border bg-card px-2.5 font-medium text-sm transition-colors hover:bg-accent disabled:opacity-50"
                    />
                  }
                >
                  {queueEditing ? <Icon icon={icons.check} className="size-3.5" /> : <Icon icon={icons.time} className="size-3.5" />}
                  {queueEditing ? "Save" : "Queue"}
                </TooltipTrigger>
                <TooltipPopup>{queueEditing ? "Save the queued message · Enter" : "Sends when this reply finishes · Enter"}</TooltipPopup>
              </Tooltip>
            ) : null}
            <AnimatePresence mode="popLayout" initial={false}>
              {busy ? (
                <motion.span key="stop" initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.6, opacity: 0 }} transition={{ type: "spring", duration: 0.25, bounce: 0.3 }} className="inline-flex">
                  <Tooltip>
                    <TooltipTrigger render={<button type="button" aria-label="Stop" onClick={() => void chats().stop(space.id)} className="inline-flex size-7 items-center justify-center rounded-full bg-ink text-ink-foreground transition-opacity hover:opacity-85" />}>
                      <span className="size-2.5 rounded-xs bg-current" />
                    </TooltipTrigger>
                    <TooltipPopup>Stop</TooltipPopup>
                  </Tooltip>
                </motion.span>
              ) : queueEditing ? null : (
                <motion.button
                  key="send"
                  type="button"
                  aria-label="Send"
                  disabled={!canSend}
                  onClick={() => void send()}
                  initial={{ scale: 0.6, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  exit={{ scale: 0.6, opacity: 0, y: -6 }}
                  whileTap={canSend ? { scale: 0.88 } : undefined}
                  transition={{ type: "spring", duration: 0.25, bounce: 0.3 }}
                  className="inline-flex size-7 items-center justify-center rounded-full bg-ink text-ink-foreground transition-colors hover:bg-ink/86 disabled:bg-primary/30 disabled:text-primary-foreground disabled:shadow-none dark:disabled:bg-primary/15 dark:disabled:text-primary/60"
                >
                  <Icon icon={icons.send} className="size-4" />
                </motion.button>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>
      {problem ? <FieldError className="px-1">{problem}</FieldError> : null}
      {group && !group.ready && !problem ? (
        <p className="flex items-center gap-1.5 px-1 text-warning-foreground text-xs">
          <span className="size-1.5 shrink-0 rounded-full bg-warning" />
          <span className="min-w-0 truncate">
            {group.name} · {group.need}
          </span>
          {hasReady ? (
            <button type="button" className="shrink-0 font-medium underline-offset-2 hover:underline" onClick={() => window.dispatchEvent(new Event(OPEN_MODEL_PICKER))}>
              Switch model
            </button>
          ) : null}
          <button type="button" className="shrink-0 font-medium underline-offset-2 hover:underline" onClick={() => openSettings("models", targetForGroup(group.id))}>
            Set up
          </button>
        </p>
      ) : null}
      {warning && warnKey && !asking && !problem && !limitShown && group?.ready !== false && !hiddenWarnings.has(warnKey) ? (
        <UsageNotice
          level={warning.level}
          text={warnText}
          action={switchAction}
          onHide={() => {
            hiddenWarnings.add(warnKey);
            setHiddenTick((n) => n + 1);
          }}
        />
      ) : null}
      {chat.pickError ? <FieldError className="px-1">{chat.pickError}</FieldError> : null}
    </div>
  );
}
