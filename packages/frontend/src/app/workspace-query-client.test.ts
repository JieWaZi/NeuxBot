import { afterEach, expect, it, vi } from "vitest";
import { listWakersOptions } from "@/modules/waker/api/waker-queries";
import type * as sdk from "@/shared/api/generated/sdk.gen";
import { appQueryClient, prepareWorkspace } from "./workspace-query-client";

const api = vi.hoisted(() => ({
  listChannels: vi.fn(),
  listRuntimes: vi.fn(),
  listWakerNavigationGroups: vi.fn(),
  listWakers: vi.fn(),
}));
const warm = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/generated/sdk.gen", async (load) => ({
  ...(await load<typeof sdk>()),
  ...api,
}));
vi.mock("./prewarm-navigation-avatars", () => ({
  prewarmNavigationAvatars: warm,
}));

afterEach(() => {
  appQueryClient.clear();
  vi.resetAllMocks();
});

it.each([true, false])(
  "目录并行读取并复用侧栏查询，头像只在启动仍有效时预热（%s）",
  async (stillCurrent) => {
    let current = true;
    let finish!: (value: unknown) => void;
    api.listRuntimes.mockResolvedValue({
      data: { startupSetupRequired: false },
    });
    api.listWakers.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    api.listChannels.mockResolvedValue({ data: { resources: [] } });
    api.listWakerNavigationGroups.mockResolvedValue({ data: { groups: [] } });

    await prepareWorkspace(() => current);
    expect(api.listWakers).toHaveBeenCalledTimes(1);
    expect(api.listWakerNavigationGroups).toHaveBeenCalledTimes(1);
    expect(api.listChannels).toHaveBeenCalledTimes(1);
    const sidebar = appQueryClient.fetchQuery(
      listWakersOptions({ query: { pageNum: 1, pageSize: 100 } }),
    );
    const directory = { resources: [{ name: "lumi" }] };
    current = stillCurrent;
    finish({ data: directory });
    await expect(sidebar).resolves.toEqual(directory);
    // 等待后台导入与目录都完成，覆盖同次启动也覆盖已被替换的窗口。
    await import("./prewarm-navigation-avatars");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(warm).toHaveBeenCalledTimes(stillCurrent ? 1 : 0);
    expect(api.listWakers).toHaveBeenCalledTimes(1);
  },
);

it("需要首次配置时只读取准入快照", async () => {
  api.listRuntimes.mockResolvedValue({ data: { startupSetupRequired: true } });
  await prepareWorkspace(() => true);
  expect(api.listWakers).not.toHaveBeenCalled();
  expect(api.listChannels).not.toHaveBeenCalled();
  expect(api.listWakerNavigationGroups).not.toHaveBeenCalled();
});
