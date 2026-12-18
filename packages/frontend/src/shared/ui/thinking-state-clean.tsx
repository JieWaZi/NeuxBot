import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { TFunction } from "i18next";
import {
  WebReferenceLink,
  WebsiteLinkIcon,
} from "@/shared/workspace/file-reference-link";
import { useTranslation } from "react-i18next";
import { ThinkingLoader as NativeLoader } from "#affectui/thinking-loader-clean";
import {
  ThinkingState as NativeThinking,
  ThinkingSteps as NativeSteps,
  type ThinkingStep as NativeStep,
  type ThinkingSource,
} from "#affectui/thinking-state-clean";
import { useContentVisibility } from "@/shared/lib/content-presentation";
import { ContentVisibility } from "@/shared/lib/content-visibility";
import {
  formatRunDuration,
  nextRunDurationDelay,
} from "@/shared/lib/run-duration";

export function ThinkingLoader({
  label,
  paused = false,
}: {
  label: string;
  paused?: boolean;
}) {
  if (paused) return <span role="status">{label}</span>;
  return <NativeLoader variant="plain" phases={[label]} phase={0} />;
}

export type ThinkingStep = {
  id: string;
  label: string;
  content?: ReactNode;
  network?: boolean;
  domains?: string[];
  sources?: string[];
};
type Phase =
  "running" | "waiting" | "done" | "failed" | "stopped" | "answering";

// 只使用后端已筛选的网页来源。单独的域名没有目标地址，不拼成链接。
function searchSources(step: ThinkingStep, open: boolean) {
  const sources = new Map<string, ThinkingSource>();
  const domains = new Set(step.domains);
  for (const raw of step.sources ?? []) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      continue;
    domains.delete(url.hostname);
    domains.delete(url.host);
    sources.set(url.href, {
      label: url.host + (url.pathname === "/" ? "" : url.pathname),
      href: url.href,
      link: WebReferenceLink,
      icon: open ? (
        <WebsiteLinkIcon
          key={url.origin}
          url={url.href}
          className="mr-0 size-full"
        />
      ) : undefined,
    });
  }
  for (const domain of domains) sources.set(domain, { label: domain });
  return [...sources.values()];
}

function nativeSteps(
  steps: readonly ThinkingStep[],
  t: TFunction<"chat">,
  open: boolean,
): NativeStep[] {
  return steps.map((step) => {
    const { label } = step;
    if (!step.network) return { kind: "step", label, content: step.content };
    const sources = searchSources(step, open);
    return {
      kind: "search",
      label,
      activeLabel: label,
      sources: sources.slice(0, 4),
      moreSources: sources.slice(4),
      moreLabel:
        sources.length > 4
          ? t("moreWebSources", { count: sources.length - 4 })
          : undefined,
      lessLabel: t("collapseProcess"),
    };
  });
}

export function ThinkingSteps({
  steps,
  running,
}: {
  steps: readonly ThinkingStep[];
  running: boolean;
}) {
  const { t } = useTranslation("chat");
  return <NativeSteps steps={nativeSteps(steps, t, true)} running={running} />;
}

function ThinkingElapsed({ startedAt }: { startedAt: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const visible = useContentVisibility(
    ref,
    useContext(ContentVisibility),
    "viewport",
  );
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!visible) return;
    let timer: number;
    function update() {
      const current = Date.now();
      setNow(current);
      timer = window.setTimeout(
        update,
        nextRunDurationDelay(Math.max(0, current - startedAt)),
      );
    }
    update();
    return () => window.clearTimeout(timer);
  }, [startedAt, visible]);
  return <span ref={ref}>{formatRunDuration(now - startedAt, "running")}</span>;
}

export function ThinkingState({
  steps,
  phase,
  streamingAnswer = false,
  label,
  headerAction,
  open,
  onOpenChange,
  startedAt = 0,
  duration,
  details,
}: {
  steps: readonly ThinkingStep[];
  phase: Phase;
  streamingAnswer?: boolean;
  label: string;
  headerAction?: ReactNode;
  open: boolean;
  onOpenChange: (value: boolean) => void;
  startedAt?: number;
  duration?: string;
  details?: ReactNode;
}) {
  const { t } = useTranslation("chat");
  const running = phase === "running";
  if (
    !steps.length &&
    !details &&
    !running &&
    phase !== "waiting" &&
    phase !== "failed" &&
    phase !== "stopped"
  ) {
    return null;
  }
  const items = nativeSteps(steps, t, open);
  // 正文流式显示时停止上一步的闪光，过程标题保留运行态。
  const history =
    streamingAnswer && items.length > 0 ? (
      <NativeSteps steps={items} running={false} />
    ) : undefined;
  return (
    <div data-thinking-history={streamingAnswer || undefined}>
      <NativeThinking
        steps={items}
        running={running}
        label={label}
        headerAction={headerAction}
        doneLabel={
          phase === "done" && steps.length
            ? t("ordinary.finishedThinking")
            : undefined
        }
        open={open}
        onOpenChange={onOpenChange}
        duration={
          running && startedAt > 0 && Number.isFinite(startedAt) ? (
            <ThinkingElapsed startedAt={startedAt} />
          ) : (
            duration
          )
        }
        details={details ?? history}
      />
    </div>
  );
}
