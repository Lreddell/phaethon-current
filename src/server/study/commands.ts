import "../plan/commands.ts";
import { spaceDir } from "../core/vault.ts";
import { commands, type Channel } from "../rpc/registry.ts";
import * as chat from "./chat.ts";
import * as citations from "./citations.ts";
import { errText } from "./files.ts";
import { attemptOutcomes, makeDeck, makeQuiz, review, submit, type DeckOptions, type QuizOptions } from "./generate.ts";
import { forgetLearner, learnerView, recordOutcomes } from "./learner.ts";
import * as material from "./material.ts";
import { effectivePick, parsePick, type ModelPick } from "../threads/pick.ts";
import { modelForSpace, type Model } from "./model.ts";
import * as scope from "./scope.ts";
import { sightForSpace } from "./sight.ts";
import * as sources from "./sources.ts";
import * as store from "./store.ts";
import { telemetry } from "../telemetry/client.ts";
import type { Answer, ExamScope, Finished, ScopeMap, Stated, StudyEvent } from "./types.ts";
import { progress } from "./types.ts";
import { visibleFor } from "./visible.ts";

/**
 * The study_* commands, with the old Tauri names, camelCase arguments, return
 * JSON and StudyEvent channel messages. Streaming commands always resolve and
 * report every outcome as exactly one final `done`, `error` or `cancelled`.
 */

type Events = Channel<StudyEvent>;

function sender(onEvent: Events | undefined): (e: StudyEvent) => void {
  return (e) => {
    try {
      onEvent?.send(e);
    } catch {
      // The window may have reloaded; the work still finishes.
    }
  };
}

/** Runs one streaming command: any throw becomes the final `error` event. */
async function stream(onEvent: Events | undefined, work: (emit: (e: StudyEvent) => void) => Promise<Finished | null>): Promise<null> {
  const emit = sender(onEvent);
  try {
    const done = await work(emit);
    if (done) emit({ type: "done", ...done });
  } catch (e) {
    emit({ type: "error", message: errText(e) });
  }
  return null;
}

function strings(v: unknown, name: string, cmd: string): string[] {
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw `invalid args \`${name}\` for command \`${cmd}\`: expected a list of text`;
  return v as string[];
}

function text(v: unknown, name: string, cmd: string): string {
  if (typeof v !== "string") throw `invalid args \`${name}\` for command \`${cmd}\`: expected text`;
  return v;
}

/**
 * The model Study asks: the one picked in the UI (`model`, a ModelPick as the
 * composer sends it); else the current conversation's, as the composer shows
 * it (threads/pick.ts), so Study never quietly uses a different model than
 * the chat beside it. The default's effort is left to Study (high).
 */
function pickFor(space: string, raw: unknown): ModelPick | null {
  if (raw !== undefined && raw !== null) {
    const p = parsePick(raw);
    if (!p) throw "That isn’t a model Phaethon knows how to use. Pick another one.";
    return p;
  }
  try {
    return { ...effectivePick(space).pick, effort: null };
  } catch {
    return null;
  }
}

/** The model for this space, made only when first needed (grading a short answer, a review). */
function lazyModel(space: string, pick: ModelPick | null): () => Model {
  let m: Model | null = null;
  return () => (m ??= modelForSpace(space, undefined, pick));
}

// ---- Runs that can be stopped (making a deck or quiz, mapping a course) ----

const RUNS = new Map<string, AbortController>();
const runKey = (space: string, id: string) => `${space}\n${id}`;

/**
 * Runs `work` under `runId` so `study_make_cancel` can stop it: the model's
 * calls are aborted and the stream ends with `cancelled` straight away (a
 * call already answering finishes in the background and is thrown away).
 */
async function stoppable(
  space: string,
  runId: unknown,
  emit: (e: StudyEvent) => void,
  work: (signal: AbortSignal, emit: (e: StudyEvent) => void) => Promise<Finished | null>,
): Promise<Finished | null | "cancelled"> {
  const id = typeof runId === "string" && runId.trim() ? runId.trim() : null;
  const abort = new AbortController();
  const key = id ? runKey(space, id) : null;
  if (key) {
    RUNS.get(key)?.abort();
    RUNS.set(key, abort);
  }
  let stopped = false;
  const quiet = (e: StudyEvent) => {
    if (!stopped) emit(e);
  };
  const cancelled = new Promise<"cancelled">((resolve) => abort.signal.addEventListener("abort", () => resolve("cancelled"), { once: true }));
  try {
    const working = work(abort.signal, quiet);
    working.catch(() => {});
    const first = await Promise.race([working, cancelled]);
    if (first === "cancelled") stopped = true;
    return first;
  } finally {
    if (key && RUNS.get(key) === abort) RUNS.delete(key);
  }
}

/** Notes what a chat block made (so its card offers "Open"); a damaged note never fails the run. */
function noteOrigin(dir: string, origin: unknown, path: string): void {
  if (typeof origin !== "string" || !origin.trim()) return;
  try {
    chat.record(dir, origin.trim(), path, Date.now());
  } catch {
    // The quiz or deck is saved; only the chat card won't know it was made.
  }
}

function scopeMaterial(space: string, course: string, pick: ModelPick | null) {
  const visible = visibleFor(space);
  const seen = scope.seenCourse(visible, course);
  const kept = scope.cached(visible, seen, null);
  const map: ScopeMap | null = kept?.[0] ?? null;
  const exams: ExamScope[] = map ? map.exams.map((e) => ({ ...e })) : [];
  const stated: Stated[] = scope.stated(visible, seen);
  for (const s of stated) {
    const resolved = map !== null && map.fingerprint === s.resolvedFor && s.includes.length > 0;
    const said: ExamScope = {
      title: s.exam,
      known: resolved,
      summary: s.text,
      includes: s.includes,
      excludes: s.excludes,
      excludedWords: [],
      homework: [],
      evidence: [],
      fromUser: true,
    };
    const at = exams.findIndex((e) => scope.findExam([said], e.title) !== null);
    if (at >= 0) {
      if (resolved) {
        const e = exams[at]!;
        const merged: ExamScope = { ...said, title: e.title };
        if (e.date !== undefined) merged.date = e.date;
        exams[at] = merged;
      }
    } else exams.push(said);
  }
  return { visible, seen, kept, map, stated, view: material.view(seen, map, exams, sightForSpace(space, pick)) };
}

commands({
  study_sources: ({ space }: { space: string }) => {
    spaceDir(space);
    return sources.courses(visibleFor(space));
  },

  study_overview: ({ space }: { space: string }) => store.overview(spaceDir(space), Date.now()),
  /** What the student has shown in this space, by topic, weakest first (study/learner.ts). */
  study_learner: ({ space }: { space: string }) => {
    spaceDir(space);
    return learnerView(space);
  },
  /** Forgets one topic, or with no topic everything recorded about the student in this space. */
  study_learner_forget: ({ space, topic }: { space: string; topic?: unknown }) => {
    spaceDir(space);
    forgetLearner(space, typeof topic === "string" ? topic : undefined);
    return learnerView(space);
  },

  study_deck: ({ space, path }: { space: string; path: string }) => store.deckView(spaceDir(space), text(path, "path", "study_deck")),

  study_deck_save: ({ space, path, title, cards }: { space: string; path?: string | null; title: string; cards: store.CardInput[] }) => {
    const dir = spaceDir(space);
    if (!Array.isArray(cards) || cards.some((c) => !c || typeof c.front !== "string")) throw "invalid args `cards` for command `study_deck_save`: each card needs a front";
    return store.deckSave(dir, path ?? null, text(title, "title", "study_deck_save"), cards);
  },

  study_session: ({ space, paths, limit }: { space: string; paths?: string[] | null; limit?: number | null }) => {
    const dir = spaceDir(space);
    const cards = store.session(dir, paths == null ? null : strings(paths, "paths", "study_session"), limit ?? store.SESSION_DEFAULT, Date.now());
    if (cards.length) telemetry.capture("usage", "action_completed", { action: "study_started" });
    return cards;
  },

  study_rate: ({ space, deck, card, confidence }: { space: string; deck: string; card: string; confidence: unknown }) => {
    const dir = spaceDir(space);
    if (typeof confidence !== "number" || !Number.isInteger(confidence) || confidence < 0 || confidence > 255) {
      throw "invalid args `confidence` for command `study_rate`: expected a whole number from 0 to 255";
    }
    const res = store.rate(dir, text(deck, "deck", "study_rate"), text(card, "card", "study_rate"), confidence, Date.now());
    telemetry.capture("usage", "action_completed", { action: "flashcard_reviewed" });
    return res;
  },

  study_quiz: ({ space, path }: { space: string; path: string }) => store.loadQuiz(spaceDir(space), text(path, "path", "study_quiz"))[1],

  study_delete: ({ space, path }: { space: string; path: string }) => {
    store.deleteItem(spaceDir(space), text(path, "path", "study_delete"));
    return null;
  },

  study_make_deck: (a: { space: string; sources: string[]; options?: DeckOptions; model?: unknown; runId?: string; origin?: string; onEvent: Events }) =>
    stream(a.onEvent, async (emit) => {
      const dir = spaceDir(a.space);
      const inputs = strings(a.sources, "sources", "study_make_deck");
      const pick = pickFor(a.space, a.model);
      const out = await stoppable(a.space, a.runId, emit, async (signal, quiet) => {
        const model = modelForSpace(a.space, signal, pick);
        const [path, cards, grounding] = await makeDeck(dir, visibleFor(a.space), inputs, a.options ?? {}, model, quiet, Date.now(), signal);
        noteOrigin(dir, a.origin, path);
        return { path, cards, grounding };
      });
      if (out === "cancelled") {
        emit({ type: "cancelled" });
        return null;
      }
      if (out) {
        telemetry.capture("usage", "action_completed", {
          action: "deck_created",
          ...(typeof out.cards === "number" ? { count: Math.min(10_000, out.cards) } : {}),
        });
      }
      return out;
    }),

  study_make_quiz: (a: { space: string; sources: string[]; options?: QuizOptions; model?: unknown; runId?: string; origin?: string; onEvent: Events }) =>
    stream(a.onEvent, async (emit) => {
      const dir = spaceDir(a.space);
      const inputs = strings(a.sources, "sources", "study_make_quiz");
      const pick = pickFor(a.space, a.model);
      const out = await stoppable(a.space, a.runId, emit, async (signal, quiet) => {
        const model = modelForSpace(a.space, signal, pick);
        const [path, questions, grounding] = await makeQuiz(dir, visibleFor(a.space), inputs, a.options ?? {}, model, quiet, Date.now(), signal);
        noteOrigin(dir, a.origin, path);
        return { path, questions, grounding };
      });
      if (out === "cancelled") {
        emit({ type: "cancelled" });
        return null;
      }
      if (out) {
        telemetry.capture("usage", "action_completed", {
          action: "quiz_generated",
          ...(typeof out.questions === "number" ? { count: Math.min(10_000, out.questions) } : {}),
        });
      }
      return out;
    }),

  /** Stops a `study_make_*` or `study_scope_build` run started with this `runId`. */
  study_make_cancel: ({ space, runId }: { space: string; runId: string }) => {
    spaceDir(space);
    const abort = RUNS.get(runKey(space, text(runId, "runId", "study_make_cancel")));
    abort?.abort();
    return !!abort;
  },

  study_quiz_submit: ({ space, path, answers, model, onEvent }: { space: string; path: string; answers?: Record<string, Answer>; model?: unknown; onEvent: Events }) =>
    stream(onEvent, async (emit) => {
      const dir = spaceDir(space);
      const attempt = await submit(dir, text(path, "path", "study_quiz_submit"), answers ?? {}, lazyModel(space, pickFor(space, model)), emit, Date.now());
      // Every graded question counts for its topic in the record of what the student has and hasn't got.
      recordOutcomes(space, attemptOutcomes(dir, attempt));
      telemetry.capture("usage", "action_completed", { action: "quiz_completed" });
      return { attempt };
    }),

  study_review_mistakes: ({ space, attemptPath, model, onEvent }: { space: string; attemptPath: string; model?: unknown; onEvent: Events }) =>
    stream(onEvent, async (emit) => {
      const dir = spaceDir(space);
      const summary = await review(dir, text(attemptPath, "attemptPath", "study_review_mistakes"), lazyModel(space, pickFor(space, model)), emit);
      return { summary };
    }),

  study_chat_plan: ({ space, block, question, model }: { space: string; block: string; question: string; model?: unknown }) => {
    const dir = spaceDir(space);
    const visible = visibleFor(space);
    const p = chat.plan(dir, visible, text(block, "block", "study_chat_plan"), text(question, "question", "study_chat_plan"));
    const alert = chat.materialAlert(dir, visible, p, sightForSpace(space, pickFor(space, model)));
    if (alert) p.material = alert;
    return p;
  },

  study_chat_make: ({ space, block, question, reply, model: picked, onEvent }: { space: string; block: string; question: string; reply: string; model?: unknown; onEvent: Events }) => {
    const emit = sender(onEvent);
    return (async () => {
      let run: ReturnType<typeof chat.claimRun> = null;
      try {
        const dir = spaceDir(space);
        const visible = visibleFor(space);
        const p = chat.plan(dir, visible, block, question);
        const doneEvent = (path: string, n: number, grounding: Finished["grounding"] | null): StudyEvent => {
          const f: StudyEvent = p.kind === "quiz" ? { type: "done", path, questions: n } : { type: "done", path, cards: n };
          if (grounding) f.grounding = grounding;
          return f;
        };
        if (p.made) {
          emit(doneEvent(p.made, chat.countOf(dir, p.made), null));
          return null;
        }
        run = chat.claimRun(dir, p.origin);
        if (!run) throw "This is already being made. It opens in Study when it’s ready.";
        const signal = run.abort.signal;
        const model = modelForSpace(space, signal, pickFor(space, picked));
        let stopped = false;
        const quietEmit = (e: StudyEvent) => {
          if (!stopped) emit(e);
        };
        const cancelled = new Promise<"cancelled">((resolve) => {
          if (signal.aborted) resolve("cancelled");
          signal.addEventListener("abort", () => resolve("cancelled"), { once: true });
        });
        const making = chat.make(dir, visible, p, question, reply, model, quietEmit, Date.now(), signal);
        making.catch(() => {});
        const first = await Promise.race([making, cancelled]);
        if (first === "cancelled") {
          stopped = true;
          emit({ type: "cancelled" });
          return null;
        }
        const [path, n, grounding] = first;
        telemetry.capture("usage", "action_completed", {
          action: p.kind === "quiz" ? "quiz_generated" : "deck_created",
          count: Math.min(10_000, n),
        });
        emit(doneEvent(path, n, grounding));
      } catch (e) {
        emit({ type: "error", message: errText(e) });
      } finally {
        if (run) chat.releaseRun(run);
      }
      return null;
    })();
  },

  study_chat_cancel: ({ space, origin }: { space: string; origin: string }) => chat.cancel(spaceDir(space), text(origin, "origin", "study_chat_cancel")),

  study_scope: ({ space, course, model }: { space: string; course: string; model?: unknown }) => {
    spaceDir(space);
    const { seen, kept, stated, view } = scopeMaterial(space, text(course, "course", "study_scope"), pickFor(space, model));
    const out: Record<string, unknown> = { course: `courses/${seen.state.folder}`, name: seen.state.name, state: kept ? (kept[1] ? "fresh" : "stale") : "none" };
    if (kept) out.map = kept[0];
    out.stated = stated;
    if (view) out.material = view;
    return out;
  },

  study_scope_build: ({ space, course, model: picked, runId, onEvent }: { space: string; course: string; model?: unknown; runId?: string; onEvent: Events }) =>
    stream(onEvent, async (emit) => {
      const dir = spaceDir(space);
      const visible = visibleFor(space);
      const seen = scope.seenCourse(visible, text(course, "course", "study_scope_build"));
      const pick = pickFor(space, picked);
      const out = await stoppable(space, runId, emit, async (signal, quiet) => {
        quiet(progress("mapping", 0, 1));
        const model = modelForSpace(space, signal, pick);
        await scope.build(visible, seen, store.loadExams(dir), model, Date.now(), (d, t) => quiet(progress("mapping", d, t)));
        return {};
      });
      if (out === "cancelled") {
        emit({ type: "cancelled" });
        return null;
      }
      if (out) telemetry.capture("usage", "action_completed", { action: "plan_generated" });
      return out;
    }),

  study_scope_state: ({ space, course, exam, text: said }: { space: string; course: string; exam: string; text: string }) => {
    spaceDir(space);
    const visible = visibleFor(space);
    const seen = scope.seenCourse(visible, text(course, "course", "study_scope_state"));
    scope.state(visible, seen, text(exam, "exam", "study_scope_state"), text(said, "text", "study_scope_state"), Date.now());
    return null;
  },

  study_citations_check: ({ space, citations: asked }: { space: string; citations: citations.Asked[] }) => {
    const dir = spaceDir(space);
    if (!Array.isArray(asked)) throw "invalid args `citations` for command `study_citations_check`: expected a list";
    return citations.check(dir, visibleFor(space), asked);
  },
});
