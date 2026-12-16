"use client";

import { BookmarkPlusIcon, ChevronDownIcon, CopyIcon, PlayIcon, SpeechIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip } from "@/components/ui/tooltip";
import type { TextSelectionInfo } from "@/hooks/use-text-selection";
import { STYLE_ICONS } from "@/lib/explain/icons";
import { EXPLANATION_STYLES, getStyle, type ExplanationStyleId } from "@/lib/explain/styles";

/** Floating actions for a text selection: explain (in any style), play from here, bookmark, copy. */
export function SelectionToolbar({
  selection,
  defaultStyle,
  onExplain,
  onPlayFrom,
  onBookmark,
  onCopy,
  onFixPronunciation,
}: {
  selection: TextSelectionInfo | null;
  defaultStyle: ExplanationStyleId;
  onExplain: (style: ExplanationStyleId) => void;
  onPlayFrom: (segment: number) => void;
  onBookmark: (segment: number) => void;
  onCopy: () => void;
  /** Offered when a single word is selected. */
  onFixPronunciation: (word: string) => void;
}) {
  const style = getStyle(defaultStyle);
  const DefaultIcon = STYLE_ICONS[style.id];

  let pos: { top: number; left: number; below: boolean } | null = null;
  if (selection) {
    const below = selection.rect.top < 120;
    pos = {
      top: below ? selection.rect.bottom + 10 : selection.rect.top - 10,
      left: Math.min(Math.max(selection.rect.left + selection.rect.width / 2, 190), (typeof window !== "undefined" ? window.innerWidth : 1200) - 190),
      below,
    };
  }

  return (
    <AnimatePresence>
      {selection && pos && (
        <motion.div
          key="toolbar"
          role="toolbar"
          aria-label="Selection actions"
          initial={{ opacity: 0, y: pos.below ? -4 : 4, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.1 } }}
          transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
          className="fixed z-40 flex items-center gap-0.5 rounded-xl border bg-popover p-1 shadow-[var(--shadow-float)]"
          style={{ top: pos.top, left: pos.left, translate: pos.below ? "-50% 0" : "-50% -100%" }}
          onPointerDown={(e) => e.preventDefault() /* keep the selection alive */}
        >
          <div className="flex items-center">
            <Button size="sm" className="rounded-r-none rounded-l-lg" onClick={() => onExplain(style.id)}>
              <DefaultIcon />
              {style.action}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" className="rounded-l-none rounded-r-lg border-l border-primary-foreground/20 px-2" aria-label="Choose explanation style">
                  <ChevronDownIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-64" onCloseAutoFocus={(e) => e.preventDefault()}>
                <DropdownMenuLabel>Explain in the style of</DropdownMenuLabel>
                {EXPLANATION_STYLES.map((s, i) => {
                  const Icon = STYLE_ICONS[s.id];
                  return (
                    <DropdownMenuItem key={s.id} onSelect={() => onExplain(s.id)} className="items-start py-2">
                      <Icon className="mt-0.5" />
                      <span className="flex-1">
                        <span className="block font-medium">{s.label}</span>
                        <span className="block text-xs text-muted-foreground">{s.blurb}</span>
                      </span>
                      <Kbd>{i + 1}</Kbd>
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          {selection.startSegment != null && (
            <>
              <Tooltip label="Read from here">
                <Button variant="quiet" size="icon-sm" aria-label="Read from here" onClick={() => onPlayFrom(selection.startSegment!)}>
                  <PlayIcon />
                </Button>
              </Tooltip>
              <Tooltip label="Bookmark">
                <Button variant="quiet" size="icon-sm" aria-label="Bookmark this sentence" onClick={() => onBookmark(selection.startSegment!)}>
                  <BookmarkPlusIcon />
                </Button>
              </Tooltip>
            </>
          )}
          {/^[\p{L}\p{N}'’-]{1,40}$/u.test(selection.text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")) && (
            <Tooltip label="Fix pronunciation">
              <Button variant="quiet" size="icon-sm" aria-label="Fix pronunciation" onClick={() => onFixPronunciation(selection.text)}>
                <SpeechIcon />
              </Button>
            </Tooltip>
          )}
          <Tooltip label="Copy">
            <Button variant="quiet" size="icon-sm" aria-label="Copy selection" onClick={onCopy}>
              <CopyIcon />
            </Button>
          </Tooltip>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
