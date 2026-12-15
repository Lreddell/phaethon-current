import { useEffect, useState } from "react";
import type { Transcript } from "#shared/notebooks.ts";
import type { SpaceView } from "@/app/api";
import { useViewActive } from "@/app/Header";
import { useFeature } from "@/app/experiments";
import { useNav } from "@/app/store";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { FieldError } from "@/components/errors";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ConfirmDialog, CopyButton } from "@/features/settings/ui";
import { formatBytes } from "@/features/chat/lib/attachments";
import { SPEECH_STATUS, speechStatus } from "@/features/speech/api";
import { errorText, invoke } from "@/lib/core";
import { useQuery } from "@/lib/query";
import { FolderMark } from "./FolderControls";
import { destination, showDialog, useFiling, useItems, useFolders } from "./folders";
import { Orb } from "./Orb";
import { cancelRecording, changeNotes, clock, pauseRecording, retryRecording, startRecording, stopRecording, transcriptsKey, useRecording } from "./session";

function today() {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
}

function History({ space, folder }: { space: string; folder: string }) {
  const active = useViewActive();
  const folders = useItems(space);
  const q = useQuery(transcriptsKey(space), () => invoke<Transcript[]>("transcripts_list", { space }));
  const [search, setSearch] = useState("");
  const saved = useRecording((s) => s.saved);
  const own = useRecording((s) => s.info?.space === space);
  const [limit, setLimit] = useState(12);
  useEffect(() => { if (active) void q.reload(); }, [active]);
  const names = new Map(folders.map((f) => [f.id, f.name]));
  const entries = q.data?.filter((t) => (!folder || t.folder === folder) &&
    [t.title, t.day, names.get(t.folder)].join(" ").toLowerCase().includes(search.trim().toLowerCase())) ?? [];
  if (q.error) return <FieldError>{errorText(q.error)}</FieldError>;
  if (!q.data?.length) return null;
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="type-heading">Transcripts</h2>
        <Input size="sm" className="w-48 max-w-full" placeholder="Search by title or date" aria-label="Search transcripts" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <div className="divide-y rounded-card border bg-card">
        {!entries.length && <p className="px-4 py-3 text-sm text-muted-foreground">No matching transcripts.</p>}
        {entries.slice(0,limit).map((t) => (
          <div key={t.path} className="flex items-center gap-2 px-3 py-2">
            <button type="button" onClick={() => void useNav.getState().openFile(space, t.path)} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg p-1 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
              <Icon icon={icons.fileText} className="shrink-0 text-muted-foreground" />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-medium">{t.title}</span>
                <span className="truncate type-meta">{[t.day, t.time.slice(0,5), names.get(t.folder)].filter(Boolean).join(" · ")}</span>
              </span>
              {own && saved === t.path && <Icon icon={icons.check} className="ml-auto shrink-0 text-success" />}
            </button>
            <Button size="sm" variant="ghost-muted" onClick={() => {
              useFiling.setState((s) => ({ ask: { ...s.ask, [space]: t.path } }));
              void useNav.getState().newChat(space, names.has(t.folder) ? t.folder : "");
            }}><Icon icon={icons.chat} />Ask</Button>
          </div>
        ))}
      </div>
      {entries.length > limit && <Button size="sm" variant="ghost" onClick={() => setLimit(limit + 24)}>Show more</Button>}
    </section>
  );
}

export function RecordView({ space }: { space: SpaceView }) {
  const id = space.id;
  const folders = useItems(id);
  const list = useFolders(id);
  const selected = useFiling((s) => s.destinations[id]);
  const chosen = folders.find((f) => f.id === selected);
  const folder = chosen?.id ?? "";
  const record = useFeature("record");
  const setup = useQuery(SPEECH_STATUS, speechStatus);
  const phase = useRecording((s) => s.phase);
  const dictating = useRecording((s) => !!s.dictation);
  const info = useRecording((s) => s.info);
  const elapsed = useRecording((s) => s.elapsed);
  const progress = useRecording((s) => s.progress);
  const error = useRecording((s) => s.error);
  const text = useRecording((s) => s.text);
  const notes = useRecording((s) => s.notes);
  const pending = useRecording((s) => s.pending);
  const [label, setLabel] = useState("");
  const [date, setDate] = useState("");
  const [discard, setDiscard] = useState(false);
  const idle = phase === "idle";
  const saved = useRecording((s) => s.saved);
  useEffect(() => {
    if (idle && saved && info?.space === id) {
      setLabel("");
      setDate("");
    }
  }, [idle, saved, info, id]);
  const starting = phase === "starting";
  const live = phase === "recording" || phase === "paused";
  const other = !idle && info && info.space !== id;
  const unavailable = setup.data && !setup.data.canPrepare;
  const title = chosen?.course ? "Lecture" : "Meeting";
  const target = !idle && info ? info.folder : folder;
  const activeFolder = folders.find((f) => f.id === target);
  const status = starting ? progress ? `Preparing voice · ${formatBytes(progress)}` : "Preparing microphone…" :
    phase === "saving" ? pending ? `Transcribing · ${pending} left` : "Saving…" :
    phase === "paused" ? "Paused" : phase === "failed" ? "Couldn’t finish" : "Recording";
  return (
    <div className="page-scroll min-h-0 flex-1">
      <div className="@container/page mx-auto flex w-full max-w-(--page-max-width) flex-col gap-8 px-8 pt-10 pb-16 @max-3xl/page:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="type-title">Record</h1>
          {idle && <div className="flex min-w-0 items-center gap-1">
            <Select value={folder || "none"} onValueChange={(v) => { if (v) destination(id, v === "none" ? "" : v); }}>
              <SelectTrigger size="sm" aria-label="Save to folder" className="w-52 max-w-full">
                {chosen ? <FolderMark folder={chosen} /> : <Icon icon={icons.folder} />}
                <SelectValue>{() => chosen?.name ?? "All transcripts"}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="none">All transcripts</SelectItem>
                {folders.map((f) => <SelectItem key={f.id} value={f.id}><FolderMark folder={f} /><span className="truncate">{f.name}</span></SelectItem>)}
              </SelectPopup>
            </Select>
            <Button size="icon-sm" variant="ghost-muted" aria-label="New recording folder" title="New folder" onClick={() => showDialog({ type: "edit", space: id, select: true })}><Icon icon={icons.folderAdd} /></Button>
          </div>}
        </div>
        {dictating ? (
          <p role="status" className="py-8 text-center text-muted-foreground">Finishing chat dictation…</p>
        ) : other ? (
          <div className="flex flex-col items-center gap-4 py-8"><p className="type-heading">A recording is open in another space.</p>
            <Button onClick={() => useNav.getState().selectSpace(info.space, "record")}>Return to recording</Button>
          </div>
        ) : !record && idle ? (
          <Button variant="outline" onClick={() => useNav.getState().openSettings("general")}>Enable Record in Settings</Button>
        ) : (
          <section className="flex flex-col items-center gap-5 py-4">
            <Orb />
            {idle ? (
              <>
                <div className="flex w-full max-w-sm flex-wrap justify-center gap-2">
                  <Input aria-label="Recording title" placeholder={title + " title"} maxLength={100} className="min-w-36 flex-1" value={label} onChange={(e) => setLabel(e.target.value)} />
                  <Input type="date" aria-label="Recording date" className="w-36" value={date || today()} onChange={(e) => setDate(e.target.value)} />
                </div>
                <div className="flex flex-col items-center gap-3">
                  <Button size="lg" disabled={!!unavailable || setup.loading || !!setup.error || (!!selected && list.loading)}
                    onClick={() => void startRecording({ space: id, day: date || today(), title: label.trim() || title, folder })}>
                    <Icon icon={icons.mic} />Start recording
                  </Button>
                  <p className="text-center text-xs text-muted-foreground">{unavailable ? setup.data?.reason :
                    setup.data && !setup.data.modelInstalled ? `First use downloads ${formatBytes(setup.data.modelBytes)}. Speech is transcribed locally.` :
                      "Transcribed on this device. Only text is saved."}</p>
                </div>
              </>
            ) : (
              <>
                <div className="flex max-w-full flex-col items-center gap-1">
                  <h2 className="type-heading max-w-full truncate">{[info?.title, activeFolder?.name, info?.day].filter(Boolean).join(" · ")}</h2>
                  <span className="type-meta" role="status">{status}</span>
                  {!starting && <span className="type-hero type-live">{clock(elapsed)}</span>}
                </div>
                <div className="flex flex-wrap justify-center gap-2">
                  {starting && <Button variant="outline" onClick={cancelRecording}>Cancel</Button>}
                  {live && <>
                    <Button variant="outline" onClick={pauseRecording}><Icon icon={phase === "paused" ? icons.play : icons.pause} />{phase === "paused" ? "Resume" : "Pause"}</Button>
                    <Button onClick={stopRecording}><Icon icon={icons.stop} />Stop and save</Button>
                  </>}
                  {phase === "failed" && <>
                    <Button variant="outline" onClick={() => setDiscard(true)}>Close…</Button>
                    <Button onClick={retryRecording}>Retry</Button>
                  </>}
                </div>
              </>
            )}
            <FieldError>{(info?.space === id && error) || (setup.error ? errorText(setup.error) : list.error ? errorText(list.error) : "")}</FieldError>
            {!idle && !starting && <div className="w-full space-y-3">
              <Textarea aria-label="Notes" rows={3} placeholder="Add notes to this transcript…" maxLength={100000} value={notes} readOnly={!live}
                onChange={(e) => changeNotes(e.target.value)} />
              <div className="flex items-center justify-between"><h2 className="type-heading">Transcript</h2>
                {(text || notes) && <CopyButton text={[notes, text].filter(Boolean).join("\n\n")} label="Copy transcript" />}</div>
              {text ? <p className="whitespace-pre-wrap break-words text-base">{text.replace(/^\*\*(.+?)\*\*  /gm, "$1  ")}</p>
                : <p className="text-sm text-muted-foreground">Speech appears here in short sections.</p>}
            </div>}
          </section>
        )}
        <History space={id} folder={other ? "" : target} />
        <ConfirmDialog open={discard} onOpenChange={setDiscard} title="Close recording?" confirm="Close" destructive onConfirm={cancelRecording}>
          Unsaved audio and notes will be lost. Any saved sections stay in Files.
        </ConfirmDialog>
      </div>
    </div>
  );
}
