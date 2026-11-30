"use client";

import { useEffect, useState } from "react";
import { CloudAlertIcon, CloudCheckIcon, LaptopIcon, LoaderCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { capability, type ClaudeDesktop } from "@/lib/platform/claude";
import { syncNow, useSyncStore } from "@/lib/sync/cloud";

/** Shows whether the library is syncing to the person's Claude account (hosted version only). */
export function SyncBadge() {
  const { status, message } = useSyncStore();
  if (status === "off" || status === "connecting") return null;
  const label =
    status === "syncing"
      ? "Syncing your library"
      : status === "synced"
        ? "Library synced across your devices"
        : (message ?? "Sync paused. Your books are safe on this device.");
  const Icon = status === "syncing" ? LoaderCircleIcon : status === "synced" ? CloudCheckIcon : CloudAlertIcon;
  return (
    <Tooltip label={label}>
      <Button variant="quiet" size="icon" aria-label={label} onClick={() => void syncNow()}>
        <Icon className={status === "syncing" ? "animate-spin" : status === "error" ? "text-destructive" : undefined} />
      </Button>
    </Tooltip>
  );
}

/** "Install as an app" when the Claude desktop app offers it. */
export function InstallAppButton() {
  const [desktop, setDesktop] = useState<ClaudeDesktop | null>(null);
  useEffect(() => {
    let alive = true;
    void capability<ClaudeDesktop>("desktop").then(async (d) => {
      try {
        if (alive && d?.install && (await d.install.state()) === "available") setDesktop(d);
      } catch {
        /* not offered here */
      }
    });
    return () => {
      alive = false;
    };
  }, []);
  if (!desktop?.install) return null;
  return (
    <Button variant="outline" size="sm" className="mr-1 hidden sm:inline-flex" onClick={() => void desktop.install!.request().catch(() => {})}>
      <LaptopIcon />
      Install app
    </Button>
  );
}
