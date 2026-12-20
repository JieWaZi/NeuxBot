export const chatListKey = (wakerId: string) =>
  ["chats", "list", wakerId] as const;

export const nativeChatListKey = [
  "chats",
  "list",
  { chatMode: "cli" },
] as const;

export const teamChatListKey = (teamId: string) =>
  ["chats", "list", "team", teamId] as const;
