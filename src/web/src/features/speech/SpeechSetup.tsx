import { useState } from "react";
import { SPEECH_LANGUAGES, type SpeechStatus } from "#shared/speech";
import { cleanMessage, FieldError } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { invoke } from "@/lib/core";
import { platform } from "@/lib/platform";
import { useQuery } from "@/lib/query";
import { ConfirmDialog, EmptyRow, Row, SettingsGroup, Status } from "@/features/settings/ui";
import { SmallSelect } from "@/features/settings/life/shared";
import { SPEECH_STATUS, speechStatus } from "./api";

export function SpeechSetup() {
  const state = useQuery(SPEECH_STATUS, speechStatus);
  const [pending, setPending] = useState(false);
  const [remove, setRemove] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = async (cmd: string, args?: Record<string, unknown>) => {
    setPending(true);
    setError(null);
    try { state.setData(await invoke<SpeechStatus>(cmd, args)); }
    catch (reason) { setError(cleanMessage(reason)); }
    finally { setPending(false); }
  };
  const view = state.data;
  const os = platform();
  const hint = os === "darwin" ? "You can also use your Mac Dictation shortcut in the message box."
    : os === "win32" ? "You can also press Win+H in the message box to use Windows voice typing." : undefined;
  return (
    <>
      <SettingsGroup label="Voice input" note={hint}>
        {view?.desktop ? (
          <>
            <Row label={<span className="flex items-center gap-3"><Icon icon={icons.mic} className="size-4 text-muted-foreground" />On-device dictation</span>}
              description={view.ready ? "Record from the message box. Audio stays on this device." : view.canPrepare
                ? "Downloads a small speech model the first time you record. Audio stays on this device." : view.reason}>
              <Status tone={view.ready ? "ready" : "neutral"}>{view.ready ? "Ready" : view.canPrepare ? "Prepares on first use" : "Unavailable"}</Status>
            </Row>
            {view.canPrepare ? <Row label="Spoken language">
              <SmallSelect value={view.language} label="Spoken language" className="w-52" options={SPEECH_LANGUAGES.map(([value, label]) => ({ value, label }))} disabled={pending}
                onChange={(language) => void change("speech_set_language", { language })} />
            </Row> : null}
            {view.modelInstalled ? <Row label="Speech download" description="Phaethon will fetch it again if you record.">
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
