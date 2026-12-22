let reported = false;

/**
 * Marks the word being spoken: one box per line it's on, placed behind the text in `layer`
 * (which sits at the top of the same positioned block as the text). Plain boxes, because
 * what a browser's own highlighting of ranges looks like differs from one to the next.
 * `word` is a character range in `sentence`; null for either clears the mark.
 */
export function markWord(layer: HTMLElement, sentence: HTMLElement | null, word: readonly [number, number] | null) {
  const text = sentence?.firstChild;
  let boxes: DOMRect[] = [];
  if (word && text?.nodeType === Node.TEXT_NODE) {
    const length = text.textContent?.length ?? 0;
    const range = document.createRange();
    range.setStart(text, Math.min(word[0], length));
    range.setEnd(text, Math.min(word[1], length));
    boxes = [...range.getClientRects()].filter((r) => r.width > 0.5);
  }
  while (layer.childElementCount > boxes.length) layer.lastElementChild!.remove();
  if (!boxes.length) return;
  const origin = layer.getBoundingClientRect();
  boxes.forEach((r, k) => {
    let mark = layer.children[k] as HTMLElement | undefined;
    if (!mark) {
      mark = document.createElement("div");
      mark.className = "word-mark";
      layer.append(mark);
    }
    mark.style.transform = `translate(${r.left - origin.left}px, ${r.top - origin.top}px)`;
    mark.style.width = `${r.width}px`;
    mark.style.height = `${r.height}px`;
  });
  if (!reported) {
    // Once per visit: shows in Xcode's log that words really are drawn on this device.
    reported = true;
    console.info(`[narrate] word mark drawn: ${boxes.length} box, ${Math.round(boxes[0].width)}x${Math.round(boxes[0].height)}, ${getComputedStyle(layer.children[0]).backgroundColor}`);
  }
}
