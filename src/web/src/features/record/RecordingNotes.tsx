import { useEffect, useRef } from "react";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { CopyButton } from "@/features/settings/ui";
import { changeNotes, clock, useRecording } from "./session";

function LiveTranscript() {
  const text = useRecording((s) => s.text);
  const notes = useRecording((s) => s.notes);
  const panel = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useEffect(() => {
    const el = panel.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [text]);
  return (
    <section className="flex min-h-32 flex-1 flex-col gap-3 border-t pt-5">
      <div className="flex min-h-7 items-center justify-between">
        <h2 className="type-heading">Live transcript</h2>
        {(text || notes) && <CopyButton text={[notes, text].filter(Boolean).join("\n\n")} label="Copy transcript" />}
      </div>
      <div ref={panel} className="min-h-0 space-y-5 overflow-y-auto pb-4" onScroll={(e) => {
        const el = e.currentTarget;
        following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 35;
      }}>
        {text ? text.split(/\n\n(?=\*\*\d)/).map((part, i) => {
          const match = /^\*\*([\d:]+)\*\*  /.exec(part);
          return <div key={i} className="space-y-1">
            {match && <p className="type-meta">{match[1]}</p>}
            <p className="text-sm whitespace-pre-wrap wrap-anywhere">{part.slice(match?.[0].length ?? 0)}</p>
          </div>;
        }) : <p className="text-sm text-muted-foreground">Speech appears here in short sections.</p>}
      </div>
    </section>
  );
}

export function RecordingNotes({ live }: { live: boolean }) {
  const marks = useRecording((s) => s.marks);
  const draft = useRecording((s) => s.draft);
  const remaining = 100000 - useRecording((s) => s.notes.length);
  const fields = useRef<HTMLDivElement>(null);

  function stamp() {
    const mark = { id: crypto.randomUUID(), at: useRecording.getState().elapsed, body: draft.trim() };
    changeNotes("", [...marks, mark]);
    requestAnimationFrame(() => {
      const input = fields.current?.querySelectorAll("textarea")[marks.length + (mark.body ? 1 : 0)];
      input?.focus();
    });
  }

  return (
    <aside aria-label="Recording notes" className="flex min-h-0 min-w-0 shrink-0 flex-col gap-6 border-t bg-card/50 p-6 @3xl/page:w-80 @3xl/page:border-t-0 @3xl/page:border-l">
      <section className="flex min-h-0 flex-col gap-4 @3xl/page:max-h-1/2">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <h2 className="type-heading">Notes</h2>
          {live && <Button size="xs" variant="ghost" disabled={remaining < 24} onClick={stamp}>
            <Icon icon={icons.add} />Add timestamp
          </Button>}
        </div>
        <div className="min-h-0 space-y-4 overflow-y-auto px-0.5 pb-1" ref={fields}>
          {marks.map((mark) => (
            <div key={mark.id} className="group/note">
              <div className="flex items-center justify-between">
                <span className="type-meta">{clock(mark.at)}</span>
                {live && <Tooltip><TooltipTrigger render={<Button variant="ghost-muted" size="icon-xs" aria-label={`Remove timestamp ${clock(mark.at)}`}
                  className="opacity-0 transition-opacity group-hover/note:opacity-100 focus-visible:opacity-100"
                  onClick={() => {
                    const rest = marks.filter((m) => m.id !== mark.id);
                    const otherLen = rest.filter((m) => m.body.trim()).map((m) => `**${clock(m.at)}**  ${m.body}`).join("\n\n").length;
                    const sep = otherLen ? 2 : 0;
                    const merged = [mark.body, draft].filter(Boolean).join("\n\n");
                    const budget = Math.max(0, 100_000 - otherLen - sep);
                    changeNotes(merged.slice(0, budget), rest);
                  }} />}>
                  <Icon icon={icons.close} />
                </TooltipTrigger><TooltipPopup>Remove timestamp</TooltipPopup></Tooltip>}
              </div>
              <Textarea unstyled rows={1} className="flex w-full rounded-sm [&_textarea]:resize-none focus-within:ring-1 focus-within:ring-ring [&_textarea]:px-0 [&_textarea]:py-0 [&_textarea]:text-sm"
                value={mark.body} aria-label={`Note at ${clock(mark.at)}`} readOnly={!live} placeholder="Add a note…"
                maxLength={Math.max(0, remaining + mark.body.length)} onChange={(e) => changeNotes(draft, marks.map((m) => m.id === mark.id ? { ...m, body: e.target.value } : m))} />
            </div>
          ))}
          <Textarea className="[&_textarea]:resize-none" aria-label="Notes" rows={4} placeholder="Add a note…" maxLength={Math.max(0, remaining + draft.length)}
            value={draft} readOnly={!live} onChange={(e) => changeNotes(e.target.value)} />
        </div>
      </section>
      <LiveTranscript />
    </aside>
  );
}
