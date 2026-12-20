import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { Button } from "@/shared/ui/button";
import { SceneChromeLayout } from "@/shared/ui/scene-chrome-portal";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { usePageTransition } from "./use-page-transition";

/** 用已观察到的路由记录确定可达页，实际前进后退交给 Router。 */
export function AppNavigationHistoryControls({
  onPageBack,
  contentRef,
}: {
  onPageBack?: () => void;
  contentRef?: RefObject<HTMLElement | null>;
}) {
  const { t } = useTranslation("common");
  const location = useLocation();
  const action = useNavigationType();
  const navigate = useNavigate();
  const visit = {
    key: location.key,
    href: `${location.pathname}${location.search}${location.hash}`,
  };
  const [history, setHistory] = useState(() => ({
    entries: [visit],
    index: 0,
  }));
  let current = history;
  if (history.entries[history.index]?.key !== visit.key) {
    if (action === "POP") {
      const index = history.entries.findIndex(({ key }) => key === visit.key);
      current =
        index < 0 ? { entries: [visit], index: 0 } : { ...history, index };
    } else if (action === "REPLACE") {
      current = {
        ...history,
        entries: history.entries.map((entry, index) =>
          index === history.index ? visit : entry,
        ),
      };
    } else {
      current = {
        entries: [...history.entries.slice(0, history.index + 1), visit],
        index: history.index + 1,
      };
    }
    setHistory(current);
  }
  usePageTransition(contentRef, location, action, current.index);
  const step = (direction: -1 | 1) => {
    let index = current.index + direction;
    while (current.entries[index]?.href === visit.href) index += direction;
    return current.entries[index] ? index - current.index : 0;
  };
  const back = step(-1);
  const forward = step(1);
  const onGoBack = () => (back ? navigate(back) : onPageBack?.());
  const onGoForward = () => {
    if (forward) navigate(forward);
  };
  return (
    <div className="flex shrink-0 items-center" data-desktop-no-drag-region>
      {(
        [
          ["back", ChevronLeft, Boolean(back || onPageBack), onGoBack],
          ["forward", ChevronRight, Boolean(forward), onGoForward],
        ] as const
      ).map(([key, Icon, enabled, onClick]) => (
        <Tooltip key={key}>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label={t(`titlebar.${key}`)}
              disabled={!enabled}
              onClick={onClick}
            >
              <Icon aria-hidden="true" strokeWidth={1.5} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t(`titlebar.${key}`)}</TooltipContent>
        </Tooltip>
      ))}
    </div>
  );
}

/** 覆盖页的局部顶栏；真实详情路径由所属页面贡献。 */
export function AppTitlebar({ breadcrumbs }: { breadcrumbs?: ReactNode }) {
  return (
    <header data-app-titlebar className="h-(--shell-titlebar-height) min-w-0">
      <SceneChromeLayout actions={null}>
        <div
          className="type-ui text-content-primary min-w-0 flex-1 truncate px-2"
          data-titlebar-breadcrumbs
        >
          {breadcrumbs}
        </div>
      </SceneChromeLayout>
    </header>
  );
}

/** 这些页面贡献当前类别或实体路径，Shell 只提供其顶栏挂载槽。 */
export function pageOwnsSceneHeader(pathname: string) {
  return (
    /^\/settings(?:\/|$)/.test(pathname) ||
    (pathname !== "/wakers/new" && /^\/wakers\/[^/]+(?:\/|$)/.test(pathname)) ||
    /^\/resources(?:\/|$)/.test(pathname) ||
    /^\/knowledge\/[^/]+$/.test(pathname) ||
    /^\/workflows\/[^/]+(?:\/runs\/[^/]+)?$/.test(pathname) ||
    /^\/automatic-tasks\/[^/]+$/.test(pathname)
  );
}
