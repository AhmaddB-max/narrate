/// <reference lib="webworker" />
/**
 * Stand-in for the browser voice worker in the iPhone app build (see
 * vite.config.mts). The app's narrator runs natively, so the browser version
 * is left out of the bundle; if anything ever starts it, it says so.
 */
self.onmessage = (e: MessageEvent) => {
  const m = e.data as { type?: string; id?: number };
  const post = (msg: unknown) => (self as unknown as Worker).postMessage(msg);
  if (m.type === "init") post({ type: "init-error", message: "The in-browser narrator isn't part of the iPhone app." });
  else if (m.type === "synth") post({ type: "synth-error", id: m.id, message: "The in-browser narrator isn't part of the iPhone app." });
};
