import { useCallback, useRef, type Ref } from "react";

/** 测量与宿主共用同一节点，避免输入时重复解绑，并转交 React 19 的 ref 清理函数。 */
export function useControlRef<T extends HTMLElement>(ref: Ref<T> | undefined) {
  const node = useRef<T | null>(null);
  const attach = useCallback(
    (el: T | null) => {
      node.current = el;
      if (typeof ref === "function") {
        const cleanup = ref(el);
        if (cleanup)
          return () => {
            node.current = null;
            cleanup();
          };
      } else if (ref) ref.current = el;
    },
    [ref],
  );
  return [node, attach] as const;
}
