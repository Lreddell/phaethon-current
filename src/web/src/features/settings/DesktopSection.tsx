import { useEffect, useState } from "react";
import type { ExplorerSelection, ExplorerStatus } from "#shared/explorer";
import { useNav } from "@/app/store";
import { cleanMessage } from "@/components/errors";
import { StartTruncate } from "@/components/truncate";
import { toast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/features/chat/lib/attachments";
import { Channel, invoke, onCoreStatus } from "@/lib/core";
import { SpaceSelect, useSpaceList } from "./life/shared";
import { EmptyRow, Loader, Row, SettingsGroup, SwitchRow, useLoad, type Loaded } from "./ui";
import { WindowAutomation } from "./WindowAutomation";

/**
 * Settings › Desktop integrations (Windows): files sent from File Explorer's
 * Send to menu, waiting to be copied into a space; the Send to shortcut
 * itself; and controlling another app's window.
 */

type ReviewedExplorerSelection = Omit<ExplorerSelection, "files"> & {
  files: (ExplorerSelection["files"][number] & { dir?: string })[];
};
type DesktopState = { link: ExplorerStatus; selection: ReviewedExplorerSelection | null; automation: boolean };

// The section's parts load together, so nothing arrives late and pushes the rest down.
const loadDesktop = async (): Promise<DesktopState> => {
  const [link, selection, automation] = await Promise.all([
    invoke<ExplorerStatus>("explorer_status"),
    invoke<ReviewedExplorerSelection | null>("explorer_pending"),
    invoke<{ available: boolean }>("window_automation_status"),
  ]);
  return { link, selection, automation: automation.available };
};

function skippedText(selection: ReviewedExplorerSelection): string | null {
  const n = selection.skipped;
  if (!n) return null;
  return `${n === 1 ? "1 item was" : `${n} items were`} skipped: Phaethon copies up to 20 local files, 256 MB in all.`;
}

function ReviewFiles({ selection, state }: { selection: ReviewedExplorerSelection; state: Loaded<DesktopState> }) {
  const spaces = useSpaceList();
  const [space, setSpace] = useState<string | null>(null);
  const [busy, setBusy] = useState<"copy" | "dismiss" | null>(null);
  const note = [selection.reason, skippedText(selection)].filter(Boolean).join(" ");

  const finish = async (copy: boolean) => {
    setBusy(copy ? "copy" : "dismiss");
    try {
      if (copy && space) {
        const result = await invoke<{ files: number }>("explorer_import", { id: selection.id, space });
        toast.success(result.files === 1 ? "File copied" : `${result.files} files copied`);
        await state.reload();
        useNav.getState().selectSpace(space, "files");
      } else {
        await invoke("explorer_dismiss", { id: selection.id });
        await state.reload();
      }
    } catch (e) {
      toast.error(copy ? "Couldn’t copy the files" : "Couldn’t dismiss the files", cleanMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <SettingsGroup
      label="Files from File Explorer"
      action={
        <>
          <Button size="xs" variant="ghost-muted" disabled={busy !== null} pending={busy === "dismiss"} onClick={() => void finish(false)}>
            Dismiss
          </Button>
          {selection.files.length ? (
            <Button size="xs" variant="ghost" disabled={!space || busy !== null} pending={busy === "copy"} onClick={() => void finish(true)}>
              Copy to space
            </Button>
          ) : null}
        </>
      }
      note={note || undefined}
    >
      {selection.files.length ? (
        <>
          {selection.files.map((file, index) => (
            <Row key={index} label={file.name} description={file.dir ? <StartTruncate value={file.dir} className="font-mono" /> : undefined}>
              <span className="type-meta">{formatBytes(file.size)}</span>
            </Row>
          ))}
          <Row label="Copy to">
            <SpaceSelect label="Space" value={space} spaces={spaces} disabled={busy !== null} onChange={setSpace} />
          </Row>
        </>
      ) : (
        <EmptyRow>No files can be copied.</EmptyRow>
      )}
    </SettingsGroup>
  );
}

function SendTo({ link, state }: { link: ExplorerStatus; state: Loaded<DesktopState> }) {
  const [pending, setPending] = useState<"switch" | "fix" | "toggle" | null>(null);

  const change = async (which: "switch" | "fix" | "toggle", enabled: boolean) => {
    const before = state.data;
    if (!before) return;
    // The switch holds its new position while it saves.
    if (which === "switch") state.setData({ ...before, link: { state: enabled ? "active" : "off" } });
    setPending(which);
    try {
      const next = await invoke<ExplorerStatus>("explorer_set", { enabled });
      state.setData({ ...before, link: next });
      await state.reload();
    } catch (e) {
      state.setData(before);
      toast.error("Couldn’t save that change", cleanMessage(e));
    } finally {
      setPending(null);
    }
  };

  if (link.state === "unsupported" || link.state === "active" || link.state === "off") {
    return (
      <SettingsGroup label="File Explorer" note={link.state === "unsupported" ? "Needs the installed Phaethon app for Windows." : undefined}>
        <SwitchRow
          label="Send to Phaethon"
          checked={link.state === "active"}
          disabled={link.state === "unsupported"}
          pending={pending === "switch"}
          onCheckedChange={(enabled) => void change("switch", enabled)}
        />
      </SettingsGroup>
    );
  }
  // The shortcut is broken (repair) or couldn't be checked (unavailable): the reason, then a way out.
  return (
    <SettingsGroup label="File Explorer">
      <Row label="Send to Phaethon" description={link.reason}>
        {link.state === "repair" ? (
          <Button size="xs" variant="outline" disabled={pending !== null} pending={pending === "fix"} onClick={() => void change("fix", true)}>
            Fix
          </Button>
        ) : null}
        <Button size="xs" variant="outline" disabled={pending !== null} pending={pending === "toggle"} onClick={() => void change("toggle", link.state !== "repair")}>
          {link.state === "repair" ? "Remove shortcut" : "Add shortcut"}
        </Button>
      </Row>
    </SettingsGroup>
  );
}

type OpenEvent = { kind: string; target?: { kind: string; section?: string } };

/** Files sent from File Explorer open this section; while it's on screen, read them again when the next ones arrive. */
function useExplorerArrivals(reload: () => Promise<void>) {
  useEffect(() => {
    void reload();
    let ch: Channel<OpenEvent> | undefined;
    const listen = () => {
      ch?.close();
      ch = new Channel<OpenEvent>((e) => {
        if (e.kind === "open" && e.target?.kind === "settings" && e.target.section === "desktop") void reload();
      });
      void invoke("app_events", { onEvent: ch }).catch(() => {});
    };
    listen();
    // A restarted core has forgotten the subscription.
    let lost = false;
    const stop = onCoreStatus((status) => {
      if (status === "lost") lost = true;
      if (status === "open" && lost) {
        lost = false;
        listen();
        void reload();
      }
    });
    return () => {
      stop();
      ch?.close();
    };
  }, [reload]);
}

export function DesktopSection() {
  const state = useLoad(loadDesktop, [], "explorer:desktop");
  useExplorerArrivals(state.reload);

  return (
    <Loader state={state} errorTitle="Couldn’t check the desktop integrations">
      {(value) => (
        <>
          {value.selection ? <ReviewFiles key={value.selection.id} selection={value.selection} state={state} /> : null}
          <SendTo link={value.link} state={state} />
          <WindowAutomation available={value.automation} />
        </>
      )}
    </Loader>
  );
}
