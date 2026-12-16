"use client";

import { useId, useState } from "react";
import { Trash2Icon, Volume2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePronunciationStore } from "@/lib/store/pronunciation-store";
import { wordKey } from "@/lib/text/pronounce";
import { narrator } from "@/lib/tts/controller";

/**
 * "Fix pronunciation": type how a word should sound, hear it, save it. Applies
 * to every book on this device; sentences with the word are read again.
 */
export function PronunciationDialog({
  word,
  open,
  onOpenChange,
}: {
  /** The word to fix (as selected on the page), or "" to type one. */
  word: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const entries = usePronunciationStore((s) => s.entries);
  const save = usePronunciationStore((s) => s.save);
  const remove = usePronunciationStore((s) => s.remove);
  // The parent remounts this with a new `key` for each word, so the fields start from it.
  const [target, setTarget] = useState(() => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""));
  const [say, setSay] = useState(() => usePronunciationStore.getState().entries.find((e) => e.word === wordKey(word))?.say ?? "");
  const wordId = useId();
  const sayId = useId();
  const key = wordKey(target);
  const existing = entries.find((e) => e.word === key);

  const canSave = Boolean(key && say.trim() && !/\s/.test(key));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Fix pronunciation</DialogTitle>
          <DialogDescription>Spell the word the way it sounds. The narrator will say it like that in every book.</DialogDescription>
        </DialogHeader>

        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!canSave) return;
            save(key, say);
            toast.success(`“${target}” saved`, { description: "Sentences with it will be read again." });
            onOpenChange(false);
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor={wordId}>Word</Label>
            <div className="flex gap-2">
              <Input id={wordId} value={target} onChange={(e) => setTarget(e.target.value)} placeholder="country" autoComplete="off" autoCapitalize="none" spellCheck={false} />
              <Button type="button" variant="outline" size="icon" aria-label="Hear it as it's said now" disabled={!key} onClick={() => narrator.previewPronunciation(target)}>
                <Volume2Icon />
              </Button>
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={sayId}>Say it like</Label>
            <div className="flex gap-2">
              <Input
                id={sayId}
                value={say}
                onChange={(e) => setSay(e.target.value)}
                placeholder="kun-tree"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                autoFocus
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label="Hear the new pronunciation"
                disabled={!canSave}
                onClick={() => narrator.previewPronunciation(target, { word: key, say })}
              >
                <Volume2Icon />
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">Tip: use hyphens between syllables, like “kun-tree” or “rek-urd”. Plain words work too: “red” for the past of read.</p>
          </div>
          <DialogFooter className="gap-2 sm:justify-between">
            {existing ? (
              <Button
                type="button"
                variant="quiet"
                onClick={() => {
                  remove(key);
                  toast(`“${target}” is back to normal`);
                  onOpenChange(false);
                }}
              >
                <Trash2Icon />
                Remove fix
              </Button>
            ) : (
              <span />
            )}
            <Button type="submit" disabled={!canSave}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Settings → Pronunciation: everything you've fixed, to listen to, change or remove. */
export function PronunciationList({ onEdit }: { onEdit: (word: string) => void }) {
  const entries = usePronunciationStore((s) => s.entries);
  const remove = usePronunciationStore((s) => s.remove);
  if (!entries.length) {
    return (
      <p className="py-3 text-sm text-muted-foreground">
        No fixes yet. When the narrator says a word wrong, select it in the book and choose <span className="font-medium text-foreground">Fix pronunciation</span>.
      </p>
    );
  }
  return (
    <ul className="divide-y rounded-lg border" aria-label="Your pronunciations">
      {entries.map((e) => (
        <li key={e.word} className="flex items-center gap-2 px-3 py-2">
          <button className="min-w-0 flex-1 text-left" onClick={() => onEdit(e.word)}>
            <span className="font-medium">{e.word}</span>
            <span className="text-muted-foreground"> → {e.say}</span>
          </button>
          <Button variant="quiet" size="icon-sm" aria-label={`Hear ${e.word}`} onClick={() => narrator.previewPronunciation(e.word)}>
            <Volume2Icon />
          </Button>
          <Button variant="quiet" size="icon-sm" aria-label={`Remove the fix for ${e.word}`} onClick={() => remove(e.word)}>
            <Trash2Icon />
          </Button>
        </li>
      ))}
    </ul>
  );
}
