import { useEffect, useState, type RefObject } from "react";
import { moveChat } from "@/features/folders/folders";

const format = "application/x-phaethon-chat";
const SCROLL_STEP = 6;

/** Where a dragged conversation would land: a folder's id ("" out of its folder) and the drop zone under the pointer, for its highlight. */
export type DropTarget = { folder: string; zone: string };

/**
 * Dragging a conversation into a folder, or out of one onto the unfiled
 * groups. Drop zones carry `data-chat-folder` (the folder's id, "" for the
 * unfiled groups) and `data-drop-zone` (what to highlight); anything else
 * takes no drop. Listens on the scrolling viewport, since windowed rows can
 * leave the DOM during a drag. Never takes a thread or space id from an
 * external drop.
 */
export function useChatDrag(viewport: RefObject<HTMLDivElement | null>, space: string | null) {
  const [target, setTarget] = useState<DropTarget | null>(null);
  const [draggingFiled, setDraggingFiled] = useState(false);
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
      setTarget(null);
      setDraggingFiled(false);
    };
    /** The drop zone under the pointer; null where nothing takes a drop. */
    function zoneAt(event: DragEvent): DropTarget | null {
      const zone = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-chat-folder]") : null;
      if (!zone) return null;
      return { folder: zone.dataset.chatFolder ?? "", zone: zone.dataset.dropZone ?? "" };
    }
    el.addEventListener(
      "dragstart",
      (event) => {
        const row = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-drag-thread]") : null;
        const thread = row?.dataset.dragThread;
        if (!thread || row?.dataset.dragSpace !== space || !event.dataTransfer) return;
        source = { thread, folder: row.dataset.dragFolder ?? "", nonce: crypto.randomUUID() };
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(format, source.nonce);
        setDraggingFiled(!!source.folder);
      },
      opts,
    );
    el.addEventListener(
      "dragover",
      (event) => {
        if (!source || !event.dataTransfer?.types.includes(format)) return;
        const at = zoneAt(event);
        const bounds = el.getBoundingClientRect();
        if (event.clientY < bounds.top + 30) setScrollDir(-1);
        else if (event.clientY > bounds.bottom - 30) setScrollDir(1);
        else setScrollDir(0);
        // Its own folder (or the unfiled groups, for an unfiled one) is where it already is.
        const next = at && at.folder !== source.folder ? at : null;
        setTarget((cur) => (cur?.folder === next?.folder && cur?.zone === next?.zone ? cur : next));
        if (!next) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      },
      opts,
    );
    el.addEventListener(
      "dragleave",
      (e) => {
        if (!(e.relatedTarget instanceof Node) || !el.contains(e.relatedTarget)) {
          setTarget(null);
          stopScroll();
        }
      },
      opts,
    );
    el.addEventListener(
      "drop",
      (event) => {
        if (!source || event.dataTransfer?.getData(format) !== source.nonce) return;
        event.preventDefault();
        const { thread, folder: from } = source;
        const at = zoneAt(event);
        finish();
        if (!at || at.folder === from) return;
        void moveChat(space, thread, at.folder);
      },
      opts,
    );
    window.addEventListener("dragend", finish, { ...opts, capture: true });
    window.addEventListener("drop", finish, opts);
    window.addEventListener("blur", finish, opts);
    return () => {
      controller.abort();
      finish();
    };
  }, [viewport, space]);
  return { target, draggingFiled };
}
