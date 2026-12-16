import { type FormEvent, useEffect, useRef, useState } from "react";
import type { SpaceView } from "@/app/api";
import { ActionLabel, Header } from "@/app/Header";
import { useNav } from "@/app/store";
import { cleanMessage, EmptyState, FieldError, SurfaceError } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { LiveFigures } from "@/components/live-figures";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { formatBytes } from "@/features/chat/lib/attachments";
import { ConfirmDialog } from "@/features/settings/ui";
import { SPEECH_STATUS, speechStatus } from "@/features/speech/api";
import { Waveform } from "@/features/speech/SpeechInput";
import { useQuery } from "@/lib/query";
import { cn } from "@/lib/utils";
import { destination, showDialog, useFiling, useFolders, useItems } from "@/features/folders/folders";
import { RecordingNotes } from "./RecordingNotes";
import { cancelRecording, clock, pauseRecording, retryRecording, startRecording, stopRecording, useRecording } from "./session";
import { FolderMark } from "@/features/folders/FolderControls";
import { TranscriptLibrary } from "./TranscriptLibrary";

function today() {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
}

export function RecordView({ space }: { space: SpaceView }) {
  const id = space.id;
  const folders = useItems(id);
  const list = useFolders(id);
  const selected = useFiling((s) => s.destinations[id]);
  const chosen = folders.find((f) => f.id === selected);
  const folder = chosen?.id ?? "";
  const setup = useQuery(SPEECH_STATUS, speechStatus);
  const phase = useRecording((s) => s.phase);
  const dictating = useRecording((s) => !!s.dictation);
  const info = useRecording((s) => s.info);
  const elapsed = useRecording((s) => s.elapsed);
  const progress = useRecording((s) => s.progress);
  const error = useRecording((s) => s.error);
  const [library, setLibrary] = useState(false);
  const recordRequest = useFiling((s) => s.recordRequests[id] ?? 0);
  const seenRequest = useRef(recordRequest);
  useEffect(() => {
    if (recordRequest !== seenRequest.current) {
      seenRequest.current = recordRequest;
      setLibrary(false);
    }
  }, [recordRequest]);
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
  const here = !idle && !dictating && info?.space === id;
  const unavailable = setup.data && !setup.data.canPrepare;
  const title = chosen?.course ? "Lecture" : "Meeting";
  const activeFolder = here && info ? folders.find((f) => f.id === info.folder) : undefined;
  const status = starting ? progress ? `Preparing voice · ${formatBytes(progress)}` : "Preparing microphone…" :
    phase === "saving" ? pending ? `Transcribing · ${pending} left` : "Saving…" :
    phase === "paused" ? "Paused" : phase === "failed" ? "Couldn’t finish" : "Recording";
  const dot = <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", phase === "recording" ? "bg-recording" : phase === "failed" ? "bg-destructive" : "bg-muted-foreground")} />;
  const day = info && here ? new Date(info.day + "T12:00:00") : null;
  const start = (e: FormEvent) => {
    e.preventDefault();
    void startRecording({ space: id, day: date || today(), title: label.trim() || title, folder });
  };

  const actions = library ? (
    here ? (
      <Button size="sm" variant="outline" onClick={() => setLibrary(false)}>
        {dot}
        <ActionLabel><LiveFigures text={status} /></ActionLabel>
        <span className="type-live">{clock(elapsed)}</span>
      </Button>
    ) : null
  ) : (
    <>
      {idle ? (
        <>
          <Select value={folder || "none"} onValueChange={(v) => { if (v) destination(id, v === "none" ? "" : v); }}>
            <SelectTrigger size="sm" aria-label="Save to folder" className="w-auto min-w-0 max-w-44 @max-xl/header:max-w-32 @max-lg/header:*:data-[slot=select-value]:sr-only">
              {chosen ? <FolderMark folder={chosen} /> : <Icon icon={icons.folder} />}
              <SelectValue className="truncate">{() => chosen?.name ?? "No folder"}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="none">No folder</SelectItem>
              {folders.map((f) => <SelectItem key={f.id} value={f.id}><FolderMark folder={f} /><span className="truncate">{f.name}</span></SelectItem>)}
            </SelectPopup>
          </Select>
          <Tooltip>
            <TooltipTrigger render={<Button size="icon-sm" variant="ghost" aria-label="New folder" className="@max-lg/header:hidden" onClick={() => showDialog({ type: "edit", space: id, select: true })} />}>
              <Icon icon={icons.folderAdd} />
            </TooltipTrigger>
            <TooltipPopup>New folder</TooltipPopup>
          </Tooltip>
        </>
      ) : null}
      <Button size="sm" variant="outline" onClick={() => setLibrary(true)}>
        <Icon icon={icons.fileText} />
        <ActionLabel>Transcripts</ActionLabel>
      </Button>
    </>
  );

  return (
    <div className="@container/page flex min-h-0 flex-1 flex-col">
      <Header actions={actions} />
      <TranscriptLibrary key={id} space={id} visible={library} onBack={() => setLibrary(false)} />
      {library ? null : here && day ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto @3xl/page:flex-row @3xl/page:overflow-hidden">
          <section className="flex min-w-0 shrink-0 flex-col px-8 pt-10 pb-16 @max-md/page:px-4 @3xl/page:flex-1 @3xl/page:overflow-y-auto">
            <div className="mx-auto my-auto flex w-full max-w-sm flex-col items-center gap-6">
              <div className="flex max-w-full flex-col items-center gap-1 text-center">
                <p className="type-meta flex max-w-full items-center gap-1.5">
                  <span className="truncate">{day.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</span>
                  {activeFolder ? <><span aria-hidden>·</span><FolderMark folder={activeFolder} /><span className="truncate">{activeFolder.name}</span></> : null}
                </p>
                <h1 className="type-title max-w-full truncate">{info?.title}</h1>
              </div>
              <div className="flex max-w-full flex-col items-center gap-1">
                <span className="flex items-center gap-2 text-muted-foreground text-sm" role="status">{dot}<span><LiveFigures text={status} /></span></span>
                {!starting && <span className="type-hero type-live">{clock(elapsed)}</span>}
              </div>
              {live ? <div className="flex w-full"><Waveform /></div> : null}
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
              <FieldError>{error}</FieldError>
            </div>
          </section>
          {!starting && <RecordingNotes live={live} />}
        </div>
      ) : (
        <div className="page-scroll min-h-0 flex-1">
          <div className="mx-auto flex min-h-full w-full max-w-(--page-max-width) flex-col items-center justify-center gap-4 px-8 pt-10 pb-16 @max-md/page:px-4">
            <h1 className="sr-only">Record</h1>
            {setup.error ? <SurfaceError className="w-full" title="Couldn’t check voice input" message={cleanMessage(setup.error)} onRetry={() => void setup.reload()} /> : null}
            {list.error ? <SurfaceError className="w-full" title="Couldn’t load your folders" message={cleanMessage(list.error)} onRetry={() => void list.reload()} /> : null}
            {dictating ? (
              <div className="flex flex-col items-center gap-4">
                <p role="status" className="text-muted-foreground text-sm">Finishing chat dictation…</p>
                <Button variant="outline" onClick={cancelRecording}>Cancel</Button>
              </div>
            ) : other ? (
              <div className="flex flex-col items-center gap-4">
                <p className="type-heading">A recording is open in another space.</p>
                <Button onClick={() => useNav.getState().selectSpace(info.space, "record")}>Return to recording</Button>
              </div>
            ) : (
              <EmptyState
                palette="ember"
                seed={`record-${id}`}
                title={`Record a ${title.toLowerCase()}`}
                description={unavailable ? setup.data?.reason : setup.data && !setup.data.ready ? `First use downloads ${formatBytes(setup.data.modelBytes)}.` : undefined}
                action={
                  <form className="flex w-full flex-col gap-2" onSubmit={start}>
                    <div className="flex flex-wrap gap-2">
                      <Input aria-label="Recording title" placeholder={title + " title"} maxLength={100} className="min-w-36 flex-1" value={label} onChange={(e) => setLabel(e.target.value)} />
                      <Input type="date" aria-label="Recording date" className="w-36" value={date || today()} onChange={(e) => setDate(e.target.value)} />
                    </div>
                    <Button type="submit" size="sm" disabled={!!unavailable || setup.loading || !!setup.error || (!!selected && list.loading)}>
                      <Icon icon={icons.mic} />Start recording
                    </Button>
                    <FieldError>{info?.space === id ? error : ""}</FieldError>
                  </form>
                }
              />
            )}
          </div>
        </div>
      )}
      <ConfirmDialog open={discard} onOpenChange={setDiscard} title="Close recording?" confirm="Close" destructive onConfirm={cancelRecording}>
        Unsaved audio and notes will be lost. Any saved sections stay in Files.
      </ConfirmDialog>
    </div>
  );
}
