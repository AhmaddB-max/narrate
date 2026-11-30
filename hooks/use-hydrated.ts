"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/** True once running on the client. Persisted stores read localStorage, so gate their UI on this. */
export function useHydrated(): boolean {
  return useSyncExternalStore(subscribe, () => true, () => false);
}
