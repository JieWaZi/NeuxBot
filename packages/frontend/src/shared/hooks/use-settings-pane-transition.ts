import { createContext, useContext, useLayoutEffect, useRef } from "react";

export const SettingsPaneMotion = createContext<
  ((direction: number) => void) | null
>(null);

/** 各层只观察自己已有的子页状态，首次挂载和恢复后台页签时不重播。 */
export function useSettingsPaneTransition(inChild: boolean) {
  const play = useContext(SettingsPaneMotion);
  const previous = useRef(inChild);
  useLayoutEffect(() => {
    if (previous.current === inChild) return;
    previous.current = inChild;
    play?.(inChild ? 1 : -1);
  }, [inChild, play]);
}
