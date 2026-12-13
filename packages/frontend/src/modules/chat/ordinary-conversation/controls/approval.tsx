import {
  ApprovalCard,
  type ApprovalDetail,
  type ApprovalStatus,
} from "#affectui/approval-card-clean";
import {
  PermissionRequest,
  type PermissionScope,
} from "#affectui/permission-request-clean";
import { RadioGroup, RadioGroupOption } from "@/shared/ui/radio-group";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

type Choice = { id: string; label: string; kind?: string; shortLabel?: string };

type ApprovalProps = {
  permission: boolean;
  status: ApprovalStatus;
  resultLabel?: string;
  rememberedId?: string;
  onRemember: (id?: string) => void;
  title: string;
  description?: string;
  command?: string;
  locations: string[];
  kind?: string;
  icon: ReactNode;
  position: string;
  options: Choice[];
  busy: boolean;
  hotkeys: boolean;
  onChoose: (id: string) => void;
};

export function OrdinaryApproval({
  title,
  description,
  command,
  locations,
  kind,
  icon,
  position,
  permission,
  status,
  resultLabel,
  rememberedId,
  onRemember,
  options,
  busy,
  hotkeys,
  onChoose,
}: ApprovalProps) {
  const { t } = useTranslation("chat");
  const once = options.find((option) => option.kind === "allow_once");
  const reject = options.find((option) => option.kind === "reject_once");
  const deny = reject ? () => onChoose(reject.id) : undefined;
  if (!permission) {
    const details: ApprovalDetail[] = [];
    if (command)
      details.push({
        label: t("approval.command"),
        value: <code className="whitespace-pre-wrap">{command}</code>,
      });
    if (locations.length)
      details.push({
        label: t("approval.locations"),
        value: locations.map((location, index) => (
          <div key={index}>{location}</div>
        )),
      });
    const scopes = once
      ? options.filter((option) => option.kind === "allow_always")
      : [];
    const additional = options.filter(
      (option) =>
        option !== once && option !== reject && !scopes.includes(option),
    );
    if (once && scopes.length) {
      details.push({
        label: t("approval.scope"),
        value: (
          <RadioGroup
            aria-label={t("approval.scope")}
            value={rememberedId ?? once.id}
            disabled={busy || status !== "pending"}
            onValueChange={(id) => onRemember(id === once.id ? undefined : id)}
            className="gap-0.5"
          >
            {[once, ...scopes].map((choice) => (
              <RadioGroupOption
                key={choice.id}
                value={choice.id}
                leadingIndicator
              >
                <span className="wrap-anywhere whitespace-pre-wrap">
                  {choice.label}
                </span>
              </RadioGroupOption>
            ))}
          </RadioGroup>
        ),
      });
    }
    return (
      <ApprovalCard
        actions="tray"
        label={
          status === "pending" ? (
            <span role="status">{position}</span>
          ) : undefined
        }
        title={status === "pending" ? title : command || locations[0] || title}
        icon={icon}
        preview={
          description && (
            <p className="type-body text-muted-foreground wrap-anywhere whitespace-pre-wrap">
              {description}
            </p>
          )
        }
        details={details.length ? details : undefined}
        status={status}
        resultLabel={resultLabel}
        allowAlways={false}
        disabled={busy}
        approveLabel={scopes.length ? t("approval.approve") : once?.label}
        denyLabel={reject?.label}
        shortcuts={hotkeys}
        onApprove={once ? () => onChoose(rememberedId ?? once.id) : undefined}
        onDeny={deny}
        extraActions={additional.map((option) => (
          <button
            type="button"
            key={option.id}
            className="ui-apc__btn ui-apc__btn--ghost"
            disabled={busy || status !== "pending"}
            onClick={() => onChoose(option.id)}
          >
            {option.label}
          </button>
        ))}
      />
    );
  }

  // 没有单次授权时，持续授权只能逐项点击，不能默认选中或通过回车授予。
  const grants = once
    ? [once, ...options.filter((option) => option.kind === "allow_always")]
    : [];
  const extras = options.filter(
    (option) => option !== reject && !grants.includes(option),
  );
  const scopes = grants.map<PermissionScope>((option) => `acp:${option.id}`);
  // 同一工具可能给出多条不同的前缀规则，短标签与正文逐一对应。
  const rules = options.filter((option) => option.shortLabel);
  const details = rules.map((option, index) =>
    rules.length > 1 ? `${index + 1}. ${option.label}` : option.label,
  );
  const buttonLabel = (option: Choice) => {
    if (!option.shortLabel) return option.label;
    return rules.length > 1
      ? `${option.shortLabel} ${rules.indexOf(option) + 1}`
      : option.shortLabel;
  };
  return (
    <PermissionRequest
      agent={{ name: kind ?? position, avatar: icon }}
      action={title}
      target={kind ? position : undefined}
      risk="safe"
      reason={[description, command, ...details].filter(Boolean).join("\n")}
      previewTitle={kind ?? position}
      previewLimit={locations.length}
      preview={locations.map((path, index) => ({
        id: String(index),
        label: path,
      }))}
      decision={null}
      disabled={busy}
      shortcuts={hotkeys}
      scopes={scopes}
      labels={{
        separator: " · ",
        scopes: t("approval.moreOptions"),
        deny: reject?.label,
        scope: Object.fromEntries(
          grants.map((option, index) => [
            scopes[index],
            {
              text: buttonLabel(option),
              title: option.label,
            },
          ]),
        ),
      }}
      extraActions={extras.map((option) => (
        <button
          key={option.id}
          type="button"
          className="ui-prc__btn"
          disabled={busy}
          aria-label={option.label}
          title={option.label}
          onClick={() => onChoose(option.id)}
        >
          {buttonLabel(option)}
        </button>
      ))}
      onDecisionChange={(decision) => {
        if (!decision) return;
        if (!decision.allow) return deny?.();
        const grant = grants[scopes.indexOf(decision.scope)];
        if (grant) onChoose(grant.id);
      }}
    />
  );
}
