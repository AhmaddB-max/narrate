import { cn } from "@/lib/utils";

/** Wordmark: an open book whose gutter doubles as a sound wave. */
export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2 text-foreground", className)}>
      <svg viewBox="0 0 28 28" className="size-6" aria-hidden="true">
        <path d="M3 7.5c3.6-1.4 7-1.2 10 .8v14c-3-2-6.4-2.2-10-.8z" fill="currentColor" opacity="0.92" />
        <path d="M25 7.5c-3.6-1.4-7-1.2-10 .8v14c3-2 6.4-2.2 10-.8z" fill="currentColor" opacity="0.55" />
        <rect x="13.4" y="3.5" width="1.2" height="3" rx="0.6" fill="var(--highlight-strong)" />
        <rect x="11.2" y="4.6" width="1.2" height="1.6" rx="0.6" fill="var(--highlight-strong)" />
        <rect x="15.6" y="4.2" width="1.2" height="2.2" rx="0.6" fill="var(--highlight-strong)" />
      </svg>
      <span className="font-serif text-[19px] font-semibold tracking-[-0.01em]">Narrate</span>
    </span>
  );
}
