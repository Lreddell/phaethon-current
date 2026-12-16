import { motion, useReducedMotion } from "motion/react";
import { useViewActive } from "@/app/Header";
import { useRecording } from "./session";

/** The only artwork on Record. Blend the existing sky palette on a clipped disc;
 * audio changes the waterline and radius, never the size of the page layout. */
export function Orb() {
  const onScreen = useViewActive();
  const reduced = useReducedMotion();
  const level = useRecording((s) => onScreen && !reduced ? s.level : 0);
  const phase = useRecording((s) => s.phase);
  const active = phase === "recording";
  const moving = onScreen && !reduced && phase !== "paused" && phase !== "failed";
  const duration = active ? 6 : phase === "saving" || phase === "starting" ? 3 : 18;
  return (
    <div aria-hidden className="relative grid size-[clamp(9rem,35vh,18rem)] max-w-full place-items-center @max-sm/page:size-36">
      <motion.div className="absolute inset-2 rounded-full bg-primary blur-3xl" animate={{ opacity: active ? 0.16 + level * 0.24 : 0.09 }} />
      <motion.div className="relative size-4/5 overflow-hidden rounded-full" initial={false}
        style={{ background: "linear-gradient(160deg, var(--art-sky-4), var(--art-sky-1) 25%, var(--primary) 62%, var(--art-sky-3))" }}
        animate={{ scale: 1 + level * 0.12, opacity: phase === "paused" ? 0.55 : 1 }}
        transition={{ type: "spring", stiffness: 420, damping: 36 }}>
        <motion.div className="absolute -inset-1/4"
          style={{ background: "radial-gradient(ellipse at 60% 32%, var(--art-sky-2), transparent 36%), radial-gradient(ellipse at 31% 37%, var(--color-white), transparent 31%), radial-gradient(ellipse at 65% 70%, var(--primary), transparent 58%)" }}
          animate={{ rotate: moving ? [0, 360] : 0 }} transition={{ duration, repeat: Infinity, ease: "linear" }} />
        <motion.div className="absolute inset-0" animate={{ y: -level * 24 }} transition={{ duration: 0.14 }}>
          <motion.svg viewBox="0 0 300 100" preserveAspectRatio="none" className="absolute top-0 h-full w-[300%]"
            animate={{ x: moving ? ["0%", "-33.333%"] : "0%" }} transition={{ duration: duration / 2, ease: "linear", repeat: Infinity }}>
            <path fill="var(--art-sky-0)" opacity="0.75" d="M0 55q25 -27 50 0t50 0t50 0t50 0t50 0t50 0V120H0Z" />
            <path fill="var(--art-sky-4)" d="M0 65q25 19 50 0t50 0t50 0t50 0t50 0t50 0V120H0Z" />
            <path fill="var(--art-sky-3)" d="M0 95q25 -31 50 0t50 0t50 0t50 0t50 0t50 0V120H0Z" />
          </motion.svg>
        </motion.div>
        <div className="absolute inset-0 backdrop-blur-sm" style={{ background: "radial-gradient(circle at 46% 33%, transparent 39%, color-mix(in oklab, var(--primary) 28%, transparent) 65%, var(--art-sky-4) 82%)" }} />
      </motion.div>
    </div>
  );
}
