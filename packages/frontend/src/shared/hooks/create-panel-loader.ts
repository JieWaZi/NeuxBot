import { useEffect, useState } from "react";

/** 面板首次激活时加载模块，就绪后立即提交正文。重开复用已加载模块。 */
export function createPanelLoader<T extends object>(load: () => Promise<T>) {
  let cached: T | undefined;
  return function usePanelModule(active = true): T | undefined {
    const [module, setModule] = useState(() => cached);
    const [failure, setFailure] = useState<{ cause: unknown }>();
    useEffect(() => {
      if (!active || module) return;
      let mounted = true;
      void (cached ? Promise.resolve(cached) : load()).then(
        (ready) => {
          cached = ready;
          if (mounted) setModule(() => ready);
        },
        (cause: unknown) => {
          if (mounted) setFailure({ cause });
        },
      );
      return () => {
        mounted = false;
      };
    }, [active, module]);
    if (active && failure) throw failure.cause;
    return module ?? cached;
  };
}
