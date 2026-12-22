import { cn, hashString } from "@/lib/utils";

/**
 * Generated clothbound cover. Book-cloth colours (oxblood, bottle green,
 * navy…) with a blind-stamped frame and foil title, so a shelf of PDFs looks
 * like a shelf of books rather than a grid of file icons.
 */
const CLOTHS = [
  { bg: "#6b1e23", foil: "#ecd9a6" }, // oxblood
  { bg: "#1f4a3a", foil: "#e6d6a4" }, // bottle green
  { bg: "#1e2e52", foil: "#e9dcae" }, // navy
  { bg: "#8c6a1c", foil: "#fbf1d3" }, // mustard
  { bg: "#3b4658", foil: "#e7e2cf" }, // slate
  { bg: "#4a2440", foil: "#ecd8b2" }, // plum
  { bg: "#1d4e55", foil: "#eadcb0" }, // teal
  { bg: "#4b5a2a", foil: "#efe4bf" }, // moss
];

export function coverColors(seed: string) {
  return CLOTHS[hashString(seed) % CLOTHS.length];
}

export function BookCover({
  title,
  author,
  seed,
  size = "md",
  className,
}: {
  title: string;
  author?: string;
  seed: string;
  size?: "xs" | "sm" | "md";
  className?: string;
}) {
  const cloth = coverColors(seed);
  const long = title.length > 48;
  return (
    <div
      className={cn(
        "cloth relative isolate flex aspect-[2/3] flex-col overflow-hidden rounded-[3px] rounded-l-[2px] shadow-[0_1px_1px_rgb(0_0_0/0.15),0_6px_16px_-6px_rgb(0_0_0/0.35)]",
        className,
      )}
      style={{ backgroundColor: cloth.bg, color: cloth.foil }}
      aria-hidden="true"
    >
      {size === "xs" && <TinyCover title={title} foil={cloth.foil} />}
      {size !== "xs" && (
        <div
          className={cn(
            "pointer-events-none absolute border",
            size === "sm" ? "inset-[6%] left-[10%]" : "inset-[7%] left-[11%]",
          )}
          style={{ borderColor: `${cloth.foil}55`, boxShadow: `inset 0 0 0 3px ${cloth.bg}, inset 0 0 0 4px ${cloth.foil}33` }}
        />
      )}
      {size !== "xs" && (
        <div className={cn("relative flex flex-1 flex-col items-center justify-center text-center", size === "sm" ? "px-[16%]" : "px-[18%]")}>
          <span
            className={cn(
              "font-serif leading-[1.15] font-medium text-balance",
              size === "sm" ? "text-[10px]" : long ? "text-[13px]" : "text-[15px] sm:text-base",
            )}
            style={{ textShadow: "0 1px 0 rgb(0 0 0 / 0.25)" }}
          >
            {title.length > 90 ? title.slice(0, 88) + "…" : title}
          </span>
          {author && size === "md" && (
            <span className="mt-3 font-serif text-[10px] italic opacity-80">{author}</span>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * At thumbnail size the title can't be read, and cloth alone is just a coloured
 * block. What still says "book" is the frame, the title's shape in foil and the
 * spine, so those are drawn: the title's words as short bars, one line each.
 */
function TinyCover({ title, foil }: { title: string; foil: string }) {
  const words = title.split(/\s+/).filter(Boolean);
  const lines: number[] = [];
  for (const w of words) {
    const last = lines[lines.length - 1];
    if (last !== undefined && last + 1 + w.length <= 12) lines[lines.length - 1] = last + 1 + w.length;
    else if (lines.length < 3) lines.push(Math.min(12, w.length));
  }
  return (
    <>
      <span className="pointer-events-none absolute inset-[9%] left-[17%] rounded-[1px] border" style={{ borderColor: `${foil}99` }} />
      <span className="relative ml-[8%] flex flex-1 flex-col items-center justify-center gap-[2.5px] pb-[18%]">
        {lines.map((n, i) => (
          <span key={i} className="h-[2px] rounded-full" style={{ backgroundColor: foil, width: `${Math.max(18, n * 4)}%` }} />
        ))}
      </span>
    </>
  );
}
