import { Plus, Trash2 } from "lucide-react";
import { useId, useRef } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";
import { FieldLabel } from "@/shared/ui/field-label";
import { Input } from "@/shared/ui/input";
import {
  ResourceCatalogRow,
  ResourceCatalogRows,
} from "@/shared/ui/resource-catalog";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/shared/ui/tooltip";
import type { SecretField } from "../model/types";

export function ConnectorSecretFields({
  builtIn,
  pending,
  fields,
  label,
  namePlaceholder,
  error,
  onChange,
}: {
  builtIn: boolean;
  pending: boolean;
  fields: SecretField[];
  label: string;
  namePlaceholder: string;
  error?: string;
  onChange: (fields: SecretField[]) => void;
}) {
  const { t } = useTranslation("connector");
  const id = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  const newRow = useRef<string | null>(null);
  if (builtIn && !fields.length) return null;

  const add = () => {
    const draftId = crypto.randomUUID();
    newRow.current = draftId;
    onChange([...fields, { draftId, name: "", value: "" }]);
  };
  const update = (field: SecretField, patch: Partial<SecretField>) => {
    onChange(
      fields.map((item) => (item === field ? { ...field, ...patch } : item)),
    );
  };
  const invalid = error
    ? fields.find((field) => !field.name?.trim())
    : undefined;

  return (
    <section
      aria-labelledby={id}
      className="border-resource-border @container/secrets min-w-0 border-t"
    >
      <ResourceCatalogRow className="flex-wrap justify-between">
        <h3 id={id} className="type-body text-resource-content font-medium">
          {label}
        </h3>
        {!builtIn && (
          <Button
            ref={addButton}
            type="button"
            size="catalog-form"
            variant="catalog-outline"
            disabled={pending}
            onClick={add}
          >
            <Plus aria-hidden />
            {t("form.addSecret")}
          </Button>
        )}
      </ResourceCatalogRow>
      <TooltipProvider>
        <ResourceCatalogRows>
          {fields.map((field) => {
            const key = field.id ?? field.draftId ?? field.name;
            const rowId = `${id}-${key}`;
            const showError = field === invalid;
            const removeLabel = [t("form.removeSecret"), field.name?.trim()]
              .filter(Boolean)
              .join(" ");
            return (
              <ResourceCatalogRow key={key} className="flex-wrap gap-2 pt-2">
                <div className="grid min-w-0 flex-1 basis-60 gap-3 @min-[32rem]/secrets:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
                  <div className="grid min-w-0 content-start gap-1.5">
                    <FieldLabel htmlFor={`${rowId}-name`} required={!builtIn}>
                      {t("form.secretName")}
                    </FieldLabel>
                    <Input
                      ref={(node) => {
                        if (node && newRow.current === field.draftId) {
                          newRow.current = null;
                          node.focus();
                        }
                      }}
                      id={`${rowId}-name`}
                      appearance="catalog"
                      aria-required={!builtIn}
                      aria-invalid={showError || undefined}
                      aria-describedby={
                        showError ? `${rowId}-error` : undefined
                      }
                      value={field.name ?? ""}
                      disabled={builtIn || pending}
                      placeholder={namePlaceholder}
                      onChange={(event) =>
                        update(field, { name: event.target.value })
                      }
                    />
                    {showError && (
                      <p
                        id={`${rowId}-error`}
                        role="alert"
                        className="type-ui text-destructive"
                      >
                        {error}
                      </p>
                    )}
                  </div>
                  <div className="grid min-w-0 content-start gap-1.5">
                    <FieldLabel htmlFor={`${rowId}-value`}>
                      {t("form.secretValue")}
                    </FieldLabel>
                    <Input
                      id={`${rowId}-value`}
                      appearance="catalog"
                      type="password"
                      autoComplete="new-password"
                      disabled={pending}
                      value={field.value ?? ""}
                      placeholder={
                        field.clear
                          ? t("form.secretWillClear")
                          : field.configured
                            ? t("form.secretKeep")
                            : t("form.secretValuePlaceholder")
                      }
                      onChange={(event) =>
                        update(field, {
                          clear: undefined,
                          value: event.target.value,
                        })
                      }
                    />
                  </div>
                </div>
                <div className="ml-auto flex items-center gap-1 self-end">
                  {field.configured && (
                    <Button
                      type="button"
                      size="catalog-form"
                      variant="catalog-ghost"
                      disabled={pending}
                      onClick={() =>
                        update(field, {
                          clear: field.clear ? undefined : true,
                          value: "",
                        })
                      }
                    >
                      {field.clear
                        ? t("form.undoClear")
                        : t("form.clearSecret")}
                    </Button>
                  )}
                  {!builtIn && (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          size="icon"
                          variant="catalog-danger"
                          disabled={pending}
                          aria-label={removeLabel}
                          onClick={() => {
                            onChange(fields.filter((item) => item !== field));
                            addButton.current?.focus();
                          }}
                        >
                          <Trash2 aria-hidden />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>{removeLabel}</TooltipContent>
                    </Tooltip>
                  )}
                </div>
              </ResourceCatalogRow>
            );
          })}
        </ResourceCatalogRows>
      </TooltipProvider>
    </section>
  );
}
