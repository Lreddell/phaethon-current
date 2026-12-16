import { useEffect, useRef, type PointerEvent, type KeyboardEvent } from "react";
import { useReducedMotion } from "motion/react";

const clamp = (x: number, min: number, max: number) => Math.min(Math.max(x, min), max);
const tabsOf = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLElement>(':scope > [role="tab"]'));

/** The strip owns the gesture. Keep tab elements in place until drop so
 * dragging never remounts an editor, activates a preview or changes focus. */
export function useTabReorder(move?: (from: number, to: number) => void) {
  const reduce = useReducedMotion();
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => () => cancel.current?.(), []);

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (!move || !event.isPrimary || event.button !== 0 || !(event.target instanceof Element) || event.target.closest("button,input,a")) return;
    const strip = event.currentTarget;
    const tab = event.target.closest<HTMLElement>('[role="tab"]');
    if (!tab) return;
    const tabs = tabsOf(strip);
    const from = tabs.indexOf(tab);
    if (from < 0 || tabs.length < 2) return;
    cancel.current?.();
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
    const end = (commit = false) => {
      abort.abort();
      cancel.current = null;
      cancelAnimationFrame(frame);
      if (!dragging) return;
      if (tab.hasPointerCapture(pointerId)) tab.releasePointerCapture(pointerId);
      for (const el of tabs) {
        el.style.removeProperty("transition");
        el.style.removeProperty("translate");
      }
      tab.removeAttribute("data-reordering");
      // The pointerup that finished a drag may also synthesize a click.
      const block = (e: MouseEvent) => { e.preventDefault(); e.stopImmediatePropagation(); };
      strip.addEventListener("click", block, true);
      setTimeout(() => strip.removeEventListener("click", block, true), 0);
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
        tab.setPointerCapture(pointerId);
        tab.dataset.reordering = "";
        if (!reduce) for (const el of tabs) if (el !== tab) el.style.transition = "translate 150ms ease-out";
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
      if (e.key === "Escape") { e.stopPropagation(); stop(); }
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
    move(from, clamp(from + (event.key === "ArrowLeft" ? -1 : 1), 0, tabs.length - 1));
    requestAnimationFrame(() => { tab.focus(); tab.scrollIntoView({ block: "nearest", inline: "nearest" }); });
  }
  return { onPointerDownCapture: begin, onKeyDownCapture: key };
}
