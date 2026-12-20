import { cloneElement, useId, type ReactElement, type ReactNode } from "react";
import { FieldLabel } from "@/shared/ui/field-label";

/** 字段共用设置语义表面；已在Card内时使用plain，避免嵌套表面。 */
export function SettingsFieldGroup({
  title,
  description,
  children,
  surface = "card",
}: {
  surface?: "card" | "plain";
  title?: string;
  description?: string;
  children: ReactNode;
}) {
  const descriptionId = useId();
  return (
    <fieldset
      className="settings-field-group @container min-w-0"
      aria-describedby={description ? descriptionId : undefined}
    >
      {title ? <legend className="settings-field-title">{title}</legend> : null}
      {description ? (
        <p id={descriptionId} className="type-ui text-content-secondary mb-3">
          {description}
        </p>
      ) : null}
      <div
        data-slot={surface === "card" ? "settings-card" : undefined}
        className={surface === "card" ? "ui-sg-card" : "min-w-0"}
      >
        {children}
      </div>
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
  required?: boolean;
}) {
  const id = useId();
  const helpId = help ? `${id}-help` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  return (
    <SettingsFieldRow
      label={
        <FieldLabel htmlFor={id} required={required}>
          {label}
        </FieldLabel>
      }
    >
      <div className="grid min-w-0 gap-1.5">
        {cloneElement(children, {
          id,
          "aria-required": required,
          "aria-invalid": error ? true : undefined,
          "aria-describedby":
            [helpId, errorId].filter(Boolean).join(" ") || undefined,
        })}
        {help && (
          <p id={helpId} className="text-resource-secondary type-ui">
            {help}
          </p>
        )}
        {error && (
          <p role="alert" id={errorId} className="text-destructive type-ui">
            {error}
          </p>
        )}
      </div>
    </SettingsFieldRow>
  );
}
