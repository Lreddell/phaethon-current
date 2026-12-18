import { useState } from "react";
import { SPEECH_LANGUAGES, SPEECH_MODEL_CHOICES, type SpeechStatus } from "#shared/speech";
import { cleanMessage, FieldError } from "@/components/errors";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/features/chat/lib/attachments";
import { Channel, invoke } from "@/lib/core";
import { useQuery } from "@/lib/query";
import { ConfirmDialog, EmptyRow, Row, SettingsGroup, Status } from "@/features/settings/ui";
import { SmallSelect } from "@/features/settings/life/shared";
import { SPEECH_STATUS, speechStatus } from "./api";

export function SpeechSetup() {
  const state = useQuery(SPEECH_STATUS, speechStatus);
  const [pending, setPending] = useState(false);
  const [downloaded, setDownloaded] = useState<number | null>(null);
  const [remove, setRemove] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = async (cmd: string, args?: Record<string, unknown>) => {
    setPending(true);
    setError(null);
    try { state.setData(await invoke<SpeechStatus>(cmd, args)); }
    catch (reason) { setError(cleanMessage(reason)); }
    finally { setPending(false); }
  };
  const download = async () => {
    setDownloaded(0);
    const progress = new Channel<number>((bytes) => setDownloaded(bytes));
    try { await change("speech_download", { onProgress: progress }); }
    finally {
      progress.close();
      setDownloaded(null);
    }
  };
  const view = state.data;
  return (
    <>
      <SettingsGroup label="Voice input">
        {view?.desktop ? (
          <>
            <Row label="On-device dictation"
              description={view.ready ? undefined : view.canPrepare ? `Downloads ${formatBytes(view.modelBytes)} the first time you record.` : view.reason}>
              <Status tone={view.ready ? "ready" : "neutral"}>{view.ready ? "Ready" : view.canPrepare ? "Prepares on first use" : "Unavailable"}</Status>
            </Row>
            {view.canPrepare ? <Row label="Speech model" description="Try Fast if transcription falls behind. It may miss more words.">
              <SmallSelect value={view.choice} label="Speech model" className="w-80" disabled={pending}
                options={SPEECH_MODEL_CHOICES.map(([value, label]) => ({
                  value,
                  // Show the model name, its label and the download size.
                  label: (
                    <span className="flex min-w-0 items-baseline gap-2">
                      <span className="min-w-0 truncate">{view.choiceNames[value]}</span>
                      <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{`${label} · ${formatBytes(view.choiceBytes[value])}`}</span>
                    </span>
                  ),
                }))}
                onChange={(model) => void change("speech_set_model", { model })} />
            </Row> : null}
            {view.canPrepare && view.fallback ? <Row label={view.fallback.older ? "A better model is available" : `${view.model} isn’t downloaded yet`}>
              {downloaded !== null
                ? <Status tone="busy">{`Downloading · ${formatBytes(downloaded)} of ${formatBytes(view.modelBytes)}`}</Status>
                : <Button size="xs" variant="ghost" disabled={pending} onClick={() => void download()}>{`Download (${formatBytes(view.modelBytes)})`}</Button>}
            </Row> : null}
            {view.canPrepare ? <Row label="Spoken language">
              <SmallSelect value={view.language} label="Spoken language" className="w-52" options={SPEECH_LANGUAGES.map(([value, label]) => ({ value, label }))} disabled={pending}
                onChange={(language) => void change("speech_set_language", { language })} />
            </Row> : null}
            {view.downloaded ? <Row label="Speech download">
              <Button size="xs" variant="ghost" disabled={pending} onClick={() => setRemove(true)}>Remove download</Button>
            </Row> : null}
          </>
        ) : <EmptyRow>{view?.reason ?? (state.error ? "Couldn’t load voice settings." : "Checking voice input…")}</EmptyRow>}
        {error ? <div className="px-3 py-2"><FieldError>{error}</FieldError></div> : null}
      </SettingsGroup>
      <ConfirmDialog open={remove} onOpenChange={setRemove} title="Remove speech download?" confirm="Remove"
        onConfirm={() => void change("speech_clear_setup")}>
        <p>Phaethon downloads the model again the next time you record.</p>
      </ConfirmDialog>
    </>
  );
}
