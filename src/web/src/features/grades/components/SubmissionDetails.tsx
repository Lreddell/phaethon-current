import type { ReactNode } from "react";
import { cleanMessage } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { toast } from "@/components/toast";
import { Badge } from "@/components/ui/badge";
import { fileOpen } from "@/features/viewer/api";
import { attemptScore, rubricTotal, submissionFacts, typeWords } from "../lib/submission";
import type { Attempt, GradeItem, RubricRow, SubmissionComment, SubmittedFile } from "../lib/types";

const when = (iso: string | undefined) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : null;
};
const points = (n: number) => String(Math.round(n * 100) / 100);
const LINK = "rounded-sm text-primary underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring";

/**
 * What sits behind an assignment's row: how it was handed in (each attempt
 * with its files, text or address and its score), how late it was, what the
 * graders wrote and the marked rubric. Files open from their copy in the
 * course folder; everything else links to the course site.
 */
export function SubmissionDetails({ item, space, folder }: { item: GradeItem; space: string; folder: string }) {
  const s = item.submission;
  const facts = submissionFacts(item);
  // Newest attempt first: it is the one that counts.
  const attempts = s ? [...s.attempts].reverse() : [];
  return (
    <div className="flex flex-col gap-4 bg-well px-5 py-4 text-sm">
      {facts.length || item.url ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {facts.map((f) => (
            <Badge key={f.text} variant={f.tone ?? "secondary"} size="lg">
              {f.text}
            </Badge>
          ))}
          {item.url ? (
            <a href={item.url} target="_blank" rel="noreferrer" className={`${LINK} ml-auto inline-flex min-h-6 items-center gap-1 text-xs`}>
              Open on the course site
              <Icon icon={icons.external} className="size-3.5" />
              <span className="sr-only"> (opens in your browser)</span>
            </a>
          ) : null}
        </div>
      ) : null}
      {attempts.length ? (
        <Block title={attempts.length === 1 ? "Submission" : "Attempts"}>
          <ol className="flex flex-col gap-2">
            {attempts.map((a) => (
              <AttemptRow key={a.attempt} a={a} possible={item.possible} space={space} folder={folder} />
            ))}
          </ol>
        </Block>
      ) : null}
      {s?.comments.length ? (
        <Block title="Feedback">
          <ul className="flex flex-col gap-2">
            {s.comments.map((c, i) => (
              <CommentRow key={i} c={c} />
            ))}
          </ul>
        </Block>
      ) : !s && item.comments.length ? (
        <Block title="Feedback">
          <ul className="flex flex-col gap-1.5">
            {item.comments.map((c, i) => (
              <li key={i} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                {c}
              </li>
            ))}
          </ul>
        </Block>
      ) : null}
      {s?.rubric.length ? <Rubric rows={s.rubric} /> : null}
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-1.5">
      <h3 className="font-medium text-muted-foreground text-xs">{title}</h3>
      {children}
    </section>
  );
}

function AttemptRow({ a, possible, space, folder }: { a: Attempt; possible: number | undefined; space: string; folder: string }) {
  const meta = [when(a.submittedAt), typeWords(a.type)].filter(Boolean).join(" · ");
  return (
    <li className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border/70 bg-card px-3 py-2">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="font-medium">Attempt {a.attempt}</span>
        {meta ? <span className="text-muted-foreground text-xs tabular-nums">{meta}</span> : null}
        {a.late ? (
          <Badge variant="warning" size="sm">
            Late
          </Badge>
        ) : null}
        <span className="ml-auto tabular-nums">{attemptScore(a, possible)}</span>
      </div>
      {a.files.length ? (
        <ul className="flex flex-wrap gap-1.5">
          {a.files.map((f) => (
            <li key={f.id} className="min-w-0">
              <FileChip f={f} space={space} folder={folder} />
            </li>
          ))}
        </ul>
      ) : null}
      {a.url ? (
        <a href={a.url} target="_blank" rel="noreferrer" className={`${LINK} self-start text-xs [overflow-wrap:anywhere]`}>
          {a.url}
          <span className="sr-only"> (opens in your browser)</span>
        </a>
      ) : null}
      {a.text ? (
        // Focusable so a long entry can be scrolled from the keyboard.
        <div tabIndex={0} role="group" aria-label={`Text of attempt ${a.attempt}`} className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md bg-well px-2.5 py-2 text-muted-foreground text-xs outline-none [overflow-wrap:anywhere] focus-visible:ring-2 focus-visible:ring-ring">
          {a.text}
        </div>
      ) : null}
    </li>
  );
}

const CHIP = "inline-flex min-h-6 max-w-full items-center gap-1.5 rounded-md border border-border/70 px-2 text-xs";

function FileChip({ f, space, folder }: { f: SubmittedFile; space: string; folder: string }) {
  if (!f.path) {
    return (
      <span className={`${CHIP} text-muted-foreground`}>
        <Icon icon={icons.file} className="size-3.5 shrink-0" />
        <span className="truncate">{f.name}</span>
        <span className="shrink-0 text-subtle-foreground">on the course site</span>
      </span>
    );
  }
  const open = () => void fileOpen(space, `${folder}/${f.path}`).catch((e) => toast.error(`Couldn’t open ${f.name}`, cleanMessage(e)));
  return (
    <button type="button" onClick={open} className={`${CHIP} bg-card outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring`}>
      <Icon icon={icons.file} className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="truncate">{f.name}</span>
      <span className="sr-only">, open</span>
    </button>
  );
}

function CommentRow({ c }: { c: SubmissionComment }) {
  const meta = [c.mine ? "You" : (c.author ?? "Grader"), when(c.at), c.attempt != null ? `attempt ${c.attempt}` : null].filter(Boolean).join(" · ");
  return (
    <li className="flex min-w-0 flex-col gap-0.5 border-border border-l-2 pl-3">
      <span className="text-muted-foreground text-xs tabular-nums">{meta}</span>
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{c.text}</p>
      {c.links.length ? (
        <ul className="flex flex-wrap gap-x-3 gap-y-0.5">
          {c.links.map((l) => (
            <li key={l.url}>
              <a href={l.url} target="_blank" rel="noreferrer" className={`${LINK} inline-flex min-h-6 items-center text-xs`}>
                {l.name}
                <span className="sr-only"> (attachment, opens in your browser)</span>
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function Rubric({ rows }: { rows: RubricRow[] }) {
  const total = rubricTotal(rows);
  return (
    <Block title="Rubric">
      <table className="w-full border-separate border-spacing-0 overflow-hidden rounded-lg border border-border/70 bg-card text-left">
        <caption className="sr-only">Rubric as marked</caption>
        <thead>
          <tr className="text-muted-foreground text-xs [&>th]:border-b [&>th]:px-3 [&>th]:py-1.5 [&>th]:font-normal">
            <th scope="col">Criterion</th>
            <th scope="col">Rating</th>
            <th scope="col" className="w-24 text-right">
              Points
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={`${r.criterion}-${i}`} className="align-top [&:not(:first-child)>*]:border-t [&>*]:px-3 [&>*]:py-1.5">
              <th scope="row" className="font-normal">
                <span className="[overflow-wrap:anywhere]">{r.criterion}</span>
                {r.description ? <span className="block text-muted-foreground text-xs [overflow-wrap:anywhere]">{r.description}</span> : null}
              </th>
              <td>
                {r.rating ?? <span className="text-subtle-foreground">–</span>}
                {r.comment ? <span className="block whitespace-pre-wrap text-muted-foreground text-xs [overflow-wrap:anywhere]">{r.comment}</span> : null}
              </td>
              <td className="text-right tabular-nums">
                {r.points != null ? points(r.points) : "–"}
                {r.possible != null ? <span className="text-muted-foreground"> / {points(r.possible)}</span> : null}
              </td>
            </tr>
          ))}
        </tbody>
        {total ? (
          <tfoot>
            <tr className="font-medium [&>*]:border-t [&>*]:px-3 [&>*]:py-1.5">
              <th scope="row" colSpan={2} className="font-medium">
                Total
              </th>
              <td className="text-right tabular-nums">
                {points(total.points)}
                {total.possible ? <span className="font-normal text-muted-foreground"> / {points(total.possible)}</span> : null}
              </td>
            </tr>
          </tfoot>
        ) : null}
      </table>
    </Block>
  );
}
