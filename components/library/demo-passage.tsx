"use client";

import { useEffect, useState } from "react";
import { useReducedMotion } from "motion/react";

/**
 * Hero demo: a passage being narrated, with the highlighter moving sentence by
 * sentence — the product's core moment, shown rather than described.
 */
const SENTENCES = [
  "The lighthouse stood at the edge of the world, or so it seemed to Mara when she first arrived.",
  "Its white tower rose from the black rocks like a finger raised in warning.",
  "Every evening she watched the keeper light the lamp, and every night the beam swept the water clean.",
];

export function DemoPassage() {
  const [active, setActive] = useState(0);
  const reduce = useReducedMotion();
  useEffect(() => {
    if (reduce) return;
    const t = setInterval(() => setActive((a) => (a + 1) % SENTENCES.length), 2800);
    return () => clearInterval(t);
  }, [reduce]);

  return (
    <figure className="relative">
      <div className="rounded-xl border bg-card px-7 pt-7 pb-6 shadow-[var(--shadow-float)] sm:px-9 sm:pt-9">
        <p className="font-serif text-[13px] text-muted-foreground italic">Chapter One: The Lighthouse</p>
        <p className="reader-prose mt-4 [--reader-leading:1.75] [--reader-size:18px] sm:[--reader-size:19px]">
          {SENTENCES.map((s, i) => (
            <span key={i}>
              <span className="seg cursor-default hover:bg-transparent" data-active={i === active}>
                {s}
              </span>{" "}
            </span>
          ))}
        </p>
        <div className="mt-6 flex items-center gap-3 border-t pt-4" aria-hidden="true">
          <span className="flex size-8 items-center justify-center rounded-full bg-primary text-primary-foreground">
            <svg viewBox="0 0 12 12" className="size-3">
              <rect x="2.5" y="2" width="2.4" height="8" rx="0.8" fill="currentColor" />
              <rect x="7.1" y="2" width="2.4" height="8" rx="0.8" fill="currentColor" />
            </svg>
          </span>
          <div className="h-1 flex-1 overflow-hidden rounded-full bg-foreground/10">
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-700 ease-out"
              style={{ width: `${18 + active * 9}%` }}
            />
          </div>
          <span className="text-xs text-muted-foreground tabular-nums">1.0×</span>
        </div>
      </div>
      <figcaption className="mt-3 px-1 text-[13px] text-muted-foreground">
        Page numbers, running heads and the footnote marker after “lamp” were removed before narration.
      </figcaption>
    </figure>
  );
}
