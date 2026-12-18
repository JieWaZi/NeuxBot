import {
  WorkspacePanel,
  type WorkspaceSource,
  type WorkspaceTool,
} from "#affectui/app-shell-workspace";
import { ArrowLeft, ArrowRight, ExternalLink, RotateCw, X } from "lucide-react";
import { useState, type ChangeEvent, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

import {
  isDesktopRuntime,
  normalizeBrowserURL,
  openExternalURL,
} from "@/shared/platform";
import { useEmbeddedBrowserSurface } from "./use-embedded-browser-surface";
import { isNewBrowserTab } from "../workbench/workbench-model";
import { browserErrorMessage } from "./use-browser-surface";
import { cn } from "@/shared/lib/cn";
import { installationPlatform } from "@/shared/lib/cli-installation";
import { ContentLoadingState } from "@/shared/ui/content-loading-state";
import { Button } from "@/shared/ui/button";
import { HoverListFill } from "@/shared/ui/hover-list-fill";
import { Input } from "@/shared/ui/input";

type ChatBrowserViewProps = {
  active: boolean;
  chatId?: string;
  onClose?: () => void;
  onFocusStart?: () => void;
  tools?: WorkspaceTool[];
  sources?: WorkspaceSource[];
  onTitleChange?: (title: string) => void;
  onURLChange: (url: string) => void;
  url: string;
  workspaceRoot?: string;
};

function browserAddressValue(url: string) {
  return isNewBrowserTab(url) ? "" : url;
}

/**
 * 浏览器 Tab 的桌面适配层。网页在受限访客视图中渲染，并与悬浮对话参与同一页面合成。
 */
export function ChatBrowserView({
  active,
  chatId,
  onClose,
  onFocusStart,
  tools = [],
  sources = [],
  onTitleChange,
  onURLChange,
  url,
  workspaceRoot = "",
}: ChatBrowserViewProps) {
  const { t } = useTranslation("chat");
  const isNewTab = isNewBrowserTab(url);
  const [navigation, setNavigation] = useState({
    canGoBack: false,
    canGoForward: false,
  });
  const { hostRef, browserReady, error, setError, runBrowserAction } =
    useEmbeddedBrowserSurface({
      active,
      enabled: !isNewTab,
      url,
      workspaceRoot,
      chatId,
      onURLChange,
      onNavigationState: (event) => {
        setNavigation({
          canGoBack: event.canGoBack,
          canGoForward: event.canGoForward,
        });
        if (event.title) onTitleChange?.(event.title);
      },
    });
  const [addressState, setAddressState] = useState({
    address: browserAddressValue(url),
    sourceRoot: workspaceRoot,
    sourceURL: url,
    invalid: false,
  });
  if (
    addressState.sourceURL !== url ||
    addressState.sourceRoot !== workspaceRoot
  ) {
    setAddressState({
      address: browserAddressValue(url),
      sourceRoot: workspaceRoot,
      sourceURL: url,
      invalid: false,
    });
  }
  const address = addressState.address;

  const submitAddress = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const normalized = normalizeBrowserURL(address);
    if (!normalized) {
      setAddressState({ ...addressState, invalid: true });
      return;
    }
    setError("");
    onURLChange(normalized);
  };
  const addressProps = {
    "aria-label": t("browserAddress"),
    autoComplete: "off",
    inputMode: "url" as const,
    onChange: (event: ChangeEvent<HTMLInputElement>) =>
      setAddressState({
        address: event.target.value,
        sourceRoot: workspaceRoot,
        sourceURL: url,
        invalid: false,
      }),
    placeholder: t("browserAddressPlaceholder"),
    spellCheck: false,
    value: address,
  };
  const validationError = addressState.invalid ? t("browserInvalidURL") : "";
  const closeButton = onClose ? (
    <Button
      aria-label={t("workspace.closeContent")}
      size="icon-sm"
      title={t("workspace.closeContent")}
      type="button"
      variant="ghost"
      onClick={onClose}
    >
      <X />
    </Button>
  ) : null;
  if (isNewTab) {
    const option = installationPlatform() === "macos" ? "⌥" : "Alt+";
    const startTools = tools.map((tool, index) => ({
      ...tool,
      shortcut: { label: option + (index + 1), keys: `Alt+${index + 1}` },
    }));
    return (
      <section
        aria-label={t("browser")}
        onFocusCapture={onFocusStart}
        onKeyDown={(event) => {
          // 仅在新标签页内响应，避免影响主会话、编辑器和其他分屏。
          if (
            !active ||
            !event.altKey ||
            event.shiftKey ||
            event.metaKey ||
            event.ctrlKey ||
            event.defaultPrevented ||
            event.nativeEvent.isComposing ||
            event.repeat
          )
            return;
          const digit = /^Digit([1-9])$/.exec(event.code)?.[1];
          const tool = digit && startTools[Number(digit) - 1];
          if (!tool) return;
          event.preventDefault();
          event.stopPropagation();
          tool.onOpen();
        }}
        className={cn(
          "bg-surface absolute inset-0 overflow-y-auto overscroll-contain",
          !active && "hidden",
        )}
        data-chat-browser-view
      >
        <WorkspacePanel
          address={addressProps}
          onSubmit={submitAddress}
          error={validationError}
          close={closeButton}
          listFill={<HoverListFill />}
          toolsLabel={t("workbench.tools")}
          tools={startTools}
          sourcesLabel={t("workbench.recent")}
          sources={sources}
        />
      </section>
    );
  }
  const externalURL = normalizeBrowserURL(address);
  const message =
    validationError ||
    error ||
    (!isDesktopRuntime() && t("browserDesktopOnly"));

  return (
    <section
      aria-label={t("browser")}
      className={cn(
        "bg-surface absolute inset-0 min-h-0 flex-col",
        active ? "flex" : "hidden",
      )}
      data-chat-browser-view
    >
      <div className="bg-surface-canvas flex h-(--shell-titlebar-height) shrink-0 items-center gap-2 px-2">
        <div className="border-border-subtle bg-surface-panel flex shrink-0 items-center gap-0.5 rounded-full border px-0.5">
          <Button
            aria-label={t("browserBack")}
            disabled={!browserReady || !navigation.canGoBack}
            size="icon-sm"
            title={t("browserBack")}
            type="button"
            variant="ghost"
            onClick={() => runBrowserAction("back")}
          >
            <ArrowLeft />
          </Button>
          <Button
            aria-label={t("browserForward")}
            disabled={!browserReady || !navigation.canGoForward}
            size="icon-sm"
            title={t("browserForward")}
            type="button"
            variant="ghost"
            onClick={() => runBrowserAction("forward")}
          >
            <ArrowRight />
          </Button>
          <Button
            aria-label={t("browserReload")}
            disabled={!browserReady}
            size="icon-sm"
            title={t("browserReload")}
            type="button"
            variant="ghost"
            onClick={() => runBrowserAction("reload")}
          >
            <RotateCw />
          </Button>
        </div>
        <form className="min-w-0 flex-1" onSubmit={submitAddress}>
          <Input
            {...addressProps}
            aria-invalid={addressState.invalid}
            appearance="quiet"
            className="px-4 text-center focus:text-left"
            size="sm"
            shape="pill"
          />
        </form>
        <Button
          aria-label={t("openInSystemBrowser")}
          disabled={!externalURL}
          size="icon-sm"
          title={t("openInSystemBrowser")}
          type="button"
          variant="ghost"
          onClick={() => {
            const normalized = externalURL;
            if (!normalized) {
              setError(t("browserInvalidURL"));
              return;
            }
            void openExternalURL(normalized).catch((cause: unknown) => {
              setError(
                browserErrorMessage(cause, t("browserExternalOpenFailed")),
              );
            });
          }}
        >
          <ExternalLink />
        </Button>
        {closeButton}
      </div>
      {message ? (
        <p
          className="border-border bg-muted text-muted-foreground type-caption shrink-0 border-b px-3 py-2"
          role="alert"
        >
          {message}
        </p>
      ) : null}
      <div className="bg-surface relative min-h-0 flex-1">
        {isDesktopRuntime() && !browserReady && !message ? (
          <ContentLoadingState
            label={t("browser")}
            layout="preview"
            className="bg-surface absolute inset-0"
          />
        ) : null}
        <div className="h-full min-h-0" ref={hostRef} />
      </div>
    </section>
  );
}
