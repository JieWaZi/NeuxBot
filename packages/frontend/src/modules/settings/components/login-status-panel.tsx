import {
  CircleAlert,
  CircleCheck,
  ExternalLink,
  Globe,
  KeyRound,
} from "lucide-react";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";
import { Spinner } from "@/shared/ui/spinner";
import { SettingsCopyButton } from "./settings-copy-button";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";

function subscribeVisibility(update: () => void) {
  document.addEventListener("visibilitychange", update);
  return () => document.removeEventListener("visibilitychange", update);
}

/** 只呈现原生作业的状态；不推断浏览器是否打开或授权是否完成。 */
export function LoginStatusPanel({
  state,
  title,
  description,
  children,
}: {
  state: "ready" | "pending" | "success" | "error";
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  const active = useRouteSceneActive();
  const visible = useSyncExternalStore(
    subscribeVisibility,
    () => !document.hidden,
    () => false,
  );
  const Icon =
    state === "success"
      ? CircleCheck
      : state === "error"
        ? CircleAlert
        : state === "ready"
          ? KeyRound
          : Globe;
  return (
    <section className="ui-sg-card">
      <div key={state} className="ui-sg-row ui-ss-rise">
        <div className="flex min-w-0 items-center gap-3">
          <span
            className={cn(
              "ui-ss-tile",
              state === "success" && "text-status-success-content",
              state === "error" && "text-status-danger-content",
            )}
          >
            {state === "pending" && active && visible ? (
              <Spinner aria-hidden />
            ) : (
              <Icon className="size-icon-md" strokeWidth={1.5} aria-hidden />
            )}
          </span>
          <div
            className="ui-sg-label"
            role="status"
            aria-live="polite"
            aria-busy={state === "pending" || undefined}
          >
            <b>{title}</b>
            {description ? <small>{description}</small> : null}
          </div>
        </div>
      </div>
      {children}
    </section>
  );
}

/** 只展示 Core 真正返回的授权链接和设备码，不构造第三方登录地址。 */
export function LoginAuthorizationDetails({
  userCode,
  verificationUrl,
  onOpen,
}: {
  userCode?: string;
  verificationUrl?: string;
  onOpen: () => void;
}) {
  const { t } = useTranslation(["aiAccounts", "common"]);
  const [copiedCode, setCopiedCode] = useState<string>();
  const [copyFailed, setCopyFailed] = useState(false);
  const copied = Boolean(userCode && copiedCode === userCode);
  return (
    <div className="ui-spf-fields ui-ss-rise">
      {userCode ? (
        <div className="bg-surface-tertiary flex items-center gap-3 rounded-lg px-3 py-2">
          <output
            aria-label={t("loginStatus.code")}
            className="type-title min-w-0 flex-1 font-mono font-medium tracking-wider break-all select-all"
          >
            {userCode}
          </output>
          <SettingsCopyButton
            label={t(copied ? "common:copied" : "loginStatus.copyCode")}
            copied={copied}
            onClick={async () => {
              setCopyFailed(false);
              try {
                await navigator.clipboard.writeText(userCode);
                setCopiedCode(userCode);
              } catch {
                setCopiedCode(undefined);
                setCopyFailed(true);
              }
            }}
          />
        </div>
      ) : null}
      {verificationUrl ? (
        <Button
          type="button"
          size="settings"
          variant="settings-outline"
          onClick={onOpen}
        >
          <ExternalLink aria-hidden />
          {t("openAuthorization")}
        </Button>
      ) : null}
      {copyFailed ? (
        <p role="alert" className="text-destructive type-body">
          {t("loginStatus.copyFailed")}
        </p>
      ) : null}
    </div>
  );
}
