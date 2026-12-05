import { zodResolver } from "@hookform/resolvers/zod";
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { CircleAlert, Crown, Trash2 } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import {
  localApiErrorMessage,
  withLocalErrorMutation,
} from "@/shared/api/local-error-surface";
import type {
  GithubComJieWaZiNeuxBotServerApisChannelsChannelDetail as ChannelDetail,
  GithubComJieWaZiNeuxBotServerApisChannelsChannelInput as ChannelInput,
  GithubComJieWaZiNeuxBotServerRepositoriesModelsWaker as Waker,
} from "@/shared/api/generated/types.gen";
import { Avatar } from "@/shared/ui/avatar";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { Dialog, DialogContent, DialogFooter } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { FieldLabel } from "@/shared/ui/field-label";
import { SearchField } from "@/shared/ui/search-field";
import { RouteSearchDraft } from "@/shared/ui/route-search-draft";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import { useExecutionSelection } from "@/shared/hooks/use-execution-selection";
import { defaultNewChatPermission } from "@/shared/lib/runtime-permissions";
import { ExecutionConfigurationFields } from "@/shared/ui/execution-configuration-fields";
import { Textarea } from "@/shared/ui/textarea";

import {
  createChannelMutation,
  getChannelQueryKey,
  teamQueryKeys,
  teamWakersInfiniteOptions,
  updateChannelMutation,
} from "../api/channel-queries";
import { useTeamMembershipUpdate } from "../api/use-team-membership-update";
import {
  teamMemberLimits,
  teamMembershipFromDetail,
} from "../model/team-membership";

const permissionLevelSchema = z.enum(["auto", "default", "full-access"]);
const memberSchema = z.object({
  accountId: z.string(),
  model: z.string(),
  permissionLevel: permissionLevelSchema,
  reasoning: z.string(),
  fast: z.boolean().optional(),
  runtimeId: z.string().min(1),
  wakerId: z.string().min(1),
});
const teamFormFields = z.object({
  description: z.string().trim().max(1000),
  leadWakerId: z.string(),
  members: z.array(memberSchema),
  name: z.string().trim().min(1),
});
const addMembersSchema = teamFormFields.extend({
  members: z.array(memberSchema).min(1).max(teamMemberLimits.max),
});
const teamFormSchema = teamFormFields
  .extend({
    members: z
      .array(memberSchema)
      .min(teamMemberLimits.min)
      .max(teamMemberLimits.max),
  })
  .superRefine((values, context) => {
    if (
      !values.leadWakerId ||
      !values.members.some((member) => member.wakerId === values.leadWakerId)
    ) {
      context.addIssue({
        code: "custom",
        message: "lead-required",
        path: ["leadWakerId"],
      });
    }
  });

type TeamFormValues = z.infer<typeof teamFormSchema>;
type TeamMemberValues = TeamFormValues["members"][number];

type TeamFormDialogProps = {
  detail?: ChannelDetail;
  membersOnly?: boolean;
  onOpenChange: (open: boolean) => void;
  open: boolean;
};

function initialValues(
  detail?: ChannelDetail,
  membersOnly = false,
): TeamFormValues {
  const membership = teamMembershipFromDetail(detail);
  return {
    name: detail?.channel?.name ?? "",
    description: detail?.channel?.description ?? "",
    ...membership,
    members: membersOnly ? [] : membership.members,
  };
}

export function TeamFormDialog({
  detail,
  membersOnly = false,
  onOpenChange,
  open,
}: TeamFormDialogProps) {
  const { t } = useTranslation("team");
  const sceneActive = useRouteSceneActive();
  const active = sceneActive && open;
  const id = useId();
  const queryClient = useQueryClient();
  const channel = detail?.channel;
  const editing = Boolean(channel?.id);
  const form = useForm<TeamFormValues>({
    defaultValues: initialValues(detail, membersOnly),
    mode: "onChange",
    resolver: zodResolver(membersOnly ? addMembersSchema : teamFormSchema),
  });
  const [search, setSearch] = useState("");
  const [selectedWakers, setSelectedWakers] = useState<Map<string, Waker>>(
    () =>
      new Map(
        (detail?.members ?? []).flatMap((member) =>
          member.waker?.id ? ([[member.waker.id, member.waker]] as const) : [],
        ),
      ),
  );
  const members = useWatch({ control: form.control, name: "members" });
  const leadWakerId = useWatch({
    control: form.control,
    name: "leadWakerId",
  });
  const name = useWatch({ control: form.control, name: "name" });
  const description = useWatch({
    control: form.control,
    name: "description",
  });
  const wakersQuery = useInfiniteQuery({
    ...teamWakersInfiniteOptions(search.trim()),
    enabled: active,
    subscribed: active,
  });
  const defaultExecution = useExecutionSelection({
    value: { permissionLevel: defaultNewChatPermission },
    enabled: active,
  });
  const runtimesQuery = defaultExecution.runtimesQuery;
  const create = useMutation(withLocalErrorMutation(createChannelMutation()));
  const update = useMutation(withLocalErrorMutation(updateChannelMutation()));
  const updateMembers = useTeamMembershipUpdate(channel?.id ?? "");
  const mutation = membersOnly ? updateMembers : editing ? update : create;
  const wakers = useMemo(
    () => wakersQuery.data?.pages.flatMap((page) => page.resources ?? []) ?? [],
    [wakersQuery.data?.pages],
  );
  const defaultRuntime = defaultExecution.runtime;
  const wakerById = useMemo(
    () =>
      new Map([
        ...selectedWakers,
        ...wakers.flatMap((waker) =>
          waker.id ? ([[waker.id, waker]] as const) : [],
        ),
      ]),
    [selectedWakers, wakers],
  );
  const saved = teamMembershipFromDetail(detail);
  const savedIds = new Set(saved.members.map(({ wakerId }) => wakerId));
  const eligibleMembers = membersOnly
    ? members.filter(({ wakerId }) => !savedIds.has(wakerId))
    : members;
  const totalMembers = membersOnly
    ? saved.members.length + eligibleMembers.length
    : members.length;
  const choices = membersOnly
    ? wakers.filter(({ id }) => id && !savedIds.has(id))
    : wakers;

  const setMembers = (nextMembers: TeamMemberValues[]) => {
    form.setValue("members", nextMembers, {
      shouldDirty: true,
      shouldValidate: true,
    });
  };
  const setLeadWakerId = (wakerId: string) => {
    form.setValue("leadWakerId", wakerId, {
      shouldDirty: true,
      shouldValidate: true,
    });
  };
  const toggleMember = (wakerId: string) => {
    if (membersOnly && savedIds.has(wakerId)) return;
    if (members.some((member) => member.wakerId === wakerId)) {
      setMembers(members.filter((member) => member.wakerId !== wakerId));
      if (leadWakerId === wakerId) setLeadWakerId("");
      setSelectedWakers((selected) => {
        const nextSelected = new Map(selected);
        nextSelected.delete(wakerId);
        return nextSelected;
      });
      return;
    }
    if (totalMembers >= teamMemberLimits.max || !defaultRuntime) return;
    const waker = wakerById.get(wakerId);
    if (waker) {
      setSelectedWakers((selected) => new Map(selected).set(wakerId, waker));
    }
    setMembers([...members, { wakerId, ...defaultExecution.selection }]);
    if (!membersOnly && !members.length && !leadWakerId)
      setLeadWakerId(wakerId);
  };
  const updateMember = (wakerId: string, patch: Partial<TeamMemberValues>) => {
    setMembers(
      members.map((member) =>
        member.wakerId === wakerId ? { ...member, ...patch } : member,
      ),
    );
  };
  const close = () => {
    mutation.reset();
    onOpenChange(false);
  };
  const canSubmit = membersOnly
    ? eligibleMembers.length > 0 && totalMembers <= teamMemberLimits.max
    : teamFormSchema.safeParse({ name, description, leadWakerId, members })
        .success;
  const submit = form.handleSubmit(async (values) => {
    if (!canSubmit || mutation.isPending) return;
    const body: ChannelInput = {
      name: values.name.trim(),
      description: values.description.trim(),
      leadWakerId: values.leadWakerId,
      members: values.members,
    };
    try {
      if (editing && channel?.id) {
        if (membersOnly) {
          await updateMembers.mutateAsync({
            path: { channelId: channel.id },
            body: {
              membership: {
                leadWakerId: saved.leadWakerId,
                members: [
                  ...saved.members,
                  ...values.members.filter(
                    ({ wakerId }) => !savedIds.has(wakerId),
                  ),
                ],
              },
            },
          });
          close();
          return;
        }
        await update.mutateAsync({ path: { channelId: channel.id }, body });
        await queryClient.invalidateQueries({
          queryKey: teamQueryKeys.channels(),
        });
        await queryClient.invalidateQueries({
          queryKey: getChannelQueryKey({ path: { channelId: channel.id } }),
        });
        close();
        return;
      }
      await create.mutateAsync({ body });
      await queryClient.invalidateQueries({
        queryKey: teamQueryKeys.channels(),
      });
      close();
    } catch {
      // React Query 保存错误，表单底部统一展示。
    }
  });

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent
        title={
          membersOnly
            ? t("chat:teamSettingsAddMember")
            : editing
              ? t("edit")
              : t("create")
        }
        description={membersOnly ? undefined : t("form.description")}
        size="xl"
        layout="form"
      >
        <form
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
          onSubmit={submit}
        >
          <div className="flex min-h-0 flex-1 flex-col px-6 pb-5">
            {!membersOnly ? (
              <div className="grid items-start gap-4 md:grid-cols-2">
                <div className="grid gap-2">
                  <FieldLabel htmlFor={`${id}-name`} required>
                    {t("form.name")}
                  </FieldLabel>
                  <Input
                    {...form.register("name")}
                    id={`${id}-name`}
                    required
                    size="md"
                    placeholder={t("form.namePlaceholder")}
                    autoFocus
                  />
                  {form.formState.errors.name ? (
                    <span
                      role="alert"
                      className="text-destructive type-caption"
                    >
                      {t("form.nameRequired")}
                    </span>
                  ) : null}
                </div>
                <div className="grid gap-2">
                  <FieldLabel htmlFor={`${id}-description`}>
                    {t("form.teamDescription")}
                  </FieldLabel>
                  <Textarea
                    {...form.register("description")}
                    id={`${id}-description`}
                    size="sm"
                    placeholder={t("form.descriptionPlaceholder")}
                    maxLength={1000}
                  />
                </div>
              </div>
            ) : null}

            <div
              className={`grid min-h-0 flex-1 gap-4 md:grid-cols-2 ${membersOnly ? "" : "mt-5"}`}
            >
              <section className="border-border bg-surface flex min-h-0 flex-col rounded-lg border">
                <div className="border-border border-b p-3">
                  <div className="type-label mb-2 flex justify-between">
                    <span>{t("form.selectMembers")}</span>
                    <span className="text-muted-foreground">
                      {totalMembers}/{teamMemberLimits.max}
                    </span>
                  </div>
                  <RouteSearchDraft
                    value={search}
                    routeKey={search}
                    active={active}
                    onCommit={setSearch}
                  >
                    {(input) => (
                      <SearchField
                        placeholder={t("form.searchMembers")}
                        aria-label={t("form.searchMembers")}
                        {...input}
                      />
                    )}
                  </RouteSearchDraft>
                </div>
                <div className="scrollbar-hidden min-h-0 flex-1 overflow-y-auto p-2">
                  {wakersQuery.isPending ? (
                    <p
                      role="status"
                      aria-busy="true"
                      className="text-muted-foreground type-caption py-8 text-center"
                    >
                      {t("form.loadingMembers")}
                    </p>
                  ) : wakersQuery.isError ? (
                    <div role="alert" className="py-6 text-center">
                      <p className="text-destructive type-caption">
                        {t("form.membersLoadError")}
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="mt-3"
                        onClick={() => void wakersQuery.refetch()}
                      >
                        {t("retryLoad")}
                      </Button>
                    </div>
                  ) : membersOnly &&
                    !choices.length &&
                    !wakersQuery.hasNextPage ? (
                    <p className="text-muted-foreground type-caption py-8 text-center">
                      {t("memberActions.noAvailableMembers")}
                    </p>
                  ) : (
                    choices.map((waker) => {
                      const id = waker.id ?? "";
                      const checked = members.some(
                        (member) => member.wakerId === id,
                      );
                      return (
                        <label
                          key={id}
                          className="hover:bg-muted flex cursor-pointer items-center gap-3 rounded-sm px-2 py-2"
                        >
                          <Checkbox
                            checked={checked}
                            disabled={
                              !checked &&
                              (totalMembers >= teamMemberLimits.max ||
                                !defaultRuntime)
                            }
                            onCheckedChange={() => toggleMember(id)}
                          />
                          <Avatar
                            interactive={false}
                            name={waker.name ?? t("member")}
                            src={waker.avatar}
                            size="sm"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="type-body block truncate">
                              {waker.name}
                            </span>
                            <span className="text-muted-foreground type-caption block truncate">
                              {waker.roleName || t("member")}
                            </span>
                          </span>
                        </label>
                      );
                    })
                  )}
                  {active && wakersQuery.hasNextPage ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="mt-2 w-full"
                      disabled={wakersQuery.isFetchingNextPage}
                      onClick={() => void wakersQuery.fetchNextPage()}
                    >
                      {wakersQuery.isFetchingNextPage
                        ? t("form.loadingMembers")
                        : t("form.loadMoreMembers")}
                    </Button>
                  ) : null}
                </div>
              </section>

              <section className="border-border bg-surface flex min-h-0 flex-col rounded-lg border">
                <div className="border-border border-b p-3">
                  <div className="type-label">{t("form.selectedMembers")}</div>
                  {!membersOnly && (
                    <p className="text-muted-foreground type-caption mt-1">
                      {t("form.leadHelp")}
                    </p>
                  )}
                  {runtimesQuery.isPending ? (
                    <p
                      role="status"
                      aria-busy="true"
                      className="text-muted-foreground type-caption mt-2"
                    >
                      {t("form.loadingRuntimes")}
                    </p>
                  ) : runtimesQuery.isError ? (
                    <div role="alert" className="mt-2 flex items-center gap-2">
                      <span className="text-destructive type-caption">
                        {t("form.runtimesLoadError")}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => void runtimesQuery.refetch()}
                      >
                        {t("retryLoad")}
                      </Button>
                    </div>
                  ) : null}
                </div>
                <div className="scrollbar-hidden min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
                  {eligibleMembers.map((member) => {
                    const waker = wakerById.get(member.wakerId);
                    const memberName = waker?.name ?? t("member");
                    const isLead = leadWakerId === member.wakerId;
                    return (
                      <div
                        key={member.wakerId}
                        className="bg-muted rounded-md p-3"
                      >
                        <div className="flex items-center gap-2">
                          <Avatar
                            name={memberName}
                            src={waker?.avatar}
                            size="sm"
                          />
                          <span className="type-body min-w-0 flex-1 truncate font-medium">
                            {memberName}
                          </span>
                          {!membersOnly && (
                            <>
                              <Button
                                type="button"
                                size="sm"
                                variant={isLead ? "primary" : "secondary"}
                                onClick={() => setLeadWakerId(member.wakerId)}
                              >
                                <Crown />
                                {isLead ? t("form.lead") : t("form.setLead")}
                              </Button>
                              <Button
                                type="button"
                                size="icon-sm"
                                variant="ghost"
                                className="hover:text-destructive"
                                aria-label={t("form.removeMember", {
                                  name: memberName,
                                })}
                                onClick={() => toggleMember(member.wakerId)}
                              >
                                <Trash2 />
                              </Button>
                            </>
                          )}
                        </div>
                        <div className="mt-4">
                          <MemberConfiguration
                            value={member}
                            name={memberName}
                            onChange={(next) =>
                              updateMember(member.wakerId, next)
                            }
                          />
                        </div>
                      </div>
                    );
                  })}
                  {!eligibleMembers.length ? (
                    <p className="text-muted-foreground type-caption py-8 text-center">
                      {t("form.selectEmpty")}
                    </p>
                  ) : null}
                </div>
              </section>
            </div>
          </div>
          <DialogFooter>
            {!membersOnly &&
            members.length > 0 &&
            members.length < teamMemberLimits.min ? (
              <p role="alert" className="text-destructive type-caption mr-auto">
                {t("form.minMembers")}
              </p>
            ) : !membersOnly &&
              members.length >= teamMemberLimits.min &&
              !leadWakerId ? (
              <p role="alert" className="text-destructive type-caption mr-auto">
                {t("form.leadRequired")}
              </p>
            ) : null}
            {mutation.isError ? (
              <p
                role="alert"
                className="text-destructive type-caption mr-auto flex items-center gap-2"
              >
                <CircleAlert className="size-icon-sm" />
                {localApiErrorMessage(
                  mutation.error,
                  editing ? t("form.saveFailed") : t("form.createFailed"),
                )}
              </p>
            ) : null}
            <Button
              type="button"
              variant={membersOnly ? "ghost" : "secondary"}
              onClick={close}
            >
              {t("common:cancel")}
            </Button>
            <Button type="submit" disabled={!canSubmit || mutation.isPending}>
              {mutation.isPending
                ? t("form.processing")
                : membersOnly
                  ? t("common:save")
                  : editing
                    ? t("form.save")
                    : t("create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function MemberConfiguration({
  value,
  name,
  onChange,
}: {
  value: TeamMemberValues;
  name: string;
  onChange: (value: Partial<TeamMemberValues>) => void;
}) {
  const state = useExecutionSelection({ value });
  return (
    <ExecutionConfigurationFields
      state={state}
      name={name}
      onChange={onChange}
    />
  );
}
