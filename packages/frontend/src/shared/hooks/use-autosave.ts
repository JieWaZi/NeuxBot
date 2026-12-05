import {
  replaceEqualDeep,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef, useState } from "react";

/** 合并尚未提交的编辑。同一资源的写入在编辑器卸载和重开后仍保持顺序。 */
export function useAutosave<T>(
  scopeId: string,
  saved: T,
  persist: (value: T) => Promise<void>,
) {
  const client = useQueryClient();
  const mutationKey = ["autosave", scopeId];
  const { mutateAsync } = useMutation({
    mutationKey,
    scope: { id: scopeId },
    mutationFn: (value: T) => persist(value),
  });
  const [error, setError] = useState<unknown>();
  const latest = useRef({ saved, mutateAsync });
  const lastSaved = useRef(saved);
  const draft = useRef<{ value: T; submitted: boolean } | undefined>(undefined);
  const failed = useRef<typeof draft.current>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (replaceEqualDeep(latest.current.saved, saved) !== latest.current.saved)
      lastSaved.current = saved;
    latest.current = { saved, mutateAsync };
  }, [saved, mutateAsync]);

  function clearTimer() {
    clearTimeout(timer.current);
    timer.current = undefined;
  }

  function flush() {
    clearTimer();
    const change = draft.current;
    if (!change || change.submitted) return;
    change.submitted = true;
    const { value } = change;
    if (
      client.isMutating({ mutationKey }) === 0 &&
      replaceEqualDeep(lastSaved.current, value) === lastSaved.current
    ) {
      draft.current = undefined;
      return;
    }
    void latest.current.mutateAsync(value).then(
      () => {
        lastSaved.current = value;
        if (draft.current === change) draft.current = undefined;
      },
      (reason: unknown) => {
        if (draft.current !== change) return;
        failed.current = change;
        setError(reason);
      },
    );
  }

  function discardError() {
    failed.current = undefined;
    setError(undefined);
  }

  function save(value: T, delay = 0) {
    const current = draft.current;
    if (current && replaceEqualDeep(current.value, value) === current.value) {
      if (!delay) flush();
      return;
    }
    draft.current = { value, submitted: false };
    discardError();
    clearTimer();
    if (delay) timer.current = setTimeout(flush, delay);
    else flush();
  }

  const flushOnLeave = useEffectEvent(flush);
  useEffect(() => () => flushOnLeave(), []);

  return {
    error,
    save,
    cancelPending: () => {
      draft.current = undefined;
      clearTimer();
      discardError();
    },
    retry: () => {
      const change = failed.current;
      if (!change || change !== draft.current) return;
      change.submitted = false;
      discardError();
      flush();
    },
  };
}
