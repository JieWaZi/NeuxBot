import { Navigate, useParams } from "react-router-dom";
import { mainConversationHref } from "@/shared/lib/main-conversation-navigation";

export function TeamThreadPage() {
  const { channelId } = useParams();
  return (
    <Navigate
      to={
        channelId
          ? mainConversationHref({ kind: "team", id: channelId })
          : "/chat"
      }
      replace
    />
  );
}
