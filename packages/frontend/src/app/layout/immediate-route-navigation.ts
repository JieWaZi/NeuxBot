import type { MouseEvent } from "react";
import type { NavigateFunction, To } from "react-router-dom";

export function isPlainLinkClick(event: MouseEvent<HTMLElement>) {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

export function navigateRouteImmediately(
  event: MouseEvent<HTMLElement>,
  navigate: NavigateFunction,
  to: To,
  captureState?: () => unknown,
) {
  if (!isPlainLinkClick(event)) return;
  event.preventDefault();
  void navigate(to, { flushSync: true, state: captureState?.() });
}
