/**
 * Is this page running on Apple's WebKit engine?
 *
 * True for Safari on the Mac and for every browser on iPhone and iPad (Apple
 * requires them all to use WebKit, even Chrome and Firefox there). We use it
 * to keep the on-device narrator off Safari's graphics-chip path, which is the
 * part most likely to hang the device.
 */
export function isAppleMobile(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  // iPadOS asks for the desktop site and reports itself as a Mac, but Macs have no touch screen.
  return /Macintosh/i.test(ua) && (navigator.maxTouchPoints ?? 0) > 1;
}

export function isWebKit(): boolean {
  if (typeof navigator === "undefined") return false;
  if (isAppleMobile()) return true;
  const ua = navigator.userAgent;
  if (!/AppleWebKit/i.test(ua)) return false;
  // Blink-based browsers also say "AppleWebKit"; exclude them by their own tokens.
  return !/Chrome|Chromium|CriOS|Edg|EdgiOS|OPR|OPiOS|SamsungBrowser|Android|FxiOS|YaBrowser|Vivaldi|Brave/i.test(ua);
}
