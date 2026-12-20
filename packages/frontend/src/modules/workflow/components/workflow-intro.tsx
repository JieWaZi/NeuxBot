import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentTeamWorkflow } from "#affectui/agent-team-workflow";
import { useWorkflowDemo } from "#affectui/ai-chat-workflow";
import { useReducedMotionPreference } from "@/shared/hooks/use-reduced-motion-preference";
import { useContentVisibility } from "@/shared/lib/content-presentation";

/** 仅演示从描述到步骤的关系，示例永远不写入用户草稿。 */
export function WorkflowIntro({
  active,
  composer,
}: {
  active: boolean;
  composer: HTMLDivElement | null;
}) {
  const { t } = useTranslation("workflow", { keyPrefix: "intro" });
  const ref = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotionPreference(active);
  const [dismissed, setDismissed] = useState(false);
  const [landingHost, setLandingHost] = useState<HTMLDivElement | null>(null);
  const host = composer ?? landingHost;
  const still = !host || reduced || dismissed;
  const playing = useContentVisibility(ref, active && !still, "viewport");
  const motion = still ? "still" : playing ? "playing" : "paused";
  const { beat, skip, canSkip } = useWorkflowDemo(motion);
  const landing = beat?.phase === "land";

  // 只接管当前首发画布的普通点击，保留页签、链接和其他操作的原有行为。
  useLayoutEffect(() => {
    const scene = ref.current?.closest<HTMLElement>("[data-prompt-scene]");
    if (!canSkip || !scene || !composer) return;
    const onClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      )
        return;
      const target = event.target;
      if (
        !(target instanceof Element) ||
        (!composer.contains(target) &&
          target.closest(
            "button, a, input, textarea, select, [role=button], [contenteditable]",
          ))
      )
        return;
      skip();
      composer
        .querySelector<HTMLElement>("[data-chat-composer-input]")
        ?.focus({ preventScroll: true });
    };
    scene.addEventListener("click", onClick);
    composer.addEventListener("focusin", skip);
    return () => {
      scene.removeEventListener("click", onClick);
      composer.removeEventListener("focusin", skip);
    };
  }, [canSkip, composer, skip]);

  // 输入区始终是原来的编辑器。用户接手或系统要求静态展示后，不再重播。
  useLayoutEffect(() => {
    if (dismissed || landing) return;
    const finish = () => setDismissed(true);
    if (reduced || composer?.contains(document.activeElement)) {
      finish();
      return;
    }
    if (!composer) return;
    const events = ["compositionstart", "input"];
    for (const event of events) composer.addEventListener(event, finish);
    return () => {
      for (const event of events) composer.removeEventListener(event, finish);
    };
  }, [composer, dismissed, landing, reduced]);

  return (
    <div
      ref={ref}
      className="@container pointer-events-none h-full w-full select-none"
    >
      {beat && (
        <AgentTeamWorkflow
          beat={beat}
          composer={host}
          onLandingHostChange={setLandingHost}
          motion={motion}
          prompt={t("prompt")}
          label={(key) => t(key)}
        />
      )}
    </div>
  );
}
