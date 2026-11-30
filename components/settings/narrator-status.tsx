"use client";

import { useEffect, useState } from "react";
import { CircleCheckIcon, DownloadIcon, LoaderCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { ensureModel, expectedDownloadMB, useKokoroStore } from "@/lib/tts/kokoro/engine";

/** Download state of the on-device narrator model. */
export function NarratorStatus() {
  const { status, progress, device, error, speed } = useKokoroStore();
  const [gpu, setGpu] = useState<boolean | null>(null);
  useEffect(() => {
    const g = (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    (g ? g.requestAdapter() : Promise.resolve(null))
      .then((a) => setGpu(Boolean(a)))
      .catch(() => setGpu(false));
  }, []);
  const size = expectedDownloadMB(device ?? (gpu ? "webgpu" : "wasm"));

  if (status === "ready")
    return (
      <p className="flex items-start gap-2 text-sm">
        <CircleCheckIcon className="mt-0.5 size-4 shrink-0 text-primary" />
        <span>
          Ready and stored on this device, so it works offline.
          <span className="block text-xs text-muted-foreground">
            Running on the {device === "webgpu" ? "graphics chip" : "processor"}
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
          {status === "warming" ? "Starting the voice…" : `Downloading the voice (one time), ${Math.round(progress * 100)}%`}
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
      <Button size="sm" variant="outline" onClick={() => void ensureModel().catch(() => {})}>
        <DownloadIcon />
        {status === "error" ? "Try again" : "Download now"}
      </Button>
    </div>
  );
}
