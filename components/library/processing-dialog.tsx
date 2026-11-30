"use client";

import { CheckIcon, FileWarningIcon, LoaderCircleIcon, ScanTextIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { cn, formatBytes } from "@/lib/utils";
import type { ProgressPhase } from "@/lib/pdf/types";
import type { ImportState } from "./use-book-import";

const STEPS: Array<{ phases: ProgressPhase[]; label: string; ocrLabel?: string }> = [
  { phases: ["reading"], label: "Open the file" },
  { phases: ["extracting", "ocr"], label: "Extract the text", ocrLabel: "Recognise the text (OCR)" },
  { phases: ["cleaning"], label: "Remove page numbers, headers, footnotes and citations" },
  { phases: ["saving"], label: "Save to your library" },
];

export function ProcessingDialog({
  state,
  onCancel,
  onRunOcr,
  onChooseAnother,
}: {
  state: ImportState;
  onCancel: () => void;
  onRunOcr: () => void;
  onChooseAnother: () => void;
}) {
  const open = state.status !== "idle";
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onCancel()}>
      <DialogContent hideClose={state.status === "working"} className="max-w-md" onInteractOutside={(e) => e.preventDefault()}>
        {state.status === "working" && <Working state={state} onCancel={onCancel} />}
        {state.status === "scanned" && (
          <>
            <DialogHeader>
              <div className="mb-2 flex size-10 items-center justify-center rounded-lg bg-secondary">
                <ScanTextIcon className="size-5" />
              </div>
              <DialogTitle>This PDF is a scan</DialogTitle>
              <DialogDescription>
                {state.file.name} contains images of pages rather than text. Narrate can recognise the text with OCR, right in your
                browser. It takes a few seconds per page ({state.pageCount} pages) and downloads about 15&nbsp;MB the first time.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={onChooseAnother}>
                Choose another file
              </Button>
              <Button onClick={onRunOcr}>Recognise text</Button>
            </DialogFooter>
          </>
        )}
        {state.status === "error" && (
          <>
            <DialogHeader>
              <div className="mb-2 flex size-10 items-center justify-center rounded-lg bg-destructive/10 text-destructive">
                <FileWarningIcon className="size-5" />
              </div>
              <DialogTitle>Couldn&apos;t read {state.file.name}</DialogTitle>
              <DialogDescription>{state.message}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={onCancel}>
                Close
              </Button>
              <Button onClick={onChooseAnother}>Choose another file</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Working({ state, onCancel }: { state: Extract<ImportState, { status: "working" }>; onCancel: () => void }) {
  const { update, file, ocr } = state;
  const activeStep = STEPS.findIndex((s) => s.phases.includes(update.phase));
  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-6">Preparing your book</DialogTitle>
        <DialogDescription className="truncate">
          {file.name} ({formatBytes(file.size)})
        </DialogDescription>
      </DialogHeader>
      <Progress value={Math.round(update.progress * 100)} aria-label="Processing progress" />
      <ol className="space-y-2.5" aria-live="polite">
        {STEPS.map((step, i) => {
          const done = i < activeStep;
          const active = i === activeStep;
          return (
            <li key={step.label} className={cn("flex items-start gap-3 text-sm", !done && !active && "text-muted-foreground/70")}>
              <span
                className={cn(
                  "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full",
                  done && "bg-primary text-primary-foreground",
                  !done && !active && "border border-border",
                )}
              >
                {done ? <CheckIcon className="size-3" strokeWidth={3} /> : active ? <LoaderCircleIcon className="size-4 animate-spin text-primary" /> : null}
              </span>
              <span className="flex-1">
                {ocr && step.ocrLabel ? step.ocrLabel : step.label}
                {active && update.page && update.pageCount && (
                  <span className="block text-xs text-muted-foreground tabular-nums">
                    Page {update.page} of {update.pageCount}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ol>
      <DialogFooter>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </DialogFooter>
    </>
  );
}
