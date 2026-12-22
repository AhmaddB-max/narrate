"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownToLineIcon,
  ArrowLeftIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EyeOffIcon,
  FilePenLineIcon,
  KeyboardIcon,
  MonitorIcon,
  MoonIcon,
  MoreHorizontalIcon,
  PanelLeftIcon,
  Settings2Icon,
  SpeechIcon,
  SunIcon,
} from "lucide-react";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import { SettingsDialog } from "@/components/settings/settings-dialog";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip } from "@/components/ui/tooltip";
import { useBook } from "@/hooks/use-book";
import { useHydrated } from "@/hooks/use-hydrated";
import { useTextSelection } from "@/hooks/use-text-selection";
import { EXPLANATION_STYLES, type ExplanationStyleId } from "@/lib/explain/styles";
import { usePlayerStore } from "@/lib/store/player-store";
import { useProgressStore } from "@/lib/store/progress-store";
import { RATE_MAX, RATE_MIN, useSettingsStore } from "@/lib/store/settings-store";
import { buildNarrationIndex, positionFor, resolvePosition, type NarrationIndex } from "@/lib/text/narration";
import { narrator } from "@/lib/tts/controller";
import { nativeNarration } from "@/lib/tts/native/driver";
import { isNativeApp } from "@/lib/platform/native";
import { cn, copyText, isTypingTarget } from "@/lib/utils";
import { hrefFor, takeIntent } from "@/lib/router";
import type { Bookmark } from "@/types/book";
import { markWord } from "./mark-word";
import { ChapterText } from "./chapter-text";
import { ContentsPanel } from "./contents-panel";
import { ExplanationPanel, type ExplainTarget } from "./explanation-panel";
import { NowPlaying } from "./now-playing";
import { OfflineButton } from "./offline-button";
import { PlayerBar } from "./player-bar";
import { PronunciationDialog } from "./pronunciation-dialog";
import { SelectionToolbar } from "./selection-toolbar";
import { ShortcutsDialog } from "./shortcuts-dialog";

const HEADER_H = 56;
const PLAYER_H = 73;
const WIDTHS = { narrow: "32em", normal: "36em", wide: "42em" } as const;
const EMPTY_BOOKMARKS: Bookmark[] = [];

export function ReaderView({ id }: { id: string }) {
  const hydrated = useHydrated();
  const [intent] = useState(takeIntent);
  const { book, status, updateBook } = useBook(id);
  const index = useMemo(() => (book ? buildNarrationIndex(book) : null), [book]);

  const settings = useSettingsStore();
  const bookmarks = useProgressStore((s) => s.bookmarks[id] ?? EMPTY_BOOKMARKS);
  const addBookmark = useProgressStore((s) => s.addBookmark);
  const removeBookmark = useProgressStore((s) => s.removeBookmark);
  const setProgress = useProgressStore((s) => s.setProgress);
  const setLastOpened = useProgressStore((s) => s.setLastOpened);
  const playerIndex = usePlayerStore((s) => s.index);
  const playerError = usePlayerStore((s) => s.error);

  const [viewChapter, setViewChapter] = useState(0);
  const [contentsOpen, setContentsOpen] = useState(() => typeof window !== "undefined" && window.matchMedia("(min-width: 1280px)").matches);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [explainOpen, setExplainOpen] = useState(false);
  const [explainTarget, setExplainTarget] = useState<ExplainTarget | null>(null);
  const [explainStyle, setExplainStyle] = useState<ExplanationStyleId>(settings.defaultStyle);
  const [detached, setDetached] = useState(false);
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false);
  /** The word being given a pronunciation fix ("" to type one), or null when the dialog is closed. */
  const [fixWord, setFixWord] = useState<string | null>(null);
  const { setTheme } = useTheme();
  const wordHighlight = useSettingsStore((s) => s.wordHighlight);
  /** On a small screen the contents lie over the page, so opening something else puts them away. */
  const closeOverlaidContents = () => {
    if (!window.matchMedia("(min-width: 1280px)").matches) setContentsOpen(false);
  };

  const proseRef = useRef<HTMLDivElement>(null);
  /** Holds the marks behind the spoken word (React leaves its contents alone). */
  const wordLayerRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const loadedIndex = useRef<NarrationIndex | null>(null);
  const activeEl = useRef<HTMLElement | null>(null);
  const detachTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selection = useTextSelection(proseRef);

  useEffect(() => {
    if (book) document.title = `${book.title} · Narrate`;
  }, [book]);

  // ── Highlighting (direct DOM writes: no React re-render per sentence) ─────
  const applyHighlight = useCallback(
    (opts: { scroll?: boolean } = {}) => {
      const root = proseRef.current;
      const { index: i, word, status: st, bookId } = usePlayerStore.getState();
      if (!root || bookId !== id) return;
      const el = root.querySelector<HTMLElement>(`[data-seg="${i}"]`);
      if (activeEl.current && activeEl.current !== el) activeEl.current.removeAttribute("data-active");
      activeEl.current = el;
      el?.setAttribute("data-active", "true");

      if (wordLayerRef.current) markWord(wordLayerRef.current, st === "playing" ? el : null, word);

      if (opts.scroll && el && useSettingsStore.getState().followNarration) {
        const r = el.getBoundingClientRect();
        const top = HEADER_H + 16;
        const bottom = window.innerHeight - PLAYER_H - 16;
        const zoneBottom = top + (bottom - top) * 0.62;
        if (r.top < top || r.bottom > zoneBottom) {
          const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          window.scrollTo({ top: window.scrollY + r.top - (top + (bottom - top) * 0.28), behavior: reduce ? "auto" : "smooth" });
        }
      }
    },
    [id],
  );

  // ── Load the book into the narrator (and re-index after edits) ────────────
  useEffect(() => {
    if (!index || !book) return;
    if (loadedIndex.current === null) {
      const start = resolvePosition(index, useProgressStore.getState().progress[id]?.position);
      narrator.load(id, index, start, {
        title: book.title,
        author: book.author,
        chapterTitles: book.chapters.map((c) => c.title),
      });
      loadedIndex.current = index;
      setLastOpened(id);
      const startChapter = index.segments[start]?.chapterIndex ?? Math.max(0, book.chapters.findIndex((c) => c.included));
      setViewChapter(startChapter);
      requestAnimationFrame(() => applyHighlight({ scroll: true }));
      if (intent.play) narrator.play();
      // From the library on the Mac: "Prepare whole book now" (after the book is handed to the native side).
      if (intent.prepare && isNativeApp()) nativeNarration.prepareBook(id);
    } else if (loadedIndex.current !== index) {
      const pos = positionFor(loadedIndex.current, usePlayerStore.getState().index);
      narrator.reindex(index, resolvePosition(index, pos ?? undefined));
      loadedIndex.current = index;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index]);

  useEffect(
    () => () => {
      narrator.unload();
      loadedIndex.current = null;
    },
    [],
  );

  // ── Persist progress as narration moves ───────────────────────────────────
  // Also when the page is hidden or closed, and whenever the narrator recovers
  // from a stall, so after any crash the book reopens at the right sentence.
  useEffect(() => {
    if (!index || !book) return;
    const save = (i: number, status: string) => {
      const pos = positionFor(index, i);
      if (!pos) return;
      const seg = index.segments[i];
      setProgress(id, {
        position: pos,
        percent: status === "ended" ? 1 : index.totalWords ? index.wordsBefore[i] / index.totalWords : 0,
        chapterTitle: seg ? book.chapters[seg.chapterIndex]?.title : undefined,
        updatedAt: Date.now(),
      });
    };
    const saveNow = () => {
      const s = usePlayerStore.getState();
      if (s.bookId === id) save(s.index, s.status);
    };
    const onHidden = () => document.visibilityState === "hidden" && saveNow();
    narrator.setPersistHandler(saveNow);
    window.addEventListener("pagehide", saveNow);
    document.addEventListener("visibilitychange", onHidden);
    const unsubscribe = usePlayerStore.subscribe((s, prev) => {
      if (s.bookId !== id || (s.index === prev.index && s.status === prev.status)) return;
      save(s.index, s.status);
    });
    return () => {
      unsubscribe();
      narrator.setPersistHandler(null);
      window.removeEventListener("pagehide", saveNow);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [index, book, id, setProgress]);

  useEffect(() => {
    if (playerError) toast.error("Narration stopped", { description: playerError });
  }, [playerError]);


  const detachedRef = useRef(false);
  useEffect(() => {
    detachedRef.current = detached;
  }, [detached]);

  useEffect(() => {
    if (!index) return;
    return usePlayerStore.subscribe((s, prev) => {
      if (s.index === prev.index && s.word === prev.word && s.status === prev.status) return;
      const seg = index.segments[s.index];
      const following = useSettingsStore.getState().followNarration && !detachedRef.current;
      if (seg && s.index !== prev.index && following && (s.status === "playing" || s.status === "loading")) {
        setViewChapter((v) => (v !== seg.chapterIndex ? seg.chapterIndex : v));
      }
      applyHighlight({ scroll: s.index !== prev.index && following && s.status !== "idle" });
    });
  }, [index, applyHighlight]);

  // The marks are placed by position, so place them again when the text moves (size, font, rotation, an edit).
  useEffect(() => {
    const root = proseRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => applyHighlight());
    ro.observe(root);
    return () => ro.disconnect();
  }, [applyHighlight, book, viewChapter]);

  // Re-apply after the visible chapter renders.
  useLayoutEffect(() => {
    applyHighlight({ scroll: true });
  }, [viewChapter, book, applyHighlight]);

  // Detach auto-scroll while the user scrolls manually; re-attach after a quiet period.
  useEffect(() => {
    const onUserScroll = () => {
      const st = usePlayerStore.getState().status;
      if (st !== "playing" && st !== "loading") return;
      setDetached(true);
      if (detachTimer.current) clearTimeout(detachTimer.current);
      detachTimer.current = setTimeout(() => setDetached(false), 12000);
    };
    const onKey = (e: KeyboardEvent) => {
      if (["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key) && !isTypingTarget(e.target)) onUserScroll();
    };
    window.addEventListener("wheel", onUserScroll, { passive: true });
    window.addEventListener("touchmove", onUserScroll, { passive: true });
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("wheel", onUserScroll);
      window.removeEventListener("touchmove", onUserScroll);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const returnToNarration = () => {
    setDetached(false);
    const seg = index?.segments[usePlayerStore.getState().index];
    if (seg && seg.chapterIndex !== viewChapter) setViewChapter(seg.chapterIndex);
    else requestAnimationFrame(() => applyHighlight({ scroll: true }));
  };

  // ── Bookmarks ─────────────────────────────────────────────────────────────
  const bookmarkSegments = useMemo(() => {
    const set = new Set<number>();
    if (!index) return set;
    for (const b of bookmarks) set.add(resolvePosition(index, b));
    return set;
  }, [bookmarks, index]);

  const toggleBookmark = useCallback(
    (segment: number) => {
      if (!index || !book) return;
      const seg = index.segments[segment];
      if (!seg) return;
      const existing = bookmarks.find((b) => resolvePosition(index, b) === segment);
      if (existing) {
        removeBookmark(id, existing.id);
        toast("Bookmark removed");
        return;
      }
      addBookmark(id, {
        id: `bm_${Date.now().toString(36)}`,
        blockId: seg.blockId,
        sentence: seg.sentence,
        segment,
        excerpt: seg.text.length > 160 ? seg.text.slice(0, 157) + "…" : seg.text,
        chapterTitle: book.chapters[seg.chapterIndex]?.title ?? "",
        createdAt: Date.now(),
      });
      toast.success("Bookmarked", { description: seg.text.length > 80 ? seg.text.slice(0, 78) + "…" : seg.text });
    },
    [index, book, bookmarks, id, addBookmark, removeBookmark],
  );

  // ── Navigation ────────────────────────────────────────────────────────────
  const goToChapter = useCallback(
    (i: number) => {
      if (!index) return;
      setViewChapter(i);
      setDetached(false);
      window.scrollTo({ top: 0 });
      const start = index.chapterStart[i];
      if (start >= 0) narrator.seek(start);
      // Hand focus back to the page so Space means play/pause, not "activate this link again".
      mainRef.current?.focus({ preventScroll: true });
      if (!window.matchMedia("(min-width: 1280px)").matches) setContentsOpen(false);
    },
    [index],
  );

  const goToBookmark = (b: Bookmark) => {
    if (!index) return;
    const seg = resolvePosition(index, b);
    const chapterIndex = index.segments[seg]?.chapterIndex ?? viewChapter;
    setDetached(false);
    setViewChapter(chapterIndex);
    narrator.seek(seg);
    mainRef.current?.focus({ preventScroll: true });
    requestAnimationFrame(() => applyHighlight({ scroll: true }));
  };

  // ── Explanations ──────────────────────────────────────────────────────────
  const explain = useCallback(
    (style: ExplanationStyleId) => {
      if (!selection || !index || !book) return;
      let context: string | undefined;
      let chapterTitle: string | undefined;
      if (selection.startSegment != null) {
        const seg = index.segments[selection.startSegment];
        if (seg) {
          const chapter = book.chapters[seg.chapterIndex];
          chapterTitle = chapter.title;
          const bi = chapter.blocks.findIndex((b) => b.id === seg.blockId);
          context = chapter.blocks
            .slice(Math.max(0, bi - 1), bi + 2)
            .map((b) => b.text)
            .join("\n\n")
            .slice(0, 2400);
        }
      } else {
        chapterTitle = book.chapters[viewChapter]?.title;
      }
      setExplainStyle(style);
      setExplainTarget({ key: Date.now(), passage: selection.text.slice(0, 6000), context, chapterTitle });
      setExplainOpen(true);
      window.getSelection()?.removeAllRanges();
    },
    [selection, index, book, viewChapter],
  );

  // ── Keyboard shortcuts ────────────────────────────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target)) return;
      if (document.querySelector("[role=dialog][data-state=open], [role=alertdialog][data-state=open]")) return;
      const target = e.target as HTMLElement | null;
      const onControl = !!target?.closest("button, a, [role=slider], [role=radio], [role=tab], [role=menuitem]");
      const s = useSettingsStore.getState();
      const sel = window.getSelection();
      const hasSelection = !!sel && !sel.isCollapsed && sel.toString().trim().length > 1;

      switch (e.key) {
        case " ":
          if (onControl) return;
          e.preventDefault();
          narrator.toggle();
          break;
        case "ArrowRight":
          if (target?.closest("[role=slider]")) return;
          e.preventDefault();
          if (e.shiftKey) narrator.nextParagraph();
          else narrator.next();
          break;
        case "ArrowLeft":
          if (target?.closest("[role=slider]")) return;
          e.preventDefault();
          if (e.shiftKey) narrator.prevParagraph();
          else narrator.prev();
          break;
        case "[":
          s.set({ rate: Math.max(RATE_MIN, Math.round((s.rate - 0.1) * 20) / 20) });
          break;
        case "]":
          s.set({ rate: Math.min(RATE_MAX, Math.round((s.rate + 0.1) * 20) / 20) });
          break;
        case "m":
        case "M":
          s.set({ muted: !s.muted });
          break;
        case "b":
        case "B":
          toggleBookmark(usePlayerStore.getState().index);
          break;
        case "c":
        case "C":
          setContentsOpen((o) => !o);
          break;
        case "e":
        case "E":
          if (hasSelection) explain(s.defaultStyle);
          else toast("Select a passage first", { description: "Then press E to have it explained." });
          break;
        case "Escape":
          if (explainOpen) setExplainOpen(false);
          break;
        case "?":
          setShortcutsOpen(true);
          break;
        default:
          if (/^[1-7]$/.test(e.key) && hasSelection) explain(EXPLANATION_STYLES[Number(e.key) - 1].id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleBookmark, explain, explainOpen]);

  // ── Render ────────────────────────────────────────────────────────────────
  if (!hydrated || status === "loading") return <ReaderSkeleton />;
  if (status !== "ready" || !book || !index) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
        <p className="font-serif text-2xl">{status === "missing" ? "This book isn't in your library" : "This book couldn't be opened"}</p>
        <p className="max-w-sm text-muted-foreground">
          {status === "missing"
            ? isNativeApp()
              ? "It may have been removed. Books stay on the device where you added them."
              : "It may have been removed, or it was added in a different browser. Books are stored in the browser where you added them."
            : isNativeApp()
              ? "The iPhone's storage returned an error. Close Narrate and open it again."
              : "Your browser's storage returned an error. Reload the page to try again."}
        </p>
        <Button asChild variant="outline">
          <a href="#">Go to your library</a>
        </Button>
      </div>
    );
  }

  const chapter = book.chapters[viewChapter] ?? book.chapters[0];
  const narratingChapter = index.segments[playerIndex]?.chapterIndex ?? -1;
  const prevChapter = viewChapter > 0 ? viewChapter - 1 : null;
  const nextChapter = viewChapter < book.chapters.length - 1 ? viewChapter + 1 : null;
  const chapterProgress = (ci: number) => {
    const start = index.chapterStart[ci];
    if (start < 0) return 0;
    const next = index.chapterStart.slice(ci + 1).find((x) => x >= 0) ?? index.segments.length;
    return playerIndex >= next ? 1 : playerIndex < start ? 0 : (playerIndex - start) / Math.max(1, next - start);
  };

  return (
    <div className="min-h-dvh" style={{ paddingBottom: PLAYER_H }}>
      <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-background px-3 sm:px-4">
        <Tooltip label="Library">
          <Button variant="quiet" size="icon" asChild>
            <a href="#" aria-label="Back to library">
              <ArrowLeftIcon />
            </a>
          </Button>
        </Tooltip>
        <Tooltip label={contentsOpen ? "Hide contents" : "Show contents"} shortcut="C">
          <Button variant="quiet" size="icon" onClick={() => setContentsOpen((o) => !o)} aria-pressed={contentsOpen} aria-label="Contents">
            <PanelLeftIcon />
          </Button>
        </Tooltip>
        <div className="min-w-0 flex-1 px-2 text-center">
          <h1 className="truncate font-serif text-[15px] font-medium">{book.title}</h1>
        </div>
        <Tooltip label="Review extracted text">
          <Button variant="quiet" size="icon" className="hidden sm:inline-flex" asChild>
            <a href={hrefFor({ name: "edit", id: id })} aria-label="Review extracted text">
              <FilePenLineIcon />
            </a>
          </Button>
        </Tooltip>
        <OfflineButton bookId={id} index={index} />
        <Tooltip label="Keyboard shortcuts" shortcut="?">
          <Button variant="quiet" size="icon" className="hidden sm:inline-flex" onClick={() => setShortcutsOpen(true)} aria-label="Keyboard shortcuts">
            <KeyboardIcon />
          </Button>
        </Tooltip>
        <Tooltip label="Reading and voice settings">
          <Button variant="quiet" size="icon" onClick={() => { closeOverlaidContents(); setSettingsOpen(true); }} aria-label="Settings">
            <Settings2Icon />
          </Button>
        </Tooltip>
        <div className="hidden sm:block">
          <ThemeToggle />
        </div>
        {/* On a phone the less frequent actions share one menu, so the title has room. */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="quiet" size="icon" className="sm:hidden" aria-label="More">
              <MoreHorizontalIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuItem asChild>
              <a href={hrefFor({ name: "edit", id: id })}>
                <FilePenLineIcon />
                Review extracted text
              </a>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setFixWord("")}>
              <SpeechIcon />
              Fix a pronunciation
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setTheme("light")}>
              <SunIcon />
              Light
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setTheme("dark")}>
              <MoonIcon />
              Dark
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setTheme("system")}>
              <MonitorIcon />
              Match system
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      {/* Contents */}
      {contentsOpen && (
        <button
          className="fixed inset-0 top-14 z-10 bg-background/60 backdrop-blur-[1px] xl:hidden"
          aria-label="Close contents"
          onClick={() => setContentsOpen(false)}
        />
      )}
      <aside
        className={cn(
          "fixed top-14 left-0 z-20 w-72 border-r bg-background transition-transform duration-300 ease-[var(--ease-out-quint)]",
          contentsOpen ? "translate-x-0" : "-translate-x-full",
        )}
        style={{ bottom: PLAYER_H }}
        aria-hidden={!contentsOpen}
        inert={!contentsOpen}
      >
        <ContentsPanel
          book={book}
          index={index}
          currentChapter={narratingChapter}
          viewChapter={viewChapter}
          chapterProgress={chapterProgress}
          bookmarks={bookmarks}
          onSelectChapter={goToChapter}
          onSelectBookmark={goToBookmark}
          onRemoveBookmark={(b) => removeBookmark(id, b.id)}
        />
      </aside>

      <main
        ref={mainRef}
        tabIndex={-1}
        className={cn(
          "outline-none",
          "px-6 pt-14 pb-24 transition-[padding] duration-300 sm:px-10",
          contentsOpen && "xl:pl-[calc(18rem+2.5rem)]",
          explainOpen && "xl:pr-[calc(420px+2.5rem)]",
        )}
      >
        <article
          className="mx-auto"
          style={
            {
              maxWidth: WIDTHS[settings.width],
              fontSize: settings.fontSize,
              "--reader-size": `${settings.fontSize}px`,
              "--reader-leading": settings.lineHeight,
              "--reader-font": settings.font === "sans" ? "var(--font-sans)" : "var(--font-serif)",
            } as React.CSSProperties
          }
        >
          {!chapter.included && (
            <div className="mb-10 flex flex-wrap items-center gap-3 rounded-lg border bg-muted/60 px-4 py-3 font-sans text-sm">
              <EyeOffIcon className="size-4 text-muted-foreground" />
              <span className="flex-1 text-muted-foreground">
                This section is skipped during narration ({(chapter.excludedReason ?? "excluded").toLowerCase()}).
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  updateBook((b) => ({ ...b, chapters: b.chapters.map((c, i) => (i === viewChapter ? { ...c, included: true } : c)) }), { immediate: true });
                  toast.success("Section added to narration");
                }}
              >
                Include in narration
              </Button>
            </div>
          )}

          <div
            ref={proseRef}
            className="word-stage"
            data-follow-words={wordHighlight ? "" : undefined}
            onClick={(e) => {
              const sel = window.getSelection();
              if (sel && !sel.isCollapsed) return;
              const el = (e.target as HTMLElement).closest<HTMLElement>("[data-seg]");
              if (el) {
                setDetached(false);
                narrator.seek(Number(el.dataset.seg));
              }
            }}
          >
            <div ref={wordLayerRef} aria-hidden="true" />
            <ChapterText key={chapter.id} chapter={chapter} index={index} bookmarked={bookmarkSegments} />
          </div>

          <nav className="mt-20 flex items-center justify-between gap-4 border-t pt-6 font-sans" aria-label="Chapter navigation">
            {prevChapter !== null ? (
              <Button variant="quiet" onClick={() => goToChapter(prevChapter)} className="max-w-[48%] justify-start">
                <ChevronLeftIcon />
                <span className="truncate">{book.chapters[prevChapter].title}</span>
              </Button>
            ) : (
              <span />
            )}
            {nextChapter !== null && (
              <Button variant="quiet" onClick={() => goToChapter(nextChapter)} className="max-w-[48%] justify-end">
                <span className="truncate">{book.chapters[nextChapter].title}</span>
                <ChevronRightIcon />
              </Button>
            )}
          </nav>
        </article>
      </main>

      {detached && (
        <div className="fixed left-1/2 z-30 -translate-x-1/2" style={{ bottom: PLAYER_H + 16 }}>
          <Button size="sm" variant="outline" className="rounded-full shadow-[var(--shadow-float)]" onClick={returnToNarration}>
            <ArrowDownToLineIcon />
            Back to the spoken sentence
          </Button>
        </div>
      )}

      <SelectionToolbar
        selection={explainOpen && !selection ? null : selection}
        defaultStyle={settings.defaultStyle}
        onExplain={explain}
        onPlayFrom={(seg) => {
          window.getSelection()?.removeAllRanges();
          setDetached(false);
          narrator.seek(seg, { autoplay: true });
        }}
        onBookmark={(seg) => {
          window.getSelection()?.removeAllRanges();
          toggleBookmark(seg);
        }}
        onCopy={() => {
          if (selection) void copyText(selection.text).then((ok) => (ok ? toast.success("Copied") : toast.error("Couldn't copy on this device")));
        }}
        onFixPronunciation={(word) => {
          window.getSelection()?.removeAllRanges();
          setFixWord(word);
        }}
      />

      <PronunciationDialog key={fixWord ?? "closed"} word={fixWord ?? ""} open={fixWord !== null} onOpenChange={(o) => !o && setFixWord(null)} />

      <ExplanationPanel
        open={explainOpen}
        target={explainTarget}
        style={explainStyle}
        bookTitle={book.title}
        onStyleChange={setExplainStyle}
        onClose={() => setExplainOpen(false)}
      />

      <PlayerBar
        book={book}
        index={index}
        bookmarkedHere={bookmarkSegments.has(playerIndex)}
        onToggleBookmark={() => toggleBookmark(playerIndex)}
        onOpenSettings={() => setSettingsOpen(true)}
        explanationAvailable={!!explainTarget && !explainOpen}
        onShowExplanation={() => setExplainOpen(true)}
        onOpenNowPlaying={() => {
          closeOverlaidContents();
          setNowPlayingOpen(true);
        }}
      />

      <NowPlaying
        open={nowPlayingOpen}
        onOpenChange={setNowPlayingOpen}
        book={book}
        index={index}
        bookmarkedHere={bookmarkSegments.has(playerIndex)}
        onToggleBookmark={() => toggleBookmark(playerIndex)}
      />

      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
    </div>
  );
}

function ReaderSkeleton() {
  return (
    <div className="min-h-dvh" aria-busy="true" aria-label="Opening book">
      <div className="h-14 border-b" />
      <div className="mx-auto max-w-[36em] space-y-4 px-6 pt-16 text-[20px]">
        <div className="mb-10 h-8 w-2/3 animate-pulse rounded bg-muted" />
        {Array.from({ length: 9 }, (_, i) => (
          <div key={i} className="h-4 animate-pulse rounded bg-muted" style={{ width: `${88 + ((i * 37) % 12)}%` }} />
        ))}
      </div>
    </div>
  );
}
