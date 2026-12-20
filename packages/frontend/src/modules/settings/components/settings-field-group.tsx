import { cloneElement, useId, type ReactElement, type ReactNode } from "react";
import { FieldLabel } from "@/shared/ui/field-label";
import { SettingsCard } from "./settings-section-layout";

/** 字段共用设置语义表面；已在Card内时使用plain，避免嵌套表面。 */
export function SettingsFieldGroup({
  title,
  description,
  trailing,
  children,
  surface = "card",
}: {
  surface?: "card" | "plain";
  title?: string;
  description?: string;
  trailing?: ReactNode;
  children: ReactNode;
}) {
  const descriptionId = useId();
  const titleId = useId();
  return (
    <fieldset
      className="settings-field-group @container min-w-0"
      aria-labelledby={title && trailing ? titleId : undefined}
      aria-describedby={description ? descriptionId : undefined}
    >
      {title && trailing ? (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h2 id={titleId} className="settings-field-title">
            {title}
          </h2>
          {trailing}
        </div>
      ) : title ? (
        <legend className="settings-field-title">{title}</legend>
      ) : null}
      {description ? (
        <p id={descriptionId} className="type-ui text-content-secondary mb-3">
          {description}
        </p>
      ) : null}
      {surface === "card" ? (
        <SettingsCard>{children}</SettingsCard>
      ) : (
        <div className="min-w-0">{children}</div>
      )}
    </fieldset>
  );
}

/** 窄容器改为上下排列，控件密度保持不变。 */
export function SettingsFieldRow({
  label,
  htmlFor,
  children,
}: {
  label: ReactNode;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="settings-field-row">
      {htmlFor ? (
        <label
          htmlFor={htmlFor}
          className="type-label text-content-primary font-medium"
        >
          {label}
        </label>
      ) : (
        <div className="type-label text-content-primary font-medium">
          {label}
        </div>
      )}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** 为单个控件关联可见标签、必填标记、格式提示与校验错误。 */
export function SettingsFormField({
  children,
  error,
  help,
  label,
  layout = "row",
  required,
}: {
  children: ReactElement<{
    id?: string;
    "aria-describedby"?: string;
    "aria-required"?: boolean;
    "aria-invalid"?: boolean;
  }>;
  error?: string;
  help?: string;
  label: string;
  layout?: "row" | "stack";
  required?: boolean;
}) {
  const id = useId();
  const helpId = help ? `${id}-help` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const heading = (
    <FieldLabel htmlFor={id} required={required} className="type-body">
      {label}
    </FieldLabel>
  );
  const control = cloneElement(children, {
    id,
    "aria-required": required,
    "aria-invalid": error ? true : undefined,
    "aria-describedby":
      [helpId, errorId].filter(Boolean).join(" ") || undefined,
  });
  const feedback = error && (
    <p role="alert" id={errorId} className="text-destructive type-ui">
      {error}
    </p>
  );
  if (layout === "stack") {
    return (
      <div className="settings-field-stack grid min-w-0 content-start gap-1.5">
        {heading}
        {control}
        {help && (
          <p id={helpId} className="text-content-secondary type-ui">
            {help}
          </p>
        )}
        {feedback}
      </div>
    );
  }
  return (
    <SettingsFieldRow
      label={
        <div className="ui-sg-label">
          {heading}
          {help && <small id={helpId}>{help}</small>}
        </div>
      }
    >
      <div className="grid min-w-0 gap-1.5">
        {control}
        {feedback}
      </div>
    </SettingsFieldRow>
  );
}
