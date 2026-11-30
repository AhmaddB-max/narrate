"use client";

import { ThemeProvider } from "next-themes";
import { Toaster } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <TooltipProvider delayDuration={350} skipDelayDuration={150}>
        {children}
        <Toaster
          position="bottom-center"
          offset={96}
          toastOptions={{
            classNames: {
              toast: "!rounded-lg !border !border-border !bg-popover !text-popover-foreground !shadow-[var(--shadow-float)] !font-sans",
              description: "!text-muted-foreground",
            },
          }}
        />
      </TooltipProvider>
    </ThemeProvider>
  );
}
