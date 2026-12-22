"use client";

import { useState } from "react";
import { BookOpenTextIcon, CircleCheckIcon, CircleDashedIcon, ClipboardCopyIcon, MessageSquareTextIcon, AudioLinesIcon } from "lucide-react";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAppConfig } from "@/hooks/use-app-config";
import { diagnosticsReport } from "@/lib/diagnostics";
import { isNativeApp } from "@/lib/platform/native";
import { EXPLANATION_STYLES } from "@/lib/explain/styles";
import { RATE_MAX, RATE_MIN, useSettingsStore, type NarratorDevice, type ReaderWidth } from "@/lib/store/settings-store";
import type { BackgroundSave } from "@/lib/tts/power-policy";
import { PROVIDERS } from "@/lib/tts/registry";
import type { ProviderId } from "@/lib/tts/types";
import { cn, copyText } from "@/lib/utils";
import { PronunciationDialog, PronunciationList } from "@/components/reader/pronunciation-dialog";
import { CreditsDialog } from "./credits-dialog";
import { NarratorStatus } from "./narrator-status";
import { VoiceSelect } from "./voice-select";

function Row({ label, hint, children, htmlFor }: { label: string; hint?: string; children: React.ReactNode; htmlFor?: string }) {
  return (
    <div className="grid gap-2 py-3.5 sm:grid-cols-[11rem_1fr] sm:items-center sm:gap-6">
      <div>
        <Label htmlFor={htmlFor}>{label}</Label>
        {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
      </div>
      <div>{children}</div>
    </div>
  );
}

function CopyDiagnosticsButton() {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const ok = await copyText(await diagnosticsReport());
          if (ok) toast.success("Diagnostics copied", { description: "Paste it into a message to us." });
          else toast.error("Couldn't copy on this device");
        } finally {
          setBusy(false);
        }
      }}
    >
      <ClipboardCopyIcon />
      Copy diagnostics
    </Button>
  );
}

export function SettingsDialog({ open, onOpenChange, initialTab = "voice" }: { open: boolean; onOpenChange: (o: boolean) => void; initialTab?: string }) {
  const s = useSettingsStore();
  const config = useAppConfig();
  const { theme, setTheme } = useTheme();
  const available = (id: ProviderId) =>
    id === "web-speech" || id === "kokoro" || Boolean(config?.tts[id as "openai" | "elevenlabs" | "claude"]);
  const engines = PROVIDERS.filter((p) => p.where.includes(config?.env ?? "static"));
  const native = isNativeApp();
  const [fix, setFix] = useState<string | null>(null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[min(44rem,calc(100dvh-2rem))] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>{native ? "Saved on this iPhone and applied to every book." : "Saved in this browser and applied to every book."}</DialogDescription>
        </DialogHeader>
        <Tabs defaultValue={initialTab}>
          <TabsList className="w-full sm:w-auto">
            <TabsTrigger value="voice">
              <AudioLinesIcon /> Voice
            </TabsTrigger>
            <TabsTrigger value="reading">
              <BookOpenTextIcon /> Reading
            </TabsTrigger>
            <TabsTrigger value="explain">
              <MessageSquareTextIcon /> Explanations
            </TabsTrigger>
          </TabsList>

          <TabsContent value="voice" className="mt-2 divide-y">
            <Row label="Voice engine">
              <div className="grid gap-2" role="radiogroup" aria-label="Voice engine">
                {engines.map((p) => {
                  const ok = available(p.id);
                  const active = s.provider === p.id;
                  return (
                    <button
                      key={p.id}
                      role="radio"
                      aria-checked={active}
                      disabled={!ok}
                      onClick={() => s.set({ provider: p.id })}
                      className={cn(
                        "flex items-start gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors",
                        active ? "border-primary bg-primary/5" : "hover:bg-accent",
                        !ok && "cursor-not-allowed opacity-60 hover:bg-transparent",
                      )}
                    >
                      <span
                        className={cn(
                          "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border",
                          active && "border-primary",
                        )}
                      >
                        {active && <span className="size-2 rounded-full bg-primary" />}
                      </span>
                      <span className="min-w-0">
                        <span className="block text-sm font-medium">{p.label}</span>
                        <span className="block text-xs text-muted-foreground">
                          {ok ? p.description : p.envKey ? `Add ${p.envKey} to .env.local and restart to enable.` : native ? "Not available in this app." : "Not available in this browser."}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </Row>
            {s.provider === "kokoro" && (
              <Row label="Narrator download">
                <NarratorStatus />
              </Row>
            )}
            {s.provider === "kokoro" && native && (
              <Row label="Voice runs on" hint="Automatic uses the iPhone's Neural Engine. Processor only is slower; try it if narration ever stops by itself.">
                <Select value={s.narratorDevice === "cpu" ? "cpu" : "auto"} onValueChange={(v) => s.set({ narratorDevice: v as NarratorDevice })}>
                  <SelectTrigger aria-label="Voice runs on">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">Automatic (Neural Engine)</SelectItem>
                    <SelectItem value="cpu">Processor only (slower)</SelectItem>
                  </SelectContent>
                </Select>
              </Row>
            )}
            {s.provider === "kokoro" && !native && (
              <Row
                label="Voice runs on"
                hint="Automatic uses the processor on iPhone, iPad and Safari, where it's most reliable, and the graphics chip elsewhere."
              >
                <Select value={s.narratorDevice} onValueChange={(v) => s.set({ narratorDevice: v as NarratorDevice })}>
                  <SelectTrigger aria-label="Voice runs on">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">Automatic</SelectItem>
                    <SelectItem value="gpu">Graphics chip (faster, larger download)</SelectItem>
                    <SelectItem value="cpu">Processor (steadier)</SelectItem>
                  </SelectContent>
                </Select>
              </Row>
            )}
            {s.provider === "kokoro" && (
              <Row
                label="Save the whole book in the background"
                hint={
                  native
                    ? "Making a whole book's narration keeps the iPhone busy for a long time. The next few minutes are always prepared as you listen."
                    : "Making a whole book's narration keeps the device busy for a long time. The next few minutes are always prepared as you listen. Safari can't tell whether you're charging, so there it waits unless you choose Always."
                }
              >
                <Select value={s.backgroundSave} onValueChange={(v) => s.set({ backgroundSave: v as BackgroundSave })}>
                  <SelectTrigger aria-label="Save the whole book in the background">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="charging">Only while charging</SelectItem>
                    <SelectItem value="always">Always</SelectItem>
                    <SelectItem value="never">Never</SelectItem>
                  </SelectContent>
                </Select>
              </Row>
            )}
            <Row label="Voice">
              <VoiceSelect />
            </Row>
            <Row label="Speed" hint={`${s.rate.toFixed(2).replace(/0$/, "")}×`}>
              <Slider min={RATE_MIN} max={RATE_MAX} step={0.05} value={[s.rate]} onValueChange={([v]) => s.set({ rate: v })} thumbLabel="Speed" />
            </Row>
            <Row label="Volume" hint={`${Math.round(s.volume * 100)}%`}>
              <Slider min={0} max={1} step={0.05} value={[s.volume]} onValueChange={([v]) => s.set({ volume: v, muted: false })} thumbLabel="Volume" />
            </Row>
            <Row label="Pronunciation" hint="Words the narrator should say differently. Used in every book.">
              <PronunciationList onEdit={(w) => setFix(w)} />
              <Button size="sm" variant="outline" className="mt-2" onClick={() => setFix("")}>
                Add a word
              </Button>
            </Row>
            <Row label="Diagnostics" hint="If narration ever stops by itself, copy this and send it to us. It stays on this device otherwise.">
              <CopyDiagnosticsButton />
            </Row>
            <Row label="Credits" hint="Who made the narrator's voice and dictionaries.">
              <CreditsDialog />
            </Row>
          </TabsContent>

          <TabsContent value="reading" className="mt-2 divide-y">
            <Row label="Typeface">
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    ["serif", "Literata", "font-serif"],
                    ["sans", "Inter", "font-sans"],
                  ] as const
                ).map(([id, name, cls]) => (
                  <button
                    key={id}
                    onClick={() => s.set({ font: id })}
                    aria-pressed={s.font === id}
                    className={cn(
                      "rounded-lg border px-3 py-2.5 text-left transition-colors",
                      s.font === id ? "border-primary bg-primary/5" : "hover:bg-accent",
                    )}
                  >
                    <span className={cn("block text-lg leading-tight", cls)}>Aa</span>
                    <span className="text-xs text-muted-foreground">{name}</span>
                  </button>
                ))}
              </div>
            </Row>
            <Row label="Text size" hint={`${s.fontSize}px`}>
              <Slider min={15} max={28} step={1} value={[s.fontSize]} onValueChange={([v]) => s.set({ fontSize: v })} thumbLabel="Text size" />
            </Row>
            <Row label="Line spacing" hint={s.lineHeight.toFixed(2)}>
              <Slider min={1.4} max={2.1} step={0.05} value={[s.lineHeight]} onValueChange={([v]) => s.set({ lineHeight: v })} thumbLabel="Line spacing" />
            </Row>
            <Row label="Column width">
              <Select value={s.width} onValueChange={(v) => s.set({ width: v as ReaderWidth })}>
                <SelectTrigger aria-label="Column width">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="narrow">Narrow</SelectItem>
                  <SelectItem value="normal">Comfortable</SelectItem>
                  <SelectItem value="wide">Wide</SelectItem>
                </SelectContent>
              </Select>
            </Row>
            <Row label="Appearance">
              <Select value={theme ?? "system"} onValueChange={setTheme}>
                <SelectTrigger aria-label="Appearance">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="light">Light</SelectItem>
                  <SelectItem value="dark">Dark</SelectItem>
                  <SelectItem value="system">Match system</SelectItem>
                </SelectContent>
              </Select>
            </Row>
            <Row label="Highlight each word" hint="Follows the voice word by word where the engine supports it." htmlFor="word-hl">
              <Switch id="word-hl" checked={s.wordHighlight} onCheckedChange={(v) => s.set({ wordHighlight: v })} />
            </Row>
            <Row label="Follow narration" hint="Keeps the spoken sentence in view." htmlFor="follow">
              <Switch id="follow" checked={s.followNarration} onCheckedChange={(v) => s.set({ followNarration: v })} />
            </Row>
          </TabsContent>

          <TabsContent value="explain" className="mt-2 divide-y">
            <Row label="Language model">
              {config === null ? (
                <span className="text-sm text-muted-foreground">Checking…</span>
              ) : config.llm ? (
                <span className="inline-flex items-center gap-2 text-sm">
                  <CircleCheckIcon className="size-4 text-primary" />
                  {config.llm.provider === "claude"
                    ? "Claude, built into this page"
                    : `${config.llm.provider === "anthropic" ? "Anthropic" : "OpenAI-compatible"}, ${config.llm.model}`}
                </span>
              ) : config.env === "static" ? (
                <span className="text-sm leading-relaxed text-muted-foreground">
                  Summaries are made on this device, with no connection. For the other styles, Explain opens Claude with your passage ready to send.
                </span>
              ) : (
                <span className="flex items-start gap-2 text-sm text-muted-foreground">
                  <CircleDashedIcon className="mt-0.5 size-4 shrink-0" />
                  <span>
                    Not connected. Add <code className="rounded bg-muted px-1 text-[12px]">ANTHROPIC_API_KEY</code> or{" "}
                    <code className="rounded bg-muted px-1 text-[12px]">OPENAI_API_KEY</code> to .env.local and restart. Until then, concise
                    summaries work offline.
                  </span>
                </span>
              )}
            </Row>
            <Row label="Default style" hint="What you get first when you select text and choose Explain.">
              <Select value={s.defaultStyle} onValueChange={(v) => s.set({ defaultStyle: v as typeof s.defaultStyle })}>
                <SelectTrigger aria-label="Default explanation style">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {EXPLANATION_STYLES.map((st) => (
                    <SelectItem key={st.id} value={st.id}>
                      {st.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Row>
            <Row label="Read explanations aloud" hint="Pauses the book while the explanation is spoken." htmlFor="read-aloud">
              <Switch id="read-aloud" checked={s.readExplanationsAloud} onCheckedChange={(v) => s.set({ readExplanationsAloud: v })} />
            </Row>
          </TabsContent>
        </Tabs>
      </DialogContent>
      <PronunciationDialog key={fix ?? "closed"} word={fix ?? ""} open={fix !== null} onOpenChange={(o) => !o && setFix(null)} />
    </Dialog>
  );
}
