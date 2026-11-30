"use client";

import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip } from "@/components/ui/tooltip";
import { useHydrated } from "@/hooks/use-hydrated";

export function ThemeToggle() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  const hydrated = useHydrated();
  const Icon = !hydrated ? SunIcon : resolvedTheme === "dark" ? MoonIcon : SunIcon;
  return (
    <DropdownMenu>
      <Tooltip label="Appearance">
        <DropdownMenuTrigger asChild>
          <Button variant="quiet" size="icon" aria-label="Change appearance">
            <Icon />
          </Button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end">
        {[
          { id: "light", label: "Light", icon: SunIcon },
          { id: "dark", label: "Dark", icon: MoonIcon },
          { id: "system", label: "Match system", icon: MonitorIcon },
        ].map((t) => (
          <DropdownMenuItem key={t.id} onSelect={() => setTheme(t.id)} className={theme === t.id ? "font-medium" : undefined}>
            <t.icon />
            {t.label}
            {hydrated && theme === t.id && <span className="ml-auto size-1.5 rounded-full bg-primary" aria-label="selected" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
