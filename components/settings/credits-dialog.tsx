"use client";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { CREDITS, DICTIONARY_NOTICE } from "@/lib/credits";

/** Who made the voice and the dictionaries, with the notices their licences ask for. Part of the app, so it works offline. */
export function CreditsDialog() {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          Show credits
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Credits</DialogTitle>
          <DialogDescription>Narrate&apos;s natural narrator is built on open work by these people.</DialogDescription>
        </DialogHeader>
        <ul className="divide-y text-sm">
          {CREDITS.map((c) => (
            <li key={c.name} className="py-3 first:pt-0">
              <a href={c.url} target="_blank" rel="noreferrer" className="font-medium underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground">
                {c.name}
              </a>
              <p className="mt-0.5 text-muted-foreground">{c.what}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{c.licence}</p>
            </li>
          ))}
        </ul>
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">Full notices</summary>
          <pre className="mt-3 rounded-lg bg-muted p-3 font-sans text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground">{DICTIONARY_NOTICE}</pre>
        </details>
      </DialogContent>
    </Dialog>
  );
}
