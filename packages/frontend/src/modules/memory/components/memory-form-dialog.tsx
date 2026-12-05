import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  localApiErrorMessage,
  withLocalErrorMutation,
  withLocalErrorSurface,
} from "@/shared/api/local-error-surface";
import {
  createTeamMemory,
  updateTeamMemory,
} from "@/shared/api/generated/sdk.gen";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  createMemoryMutation,
  invalidatePartnerMemory,
  invalidateTeamMemory,
  updateMemoryMutation,
} from "../api/memory-queries";
import type { MemoryResource } from "../model/types";
import { MemoryWorkspaceDialogContent } from "./memory-workspace-dialog-content";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogFooter } from "@/shared/ui/dialog";
import {
  SettingsPaneBody,
  SettingsPaneHeader,
  SettingsPaneFooter,
} from "@/shared/ui/settings-pane";
import { FieldLabel } from "@/shared/ui/field-label";
import { cn } from "@/shared/lib/cn";
import { Textarea } from "@/shared/ui/textarea";

type Props = {
  memory?: MemoryResource | null;
  layout?: "dialog" | "pane";
  onOpenChange: (open: boolean) => void;
  open: boolean;
  wakerId?: string;
  teamId?: string;
};

export function MemoryFormDialog({ ...props }: Props) {
  if (!props.open) return null;
  return <OpenMemoryFormDialog {...props} />;
}

function OpenMemoryFormDialog({
  memory,
  layout = "dialog",
  onOpenChange,
  open,
  wakerId = "",
  teamId,
}: Props) {
  const { t } = useTranslation("memory");
  const queryClient = useQueryClient();
  const id = useId();
  const [content, setContent] = useState(memory?.content ?? "");
  const [localError, setLocalError] = useState("");
  const createMemory = useMutation(
    withLocalErrorMutation(createMemoryMutation()),
  );
  const updateMemory = useMutation(
    withLocalErrorMutation(updateMemoryMutation()),
  );
  const saveTeamMemory = useMutation({
    mutationFn: async (content: string) => {
      if (!teamId) return;
      const body = { content };
      if (memory?.id) {
        await updateTeamMemory(
          withLocalErrorSurface({
            body,
            path: { teamId, memoryId: memory.id },
            throwOnError: true,
          }),
        );
      } else {
        await createTeamMemory(
          withLocalErrorSurface({
            body,
            path: { teamId },
            throwOnError: true,
          }),
        );
      }
      await invalidateTeamMemory(queryClient, teamId);
    },
  });
  const pending =
    createMemory.isPending ||
    updateMemory.isPending ||
    saveTeamMemory.isPending;

  const close = () => {
    onOpenChange(false);
  };
  const save = async () => {
    const normalized = content.trim();
    if (!normalized) {
      setLocalError(t("form.required"));
      return;
    }
    const body = { content: normalized };
    try {
      if (teamId) {
        await saveTeamMemory.mutateAsync(normalized);
        close();
        return;
      }
      if (memory?.id) {
        await updateMemory.mutateAsync({
          body,
          path: { memoryId: memory.id, wakerId },
        });
      } else {
        await createMemory.mutateAsync({ body, path: { wakerId } });
      }
      await invalidatePartnerMemory(queryClient, wakerId);
      close();
    } catch (error) {
      setLocalError(localApiErrorMessage(error, t("form.saveFailed")));
    }
  };

  const title = t(memory ? "form.editTitle" : "form.createTitle");
  const fields = (
    <div
      className={cn(
        "grid min-h-0 gap-2",
        layout === "dialog" &&
          "flex-1 grid-rows-[auto_minmax(0,1fr)_auto_auto] px-6 py-5",
      )}
    >
      <FieldLabel htmlFor={id}>{t("form.content")}</FieldLabel>
      <Textarea
        id={id}
        autoFocus={layout === "pane"}
        value={content}
        maxLength={4096}
        size="lg"
        placeholder={t("form.placeholder")}
        onChange={(event) => setContent(event.target.value)}
      />
      <p className="text-muted-foreground type-caption text-right">
        {t("form.count", {
          count: Array.from(content).length,
          max: 4096,
        })}
      </p>
      {localError ? (
        <p role="alert" className="text-destructive type-body">
          {localError}
        </p>
      ) : null}
    </div>
  );
  const Footer = layout === "pane" ? SettingsPaneFooter : DialogFooter;
  const footer = (
    <Footer>
      <Button variant="secondary" disabled={pending} onClick={close}>
        {t("form.cancel")}
      </Button>
      <Button disabled={pending} onClick={() => void save()}>
        {pending ? t("form.saving") : t("form.save")}
      </Button>
    </Footer>
  );
  return layout === "pane" ? (
    <>
      <SettingsPaneHeader title={title} onBack={close} backDisabled={pending} />
      <SettingsPaneBody>{fields}</SettingsPaneBody>
      {footer}
    </>
  ) : (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <MemoryWorkspaceDialogContent
        title={title}
        description={t("form.description")}
      >
        {fields}
        {footer}
      </MemoryWorkspaceDialogContent>
    </Dialog>
  );
}
