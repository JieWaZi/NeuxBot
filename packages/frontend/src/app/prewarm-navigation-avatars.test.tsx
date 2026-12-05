import { QueryClient } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { listWakersOptions } from "@/modules/waker/api/waker-queries";
import { useNavigationAvatarPrewarm } from "./prewarm-navigation-avatars";

const warm = vi.hoisted(() => vi.fn<(avatar: string) => Promise<void>>());
const release = vi.hoisted(() => vi.fn());
vi.mock("@/shared/companion/prepared-appearance", () => ({
  prewarmNavigationAvatar: warm,
  retainNavigationAvatarTextures: () => release,
}));

const resources = Array.from({ length: 13 }, (_, index) => ({
  avatar: `bloub:plush:cercle:neutre:${(0x800000 + index).toString(16)}`,
}));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("前八个先就绪，其余每次空闲处理两张并复用目录后续页", async () => {
  vi.useFakeTimers();
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  });
  client.setQueryData(
    listWakersOptions({ query: { pageNum: 2, pageSize: 12 } }).queryKey,
    { resources: resources.slice(12) },
  );
  let finishPriority = () => {};
  warm.mockResolvedValue(undefined).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishPriority = resolve;
      }),
  );
  const view = renderHook(() =>
    useNavigationAvatarPrewarm(client, {
      resources: resources.slice(0, 12),
      pageSize: 12,
      totalSize: 13,
    }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(warm.mock.calls.map(([avatar]) => avatar)).toEqual(
    resources.slice(0, 8).map(({ avatar }) => avatar),
  );

  await act(async () => finishPriority());
  await act(async () => vi.advanceTimersByTimeAsync(40));
  expect(warm).toHaveBeenCalledTimes(10);
  await act(async () => vi.advanceTimersByTimeAsync(40));
  expect(warm).toHaveBeenCalledTimes(12);
  await act(async () => vi.advanceTimersByTimeAsync(80));
  expect(warm.mock.calls.map(([avatar]) => avatar)).toEqual(
    resources.map(({ avatar }) => avatar),
  );
  view.unmount();
  await act(async () => {});
  expect(release).toHaveBeenCalledTimes(2);
  client.clear();
});

it("工作台卸载时取消待启动的空闲批次", async () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  warm.mockResolvedValue(undefined);
  const view = renderHook(() =>
    useNavigationAvatarPrewarm(client, { resources }),
  );
  await act(async () => {});
  view.unmount();
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(warm).toHaveBeenCalledTimes(8);
  expect(release).toHaveBeenCalledOnce();
  client.clear();
});
