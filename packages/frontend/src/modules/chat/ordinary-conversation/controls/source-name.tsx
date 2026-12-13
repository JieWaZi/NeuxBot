import { useTranslation } from "react-i18next";
import type { OpenMainConversationSource } from "../../components/main-conversation-avatar";

export function SourceName({
  name,
  workChatId,
  openSource,
}: {
  name: string;
  workChatId?: string;
  openSource: OpenMainConversationSource;
}) {
  const { t } = useTranslation("chat");
  if (!workChatId) return name;
  return (
    <button
      type="button"
      className="focus-visible:ring-ring max-w-full truncate rounded-sm underline-offset-2 outline-none hover:underline focus-visible:ring-2"
      title={t("openSource")}
      aria-label={`${name} · ${t("openSource")}`}
      onClick={(event) => openSource(workChatId, event.currentTarget)}
    >
      {name}
    </button>
  );
}
