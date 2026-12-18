import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";

import { useSettingsPaneTransition } from "@/shared/hooks/use-settings-pane-transition";
import { PartnerAutomaticTasks } from "@/modules/automatic-task";
import { WakerMemoryPanel } from "@/modules/memory";
import { ProjectCatalogPane, ProjectDetail } from "@/modules/project";
import type { EmbeddedPartnerSettingsSection } from "@/shared/lib/partner-settings-navigation";
import { PartnerResourcesPane } from "./partner-resources-pane";

type PaneProps = {
  wakerId: string;
  title: string;
  onBack: () => void;
};

function Projects({ wakerId, title, onBack }: PaneProps) {
  const { t } = useTranslation("project");
  const [params, setParams] = useSearchParams();
  const [picking, setPicking] = useState(false);
  const projectId = params.get("projectId");
  useSettingsPaneTransition(picking || Boolean(projectId));
  const openProject = (id?: string) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (id) next.set("projectId", id);
      else next.delete("projectId");
      return next;
    });
  return projectId ? (
    <ProjectDetail
      key={projectId}
      wakerId={wakerId}
      projectId={projectId}
      editable={false}
      onBack={() => openProject()}
    />
  ) : picking ? (
    <ProjectCatalogPane
      key="picker"
      onBack={() => setPicking(false)}
      selection={{ wakerId, title: t("selection.title") }}
    />
  ) : (
    <ProjectCatalogPane
      onBack={onBack}
      searchControl={{
        value: params.get("search") ?? "",
        onChange: (value) =>
          setParams(
            (current) => {
              const next = new URLSearchParams(current);
              if (value) next.set("search", value);
              else next.delete("search");
              return next;
            },
            { replace: true },
          ),
      }}
      selection={{
        wakerId,
        title,
        openPicker: () => setPicking(true),
        openProject,
      }}
    />
  );
}

export function PartnerSettingsPanel({
  section,
  ...pane
}: PaneProps & { section: EmbeddedPartnerSettingsSection }) {
  switch (section) {
    case "memory":
      return <WakerMemoryPanel {...pane} embedded />;
    case "projects":
      return <Projects {...pane} />;
    case "resources":
      return <PartnerResourcesPane {...pane} />;
    case "automaticTasks":
      return <PartnerAutomaticTasks {...pane} />;
  }
}
