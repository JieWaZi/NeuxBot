import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { materialTexture } from "@neuxbot/bloub/material-texture";
import { materialTextures, navigationMaterialTextures } from "./materials";
import {
  prepareShowcaseTextures,
  prewarmNavigationAvatar,
  retainNavigationAvatarTextures,
  usePreparedAppearance,
} from "./prepared-appearance";
import * as tintClient from "./texture-tint-client";

vi.mock("@neuxbot/bloub/material-texture", () => ({
  materialTexture: vi.fn(),
}));

const renderedPng = "data:image/png;base64,rendered";
const decode = vi.fn<(url: string) => Promise<void>>();

beforeEach(() => {
  vi.mocked(materialTexture).mockReset().mockResolvedValue(renderedPng);
  decode.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      decode() {
        return decode(this.src);
      }
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("目录缩略图跨过普通缓存上限仍能首帧复用，释放目录后恢复淘汰", async () => {
  const avatars = Array.from(
    { length: 16 },
    (_, index) => `bloub:plush:galet:neutre:${(0x731a10 + index).toString(16)}`,
  );
  const [first] = avatars;
  if (!first) throw new Error("缺少目录头像");
  const release = retainNavigationAvatarTextures(avatars);
  try {
    await Promise.all(avatars.map(prewarmNavigationAvatar));
    const ready = renderHook(() => usePreparedAppearance(first, "thumbnail"));
    expect(ready.result.current.status).toBe("ready");
    expect(decode).toHaveBeenCalledTimes(avatars.length);
    ready.unmount();
  } finally {
    release();
  }

  const cold = renderHook(() => usePreparedAppearance(first, "thumbnail"));
  expect(cold.result.current.status).toBe("pending");
  await waitFor(() => expect(cold.result.current.status).toBe("ready"));
  expect(decode).toHaveBeenCalledTimes(avatars.length + 1);
});

it("固定色接续欢迎缩图，打开资料卡直接解码同色高清 PNG", async () => {
  const createWorker = vi.fn();
  vi.stubGlobal("Worker", createWorker);
  vi.stubGlobal("OffscreenCanvas", vi.fn());
  vi.stubGlobal("createImageBitmap", vi.fn());

  const avatar = "bloub:plush:galet:espiegle:f472b6";
  let finishDecode = () => {};
  decode.mockImplementationOnce(
    () => new Promise<void>((resolve) => (finishDecode = resolve)),
  );
  prewarmNavigationAvatar(avatar);
  const released = renderHook(() => usePreparedAppearance(avatar, "thumbnail"));
  released.unmount();
  await act(async () => {});
  const thumbnail = renderHook(() =>
    usePreparedAppearance(avatar, "thumbnail"),
  );
  const otherShape = renderHook(() =>
    usePreparedAppearance("bloub:plush:triangle:curieux:f472b6", "thumbnail"),
  );
  expect(decode).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("/thumbnails/plush-f472b6.png"),
  );
  const small = decode.mock.calls[0]?.[0];
  expect(thumbnail.result.current.status).toBe("pending");
  await act(async () => finishDecode());
  expect(thumbnail.result.current.texture).toBe(small);
  expect(otherShape.result.current).toMatchObject({
    texture: small,
    appearance: { shape: "triangle", color: "#f472b6" },
  });

  decode.mockImplementationOnce(
    () => new Promise<void>((resolve) => (finishDecode = resolve)),
  );
  const closeShowcase = prepareShowcaseTextures(avatar, "伙伴");
  expect(decode).toHaveBeenNthCalledWith(
    2,
    expect.stringContaining("/palette/plush-f472b6.png"),
  );
  const full = decode.mock.calls[1]?.[0];
  const detail = renderHook(() => usePreparedAppearance(avatar));
  expect(detail.result.current).toMatchObject({
    status: "preview",
    texture: small,
  });
  expect(decode).toHaveBeenCalledTimes(2);
  await act(async () => finishDecode());
  expect(detail.result.current).toMatchObject({
    status: "ready",
    texture: full,
  });
  closeShowcase();
  expect(thumbnail.result.current.texture).toBe(small);
  expect(decode.mock.calls).toEqual([[small], [full]]);
  expect(createWorker).not.toHaveBeenCalled();
  expect(materialTexture).not.toHaveBeenCalled();
});

it("冷打开先排入自定义色缩图，挂载共用高清，关闭后可重试", async () => {
  const workers: TintWorker[] = [];
  class TintWorker {
    onmessage?: (event: MessageEvent<string>) => void;
    postMessage = vi.fn<(request: tintClient.TextureTintRequest) => void>();
    terminate = vi.fn();
    constructor() {
      workers.push(this);
    }
    reply(url: string) {
      this.onmessage?.(new MessageEvent("message", { data: url }));
    }
  }
  vi.stubGlobal("Worker", TintWorker);
  vi.stubGlobal("OffscreenCanvas", vi.fn());
  vi.stubGlobal("createImageBitmap", vi.fn());

  const avatar = "bloub:particles:galet:neutre:17da91";
  const thumbnailRequest = {
    source: navigationMaterialTextures.particles,
    color: "#17da91",
  };
  const fullRequest = { source: materialTextures.particles, color: "#17da91" };
  const thumbnailUrl = "data:image/png;base64,showcase-thumbnail";
  const close = prepareShowcaseTextures(avatar, "伙伴");
  const [worker] = workers;
  if (!worker) throw new Error("打开资料卡时未启动自定义色缩图请求");
  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith(thumbnailRequest);

  const detail = renderHook(() => usePreparedAppearance(avatar, "full", true));
  expect(worker.postMessage).toHaveBeenCalledTimes(1);
  await act(async () => worker.reply(thumbnailUrl));
  expect(worker.postMessage.mock.calls).toEqual([
    [thumbnailRequest],
    [fullRequest],
  ]);
  expect(detail.result.current).toMatchObject({
    status: "preview",
    texture: thumbnailUrl,
  });

  close();
  await act(async () => {});
  expect(worker.terminate).not.toHaveBeenCalled();
  detail.unmount();
  await act(async () => {});
  expect(worker.terminate).toHaveBeenCalledOnce();

  const closeRetry = prepareShowcaseTextures(avatar, "伙伴");
  const retry = workers[1];
  expect(retry?.postMessage).toHaveBeenCalledExactlyOnceWith(fullRequest);
  closeRetry();
  await act(async () => {});
  expect(retry?.terminate).toHaveBeenCalledOnce();
});

it.each([
  ["thumbnail", "thumbnails", navigationMaterialTextures.particles],
  ["full", "palette", materialTextures.particles],
] as const)(
  "预制图集 %s 读取失败时沿用该画质的 Worker，后来者共用结果",
  async (resolution, directory, source) => {
    decode.mockRejectedValueOnce(new Error("atlas unavailable"));
    const tint = vi
      .spyOn(tintClient, "requestTextureTint")
      .mockResolvedValue(renderedPng);
    const avatar = "bloub:particles:galet:neutre:d6b98c";
    const first = renderHook(() => usePreparedAppearance(avatar, resolution));
    await waitFor(() => expect(first.result.current.status).toBe("ready"));
    expect(first.result.current.texture).toBe(renderedPng);
    expect(tint).toHaveBeenCalledExactlyOnceWith(
      { source, color: "#d6b98c" },
      expect.any(AbortSignal),
    );
    expect(materialTexture).not.toHaveBeenCalled();
    const recovered = renderHook(() =>
      usePreparedAppearance(avatar, resolution),
    );
    expect(recovered.result.current.texture).toBe(renderedPng);
    expect(decode.mock.calls).toEqual([
      [expect.stringContaining(`/${directory}/particles-d6b98c.png`)],
      [renderedPng],
    ]);
  },
);

it("两个相同固定色的气球头像共用发布图集，保留各自外观", async () => {
  const first = renderHook(() =>
    usePreparedAppearance("bloub:balloon:galet:espiegle:80c5b7"),
  );
  const second = renderHook(() =>
    usePreparedAppearance("bloub:balloon:capsule:neutre:80c5b7"),
  );
  await waitFor(() => {
    expect(first.result.current.status).toBe("ready");
    expect(second.result.current.status).toBe("ready");
  });
  expect(decode).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("body-balloon-80c5b7.png"),
  );
  expect(first.result.current.texture).toBe(second.result.current.texture);
  expect(first.result.current.appearance.shape).toBe("galet");
  expect(second.result.current.appearance.shape).toBe("capsule");
  expect(materialTexture).not.toHaveBeenCalled();
});

it("复用已解码纹理时首次渲染即就绪，不再提交相同外观", async () => {
  const avatar = "bloub:plush:galet:espiegle:32a9ca";
  const first = renderHook(() => usePreparedAppearance(avatar));
  await waitFor(() => expect(first.result.current.status).toBe("ready"));
  first.unmount();

  let renders = 0;
  const cached = renderHook(() => {
    renders++;
    return usePreparedAppearance(avatar);
  });
  expect(cached.result.current.status).toBe("ready");
  await act(async () => {});
  expect(renders).toBe(1);
  expect(decode).toHaveBeenCalledTimes(1);
});

it("固定色图集读取失败时仍可用原材质着色器", async () => {
  decode.mockRejectedValueOnce(new Error("image unavailable"));
  const { result } = renderHook(() =>
    usePreparedAppearance("bloub:balloon:capsule:somnolent:e68ba7"),
  );
  await waitFor(() => expect(result.current.status).toBe("ready"));
  expect(decode).toHaveBeenNthCalledWith(
    1,
    expect.stringContaining("body-balloon-e68ba7.png"),
  );
  expect(materialTexture).toHaveBeenCalledExactlyOnceWith("balloon", "#e68ba7");
  expect(result.current.texture).toBe(renderedPng);
});

it("任意其他气球色按原外观实时着色", async () => {
  const { result } = renderHook(() =>
    usePreparedAppearance("bloub:balloon:galet:neutre:123abc"),
  );
  await waitFor(() => expect(result.current.status).toBe("ready"));
  expect(materialTexture).toHaveBeenCalledExactlyOnceWith("balloon", "#123abc");
  expect(decode).toHaveBeenCalledExactlyOnceWith(renderedPng);
});
