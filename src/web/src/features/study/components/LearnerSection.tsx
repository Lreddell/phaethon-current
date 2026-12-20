import { useState } from "react";
import type { Standing, TopicView } from "#shared/study-plan.ts";
import { DRAFT, useNav } from "@/app/store";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { toast } from "@/components/toast";
import { AlertDialog, AlertDialogClose, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogPopup, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useChats } from "@/features/chat/store";
import { errorText } from "@/lib/core";
import { cn } from "@/lib/utils";
import { studyLearner, studyLearnerForget } from "../api";
import { useLoad } from "../use-load";

/**
 * What the student has and hasn't got, by topic: the record Phaethon keeps
 * from check questions, quizzes and the assistant's notes (server:
 * study/learner.ts). Each topic can be practised or taken out.
 */

const GROUPS: { standing: Standing; title: string }[] = [
  { standing: "weak", title: "Needs work" },
  { standing: "forming", title: "Getting there" },
  { standing: "solid", title: "Solid" },
];

const SHOWN = 6;

/** Starts a chat on one topic. The assistant already has the record, so the message only names it. */
async function practise(space: string, t: TopicView) {
  await useNav.getState().newChat(space);
  await useChats.getState().send(space, { prompt: `Quiz me on ${t.label}.`, uploads: [], shown: [] }, DRAFT);
}

function TopicRow({ space, topic, onForget }: { space: string; topic: TopicView; onForget: () => void }) {
  const answered = topic.right + topic.wrong;
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-2.5" data-testid="learner-topic" data-standing={topic.standing}>
      <div className="min-w-40 flex-1">
        <p className="font-medium text-sm wrap-anywhere">{topic.label}</p>
        {topic.notes.slice(0, 1).map((n) => (
          <p key={`${n.kind}:${n.at}`} className="text-muted-foreground text-sm wrap-anywhere">
            {n.text}
          </p>
        ))}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {answered ? <span className="mr-1 text-muted-foreground text-xs tabular-nums">{topic.right} of {answered} right</span> : null}
        <Button size="xs" variant="outline" onClick={() => void practise(space, topic).catch((e) => toast.error("Couldn’t start the chat", errorText(e)))}>
          Practise
        </Button>
        <Button size="icon-xs" variant="ghost-muted" aria-label={`Forget ${topic.label}`} onClick={onForget}>
          <Icon icon={icons.close} />
        </Button>
      </div>
    </li>
  );
}

export function LearnerSection({ space, active }: { space: string; active: boolean }) {
  const learner = useLoad(() => studyLearner(space), [space], "study:learner", active);
  const [more, setMore] = useState<Partial<Record<Standing, boolean>>>({});
  const [forget, setForget] = useState<TopicView | "all" | null>(null);
  const [busy, setBusy] = useState(false);
  const topics = learner.data ?? [];
  if (!topics.length) return null;

  const confirm = async () => {
    if (!forget) return;
    setBusy(true);
    try {
      const left = await studyLearnerForget(space, forget === "all" ? undefined : forget.key);
      learner.setData(() => left);
      setForget(null);
    } catch (e) {
      toast.error("Couldn’t forget that", errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex flex-col gap-3" aria-label="Topics" data-testid="learner">
      <div className="flex h-8 items-center gap-2.5">
        <Icon icon={icons.insight} className="size-4.5 text-muted-foreground" />
        <h2 className="type-heading">Topics</h2>
        <span className="text-sm text-subtle-foreground tabular-nums">{topics.length}</span>
        <Button size="xs" variant="ghost-muted" className="ml-auto" onClick={() => setForget("all")}>
          Clear
        </Button>
      </div>
      <div className="flex flex-col gap-4">
        {GROUPS.map((g) => {
          const all = topics.filter((t) => t.standing === g.standing);
          if (!all.length) return null;
          const shown = more[g.standing] ? all : all.slice(0, SHOWN);
          return (
            <div key={g.standing} className="flex flex-col gap-1.5" data-testid={`learner-${g.standing}`}>
              <h3 className="flex items-baseline gap-2 text-sm">
                <span className={cn("font-medium", g.standing === "weak" && "text-warning-foreground", g.standing === "solid" && "text-success-foreground")}>{g.title}</span>
                <span className="text-subtle-foreground tabular-nums">{all.length}</span>
              </h3>
              <Card>
                <ul className="divide-y">
                  {shown.map((t) => (
                    <TopicRow key={t.key} space={space} topic={t} onForget={() => setForget(t)} />
                  ))}
                </ul>
                {all.length > SHOWN ? (
                  <button
                    type="button"
                    aria-expanded={!!more[g.standing]}
                    onClick={() => setMore((m) => ({ ...m, [g.standing]: !m[g.standing] }))}
                    className="w-full border-t px-4 py-2 text-left text-muted-foreground text-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    {more[g.standing] ? "Show fewer" : `Show all ${all.length}`}
                  </button>
                ) : null}
              </Card>
            </div>
          );
        })}
      </div>
      <AlertDialog open={forget !== null} onOpenChange={(o) => !o && !busy && setForget(null)}>
        <AlertDialogPopup className="max-w-sm rounded-panel">
          <AlertDialogHeader>
            <AlertDialogTitle>{forget === "all" ? "Clear all topics?" : `Forget “${forget?.label ?? ""}”?`}</AlertDialogTitle>
            {forget === "all" ? <AlertDialogDescription>Your decks and quizzes stay.</AlertDialogDescription> : null}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button variant="destructive" shape="pill" pending={busy} onClick={() => void confirm()}>
              {forget === "all" ? "Clear" : "Forget"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </section>
  );
}
