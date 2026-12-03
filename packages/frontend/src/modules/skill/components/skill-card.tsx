import { useTranslation } from "react-i18next";
import {
  ResourceInstallActions,
  ResourceListItem,
} from "@/shared/ui/resource-list-item";
import { Switch } from "@/shared/ui/switch";
import { SkillIcon } from "./skill-icon";
import type { SkillSummary } from "../model/types";

type Props = {
  category?: string;
  onInstall?: () => void;
  disabled?: boolean;
  headingLevel?: 2 | 3 | 4;
  skill: SkillSummary;
  wakerId: string;
  onEnabledChange: (enabled: boolean) => void;
};

export function SkillCard({
  category,
  disabled,
  headingLevel,
  onInstall,
  onEnabledChange,
  skill,
  wakerId,
}: Props) {
  const { t } = useTranslation("skill");
  const resourceTo = wakerId
    ? `/wakers/${wakerId}/skills/${skill.id}`
    : `/resources/skills/${skill.id}`;
  return (
    <ResourceListItem
      appearance="row"
      headingLevel={headingLevel}
      title={skill.name}
      description={
        wakerId && !skill.enabled ? t("disabled") : skill.description
      }
      icon={<SkillIcon category={category ?? skill.categories?.[0]} />}
      to={resourceTo}
      label={t("card.view", { name: skill.name })}
      actions={
        wakerId ? (
          <Switch
            hitArea="comfortable"
            checked={skill.enabled}
            disabled={disabled}
            aria-label={t(skill.enabled ? "card.disable" : "card.enable", {
              name: skill.name,
            })}
            onClick={() => onEnabledChange(!skill.enabled)}
          />
        ) : (
          <ResourceInstallActions
            installedCount={skill.affectedWakerCount}
            disabled={disabled}
            onInstall={onInstall}
          />
        )
      }
    />
  );
}
