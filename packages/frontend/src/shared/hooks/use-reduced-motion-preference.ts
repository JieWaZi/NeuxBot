import { useSyncExternalStore } from "react";

const query = "(prefers-reduced-motion: reduce)";
const listeners = new Set<() => void>();
let media: MediaQueryList | undefined;
let current: boolean | undefined;

function notifyListeners() {
  current = media?.matches ?? false;
  for (const listener of [...listeners]) listener();
}

export function prefersReducedMotion() {
  return current ?? window.matchMedia?.(query)?.matches ?? false;
}

/** 可见动效共用一个系统设置监听，最后一个订阅退出时释放。 */
export function subscribeReducedMotion(listener: () => void) {
  if (listeners.size === 0) {
    media = window.matchMedia?.(query);
    current = media?.matches ?? false;
    media?.addEventListener?.("change", notifyListeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    media?.removeEventListener?.("change", notifyListeners);
    media = undefined;
    current = undefined;
  };
}

const noPreference = () => false;
const noSubscription = () => () => undefined;

export function useReducedMotionPreference(active: boolean) {
  return useSyncExternalStore(
    active ? subscribeReducedMotion : noSubscription,
    active ? prefersReducedMotion : noPreference,
    noPreference,
  );
}
