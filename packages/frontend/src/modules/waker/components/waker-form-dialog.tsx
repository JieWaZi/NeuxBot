import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { LoaderCircle } from "lucide-react";
import { useId, type ReactNode } from "react";
import { useForm, useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import {
  localApiErrorMessage,
  withLocalErrorMutation,
} from "@/shared/api/local-error-surface";
import {
  companionAvatar,
  isCompanionAvatar,
} from "@/shared/companion/appearance";
import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";
import { CompanionPicker } from "@/shared/ui/companion-picker";
import { Dialog, DialogContent, DialogFooter } from "@/shared/ui/dialog";
import { FieldLabel } from "@/shared/ui/field-label";
import { Input } from "@/shared/ui/input";
import { Textarea } from "@/shared/ui/textarea";
import {
  getWakerQueryKey,
  listWakersQueryKey,
  updateWakerMutation,
} from "../api/waker-queries";
import type { Waker } from "../model/types";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  waker: Waker;
};

export function WakerFormDialog(props: Props) {
  return props.open ? (
    <WakerIdentityForm
      waker={props.waker}
      close={() => props.onOpenChange(false)}
    />
  ) : null;
}

function identityValues(waker: Waker) {
  return {
    name: waker.name ?? "",
    roleName: waker.roleName ?? "",
    bio: waker.bio ?? "",
    avatar: companionAvatar(waker.avatar, waker.name ?? ""),
  };
}

/** 基础资料始终一起提交，侧栏与伙伴编辑弹窗共享校验和保存。 */
export function WakerIdentityForm({
  close,
  portraitAction,
  waker,
}: {
  close?: () => void;
  portraitAction?: ReactNode;
  waker: Waker;
}) {
  const { t } = useTranslation(["waker", "common"]);
  const id = useId();
  const queryClient = useQueryClient();
  const inline = !close;
  const saved = identityValues(waker);
  const schema = z.object({
    name: z
      .string()
      .trim()
      .min(1, t("form.nameRequired"))
      .max(80, t("form.nameTooLong")),
    roleName: z.string().trim().max(80, t("form.roleNameTooLong")),
    bio: z.string().trim().max(1000, t("form.bioTooLong")),
    avatar: z
      .string()
      .trim()
      .refine(isCompanionAvatar, t("form.avatarInvalid")),
  });
  const form = useForm({
    resolver: zodResolver(schema),
    defaultValues: saved,
    values: inline ? saved : undefined,
    resetOptions: inline ? { keepDirtyValues: true } : undefined,
  });
  const avatar = useWatch({ control: form.control, name: "avatar" });
  const name = useWatch({ control: form.control, name: "name" });
  const update = useMutation(withLocalErrorMutation(updateWakerMutation()));
  const pending = form.formState.isSubmitting;
  const errors = form.formState.errors;
  const { dirtyFields, isDirty } = form.formState;

  const submit = form.handleSubmit(async (values) => {
    if (!waker.id) return;
    const wakerQuery = getWakerQueryKey({ path: { wakerId: waker.id } });
    try {
      await update.mutateAsync({
        path: { wakerId: waker.id },
        body: values,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: wakerQuery }),
        queryClient.invalidateQueries({ queryKey: listWakersQueryKey() }),
      ]);
      if (close) close();
      else form.reset(values, { keepDirtyValues: false });
    } catch {
      // Mutation 在当前表单展示保存错误。
    }
  });

  const actions = (
    <>
      <Button type="submit" disabled={pending}>
        {pending ? <LoaderCircle className="motion-safe:animate-spin" /> : null}
        {t("form.save")}
      </Button>
      <Button
        type="button"
        variant="secondary"
        disabled={pending}
        onClick={() => {
          if (close) close();
          else {
            update.reset();
            form.reset(saved, { keepDirtyValues: false });
          }
        }}
      >
        {t("common:cancel")}
      </Button>
    </>
  );

  const editor = (
    <form
      onSubmit={submit}
      className={cn(
        "flex min-w-0 flex-col",
        !inline && "min-h-0 flex-1 overflow-hidden",
      )}
    >
      <div
        className={
          inline ? undefined : "min-h-0 flex-1 overflow-y-auto px-6 pb-5"
        }
      >
        <fieldset disabled={pending} className="grid min-w-0 gap-4">
          <CompanionPicker
            label={t("form.avatar")}
            name={name || t("form.avatar")}
            value={avatar}
            portrait={inline}
            portraitAction={portraitAction}
            onChange={(value) =>
              form.setValue("avatar", value, {
                shouldDirty: true,
                shouldValidate: true,
              })
            }
          />
          {errors.avatar?.message ? (
            <p role="alert" className="text-destructive type-caption">
              {errors.avatar.message}
            </p>
          ) : null}
          <div className="grid gap-2">
            <FieldLabel htmlFor={`${id}-name`} required>
              {t("form.name")}
            </FieldLabel>
            <Input
              id={`${id}-name`}
              required
              size={inline ? "md" : undefined}
              aria-invalid={Boolean(errors.name)}
              placeholder={t("form.namePlaceholder")}
              {...form.register("name")}
            />
            {errors.name?.message ? (
              <p role="alert" className="text-destructive type-caption">
                {errors.name.message}
              </p>
            ) : null}
          </div>
          <div className="grid gap-2">
            <FieldLabel htmlFor={`${id}-role`}>{t("form.roleName")}</FieldLabel>
            <Input
              id={`${id}-role`}
              size={inline ? "md" : undefined}
              aria-invalid={Boolean(errors.roleName)}
              placeholder={t("form.roleNamePlaceholder")}
              {...form.register("roleName")}
            />
            {errors.roleName?.message ? (
              <p role="alert" className="text-destructive type-caption">
                {errors.roleName.message}
              </p>
            ) : null}
          </div>
          <div className="grid gap-2">
            <FieldLabel htmlFor={`${id}-bio`}>{t("form.bio")}</FieldLabel>
            <Textarea
              id={`${id}-bio`}
              size={inline ? "compact" : undefined}
              className={inline ? "resize-y" : undefined}
              aria-invalid={Boolean(errors.bio)}
              placeholder={t("form.bioPlaceholder")}
              {...form.register("bio")}
            />
            {errors.bio?.message ? (
              <p role="alert" className="text-destructive type-caption">
                {errors.bio.message}
              </p>
            ) : null}
          </div>
        </fieldset>
        {update.error ? (
          <p role="alert" className="text-destructive type-body mt-3">
            {localApiErrorMessage(update.error, t("form.saveError"))}
          </p>
        ) : null}
      </div>
      {inline ? (
        (isDirty && Object.keys(dirtyFields).length > 0) ||
        pending ||
        update.isError ? (
          <div className="mt-3 flex flex-wrap justify-end gap-2">{actions}</div>
        ) : null
      ) : (
        <DialogFooter>{actions}</DialogFooter>
      )}
    </form>
  );

  return close ? (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogContent layout="content" size="md" title={t("form.edit")}>
        {editor}
      </DialogContent>
    </Dialog>
  ) : (
    editor
  );
}
