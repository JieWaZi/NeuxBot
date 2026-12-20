import { Suspense, useSyncExternalStore, type ReactNode } from "react";
import { createPanelLoader } from "@/shared/hooks/create-panel-loader";
import { useScrollFadeRef } from "@/shared/hooks/use-scroll-fade";
import { useSearchParams } from "react-router-dom";
import { Monitor, Sun, Moon, Globe } from "lucide-react";
import { SegmentedControl } from "@/shared/ui/segmented-control";
import { SettingsSelect } from "@/shared/ui/settings-select";
import { useTranslation } from "react-i18next";

import { SettingsLayout } from "@/shared/ui/settings-layout";
import {
  SettingsCard,
  SettingsGroup,
  SettingsRow,
} from "../components/settings-section-layout";
import { DesktopNotificationSettings } from "../components/desktop-notification-settings";
import { SettingsPageFooterHost } from "../components/settings-page-footer";
import { IntegrationBreadcrumbs } from "../components/integration-breadcrumbs";
import { StorageBreadcrumbs } from "../components/storage-breadcrumbs";
import {
  settingsNavigation,
  type SettingsSection,
} from "../settings-navigation";
import { useTheme } from "@/shared/theme";
import { interfaceScales, isInterfaceScale } from "@/shared/theme/appearance";
import {
  getLanguageMode,
  setLanguageMode,
  subscribeLanguageMode,
} from "@/shared/i18n";
import { isLanguageMode } from "@/shared/i18n/language";
import { Switch } from "@/shared/ui/switch";
import { SceneBreadcrumbs } from "@/shared/ui/scene-breadcrumbs";
import { NativeOverlayPresence } from "@/shared/ui/native-overlay";
import { Skeleton } from "@/shared/ui/skeleton";

// 配置面板仅在对应分类打开时加载，不增加工作台首屏成本。
const useRuntimePanel = createPanelLoader(
  () => import("../components/runtime-environments-section"),
);
const useIntegrationsPanel = createPanelLoader(
  () => import("../components/integrations-section"),
);

const useStoragePanel = createPanelLoader(
  () => import("../components/storage-settings"),
);

function GeneralSettings() {
  const { t } = useTranslation("appSettings");
  const {
    mode,
    setMode,
    scale,
    setScale,
    transparent,
    setTransparent,
    transparencySupported,
    appearanceError,
  } = useTheme();
  const language = useSyncExternalStore(subscribeLanguageMode, getLanguageMode);
  const modes = ["system", "light", "dark"] as const;
  const icons = { system: Monitor, light: Sun, dark: Moon };
  return (
    <>
      <SettingsGroup title={t("general.appearance.title")}>
        <SettingsCard>
          <SettingsRow grouped title={t("general.appearance.language")}>
            <SettingsSelect
              aria-label={t("general.appearance.language")}
              className="ui-spf-lang"
              value={language}
              options={[
                { value: "system", label: t("theme.languageDefault") },
                { value: "zh-CN", label: t("common:languages.chinese") },
                { value: "en-US", label: t("common:languages.english") },
              ].map((item) => ({
                ...item,
                icon: <Globe size={16} strokeWidth={1.5} aria-hidden />,
              }))}
              onChange={(value) => {
                if (isLanguageMode(value)) setLanguageMode(value);
              }}
            />
          </SettingsRow>
          <SettingsRow
            grouped
            title={t("general.appearance.theme")}
            description={t("general.appearance.description")}
          >
            <SegmentedControl
              appearance="settings"
              ariaLabel={t("theme.pickerAria")}
              value={mode}
              onValueChange={setMode}
              options={modes.map((value) => {
                const Icon = icons[value];
                return {
                  value,
                  label: t(`theme.${value}`),
                  icon: <Icon size={14} strokeWidth={1.5} aria-hidden />,
                };
              })}
            />
          </SettingsRow>
          <SettingsRow grouped title={t("general.appearance.scale")}>
            <SettingsSelect
              className="ui-spf-lang"
              aria-label={t("general.appearance.scale")}
              value={String(scale ?? 1)}
              options={interfaceScales.map((value) => ({
                value: String(value),
                label: `${Math.round(value * 100)}%`,
              }))}
              onChange={(value) => {
                const next = Number(value);
                if (isInterfaceScale(next)) setScale(next);
              }}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsGroup>
      <SettingsGroup title={t("general.appearance.window")}>
        <SettingsCard>
          <SettingsRow
            grouped
            title={t("general.appearance.transparent")}
            description={t(
              transparencySupported
                ? "general.appearance.transparentHelp"
                : "general.appearance.transparentUnavailable",
            )}
          >
            {transparencySupported && (
              <div
                className="settings-window-preview"
                data-glass={transparent || undefined}
                aria-hidden="true"
              >
                <div>
                  <span />
                  <span />
                </div>
              </div>
            )}
            <Switch
              aria-label={t("general.appearance.transparent")}
              checked={Boolean(transparent && transparencySupported)}
              disabled={!transparencySupported}
              onClick={() => setTransparent(!transparent)}
            />
          </SettingsRow>
        </SettingsCard>
        {appearanceError && (
          <p role="alert" className="type-body text-danger">
            {t("general.appearance.failed")}
          </p>
        )}
      </SettingsGroup>
    </>
  );
}

function SettingsLoading() {
  const { t } = useTranslation("appSettings");
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={t("loading")}
      className="grid gap-6"
    >
      <Skeleton className="h-row-detail w-full" />
      <div className="grid gap-2">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-32 w-full" />
      </div>
      <div className="grid gap-2">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-row-detail w-full" />
      </div>
    </div>
  );
}

export function SettingsScene({
  imIntegrationContent,
  integrationBreadcrumbs,
  onOpenRuntime,
  onRuntimeBack,
  runtimeId,
  storageOwnerId,
  section,
  showSceneChrome = true,
}: {
  onOpenRuntime?: (runtimeId: string) => void;
  onRuntimeBack?: () => void;
  runtimeId?: string;
  storageOwnerId?: string;
  section: SettingsSection;
  showSceneChrome?: boolean;
  imIntegrationContent?: ReactNode;
  integrationBreadcrumbs?: ReactNode;
}) {
  const { t } = useTranslation(["appSettings", "storage"]);
  const scrollFadeRef = useScrollFadeRef();
  const storagePartnerId = section === "storage" ? storageOwnerId : undefined;
  const [params] = useSearchParams();
  const isIntegration = section === "integrations" || section === "services";
  const runtime = useRuntimePanel(section === "agents" || section === "memory");
  const integrations = useIntegrationsPanel(isIntegration);
  const storage = useStoragePanel(section === "storage");
  // 只在更换页面身份时重置滚动位置，筛选、分页和原位编辑继续复用当前视口。
  const details: Partial<Record<SettingsSection, string | null | undefined>> = {
    storage: storagePartnerId,
    agents: runtimeId,
    integrations: params.get("connection"),
  };
  const detailId = details[section];
  const title = t(
    settingsNavigation.find((item) => item.key === section)?.labelKey ??
      "sections.general",
  );
  const loading = <SettingsLoading />;
  const pageStyle = {
    general: "ui-spf",
    notifications: "ui-sn",
    storage: "ui-sb2",
    agents: "ui-sm",
    memory: "ui-sm ui-spf",
    integrations: "ui-sm",
    services: "ui-sm",
  }[section];
  const chrome = isIntegration ? (
    <Suspense fallback={<IntegrationBreadcrumbs />}>
      {integrationBreadcrumbs || <IntegrationBreadcrumbs />}
    </Suspense>
  ) : section === "storage" ? (
    !storagePartnerId ? (
      <StorageBreadcrumbs />
    ) : !storage ? (
      <StorageBreadcrumbs partnerTitle={t("storage:wakers")} />
    ) : null
  ) : (section === "agents" || section === "memory") && runtime ? null : (
    <SceneBreadcrumbs ariaLabel={t("sceneLabel")} items={[{ label: title }]} />
  );
  return (
    <SettingsLayout value>
      <NativeOverlayPresence />
      <section
        aria-label={t("sceneLabel")}
        data-section={section}
        className="settings-surface settings-scene relative z-10 flex h-full min-h-0 flex-col overflow-hidden"
      >
        {showSceneChrome && chrome}
        <SettingsPageFooterHost>
          <div
            data-slot="settings-page-viewport"
            key={`${section}:${detailId ?? ""}`}
            ref={scrollFadeRef}
            className="ui-as-main scrollbar-hidden min-h-0 flex-1"
          >
            <div
              data-slot="settings-page-content"
              className={`ui-as-page ui-sg ui-ss ${pageStyle}`}
            >
              {!detailId && (
                <>
                  <h1 className="ui-as-page-title">{title}</h1>
                  <p className="ui-as-page-sub">
                    {t(`introductions.${section}`)}
                  </p>
                </>
              )}
              <Suspense fallback={loading}>
                {section === "general" && <GeneralSettings />}
                {section === "notifications" && <DesktopNotificationSettings />}
                {section === "storage" &&
                  (storage ? (
                    <storage.StorageSettings
                      partnerId={storagePartnerId}
                      showSceneChrome={showSceneChrome}
                    />
                  ) : (
                    loading
                  ))}
                {section === "agents" &&
                  (runtime ? (
                    <runtime.RuntimeEnvironmentsSection
                      runtimeId={runtimeId}
                      onOpenRuntime={onOpenRuntime ?? (() => undefined)}
                      onBack={onRuntimeBack ?? (() => undefined)}
                      showSceneChrome={showSceneChrome}
                    />
                  ) : (
                    loading
                  ))}
                {section === "memory" &&
                  (runtime ? (
                    <runtime.MemorySettingsSection
                      showSceneChrome={showSceneChrome}
                    />
                  ) : (
                    loading
                  ))}
                {isIntegration &&
                  (integrations ? (
                    <integrations.IntegrationsSection
                      services={section === "services"}
                      imContent={imIntegrationContent}
                    />
                  ) : (
                    loading
                  ))}
              </Suspense>
            </div>
          </div>
        </SettingsPageFooterHost>
      </section>
    </SettingsLayout>
  );
}
