import { Crown, Plus, X } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  SettingsCard,
  SettingsGroup,
  SettingsNavigationRow,
  SettingsRow,
} from "@/modules/settings";
import {
  TeamConfirmationDialog,
  TeamFormDialog,
  teamMemberLimits,
  teamMembershipFromDetail,
  useTeamMembershipUpdate,
} from "@/modules/team";
import type { GetChannelResponse } from "@/shared/api/generated/types.gen";
import { localApiErrorMessage } from "@/shared/api/local-error-surface";
import { cn } from "@/shared/lib/cn";
import { StaticAvatar } from "@/shared/ui/avatar";
import { Button } from "@/shared/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";

const rowAction =
  "duration-quick pointer-events-none opacity-0 transition-opacity group-focus-within/team-member:pointer-events-auto group-focus-within/team-member:opacity-100 group-hover/team-member:pointer-events-auto group-hover/team-member:opacity-100 motion-reduce:transition-none [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100";

export function TeamConversationMembers({
  active,
  channelId,
  detail,
}: {
  active: boolean;
  channelId: string;
  detail: GetChannelResponse;
}) {
  const { t } = useTranslation(["team", "chat"]);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<{ id: string; name: string }>();
  const card = useRef<HTMLDivElement>(null);
  const removeTrigger = useRef<HTMLButtonElement>(null);
  const update = useTeamMembershipUpdate(channelId);
  const membership = teamMembershipFromDetail(detail);
  const removeRestriction = (id: string) =>
    membership.members.length <= teamMemberLimits.min
      ? t("form.minMembers")
      : id === membership.leadWakerId
        ? t("memberActions.replaceLead")
        : undefined;
  const submit = (next: typeof membership, onSuccess?: () => void) => {
    update.mutate(
      { path: { channelId }, body: { membership: next } },
      { onSuccess },
    );
  };
  const error = update.isError
    ? localApiErrorMessage(update.error, t("form.saveFailed"))
    : undefined;
  return (
    <SettingsGroup title={t("membersAria")}>
      <SettingsCard ref={card} aria-busy={update.isPending || undefined}>
        {(detail.members ?? []).flatMap(({ waker }) => {
          if (!waker?.id) return [];
          const { id } = waker;
          const name = waker.name || t("unnamedMember");
          const lead = id === membership.leadWakerId;
          const restriction = removeRestriction(id);
          const removeLabel = t("form.removeMember", { name });
          return (
            <SettingsRow
              key={id}
              grouped
              inlineActions
              className="group/team-member px-3 py-1"
              title={
                <span className="flex min-w-0 items-center gap-2">
                  <StaticAvatar size="sm" name={name} src={waker.avatar} />
                  <span className="truncate">{name}</span>
                </span>
              }
            >
              <Tooltip>
                <TooltipTrigger asChild>
                  {lead ? (
                    <span
                      role="img"
                      aria-label={t("form.lead")}
                      className="text-content-secondary size-control-md grid shrink-0 place-items-center"
                    >
                      <Crown aria-hidden="true" className="size-icon-md" />
                    </span>
                  ) : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className={rowAction}
                      aria-label={t("memberActions.setLead", { name })}
                      disabled={update.isPending}
                      onClick={() => submit({ ...membership, leadWakerId: id })}
                    >
                      <Crown aria-hidden="true" />
                    </Button>
                  )}
                </TooltipTrigger>
                <TooltipContent>
                  {t(lead ? "form.lead" : "form.setLead")}
                </TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="danger-quiet"
                    size="icon"
                    className={cn(
                      rowAction,
                      restriction &&
                        "text-content-tertiary hover:bg-transparent",
                    )}
                    aria-label={removeLabel}
                    aria-disabled={Boolean(restriction)}
                    disabled={update.isPending}
                    onClick={(event) => {
                      if (restriction) return;
                      removeTrigger.current = event.currentTarget;
                      update.reset();
                      setRemoving({ id, name });
                    }}
                  >
                    <X aria-hidden="true" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{restriction ?? removeLabel}</TooltipContent>
              </Tooltip>
            </SettingsRow>
          );
        })}
        {membership.members.length < teamMemberLimits.max && (
          <SettingsNavigationRow
            density="compact"
            title={t("chat:teamSettingsAddMember")}
            visual={
              <Plus
                aria-hidden="true"
                className="text-content-secondary size-icon-sm shrink-0"
              />
            }
            showChevron={false}
            onClick={() => {
              if (!update.isPending) setAdding(true);
            }}
          />
        )}
      </SettingsCard>
      {error && !removing && (
        <p role="alert" className="text-destructive type-caption">
          {error}
        </p>
      )}
      {adding && active && (
        <TeamFormDialog
          detail={detail}
          membersOnly
          open
          onOpenChange={setAdding}
        />
      )}
      {removing && active && (
        <TeamConfirmationDialog
          open
          title={t("memberActions.removeTitle")}
          description={t("memberActions.removeDescription", {
            name: removing.name,
          })}
          confirmLabel={t("memberActions.removeConfirm")}
          errorMessage={error}
          isPending={update.isPending}
          onOpenChange={(open) => !open && setRemoving(undefined)}
          onCloseAutoFocus={(event) => {
            const trigger = removeTrigger.current;
            const target = trigger?.isConnected
              ? trigger
              : card.current?.querySelector<HTMLButtonElement>(
                  "button:not(:disabled):not([aria-disabled=true])",
                );
            if (!target) return;
            event.preventDefault();
            target.focus({ preventScroll: true });
          }}
          onConfirm={() => {
            if (removeRestriction(removing.id)) return;
            submit(
              {
                ...membership,
                members: membership.members.filter(
                  ({ wakerId }) => wakerId !== removing.id,
                ),
              },
              () => setRemoving(undefined),
            );
          }}
        />
      )}
    </SettingsGroup>
  );
}
