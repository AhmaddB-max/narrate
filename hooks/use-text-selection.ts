"use client";

import { useEffect, useState, type RefObject } from "react";

export interface TextSelectionInfo {
  text: string;
  rect: DOMRect;
  /** Segment index of the sentence where the selection starts, if any. */
  startSegment: number | null;
}

function segmentOf(node: Node | null): number | null {
  const el = node instanceof Element ? node : node?.parentElement;
  const seg = el?.closest("[data-seg]")?.getAttribute("data-seg");
  return seg != null ? Number(seg) : null;
}

/** Tracks a non-empty text selection inside `container`, settling after the pointer is released. */
export function useTextSelection(container: RefObject<HTMLElement | null>) {
  const [selection, setSelection] = useState<TextSelectionInfo | null>(null);

  useEffect(() => {
    let pointerDown = false;
    let frame = 0;

    const read = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const sel = window.getSelection();
        const root = container.current;
        if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !root) return setSelection(null);
        const range = sel.getRangeAt(0);
        if (!root.contains(range.commonAncestorContainer)) return setSelection(null);
        const text = sel.toString().replace(/\s+/g, " ").trim();
        if (text.length < 2) return setSelection(null);
        const rects = range.getClientRects();
        const rect = rects.length ? rects[0] : range.getBoundingClientRect();
        setSelection({ text, rect, startSegment: segmentOf(range.startContainer) });
      });
    };
    const onChange = () => {
      if (!pointerDown) read();
    };
    const onDown = () => {
      pointerDown = true;
    };
    const onUp = () => {
      pointerDown = false;
      read();
    };
    const onScroll = () => {
      if (window.getSelection()?.isCollapsed === false) read();
    };

    document.addEventListener("selectionchange", onChange);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("pointerup", onUp);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", onChange);
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("pointerup", onUp);
      window.removeEventListener("scroll", onScroll);
    };
  }, [container]);

  return selection;
}
