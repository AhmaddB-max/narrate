"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CheckIcon, CopyIcon, PlugZapIcon, RefreshCwIcon, SquareIcon, Volume2Icon, WifiOffIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { askClaudeUrl, ExplainError, explanationPrompt, streamExplanation, type ExplainErrorCode, type ExplainRequest } from "@/lib/explain/client";
import { STYLE_ICONS } from "@/lib/explain/icons";
import { offlineSummary } from "@/lib/explain/offline-summary";
import { EXPLANATION_STYLES, getStyle, type ExplanationStyleId } from "@/lib/explain/styles";
import { usePlayerStore } from "@/lib/store/player-store";
import { useSettingsStore } from "@/lib/store/settings-store";
import { narrator } from "@/lib/tts/controller";
import { cn, copyText } from "@/lib/utils";
import { useAppConfig } from "@/hooks/use-app-config";
import { toast } from "sonner";

export interface ExplainTarget {
  /** Changes for every new request, even for the same passage. */
  key: number;
  passage: string;
  context?: string;
  chapterTitle?: string;
}

type State =
  | { status: "loading" }
  | { status: "streaming"; text: string }
  | { status: "done"; text: string; offline?: boolean }
  | { status: "error"; code: ExplainErrorCode; message: string; partial: string };

export function ExplanationPanel({
  open,
  target,
  style,
  bookTitle,
  onStyleChange,
  onClose,
}: {
  open: boolean;
  target: ExplainTarget | null;
  style: ExplanationStyleId;
  bookTitle: string;
  onStyleChange: (s: ExplanationStyleId) => void;
  onClose: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const requestKey = `${target?.key ?? 0}:${style}:${attempt}`;
  const [result, setResult] = useState<{ key: string; state: State }>({ key: "", state: { status: "loading" } });
  // Anything from an older request reads as "loading" until the new one reports in.
  const state: State = result.key === requestKey ? result.state : { status: "loading" };
  const [expandedFor, setExpandedFor] = useState<number | null>(null);
  const expanded = target != null && expandedFor === target.key;
  const [copied, setCopied] = useState(false);
  const aside = usePlayerStore((s) => s.aside);
  const autoRead = useSettingsStore((s) => s.readExplanationsAloud);
  const lastSpokenFor = useRef<string>("");

  const showOffline = useCallback(() => {
    if (!target) return;
    setResult({ key: requestKey, state: { status: "done", text: offlineSummary(target.passage, 3), offline: true } });
  }, [target, requestKey]);

  useEffect(() => {
    if (!open || !target) return;
    const controller = new AbortController();
    let text = "";
    const key = requestKey;
    const setState = (state: State) => setResult({ key, state });
    streamExplanation(
      { text: target.passage, context: target.context, style, bookTitle, chapterTitle: target.chapterTitle },
      (whole) => {
        text = whole;
        setState({ status: "streaming", text });
      },
      controller.signal,
    )
      .then(() => setState(text.trim() ? { status: "done", text } : { status: "error", code: "UPSTREAM", message: "The model returned an empty answer.", partial: "" }))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const e = err instanceof ExplainError ? err : new ExplainError("UPSTREAM", "Something went wrong.");
        if (e.code === "ABORTED") return;
        if (e.code === "NO_PROVIDER" && style === "summary") {
          setState({ status: "done", text: offlineSummary(target.passage, 3), offline: true });
          return;
        }
        setState({ status: "error", code: e.code, message: e.message, partial: text });
      });
    return () => controller.abort();
  }, [open, target, style, bookTitle, requestKey]);

  // Optional: read the finished explanation aloud.
  useEffect(() => {
    if (result.key !== requestKey || result.state.status !== "done" || !autoRead || !target) return;
    if (lastSpokenFor.current === requestKey) return;
    lastSpokenFor.current = requestKey;
    narrator.speakAside(result.state.text);
  }, [result, requestKey, autoRead, target]);

  // Stop speaking the explanation when the panel closes.
  useEffect(() => {
    if (!open) narrator.stopAside();
  }, [open]);

  const text = state.status === "streaming" || state.status === "done" ? state.text : state.status === "error" ? state.partial : "";
  const current = getStyle(style);

  return (
    <AnimatePresence>
      {open && target && (
        <motion.aside
          key="explanation"
          aria-label="Explanation"
          initial={{ x: 24, opacity: 0 }}
          animate={{ x: 0, opacity: 1 }}
          exit={{ x: 24, opacity: 0, transition: { duration: 0.15 } }}
          transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }}
          className="fixed top-14 right-0 bottom-[73px] z-20 flex w-full flex-col border-l bg-card shadow-[var(--shadow-float)] sm:w-[420px] xl:shadow-none"
        >
          <header className="flex items-center justify-between border-b px-5 py-3">
            <h2 className="text-sm font-semibold">Explanation</h2>
            <Button variant="quiet" size="icon-sm" onClick={onClose} aria-label="Close explanation">
              <XIcon />
            </Button>
          </header>

          <div className="scrollbar-thin flex-1 overflow-y-auto">
            <figure className="px-5 pt-5">
              <blockquote
                className={cn(
                  "border-l-2 border-[var(--highlight-strong)] pl-4 font-serif text-[15px] leading-relaxed text-muted-foreground italic",
                  !expanded && "line-clamp-4",
                )}
              >
                {target.passage}
              </blockquote>
              {target.passage.length > 260 && (
                <button className="mt-1 ml-4 text-xs text-primary hover:underline" onClick={() => setExpandedFor(expanded ? null : target.key)}>
                  {expanded ? "Show less" : "Show the full passage"}
                </button>
              )}
            </figure>

            <div className="scrollbar-thin mt-5 flex gap-1.5 overflow-x-auto px-5 pb-1" role="radiogroup" aria-label="Explanation style">
              {EXPLANATION_STYLES.map((s) => {
                const Icon = STYLE_ICONS[s.id];
                const active = s.id === style;
                return (
                  <Tooltip key={s.id} label={s.blurb} side="bottom">
                    <button
                      role="radio"
                      aria-checked={active}
                      onClick={() => onStyleChange(s.id)}
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                        active ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground",
                      )}
                    >
                      <Icon className="size-3.5" />
                      {s.label}
                    </button>
                  </Tooltip>
                );
              })}
            </div>

            <div className="px-5 pt-5 pb-8" aria-live="polite" aria-busy={state.status === "loading" || state.status === "streaming"}>
              {state.status === "loading" && <Skeleton />}
              {text && (
                <RichText
                  text={text}
                  streaming={state.status === "streaming"}
                  className={current.id === "caesar" || current.id === "story" ? "font-serif text-[16px]" : undefined}
                />
              )}
              {state.status === "done" && state.offline && (
                <p className="mt-4 rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
                  Offline summary: the most representative sentences of the passage. Connect a language model in .env.local for real explanations.
                </p>
              )}
              {state.status === "error" && (
                <ErrorState
                  code={state.code}
                  message={state.message}
                  onRetry={() => setAttempt((a) => a + 1)}
                  onOffline={showOffline}
                  request={{ text: target.passage, context: target.context, style, bookTitle, chapterTitle: target.chapterTitle }}
                />
              )}
            </div>
          </div>

          {state.status === "done" && (
            <footer className="flex items-center gap-2 border-t px-5 py-3">
              {aside === "playing" ? (
                <Button variant="secondary" size="sm" onClick={() => narrator.stopAside()}>
                  <SquareIcon className="size-3.5 fill-current" />
                  Stop reading
                </Button>
              ) : (
                <Button variant="secondary" size="sm" onClick={() => narrator.speakAside(state.text)}>
                  <Volume2Icon />
                  Read aloud
                </Button>
              )}
              <Button
                variant="quiet"
                size="sm"
                onClick={() => {
                  void copyText(state.text).then((ok) => {
                    if (!ok) return;
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  });
                }}
              >
                {copied ? <CheckIcon /> : <CopyIcon />}
                {copied ? "Copied" : "Copy"}
              </Button>
              {!state.offline && (
                <Button variant="quiet" size="sm" className="ml-auto" onClick={() => setAttempt((a) => a + 1)}>
                  <RefreshCwIcon />
                  Regenerate
                </Button>
              )}
            </footer>
          )}
        </motion.aside>
      )}
    </AnimatePresence>
  );
}

function Skeleton() {
  return (
    <div className="space-y-2.5" aria-label="Writing the explanation">
      {[92, 100, 84, 96, 60].map((w, i) => (
        <div key={i} className="h-3 animate-pulse rounded bg-muted" style={{ width: `${w}%`, animationDelay: `${i * 90}ms` }} />
      ))}
    </div>
  );
}

function ErrorState({
  code,
  message,
  onRetry,
  onOffline,
  request,
}: {
  code: ExplainErrorCode;
  message: string;
  onRetry: () => void;
  onOffline: () => void;
  request: ExplainRequest;
}) {
  const config = useAppConfig();
  if (code === "NO_PROVIDER" && config?.env === "static") {
    return (
      <div className="rounded-lg border bg-background p-4">
        <p className="text-sm font-medium">Explanations come from Claude</p>
        <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
          This offline copy of Narrate has no built-in AI. Ask Claude opens Claude with this passage and the {request.style === "summary" ? "summary" : "explanation"} style ready to send. It needs a connection.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button size="sm" asChild>
            <a
              href={askClaudeUrl(request)}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => {
                void copyText(explanationPrompt(request)).then((ok) => ok && toast("Request copied too", { description: "Paste it into Claude if it doesn't appear." }));
              }}
            >
              Ask Claude
            </a>
          </Button>
          <Button variant="outline" size="sm" onClick={onOffline}>
            Offline summary
          </Button>
        </div>
      </div>
    );
  }
  if (code === "NO_PROVIDER") {
    return (
      <div className="rounded-lg border bg-background p-4">
        <PlugZapIcon className="mb-3 size-5 text-primary" />
        <p className="text-sm font-medium">Connect a language model to get explanations</p>
        <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
          Add <code className="rounded bg-muted px-1 text-xs">ANTHROPIC_API_KEY</code> or <code className="rounded bg-muted px-1 text-xs">OPENAI_API_KEY</code> to{" "}
          <code className="rounded bg-muted px-1 text-xs">.env.local</code>, then restart the dev server.
        </p>
        <Button variant="outline" size="sm" className="mt-4" onClick={onOffline}>
          Show an offline summary instead
        </Button>
      </div>
    );
  }
  return (
    <div className="mt-4 rounded-lg border border-destructive/30 bg-destructive/5 p-4">
      {code === "OFFLINE" && <WifiOffIcon className="mb-2 size-4 text-destructive" />}
      <p className="text-sm">{message}</p>
      <div className="mt-3 flex gap-2">
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RefreshCwIcon />
          Try again
        </Button>
        <Button variant="quiet" size="sm" onClick={onOffline}>
          Offline summary
        </Button>
      </div>
    </div>
  );
}

/** Tiny, safe Markdown subset: paragraphs, "- " / "1. " lists, **bold**, *italic*. */
function RichText({ text, streaming, className }: { text: string; streaming: boolean; className?: string }) {
  const blocks = text.trim().split(/\n{2,}/);
  return (
    <div className={cn("space-y-3.5 text-[15px] leading-[1.7] text-foreground", className)}>
      {blocks.map((block, bi) => {
        const last = bi === blocks.length - 1;
        const lines = block.split("\n").filter((l) => l.trim());
        const isList = lines.length > 0 && lines.every((l) => /^\s*(?:[-*•]|\d+[.)])\s+/.test(l));
        if (isList) {
          const ordered = /^\s*\d/.test(lines[0]);
          const Tag = ordered ? "ol" : "ul";
          return (
            <Tag key={bi} className={cn("space-y-1.5 pl-5", ordered ? "list-decimal" : "list-disc marker:text-muted-foreground")}>
              {lines.map((l, li) => (
                <li key={li}>
                  {inline(l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, ""))}
                  {last && li === lines.length - 1 && streaming && <Caret />}
                </li>
              ))}
            </Tag>
          );
        }
        return (
          <p key={bi}>
            {inline(lines.join(" "))}
            {last && streaming && <Caret />}
          </p>
        );
      })}
    </div>
  );
}

function inline(s: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|_[^_\s][^_]*_)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith("**")) out.push(<strong key={k++} className="font-semibold">{tok.slice(2, -2)}</strong>);
    else out.push(<em key={k++}>{tok.slice(1, -1)}</em>);
    last = m.index + tok.length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

function Caret() {
  return <span className="ml-0.5 inline-block h-[1.05em] w-[2px] translate-y-[3px] animate-pulse bg-primary" aria-hidden="true" />;
}
