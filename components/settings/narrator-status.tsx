"use client";

import { useEffect, useState } from "react";
import { CircleCheckIcon, DownloadIcon, LoaderCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { isNativeApp } from "@/lib/platform/native";
import { useSettingsStore } from "@/lib/store/settings-store";
import { ensureModel, expectedDownloadMB, pickDevice, useKokoroStore } from "@/lib/tts/kokoro/engine";
import { nativeNarration } from "@/lib/tts/native/driver";

/** Rough one-time download of the iPhone app's narrator (Core ML model, text frontend, voices). */
const NATIVE_DOWNLOAD_MB = 200;

/** Download state of the on-device narrator model. */
export function NarratorStatus() {
  const { status, progress, device, error, speed } = useKokoroStore();
  const pref = useSettingsStore((s) => s.narratorDevice);
  const [planned, setPlanned] = useState<"webgpu" | "wasm">("wasm");
  useEffect(() => {
    void pickDevice().then(setPlanned);
  }, [pref]);
  const native = isNativeApp();
  const size = native ? NATIVE_DOWNLOAD_MB : expectedDownloadMB(status === "idle" ? planned : (device ?? planned));
  const download = () => {
    if (native) nativeNarration.prepareModel();
    else void ensureModel().catch(() => {});
  };

  if (status === "ready")
    return (
      <p className="flex items-start gap-2 text-sm">
        <CircleCheckIcon className="mt-0.5 size-4 shrink-0 text-primary" />
        <span>
          Ready and stored on this device, so it works offline.
          <span className="block text-xs text-muted-foreground">
            {native ? (pref === "cpu" ? "Running on the processor" : "Running on the Neural Engine") : `Running on the ${device === "webgpu" ? "graphics chip" : "processor"}`}
            {speed ? `, about ${speed >= 1 ? `${speed.toFixed(1)}× faster than` : `${Math.round(speed * 100)}% of`} real time` : ""}.
          </span>
        </span>
      </p>
    );
  if (status === "downloading" || status === "warming")
    return (
      <div className="space-y-2">
        <p className="flex items-center gap-2 text-sm">
          <LoaderCircleIcon className="size-4 animate-spin" />
          {status === "warming"
            ? native
              ? "Preparing the voice for this iPhone (the first time takes a minute)…"
              : "Starting the voice…"
            : `Downloading the voice (one time), ${Math.round(progress * 100)}%`}
        </p>
        <Progress value={Math.round(progress * 100)} aria-label="Voice download" />
      </div>
    );
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">
        {status === "error"
          ? (error ?? "The voice couldn't load.")
          : `Not downloaded yet. It's a one-time download of about ${size} MB, best on Wi-Fi. After that it never needs the internet.`}
      </p>
      <Button size="sm" variant="outline" onClick={download}>
        <DownloadIcon />
        {status === "error" ? "Try again" : "Download now"}
      </Button>
    </div>
  );
}
