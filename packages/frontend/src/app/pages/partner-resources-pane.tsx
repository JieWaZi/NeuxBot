import { Plus } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { useSettingsPaneTransition } from "@/shared/hooks/use-settings-pane-transition";
import {
  ConnectorAddPane,
  InstalledConnectorSection,
  usePartnerConnectorResources,
} from "@/modules/connector";
import {
  InstalledPluginSection,
  usePartnerPluginResources,
} from "@/modules/plugin";
import {
  InstalledSkillSection,
  SkillAddPane,
  usePartnerSkillResources,
} from "@/modules/skill";
import { Button } from "@/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { EmptyState } from "@/shared/ui/empty-state";
import {
  SettingsPaneBody,
  SettingsPaneHeader,
} from "@/shared/ui/settings-pane";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";

export function PartnerResourcesPane({
  wakerId,
  title,
  onBack,
}: {
  wakerId: string;
  title: string;
  onBack: () => void;
}) {
  const { t } = useTranslation("plugin");
  const [adding, setAdding] = useState<"skill" | "connector">();
  useSettingsPaneTransition(Boolean(adding));
  const closeForm = () => setAdding(undefined);
  if (adding === "skill")
    return <SkillAddPane wakerId={wakerId} onBack={closeForm} />;
  if (adding === "connector")
    return <ConnectorAddPane wakerId={wakerId} onBack={closeForm} />;

  return (
    <>
      <SettingsPaneHeader
        title={title}
        onBack={onBack}
        secondaryAction={
          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("addResource")}
                  >
                    <Plus />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>{t("addResource")}</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setAdding("skill")}>
                {t("addSkill")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setAdding("connector")}>
                {t("addConnector")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />
      <PartnerInstalledResources wakerId={wakerId} />
    </>
  );
}

function PartnerInstalledResources({ wakerId }: { wakerId: string }) {
  const { t } = useTranslation("plugin");
  const plugins = usePartnerPluginResources(wakerId);
  const skills = usePartnerSkillResources(wakerId);
  const connectors = usePartnerConnectorResources(wakerId);
  const loaded = plugins.isSuccess && skills.isSuccess && connectors.isSuccess;
  const empty =
    loaded &&
    plugins.details.length === 0 &&
    !plugins.hasNextPage &&
    skills.skills.length === 0 &&
    connectors.installedConnectors.length === 0;

  return (
    <SettingsPaneBody className="grid min-w-0 content-start gap-4">
      {empty ? (
        <EmptyState
          density="compact"
          scene="plugins"
          title={t("partnerResourcesEmpty")}
          description={t("partnerResourcesEmptyHint")}
        />
      ) : (
        <>
          <InstalledPluginSection wakerId={wakerId} installed={plugins} />
          <InstalledSkillSection wakerId={wakerId} installed={skills} />
          <InstalledConnectorSection wakerId={wakerId} installed={connectors} />
        </>
      )}
    </SettingsPaneBody>
  );
}
