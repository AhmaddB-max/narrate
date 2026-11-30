"use client";

import { Volume2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import { useVoices } from "@/hooks/use-voices";
import { useSettingsStore } from "@/lib/store/settings-store";
import { narrator } from "@/lib/tts/controller";
import type { VoiceQuality } from "@/lib/tts/types";

const GROUPS: Array<{ quality: VoiceQuality; label: string }> = [
  { quality: "premium", label: "Most natural" },
  { quality: "enhanced", label: "Enhanced" },
  { quality: "standard", label: "Standard" },
];

export function VoiceSelect({ className }: { className?: string }) {
  const provider = useSettingsStore((s) => s.provider);
  const setVoice = useSettingsStore((s) => s.setVoice);
  const { voices, loading, error, selected } = useVoices(provider);

  if (error) return <p className="text-sm text-destructive">{error}</p>;

  return (
    <div className={className}>
      <div className="flex gap-2">
        <Select value={selected ?? ""} onValueChange={(v) => setVoice(provider, v)} disabled={loading || !voices.length}>
          <SelectTrigger aria-label="Voice">
            <SelectValue placeholder={loading ? "Loading voices…" : "No voices available"} />
          </SelectTrigger>
          <SelectContent>
            {GROUPS.map((g) => {
              const list = voices.filter((v) => v.quality === g.quality);
              if (!list.length) return null;
              return (
                <SelectGroup key={g.quality}>
                  <SelectLabel>{g.label}</SelectLabel>
                  {list.map((v) => (
                    <SelectItem key={v.id} value={v.id}>
                      <span>{v.name}</span>
                      <span className="ml-2 text-xs text-muted-foreground">{v.lang !== "multilingual" ? v.lang : v.description}</span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              );
            })}
          </SelectContent>
        </Select>
        <Tooltip label="Hear a sample">
          <Button variant="outline" size="icon" aria-label="Hear a sample of this voice" disabled={!selected} onClick={() => selected && narrator.preview(selected)}>
            <Volume2Icon />
          </Button>
        </Tooltip>
      </div>
      {provider === "web-speech" && !loading && voices.length > 0 && voices[0].quality === "standard" && (
        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
          Your browser only offers basic voices. Edge and Safari include much more natural ones, or connect OpenAI or ElevenLabs.
        </p>
      )}
    </div>
  );
}
