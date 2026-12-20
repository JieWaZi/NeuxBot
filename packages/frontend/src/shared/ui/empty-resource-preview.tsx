import {
  InspectAgentCard,
  type InspectCard,
} from "#affectui/inspect-agent-card";
import { InspectComposer } from "#affectui/inspect-composer";
import {
  Box,
  ListChecks,
  FileText,
  MessageSquare,
  Globe,
  Link2,
  Package,
  Plug,
  Terminal,
  Wrench,
} from "lucide-react";
import { useRef } from "react";
import { useTranslation } from "react-i18next";

import { useReducedMotionPreference } from "@/shared/hooks/use-reduced-motion-preference";
import { useContentVisibility } from "@/shared/lib/content-presentation";

type Catalog = "skills" | "connectors" | "plugins" | "workflow";

/** 标注的是用户将要填写的内容。插画不读取账号、实际配置或对话。 */
function ResourceContent({
  kind,
  playing,
}: {
  kind: Catalog;
  playing: boolean;
}) {
  const { t } = useTranslation("common", { keyPrefix: "emptyPreview" });

  if (kind === "workflow") {
    return (
      <InspectComposer
        playing={playing}
        copy={{
          message: t("example"),
          mode: t("workflow"),
          scope: t("scope"),
          members: t("partners"),
          labels: [t("goal"), t("steps"), t("execution")],
        }}
      />
    );
  }

  const skill: InspectCard = {
    avatar: <FileText />,
    name: "SKILL.md",
    detail: t("skillExample"),
    badge: "Markdown",
    tools: [<ListChecks key="tasks" />],
    task: t("skillBody"),
    item: "name",
    extra: "description",
  };
  if (kind === "skills") {
    return (
      <InspectAgentCard
        playing={playing}
        labels={[t("skillFile"), t("instructions"), t("fields")]}
        above={{
          avatar: <FileText />,
          name: t("meetingNotes"),
          detail: t("source"),
          badge: "TXT",
          tools: [<MessageSquare key="prompt" />],
          task: t("meetingRequest"),
          item: t("input"),
          extra: t("meetingNotes"),
        }}
        card={skill}
      />
    );
  }

  if (kind === "connectors") {
    return (
      <InspectAgentCard
        playing={playing}
        labels={[t("transport"), t("url"), t("tools")]}
        above={{
          avatar: <Terminal />,
          name: "MCP",
          detail: t("local"),
          badge: "STDIO",
          tools: [<Terminal key="stdio" />],
          task: t("command"),
          item: t("arguments"),
          extra: t("environment"),
        }}
        card={{
          avatar: <Globe />,
          name: "MCP",
          detail: t("remote"),
          badge: "HTTP",
          tools: [<Link2 key="url" />],
          task: "https://…/mcp",
          item: t("tools"),
          extra: t("parameters"),
        }}
      />
    );
  }

  return (
    <InspectAgentCard
      playing={playing}
      labels={[t("plugin"), t("capabilities"), t("install")]}
      above={skill}
      card={{
        avatar: <Package />,
        name: t("plugin"),
        detail: t("install"),
        badge: <Box size={12} />,
        tools: [<Plug key="plug" />, <Wrench key="tool" />],
        task: t("pluginBody"),
        item: t("skill"),
        extra: t("connector"),
      }}
    />
  );
}

export function EmptyResourcePreview({ kind }: { kind: Catalog }) {
  const ref = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotionPreference(true);
  const visible = useContentVisibility(ref, !reduced, "viewport");
  const { i18n } = useTranslation("common");
  return (
    <div ref={ref} className="empty-art empty-inspect">
      <div data-art={kind} aria-hidden="true">
        <ResourceContent key={i18n.language} kind={kind} playing={visible} />
      </div>
    </div>
  );
}
