import { useEffect, useMemo } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { listWakersOptions } from "@/modules/waker/api/waker-queries";
import type { ListWakersResponse } from "@/shared/api/generated/types.gen";
import { companionAvatar } from "@/shared/companion/appearance";
import {
  prewarmNavigationAvatar,
  retainNavigationAvatarTextures,
} from "@/shared/companion/prepared-appearance";

const FIRST_AVATARS = 8;
const BACKGROUND_BATCH = 2;

function navigationAvatars(partners: ListWakersResponse["resources"] = []) {
  return partners.map(({ avatar, name }) =>
    companionAvatar(avatar, name ?? ""),
  );
}

export function prewarmNavigationAvatars(directory: ListWakersResponse) {
  for (const avatar of navigationAvatars(
    directory.resources?.slice(0, FIRST_AVATARS),
  ))
    void prewarmNavigationAvatar(avatar);
}

function waitForIdle(signal: AbortSignal) {
  return new Promise<boolean>((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    const ready = () => {
      signal.removeEventListener("abort", cancel);
      resolve(true);
    };
    const cancel = () => {
      if (hasIdleCallback) window.cancelIdleCallback(task);
      else window.clearTimeout(task);
      resolve(false);
    };
    const hasIdleCallback = typeof window.requestIdleCallback === "function";
    const task = hasIdleCallback
      ? window.requestIdleCallback(ready)
      : window.setTimeout(ready, 40);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

export function useNavigationAvatarPrewarm(
  queryClient: QueryClient,
  directory: ListWakersResponse | undefined,
) {
  // 伙伴的运行状态更新不会重启头像队列。
  const partners = directory?.resources;
  const firstPage = useMemo(
    () => navigationAvatars(partners).join(","),
    [partners],
  );
  const pageSize = directory?.pageSize || 100;
  const pageCount = Math.ceil((directory?.totalSize ?? 0) / pageSize);

  useEffect(() => {
    if (!firstPage) return;
    const controller = new AbortController();
    const { signal } = controller;
    const releases: (() => void)[] = [];

    async function warmPage(avatars: string[], first: boolean) {
      if (signal.aborted) return;
      releases.push(retainNavigationAvatarTextures(avatars));
      const priority = first ? FIRST_AVATARS : 0;
      await Promise.all(
        avatars.slice(0, priority).map(prewarmNavigationAvatar),
      );
      for (
        let start = priority;
        start < avatars.length;
        start += BACKGROUND_BATCH
      ) {
        if (!(await waitForIdle(signal)) || signal.aborted) return;
        await Promise.all(
          avatars
            .slice(start, start + BACKGROUND_BATCH)
            .map(prewarmNavigationAvatar),
        );
      }
    }

    async function warmDirectory() {
      await warmPage(firstPage.split(","), true);
      for (let pageNum = 2; pageNum <= pageCount; pageNum++) {
        if (!(await waitForIdle(signal)) || signal.aborted) return;
        const page = await queryClient
          .fetchQuery({
            ...listWakersOptions({ query: { pageNum, pageSize } }),
            retry: false,
          })
          .catch(() => undefined);
        if (page) await warmPage(navigationAvatars(page.resources), false);
      }
    }

    void warmDirectory();
    return () => {
      controller.abort();
      // StrictMode 重新接管同一批头像时沿用现有就绪纹理。
      queueMicrotask(() => releases.forEach((release) => release()));
    };
  }, [firstPage, pageCount, pageSize, queryClient]);
}
