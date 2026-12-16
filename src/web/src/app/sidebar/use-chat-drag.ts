import { useEffect, useState, type RefObject } from "react";
import { errorText, invoke } from "@/lib/core";
import { invalidate } from "@/lib/query";
import { toast } from "@/components/toast";
import { expand, foldersKey } from "@/features/record/folders";

const format = "application/x-phaethon-chat";
const SCROLL_STEP = 6;

/** Delegate to the scrolling viewport: virtualized rows can leave the DOM
 * during a drag. Never take a thread or space id from an external drop. */
export function useChatDrag(viewport: RefObject<HTMLDivElement | null>, space: string | null) {
  const [target, setTarget] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [canUnfile, setCanUnfile] = useState(false);
  useEffect(() => {
    const el = viewport.current;
    if (!el || !space) return;
    let source: { thread: string; folder: string; nonce: string } | null = null;
    let scrollDir = 0;
    let scrollRaf = 0;
    const controller = new AbortController();
    const opts = { signal: controller.signal };
    const stopScroll = () => {
      scrollDir = 0;
      if (scrollRaf) {
        cancelAnimationFrame(scrollRaf);
        scrollRaf = 0;
      }
    };
    const stepScroll = () => {
      scrollRaf = 0;
      if (!source || !scrollDir) return;
      el.scrollBy(0, scrollDir * SCROLL_STEP);
      scrollRaf = requestAnimationFrame(stepScroll);
    };
    const setScrollDir = (dir: number) => {
      scrollDir = dir;
      if (dir && !scrollRaf) scrollRaf = requestAnimationFrame(stepScroll);
      else if (!dir) stopScroll();
    };
    const finish = () => {
      stopScroll();
      source = null;
      setDragging(false);
      setCanUnfile(false);
      setTarget(null);
    };
    function folder(event: DragEvent) {
      return event.target instanceof Element ? event.target.closest<HTMLElement>("[data-chat-folder]")?.dataset.chatFolder ?? "" : "";
    }
    el.addEventListener("dragstart", (event) => {
      const row = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-drag-thread]") : null;
      const thread = row?.dataset.dragThread;
      if (!thread || row?.dataset.dragSpace !== space || !event.dataTransfer) return;
      const currentFolder = row.dataset.dragFolder ?? row.closest<HTMLElement>("[data-chat-folder]")?.dataset.chatFolder ?? "";
      source = { thread, folder: currentFolder, nonce: crypto.randomUUID() };
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData(format, source.nonce);
      setDragging(true);
      setCanUnfile(!!currentFolder);
    }, opts);
    el.addEventListener("dragover", (event) => {
      if (!source || !event.dataTransfer?.types.includes(format)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      const id = folder(event);
      setTarget(id === source.folder ? null : id);
      const onUnfile = event.target instanceof Element && !!event.target.closest("[data-chat-unfile]");
      const bounds = el.getBoundingClientRect();
      if (!onUnfile && event.clientY < bounds.top + 30) setScrollDir(-1);
      else if (event.clientY > bounds.bottom - 30) setScrollDir(1);
      else setScrollDir(0);
    }, opts);
    el.addEventListener("dragleave", (e) => {
      if (!(e.relatedTarget instanceof Node) || !el.contains(e.relatedTarget)) {
        setTarget(null);
        stopScroll();
      }
    }, opts);
    el.addEventListener("drop", (event) => {
      if (!source || event.dataTransfer?.getData(format) !== source.nonce) return;
      event.preventDefault();
      const { thread, folder: fromFolder } = source;
      const id = folder(event);
      finish();
      if (id === fromFolder) return;
      void invoke("folder_move_chat", { space, thread, folder: id }).then(() => {
        if (id) expand(space, id);
        invalidate(foldersKey(space));
      }, (e) => toast.error("Couldn’t move conversation", errorText(e)));
    }, opts);
    window.addEventListener("dragend", finish, { ...opts, capture: true });
    window.addEventListener("drop", finish, opts);
    window.addEventListener("blur", finish, opts);
    return () => { controller.abort(); finish(); };
  }, [viewport, space]);
  return { target, dragging, canUnfile };
}
