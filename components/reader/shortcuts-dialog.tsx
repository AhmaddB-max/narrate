"use client";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";

const GROUPS: Array<{ title: string; items: Array<[string[], string]> }> = [
  {
    title: "Listening",
    items: [
      [["Space"], "Play or pause"],
      [["←", "→"], "Previous or next sentence"],
      [["⇧", "←"], "Previous paragraph"],
      [["⇧", "→"], "Next paragraph"],
      [["[", "]"], "Slower or faster"],
      [["M"], "Mute"],
      [["B"], "Bookmark the current sentence"],
    ],
  },
  {
    title: "Reading",
    items: [
      [["Click"], "Move narration to that sentence"],
      [["E"], "Explain the selected text"],
      [["1", "7"], "Explain the selection in a specific style"],
      [["C"], "Show or hide contents"],
      [["Esc"], "Close the explanation"],
      [["?"], "Show these shortcuts"],
    ],
  },
];

export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Everything in the reader works without a mouse.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-8 sm:grid-cols-2">
          {GROUPS.map((g) => (
            <section key={g.title}>
              <h3 className="mb-2 text-sm font-medium">{g.title}</h3>
              <dl className="space-y-2">
                {g.items.map(([keys, label]) => (
                  <div key={label} className="flex items-center justify-between gap-4 text-sm">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="flex shrink-0 gap-1">
                      {keys.map((k) => (
                        <Kbd key={k}>{k}</Kbd>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
