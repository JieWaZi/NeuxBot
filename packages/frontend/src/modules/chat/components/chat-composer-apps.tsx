import type { ComponentProps } from "react";
import { ComposerAdd, ComposerApps } from "#affectui/chat-composer-clean";
import { Cable, Package } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useInRouterContext, useNavigate } from "react-router-dom";
import { PluginIcon } from "@/modules/plugin";
import type { ComposerInsertion } from "./chat-composer-input";
import type { ChatConnectorOption } from "./chat-connector-reference";
import type { ChatPluginOption } from "./chat-plugin-reference";

type Props = {
  add?: ComponentProps<typeof ComposerAdd>;
  compact?: boolean;
  plugins: ChatPluginOption[];
  connectors: ChatConnectorOption[];
  selectedPluginIds: string[];
  selectedConnectorIds: string[];
  disabled?: boolean;
  onPick: (app: Exclude<ComposerInsertion, string>) => void;
};

export function ChatComposerApps(props: Props) {
  return useInRouterContext() ? <RoutedApps {...props} /> : <Apps {...props} />;
}

function RoutedApps(props: Props) {
  const navigate = useNavigate();
  return (
    <Apps
      {...props}
      onManage={(category) => void navigate(`/resources?category=${category}`)}
    />
  );
}

// 勾选只反映当前草稿的引用，不在输入框中安装、启用或授权资源。
function Apps({
  add,
  compact,
  plugins,
  connectors,
  selectedPluginIds,
  selectedConnectorIds,
  disabled,
  onPick,
  onManage,
}: Props & { onManage?: (category: "plugins" | "connectors") => void }) {
  const { t } = useTranslation("chat");
  const sections = [
    {
      title: t("plugin:plugins"),
      rows: plugins.map(({ id, name, icon, icons }) => ({
        id: `plugin:${id}`,
        label: name || id,
        icon: <PluginIcon icon={icon} icons={icons} size="mention" />,
        checked: selectedPluginIds.includes(id),
        pick: () => onPick({ type: "plugin", id }),
      })),
    },
    {
      title: t("connectors"),
      rows: connectors.map(({ id, name }) => ({
        id: `connector:${id}`,
        label: name || id,
        icon: <Cable />,
        checked: selectedConnectorIds.includes(id),
        pick: () => onPick({ type: "connector", id }),
      })),
    },
    {
      rows:
        onManage && (!add || compact)
          ? [
              {
                id: "plugins",
                label: t("ordinary.managePlugins"),
                icon: <Package />,
                pick: () => onManage("plugins"),
              },
              {
                id: "connectors",
                label: t("ordinary.manageConnectors"),
                icon: <Cable />,
                pick: () => onManage("connectors"),
              },
            ]
          : [],
    },
  ].filter((section) => section.rows.length > 0);
  const onPickApp = (key: string) => {
    for (const section of sections) {
      const row = section.rows.find((item) => item.id === key);
      if (row) return row.pick();
    }
  };
  if (add)
    return <ComposerAdd {...add} apps={{ sections, onPick: onPickApp }} />;
  if (!sections.length) return null;
  return (
    <ComposerApps
      label={t("ordinary.connectApps")}
      disabled={disabled}
      sections={sections}
      onPick={onPickApp}
    />
  );
}
