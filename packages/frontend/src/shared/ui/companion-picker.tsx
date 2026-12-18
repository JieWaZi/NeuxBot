import { Pencil, RotateCcw, Shuffle } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  avatarColors,
  avatarMaterials,
  avatarPresets,
  companionAppearance,
  defaultCompanionAvatar,
  encodeCompanionAppearance,
  randomCompanionAvatar,
  type CompanionAppearance,
} from "@/shared/companion/appearance";
import { cn } from "@/shared/lib/cn";
import { Avatar } from "./avatar";
import { Button } from "./button";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "./tooltip";

export function CompanionPicker({
  label,
  name,
  value,
  onChange,
  inline = false,
  portrait = false,
  portraitAction,
}: {
  label: string;
  name: string;
  value: string;
  onChange: (value: string) => void;
  inline?: boolean;
  portrait?: boolean;
  portraitAction?: ReactNode;
}) {
  const { t } = useTranslation("common");
  const appearance = companionAppearance(value);
  const avatar = encodeCompanionAppearance(appearance);
  const change = (patch: Partial<CompanionAppearance>) =>
    onChange(encodeCompanionAppearance({ ...appearance, ...patch }));

  const nextExpression = () => {
    const index = avatarPresets.findIndex(
      ({ expression }) => expression === appearance.expression,
    );
    return (
      avatarPresets[(index + 1) % avatarPresets.length]?.expression ??
      appearance.expression
    );
  };

  const preview = (
    <Avatar
      name={name}
      src={avatar}
      size={inline ? "preview" : portrait ? "hero" : "xl"}
      preview
      interactive={false}
    />
  );
  const materials = (
    <fieldset
      aria-label={t("companion.picker.material")}
      className="flex flex-wrap gap-1"
    >
      {avatarMaterials.map((material) => (
        <Button
          key={material}
          type="button"
          size="sm"
          variant="choice"
          aria-pressed={appearance.material === material}
          onClick={() => change({ material })}
        >
          {t(`companion.materials.${material}`)}
        </Button>
      ))}
    </fieldset>
  );
  const actions = (
    <TooltipProvider>
      <div className="flex items-center">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label={t("companion.picker.reset")}
              onClick={() => onChange(defaultCompanionAvatar)}
            >
              <RotateCcw />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t("companion.picker.reset")}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label={t("companion.picker.random")}
              onClick={() =>
                onChange(randomCompanionAvatar(appearance.material))
              }
            >
              <Shuffle />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t("companion.picker.random")}</TooltipContent>
        </Tooltip>
      </div>
    </TooltipProvider>
  );
  const toolbar = (
    <div
      className={cn(
        "flex flex-wrap items-center gap-1",
        inline ? "justify-center" : "justify-between",
      )}
    >
      {materials}
      {actions}
    </div>
  );
  const avatars = (
    <fieldset
      className={cn("grid min-w-0 gap-1", inline && "justify-self-center")}
    >
      <legend className="sr-only">{t("companion.picker.avatar")}</legend>
      <div className="grid grid-cols-5 gap-1">
        {avatarPresets.map((preset) => {
          const optionLabel = t(`companion.shapes.${preset.shape}`);
          const changeExpression = () =>
            change({ shape: preset.shape, expression: nextExpression() });
          return (
            <Button
              key={preset.shape}
              type="button"
              size="icon-lg"
              variant="choice"
              className={inline ? undefined : "relative w-full"}
              aria-label={optionLabel}
              title={t("companion.picker.changeExpression")}
              aria-pressed={appearance.shape === preset.shape}
              onClick={(event) => {
                if (event.detail < 2 && appearance.shape !== preset.shape)
                  change(preset);
              }}
              onDoubleClick={changeExpression}
              onKeyDown={(event) => {
                if (event.shiftKey && event.key === "Enter") {
                  event.preventDefault();
                  changeExpression();
                }
              }}
            >
              <Avatar
                name={name}
                src={encodeCompanionAppearance({
                  ...appearance,
                  ...preset,
                  expression:
                    appearance.shape === preset.shape
                      ? appearance.expression
                      : preset.expression,
                })}
                size="md"
                animated={false}
                preview
                interactive={false}
              />
            </Button>
          );
        })}
      </div>
    </fieldset>
  );
  const colors = (
    <fieldset className="grid min-w-0 gap-1">
      <legend
        className={
          inline ? "sr-only" : "type-ui text-content-secondary mb-1 font-medium"
        }
      >
        {t("companion.picker.color")}
      </legend>
      <div
        className={
          inline
            ? "mx-auto flex max-w-[17.75rem] flex-wrap justify-center gap-1"
            : "grid grid-cols-9 gap-0.5"
        }
      >
        {avatarColors.map((color) => (
          <Button
            key={color}
            type="button"
            size="icon-sm"
            variant="choice"
            shape={inline ? "circle" : undefined}
            className={inline ? undefined : "relative w-full"}
            aria-label={t("companion.picker.colorOption", { color })}
            title={t("companion.picker.colorOption", { color })}
            aria-pressed={appearance.color === color}
            onClick={() => change({ color })}
          >
            <span
              className={cn(
                inline ? "size-icon-md" : "size-icon-lg",
                "rounded-full",
                inline &&
                  appearance.color === color &&
                  "outline-ring outline outline-offset-2",
              )}
              style={{ backgroundColor: color }}
            />
          </Button>
        ))}
      </div>
    </fieldset>
  );

  if (inline)
    return (
      <fieldset className="grid min-w-0 gap-1">
        <legend className="sr-only">{label}</legend>
        <button
          type="button"
          aria-label={t("companion.picker.changeExpression")}
          className="focus-visible:ring-ring group/preview grid cursor-pointer justify-items-center gap-1 justify-self-center rounded-md outline-none focus-visible:ring-2"
          onDoubleClick={() => change({ expression: nextExpression() })}
          onClick={(event) => {
            if (event.detail === 0) change({ expression: nextExpression() });
          }}
        >
          <span className="type-caption text-content-secondary pointer-events-none font-sans font-medium tracking-wide opacity-0 group-hover/preview:opacity-100 group-focus-visible/preview:opacity-100">
            {t("companion.picker.tryDoubleClick")}
          </span>
          {preview}
        </button>
        {colors}
        {avatars}
        {toolbar}
      </fieldset>
    );

  return (
    <div
      className={cn(
        "grid content-start gap-2",
        portrait && "justify-items-center",
      )}
    >
      <span className={portrait ? "sr-only" : "type-label font-medium"}>
        {label}
      </span>
      <div className="relative w-fit">
        <Popover>
          <PopoverTrigger
            type="button"
            aria-label={t("companion.picker.edit", { label })}
            title={t("companion.picker.edit", { label })}
            className={cn(
              "focus-visible:ring-ring w-fit cursor-pointer rounded-md outline-none focus-visible:ring-2",
              portrait && "group relative rounded-full",
            )}
          >
            {preview}
            {portrait && (
              <span className="text-content-secondary size-control-sm group-hover:bg-action-quiet-hover group-focus-visible:bg-action-quiet-hover absolute right-0 bottom-0 grid place-items-center rounded-full">
                <Pencil
                  aria-hidden="true"
                  className="size-icon-xs"
                  strokeWidth={1.5}
                />
              </span>
            )}
          </PopoverTrigger>
          <PopoverContent
            align={portrait ? "center" : "start"}
            variant="selection"
            aria-label={t("companion.picker.edit", { label })}
          >
            <div className="grid gap-3">
              {toolbar}
              {avatars}
              {colors}
            </div>
          </PopoverContent>
        </Popover>
        {portrait && portraitAction ? (
          <div className="absolute bottom-0 left-0">{portraitAction}</div>
        ) : null}
      </div>
    </div>
  );
}
