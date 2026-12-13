import { ChevronDown, CircleAlert, RotateCw, Zap } from "lucide-react";
import { useId, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";

import type {
  GithubComJieWaZiNeuxBotServerApisRuntimeOptionsRuntimeModelOption as Model,
  GithubComJieWaZiNeuxBotServerApisRuntimeOptionsRuntimeOption as Runtime,
  GithubComJieWaZiNeuxBotServerApisRuntimeOptionsRuntimeReasoningOption as Reasoning,
  GithubComJieWaZiNeuxBotServerRepositoriesModelsAiAccount as Account,
} from "@/shared/api/generated/types.gen";
import { usesNativeModelCatalog } from "@/shared/api/runtime-queries";
import {
  useExecutionSelection,
  type ExecutionSelectionState,
} from "@/shared/hooks/use-execution-selection";
import { accountSupportsRuntime } from "@/shared/lib/account-runtime-compatibility";
import { cn } from "@/shared/lib/cn";
import { runtimeDisplayName } from "@/shared/lib/runtime-display-name";
import { Button } from "@/shared/ui/button";
import { ModelPickerTrigger } from "./model-picker-clean";
import { FieldControlTrigger } from "@/shared/ui/field-control-trigger";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { RadioGroup, RadioGroupOption } from "@/shared/ui/radio-group";
import { RuntimeCliIcon } from "@/shared/ui/runtime-cli-icon";
import { SearchField } from "@/shared/ui/search-field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/shared/ui/tooltip";

const inheritEffort = "__default";
const emptyModels: Model[] = [];
const tokenCount = new Intl.NumberFormat("en", { notation: "compact" });
const effortLabels = {
  none: "none",
  minimal: "minimal",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
  ultra: "ultra",
} as const;

function cursorSettings(provider: string, model?: Model) {
  if (provider !== "cursor") return;
  const suffix = model?.id?.match(/\[([^\]]+)\]$/u);
  if (!suffix?.[1]) return;
  // Cursor uses the entire value as the wire ID. These parameters are display facts.
  const params = new URLSearchParams(suffix[1].replaceAll(",", "&"));
  const context = params.get("context");
  return {
    context:
      context && /^\d+(?:\.\d+)?[km]$/iu.test(context) ? context : undefined,
    effort: params.get("reasoning") || params.get("effort") || undefined,
    fast: params.get("fast") === "true",
  };
}

function modelGroups(models: Model[], provider: string, search: string) {
  const groups = new Map<
    string,
    { label: string; rows: { model: Model; free: boolean }[] }
  >();
  const query = search.trim().toLowerCase();
  for (const model of models) {
    if (!model.id) continue;
    const service =
      provider === "opencode" && model.id.includes("/")
        ? (model.id.split("/", 1)[0] ?? "")
        : "";
    const group = provider === "qoder" ? "" : model.group || service;
    const label =
      provider === "qoder"
        ? ""
        : model.groupName || (group === "opencode" ? "OpenCode" : group);
    if (
      !`${model.name ?? ""} ${model.id} ${label}`.toLowerCase().includes(query)
    )
      continue;
    const free =
      model.free === true ||
      (provider === "opencode" &&
        (model.id === "opencode/big-pickle" ||
          /\bfree$/iu.test(model.name?.trim() ?? "")));
    const entry = groups.get(group) ?? { label, rows: [] };
    entry.rows.push({ model, free });
    groups.set(group, entry);
  }
  return [...groups.entries()]
    .map(([id, group]) => ({
      id,
      ...group,
      rows: group.rows.sort((a, b) => Number(b.free) - Number(a.free)),
    }))
    .sort(
      (a, b) =>
        Number(Boolean(b.rows[0]?.free)) - Number(Boolean(a.rows[0]?.free)),
    );
}

type Props = {
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactElement;
  clean?: boolean;
  iconOnly?: boolean;
  runtimes: Runtime[];
  accounts: Account[];
  runtime?: Runtime;
  historicalRuntime?: Runtime;
  accountId?: string;
  models: Model[];
  modelId: string;
  modelName: string;
  defaultModel?: string;
  reasoning: string;
  reasoningOptions?: Reasoning[];
  allowDefaultReasoning: boolean;
  fast?: boolean;
  fastSupported?: boolean;
  catalogState?: string;
  catalogIssue?: ExecutionSelectionState["catalogIssue"];
  pending?: boolean;
  refreshing?: boolean;
  sessionSwitchPending?: boolean;
  disabled?: boolean;
  field?: {
    label: string;
    stacked?: boolean;
    invalid?: boolean;
    inherited?: boolean;
    reset?: { label: string; onSelect: () => void };
  };
  onRefresh?: () => unknown;
  onModel: (runtime: Runtime, accountId: string, model: Model) => void;
  onReasoning: (reasoning: string) => void;
  onFast?: (fast: boolean) => void;
  contextWindow?: string;
  onContextWindow?: (contextWindow: string) => void;
};

function ExecutionModelDirectory({
  provider,
  models,
  search,
  modelId,
  defaultModel,
  selectedContextSize,
  account,
  inherited,
  disabled,
  pending,
  catalogIssue,
  runtimeAvailable,
  effortName,
  selectModel,
}: {
  provider: string;
  models: Model[];
  search: string;
  modelId: string;
  defaultModel?: string;
  selectedContextSize?: number;
  account?: Account;
  inherited?: boolean;
  disabled: boolean;
  pending?: boolean;
  catalogIssue?: ExecutionSelectionState["catalogIssue"];
  runtimeAvailable: boolean;
  effortName: (value: string, name?: string) => string;
  selectModel: (id: string) => void;
}) {
  const { t, i18n } = useTranslation(["chat", "common", "aiAccounts"]);
  const creditMultiplier = new Intl.NumberFormat(i18n.resolvedLanguage, {
    maximumFractionDigits: 4,
  });
  const groups = useMemo(
    () => modelGroups(models, provider, search),
    [models, provider, search],
  );
  return (
    <>
      <RadioGroup
        aria-label={t("chat:modelPicker.chooseModel")}
        value={modelId}
        className="gap-0"
        onValueChange={selectModel}
      >
        {groups.map(({ id, label, rows }) => (
          <div key={id} role="group" aria-label={label || undefined}>
            {label ? (
              <div className="text-content-secondary type-ui px-2 pt-2 pb-1">
                {label}
              </div>
            ) : null}
            {rows.map(({ model, free }) => {
              const encoded = cursorSettings(provider, model);
              const size =
                (model.id === modelId && selectedContextSize) ||
                model.contextWindowTokens ||
                account?.modelContextSizes?.[model.id ?? ""];
              const context =
                size && size > 0 ? tokenCount.format(size) : encoded?.context;
              const maximum = model.maxContextWindowTokens;
              const contextLabel =
                maximum && maximum !== size
                  ? [context, tokenCount.format(maximum)]
                      .filter(Boolean)
                      .join(" / ")
                  : context;
              const effort = model.reasoningOptions?.length
                ? model.defaultReasoning
                : encoded?.effort;
              const nativeEffortName = model.reasoningOptions?.find(
                (option) => option.id === effort,
              )?.name;
              const detail = [
                contextLabel,
                effort &&
                  effort !== "default" &&
                  effortName(effort, nativeEffortName),
                encoded?.fast && t("common:executionSelection.fast"),
              ]
                .filter(Boolean)
                .join(" · ");
              const name = model.name || model.id;
              const creditLabel =
                model.creditMultiplier != null
                  ? t("chat:modelPicker.creditMultiplier", {
                      value: creditMultiplier.format(model.creditMultiplier),
                    })
                  : undefined;
              return (
                <RadioGroupOption
                  key={model.id}
                  value={model.id ?? ""}
                  aria-label={name}
                  aria-description={creditLabel}
                  leadingIndicator
                  title={
                    maximum
                      ? t("chat:modelPicker.maximumContext", {
                          size: tokenCount.format(maximum),
                        })
                      : undefined
                  }
                  disabled={disabled}
                  onClick={
                    inherited && model.id === modelId && model.id
                      ? () => selectModel(model.id ?? "")
                      : undefined
                  }
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                    {detail ? (
                      <span className="text-content-secondary type-caption max-w-1/2 shrink-0 truncate">
                        {detail}
                      </span>
                    ) : null}
                    {free ? (
                      <span className="bg-muted text-content-secondary type-caption shrink-0 rounded-full px-1.5">
                        {t("chat:modelPicker.free")}
                      </span>
                    ) : null}
                    {model.id === defaultModel ? (
                      <span className="text-content-secondary type-caption shrink-0">
                        {t("chat:modelPicker.defaultReasoning")}
                      </span>
                    ) : null}
                    {creditLabel ? (
                      <span className="text-content-secondary type-caption shrink-0 tabular-nums">
                        {creditLabel}
                      </span>
                    ) : null}
                  </span>
                </RadioGroupOption>
              );
            })}
          </div>
        ))}
      </RadioGroup>
      {pending || catalogIssue || !models.length || !groups.length ? (
        <div className="text-content-secondary type-ui px-2 py-2" role="status">
          {pending
            ? t("common:executionSelection.loading")
            : !runtimeAvailable
              ? t("chat:runtimeUnavailable")
              : catalogIssue
                ? t(`common:executionSelection.${catalogIssue}`)
                : models.length
                  ? t("aiAccounts:noMatchingModels")
                  : t("aiAccounts:noModelsSelected")}
        </div>
      ) : null}
    </>
  );
}

/** 浏览目录时保留当前配置，选中模型后一次提交执行选择。 */
export function ExecutionPicker(props: Props) {
  const { t } = useTranslation(["chat", "common", "aiAccounts"]);
  const [open, setOpen] = useState(false);
  const visible = open && !props.disabled;
  if (open && props.disabled) setOpen(false);
  const [preview, setPreview] = useState<{
    runtimeId: string;
    accountId: string;
  }>();
  const [search, setSearch] = useState("");
  const fieldValueId = useId();
  const runtimes = props.runtimes.filter(
    (runtime) => runtime.id && runtime.installed === true,
  );
  const runtime =
    runtimes.find((item) => item.id === preview?.runtimeId) ??
    runtimes.find((item) => item.id === props.runtime?.id) ??
    runtimes.find((item) => item.enabled) ??
    runtimes[0];
  const provider = runtime?.baseRuntimeId || runtime?.id || "";
  const compatible = props.accounts.filter(
    (account) =>
      account.id &&
      account.runtimeId === runtime?.id &&
      accountSupportsRuntime(account, provider),
  );
  const accountId =
    (runtime?.id && runtime.id === preview?.runtimeId
      ? preview.accountId
      : runtime?.id && runtime.id === props.runtime?.id
        ? props.accountId
        : runtime?.defaultAccountId) || "system";
  const account = compatible.find((item) => item.id === accountId);
  const accountMissing = accountId !== "system" && !account;
  const browsing = Boolean(
    runtime &&
    (runtime.id !== props.runtime?.id ||
      accountId !== (props.accountId || "system")),
  );
  const directory = useExecutionSelection({
    runtime,
    value: { runtimeId: runtime?.id, accountId },
    enabled: visible && browsing,
  });
  const models = !runtime
    ? emptyModels
    : browsing
      ? directory.models
      : props.models;
  const defaultModel =
    (browsing ? directory.defaultModel : props.defaultModel) ||
    (accountId === (runtime?.defaultAccountId || "system")
      ? runtime?.defaultModel
      : account?.defaultModel);
  const modelId = !runtime || browsing ? "" : props.modelId;
  const selected = useMemo(
    () => models.find((model) => model.id === modelId),
    [models, modelId],
  );
  const reasoningOptions = browsing
    ? []
    : (props.reasoningOptions ?? []).flatMap(({ id, name }) =>
        id ? [{ id, name }] : [],
      );
  const native = usesNativeModelCatalog(provider);
  const catalogState = !runtime
    ? undefined
    : browsing
      ? directory.catalogState
      : props.catalogState;
  const catalogIssue = !runtime
    ? undefined
    : browsing
      ? directory.catalogIssue
      : props.catalogIssue;
  const catalogRefreshFailed = catalogState === "stale";
  const inlineCatalogIssue =
    catalogIssue === "catalogStale" ? undefined : catalogIssue;
  const pending = !runtime
    ? !props.runtimes.length && props.pending
    : browsing
      ? native
        ? directory.catalogPending
        : directory.loading
      : props.pending;
  const refreshing = browsing ? directory.catalogRefreshing : props.refreshing;
  const refresh = native
    ? browsing
      ? directory.refreshCatalog
      : props.onRefresh
    : undefined;
  const settingsDisabled = Boolean(
    props.disabled || props.sessionSwitchPending,
  );
  const modelsDisabled = settingsDisabled || runtime?.enabled === false;
  const fixed = cursorSettings(provider, selected);
  const contextWindows = (selected?.contextWindowOptions ?? []).flatMap(
    ({ id, tokens }) => (id && tokens ? [{ id, tokens }] : []),
  );
  const nativeDefaultEffort = reasoningOptions.find(
    (option) => option.id === "default",
  )?.id;
  const canInheritEffort = props.allowDefaultReasoning && !nativeDefaultEffort;
  const hasEffort =
    reasoningOptions.length > 1 ||
    (Boolean(props.field) && canInheritEffort && reasoningOptions.length === 1);
  const showReasoning =
    Boolean(runtime) && !browsing && (hasEffort || Boolean(fixed?.effort));
  const showContextWindow =
    Boolean(props.onContextWindow) && contextWindows.length > 1;
  const fallbackEffort =
    nativeDefaultEffort ??
    (props.allowDefaultReasoning ? inheritEffort : reasoningOptions[0]?.id);
  const selectedEffort = reasoningOptions.find(
    (option) => option.id === props.reasoning,
  );
  const triggerRuntime = props.runtime ?? props.historicalRuntime;
  const triggerName =
    props.modelName ||
    runtimeDisplayName(triggerRuntime) ||
    t("chat:runtimeUnavailable");
  const triggerAccount = props.accounts.find(
    (item) =>
      item.id === props.accountId && item.runtimeId === props.runtime?.id,
  );
  const chooseModel = t("chat:modelPicker.chooseModel");
  const runtimeName = runtimeDisplayName(runtime);
  const refreshLabel = t("aiAccounts:refreshModels");
  const refreshFailureLabel = catalogRefreshFailed
    ? t("common:executionSelection.catalogStale")
    : undefined;

  const effortName = (value: string, name?: string) => {
    if (value === "default") return t("chat:modelPicker.defaultReasoning");
    const label = Object.entries(effortLabels).find(
      ([id]) => id === value,
    )?.[1];
    return label ? t(`chat:modelPicker.efforts.${label}`) : name || value;
  };
  const triggerEffort =
    selectedEffort?.id && showReasoning
      ? effortName(selectedEffort.id, selectedEffort.name)
      : undefined;

  const icon = (
    <RuntimeCliIcon
      runtimeId={triggerRuntime?.baseRuntimeId || triggerRuntime?.id}
      size={14}
    />
  );
  const selection = (
    <>
      {icon}
      <span className="truncate">{triggerName}</span>
      {triggerAccount ? (
        <span className="text-content-secondary truncate">
          {triggerAccount.name}
        </span>
      ) : null}
      {triggerEffort ? (
        <span className="text-content-secondary shrink-0 truncate">
          {triggerEffort}
        </span>
      ) : null}
    </>
  );
  const selectModel = (id: string) => {
    const model = models.find((item) => item.id === id);
    if (runtime && model) props.onModel(runtime, accountId, model);
  };

  return (
    <Popover
      open={visible}
      onOpenChange={(next) => {
        setOpen(next);
        props.onOpenChange?.(next);
        setPreview(undefined);
        setSearch("");
      }}
    >
      <PopoverTrigger asChild disabled={props.disabled}>
        {props.trigger ??
          (props.field ? (
            <FieldControlTrigger
              aria-label={props.field.label}
              aria-describedby={fieldValueId}
              aria-invalid={props.field.invalid || undefined}
              disabled={props.disabled}
            >
              {!props.field.stacked ? (
                <span className="shrink-0 font-medium">
                  {props.field.label}
                </span>
              ) : null}
              <span
                id={fieldValueId}
                className={cn(
                  "flex min-w-0 flex-1 items-center gap-1.5",
                  !props.field.stacked && "justify-end",
                )}
              >
                {selection}
              </span>
            </FieldControlTrigger>
          ) : props.clean ? (
            <ModelPickerTrigger
              disabled={props.disabled}
              icon={icon}
              label={chooseModel}
              name={triggerName}
              account={triggerAccount?.name}
              effort={triggerEffort}
              fast={props.fast}
            />
          ) : (
            <Button
              type="button"
              data-testid="composer-model-control"
              disabled={props.disabled}
              aria-label={
                props.iconOnly
                  ? [
                      chooseModel,
                      triggerName,
                      triggerAccount?.name,
                      triggerEffort,
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  : undefined
              }
              title={props.iconOnly ? chooseModel : undefined}
              size={props.iconOnly ? "icon-sm" : "sm"}
              variant="ghost"
              shape={props.iconOnly ? undefined : "capsule"}
              className={props.iconOnly ? "shrink-0" : "max-w-65"}
            >
              {props.iconOnly ? (
                icon
              ) : (
                <>
                  {selection}
                  {props.fast ? (
                    <Zap aria-hidden className="text-accent fill-current" />
                  ) : null}
                  <ChevronDown
                    aria-hidden
                    className="text-content-secondary shrink-0"
                  />
                </>
              )}
            </Button>
          ))}
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align={props.iconOnly ? "end" : "start"}
        width="wide"
        variant="selection"
        aria-label={chooseModel}
        onInteractOutside={(event) => {
          if (props.sessionSwitchPending) event.preventDefault();
        }}
        className="flex h-[min(28rem,var(--radix-popover-content-available-height))] min-h-0 overflow-hidden p-0"
      >
        <TooltipProvider>
          <div
            role="group"
            aria-label={t("chat:runtimeSection")}
            className="bg-muted/50 flex shrink-0 flex-col gap-1 overflow-y-auto p-2"
          >
            {runtimes.map((item) => {
              const name = runtimeDisplayName(item);
              return (
                <Tooltip key={item.id}>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="choice"
                      size="icon"
                      disabled={!item.enabled || props.disabled}
                      aria-label={name}
                      aria-pressed={runtime?.id === item.id}
                      onClick={() => {
                        if (runtime?.id === item.id) return;
                        setPreview({
                          runtimeId: item.id ?? "",
                          accountId:
                            item.id === props.runtime?.id
                              ? props.accountId || "system"
                              : item.defaultAccountId || "system",
                        });
                        setSearch("");
                      }}
                    >
                      <RuntimeCliIcon
                        runtimeId={item.baseRuntimeId || item.id}
                      />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="left">{name}</TooltipContent>
                </Tooltip>
              );
            })}
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex shrink-0 flex-col gap-2 p-3">
              <div className="flex items-center gap-1">
                <div className="min-w-0 flex-1">
                  <div className="type-body truncate font-semibold">
                    {runtimeName || t("chat:runtimeUnavailable")}
                  </div>
                  {runtime?.version ? (
                    <div className="text-content-secondary type-caption truncate">
                      {runtime.version}
                    </div>
                  ) : null}
                </div>
                {runtime && props.onFast && props.fastSupported && !browsing ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={settingsDisabled}
                        aria-label={t("common:executionSelection.fast")}
                        aria-pressed={props.fast === true}
                        onClick={() => props.onFast?.(!props.fast)}
                      >
                        <Zap
                          aria-hidden
                          className={
                            props.fast ? "text-accent fill-current" : undefined
                          }
                        />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                      {t("common:executionSelection.fast")}
                    </TooltipContent>
                  </Tooltip>
                ) : null}
                {refreshFailureLabel ? (
                  <span
                    className="text-warning shrink-0"
                    role="status"
                    title={refreshFailureLabel}
                  >
                    <CircleAlert
                      aria-hidden
                      className="size-icon-sm"
                      strokeWidth={1.5}
                    />
                    <span className="sr-only">{refreshFailureLabel}</span>
                  </span>
                ) : null}
                {refresh ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={pending || refreshing}
                        aria-busy={pending || refreshing || undefined}
                        aria-label={refreshLabel}
                        onClick={() => void refresh()}
                      >
                        <RotateCw
                          aria-hidden
                          className={refreshing ? "animate-spin" : undefined}
                        />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{refreshLabel}</TooltipContent>
                  </Tooltip>
                ) : null}
              </div>
              {compatible.length || accountMissing ? (
                <Select
                  value={accountId}
                  disabled={props.disabled}
                  onValueChange={(value) => {
                    setPreview({
                      runtimeId: runtime?.id ?? "",
                      accountId: value,
                    });
                    setSearch("");
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    aria-label={t("common:executionSelection.account")}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {accountMissing ? (
                      <SelectItem value={accountId} disabled>
                        {accountId} ·{" "}
                        {t("common:executionSelection.unavailable")}
                      </SelectItem>
                    ) : null}
                    <SelectItem value="system">
                      {t("aiAccounts:system")}
                    </SelectItem>
                    {compatible.map((item) => (
                      <SelectItem key={item.id} value={item.id ?? ""}>
                        {item.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : null}
              <SearchField
                width="full"
                aria-label={t("aiAccounts:searchModels")}
                placeholder={t("aiAccounts:searchModels")}
                clearLabel={t("aiAccounts:clearSearch")}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            <div
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2"
              aria-busy={pending || undefined}
            >
              <ExecutionModelDirectory
                provider={provider}
                models={models}
                search={search}
                modelId={modelId}
                defaultModel={defaultModel}
                selectedContextSize={
                  contextWindows.find(({ id }) => id === props.contextWindow)
                    ?.tokens
                }
                account={account}
                inherited={props.field?.inherited}
                disabled={modelsDisabled}
                pending={pending}
                catalogIssue={inlineCatalogIssue}
                runtimeAvailable={Boolean(runtime)}
                effortName={effortName}
                selectModel={selectModel}
              />
            </div>
            {showReasoning || showContextWindow || props.field?.reset ? (
              <div className="border-border-default flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t px-3 py-2">
                {props.field?.reset ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={settingsDisabled}
                    onClick={props.field.reset.onSelect}
                  >
                    {props.field.reset.label}
                  </Button>
                ) : null}
                {showReasoning ? (
                  <div className="flex min-w-0 flex-auto items-center justify-between gap-2">
                    <span className="text-content-secondary type-ui shrink-0 whitespace-nowrap">
                      {t("chat:modelPicker.reasoning")}
                    </span>
                    {hasEffort ? (
                      <Select
                        value={selectedEffort?.id || fallbackEffort}
                        onValueChange={(value) =>
                          props.onReasoning(
                            value === inheritEffort ? "" : value,
                          )
                        }
                      >
                        <SelectTrigger
                          size="sm"
                          className="max-w-40 min-w-0"
                          disabled={settingsDisabled}
                          aria-label={t("chat:modelPicker.chooseReasoning")}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {canInheritEffort ? (
                            <SelectItem value={inheritEffort}>
                              {t("chat:modelPicker.defaultReasoning")}
                            </SelectItem>
                          ) : null}
                          {reasoningOptions.map((option) => (
                            <SelectItem key={option.id} value={option.id}>
                              {effortName(option.id, option.name)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <span className="text-content-secondary type-ui text-right">
                        {t("chat:modelPicker.fixedReasoning", {
                          effort: effortName(fixed?.effort ?? ""),
                          runtime: runtimeName,
                        })}
                      </span>
                    )}
                  </div>
                ) : null}
                {showContextWindow ? (
                  <div className="flex min-w-0 flex-auto items-center justify-between gap-2">
                    <span className="text-content-secondary type-ui shrink-0 whitespace-nowrap">
                      {t("chat:modelPicker.contextWindow")}
                    </span>
                    <Select
                      value={
                        props.contextWindow ||
                        selected?.defaultContextWindow ||
                        ""
                      }
                      onValueChange={props.onContextWindow}
                    >
                      <SelectTrigger
                        size="sm"
                        className="max-w-40 min-w-0"
                        disabled={settingsDisabled}
                        aria-label={t("chat:modelPicker.contextWindow")}
                      >
                        <SelectValue
                          placeholder={t("chat:modelPicker.defaultReasoning")}
                        />
                      </SelectTrigger>
                      <SelectContent>
                        {contextWindows.map((option) => (
                          <SelectItem key={option.id} value={option.id}>
                            {tokenCount.format(option.tokens)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </TooltipProvider>
      </PopoverContent>
    </Popover>
  );
}
