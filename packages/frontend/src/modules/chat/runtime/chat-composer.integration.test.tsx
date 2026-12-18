import { chatMessageSource } from "../api/chat-queries";
import {
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from "@tanstack/react-query";
import {
  AuiProvider,
  AssistantRuntimeProvider,
  ComposerPrimitive,
  ThreadPrimitive,
  useAui,
} from "@assistant-ui/react";
import {
  act,
  fireEvent,
  render as renderUI,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  StrictMode,
  useEffect,
  useMemo,
  useReducer,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { MemoryRouter } from "react-router-dom";
import "@/shared/i18n";
import { useChatRuntime as useProductionChatRuntime } from "./use-chat-runtime";
import {
  ChatQueueProvider,
  type ChatCodeReference,
  type ChatSendSelection,
} from "./chat-queue-store";
import type { GithubComJieWaZiNeuxBotServerServicesExecutionAcceptedExecution as MessageResult } from "@/shared/api/generated/types.gen";
import type { GithubComJieWaZiNeuxBotServerInternalChatMessageviewMessage as ChatMessage } from "@/shared/api/generated/types.gen";
import type { ChatEvent } from "@/shared/api/events";
import { ApiError } from "@/shared/api/errors";
import type { FileDropEvent } from "@/shared/platform";
import { TooltipProvider } from "@/shared/ui/tooltip";
import themeStyles from "@/shared/styles/index.css?raw";
import { compile } from "tailwindcss";
import { contrast, resolveColor, themeTokens } from "@/test/theme-colors";
import { OrdinaryConversationContext } from "../ordinary-conversation/context";
import { ChatComposerInput } from "../components/chat-composer-input";
import { workspaceFileDragType } from "../model/workspace-file-drag";
import { ChatThread } from "../components/chat-thread";
import { TeamWorkStatus } from "../components/team-work-status";
import { conversationKeyOf } from "../model/conversation-identity";
import { pathFile } from "./chat-attachment-adapter";

const queueShortcut = "{Control>}{Enter}{/Control}";

function render(ui: Parameters<typeof renderUI>[0]) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderUI(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

type RuntimeFixtureOptions = Omit<
  Parameters<typeof useProductionChatRuntime>[0],
  "messageSource"
> & {
  messages: Parameters<
    typeof useProductionChatRuntime
  >[0]["messageSource"]["snapshot"]["messages"];
  latestSequence: number;
  isHistoryReady: boolean;
};
function useChatRuntime(options: RuntimeFixtureOptions) {
  const queryClient = useQueryClient();
  return useProductionChatRuntime({
    ...options,
    messageSource: chatMessageSource(queryClient, options.chatId, {
      messages: options.messages,
      latestSequence: options.latestSequence,
      ready: options.isHistoryReady,
    }),
  });
}
const chatSubscription = vi.hoisted(() => ({
  onEvent: undefined as ((event: ChatEvent) => void) | undefined,
}));

const nativeDrop = vi.hoisted(() => ({
  onEvent: undefined as ((event: FileDropEvent) => void) | undefined,
}));
const attachmentStaging = vi.hoisted(() =>
  vi.fn(async (file: File) => `/tmp/bot-paste/${file.name}`),
);
const chooseLocalFiles = vi.hoisted(() => vi.fn(async () => [] as string[]));
const scopedSearch = vi.hoisted(() =>
  vi.fn(async () => [] as { path: string; relativePath: string }[]),
);
const scopedResolve = vi.hoisted(() =>
  vi.fn(async () => ({
    status: "resolved" as const,
    canonicalPath: "/tmp/project/AGENTS.md",
    baseDirectory: "/tmp/bot",
    workspaceRoot: "/tmp/bot",
    sourceRoots: ["/tmp/project"],
  })),
);

const workspaceCapability = vi.hoisted(() => ({ available: false }));

vi.mock("@/shared/platform", async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  hasPlatformService: (name: string) =>
    name === "workspace" && workspaceCapability.available,
  stageAttachment: attachmentStaging,
  selectFiles: chooseLocalFiles,
  searchWorkspaceResourceFiles: scopedSearch,
  resolveWorkspaceResourceReference: scopedResolve,
  subscribeFileDrop: (handler: (event: FileDropEvent) => void) => {
    nativeDrop.onEvent = handler;
    return () => {
      if (nativeDrop.onEvent === handler) nativeDrop.onEvent = undefined;
    };
  },
}));

vi.mock("@/shared/api/events", () => ({
  subscribeChat: (
    _chatId: string,
    options: { onEvent: (event: ChatEvent) => void },
  ) => {
    chatSubscription.onEvent = options.onEvent;
    return () => {
      if (chatSubscription.onEvent === options.onEvent) {
        chatSubscription.onEvent = undefined;
      }
    };
  },
}));

class ResizeObserverStub {
  private static active = new Set<ResizeObserverStub>();
  private readonly targets = new Set<Element>();
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(target: Element) {
    this.targets.add(target);
    ResizeObserverStub.active.add(this);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
    if (this.targets.size === 0) ResizeObserverStub.active.delete(this);
  }
  disconnect() {
    this.targets.clear();
    ResizeObserverStub.active.delete(this);
  }
  static deliver(viewport: HTMLElement) {
    const column = viewport.querySelector("[data-chat-message-column]");
    if (!column) throw new Error("缺少消息列");
    const dimensions = (
      target: Element,
      height: number,
    ): ResizeObserverEntry => ({
      target,
      contentRect: new DOMRectReadOnly(0, 0, 800, height),
      contentBoxSize: [{ blockSize: height, inlineSize: 800 }],
      borderBoxSize: [{ blockSize: height, inlineSize: 800 }],
      devicePixelContentBoxSize: [{ blockSize: height, inlineSize: 800 }],
    });
    const entries = [
      dimensions(viewport, viewport.clientHeight),
      dimensions(column, viewport.scrollHeight),
    ];
    act(() => {
      for (const observer of this.active) {
        const observed = entries.filter(({ target }) =>
          observer.targets.has(target),
        );
        if (observed.length) observer.callback(observed, observer);
      }
    });
  }
}

const originalScrollTo = HTMLElement.prototype.scrollTo;

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  HTMLElement.prototype.scrollTo = vi.fn();
});

afterAll(() => {
  HTMLElement.prototype.scrollTo = originalScrollTo;
  vi.unstubAllGlobals();
});

type SendMessage = (
  text: string,
  chatId?: string,
  attachmentPaths?: string[],
  selection?: ChatSendSelection,
) => Promise<MessageResult>;

function ComposerControls({
  codeReferenceRequest,
  onCodeReferencesChange,
  clearRevision,
  restoreRevision,
  workflowPicker,
  resources,
}: {
  codeReferenceRequest?: ChatCodeReference;
  onCodeReferencesChange?: (references: ChatCodeReference[]) => void;
  clearRevision?: number;
  restoreRevision?: number;
  workflowPicker?: ComponentProps<typeof ChatComposerInput>["workflowPicker"];
  resources?: Pick<
    ComponentProps<typeof ChatComposerInput>,
    "connectors" | "skills" | "plugins"
  >;
} = {}) {
  const [, refreshComposer] = useReducer((revision: number) => revision + 1, 0);
  return (
    <ComposerPrimitive.Root>
      <ChatComposerInput
        placeholder="输入消息"
        ariaLabel="message"
        onValueChange={refreshComposer}
        codeReferenceRequest={codeReferenceRequest}
        onCodeReferencesChange={onCodeReferencesChange}
        clearRevision={clearRevision}
        restoreRevision={restoreRevision}
        workflowPicker={workflowPicker}
        {...resources}
      />
      <ComposerPrimitive.Send>send</ComposerPrimitive.Send>
    </ComposerPrimitive.Root>
  );
}

function AttachmentComposerHarness({
  onOpenFile,
}: {
  onOpenFile?: (file: {
    name: string;
    path: string;
    rootPath?: string;
  }) => void;
} = {}) {
  const aui = useAui();
  const [, refreshComposer] = useReducer((revision: number) => revision + 1, 0);
  useEffect(() => {
    void aui.composer.addAttachment(pathFile("/tmp/bot/readme.md"));
  }, [aui]);
  return (
    <ComposerPrimitive.Root>
      <ChatComposerInput
        placeholder="输入消息"
        ariaLabel="message"
        onValueChange={refreshComposer}
        onOpenFile={onOpenFile}
      />
    </ComposerPrimitive.Root>
  );
}

function EmptyAttachmentComposerHarness() {
  return (
    <ComposerPrimitive.Root>
      <ChatComposerInput placeholder="输入消息" ariaLabel="message" />
    </ComposerPrimitive.Root>
  );
}

function AttachmentSubscriptionGapHarness({
  onComposerReady,
  deferRemoval = false,
}: {
  onComposerReady: (composer: ReturnType<typeof useAui>["composer"]) => void;
  deferRemoval?: boolean;
}) {
  const aui = useAui();
  const [, refreshOnTextInput] = useReducer(
    (revision: number) => revision + 1,
    0,
  );
  const silentAui = useMemo(
    () =>
      Object.assign(Object.create(aui) as typeof aui, {
        subscribe: () => () => undefined,
      }),
    [aui],
  );
  useEffect(() => onComposerReady(aui.composer), [aui, onComposerReady]);
  return (
    <AuiProvider value={silentAui}>
      <ChatComposerInput
        placeholder="输入消息"
        ariaLabel="message"
        onValueChange={refreshOnTextInput}
        onAttachmentAdd={(path) => aui.composer.addAttachment(pathFile(path))}
        onAttachmentsRemove={async (paths) => {
          const attachments = aui.composer.getState().attachments;
          for (let index = attachments.length - 1; index >= 0; index--) {
            const sourcePath = (
              attachments[index]?.file as
                ReturnType<typeof pathFile> | undefined
            )?.botSourcePath;
            if (sourcePath && paths.includes(sourcePath)) {
              if (deferRemoval) {
                window.setTimeout(() => {
                  void aui.composer.attachment({ index }).remove();
                }, 0);
              } else {
                await aui.composer.attachment({ index }).remove();
              }
            }
          }
        }}
      />
    </AuiProvider>
  );
}

function MemberMentionComposerHarness({
  onMemberMentionChange,
}: {
  onMemberMentionChange: (wakerId?: string) => void;
}) {
  return (
    <ComposerPrimitive.Root>
      <ChatComposerInput
        placeholder="输入消息"
        ariaLabel="message"
        members={[
          {
            id: "lead-1",
            isLead: true,
            name: "项目主管",
          },
          {
            id: "member-1",
            isLead: false,
            name: "项目经理",
          },
        ]}
        onMemberMentionChange={onMemberMentionChange}
      />
    </ComposerPrimitive.Root>
  );
}

function CanonicalMessages({ messages }: { messages: readonly ChatMessage[] }) {
  return (
    <>
      {messages.map((message) => (
        <div
          key={message.submissionId || message.id}
          data-message-id={message.id}
        >
          {message.content ||
            (message.displayParts ?? [])
              .filter((part) => part.type === "text")
              .map((part) => part.text ?? "")
              .join("\n")}
        </div>
      ))}
    </>
  );
}

function ComposerHarness({
  activeExecutionId,
  onMessageAccepted,
  onMessageRejected,
  selection = {
    runtimeId: "codex",
    model: "gpt-5",
    reasoning: "high",
    permissionLevel: "auto",
  },
  send,
  codeReferenceRequest,
  onCodeReferencesChange,
  isSendDisabled = false,
  serverManagedQueue = false,
  children,
  workflowPicker,
  resources,
}: {
  activeExecutionId?: string;
  onMessageAccepted?: () => void;
  onMessageRejected?: (selection: ChatSendSelection) => void;
  selection?: ChatSendSelection;
  send: SendMessage;
  codeReferenceRequest?: ChatCodeReference;
  onCodeReferencesChange?: (references: ChatCodeReference[]) => void;
  isSendDisabled?: boolean;
  serverManagedQueue?: boolean;
  children?: ReactNode;
  workflowPicker?: ComponentProps<typeof ChatComposerInput>["workflowPicker"];
  resources?: Pick<
    ComponentProps<typeof ChatComposerInput>,
    "connectors" | "skills" | "plugins"
  >;
}) {
  const [clearRevision, clearComposer] = useReducer(
    (revision: number) => revision + 1,
    0,
  );
  const [restoreRevision, restoreComposer] = useReducer(
    (revision: number) => revision + 1,
    0,
  );
  const { runtime, messages: timeline } = useChatRuntime({
    conversationKey: conversationKeyOf("scope:chat-1", "chat-1"),
    queueKey: "chat-1",
    chatId: "chat-1",
    messages: [],
    latestSequence: 0,
    activeExecutionId,
    isHistoryReady: true,
    isLoading: false,
    isSendDisabled,
    serverManagedQueue,
    attachmentOnlyText: "请查看附件。",
    incompleteErrorText: "执行未完成",
    selection,
    onMessageAccepted: () => {
      clearComposer();
      onMessageAccepted?.();
    },
    onMessageRejected: (rejectedSelection) => {
      restoreComposer();
      onMessageRejected?.(rejectedSelection);
    },
    prepareSubmission: (...args) => ({ accept: () => send(...args) }),
    cancel: vi.fn(),
    onStarted: vi.fn(),
    onTerminal: vi.fn(),
  });

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root>
        <CanonicalMessages messages={timeline} />
        {children ?? (
          <ComposerControls
            codeReferenceRequest={codeReferenceRequest}
            onCodeReferencesChange={onCodeReferencesChange}
            clearRevision={clearRevision}
            restoreRevision={restoreRevision}
            workflowPicker={workflowPicker}
            resources={resources}
          />
        )}
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}

function WorkflowComposerHarness({
  send,
  search = async (text) =>
    [
      { id: "review", name: "Code review" },
      { id: "release", name: "Release report" },
    ].filter(({ id }) => id.includes(text)),
}: {
  send: SendMessage;
  search?: NonNullable<
    ComponentProps<typeof ChatComposerInput>["workflowPicker"]
  >["search"];
}) {
  const [workflow, setWorkflow] = useState<{ id: string; name: string }>();
  const [workflowOnly, setWorkflowOnly] = useState(false);
  return (
    <ComposerHarness
      send={send}
      selection={{
        runtimeId: "codex",
        model: "gpt-5",
        reasoning: "high",
        permissionLevel: "auto",
        workflow,
        workflowOnly,
      }}
      workflowPicker={{
        search,
        onSelectionChange: (value, only) => {
          setWorkflow(value);
          setWorkflowOnly(only);
        },
      }}
      resources={{
        connectors: [
          { id: "storage", name: "Remote storage", description: "" },
        ],
        skills: [{ id: "skill", name: "Review skill", description: "" }],
        plugins: [{ id: "plugin", name: "Release plugin", description: "" }],
      }}
    />
  );
}

it("普通输入区通过加号打开真实引用菜单，保持草稿并按文档接纳团队成员、技能和工作流", async () => {
  const user = userEvent.setup();
  const member = vi.fn(),
    skill = vi.fn(),
    workflow = vi.fn();
  const search = vi
    .fn()
    .mockResolvedValue([{ id: "review", name: "Review flow" }]);
  render(
    <MemoryRouter>
      <ChatQueueProvider>
        <OrdinaryConversationContext value={{ chatId: "chat-layout" }}>
          <ChatThreadLayoutHarness
            renderComposerContextStrip={() => null}
            composerResources={{
              composerMembers: [{ id: "member", name: "小云", isLead: true }],
              composerSkills: [
                { id: "skill", name: "Review skill", description: "" },
              ],
              composerConnectors: [
                { id: "storage", name: "Remote storage", description: "" },
              ],
              composerWorkflowPicker: { search, onSelectionChange: workflow },
              onMemberMentionChange: member,
              onSkillSelectionChange: skill,
            }}
          />
        </OrdinaryConversationContext>
      </ChatQueueProvider>
    </MemoryRouter>,
  );
  const input = await screen.findByRole("textbox", { name: "输入消息" });
  const add = screen.getByRole("button", { name: "添加附件" });
  await user.type(input, "保留草稿");
  add.focus();
  await user.keyboard("{ArrowDown}");
  const actions = await screen.findByRole("menu", { name: "添加附件" });
  expect(actions).toHaveFocus();
  expect(
    within(actions).getByRole("menuitem", { name: "选择文件" }),
  ).toBeVisible();
  expect(within(actions).queryByText("引用文件")).toBeNull();
  await user.keyboard("{ArrowDown}{Enter}");
  await user.click(await screen.findByRole("option", { name: /小云/ }));
  expect(member).toHaveBeenCalledWith("member");
  await user.click(add);
  await user.click(screen.getByRole("menuitem", { name: /技能/ }));
  await user.click(await screen.findByRole("option", { name: "Review skill" }));
  expect(skill).toHaveBeenCalledWith(["skill"]);
  expect(search).not.toHaveBeenCalled();
  await user.click(add);
  await user.click(
    screen.getByRole("menuitem", { name: /MCP 连接器.*工作流/ }),
  );
  expect(
    await screen.findByRole("option", { name: "Remote storage" }),
  ).toBeVisible();
  await user.click(await screen.findByRole("option", { name: "Review flow" }));
  expect(workflow).toHaveBeenCalledWith(
    { id: "review", name: "Review flow" },
    false,
  );
  expect(input).toHaveTextContent("保留草稿");
  expect(screen.getByRole("textbox", { name: "输入消息" })).toBe(input);
});

it("普通输入区的加号读取真实文件候选并保留附件，不显示缺少候选的入口", async () => {
  const user = userEvent.setup();
  chooseLocalFiles.mockResolvedValueOnce(["/tmp/bot/readme.md"]);
  scopedSearch.mockResolvedValueOnce([
    { path: "/tmp/project/AGENTS.md", relativePath: "projects/bot/AGENTS.md" },
  ]);
  workspaceCapability.available = true;
  try {
    render(
      <MemoryRouter>
        <ChatQueueProvider>
          <OrdinaryConversationContext value={{ chatId: "chat-layout" }}>
            <ChatThreadLayoutHarness
              renderComposerContextStrip={() => null}
              composerResources={{
                composerFileRoots: ["/tmp/bot"],
                fileScopeChatId: "chat-layout",
              }}
            />
          </OrdinaryConversationContext>
        </ChatQueueProvider>
      </MemoryRouter>,
    );
    const add = await screen.findByRole("button", { name: "添加附件" });
    await user.click(add);
    const menu = screen.getByRole("menu", { name: "添加附件" });
    expect(within(menu).getAllByRole("menuitem")).toHaveLength(2);
    await user.keyboard("{Escape}");
    expect(add).toHaveFocus();
    await user.click(add);
    await user.click(screen.getByRole("menuitem", { name: "选择文件" }));
    expect(await screen.findByText("readme.md")).toBeVisible();
    await user.click(add);
    await user.click(screen.getByRole("menuitem", { name: /引用文件/ }));
    await user.click(await screen.findByRole("option", { name: /AGENTS\.md/ }));
    expect(screen.getByRole("textbox", { name: "输入消息" })).toHaveTextContent(
      "AGENTS.md",
    );
    expect(screen.getByText("readme.md")).toBeVisible();
  } finally {
    workspaceCapability.available = false;
  }
});

it("lists workflows alongside MCP in # and keeps / for skills and plugins", async () => {
  let answerSearch:
    ((items: { id: string; name: string }[]) => void) | undefined;
  const search = vi.fn(
    () =>
      new Promise<{ id: string; name: string }[]>((resolve) => {
        answerSearch = resolve;
      }),
  );
  render(
    <ChatQueueProvider>
      <WorkflowComposerHarness send={vi.fn()} search={search} />
    </ChatQueueProvider>,
  );
  const user = userEvent.setup();
  const input = await screen.findByRole("textbox", { name: "message" });
  await user.type(input, "/");
  expect(
    await screen.findByRole("option", { name: "Review skill" }),
  ).toBeVisible();
  expect(screen.getByRole("option", { name: /Release plugin/ })).toBeVisible();
  expect(search).not.toHaveBeenCalled();
  await user.clear(input);
  await user.type(input, "#");
  const menu = await screen.findByRole("listbox", { name: "引用资源" });
  expect(
    within(menu).getByRole("option", { name: "Remote storage" }),
  ).toBeVisible();
  expect(
    within(menu).queryByRole("option", { name: "Review skill" }),
  ).not.toBeInTheDocument();
  await act(async () =>
    answerSearch?.([{ id: "review", name: "Code review" }]),
  );
  expect(
    await within(menu).findByRole("option", { name: "Code review" }),
  ).toBeVisible();
  expect(
    within(menu).getByRole("option", { name: "Remote storage" }),
  ).toBeVisible();
});

it("replaces the workflow reference through # and sends it without requiring text", async () => {
  const send = vi.fn<SendMessage>().mockResolvedValue({
    execution: { id: "first-workflow-execution", status: "completed" },
  });
  render(
    <ChatQueueProvider>
      <WorkflowComposerHarness send={send} />
    </ChatQueueProvider>,
  );
  const user = userEvent.setup();
  const input = await screen.findByRole("textbox", { name: "message" });
  await user.type(input, "#review");
  await screen.findByRole("option", { name: "Code review" });
  await user.keyboard("{Enter}");
  await user.type(input, " #release");
  await user.click(
    await screen.findByRole("option", { name: "Release report" }),
  );
  expect(input).not.toHaveTextContent("Code review");
  expect(input).toHaveTextContent("Release report");
  await user.click(screen.getByRole("button", { name: "send" }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      "",
      "chat-1",
      [],
      expect.objectContaining({
        workflow: { id: "release", name: "Release report" },
      }),
    ),
  );
  expect(input).not.toHaveTextContent("Release report");
});

function CodeReferenceComposerHarness({ send }: { send: SendMessage }) {
  const [codeReferences, setCodeReferences] = useState<ChatCodeReference[]>([]);
  return (
    <ComposerHarness
      send={send}
      selection={{
        runtimeId: "codex",
        model: "gpt-5",
        reasoning: "high",
        permissionLevel: "auto",
        codeReferences,
      }}
      codeReferenceRequest={{
        id: "reference-send",
        path: "server/main.go",
        startLine: 17,
        endLine: 18,
        content: "func main() {}",
      }}
      onCodeReferencesChange={setCodeReferences}
    />
  );
}

function HistoryHarness({
  chatId,
  messages,
  historyReady = true,
}: {
  chatId: string;
  messages: ChatMessage[];
  historyReady?: boolean;
}) {
  const { runtime, messages: timeline } = useChatRuntime({
    conversationKey: conversationKeyOf(`scope:${chatId}`, chatId),
    queueKey: chatId,
    chatId,
    messages,
    latestSequence: 0,
    isHistoryReady: historyReady,
    isLoading: false,
    isSendDisabled: false,
    attachmentOnlyText: "请查看附件。",
    incompleteErrorText: "执行未完成",
    selection: {
      runtimeId: "codex",
      model: "gpt-5",
      reasoning: "high",
      permissionLevel: "auto",
    },
    prepareSubmission: () => ({ accept: vi.fn() }),
    cancel: vi.fn(),
    onStarted: vi.fn(),
    onTerminal: vi.fn(),
  });

  return (
    <AssistantRuntimeProvider
      key={`${chatId}:${historyReady ? "ready" : "loading"}`}
      runtime={runtime}
    >
      <ThreadPrimitive.Root>
        <CanonicalMessages messages={timeline} />
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}

function KeyedHistoryHarness(props: ComponentProps<typeof HistoryHarness>) {
  return <HistoryHarness key={props.chatId} {...props} />;
}

async function deleteQueuedMessage(
  user: ReturnType<typeof userEvent.setup>,
  trigger: HTMLElement,
) {
  await user.click(trigger);
  await user.click(await screen.findByRole("menuitem", { name: "删除" }));
  const dialog = await screen.findByRole("dialog", {
    name: "删除这条待发消息？",
  });
  await user.click(within(dialog).getByRole("button", { name: "删除" }));
}

function ChatThreadLayoutHarness({
  active,
  activeExecutionId,
  allowSteering = true,
  activityStatus,
  isWorkRunning = false,
  isSendDisabled = false,
  cancel = vi.fn(),
  onStopWork,
  pendingApprovals = [],
  pendingElicitations,
  messages = [],
  composerDraft,
  composerLayout,
  renderComposerContextStrip,
  requestedInteractionId,
  presentation,
  onResolveElicitation,
  onResolveApproval,
  onLoadEarlier,
  readingChatId,
  localQueueOverride,
  composerResources,
  send = vi.fn(),
  sendFailure = { kind: "none" },
}: {
  active?: boolean;
  activeExecutionId?: string;
  allowSteering?: boolean;
  activityStatus?: ComponentProps<typeof ChatThread>["activityStatus"];
  cancel?: () => Promise<void>;
  isWorkRunning?: boolean;
  isSendDisabled?: boolean;
  onStopWork?: () => void;
  pendingApprovals?: ComponentProps<typeof ChatThread>["pendingApprovals"];
  pendingElicitations?: ComponentProps<
    typeof ChatThread
  >["pendingElicitations"];
  messages?: ChatMessage[];
  composerDraft?: string;
  composerLayout?: ComponentProps<typeof ChatThread>["composerLayout"];
  renderComposerContextStrip?: ComponentProps<
    typeof ChatThread
  >["renderComposerContextStrip"];
  requestedInteractionId?: string;
  presentation?: ComponentProps<typeof ChatThread>["presentation"];
  onResolveElicitation?: ComponentProps<
    typeof ChatThread
  >["onResolveElicitation"];
  onResolveApproval?: ComponentProps<typeof ChatThread>["onResolveApproval"];
  onLoadEarlier?: ComponentProps<typeof ChatThread>["onLoadEarlier"];
  readingChatId?: string;
  localQueueOverride?: ComponentProps<typeof ChatThread>["localQueue"];
  composerResources?: Pick<
    ComponentProps<typeof ChatThread>,
    | "queuedMessages"
    | "composerSkills"
    | "composerConnectors"
    | "composerMembers"
    | "composerWorkflowPicker"
    | "composerFileRoots"
    | "fileScopeChatId"
    | "composerPlugins"
    | "onPluginSelectionChange"
    | "onConnectorSelectionChange"
    | "onMemberMentionChange"
    | "onSkillSelectionChange"
  >;
  send?: SendMessage;
  sendFailure?: ComponentProps<typeof ChatThread>["sendFailure"];
}) {
  const [clearRevision, clearComposer] = useReducer(
    (revision: number) => revision + 1,
    0,
  );
  const {
    isRunning,
    runtime,
    messages: timeline,
    localQueue,
  } = useChatRuntime({
    conversationKey: conversationKeyOf("scope:chat-layout", "chat-layout"),
    queueKey: "chat-layout",
    chatId: "chat-layout",
    messages,
    latestSequence: 0,
    initialPendingElicitations: pendingElicitations,
    activeExecutionId,
    isHistoryReady: true,
    isLoading: false,
    isSendDisabled,
    allowSteering,
    attachmentOnlyText: "请查看附件。",
    incompleteErrorText: "执行未完成",
    selection: {
      runtimeId: "codex",
      model: "gpt-5",
      reasoning: "high",
      permissionLevel: "auto",
    },
    prepareSubmission: (...args) => ({
      submissionId: args[3]?.steerExecutionId ? "layout-steer" : undefined,
      accept: () => send(...args),
    }),
    cancel,
    onMessageAccepted: clearComposer,
    onStarted: vi.fn(),
    onTerminal: vi.fn(),
  });

  return (
    <ChatThread
      active={active}
      runtime={runtime}
      localQueue={localQueueOverride ?? localQueue}
      {...composerResources}
      messages={timeline}
      wakerName="测试伙伴"
      emptyState={<div>空对话</div>}
      renderComposerContextStrip={
        renderComposerContextStrip ??
        (() => (
          <div data-chat-composer-context-strip>
            <span data-testid="composer-workspace-control" />
            <span data-testid="composer-permission-control" />
          </div>
        ))
      }
      renderComposerSettings={() => (
        <span data-testid="composer-runtime-control" />
      )}
      composerClearRevision={clearRevision}
      composerDraft={composerDraft}
      composerLayout={composerLayout}
      pendingApprovals={pendingApprovals}
      pendingElicitations={pendingElicitations}
      requestedInteractionId={requestedInteractionId}
      readingChatId={readingChatId}
      presentation={presentation}
      onResolveApproval={onResolveApproval}
      onResolveElicitation={onResolveElicitation}
      activityStatus={activityStatus}
      isRunning={isRunning}
      isWorkRunning={isWorkRunning}
      onStopWork={onStopWork}
      sendFailure={sendFailure}
      hasEarlierMessages={Boolean(onLoadEarlier)}
      isLoadingEarlier={false}
      onLoadEarlier={onLoadEarlier ?? (async () => undefined)}
    />
  );
}

function ChatThreadHistoryHarness({
  chatId = "chat-thread-history",
  messages,
  onOpenCodeReference,
  onOpenFile,
}: {
  chatId?: string;
  messages: ChatMessage[];
  onOpenCodeReference?: (reference: ChatCodeReference) => void;
  onOpenFile?: (file: { name: string; path: string }) => void;
}) {
  const { runtime, messages: timeline } = useChatRuntime({
    conversationKey: conversationKeyOf(`scope:${chatId}`, chatId),
    queueKey: chatId,
    chatId,
    messages,
    latestSequence: 0,
    activeExecutionId: messages.some((message) => message.status === "running")
      ? "execution-1"
      : undefined,
    isHistoryReady: true,
    isLoading: false,
    isSendDisabled: false,
    attachmentOnlyText: "请查看附件。",
    incompleteErrorText: "执行未完成",
    selection: {
      runtimeId: "codex",
      model: "gpt-5",
      reasoning: "high",
      permissionLevel: "auto",
    },
    prepareSubmission: () => ({ accept: vi.fn() }),
    cancel: vi.fn(),
    onStarted: vi.fn(),
    onTerminal: vi.fn(),
  });

  return (
    <ChatThread
      runtime={runtime}
      messages={timeline}
      wakerName="测试伙伴"
      emptyState={<div>空对话</div>}
      renderComposerContextStrip={undefined}
      sendFailure={{ kind: "none" }}
      hasEarlierMessages={false}
      isLoadingEarlier={false}
      onLoadEarlier={async () => undefined}
      onOpenCodeReference={onOpenCodeReference}
      onOpenFile={onOpenFile}
    />
  );
}

async function expectReadableMentionAcrossThemes(
  mention: HTMLElement,
  verify?: () => void,
) {
  // Compile the actual node's utility classes, then resolve the shipped theme tokens for jsdom.
  // The assertion measures rendered foreground/background contrast instead of mirroring class names.
  const theme = themeStyles.match(/@theme inline\s*\{[^}]+\}/)?.[0];
  if (!theme) throw new Error("missing Tailwind theme");
  const compiler = await compile(`${theme}\n@tailwind utilities;`);
  const utilities = compiler.build(
    [...mention.classList].filter((name) => /^(?:text|bg)-/.test(name)),
  );
  const style = document.createElement("style");
  style.textContent = (["light", "dark"] as const)
    .map((mode) => {
      const tokens = themeTokens(mode);
      return [
        ...utilities
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .matchAll(/(\.[^{}]+)\{([^{}]+)\}/g),
      ]
        .map((rule) => {
          const resolved = rule[2]?.replace(
            /var\((--[\w-]+)\)/g,
            (_, token: string) => {
              const color = resolveColor(token, tokens);
              return `rgba(${color.r}, ${color.g}, ${color.b}, ${color.a})`;
            },
          );
          return `[data-theme="${mode}"] ${rule[1]} { ${resolved} }`;
        })
        .join("\n");
    })
    .join("\n");
  document.head.append(style);
  const previousTheme = document.documentElement.dataset.theme;
  try {
    for (const mode of ["light", "dark", "light"] as const) {
      document.documentElement.dataset.theme = mode;
      const computed = getComputedStyle(mention);
      const tokens = {
        ...themeTokens(mode),
        "--mention-content": computed.color,
        "--mention-surface": computed.backgroundColor,
      };
      expect(
        contrast(
          "--mention-content",
          "--mention-surface",
          tokens,
          "--field-background",
        ),
        `Mention in ${mode}`,
      ).toBeGreaterThanOrEqual(4.5);
      verify?.();
    }
  } finally {
    style.remove();
    if (previousTheme) document.documentElement.dataset.theme = previousTheme;
    else delete document.documentElement.dataset.theme;
  }
}

describe("chat composer", () => {
  it.each(["skill", "plugin", "connector"] as const)(
    "%s draft Mention stays readable across themes without changing the reference or sending",
    async (kind) => {
      const send = vi.fn<SendMessage>();
      const onSelectionChange = vi.fn();
      const option = {
        id: `${kind}-review`,
        name: "验收共享技能",
        description: "主题验收",
      };
      const { container } = render(
        <ChatQueueProvider>
          <ComposerHarness send={send}>
            <ComposerPrimitive.Root>
              <ChatComposerInput
                placeholder="输入消息"
                ariaLabel="message"
                draft="帮我使用这个技能。"
                draftReference={{ kind, id: option.id }}
                skills={kind === "skill" ? [option] : []}
                plugins={kind === "plugin" ? [option] : []}
                connectors={kind === "connector" ? [option] : []}
                onSkillSelectionChange={
                  kind === "skill" ? onSelectionChange : undefined
                }
                onPluginSelectionChange={
                  kind === "plugin" ? onSelectionChange : undefined
                }
                onConnectorSelectionChange={
                  kind === "connector" ? onSelectionChange : undefined
                }
              />
            </ComposerPrimitive.Root>
          </ComposerHarness>
        </ChatQueueProvider>,
      );
      const label = await screen.findByText(option.name);
      const mention = label.closest<HTMLElement>(
        `[data-chat-composer-${kind}]`,
      );
      if (!mention) throw new Error("missing draft Mention");
      const input = screen.getByRole("textbox", { name: "message" });
      expect(mention).toHaveAttribute(`data-chat-composer-${kind}`, option.id);
      expect(input).toHaveAttribute("contenteditable", "true");
      await waitFor(() =>
        expect(onSelectionChange).toHaveBeenCalledWith([option.id]),
      );

      input.focus();
      await expectReadableMentionAcrossThemes(mention, () => {
        expect(
          container.querySelectorAll(
            `[data-chat-composer-${kind}="${option.id}"]`,
          ),
        ).toHaveLength(1);
        expect(document.activeElement).toBe(input);
        expect(input).toHaveTextContent("帮我使用这个技能。");
        expect(send).not.toHaveBeenCalled();
      });
    },
  );

  it("connector draft waits for real candidates, inserts once and preserves user text through refresh and removal", async () => {
    const user = userEvent.setup();
    const send = vi.fn<SendMessage>();
    const onSelectionChange = vi.fn();
    const option = {
      id: "connector-review",
      name: "真实连接器",
      description: "工具",
    };
    const scene = (ready: boolean) => (
      <ChatQueueProvider>
        <ComposerHarness send={send}>
          <ComposerPrimitive.Root>
            <ChatComposerInput
              placeholder="输入消息"
              ariaLabel="message"
              draft="帮我使用这个连接器。"
              draftReference={{ kind: "connector", id: option.id }}
              connectors={ready ? [option] : []}
              skills={[{ ...option, name: "同 ID 技能" }]}
              plugins={[{ ...option, name: "同 ID 插件" }]}
              onConnectorSelectionChange={onSelectionChange}
            />
          </ComposerPrimitive.Root>
        </ComposerHarness>
      </ChatQueueProvider>
    );
    const view = render(scene(false));
    const input = screen.getByRole("textbox", { name: "message" });
    await waitFor(() =>
      expect(input).toHaveTextContent("帮我使用这个连接器。"),
    );
    expect(input.querySelector("[data-chat-composer-connector]")).toBeNull();
    await user.type(input, " 保留用户补充");
    view.rerender(scene(true));
    const mention = await screen.findByText("真实连接器");
    expect(mention).toHaveAttribute("data-chat-composer-connector", option.id);
    expect(input).toHaveTextContent("帮我使用这个连接器。");
    expect(input).toHaveTextContent("保留用户补充");
    expect(input.textContent?.match(/帮我使用这个连接器。/g)).toHaveLength(1);
    await waitFor(() =>
      expect(onSelectionChange).toHaveBeenLastCalledWith([option.id]),
    );
    view.rerender(scene(true));
    expect(
      input.querySelectorAll("[data-chat-composer-connector]"),
    ).toHaveLength(1);
    expect(
      input.querySelector(
        "[data-chat-composer-skill], [data-chat-composer-plugin]",
      ),
    ).toBeNull();
    expect(send).not.toHaveBeenCalled();
    await user.clear(input);
    await waitFor(() => expect(onSelectionChange).toHaveBeenLastCalledWith([]));
    view.rerender(scene(true));
    expect(input.querySelector("[data-chat-composer-connector]")).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("错误替换目录权限顶栏，关闭后恢复且保留输入内容", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness
          sendFailure={{
            kind: "rejected",
            message: "Internal error: Free usage limit reached.",
          }}
        />
      </ChatQueueProvider>,
    );
    const editor = screen.getByRole("textbox", { name: "输入消息" });
    await user.type(editor, "保留这段草稿");
    const alert = screen.getByRole("alert");
    const frame = container.querySelector("[data-chat-composer-frame]");
    expect(alert).toHaveTextContent("Free usage limit reached.");
    expect(alert).not.toHaveTextContent("Internal error:");
    const tray = alert.closest("[data-chat-composer-tray]");
    expect(tray).toHaveClass("mx-3");
    expect(frame).not.toHaveClass("mx-3");
    expect(alert.closest("[data-chat-composer-context-bar]")).toHaveClass(
      "bg-status-danger-surface",
    );
    expect(alert).not.toHaveClass("border", "rounded-md", "mt-3");
    expect(
      screen.queryByTestId("composer-workspace-control"),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId("composer-permission-control")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "关闭错误提示" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(
      screen.getByTestId("composer-workspace-control"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("composer-permission-control"),
    ).toBeInTheDocument();
    expect(tray).toHaveClass("bg-composer-context", "mx-3");
    expect(
      tray?.querySelector("[data-chat-composer-context-bar]"),
    ).not.toHaveClass("bg-status-danger-surface");
    expect(screen.getByRole("textbox", { name: "输入消息" })).toBe(editor);
    expect(editor).toHaveTextContent("保留这段草稿");
  });
  it("错误优先于团队状态，关闭后恢复状态，工作结束恢复目录权限且保留草稿", async () => {
    const user = userEvent.setup();
    const scene = (working: boolean) => (
      <ChatQueueProvider>
        <ChatThreadLayoutHarness
          activityStatus={
            working ? <div role="status">团队仍在执行</div> : undefined
          }
          sendFailure={{ kind: "rejected", message: "测试发送失败" }}
        />
      </ChatQueueProvider>
    );
    const { rerender } = render(scene(true));
    const editor = screen.getByRole("textbox", { name: "输入消息" });
    await user.type(editor, "保留团队草稿");
    expect(screen.getByRole("alert")).toHaveTextContent("测试发送失败");
    expect(screen.queryByText("团队仍在执行")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "关闭错误提示" }));
    expect(screen.getByRole("status")).toHaveTextContent("团队仍在执行");
    expect(screen.queryByTestId("composer-workspace-control")).toBeNull();
    expect(screen.queryByTestId("composer-permission-control")).toBeNull();
    rerender(scene(false));
    expect(screen.queryByText("团队仍在执行")).toBeNull();
    expect(
      screen.getByTestId("composer-workspace-control"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("composer-permission-control"),
    ).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "输入消息" })).toBe(editor);
    expect(editor).toHaveTextContent("保留团队草稿");
  });
  it("最新执行失败只在输入框上方显示一次并可关闭", () => {
    const { container } = render(
      <ChatQueueProvider>
        <ChatThreadHistoryHarness
          messages={[
            { id: "user-1", role: "user", content: "你好" },
            {
              id: "failed-1",
              role: "assistant",
              content: "",
              status: "failed",
              errorCode: "QUOTA_EXHAUSTED",
              errorMessage: "[RuntimeExecutionFailed][50000000045]",
            },
          ]}
        />
      </ChatQueueProvider>,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("当前额度已用尽");
    expect(alert.closest("[data-chat-composer]")).not.toBeNull();
    expect(
      container.querySelector("[data-chat-scroll-viewport] [data-chat-error]"),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "关闭错误提示" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
  it("历史滚动区关闭浏览器原生锚定，避免与消息锚点补偿竞争", () => {
    const { container } = render(
      <ChatQueueProvider>
        <ChatThreadHistoryHarness
          messages={[{ id: "message-1", role: "user", content: "历史消息" }]}
        />
      </ChatQueueProvider>,
    );
    expect(container.querySelector("[data-chat-scroll-viewport]")).toHaveClass(
      "[overflow-anchor:none]",
    );
  });
  it("@ 文件搜索期间显示加载状态而不提前展示无匹配", async () => {
    const user = userEvent.setup();
    let finishSearch: ((entries: []) => void) | undefined;
    scopedSearch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSearch = resolve;
        }),
    );
    workspaceCapability.available = true;
    try {
      render(
        <ChatQueueProvider>
          <ComposerHarness send={vi.fn()}>
            <ComposerPrimitive.Root>
              <ChatComposerInput
                placeholder="输入消息"
                ariaLabel="message"
                fileRoots={["/tmp/bot"]}
                fileScopePath="projects"
                fileScopeChatId="chat-1"
              />
            </ComposerPrimitive.Root>
          </ComposerHarness>
        </ChatQueueProvider>,
      );
      await user.type(
        await screen.findByRole("textbox", { name: "message" }),
        "@",
      );
      expect(await screen.findByRole("status")).toHaveTextContent(
        "正在扫描工作区文件",
      );
      expect(
        screen.queryByText("没有匹配的工作区文件"),
      ).not.toBeInTheDocument();
      finishSearch?.([]);
      expect(
        await screen.findByText("没有匹配的工作区文件"),
      ).toBeInTheDocument();
    } finally {
      workspaceCapability.available = false;
    }
  });

  it("将右侧文件拖入输入框会插入与 @ 相同的文件引用", async () => {
    workspaceCapability.available = true;
    try {
      render(
        <ChatQueueProvider>
          <ComposerHarness send={vi.fn()}>
            <ComposerPrimitive.Root>
              <ChatComposerInput
                placeholder="输入消息"
                ariaLabel="message"
                fileRoots={["/tmp/bot"]}
                fileScopeChatId="chat-1"
              />
            </ComposerPrimitive.Root>
          </ComposerHarness>
        </ChatQueueProvider>,
      );
      const target = await waitFor(() => {
        const element = document.querySelector<HTMLElement>(
          "[data-chat-composer-dropzone]",
        );
        expect(element).not.toBeNull();
        return element as HTMLElement;
      });
      const dataTransfer = {
        types: [workspaceFileDragType],
        dropEffect: "none",
        getData: () =>
          JSON.stringify({
            chatId: "chat-1",
            rootPath: "/tmp/bot",
            path: "projects/bot/AGENTS.md",
          }),
      };
      fireEvent.dragOver(target, { dataTransfer });
      fireEvent.drop(target, { dataTransfer });
      expect(scopedResolve).toHaveBeenCalledWith(
        "chat-1",
        "projects/bot/AGENTS.md",
        "/tmp/bot",
      );
      await waitFor(() =>
        expect(
          document.querySelector("[data-chat-composer-code-reference]"),
        ).toHaveAttribute(
          "data-chat-composer-code-reference",
          "/tmp/project/AGENTS.md",
        ),
      );
    } finally {
      workspaceCapability.available = false;
    }
  });

  it("Chat 的 @ 文件建议从授权资源范围搜索", async () => {
    const user = userEvent.setup();
    scopedResolve.mockClear();
    scopedSearch.mockImplementation(async () => [
      {
        path: "/tmp/project/AGENTS.md",
        relativePath: "projects/bot/AGENTS.md",
      },
    ]);
    workspaceCapability.available = true;
    try {
      render(
        <ChatQueueProvider>
          <ComposerHarness send={vi.fn()}>
            <ComposerPrimitive.Root>
              <ChatComposerInput
                placeholder="输入消息"
                ariaLabel="message"
                fileRoots={["/tmp/bot"]}
                fileScopePath="projects"
                fileScopeChatId="chat-1"
              />
            </ComposerPrimitive.Root>
          </ComposerHarness>
        </ChatQueueProvider>,
      );
      await user.type(
        await screen.findByRole("textbox", { name: "message" }),
        "@AGENTS",
      );
      await waitFor(() =>
        expect(scopedSearch).toHaveBeenCalledWith(
          "chat-1",
          "AGENTS",
          20,
          "projects",
          "/tmp/bot",
        ),
      );
      expect(
        await screen.findByRole("option", { name: /AGENTS\.md/ }),
      ).toBeInTheDocument();
      expect(scopedResolve).toHaveBeenCalledWith(
        "chat-1",
        "projects/bot/AGENTS.md",
        "/tmp/bot",
      );
    } finally {
      scopedSearch.mockImplementation(async () => []);
      workspaceCapability.available = false;
    }
  });

  it("在 @ 文件建议菜单内选择一个团队成员并输出结构化成员标识", async () => {
    const user = userEvent.setup();
    const onMemberMentionChange = vi.fn();
    render(
      <ChatQueueProvider>
        <ComposerHarness send={vi.fn()}>
          <MemberMentionComposerHarness
            onMemberMentionChange={onMemberMentionChange}
          />
        </ComposerHarness>
      </ChatQueueProvider>,
    );

    await user.type(
      await screen.findByRole("textbox", { name: "message" }),
      "@项目",
    );
    const lead = await screen.findByRole("option", { name: "项目主管" });
    const member = screen.getByRole("option", { name: "项目经理" });
    expect(lead).toHaveAccessibleDescription("团队负责人");
    expect(lead.textContent).toBe("项目主管");
    expect(member.textContent).toBe("项目经理");
    expect(lead.querySelector("[data-companion-avatar]")).toBeInTheDocument();
    expect(member.querySelector("[data-companion-avatar]")).toBeInTheDocument();
    expect(lead.querySelector(".lucide-crown")).toBeInTheDocument();
    expect(member.querySelector(".lucide-crown")).not.toBeInTheDocument();
    await user.keyboard("{ArrowDown}{Enter}");

    expect(
      document.querySelector('[data-chat-composer-member="member-1"]'),
    ).toHaveTextContent("@项目经理");
    expect(onMemberMentionChange).toHaveBeenLastCalledWith("member-1");
    const mention = document.querySelector<HTMLElement>(
      '[data-chat-composer-member="member-1"]',
    );
    if (!mention) throw new Error("missing member Mention");
    await expectReadableMentionAcrossThemes(mention, () => {
      expect(mention).toHaveTextContent("@项目经理");
      expect(onMemberMentionChange).toHaveBeenLastCalledWith("member-1");
    });
  });

  it("添加本地文件后在输入框内显示并可移除附件", async () => {
    const user = userEvent.setup();
    render(
      <ChatQueueProvider>
        <ComposerHarness send={vi.fn()}>
          <AttachmentComposerHarness />
        </ComposerHarness>
      </ChatQueueProvider>,
    );

    const input = await screen.findByRole("textbox", { name: "message" });
    const attachment = await waitFor(() => {
      const element = document.querySelector<HTMLElement>(
        "[data-chat-composer-attachment]",
      );
      expect(element).toHaveTextContent("readme.md");
      return element;
    });
    expect(input.parentElement?.parentElement).toContainElement(attachment);

    await user.click(screen.getByRole("button", { name: "移除附件" }));
    await waitFor(() =>
      expect(
        document.querySelector("[data-chat-composer-attachment]"),
      ).not.toBeInTheDocument(),
    );
  });

  it("DOM 文件拖放交给原生路径事件处理，不重复加入无路径文件", async () => {
    render(
      <ChatQueueProvider>
        <ComposerHarness send={vi.fn()}>
          <EmptyAttachmentComposerHarness />
        </ComposerHarness>
      </ChatQueueProvider>,
    );

    const dropzone = await waitFor(() => {
      const element = document.querySelector<HTMLElement>(
        "[data-chat-composer-dropzone]",
      );
      expect(element).not.toBeNull();
      return element;
    });
    const dropEvent = new Event("drop", {
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(dropEvent, "dataTransfer", {
      value: {
        files: [pathFile("/tmp/bot/dropped.txt")],
        types: ["Files"],
      },
    });
    await act(async () => {
      dropzone?.dispatchEvent(dropEvent);
    });

    expect(
      document.querySelector(
        '[data-chat-composer-attachment="/tmp/bot/dropped.txt"]',
      ),
    ).toBeNull();
  });

  it("原生文件拖入图片后立即显示，移除后立即消失", async () => {
    const user = userEvent.setup();
    render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness />
      </ChatQueueProvider>,
    );

    const dropzone = document.querySelector<HTMLElement>(
      "[data-chat-composer-surface]",
    );
    if (!dropzone) throw new Error("缺少附件拖入区域");
    vi.spyOn(dropzone, "getBoundingClientRect").mockReturnValue({
      bottom: 100,
      height: 100,
      left: 0,
      right: 100,
      top: 0,
      width: 100,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    nativeDrop.onEvent?.({
      type: "drop",
      paths: ["/tmp/bot/native.png"],
      position: { x: 50, y: 50 },
    });
    const domDrop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(domDrop, "dataTransfer", {
      value: { files: [new File([], "native.png")], types: ["Files"] },
    });
    document
      .querySelector("[data-chat-composer-dropzone]")
      ?.dispatchEvent(domDrop);

    expect(await screen.findByText("native.png")).toBeVisible();
    expect(
      document.querySelector("[data-chat-composer-surface]"),
    ).toHaveAttribute("data-expanded", "true");
    await user.click(screen.getByRole("button", { name: "移除附件" }));
    await waitFor(() => expect(screen.queryByText("native.png")).toBeNull());
    expect(
      document.querySelector("[data-chat-composer-surface]"),
    ).not.toHaveAttribute("data-expanded");
  });

  it("高分屏按 CSS 坐标命中输入框", async () => {
    render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness />
      </ChatQueueProvider>,
    );
    const dropzone = document.querySelector<HTMLElement>(
      "[data-chat-composer-surface]",
    );
    if (!dropzone) throw new Error("缺少附件拖入区域");
    vi.spyOn(dropzone, "getBoundingClientRect").mockReturnValue({
      bottom: 100,
      height: 50,
      left: 50,
      right: 100,
      top: 50,
      width: 50,
      x: 50,
      y: 50,
      toJSON: () => ({}),
    });
    const pixelRatio = Object.getOwnPropertyDescriptor(
      window,
      "devicePixelRatio",
    );
    Object.defineProperty(window, "devicePixelRatio", {
      configurable: true,
      value: 2,
    });
    try {
      await act(async () => {
        nativeDrop.onEvent?.({
          type: "over",
          paths: [],
          position: { x: 75, y: 75 },
        });
      });
      expect(
        document.querySelector("[data-chat-composer-dropzone]"),
      ).toHaveAttribute("data-file-dragging", "true");
      nativeDrop.onEvent?.({
        type: "drop",
        paths: ["/tmp/bot/high-dpi.png"],
        position: { x: 75, y: 75 },
      });
      await waitFor(() =>
        expect(screen.getByText("high-dpi.png")).toBeVisible(),
      );
      expect(
        document.querySelector("[data-chat-composer-dropzone]"),
      ).toHaveAttribute("data-file-dragging", "false");
    } finally {
      if (pixelRatio) {
        Object.defineProperty(window, "devicePixelRatio", pixelRatio);
      }
    }
  });

  it("输入框底部操作区也能接收文件", async () => {
    render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness />
      </ChatQueueProvider>,
    );
    const dropzone = document.querySelector<HTMLElement>(
      "[data-chat-composer-dropzone]",
    );
    const surface = document.querySelector<HTMLElement>(
      "[data-chat-composer-surface]",
    );
    if (!dropzone || !surface) throw new Error("缺少输入框拖入区域");
    vi.spyOn(dropzone, "getBoundingClientRect").mockReturnValue({
      bottom: 70,
      height: 70,
      left: 0,
      right: 100,
      top: 0,
      width: 100,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(surface, "getBoundingClientRect").mockReturnValue({
      bottom: 100,
      height: 100,
      left: 0,
      right: 100,
      top: 0,
      width: 100,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    nativeDrop.onEvent?.({
      type: "drop",
      paths: ["/tmp/bot/toolbar.txt"],
      position: { x: 50, y: 85 },
    });
    expect(await screen.findByText("toolbar.txt")).toBeVisible();
  });

  it("附件通知延迟时，拖入和删除仍立即刷新输入框", async () => {
    const user = userEvent.setup();
    let composer: ReturnType<typeof useAui>["composer"] | undefined;
    render(
      <ChatQueueProvider>
        <ComposerHarness send={vi.fn()}>
          <ComposerPrimitive.Root>
            <AttachmentSubscriptionGapHarness
              onComposerReady={(value) => {
                composer = value;
              }}
            />
          </ComposerPrimitive.Root>
        </ComposerHarness>
      </ChatQueueProvider>,
    );

    const dropzone = document.querySelector<HTMLElement>(
      "[data-chat-composer-dropzone]",
    );
    if (!dropzone) throw new Error("缺少附件拖入区域");
    vi.spyOn(dropzone, "getBoundingClientRect").mockReturnValue({
      bottom: 100,
      height: 100,
      left: 0,
      right: 100,
      top: 0,
      width: 100,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    nativeDrop.onEvent?.({
      type: "drop",
      paths: ["/tmp/bot/native.png"],
      position: { x: 50, y: 50 },
    });

    await waitFor(() =>
      expect(composer?.getState().attachments).toHaveLength(1),
    );
    expect(screen.getByText("native.png")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "移除附件" }));
    await waitFor(() =>
      expect(composer?.getState().attachments).toHaveLength(0),
    );
    expect(screen.queryByText("native.png")).toBeNull();
  });

  it("附件通知延迟时，点击 X 后无需再输入文字即可移除图片", async () => {
    const user = userEvent.setup();
    let composer: ReturnType<typeof useAui>["composer"] | undefined;
    render(
      <ChatQueueProvider>
        <ComposerHarness send={vi.fn()}>
          <ComposerPrimitive.Root>
            <AttachmentSubscriptionGapHarness
              onComposerReady={(value) => {
                composer = value;
              }}
            />
          </ComposerPrimitive.Root>
        </ComposerHarness>
      </ChatQueueProvider>,
    );

    await act(async () => {
      await composer?.addAttachment(pathFile("/tmp/bot/remove.png"));
    });
    await user.type(screen.getByRole("textbox", { name: "message" }), "看图");
    expect(await screen.findByText("remove.png")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "移除附件" }));
    await waitFor(() =>
      expect(composer?.getState().attachments).toHaveLength(0),
    );
    expect(screen.queryByText("remove.png")).toBeNull();
  });

  it("删除结果晚于回调返回时，单击 X 仍能移除附件", async () => {
    const user = userEvent.setup();
    let composer: ReturnType<typeof useAui>["composer"] | undefined;
    render(
      <ChatQueueProvider>
        <ComposerHarness send={vi.fn()}>
          <ComposerPrimitive.Root>
            <AttachmentSubscriptionGapHarness
              deferRemoval
              onComposerReady={(value) => {
                composer = value;
              }}
            />
          </ComposerPrimitive.Root>
        </ComposerHarness>
      </ChatQueueProvider>,
    );

    await act(async () => {
      await composer?.addAttachment(pathFile("/tmp/bot/remove-once.png"));
    });
    await user.type(screen.getByRole("textbox", { name: "message" }), "看图");
    expect(await screen.findByText("remove-once.png")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "移除附件" }));
    await waitFor(() => {
      expect(composer?.getState().attachments).toHaveLength(0);
      expect(screen.queryByText("remove-once.png")).toBeNull();
    });
  });

  it("点击输入框附件打开对应的本地文件预览请求", async () => {
    const onOpenFile = vi.fn();
    render(
      <ChatQueueProvider>
        <ComposerHarness send={vi.fn()}>
          <AttachmentComposerHarness onOpenFile={onOpenFile} />
        </ComposerHarness>
      </ChatQueueProvider>,
    );

    const attachment = await screen.findByText("readme.md");
    await userEvent.setup().click(attachment);
    expect(onOpenFile).toHaveBeenCalledWith({
      name: "readme.md",
      path: "/tmp/bot/readme.md",
      rootPath: "/tmp/bot",
    });
  });

  it("点击已发送消息附件打开工作区文件预览请求", async () => {
    const onOpenFile = vi.fn();
    render(
      <ChatQueueProvider>
        <ChatThreadHistoryHarness
          onOpenFile={onOpenFile}
          messages={[
            {
              id: "user-attachment",
              role: "user",
              content: "请查看附件",
              attachments: [
                {
                  name: "report.md",
                  path: "attachments/user-attachment/report.md",
                },
              ],
            },
          ]}
        />
      </ChatQueueProvider>,
    );

    await userEvent.setup().click(await screen.findByText("report.md"));
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith({
      name: "report.md",
      path: "attachments/user-attachment/report.md",
      fileSource: "chat",
    });
  });

  it("已发送整文件代码引用按引用渲染而不是消息附件", async () => {
    const onOpenCodeReference = vi.fn();
    const onOpenFile = vi.fn();
    render(
      <ChatQueueProvider>
        <ChatThreadHistoryHarness
          onOpenCodeReference={onOpenCodeReference}
          onOpenFile={onOpenFile}
          messages={[
            {
              id: "user-reference",
              role: "user",
              content: "检查文件",
              attachments: [],
              codeReferences: [
                {
                  path: "projects/bot/server/service.go",
                  startLine: 0,
                  endLine: 0,
                  content: "",
                },
              ],
            },
          ]}
        />
      </ChatQueueProvider>,
    );

    await userEvent
      .setup()
      .click(await screen.findByText("projects/bot/server/service.go"));
    expect(onOpenCodeReference).toHaveBeenCalledWith(
      expect.objectContaining({ path: "projects/bot/server/service.go" }),
    );
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("发送被运行时接受后清空 TipTap 输入框", async () => {
    const user = userEvent.setup();
    const sendMessage = vi.fn<SendMessage>().mockResolvedValue({
      chat: { id: "chat-1" },
      execution: { id: "execution-1" },
    } as Awaited<ReturnType<SendMessage>>);
    render(
      <ChatQueueProvider>
        <ComposerHarness send={sendMessage} />
      </ChatQueueProvider>,
    );

    const input = screen.getByRole("textbox", { name: "message" });
    await user.type(input, "这段内容应在发送后清空");
    await user.click(screen.getByRole("button", { name: "send" }));

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(input).toHaveValue(""));
  });

  it("粘贴图片和文件形成附件，并能不输入正文直接发送", async () => {
    const sendMessage = vi.fn<SendMessage>().mockResolvedValue({
      chat: { id: "chat-1" },
      execution: { id: "execution-1" },
    } as Awaited<ReturnType<SendMessage>>);
    render(
      <ChatQueueProvider>
        <ComposerHarness send={sendMessage} />
      </ChatQueueProvider>,
    );
    const files = [
      new File(["image"], "截图.png", { type: "image/png" }),
      new File(["hello"], "资料.txt", { type: "text/plain" }),
    ];
    fireEvent.paste(screen.getByRole("textbox", { name: "message" }), {
      clipboardData: { files },
    });
    expect(await screen.findByText("截图.png")).toBeVisible();
    expect(await screen.findByText("资料.txt")).toBeVisible();
    const sendButton = screen.getByRole("button", { name: "send" });
    await waitFor(() => expect(sendButton).toBeEnabled());
    await userEvent.setup().click(sendButton);
    await waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith(
        "请查看附件。",
        "chat-1",
        ["/tmp/bot-paste/截图.png", "/tmp/bot-paste/资料.txt"],
        expect.any(Object),
      ),
    );
  });

  it("禁用的聊天输入框不接收剪贴板附件", async () => {
    attachmentStaging.mockClear();
    render(
      <ChatQueueProvider>
        <ComposerHarness send={vi.fn()}>
          <ComposerPrimitive.Root>
            <ChatComposerInput
              disabled
              placeholder="输入消息"
              ariaLabel="message"
            />
          </ComposerPrimitive.Root>
        </ComposerHarness>
      </ChatQueueProvider>,
    );
    fireEvent.paste(screen.getByRole("textbox", { name: "message" }), {
      clipboardData: {
        files: [new File(["image"], "image.png", { type: "image/png" })],
      },
    });
    expect(attachmentStaging).not.toHaveBeenCalled();
    expect(screen.queryByText("image.png")).toBeNull();
  });

  it("粘贴文本后立即启用发送并提交粘贴内容", async () => {
    const user = userEvent.setup();
    const sendMessage = vi.fn<SendMessage>().mockResolvedValue({
      chat: { id: "chat-1" },
      execution: { id: "execution-1" },
    } as Awaited<ReturnType<SendMessage>>);
    render(
      <ChatQueueProvider>
        <ComposerHarness send={sendMessage} />
      </ChatQueueProvider>,
    );

    const input = screen.getByRole("textbox", { name: "message" });
    await user.click(input);
    await user.paste("通过剪贴板粘贴的内容");
    const sendButton = screen.getByRole("button", { name: "send" });

    await waitFor(() => expect(sendButton).toBeEnabled());
    await user.click(sendButton);
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  });

  it("先输入文本再解除工作区门禁时保留草稿并启用发送", async () => {
    const user = userEvent.setup();
    const sendMessage = vi.fn<SendMessage>().mockResolvedValue({
      chat: { id: "chat-1" },
      execution: { id: "execution-1" },
    } as Awaited<ReturnType<SendMessage>>);
    const view = render(
      <ChatQueueProvider>
        <ComposerHarness send={sendMessage} isSendDisabled />
      </ChatQueueProvider>,
    );
    const input = screen.getByRole("textbox", { name: "message" });
    await user.type(input, "先填写任务，再选择工作目录");
    expect(screen.getByRole("button", { name: "send" })).toBeDisabled();

    view.rerender(
      <ChatQueueProvider>
        <ComposerHarness send={sendMessage} isSendDisabled={false} />
      </ChatQueueProvider>,
    );

    expect(input).toHaveValue("先填写任务，再选择工作目录");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "send" })).toBeEnabled(),
    );
  });

  it("工作区门禁生效时按回车不会清空 ChatThread 草稿", async () => {
    const user = userEvent.setup();
    const send = vi.fn<SendMessage>();
    render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness isSendDisabled send={send} />
      </ChatQueueProvider>,
    );

    const input = screen.getByRole("textbox");
    await user.type(input, "先保留这段草稿{Enter}");

    expect(input).toHaveValue("先保留这段草稿");
    expect(send).not.toHaveBeenCalled();
  });

  it("普通会话在严格模式下可连续编辑、发送和切换队列操作", async () => {
    const user = userEvent.setup();
    const send = vi
      .fn<SendMessage>()
      .mockResolvedValue({ execution: { id: "run", status: "completed" } });
    const view = (activeExecutionId?: string) => (
      <StrictMode>
        <OrdinaryConversationContext value={{}}>
          <ChatQueueProvider>
            <ChatThreadLayoutHarness
              send={send}
              activeExecutionId={activeExecutionId}
            />
          </ChatQueueProvider>
        </OrdinaryConversationContext>
      </StrictMode>
    );
    const { rerender } = render(view());
    const input = screen.getByRole("textbox", { name: "输入消息" });
    await user.type(input, "检查模型配置");
    const submit = screen.getByRole("button", { name: "发送消息" });
    await waitFor(() => expect(submit).toBeEnabled());
    expect(submit).toHaveAttribute("data-run-action", "send");
    const sendIcon = submit.querySelector("svg");
    expect(sendIcon).toBeInTheDocument();
    await user.click(submit);
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    rerender(view("run-2"));
    expect(
      await screen.findByRole("button", { name: "停止执行" }),
    ).toHaveAttribute("data-run-action", "stop");
    await user.type(input, "下一个");
    const steer = screen.getByRole("button", { name: "引导当前任务" });
    expect(steer).toHaveAttribute("data-run-action", "steer");
    expect(steer.querySelector("svg")?.isEqualNode(sendIcon)).toBe(true);
    expect(steer.title).toContain("Ctrl + Enter");
  });

  it("空输入时发送按钮保持禁用", () => {
    render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness />
      </ChatQueueProvider>,
    );

    expect(screen.getByRole("button", { name: "发送消息" })).toBeDisabled();
  });

  it("待发送消息向上扩展，团队状态替换目录权限顶栏", async () => {
    const user = userEvent.setup();
    const cancel = vi.fn(async () => undefined);
    let acceptSteering!: (result: Awaited<ReturnType<SendMessage>>) => void;
    const send = vi.fn<SendMessage>().mockImplementation(
      () =>
        new Promise((resolve) => {
          acceptSteering = resolve;
        }),
    );
    const { container } = render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness
          activeExecutionId="execution-1"
          activityStatus={<div role="status">团队仍在执行</div>}
          cancel={cancel}
          send={send}
        />
      </ChatQueueProvider>,
    );

    expect(
      container.querySelector('[data-chat-primary-action="stop"]'),
    ).toBeInTheDocument();
    expect(
      container.querySelector('[data-chat-primary-action="send"]'),
    ).not.toBeInTheDocument();

    const input = screen.getByRole("textbox");
    await user.type(input, "排入下一项任务");
    await waitFor(() =>
      expect(
        container.querySelector('[data-chat-primary-action="send"]'),
      ).toBeInTheDocument(),
    );
    expect(
      container.querySelector('[data-chat-primary-action="stop"]'),
    ).not.toBeInTheDocument();

    await user.keyboard(queueShortcut);
    await waitFor(() =>
      expect(
        container.querySelector("[data-chat-queued-message]"),
      ).toHaveTextContent("排入下一项任务"),
    );
    await user.type(input, "另一条待发送消息");
    await user.keyboard(queueShortcut);
    await waitFor(() =>
      expect(
        container.querySelectorAll("[data-chat-queued-message]"),
      ).toHaveLength(2),
    );
    await user.type(input, "正在编辑的草稿");

    const stack = container.querySelector("[data-chat-composer-stack]");
    const queueList = container.querySelector("[data-chat-queue-list]");
    const queuedMessages = container.querySelectorAll<HTMLElement>(
      "[data-chat-queued-message]",
    );
    expect(queuedMessages).toHaveLength(2);
    const firstQueuedMessage = queuedMessages[0];
    const secondQueuedMessage = queuedMessages[1];
    if (!firstQueuedMessage || !secondQueuedMessage)
      throw new Error("待发送消息叠层未渲染");
    const composerSurface = container.querySelector(
      "[data-chat-composer-surface]",
    );
    expect(stack).toContainElement(screen.getByText("团队仍在执行"));
    expect(stack?.previousElementSibling).toContainElement(
      queueList as HTMLElement,
    );
    expect(stack).toContainElement(composerSurface as HTMLElement);
    expect(composerSurface).not.toContainElement(queueList as HTMLElement);
    expect(queueList).toHaveClass("max-h-60", "overflow-y-auto");
    const layers = container.querySelector("[data-chat-composer-layer-stack]");
    const frame = container.querySelector("[data-chat-composer-frame]");
    const contextTray = frame?.querySelector("[data-chat-composer-tray]");
    const workspaceRow = contextTray?.querySelector<HTMLElement>(
      ":scope > [data-chat-composer-context-bar]",
    );
    if (!workspaceRow) throw new Error("工作范围顶栏未渲染");
    expect(stack).toBe(frame);
    expect(contextTray).toHaveClass(
      "bg-composer-context",
      "mx-3",
      "rounded-t-xl",
    );
    expect(frame).not.toHaveClass("mx-3");
    expect(frame).not.toContainElement(queueList as HTMLElement);
    expect(layers).toHaveClass("bg-composer-context", "mx-3");
    expect(layers).not.toHaveClass("bg-surface-raised", "mx-2", "border");
    expect(layers).toContainElement(queueList as HTMLElement);
    expect(layers).not.toContainElement(
      container.querySelector("[data-chat-work-status]"),
    );
    expect(
      screen
        .getByText("团队仍在执行")
        .closest("[data-chat-composer-context-bar]"),
    ).toBe(workspaceRow);
    expect(screen.queryByTestId("composer-workspace-control")).toBeNull();
    expect(screen.queryByTestId("composer-permission-control")).toBeNull();
    expect(container.querySelector("[data-chat-queue-panel]")).toBeNull();
    expect(
      Array.from(
        stack?.querySelectorAll("[data-chat-composer-context-bar]") ?? [],
      ),
    ).toEqual([workspaceRow]);

    await deleteQueuedMessage(
      user,
      within(secondQueuedMessage).getByRole("button", { name: "待发消息操作" }),
    );
    expect(queueList).not.toHaveTextContent("另一条待发送消息");
    expect(input).toHaveTextContent("正在编辑的草稿");
    expect(send).not.toHaveBeenCalled();

    await user.click(
      within(firstQueuedMessage).getByRole("button", { name: "引导" }),
    );
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(cancel).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(
      "排入下一项任务",
      "chat-layout",
      [],
      expect.objectContaining({
        steerExecutionId: "execution-1",
      }),
    );
    expect(
      within(firstQueuedMessage).getByRole("button", { name: "正在引导" }),
    ).toBeDisabled();
    expect(
      within(firstQueuedMessage).getByRole("button", { name: "待发消息操作" }),
    ).toBeDisabled();
    await act(async () =>
      acceptSteering({
        chat: { id: "chat-layout" },
        execution: { id: "execution-1" },
      }),
    );
    await waitFor(() =>
      expect(container.querySelector("[data-chat-queue-list]")).toBeNull(),
    );
    expect(input).toHaveTextContent("正在编辑的草稿");
  });

  it("引导接纳后立即移出队列，执行标识变更也不显示下一轮发送", async () => {
    const user = userEvent.setup();
    const cancel = vi.fn(async () => undefined);
    const send = vi.fn<SendMessage>().mockResolvedValue({
      chat: { id: "chat-layout" },
      execution: { id: "execution-2", submissionId: "layout-steer" },
    });
    const { container } = render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness
          activeExecutionId="execution-1"
          cancel={cancel}
          send={send}
        />
      </ChatQueueProvider>,
    );
    await user.type(screen.getByRole("textbox"), "待引导的输入");
    await user.keyboard(queueShortcut);
    const row = container.querySelector<HTMLElement>(
      "[data-chat-queued-message]",
    );
    if (!row) throw new Error("待发送消息未渲染");
    expect(within(row).queryByText("下一轮发送")).toBeNull();
    await user.click(within(row).getByRole("button", { name: "引导" }));
    await waitFor(() => expect(row).not.toBeInTheDocument());
    expect(send).toHaveBeenCalledOnce();
    expect(cancel).not.toHaveBeenCalled();
  });

  it("引导回执更新消息列表后不再显示滞后的队列项", async () => {
    const user = userEvent.setup();
    const input = "已接纳的引导输入";
    const { container, rerender } = render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness activeExecutionId="execution-1" />
      </ChatQueueProvider>,
    );
    await user.type(screen.getByRole("textbox"), input);
    await user.keyboard(queueShortcut);
    expect(
      container.querySelector("[data-chat-queued-message]"),
    ).not.toBeNull();

    expect(screen.queryByTestId("composer-workspace-control")).toBeNull();
    rerender(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness
          activeExecutionId="execution-1"
          localQueueOverride={{
            items: [],
            canSteerDraft: true,
            steer: vi.fn(),
            remove: vi.fn(),
            editorRef: { current: null },
            edit: vi.fn(),
            move: vi.fn(),
          }}
          messages={[
            {
              id: "steered-input",
              role: "user",
              content: input,
              executionId: "execution-1",
            },
          ]}
        />
      </ChatQueueProvider>,
    );
    expect(screen.getAllByText(input)).toHaveLength(1);
    expect(container.querySelector("[data-chat-queue-list]")).toBeNull();
    expect(
      screen.getByTestId("composer-workspace-control"),
    ).toBeInTheDocument();
  });

  it("超过三条待发送消息自动收拢，展开与内滚动不影响草稿，减少后重新收拢", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness activeExecutionId="execution-1" />
      </ChatQueueProvider>,
    );
    const input = screen.getByRole("textbox");
    const enqueue = async (text: string) => {
      await user.type(input, text);
      await user.keyboard(queueShortcut);
      await waitFor(() => expect(input.textContent).toBe(""));
    };
    for (let index = 1; index <= 4; index++) await enqueue(`待发送${index}`);
    await user.type(input, "保留的草稿");
    const viewport = screen.getByRole("region", { name: "4 条待发送消息" });
    const foldButton = screen.getByRole("button", { name: "展开待发送消息" });
    expect(foldButton).toHaveAttribute("aria-expanded", "false");
    expect(foldButton).toHaveAttribute("aria-controls", viewport.id);
    expect(viewport).toHaveClass(
      "max-h-20",
      "overflow-y-auto",
      "overscroll-contain",
    );
    expect(
      viewport.querySelectorAll("[data-chat-queued-message]"),
    ).toHaveLength(4);
    expect(
      container.querySelector("[data-chat-composer-surface]"),
    ).not.toContainElement(viewport);
    fireEvent.scroll(viewport, { target: { scrollTop: 40 } });
    expect(viewport.scrollTop).toBe(40);
    expect(input).toHaveTextContent("保留的草稿");

    await user.click(foldButton);
    expect(
      screen.getByRole("button", { name: "收起待发送消息" }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(viewport).toHaveClass("max-h-60", "overflow-y-auto");
    await user.click(screen.getByRole("button", { name: "收起待发送消息" }));
    expect(viewport).toHaveClass("max-h-20");
    await user.click(screen.getByRole("button", { name: "展开待发送消息" }));

    const removeButton = within(viewport).getAllByRole("button", {
      name: "待发消息操作",
    })[0];
    if (!removeButton) throw new Error("队列移除操作未渲染");
    await deleteQueuedMessage(user, removeButton);
    expect(
      screen.queryByRole("button", { name: "收起待发送消息" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "3 条待发送消息" })).toHaveClass(
      "max-h-60",
    );
    expect(input).toHaveTextContent("保留的草稿");
    await user.clear(input);
    await enqueue("再次超过上限");
    expect(
      screen.getByRole("button", { name: "展开待发送消息" }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("region", { name: "4 条待发送消息" })).toHaveClass(
      "max-h-20",
    );
  });

  it("团队后台仍在执行时沿用普通输入框的停止与追加要求互斥逻辑", async () => {
    const user = userEvent.setup();
    const onStopWork = vi.fn();
    const { container } = render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness
          activityStatus={
            <TeamWorkStatus
              progress={{
                phase: "executing",
                activeMemberName: "Aa",
                activeTaskSubject: "整理今日 AI 新闻简报",
                review: 0,
                terminal: 0,
                total: 1,
              }}
            />
          }
          isWorkRunning
          onStopWork={onStopWork}
        />
      </ChatQueueProvider>,
    );

    expect(screen.getByRole("status")).toHaveTextContent("团队仍在执行");
    expect(screen.getByRole("status")).toHaveTextContent("Aa正在处理");
    expect(screen.getByRole("status")).toHaveTextContent(
      "整理今日 AI 新闻简报",
    );
    expect(
      container.querySelector("[data-chat-composer-stack]"),
    ).toContainElement(screen.getByRole("status"));
    const stop = container.querySelector<HTMLButtonElement>(
      '[data-chat-primary-action="stop"]',
    );
    expect(stop).toBeInTheDocument();
    if (!stop) throw new Error("停止按钮未渲染");
    await user.click(stop);
    expect(onStopWork).toHaveBeenCalledTimes(1);

    await user.type(screen.getByRole("textbox"), "再补充一个约束");
    await waitFor(() =>
      expect(
        container.querySelector('[data-chat-primary-action="send"]'),
      ).toBeInTheDocument(),
    );
    expect(
      container.querySelector('[data-chat-primary-action="stop"]'),
    ).not.toBeInTheDocument();
  });

  it("服务端托管队列时把运行中的补充立即交给后端", async () => {
    const user = userEvent.setup();
    const sendMessage = vi.fn<SendMessage>().mockResolvedValue({
      chat: { id: "chat-1" },
    });
    const { container } = render(
      <ChatQueueProvider>
        <ComposerHarness
          activeExecutionId="execution-1"
          send={sendMessage}
          serverManagedQueue
        />
      </ChatQueueProvider>,
    );

    const input = screen.getByRole("textbox", { name: "message" });
    await user.type(input, "补充原任务上下文");
    await user.click(screen.getByRole("button", { name: "send" }));

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(container.querySelector("[data-chat-queue-panel]")).toBeNull();
    await waitFor(() =>
      expect(screen.queryByText("补充原任务上下文")).not.toBeInTheDocument(),
    );
  });

  it("把代码选区作为原子引用插入，并可用 Backspace 整体删除", async () => {
    const onCodeReferencesChange = vi.fn();
    render(
      <ChatQueueProvider>
        <ComposerHarness
          send={vi.fn()}
          codeReferenceRequest={{
            id: "reference-1",
            path: "server/main.go",
            startLine: 17,
            endLine: 18,
            content: "func main() {}",
          }}
          onCodeReferencesChange={onCodeReferencesChange}
        />
      </ChatQueueProvider>,
    );

    const input = await screen.findByRole("textbox", { name: "message" });
    expect(
      input.querySelector('[data-chat-composer-reference-type="code"]'),
    ).toHaveTextContent("server/main.go (17-18)");
    expect(onCodeReferencesChange).toHaveBeenLastCalledWith(
      [
        expect.objectContaining({
          path: "server/main.go",
          startLine: 17,
          endLine: 18,
        }),
      ],
      true,
    );

    fireEvent.keyDown(input, { key: "Backspace" });
    await waitFor(() =>
      expect(
        input.querySelector('[data-chat-composer-reference-type="code"]'),
      ).not.toBeInTheDocument(),
    );
    expect(onCodeReferencesChange).toHaveBeenLastCalledWith([], false);
  });

  it("添加选区保留已有草稿并聚焦输入框，相同请求只插入一次", async () => {
    const user = userEvent.setup();
    const send = vi.fn();
    const onCodeReferencesChange = vi.fn();
    const reference = {
      id: "selected-lines",
      path: "server/main.go",
      startLine: 2,
      endLine: 3,
      content: "selected source",
    };
    const view = (request?: ChatCodeReference) => (
      <ChatQueueProvider>
        <ComposerHarness
          send={send}
          codeReferenceRequest={request}
          onCodeReferencesChange={onCodeReferencesChange}
        />
      </ChatQueueProvider>
    );
    const { rerender } = render(view());
    const input = await screen.findByRole("textbox", { name: "message" });
    await user.type(input, "解释这段代码");
    expect(onCodeReferencesChange).not.toHaveBeenCalled();
    rerender(view(reference));
    await waitFor(() => {
      expect(input).toHaveTextContent("解释这段代码");
      expect(
        input.querySelectorAll('[data-chat-composer-reference-type="code"]'),
      ).toHaveLength(1);
      expect(input).toHaveFocus();
    });
    rerender(view({ ...reference }));
    expect(
      input.querySelectorAll('[data-chat-composer-reference-type="code"]'),
    ).toHaveLength(1);
    expect(onCodeReferencesChange).toHaveBeenLastCalledWith(
      [expect.objectContaining(reference)],
      false,
    );
    await user.type(input, "abcdef");
    expect(onCodeReferencesChange).toHaveBeenCalledTimes(1);
  });

  it("删除代码引用后发送不再携带已删除的引用", async () => {
    const user = userEvent.setup();
    const sendMessage = vi.fn<SendMessage>().mockResolvedValue({
      chat: { id: "chat-1" },
      execution: { id: "execution-1" },
    } as Awaited<ReturnType<SendMessage>>);
    render(
      <ChatQueueProvider>
        <CodeReferenceComposerHarness send={sendMessage} />
      </ChatQueueProvider>,
    );

    const input = await screen.findByRole("textbox", { name: "message" });
    expect(
      input.querySelector('[data-chat-composer-reference-type="code"]'),
    ).toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Backspace" });
    await user.type(input, "继续");
    await user.click(screen.getByRole("button", { name: "send" }));

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage.mock.calls[0]?.[3]?.codeReferences ?? []).toEqual([]);
  });

  it("shows the active execution conflict instead of the generic send failure", () => {
    render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness sendFailure={{ kind: "active-execution" }} />
      </ChatQueueProvider>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "当前对话仍有运行中的执行，请稍后重试。",
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent(
      "请检查项目目录和智能体状态",
    );
  });

  it("prefers backend error message over generic send failure copy", () => {
    render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness
          sendFailure={{
            kind: "rejected",
            message: "原生 Runtime 会话已失效，请新建会话后继续",
          }}
        />
      </ChatQueueProvider>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "原生 Runtime 会话已失效，请新建会话后继续",
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent(
      "请检查项目目录和智能体状态",
    );
  });

  it("keeps the composer outside the scrolling message viewport without a floating down arrow", () => {
    const { container } = render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness />
      </ChatQueueProvider>,
    );

    const viewport = container.querySelector<HTMLElement>(
      "[data-chat-scroll-viewport]",
    );
    const composer = container.querySelector<HTMLElement>(
      "[data-chat-composer]",
    );
    expect(viewport).toBeInTheDocument();
    expect(composer).toBeInTheDocument();
    expect(viewport).not.toContainElement(composer);
    expect(viewport?.parentElement?.nextElementSibling).toBe(composer);
    expect(composer).not.toHaveClass("sticky");
    expect(composer?.querySelector("[data-chat-composer-surface]")).toHaveClass(
      "rounded-2xl",
    );
    expect(
      composer?.querySelector("[data-chat-composer-surface]"),
    ).not.toHaveClass("shadow-md");
    const surface = composer?.querySelector("[data-chat-composer-surface]");
    const contextStrip = composer?.querySelector(
      "[data-chat-composer-context-strip]",
    );
    const contextRow = composer?.querySelector(
      "[data-chat-composer-context-row]",
    );
    expect(contextStrip).toBeInTheDocument();
    expect(surface).not.toContainElement(contextStrip as HTMLElement);
    expect(contextStrip).toContainElement(
      screen.getByTestId("composer-workspace-control"),
    );
    expect(contextStrip).toContainElement(
      screen.getByTestId("composer-permission-control"),
    );
    expect(contextRow).not.toBeInTheDocument();
    const runtimeControl = screen.getByTestId("composer-runtime-control");
    expect(surface).toContainElement(runtimeControl);
    const sendButton = screen.getByRole("button", { name: "发送消息" });
    expect(sendButton.parentElement).toContainElement(runtimeControl);
    expect(
      runtimeControl.compareDocumentPosition(sendButton) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "滚动到底部" }),
    ).not.toBeInTheDocument();
  });

  it("首条消息接纳后保持目录栏、权限位置和编辑器", async () => {
    const user = userEvent.setup();
    let acceptFirstMessage = () => {};
    const acceptance = new Promise<void>((resolve) => {
      acceptFirstMessage = resolve;
    });
    const send = vi.fn<SendMessage>(async () => {
      await acceptance;
      return {
        execution: { id: "first-execution", userMessageId: "first-message" },
      };
    });
    const { container } = render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness send={send} />
      </ChatQueueProvider>,
    );
    const input = screen.getByRole("textbox", { name: "输入消息" });
    const attachment = screen.getByRole("button", { name: "添加附件" });
    const permission = screen.getByTestId("composer-permission-control");
    const model = screen.getByTestId("composer-runtime-control");
    const strip = container.querySelector("[data-chat-composer-context-strip]");
    const inputBody = input.closest("[data-chat-composer-input-body]");
    expect(strip).toContainElement(permission);
    expect(inputBody).not.toHaveAttribute("data-composer-compact");

    await user.type(input, "第一条消息");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    expect(send).toHaveBeenCalledOnce();
    expect(strip).toBeVisible();
    expect(inputBody).not.toHaveAttribute("data-composer-compact");

    await act(async () => acceptFirstMessage());

    expect(strip).toContainElement(
      screen.getByTestId("composer-workspace-control"),
    );
    expect(strip).toContainElement(permission);
    expect(screen.getByRole("textbox", { name: "输入消息" })).toBe(input);
    expect(screen.getByRole("button", { name: "添加附件" })).toBe(attachment);
    expect(inputBody).not.toHaveAttribute("data-composer-compact");
    expect(screen.getByTestId("composer-runtime-control")).toBe(model);
  });

  it("旧待办链接直接恢复正常输入和发送，不显示失效提示", async () => {
    const user = userEvent.setup();
    const send = vi.fn<SendMessage>().mockResolvedValue({
      execution: { id: "execution-new" },
    });
    render(
      <MemoryRouter>
        <ChatQueueProvider>
          <ChatThreadLayoutHarness
            requestedInteractionId="expired"
            send={send}
          />
        </ChatQueueProvider>
      </MemoryRouter>,
    );
    expect(
      screen.queryByText("这项待办已处理或失效。"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "返回任务看板" }),
    ).not.toBeInTheDocument();
    const input = screen.getByRole("textbox", { name: "输入消息" });
    await user.type(input, "继续聊");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(send).toHaveBeenCalled());
  });

  it("提问在消息区显示一次，回答后保留只读历史和输入草稿", async () => {
    const user = userEvent.setup();
    const onResolveElicitation = vi.fn();
    const send = vi.fn<SendMessage>();
    const question = {
      elicitationId: "question-one",
      message: "交付到哪里？",
      mode: "form",
    };
    const requestedSchema = {
      type: "object",
      properties: {
        delivery: { type: "string", oneOf: [{ const: "file", title: "文件" }] },
      },
    };
    const view = (settled: boolean) => {
      const request = { ...question, requestedSchema };
      const history: ChatMessage = {
        id: question.elicitationId,
        role: "assistant",
        executionId: "execution-one",
        createdSequence: 3,
        question: settled
          ? { ...request, result: "accepted", answers: { delivery: "file" } }
          : request,
      };
      return (
        <OrdinaryConversationContext value={{}}>
          <ChatQueueProvider>
            <ChatThreadLayoutHarness
              messages={[
                {
                  id: "assistant-reply",
                  role: "assistant",
                  executionId: "execution-one",
                  createdSequence: 2,
                  status: settled ? "completed" : "running",
                  displayParts: [{ type: "text", text: "助手回复" }],
                },
                history,
              ]}
              pendingElicitations={settled ? [] : [request]}
              onResolveElicitation={onResolveElicitation}
              send={send}
            />
          </ChatQueueProvider>
        </OrdinaryConversationContext>
      );
    };
    const { container, rerender } = render(view(false));
    const viewport = container.querySelector("[data-chat-scroll-viewport]");
    const composer = container.querySelector("[data-chat-composer]");
    const expectAligned = () => {
      const replyRow = viewport?.querySelector(
        '[data-message-id="assistant-reply"]',
      );
      const questionCard = screen
        .getByText(question.message)
        .closest("[data-chat-elicitation-card]");
      const questionColumn = questionCard?.parentElement;
      expect(questionColumn).not.toHaveClass("col-start-2");
      for (const row of [replyRow, questionColumn?.parentElement]) {
        expect(row).toHaveClass("px-6");
        expect(row).not.toHaveClass("grid-cols-[32px_minmax(0,1fr)]");
      }
      expect(questionCard?.closest("[data-chat-message-column]")).toHaveClass(
        "pb-8",
      );
    };
    expect(screen.getByText(question.message)).toBeInTheDocument();
    expect(viewport).toContainElement(screen.getByText(question.message));
    expect(composer).not.toContainElement(screen.getByText(question.message));
    expectAligned();
    expect(
      screen
        .getByText("助手回复")
        .compareDocumentPosition(screen.getByText(question.message)) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const input = screen.getByRole("textbox", { name: "输入消息" });
    await user.type(input, "待发送的消息");
    await user.keyboard("{Enter}");
    expect(send).not.toHaveBeenCalled();
    expect(onResolveElicitation).not.toHaveBeenCalled();
    await user.click(screen.getByRole("option", { name: "文件" }));
    await user.click(screen.getByRole("button", { name: "继续" }));
    expect(onResolveElicitation).toHaveBeenCalledExactlyOnceWith(
      question.elicitationId,
      { delivery: "file" },
      false,
    );

    rerender(view(true));
    expect(viewport).toContainElement(screen.getByText(question.message));
    expect(viewport).toContainElement(screen.getByText("文件"));
    expect(screen.getByText(question.message).closest("details")).toBeNull();
    expect(screen.getByText("文件")).toBeVisible();
    expectAligned();
    expect(
      screen
        .getByText(question.message)
        .compareDocumentPosition(screen.getByText("助手回复")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "继续" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "输入消息" })).toBe(input);
    expect(input).toHaveTextContent("待发送的消息");
  });

  it("异步到达的待办深链滚动到对应提问", async () => {
    const scrollIntoView = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    const view = (pending: boolean) => (
      <MemoryRouter initialEntries={["/chat?request=target-question"]}>
        <ChatQueueProvider>
          <ChatThreadLayoutHarness
            requestedInteractionId="target-question"
            pendingElicitations={
              pending
                ? [
                    { elicitationId: "other-question", message: "另一个问题" },
                    {
                      elicitationId: "target-question",
                      message: "看板打开的问题",
                    },
                  ]
                : []
            }
          />
        </ChatQueueProvider>
      </MemoryRouter>
    );
    try {
      const { rerender } = render(view(false));
      rerender(view(true));
      const question = screen.getByText("看板打开的问题");
      const card = question.closest<HTMLElement>(
        "[data-chat-elicitation-card]",
      );
      const viewport = card?.closest("[data-chat-scroll-viewport]");
      if (!card || !viewport) throw new Error("missing targeted question card");
      expect(card.tagName).toBe("ARTICLE");
      const targets = viewport.querySelectorAll(
        '[data-chat-interaction-id="target-question"]',
      );
      expect(targets).toHaveLength(1);
      const target = targets.item(0);
      expect(target).toContainElement(card);
      expect(target).not.toContainElement(screen.getByText("另一个问题"));
      await waitFor(() => {
        expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({
          block: "start",
        });
        expect(scrollIntoView.mock.contexts).toEqual([target]);
      });
      expect(within(card).getByRole("button", { name: "继续" })).toBeDisabled();
    } finally {
      scrollIntoView.mockRestore();
    }
  });

  it("独立输入区也在输入表面外呈现当前提问", () => {
    const { container } = render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness
          presentation="composer"
          pendingElicitations={[
            { elicitationId: "workflow-question", message: "要调整哪个步骤？" },
          ]}
        />
      </ChatQueueProvider>,
    );
    const composer = container.querySelector("[data-chat-composer]");
    expect(screen.getByText("要调整哪个步骤？")).toBeVisible();
    expect(composer).not.toContainElement(screen.getByText("要调整哪个步骤？"));
    expect(screen.getByRole("textbox", { name: "输入消息" })).toBeVisible();
  });

  it("普通命令审批的原位卡片收到工具决定后收起，保留输入草稿", async () => {
    const user = userEvent.setup();
    const onResolveApproval = vi.fn();
    const view = (settled: boolean) => (
      <OrdinaryConversationContext value={{}}>
        <ChatQueueProvider>
          <ChatThreadLayoutHarness
            messages={[
              {
                id: "command-reply",
                executionId: "execution-1",
                role: "assistant",
                status: settled ? "completed" : "running",
                displayParts: [
                  {
                    type: "tool",
                    toolCallId: "call",
                    toolCategory: "command",
                    toolStatus: settled ? "completed" : "running",
                    toolApprovalResult: settled
                      ? {
                          result: "selected",
                          optionKind: "reject_once",
                          command: "pnpm test",
                        }
                      : undefined,
                  },
                ],
              },
            ]}
            pendingApprovals={
              settled
                ? []
                : [
                    {
                      approvalId: "approval",
                      toolCallId: "call",
                      title: "运行检查",
                      command: "pnpm test",
                      kind: "command",
                      options: [
                        { id: "allow", kind: "allow_once" },
                        { id: "deny", kind: "reject_once" },
                      ],
                    },
                  ]
            }
            onResolveApproval={onResolveApproval}
          />
        </ChatQueueProvider>
      </OrdinaryConversationContext>
    );
    const { container, rerender } = render(view(false));
    const card = container.querySelector(".ui-apc");
    expect(card).toHaveTextContent("pnpm test");
    const input = screen.getByRole("textbox", { name: "输入消息" });
    await user.type(input, "保留我的输入");
    await user.click(screen.getByRole("button", { name: "拒绝" }));
    expect(onResolveApproval).toHaveBeenCalledExactlyOnceWith(
      "approval",
      "deny",
    );
    rerender(view(true));
    expect(card).toHaveAttribute("data-status", "denied");
    expect(card?.querySelector(".ui-apc__resolved")).toHaveTextContent(
      "已拒绝",
    );
    expect(screen.queryByRole("button", { name: "拒绝" })).toBeNull();
    expect(container.querySelector("[data-approval-receipt]")).toBeNull();
    await waitFor(() => expect(card).not.toBeInTheDocument(), {
      timeout: 2500,
    });
    const receipts = container.querySelectorAll("[data-approval-receipt]");
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toHaveTextContent("pnpm test");
    expect(receipts[0]).toHaveTextContent("已拒绝");
    expect(input).toHaveTextContent("保留我的输入");
  });

  it("旧待办失效但有新审批时仍保留审批操作和上下文", () => {
    render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness
          activeExecutionId="execution-1"
          requestedInteractionId="expired"
          pendingApprovals={[
            {
              approvalId: "approval-1",
              toolCallId: "tool-1",
              title: "允许执行命令吗？",
              kind: "command",
              options: [
                {
                  id: "reject-once",
                  name: "Reject once",
                  kind: "reject_once",
                },
                {
                  id: "allow-once",
                  name: "Allow once",
                  kind: "allow_once",
                },
              ],
            },
          ]}
        />
      </ChatQueueProvider>,
    );

    expect(screen.getByText("允许执行命令吗？")).toBeInTheDocument();
    expect(
      screen.getByTestId("composer-workspace-control"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("composer-permission-control"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("composer-runtime-control")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "停止执行" }),
    ).not.toBeInTheDocument();
  });

  it("看板跳到非队首审批时仍允许先处理真正的队首", async () => {
    const user = userEvent.setup();
    const resolve = vi.fn();
    const approval = (id: string, title: string) => ({
      approvalId: id,
      toolCallId: id,
      title,
      options: [
        { id: "allow", name: "Allow once", kind: "allow_once" as const },
      ],
    });
    render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness
          requestedInteractionId="second"
          pendingApprovals={[
            approval("first", "先处理的审批"),
            approval("second", "看板选择的审批"),
          ]}
          onResolveApproval={resolve}
        />
      </ChatQueueProvider>,
    );
    expect(screen.getByText("先处理的审批")).toBeVisible();
    expect(screen.getByText(/看板选择的审批/)).toHaveAttribute(
      "role",
      "status",
    );
    await user.click(screen.getByRole("button", { name: /允许本次/ }));
    expect(resolve).toHaveBeenCalledExactlyOnceWith("first", "allow");
  });

  it("结果定位遇到历史分页错误时只请求一次，并提供重试", async () => {
    const load = vi.fn(async () => {
      throw new Error("history unavailable");
    });
    render(
      <MemoryRouter initialEntries={["/chat?message=older"]}>
        <ChatQueueProvider>
          <ChatThreadLayoutHarness
            readingChatId={"a".repeat(32)}
            onLoadEarlier={load}
            messages={[
              { id: "latest", role: "assistant", content: "最近正文" },
            ]}
          />
        </ChatQueueProvider>
      </MemoryRouter>,
    );
    await screen.findByText("定位结果失败。");
    expect(load).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "继续定位" }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  });

  it("流式正文在定稿前不提交阅读边界，改判为旁白后只观察正式答复", async () => {
    const observed = new Set<Element>();
    const original = globalThis.IntersectionObserver;
    class Intersection {
      observe(node: Element) {
        observed.add(node);
      }
      unobserve(node: Element) {
        observed.delete(node);
      }
      disconnect() {
        observed.clear();
      }
    }
    vi.stubGlobal("IntersectionObserver", Intersection);
    const page = (status: "running" | "completed", commentary = false) => (
      <MemoryRouter>
        <OrdinaryConversationContext value={{}}>
          <ChatQueueProvider>
            <ChatThreadLayoutHarness
              readingChatId={"a".repeat(32)}
              messages={[
                {
                  id: "reply",
                  role: "assistant",
                  status,
                  readable: !commentary,
                  createdSequence: 132,
                  displayParts: [
                    {
                      id: "part",
                      type: commentary ? "process_commentary" : "text",
                      text: status === "completed" ? "正式答复" : "先查询一下",
                    },
                  ],
                },
              ]}
            />
          </ChatQueueProvider>
        </OrdinaryConversationContext>
      </MemoryRouter>
    );
    const view = render(page("running"));
    try {
      expect(screen.getByText("先查询一下")).toBeVisible();
      expect(
        view.container.querySelector(
          "[data-chat-readable-sequence] [data-chat-readable-body]",
        ),
      ).toBeNull();
      view.rerender(page("running", true));
      expect(
        view.container.querySelector(
          "[data-chat-readable-sequence] [data-chat-readable-body]",
        ),
      ).toBeNull();
      view.rerender(page("completed"));
      const body = screen
        .getByText("正式答复")
        .closest("[data-chat-readable-body]");
      expect(body).not.toBeNull();
      await waitFor(() => expect(observed).toContain(body));
    } finally {
      view.unmount();
      vi.stubGlobal("IntersectionObserver", original);
    }
  });

  it.each(["定位后不恢复吸底", "切回后先重定位"])("%s", async (scenario) => {
    let finishHistory = () => {};
    const history = new Promise<void>((resolve) => {
      finishHistory = resolve;
    });
    const height = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(200);
    const scroll = vi.mocked(HTMLElement.prototype.scrollTo);
    const jump = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    const observe = vi.fn();
    class Intersection {
      observe = observe;
      unobserve() {}
      disconnect() {}
    }
    const originalIntersection = globalThis.IntersectionObserver;
    vi.stubGlobal("IntersectionObserver", Intersection);
    scroll.mockClear();
    const message = (
      id: string,
      sequence: number,
      text: string,
    ): ChatMessage => ({
      id,
      role: "assistant",
      readable: true,
      createdSequence: sequence,
      status: "completed",
      displayParts: [{ id: `text:${id}`, type: "text", text }],
    });
    const newest = message("latest", 5, "最新正文");
    const older = message("older", 2, "原结果");
    const content = (loaded: boolean, active = true) => (
      <MemoryRouter initialEntries={["/chat?message=older"]}>
        <ChatQueueProvider>
          <ChatThreadLayoutHarness
            active={active}
            readingChatId={"a".repeat(32)}
            onLoadEarlier={() => history}
            messages={loaded ? [older, newest] : [newest]}
          />
        </ChatQueueProvider>
      </MemoryRouter>
    );
    const view = render(content(false));
    try {
      await screen.findByText("正在定位原结果…");
      const viewport = view.container.querySelector<HTMLDivElement>(
        "[data-chat-scroll-viewport]",
      );
      if (!viewport) throw new Error("missing chat viewport");
      Object.defineProperty(viewport, "scrollHeight", { value: 600 });
      jump.mockImplementation(() => {
        viewport.scrollTop = 390;
      });
      const newBody = viewport?.querySelector("[data-chat-readable-body]");
      expect(newBody).not.toBeNull();
      expect(scroll.mock.contexts).not.toContain(viewport);
      expect(observe).not.toHaveBeenCalledWith(newBody);
      view.rerender(content(true));
      finishHistory();
      const target = viewport?.querySelector('[data-message-id="older"]');
      await waitFor(() => expect(jump.mock.contexts).toContain(target));
      await waitFor(() =>
        expect(observe).toHaveBeenCalledWith(
          target?.querySelector("[data-chat-readable-body]"),
        ),
      );
      expect(scroll.mock.contexts).not.toContain(viewport);
      if (scenario === "定位后不恢复吸底") {
        // scrollIntoView 的事件可能在聊天滚动监听重新装配后才到达。
        fireEvent.scroll(viewport);
        view.rerender(content(true));
        await act(async () => {
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          );
        });
        expect(scroll.mock.contexts).not.toContain(viewport);
      } else {
        view.rerender(content(false, false));
        observe.mockClear();
        view.rerender(content(false));
        const body = viewport.querySelector("[data-chat-readable-body]");
        expect(body).not.toBeNull();
        expect(observe).not.toHaveBeenCalledWith(body);
      }
    } finally {
      view.unmount();
      finishHistory();
      height.mockRestore();
      jump.mockRestore();
      vi.stubGlobal("IntersectionObserver", originalIntersection);
    }
  });

  it.each([false, true])(
    "审批结束后保留优化输入的当前文档，不重放初始建议（已发送=%s）",
    async (submitted) => {
      const send = vi.fn<SendMessage>().mockResolvedValue({
        execution: { id: "optimization-execution", status: "completed" },
      });
      const content = (pending: boolean) => (
        <ChatQueueProvider>
          <ChatThreadLayoutHarness
            composerDraft="请优化这次工作流运行"
            send={send}
            pendingApprovals={
              pending
                ? [
                    {
                      approvalId: "optimization-approval",
                      title: "允许读取运行记录",
                      kind: "read",
                      options: [
                        {
                          id: "allow-once",
                          name: "Allow once",
                          kind: "allow_once",
                        },
                      ],
                    },
                  ]
                : []
            }
          />
        </ChatQueueProvider>
      );
      const { rerender } = render(content(false));
      const user = userEvent.setup();
      const input = await screen.findByRole("textbox", { name: "输入消息" });
      await waitFor(() =>
        expect(input).toHaveTextContent("请优化这次工作流运行"),
      );
      if (submitted) {
        await user.click(input);
        await user.keyboard("{Enter}");
        await waitFor(() => expect(send).toHaveBeenCalledOnce());
        await waitFor(() => expect(input).toHaveTextContent(/^$/));
      } else {
        await user.clear(input);
        await user.type(input, "只调整失败后的提示 /");
        expect(await screen.findByRole("listbox")).toBeInTheDocument();
      }
      rerender(content(true));
      expect(await screen.findByText("允许读取运行记录")).toBeInTheDocument();
      expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("textbox", { name: "输入消息" }),
      ).not.toBeInTheDocument();
      rerender(content(false));
      const restored = await screen.findByRole("textbox", { name: "输入消息" });
      if (submitted) expect(restored).toHaveTextContent(/^$/);
      else expect(restored).toHaveTextContent("只调整失败后的提示 /");
    },
  );

  it("多个未决审批显示到达序号而不是写死 1/N", () => {
    const { rerender } = render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness
          activeExecutionId="execution-1"
          pendingApprovals={[
            {
              approvalId: "approval-1",
              toolCallId: "tool-1",
              title: "第一项审批",
              kind: "command",
              options: [
                {
                  id: "reject-once",
                  name: "Reject once",
                  kind: "reject_once",
                },
                {
                  id: "allow-once",
                  name: "Allow once",
                  kind: "allow_once",
                },
              ],
            },
            {
              approvalId: "approval-2",
              toolCallId: "tool-2",
              title: "第二项审批",
              kind: "edit",
              options: [
                {
                  id: "reject-once",
                  name: "Reject once",
                  kind: "reject_once",
                },
                {
                  id: "allow-once",
                  name: "Allow once",
                  kind: "allow_once",
                },
              ],
            },
          ]}
        />
      </ChatQueueProvider>,
    );

    expect(screen.getByText("等待审批 · 1 / 2")).toBeInTheDocument();

    rerender(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness
          activeExecutionId="execution-1"
          pendingApprovals={[
            {
              approvalId: "approval-2",
              toolCallId: "tool-2",
              title: "第二项审批",
              kind: "edit",
              options: [
                {
                  id: "reject-once",
                  name: "Reject once",
                  kind: "reject_once",
                },
                {
                  id: "allow-once",
                  name: "Allow once",
                  kind: "allow_once",
                },
              ],
            },
          ]}
        />
      </ChatQueueProvider>,
    );

    expect(screen.getByText("等待审批 · 2 / 2")).toBeInTheDocument();
    expect(screen.getByText("第二项审批")).toBeInTheDocument();
  });

  it("长文本输入时输入框内部滚动，而不是溢出输入区", () => {
    render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness />
      </ChatQueueProvider>,
    );

    const input = document.querySelector<HTMLElement>(
      "[data-chat-composer-input]",
    );
    const surface = document.querySelector<HTMLElement>(
      "[data-chat-composer-surface]",
    );
    expect(input).toBeInTheDocument();
    expect(surface).toBeInTheDocument();
    expect(input).toHaveClass("max-h-40", "overflow-y-auto");
    expect(surface).toHaveClass("overflow-hidden");
  });

  it("空输入框通过占位样式展示功能提示", () => {
    render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness />
      </ChatQueueProvider>,
    );

    const input = document.querySelector<HTMLElement>(
      "[data-chat-composer-input]",
    );
    expect(input?.querySelector(".is-editor-empty")).toHaveAttribute(
      "data-placeholder",
      "输入消息…（@ 引用文件，/ 调用 Skill，# 使用 MCP；Enter 发送）",
    );
    expect(themeStyles).toMatch(
      /\[data-chat-composer-input\] p\.is-editor-empty:first-child::before\s*\{[^}]*content:\s*attr\(data-placeholder\)/s,
    );
  });

  it("输入框不再显示终端入口或预留底部工具行", () => {
    const { container } = render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness />
      </ChatQueueProvider>,
    );

    expect(
      screen.queryByRole("button", { name: "打开终端" }),
    ).not.toBeInTheDocument();
    expect(
      container.querySelector("[data-chat-composer-context-row]"),
    ).not.toBeInTheDocument();
  });

  it("允许从用户消息复制完整的多行命令", async () => {
    const user = userEvent.setup();
    const command = "bundle exec ruby script.rb --dry-run\necho finished";
    render(
      <ChatQueueProvider>
        <ChatThreadHistoryHarness
          messages={[{ id: "user-command", role: "user", content: command }]}
        />
      </ChatQueueProvider>,
    );

    const copyButton = await screen.findByRole("button", { name: "复制" });
    expect(copyButton.closest("[data-message-id]")).toHaveAttribute(
      "data-message-id",
      "user-command",
    );

    await user.click(copyButton);

    await expect(navigator.clipboard.readText()).resolves.toBe(command);
  });

  it("用户消息不展示名称、头像和时间，并使用主题灰色气泡", async () => {
    const { container } = render(
      <ChatQueueProvider>
        <ChatThreadHistoryHarness
          messages={[
            {
              id: "user-layout",
              role: "user",
              content: "问题",
              createdAt: Date.UTC(2026, 7, 9, 12, 0),
            },
            {
              id: "assistant-layout",
              role: "assistant",
              content: "回复",
              displayParts: [{ type: "text", text: "回复" }],
              createdAt: Date.UTC(2026, 7, 9, 12, 1),
            },
          ]}
        />
      </ChatQueueProvider>,
    );

    expect(
      await screen.findByText("回复", {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.queryByText("我")).not.toBeInTheDocument();
    expect(container.querySelector('img[src="/bot-logo.png"]')).toBeNull();
    const userMessage = container.querySelector(
      '[data-message-id="user-layout"]',
    );
    const assistantMessage = container.querySelector(
      '[data-message-id="assistant-layout"]',
    );
    expect(userMessage).not.toBeNull();
    expect(
      userMessage?.querySelector("[data-companion-avatar], img, time"),
    ).toBeNull();
    expect(
      assistantMessage?.querySelector(
        "[data-companion-avatar], [data-chat-message-card]",
      ),
    ).toBeNull();
    expect(
      assistantMessage?.querySelector(".ui-ansc__answer"),
    ).toHaveTextContent("回复");
    expect(screen.queryByText("测试伙伴")).not.toBeInTheDocument();
    const timestamps = container.querySelectorAll("time");
    expect(timestamps).toHaveLength(1);
    expect(assistantMessage).toContainElement(timestamps.item(0));
    expect(timestamps[0]?.closest("footer")).not.toBeNull();
    const userMarkdown = container.querySelector('[data-chat-markdown="user"]');
    expect(userMarkdown?.closest(".bg-user-message-background")).not.toBeNull();
    expect(userMarkdown?.closest(".bg-primary")).toBeNull();
  });

  it("长对话可从轮次导航预览并跳转到指定用户消息", async () => {
    const messages: ChatMessage[] = [
      { id: "user-1", role: "user", content: "第一个问题" },
      {
        id: "assistant-1",
        role: "assistant",
        content: "第一个回答",
        displayParts: [{ type: "text", text: "第一个回答" }],
      },
      { id: "user-2", role: "user", content: "第二个问题的完整内容" },
      {
        id: "assistant-2",
        role: "assistant",
        content: "第二个回答的摘要内容",
        displayParts: [{ type: "text", text: "第二个回答的摘要内容" }],
      },
      { id: "user-3", role: "user", content: "第三个问题" },
      {
        id: "assistant-3",
        role: "assistant",
        content: "第三个回答",
        displayParts: [{ type: "text", text: "第三个回答" }],
      },
    ];
    const { container } = render(
      <ChatQueueProvider>
        <ChatThreadHistoryHarness messages={messages} />
      </ChatQueueProvider>,
    );
    const viewport = container.querySelector<HTMLElement>(
      "[data-chat-scroll-viewport]",
    );
    expect(viewport).not.toBeNull();
    if (!viewport) throw new Error("缺少对话滚动容器");
    Object.defineProperties(viewport, {
      clientHeight: { configurable: true, value: 400 },
      scrollHeight: { configurable: true, value: 1_200 },
    });
    ResizeObserverStub.deliver(viewport);

    const turnNavigator = await screen.findByRole("slider", {
      name: "对话轮次导航",
    });
    expect(turnNavigator).toHaveAttribute("aria-valuemax", "3");
    const navigatorPositioner = turnNavigator.parentElement?.parentElement;
    expect(navigatorPositioner).toHaveClass("left-2");
    expect(navigatorPositioner).not.toHaveClass("max-w-3xl");
    expect(turnNavigator).toHaveClass("max-h-80", "overflow-y-auto");
    expect(
      turnNavigator.querySelectorAll("[data-chat-turn-marker]"),
    ).toHaveLength(3);
    expect(turnNavigator.querySelector("[data-chat-turn-marker]")).toHaveClass(
      "h-3",
    );
    vi.spyOn(turnNavigator, "getBoundingClientRect").mockReturnValue({
      bottom: 36,
      height: 36,
      left: 0,
      right: 32,
      top: 0,
      width: 32,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    fireEvent.mouseMove(turnNavigator, { clientY: 18 });
    const turnPreview = screen.getByRole("tooltip");
    expect(
      within(turnPreview).getByText("第二个问题的完整内容"),
    ).toBeInTheDocument();
    expect(
      within(turnPreview).getByText("第二个回答的摘要内容"),
    ).toBeInTheDocument();

    const targetMessage = container.querySelector<HTMLElement>(
      '[data-message-id="user-2"]',
    );
    expect(targetMessage).not.toBeNull();
    if (!targetMessage) throw new Error("缺少目标用户消息");
    targetMessage.scrollIntoView = vi.fn();
    fireEvent.click(turnNavigator, { clientY: 18 });
    expect(targetMessage.scrollIntoView).toHaveBeenCalledWith({
      behavior: "smooth",
      block: "start",
    });
  });

  it("超长对话的全部轮次标记保留在可滚动导航组件中", async () => {
    const messages: ChatMessage[] = Array.from({ length: 40 }, (_, index) => ({
      id: `user-${index + 1}`,
      role: "user",
      content: `第 ${index + 1} 个问题`,
    }));
    const { container } = render(
      <ChatQueueProvider>
        <ChatThreadHistoryHarness messages={messages} />
      </ChatQueueProvider>,
    );
    const viewport = container.querySelector<HTMLElement>(
      "[data-chat-scroll-viewport]",
    );
    if (!viewport) throw new Error("缺少对话滚动容器");
    Object.defineProperties(viewport, {
      clientHeight: { configurable: true, value: 400 },
      scrollHeight: { configurable: true, value: 4_000 },
    });
    ResizeObserverStub.deliver(viewport);

    const turnNavigator = await screen.findByRole("slider", {
      name: "对话轮次导航",
    });
    expect(turnNavigator).toHaveAttribute("aria-valuemax", "40");
    expect(turnNavigator).toHaveClass("max-h-80", "overflow-y-auto");
    expect(
      turnNavigator.querySelectorAll("[data-chat-turn-marker]"),
    ).toHaveLength(40);

    const scan = vi.spyOn(viewport, "querySelectorAll");
    const nextFrame = () =>
      act(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          ),
      );
    for (let index = 0; index < 3; index += 1) {
      fireEvent.scroll(viewport);
      await nextFrame();
    }
    const scans = () =>
      scan.mock.calls.filter(([selector]) => selector === "[data-message-id]");
    expect(scans()).toHaveLength(0);

    const row = viewport.querySelector('[data-message-id="user-1"]');
    if (!row) throw new Error("缺少首条用户消息");
    row.setAttribute("data-message-id", "replaced-user-1");
    await act(async () => {
      await Promise.resolve();
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
    });
    expect(scans()).toHaveLength(1);
  });

  it("keeps ordinary keystrokes local while updating the saved draft", async () => {
    const user = userEvent.setup();
    const onPluginSelectionChange = vi.fn();
    const onSkillSelectionChange = vi.fn();
    const onConnectorSelectionChange = vi.fn();
    const onCodeReferencesChange = vi.fn();
    const onContextReferencesChange = vi.fn();
    const onMemberMentionChange = vi.fn();
    const onSelectionChange = vi.fn();
    const saveDraft = vi.fn();
    render(
      <ChatQueueProvider>
        <ComposerHarness send={vi.fn()}>
          <ChatComposerInput
            placeholder="输入消息"
            ariaLabel="message"
            onPluginSelectionChange={onPluginSelectionChange}
            onSkillSelectionChange={onSkillSelectionChange}
            onConnectorSelectionChange={onConnectorSelectionChange}
            onCodeReferencesChange={onCodeReferencesChange}
            onContextReferencesChange={onContextReferencesChange}
            onMemberMentionChange={onMemberMentionChange}
            workflowPicker={{
              onSelectionChange,
              saveDraft,
              preserveTextDraft: true,
            }}
          />
        </ComposerHarness>
      </ChatQueueProvider>,
    );
    const input = await screen.findByRole("textbox", { name: "message" });
    await user.type(input, "abcdef");
    expect(input).toHaveValue("abcdef");
    expect(saveDraft).toHaveBeenLastCalledWith({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "abcdef" }] },
      ],
    });
    expect(onPluginSelectionChange).not.toHaveBeenCalled();
    expect(onSkillSelectionChange).not.toHaveBeenCalled();
    expect(onConnectorSelectionChange).not.toHaveBeenCalled();
    expect(onCodeReferencesChange).not.toHaveBeenCalled();
    expect(onContextReferencesChange).not.toHaveBeenCalled();
    expect(onMemberMentionChange).not.toHaveBeenCalled();
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it("keeps typed text and enables sending", async () => {
    const user = userEvent.setup();
    const sendMessage = vi.fn<SendMessage>().mockResolvedValue({
      chat: { id: "chat-1" },
      execution: {
        id: "execution-1",
        userMessageId: "user-1",
        status: "pending",
      },
    });
    render(
      <ChatQueueProvider>
        <ComposerHarness send={sendMessage} />
      </ChatQueueProvider>,
    );

    const input = screen.getByRole("textbox", { name: "message" });
    const sendButton = screen.getByRole("button", { name: "send" });

    await user.type(input, "第二轮：只回复收到");

    expect(input).toHaveValue("第二轮：只回复收到");
    expect(sendButton).toBeEnabled();

    await user.click(sendButton);

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(screen.getByText("第二轮：只回复收到")).toBeInTheDocument();
    expect(sendMessage).toHaveBeenCalledWith(
      "第二轮：只回复收到",
      "chat-1",
      [],
      expect.objectContaining({
        runtimeId: "codex",
        model: "gpt-5",
        reasoning: "high",
        permissionLevel: "auto",
      }),
    );
  });

  it("keeps composer controls stable during English typing and Chinese composition while a reply streams", async () => {
    const user = userEvent.setup();
    const send = vi.fn<SendMessage>();
    const renderContext = vi.fn(() => <span>工作范围</span>);
    const running: ChatMessage = {
      id: "composer-live",
      executionId: "execution-1",
      role: "assistant",
      status: "running",
      revision: 1,
      displayParts: [{ type: "text", text: "正在处理" }],
    };
    render(
      <ChatQueueProvider>
        <ChatThreadLayoutHarness
          send={send}
          messages={[running]}
          activeExecutionId="execution-1"
          composerLayout="tall"
          renderComposerContextStrip={renderContext}
        />
      </ChatQueueProvider>,
    );
    await screen.findByText("正在处理", {}, { timeout: 5000 });
    expect(screen.getByText("工作范围")).toBeVisible();
    const input = screen.getByRole("textbox", { name: "输入消息" });
    await user.type(input, "a");
    expect(screen.getByRole("button", { name: "引导当前任务" })).toBeEnabled();
    renderContext.mockClear();
    await user.type(input, "bcdef你好");
    fireEvent.compositionStart(input);
    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, {
      key: "Enter",
      code: "Enter",
      isComposing: false,
    });
    expect(input).toHaveValue("abcdef你好");
    expect(send).not.toHaveBeenCalled();
    expect(renderContext).not.toHaveBeenCalled();

    act(() => {
      chatSubscription.onEvent?.({
        type: "runtime.event",
        transient: true,
        message: {
          ...running,
          revision: 2,
          displayParts: [{ type: "text", text: "继续处理原消息" }],
        },
      });
    });
    await screen.findByText("继续处理原消息", {}, { timeout: 5000 });
    expect(input).toHaveValue("abcdef你好");
    expect(screen.getByRole("button", { name: "引导当前任务" })).toBeEnabled();
  });

  it("does not send when Enter confirms an IME composition", () => {
    const sendMessage = vi.fn<SendMessage>();
    render(
      <ChatQueueProvider>
        <ComposerHarness send={sendMessage} />
      </ChatQueueProvider>,
    );

    const input = screen.getByRole("textbox", { name: "message" });
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "你好" } });
    fireEvent.compositionEnd(input);
    const accepted = fireEvent.keyDown(input, {
      key: "Enter",
      code: "Enter",
      isComposing: false,
    });

    expect(sendMessage).not.toHaveBeenCalled();
    expect(input).toHaveValue("你好");
    expect(accepted).toBe(false);
  });

  it("keeps Shift+Enter as a newline and sends with a regular Enter", async () => {
    const user = userEvent.setup();
    const sendMessage = vi.fn<SendMessage>().mockResolvedValue({
      chat: { id: "chat-1" },
      execution: {
        id: "execution-1",
        userMessageId: "user-1",
        status: "pending",
      },
    });
    render(
      <ChatQueueProvider>
        <ComposerHarness send={sendMessage} />
      </ChatQueueProvider>,
    );

    const input = screen.getByRole("textbox", { name: "message" });
    await user.type(input, "第一行");
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    await user.type(input, "第二行");
    expect(sendMessage).not.toHaveBeenCalled();
    expect(input).toHaveValue("第一行\n第二行");

    await user.keyboard("{Enter}");
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage).toHaveBeenCalledWith(
      "第一行\n第二行",
      "chat-1",
      [],
      expect.objectContaining({
        runtimeId: "codex",
        model: "gpt-5",
        reasoning: "high",
        permissionLevel: "auto",
      }),
    );
  });

  it("replaces the assistant-ui message repository when switching chats", async () => {
    const { rerender } = render(
      <ChatQueueProvider>
        <KeyedHistoryHarness
          chatId="chat-1"
          messages={[{ id: "user-1", role: "user", content: "第一段历史" }]}
        />
      </ChatQueueProvider>,
    );
    expect(screen.getByText("第一段历史")).toBeInTheDocument();

    rerender(
      <ChatQueueProvider>
        <HistoryHarness
          chatId="chat-2"
          messages={[{ id: "user-2", role: "user", content: "第二段历史" }]}
        />
      </ChatQueueProvider>,
    );

    await waitFor(() =>
      expect(screen.getByText("第二段历史")).toBeInTheDocument(),
    );
    expect(screen.queryByText("第一段历史")).not.toBeInTheDocument();
  });

  it("shows history when the selected chat finishes loading", async () => {
    const { rerender } = render(
      <ChatQueueProvider>
        <HistoryHarness chatId="chat-2" messages={[]} historyReady={false} />
      </ChatQueueProvider>,
    );
    expect(screen.queryByText("第二段历史")).not.toBeInTheDocument();

    rerender(
      <ChatQueueProvider>
        <HistoryHarness
          chatId="chat-2"
          messages={[{ id: "user-2", role: "user", content: "第二段历史" }]}
        />
      </ChatQueueProvider>,
    );

    expect(await screen.findByText("第二段历史")).toBeInTheDocument();
  });

  it("replaces a partial assistant snapshot with the complete authoritative message", async () => {
    const partial: ChatMessage = {
      id: "assistant-1",
      role: "assistant",
      content: "你好！很高",
      status: "completed",
      revision: 6,
      displayParts: [
        { id: "assistant-1:part:5", type: "text", text: "你好！很高" },
      ],
    };
    const complete: ChatMessage = {
      ...partial,
      content: "你好！很高兴见到你。有什么我可以帮你处理的吗？",
      status: "completed",
      revision: 7,
      displayParts: [
        {
          id: "assistant-1:part:5",
          type: "text",
          text: "你好！很高兴见到你。有什么我可以帮你处理的吗？",
        },
      ],
    };
    const { rerender } = render(
      <ChatQueueProvider>
        <HistoryHarness chatId="chat-1" messages={[partial]} />
      </ChatQueueProvider>,
    );
    expect(screen.getByText("你好！很高")).toBeInTheDocument();

    rerender(
      <ChatQueueProvider>
        <HistoryHarness chatId="chat-1" messages={[complete]} />
      </ChatQueueProvider>,
    );

    expect(
      await screen.findByText("你好！很高兴见到你。有什么我可以帮你处理的吗？"),
    ).toBeInTheDocument();
    expect(screen.queryByText("你好！很高")).not.toBeInTheDocument();
  });

  it("updates the visible chat message when a completed snapshot grows", async () => {
    const partial: ChatMessage = {
      id: "assistant-visible",
      role: "assistant",
      content: "你好！很高",
      status: "completed",
      revision: 6,
      displayParts: [
        { id: "assistant-visible:part:5", type: "text", text: "你好！很高" },
      ],
    };
    const complete: ChatMessage = {
      ...partial,
      content: "你好！很高兴见到你。有什么我可以帮你处理的吗？",
      revision: 7,
      displayParts: [
        {
          id: "assistant-visible:part:5",
          type: "text",
          text: "你好！很高兴见到你。有什么我可以帮你处理的吗？",
        },
      ],
    };
    const { rerender } = render(
      <ChatQueueProvider>
        <ChatThreadHistoryHarness messages={[partial]} />
      </ChatQueueProvider>,
    );
    expect(await screen.findByText("你好！很高")).toBeInTheDocument();

    rerender(
      <ChatQueueProvider>
        <ChatThreadHistoryHarness messages={[complete]} />
      </ChatQueueProvider>,
    );

    expect(
      await screen.findByText("你好！很高兴见到你。有什么我可以帮你处理的吗？"),
    ).toBeInTheDocument();
  });

  it("drains the complete answer after a running snapshot reaches terminal", async () => {
    const running: ChatMessage = {
      id: "assistant-streaming-terminal",
      role: "assistant",
      executionId: "execution-1",
      content: "你好！很高",
      status: "running",
      revision: 6,
      displayParts: [
        {
          id: "assistant-streaming-terminal:part:1",
          type: "text",
          text: "你好！很高",
        },
      ],
    };
    const completed: ChatMessage = {
      ...running,
      content: "你好！很高兴见到你。有什么我可以帮你处理的吗？",
      status: "completed",
      revision: 7,
      runMetrics: { durationMs: 14_800 },
      displayParts: [
        {
          id: "assistant-streaming-terminal:part:1",
          type: "text",
          text: "你好！很高兴见到你。有什么我可以帮你处理的吗？",
        },
      ],
    };
    const { container, rerender } = render(
      <TooltipProvider delayDuration={0}>
        <ChatQueueProvider>
          <ChatThreadHistoryHarness messages={[running]} />
        </ChatQueueProvider>
      </TooltipProvider>,
    );

    await screen.findByText("你好！很高");
    rerender(
      <TooltipProvider delayDuration={0}>
        <ChatQueueProvider>
          <ChatThreadHistoryHarness messages={[completed]} />
        </ChatQueueProvider>
      </TooltipProvider>,
    );

    await screen.findByText("14.8s");
    expect(
      container.querySelector('[data-chat-markdown="assistant"]'),
    ).toHaveTextContent("你好！很高兴见到你。有什么我可以帮你处理的吗？");
  });

  it("renders consecutive SSE snapshots before the execution reaches terminal", async () => {
    const running: ChatMessage = {
      id: "execution-streaming",
      role: "assistant",
      executionId: "execution-1",
      content: "",
      status: "running",
      revision: 1,
      displayParts: [],
    };
    render(
      <TooltipProvider delayDuration={0}>
        <ChatQueueProvider>
          <ChatThreadHistoryHarness messages={[running]} />
        </ChatQueueProvider>
      </TooltipProvider>,
    );
    await waitFor(() => expect(chatSubscription.onEvent).toBeDefined());

    act(() => {
      chatSubscription.onEvent?.({
        transient: true,
        type: "runtime.event",
        message: {
          ...running,
          revision: 2,
          displayParts: [{ type: "text", text: "第一段" }],
        },
      });
    });
    // 完整渲染包含流式平滑和延迟 Markdown；仍在执行终态到达前断言两次快照。
    expect(
      await screen.findByText("第一段", {}, { timeout: 5000 }),
    ).toBeInTheDocument();

    act(() => {
      chatSubscription.onEvent?.({
        transient: true,
        type: "runtime.event",
        message: {
          ...running,
          revision: 3,
          displayParts: [{ type: "text", text: "第一段，第二段" }],
        },
      });
    });
    expect(
      await screen.findByText("第一段，第二段", {}, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it("StrictMode 下历史晚于就绪标志到达时无需 SSE 状态更新即可显示", async () => {
    const view = (messages: ChatMessage[]) => (
      <StrictMode>
        <ChatQueueProvider>
          <ChatThreadHistoryHarness
            chatId="late-team-history"
            messages={messages}
          />
        </ChatQueueProvider>
      </StrictMode>
    );
    const { rerender } = render(view([]));
    rerender(
      view([{ id: "late-history", role: "user", content: "不等待连接的历史" }]),
    );
    expect(await screen.findByText("不等待连接的历史")).toBeVisible();
  });

  it("shows history when messages arrive after a ready chat switch", async () => {
    const { rerender } = render(
      <ChatQueueProvider>
        <HistoryHarness
          chatId="chat-1"
          messages={[{ id: "user-1", role: "user", content: "第一段历史" }]}
        />
      </ChatQueueProvider>,
    );
    expect(screen.getByText("第一段历史")).toBeInTheDocument();

    rerender(
      <ChatQueueProvider>
        <KeyedHistoryHarness chatId="chat-2" messages={[]} />
      </ChatQueueProvider>,
    );
    expect(screen.queryByText("第一段历史")).not.toBeInTheDocument();

    rerender(
      <ChatQueueProvider>
        <KeyedHistoryHarness
          chatId="chat-2"
          messages={[{ id: "user-2", role: "user", content: "第二段历史" }]}
        />
      </ChatQueueProvider>,
    );

    expect(await screen.findByText("第二段历史")).toBeInTheDocument();
  });

  it("切回仍在运行的已就绪对话时立即恢复执行过程", async () => {
    const runningMessage: ChatMessage = {
      id: "assistant-running",
      role: "assistant",
      executionId: "execution-1",
      content: "",
      status: "running",
      revision: 3,
      displayParts: [
        {
          id: "assistant-running:part:1",
          type: "process_commentary",
          text: "正在检查切换前的执行过程",
        },
      ],
    };
    const { rerender } = render(
      <StrictMode>
        <ChatQueueProvider>
          <ChatThreadHistoryHarness
            chatId="chat-1"
            messages={[runningMessage]}
          />
        </ChatQueueProvider>
      </StrictMode>,
    );
    expect(
      await screen.findByText("正在检查切换前的执行过程"),
    ).toBeInTheDocument();

    rerender(
      <StrictMode>
        <ChatQueueProvider>
          <ChatThreadHistoryHarness
            chatId="chat-2"
            messages={[{ id: "user-2", role: "user", content: "第二段历史" }]}
          />
        </ChatQueueProvider>
      </StrictMode>,
    );
    await act(async () => {
      await Promise.resolve();
    });

    rerender(
      <StrictMode>
        <ChatQueueProvider>
          <ChatThreadHistoryHarness
            chatId="chat-2"
            messages={[
              { id: "user-2", role: "user", content: "第二段历史" },
              { id: "user-3", role: "user", content: "触发会话刷新" },
            ]}
          />
        </ChatQueueProvider>
      </StrictMode>,
    );
    expect(await screen.findByText("第二段历史")).toBeInTheDocument();
    expect(
      screen.queryByText("正在检查切换前的执行过程"),
    ).not.toBeInTheDocument();

    rerender(
      <StrictMode>
        <ChatQueueProvider>
          <ChatThreadHistoryHarness
            chatId="chat-1"
            messages={[runningMessage]}
          />
        </ChatQueueProvider>
      </StrictMode>,
    );

    expect(
      await screen.findByText("正在检查切换前的执行过程"),
    ).toBeInTheDocument();
  });

  it("restores composer text after an explicit backend rejection", async () => {
    const user = userEvent.setup();
    const sendMessage = vi
      .fn<SendMessage>()
      .mockRejectedValue(
        new ApiError("当前对话已有运行中的执行", "ChatHasActiveExecution", 409),
      );
    render(
      <ChatQueueProvider>
        <ComposerHarness send={sendMessage} />
      </ChatQueueProvider>,
    );
    const input = screen.getByRole("textbox", { name: "message" });
    await user.type(input, "保留这段输入");
    await user.click(screen.getByRole("button", { name: "send" }));

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(input).toHaveValue("保留这段输入"));
  });

  it("restores the accepted skill selection after an explicit backend rejection", async () => {
    const user = userEvent.setup();
    const onMessageAccepted = vi.fn();
    const onMessageRejected = vi.fn();
    const sendMessage = vi
      .fn<SendMessage>()
      .mockRejectedValue(
        new ApiError("当前对话已有运行中的执行", "ChatHasActiveExecution", 409),
      );
    render(
      <ChatQueueProvider>
        <ComposerHarness
          send={sendMessage}
          onMessageAccepted={onMessageAccepted}
          onMessageRejected={onMessageRejected}
          selection={{
            runtimeId: "codex",
            model: "gpt-5",
            reasoning: "high",
            permissionLevel: "auto",
            skillIds: ["skill-review"],
            selectedSkills: [
              {
                id: "skill-review",
                name: "代码审查",
                version: "1.4.0",
              },
            ],
          }}
        />
      </ChatQueueProvider>,
    );
    await user.type(
      screen.getByRole("textbox", { name: "message" }),
      "审查改动",
    );
    await user.click(screen.getByRole("button", { name: "send" }));

    await waitFor(() => expect(onMessageAccepted).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(onMessageRejected).toHaveBeenCalledWith(
        expect.objectContaining({ skillIds: ["skill-review"] }),
      ),
    );
  });
  it("restores the accepted plugin selection after an explicit backend rejection", async () => {
    const user = userEvent.setup();
    const onMessageAccepted = vi.fn();
    const onMessageRejected = vi.fn();
    const sendMessage = vi
      .fn<SendMessage>()
      .mockRejectedValue(
        new ApiError("当前对话已有运行中的执行", "ChatHasActiveExecution", 409),
      );
    render(
      <ChatQueueProvider>
        <ComposerHarness
          send={sendMessage}
          onMessageAccepted={onMessageAccepted}
          onMessageRejected={onMessageRejected}
          selection={{
            runtimeId: "codex",
            model: "gpt-5",
            reasoning: "high",
            permissionLevel: "auto",
            pluginIds: ["plugin-office"],
            selectedPlugins: [
              {
                id: "plugin-office",
                name: "飞书办公",
                version: "1.4.0",
              },
            ],
          }}
        />
      </ChatQueueProvider>,
    );
    await user.type(
      screen.getByRole("textbox", { name: "message" }),
      "审查改动",
    );
    await user.click(screen.getByRole("button", { name: "send" }));

    await waitFor(() => expect(onMessageAccepted).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(onMessageRejected).toHaveBeenCalledWith(
        expect.objectContaining({ pluginIds: ["plugin-office"] }),
      ),
    );
  });
});

it("canonical渲染完成后展开过程仍保留工具组的阅读选择", async () => {
  const running: ChatMessage = {
    id: "remember-tool-reading",
    role: "assistant",
    status: "running",
    runMetrics: { durationMs: 13_500 },
    displayParts: [
      {
        id: "network",
        type: "tool",
        toolCategory: "network",
        toolStatus: "completed",
        toolLabel: "搜索官方资料",
      },
      { id: "body", type: "text", text: "真实正文" },
    ],
  };
  const ui = (message: ChatMessage) => (
    <TooltipProvider>
      <ChatQueueProvider>
        <ChatThreadHistoryHarness messages={[message]} />
      </ChatQueueProvider>
    </TooltipProvider>
  );
  const view = render(ui(running));
  const network = screen.getByRole("button", { name: "已访问网络" });
  fireEvent.click(network);
  expect(network).toHaveAttribute("aria-expanded", "true");
  view.rerender(ui({ ...running, status: "completed" }));
  const process = await screen.findByRole("button", { name: "用时 13.5s" });
  expect(process).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(process);
  expect(screen.getByRole("button", { name: "已访问网络" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  expect(screen.getByText("搜索官方资料")).toBeVisible();
});
