import { useEffect, useRef, useState } from "react";
import { Tabs, TabsList, TabsTab } from "@/components/ui/tabs";
import type { SpaceView } from "@/app/api";
import { cn } from "@/lib/utils";
import { useNav } from "@/app/store";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { FieldError } from "@/components/errors";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RecordingNotes } from "./RecordingNotes";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ConfirmDialog } from "@/features/settings/ui";
import { formatBytes } from "@/features/chat/lib/attachments";
import { SPEECH_STATUS, speechStatus } from "@/features/speech/api";
import { errorText } from "@/lib/core";
import { useQuery } from "@/lib/query";
import { TranscriptLibrary, FolderDot } from "./TranscriptLibrary";
import { destination, showDialog, useFiling, useItems, useFolders } from "./folders";
import { Orb } from "./Orb";
import { cancelRecording, clock, pauseRecording, retryRecording, startRecording, stopRecording, useRecording } from "./session";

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
  const target = here && info ? info.folder : folder;
  const activeFolder = folders.find((f) => f.id === target);
  const status = starting ? progress ? `Preparing voice · ${formatBytes(progress)}` : "Preparing microphone…" :
    phase === "saving" ? pending ? `Transcribing · ${pending} left` : "Saving…" :
    phase === "paused" ? "Paused" : phase === "failed" ? "Couldn’t finish" : "Recording";
  const dot = <span aria-hidden className={cn("size-2 shrink-0 rounded-full", phase === "recording" ? "bg-destructive ring-4 ring-destructive/15" : phase === "failed" ? "bg-destructive" : "bg-muted-foreground")} />;
  const day = info && here ? new Date(info.day + "T12:00:00") : null;
  return (
    <div className="@container/page flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-20 shrink-0 flex-wrap items-center justify-between gap-3 border-b px-8 py-4 @max-xl/page:min-h-16 @max-xl/page:px-4 @max-xl/page:py-3">
        <Tabs value={library ? "library" : "record"} onValueChange={(v) => setLibrary(v === "library")}>
          <TabsList aria-label="Record and transcripts">
            <TabsTab value="record" className="px-4"><Icon icon={icons.mic} />Record</TabsTab>
            <TabsTab value="library" className="px-4"><Icon icon={icons.fileText} />Transcripts</TabsTab>
          </TabsList>
        </Tabs>
        {library && here ? (
          <Button size="sm" variant="outline" className="gap-3 tabular-nums" onClick={() => setLibrary(false)}>
            {dot}{status} {clock(elapsed)}
          </Button>
        ) : !library && here ? (
          <div className="flex min-w-0 max-w-[22rem] items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm">
            {activeFolder ? <FolderDot folder={activeFolder} /> : <Icon icon={icons.folder} />}
            <span className="truncate">{activeFolder?.name ?? "Transcripts"}</span>
          </div>
        ) : !library && idle && (
          <div className="flex min-w-0 items-center gap-1">
            <Select value={folder || "none"} onValueChange={(v) => { if (v) destination(id, v === "none" ? "" : v); }}>
              <SelectTrigger size="sm" aria-label="Save to folder" className="w-52 max-w-full">
                {chosen ? <FolderDot folder={chosen} /> : <Icon icon={icons.folder} />}
                <SelectValue>{() => chosen?.name ?? "Transcripts"}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="none">Transcripts</SelectItem>
                {folders.map((f) => <SelectItem key={f.id} value={f.id}><FolderDot folder={f} /><span className="truncate">{f.name}</span></SelectItem>)}
              </SelectPopup>
            </Select>
            <Button size="icon-sm" variant="ghost-muted" aria-label="New recording folder" title="New folder" onClick={() => showDialog({ type: "edit", space: id, select: true })}><Icon icon={icons.folderAdd} /></Button>
          </div>
        )}
      </div>
      <TranscriptLibrary key={id} space={id} visible={library} />
      {!library && (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto @3xl/page:flex-row @3xl/page:overflow-hidden">
          <section className="flex min-w-0 shrink-0 flex-col items-center gap-6 px-5 py-8 @3xl/page:flex-1 @3xl/page:overflow-y-auto">
            <div className="my-auto flex w-full flex-col items-center gap-6">
              {(dictating || other || !day) && <h1 className="sr-only">Record</h1>}
              {dictating ? (
                <div className="flex flex-col items-center gap-4 py-8">
                  <p role="status" className="text-center text-muted-foreground">Finishing chat dictation…</p>
                  <Button variant="outline" onClick={cancelRecording}>Cancel</Button>
                </div>
              ) : other ? (
                <div className="flex flex-col items-center gap-4 py-8"><p className="type-heading">A recording is open in another space.</p>
                  <Button onClick={() => useNav.getState().selectSpace(info.space, "record")}>Return to recording</Button>
                </div>
              ) : (
                <>
                  {day && <div className="max-w-full space-y-1 text-center">
                    <p className="text-xs text-muted-foreground">{day.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</p>
                    <h1 className="truncate text-2xl font-semibold">{info?.title}</h1>
                  </div>}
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
                        <span className="flex items-center gap-3 text-sm text-muted-foreground" role="status">{dot}{status}</span>
                        {!starting && <span className="type-live text-[2.75rem] leading-tight font-medium tabular-nums">{clock(elapsed)}</span>}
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
                </>
              )}
            </div>
          </section>
          {here && !starting && <RecordingNotes live={live} />}
        </div>
      )}
      <ConfirmDialog open={discard} onOpenChange={setDiscard} title="Close recording?" confirm="Close" destructive onConfirm={cancelRecording}>
        Unsaved audio and notes will be lost. Any saved sections stay in Files.
      </ConfirmDialog>
    </div>
  );
}
