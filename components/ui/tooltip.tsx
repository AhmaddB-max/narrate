"use client";

import * as React from "react";
import { Tooltip as T } from "radix-ui";
import { cn } from "@/lib/utils";

const TooltipProvider = T.Provider;

function Tooltip({
  label,
  shortcut,
  children,
  side = "top",
}: {
  label: React.ReactNode;
  shortcut?: string;
  children: React.ReactNode;
  side?: "top" | "bottom" | "left" | "right";
}) {
  return (
    <T.Root>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content
          side={side}
          sideOffset={6}
          className={cn(
            "z-[60] flex items-center gap-2 rounded-md bg-foreground px-2 py-1 text-xs text-background shadow-md data-[state=delayed-open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=delayed-open]:fade-in-0",
          )}
        >
          {label}
          {shortcut && <kbd className="rounded bg-background/15 px-1 font-sans text-[10px] text-background/80">{shortcut}</kbd>}
        </T.Content>
      </T.Portal>
    </T.Root>
  );
}

export { Tooltip, TooltipProvider };
