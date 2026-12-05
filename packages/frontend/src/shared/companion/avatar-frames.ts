const subscribers = new Set<{ draw: FrameRequestCallback }>();
let frameId: number | undefined;

function requestFrame() {
  if (frameId === undefined && subscribers.size)
    frameId = requestAnimationFrame(drawFrame);
}

function drawFrame(time: number) {
  frameId = undefined;
  // 每次订阅有自己的身份，当帧释放后重新订阅会从下一帧开始。
  for (const subscriber of [...subscribers]) {
    if (!subscribers.has(subscriber)) continue;
    try {
      subscriber.draw(time);
    } catch (error) {
      subscribers.delete(subscriber);
      reportError(error);
    }
  }
  requestFrame();
}

/** 播放中的头像共用浏览器帧，采样频率和播放时钟由调用方维护。 */
export function subscribeAvatarFrames(draw: FrameRequestCallback) {
  const subscriber = { draw };
  subscribers.add(subscriber);
  requestFrame();
  return () => {
    subscribers.delete(subscriber);
    if (subscribers.size || frameId === undefined) return;
    cancelAnimationFrame(frameId);
    frameId = undefined;
  };
}
