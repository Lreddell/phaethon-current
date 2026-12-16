import { useEffect, useRef, useState, type PointerEvent, type KeyboardEvent } from "react";
import { useReducedMotion } from "motion/react";

const clamp = (x: number, min: number, max: number) => Math.min(Math.max(x, min), max);
const tabsOf = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLElement>(':scope > [role="tab"]'));

/** The strip owns the gesture. Keep tab elements in place until drop so
 * dragging never remounts an editor, activates a preview or changes focus. */
export function useTabReorder(move?: (from: number, to: number) => void) {
  const reduce = useReducedMotion();
  const cancel = useRef<(() => void) | null>(null);
  const clearClickBlock = useRef<(() => void) | null>(null);
  const [announcement, setAnnouncement] = useState("");
  useEffect(
    () => () => {
      cancel.current?.();
      clearClickBlock.current?.();
    },
    [],
  );

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (!move || !event.isPrimary || event.button !== 0 || !(event.target instanceof Element) || event.target.closest("button,input,a")) return;
    const strip = event.currentTarget;
    const tab = event.target.closest<HTMLElement>('[role="tab"]');
    if (!tab) return;
    const tabs = tabsOf(strip);
    const from = tabs.indexOf(tab);
    if (from < 0 || tabs.length < 2) return;
    cancel.current?.();
    clearClickBlock.current?.();
    const { pointerId, clientX: start } = event;
    const scroll = strip.scrollLeft;
    const step = tabs[1]!.offsetLeft - tabs[0]!.offsetLeft;
    if (!step) return;
    const abort = new AbortController();
    const opts = { signal: abort.signal };
    let x = start, to = from, dragging = false, frame = 0;
    const draw = () => {
      frame = 0;
      const bounds = strip.getBoundingClientRect();
      const edge = x < bounds.left + 32 ? -1 : x > bounds.right - 32 ? 1 : 0;
      const before = strip.scrollLeft;
      if (edge) strip.scrollLeft += edge * 10;
      const dx = clamp(x - start + strip.scrollLeft - scroll, -from * step, (tabs.length - 1 - from) * step);
      tab.style.translate = dx + "px";
      const next = from + Math.round(dx / step);
      if (next !== to) {
        to = next;
        tabs.forEach((el, i) => {
          if (i !== from) el.style.translate = (i > from && i <= to ? -step : i < from && i >= to ? step : 0) + "px";
        });
      }
      if (before !== strip.scrollLeft) frame = requestAnimationFrame(draw);
    };
    const end = (commit = false, waitForPointerUp = false) => {
      abort.abort();
      cancel.current = null;
      cancelAnimationFrame(frame);
      if (!dragging) return;
      try {
        if (tab.hasPointerCapture(pointerId)) tab.releasePointerCapture(pointerId);
      } catch {}
      for (const el of tabs) {
        el.style.removeProperty("transition");
        el.style.removeProperty("translate");
      }
      tab.removeAttribute("data-reordering");
      // The pointerup that finished a drag (or follows an Escape cancel while held) may also synthesize a click.
      clearClickBlock.current?.();
      let timer = 0;
      const cleanupClick = () => {
        strip.removeEventListener("click", block, true);
        window.removeEventListener("pointerup", onUp, true);
        window.removeEventListener("pointercancel", onUp, true);
        window.removeEventListener("pointerdown", cleanupClick, true);
        clearTimeout(timer);
        if (clearClickBlock.current === cleanupClick) clearClickBlock.current = null;
      };
      const block = (e: MouseEvent) => {
        e.preventDefault();
        e.stopImmediatePropagation();
        cleanupClick();
      };
      const onUp = (e: globalThis.PointerEvent) => {
        if (e.pointerId !== pointerId) return;
        window.removeEventListener("pointerup", onUp, true);
        window.removeEventListener("pointercancel", onUp, true);
        clearTimeout(timer);
        timer = window.setTimeout(cleanupClick, 0);
      };
      strip.addEventListener("click", block, true);
      clearClickBlock.current = cleanupClick;
      if (waitForPointerUp) {
        window.addEventListener("pointerup", onUp, true);
        window.addEventListener("pointercancel", onUp, true);
        window.addEventListener("pointerdown", cleanupClick, true);
        timer = window.setTimeout(cleanupClick, 5000);
      } else {
        timer = window.setTimeout(cleanupClick, 0);
      }
      const same = tabsOf(strip);
      if (commit && from !== to && same.length === tabs.length && tabs.every((el, i) => el === same[i])) move(from, to);
    };
    const stop = () => end();
    cancel.current = stop;
    window.addEventListener("pointermove", (e) => {
      if (e.pointerId !== pointerId) return;
      x = e.clientX;
      if (!dragging) {
        if (Math.abs(x - start) < 5 || !tab.isConnected) return;
        dragging = true;
        try {
          tab.setPointerCapture(pointerId);
        } catch {}
        tab.dataset.reordering = "";
        if (!reduce) for (const el of tabs) if (el !== tab) el.style.transition = "translate 150ms var(--ease-out-soft)";
      }
      if (!frame) frame = requestAnimationFrame(draw);
    }, opts);
    window.addEventListener("pointerup", (e) => {
      if (e.pointerId !== pointerId) return;
      if (dragging) { x = e.clientX; cancelAnimationFrame(frame); draw(); }
      end(true);
    }, opts);
    window.addEventListener("pointercancel", stop, opts);
    window.addEventListener("blur", stop, opts);
    window.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (dragging) e.stopPropagation();
      end(false, true);
    }, { ...opts, capture: true });
  }

  function key(event: KeyboardEvent<HTMLDivElement>) {
    if (!move || !event.altKey || !event.shiftKey || !(event.target instanceof Element)) return;
    const tab = event.target.closest<HTMLElement>('[role="tab"]');
    if (!tab || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    const tabs = tabsOf(event.currentTarget);
    const from = tabs.indexOf(tab);
    event.preventDefault();
    event.stopPropagation();
    if (from < 0) return;
    const to = clamp(from + (event.key === "ArrowLeft" ? -1 : 1), 0, tabs.length - 1);
    if (to === from) return;
    move(from, to);
    const label = (tab.getAttribute("aria-label") || tab.textContent || "Tab").replace(/\s+/g, " ").trim();
    setAnnouncement(`Moved ${label} to position ${to + 1} of ${tabs.length}`);
    requestAnimationFrame(() => { tab.focus(); tab.scrollIntoView({ block: "nearest", inline: "nearest" }); });
  }
  return { onPointerDownCapture: begin, onKeyDownCapture: key, announcement };
}
