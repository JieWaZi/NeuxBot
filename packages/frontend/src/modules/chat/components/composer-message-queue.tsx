import { IconQueue } from "#affectui/run-controls-clean";
import {
  closestCenter,
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  CornerDownRight,
  Ellipsis,
  GripVertical,
  Pencil,
  Trash2,
} from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";
import { ComposerLayerStack } from "@/shared/ui/composer";
import { Dialog, DialogContent, DialogFooter } from "@/shared/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/shared/ui/tooltip";
import {
  isQueuedDraft,
  type ChatComposerQueue,
  type QueuedChatPreview,
} from "../runtime/chat-queue-store";

type QueueItem = ChatComposerQueue["items"][number];
const rowClass =
  "type-ui text-foreground flex min-w-0 items-center gap-1 px-2 py-0.5";

function QueueIcon() {
  return (
    <span
      className="text-muted-foreground size-control-sm grid shrink-0 place-items-center"
      aria-hidden
    >
      <IconQueue />
    </span>
  );
}

function QueueMenu({
  queue,
  item,
  disabled,
}: {
  queue: ChatComposerQueue;
  item: QueueItem;
  disabled: boolean;
}) {
  const { t } = useTranslation("chat");
  const [confirm, setConfirm] = useState<"delete" | "replace">();
  const trigger = useRef<HTMLButtonElement>(null);
  const handoff = useRef(false);
  const replacing = confirm === "replace";
  const editDisabled = disabled || !isQueuedDraft(item.state);
  return (
    <>
      <DropdownMenu modal={false}>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                ref={trigger}
                type="button"
                size="icon-sm"
                variant="ghost"
                disabled={item.state === "waiting" || item.state === "sending"}
                aria-label={t("queuedActions")}
              >
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>{t("queuedActions")}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent
          align="end"
          side="top"
          onCloseAutoFocus={(event) => {
            if (handoff.current) event.preventDefault();
            handoff.current = false;
          }}
        >
          <DropdownMenuItem
            disabled={editDisabled}
            onSelect={() => {
              const result = queue.edit(item.id);
              handoff.current = Boolean(result);
              if (result === "occupied") setConfirm("replace");
            }}
          >
            <Pencil /> {t("editQueued")}
          </DropdownMenuItem>
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => {
              handoff.current = true;
              setConfirm("delete");
            }}
          >
            <Trash2 /> {t("common:delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {confirm && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setConfirm(undefined);
          }}
        >
          <DialogContent
            size="sm"
            title={replacing ? t("replaceQueuedDraft") : t("deleteQueued")}
            description={
              replacing
                ? t("replaceQueuedDescription")
                : item.prompt.slice(0, 160)
            }
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              trigger.current?.focus({ preventScroll: true });
            }}
          >
            <DialogFooter>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setConfirm(undefined)}
              >
                {t("common:cancel")}
              </Button>
              <Button
                type="button"
                variant={replacing ? "primary" : "danger"}
                disabled={replacing && editDisabled}
                onClick={() => {
                  if (replacing) queue.edit(item.id, true);
                  else queue.remove(item.id);
                  setConfirm(undefined);
                }}
              >
                {replacing ? t("replaceQueuedConfirm") : t("common:delete")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

function QueuedMessage({
  queue,
  item,
  disabled,
  sortable,
  onMove,
}: {
  queue: ChatComposerQueue;
  item: QueueItem;
  disabled: boolean;
  sortable: boolean;
  onMove: (offset: number) => void;
}) {
  const { t } = useTranslation("chat");
  const { id, state } = item;
  const sending = state === "waiting" || state === "sending";
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
    index,
  } = useSortable({
    id,
    disabled: { draggable: !sortable, droppable: !sortable },
  });
  return (
    <div
      ref={setNodeRef}
      data-chat-queued-message=""
      title={t("temporaryQueueNotice")}
      className={cn(
        "relative",
        isDragging && "bg-action-quiet-hover z-10 rounded-md",
      )}
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      <div data-motion="view" data-state="open" className={rowClass}>
        {sortable ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                className="cursor-grab touch-none active:cursor-grabbing"
                ref={setActivatorNodeRef}
                {...attributes}
                {...listeners}
                aria-label={t("reorderQueued", { position: index + 1 })}
                aria-keyshortcuts="ArrowUp ArrowDown"
                onKeyDown={(event) => {
                  if (event.key !== "ArrowUp" && event.key !== "ArrowDown")
                    return;
                  event.preventDefault();
                  onMove(event.key === "ArrowUp" ? -1 : 1);
                }}
              >
                <GripVertical />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t("reorderQueuedHint")}</TooltipContent>
          </Tooltip>
        ) : (
          <QueueIcon />
        )}
        <span className="min-w-0 flex-1 truncate" title={item.prompt}>
          {item.prompt}
        </span>
        {state === "unavailable" ? (
          <span className="text-muted-foreground shrink-0" role="status">
            {t("steeringNextTurn")}
          </span>
        ) : sending || item.canSteer ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            loading={sending}
            disabled={sending || disabled}
            onClick={() => queue.steer(id)}
          >
            {!sending && <CornerDownRight />}
            {sending
              ? t("steeringQueued")
              : state === "uncertain"
                ? t("retrySteering")
                : t("steerQueued")}
          </Button>
        ) : null}
        <QueueMenu queue={queue} item={item} disabled={disabled} />
      </div>
    </div>
  );
}

export function ComposerMessageQueue({
  queue,
  previews,
  count,
  disabled,
}: {
  queue?: ChatComposerQueue;
  previews?: readonly QueuedChatPreview[];
  count: number;
  disabled: boolean;
}) {
  const { t } = useTranslation("chat");
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
  );
  const ids =
    queue?.items
      .filter((item) => isQueuedDraft(item.state))
      .map((item) => item.id) ?? [];
  const [announcement, setAnnouncement] = useState("");
  function move(id: string, target: string | undefined) {
    if (!queue || !target || target === id || !ids.includes(id)) return;
    const index = ids.indexOf(target);
    if (index < 0) return;
    queue.move(id, target);
    setAnnouncement(t("queuedPosition", { position: index + 1 }));
  }
  return (
    <ComposerLayerStack
      count={count}
      label={t("queuedMessages", { count })}
      expandLabel={t("expandQueuedMessages")}
      collapseLabel={t("collapseQueuedMessages")}
    >
      {previews?.map(({ id, prompt }) => (
        <div
          key={id}
          data-chat-queued-message=""
          data-motion="view"
          data-state="open"
          className={rowClass}
        >
          <QueueIcon />
          <span className="min-w-0 flex-1 truncate" title={prompt}>
            {prompt}
          </span>
          <span className="text-muted-foreground min-h-control-sm flex shrink-0 items-center px-2">
            {t("messageQueued")}
          </span>
        </div>
      ))}
      {queue && queue.items.length > 0 && (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          modifiers={[restrictToVerticalAxis]}
          accessibility={{
            screenReaderInstructions: { draggable: t("reorderQueuedHint") },
          }}
          onDragEnd={({ active, over }) => {
            if (over) move(String(active.id), String(over.id));
          }}
        >
          <TooltipProvider delayDuration={350}>
            <SortableContext items={ids} strategy={verticalListSortingStrategy}>
              {queue.items.map((item) => (
                <QueuedMessage
                  key={item.id}
                  item={item}
                  queue={queue}
                  disabled={disabled}
                  sortable={ids.length > 1 && isQueuedDraft(item.state)}
                  onMove={(offset) =>
                    move(item.id, ids[ids.indexOf(item.id) + offset])
                  }
                />
              ))}
            </SortableContext>
          </TooltipProvider>
          <span className="sr-only" aria-live="polite">
            {announcement}
          </span>
        </DndContext>
      )}
    </ComposerLayerStack>
  );
}
