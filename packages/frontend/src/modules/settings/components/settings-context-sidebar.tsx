import { useTranslation } from "react-i18next";
import {
  NavigationPanel,
  NavigationSection,
  NavigationItem,
} from "@/shared/ui/navigation-panel";
import {
  settingsNavigation,
  type SettingsSection,
} from "../settings-navigation";

const sections = (["personal", "workspace"] as const).map((group) => ({
  group,
  items: settingsNavigation.filter((item) => item.group === group),
}));

export function SettingsContextSidebar({
  activeSection,
  onSelect,
}: {
  activeSection: SettingsSection;
  onSelect: (section: SettingsSection) => void;
}) {
  const { t } = useTranslation("appSettings");
  return (
    <aside className="h-full min-h-0 min-w-0 overflow-hidden">
      <NavigationPanel
        appearance="catalog"
        title={t("title")}
        aria-label={t("navigationLabel")}
      >
        {sections.map(({ group, items }) => (
          <NavigationSection
            appearance="catalog"
            title={t(`groups.${group}`)}
            key={group}
          >
            {items.map(({ key, labelKey, icon: Icon }) => (
              <NavigationItem
                key={key}
                density="catalog"
                active={activeSection === key}
                icon={<Icon strokeWidth={1.5} aria-hidden />}
                label={t(labelKey)}
                onClick={() => onSelect(key)}
              />
            ))}
          </NavigationSection>
        ))}
      </NavigationPanel>
    </aside>
  );
}
