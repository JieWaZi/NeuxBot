import { AgentMode } from "#affectui/agent-mode";
import { TabOverload } from "#affectui/tab-overload";
import { useRef } from "react";
import { useTranslation } from "react-i18next";

import { useReducedMotionPreference } from "@/shared/hooks/use-reduced-motion-preference";
import { useContentVisibility } from "@/shared/lib/content-presentation";

/** 仅用本地示例演示功能，真实操作留在目录工具栏。 */
export function EmptyProductPreview({
  kind,
}: {
  kind: "workflow" | "knowledge";
}) {
  const { t } = useTranslation("common", { keyPrefix: "emptyPreview" });
  const ref = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotionPreference(true);
  const playing = useContentVisibility(ref, !reduced, "viewport");

  // 可见性观察忽略 aria-hidden 子树，因此只对内层插画隐藏读屏内容。
  return (
    <div ref={ref} className="empty-art empty-product">
      <div data-art={kind} aria-hidden="true">
        {kind === "workflow" ? (
          <AgentMode
            key={playing ? "demo" : "still"}
            playing={playing}
            placeholder={t("workflowPrompt")}
            agentPlaceholder={t("workflowRequest")}
            label={t("workflow")}
            steps={[t("collectNotes"), t("extractTasks"), t("writeReport")]}
          />
        ) : (
          <TabOverload
            playing={playing}
            labels={[t("original"), t("summary"), t("knowledge")]}
            source={t("meetingNotes")}
            excerpt={t("meetingDecision")}
            topic={t("releasePlan")}
          />
        )}
      </div>
    </div>
  );
}
