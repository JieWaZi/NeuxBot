import { useQuery } from "@tanstack/react-query";
import { FileText, Pencil } from "lucide-react";
import { useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";

import { useSettingsPaneTransition } from "@/shared/hooks/use-settings-pane-transition";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import { useQueryEvents } from "@/shared/api/use-query-events";
import { wakerProfileOptimizationHref } from "@/shared/lib/chat-navigation";
import { cn } from "@/shared/lib/cn";
import { mainConversationHref } from "@/shared/lib/main-conversation-navigation";
import { Button } from "@/shared/ui/button";
import { PageAction } from "@/shared/ui/resource-page";
import { SettingsPaneHeader } from "@/shared/ui/settings-pane";
import { Skeleton } from "@/shared/ui/skeleton";
import { StaticMarkdown } from "@/shared/ui/static-markdown";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import { getWakerDocumentOptions } from "../api/waker-queries";
import type { Waker } from "../model/types";
import { ProfileDocumentEditorDialog } from "./profile-document-editor-dialog";

export function WakerProfileSection({
  waker,
  fillAvailableHeight = false,
  onBack,
  visible = true,
}: {
  waker: Waker;
  fillAvailableHeight?: boolean;
  onBack?: () => void;
  visible?: boolean;
}) {
  const { t } = useTranslation("waker");
  const navigate = useNavigate();
  const active = useRouteSceneActive() && visible;
  const canNavigate = useRef(false);
  useLayoutEffect(() => {
    canNavigate.current = active;
    return () => {
      canNavigate.current = false;
    };
  }, [active]);
  const wakerId = waker.id ?? "";
  const options = getWakerDocumentOptions(
    withLocalErrorSurface({ path: { wakerId, kind: "agents" } }),
  );
  const query = useQuery({
    ...options,
    enabled: active && Boolean(wakerId),
    subscribed: active,
  });
  const content = query.data?.content ?? "";
  const [editing, setEditing] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const pending = waker.onboardingStatus === "pending";
  const canEdit = !pending && query.data?.editable;

  useQueryEvents({
    topic: "resources",
    resource: { kind: "waker", id: wakerId },
    queryKeys: [options.queryKey],
    eventTypes: ["resources.changed"],
    enabled: Boolean(wakerId),
    active,
  });

  const openEditor = (event: MouseEvent<HTMLButtonElement>) => {
    editButton.current = event.currentTarget;
    setEditing(true);
  };
  const onboardingActions = pending && (
    <Button asChild>
      <Link to={mainConversationHref({ kind: "waker", id: wakerId })}>
        {t("profile.continue")}
      </Link>
    </Button>
  );

  const editorOpen = editing && !pending && query.data?.editable;
  useSettingsPaneTransition(Boolean(onBack && editorOpen));
  const focusEditButton = () => {
    if (canNavigate.current) editButton.current?.focus({ preventScroll: true });
  };
  return (
    <>
      <section
        hidden={Boolean(onBack && editorOpen)}
        className="flex min-h-0 min-w-0 flex-1 flex-col"
      >
        {onBack ? (
          <SettingsPaneHeader
            title={t("profile.title")}
            onBack={onBack}
            autoFocus
            action={
              canEdit
                ? {
                    label: t("profile.edit"),
                    icon: Pencil,
                    onClick: openEditor,
                  }
                : undefined
            }
          />
        ) : (
          <header className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-3">
            <h2 className="type-label font-semibold">{t("profile.title")}</h2>
            <div className="flex flex-wrap items-center gap-2">
              {canEdit && (
                <PageAction
                  intent="edit"
                  label={t("profile.edit")}
                  onClick={openEditor}
                >
                  <Pencil />
                </PageAction>
              )}
              {onboardingActions}
            </div>
          </header>
        )}
        <div
          className={cn(
            "min-h-0 min-w-0 flex-1",
            onBack
              ? "overflow-y-auto overscroll-contain px-4 pt-4 pb-6"
              : "flex flex-col",
          )}
        >
          {onBack && (
            <div className="bg-resource-surface mb-4 flex min-w-0 items-center gap-3 rounded-lg px-3 py-2">
              <FileText className="text-content-secondary size-icon-md shrink-0" />
              <span className="type-label font-medium">AGENTS.md</span>
            </div>
          )}
          {onBack && onboardingActions && (
            <div className="mb-3 flex flex-wrap items-center gap-2">
              {onboardingActions}
            </div>
          )}
          {query.isPending ? (
            <div
              role="status"
              aria-busy="true"
              aria-label={t("profile.loading")}
              className="grid gap-3"
            >
              <Skeleton className="h-4 w-48 max-w-full" />
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-3/4" />
            </div>
          ) : null}
          {query.isError ? (
            <div role="alert" className="flex flex-wrap items-center gap-3">
              <p className="text-destructive type-body">
                {t("profile.loadError")}
              </p>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void query.refetch()}
              >
                {t("profile.retry")}
              </Button>
            </div>
          ) : null}
          {content.trim() ? (
            <div
              className={cn(
                "min-w-0",
                !onBack && "max-h-96 min-h-0 overflow-hidden",
                !onBack &&
                  fillAvailableHeight &&
                  "flex-1 @[60rem]/resource-page:max-h-none @[60rem]/resource-page:[contain:size]",
              )}
            >
              <StaticMarkdown source={content} />
            </div>
          ) : query.isSuccess && !pending ? (
            <p className="text-muted-foreground type-body">
              {t("profile.empty")}
            </p>
          ) : null}
        </div>
      </section>
      {editorOpen ? (
        <ProfileDocumentEditorDialog
          content={content}
          revision={query.data?.revision}
          maxTokens={query.data?.maxTokens}
          wakerId={wakerId}
          pane={Boolean(onBack)}
          onClose={() => {
            setEditing(false);
            if (onBack) requestAnimationFrame(focusEditButton);
          }}
          onOptimize={() => {
            setEditing(false);
            navigate(wakerProfileOptimizationHref(wakerId));
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            focusEditButton();
          }}
        />
      ) : null}
    </>
  );
}
