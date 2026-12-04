import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { useApp } from "../../../app/store";
import { MessageSquare, Search } from "@jeff/icons";
import { api, type OnboardingStatus, type Project, type User } from "../../../shared/api";
import type { AppNotification, Tab } from "../../../app/store";
import { channelsApi, type ChannelCategory, type Principal, type Room, type RoomMessage } from "../../rooms/api";
import type { Section } from "../../settings/components/JeffSettings";
import { SettingsView } from "../../settings/components/JeffSettings";
import { MEMBER_STATUS_LABEL, type MemberStatus } from "../../../shared/ui/presence";
import { usePrefs } from "../../../shared/prefs";
import { Icon, Menu, MenuRadioGroup, type IconName } from "faang-ui";
import MobileScreenHeader from "../../../app/layouts/mobile/components/MobileScreenHeader";
import MobileIconButton from "../../../app/layouts/mobile/components/MobileIconButton";
import MobileDrawer, { type MobileDrawerRow, type MobileDrawerSection } from "../../../app/layouts/mobile/components/MobileDrawer";
import { useMobileBack } from "../../../app/layouts/mobile/useMobileBack";
import { useChats, type ProjectChats } from "../../conversations/store";
import type { AgentAttachment } from "../../conversations/components/AgentComposer";
import { useAgentActivityBridge } from "../../agents/activity";
import { restoredLayoutTabs } from "../../projects/layout";
import { useLayoutTabs, useWorkspacePersistence } from "../../projects/hooks/useWorkspacePersistence";
import { featureEnabled, useSettings, type WorkspaceFeature } from "../../settings/store";
import { faceOf } from "../face";
import Board from "../../rooms/Board";
import CalendarPanel from "../CalendarPanel";
import WorkspaceSearch from "../WorkspaceSearch";
import ConversasScreen from "./ConversasScreen";
import ChatScreen from "./ChatScreen";
import AlertsScreen from "./AlertsScreen";
import ChannelToolsMobile from "./ChannelToolsMobile";
import ChannelSessionsMobile from "./ChannelSessionsMobile";
import ChannelFilesPanel from "../ChannelFilesPanel";
import { CHANNEL_TOOLS, type ChannelToolId } from "../channelTools";
import { WORKSPACE_MENU_ITEMS } from "../WorkspaceMenu";
import { MobileEmpty } from "./mobile-ui";
import type { MobileTeamMember } from "./team";
import JeffBell from "../../../shared/ui/JeffBell";
import { ThemeToggle } from "../../../shared/ui/ThemeToggle";

const BotBrowserPanel = lazy(() => import("../../rooms/BotBrowserPanel"));

export type MobileTab = "conversas" | "alertas";
type MobilePane = "root" | "chat" | "tasks" | "calendar" | "settings" | "search";
type MobileChannelTool = ChannelToolId | "browser" | "generated";

interface Props {
  status: OnboardingStatus;
  teamName: string;
  workspaceLogo: string;
  memberCount: number;
  bots: Principal[];
  me: Principal | null;
  rooms: Room[];
  categories: ChannelCategory[];
  teamMembers: MobileTeamMember[];
  channelMembers: MobileTeamMember[];
  user: User | null;
  userStatus: MemberStatus;
  isAdmin: boolean;
  unread: number;
  roomUnread: number;
  unreadRoomIds: Set<string>;
  activeAgents: number;
  selectedRoomId: string;
  selectedRoom: Room | null;
  agent: Principal | null;
  messages: RoomMessage[];
  roomFeedback: ReactNode;
  onOlder: () => void;
  people: Map<string, Principal>;
  roomTitle: string;
  roomSubtitle: string;
  draft: string;
  boardProject: Project;
  onSelectRoom: (room: Room) => void;
  onOpenAgent: (agent: Principal) => Promise<void> | void;
  onEditPerson: (user: User) => void;
  onCreateChannel: (categoryId?: string | null) => void;
  onCreateCategory: () => void;
  onEditChannel: (room: Room) => void;
  onRenameCategory: (category: ChannelCategory) => void;
  onOpenChannelAgents: () => void;
  onOpenChannelRepos: () => void;
  onDraft: (value: string) => void;
  onSend: (text: string, attachments: AgentAttachment[]) => void;
  onOpenNotification: (notification: AppNotification) => void;
  onView: (view: "chat" | "tasks" | "calendar") => void;
  onInvite: () => void;
  onWorkspaceUpdated?: (status: OnboardingStatus) => void;
  onCreateAgent?: () => void;
  onTeamChanged?: () => void;
}

const SEARCH_VIEWS: { id: string; label: string; icon: IconName }[] = [
  { id: "tasks", label: "Tarefas", icon: "checks" },
  { id: "calendar", label: "Calendário", icon: "calendar" },
];

/** The phone's whole workspace: Discord's channel list and chat, plus the tools as real screens. */
export default function WorkspaceMobile(props: Props) {
  const {
    status,
    teamName,
    workspaceLogo,
    memberCount,
    bots,
    me,
    rooms,
    categories,
    teamMembers,
    channelMembers,
    user,
    userStatus,
    isAdmin,
    unread,
    roomUnread,
    unreadRoomIds,
    selectedRoomId,
    selectedRoom,
    agent,
    messages, roomFeedback, onOlder,
    people,
    roomTitle,
    roomSubtitle,
    draft,
    boardProject,
    onSelectRoom,
    onOpenAgent,
    onEditPerson,
    onCreateChannel,
    onCreateCategory,
    onEditChannel,
    onRenameCategory,
    onOpenChannelAgents,
    onOpenChannelRepos,
    onDraft,
    onSend,
    onOpenNotification,
    onView,
    onWorkspaceUpdated,
    onCreateAgent,
    onTeamChanged,
  } = props;
  const [tab, setTab] = useState<MobileTab>("conversas");
  const [pane, setPane] = useState<MobilePane>("root");
  const [settingsSection, setSettingsSection] = useState<Section>("general");
  const [channelQuery, setChannelQuery] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const [activeTool, setChannelToolId] = useState<MobileChannelTool | null>(null);
  const [channelToolProjectId, setChannelToolProjectId] = useState<string | null>(null);
  const [channelToolRepoPath, setChannelToolRepoPath] = useState<string | null>(null);
  const [branchProjectId, setBranchProjectId] = useState<string | null>(null);
  const [gitBranch, setGitBranch] = useState<{ current: string; branches: string[] } | null>(null);
  const [branchBusy, setBranchBusy] = useState(false);
  const [channelToolTarget, setChannelToolTarget] = useState<{ chatId?: string; botId?: string } | null>(null);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [channelToolBusy, setChannelToolBusy] = useState(false);
  const [projectLayout, setProjectLayout] = useState<{ sidebar?: string; terminalOpen?: boolean } | null>(null);
  const [layoutReady, setLayoutReady] = useState(false);
  const [layoutEpoch, setLayoutEpoch] = useState(0);
  const searchHost = useRef<HTMLDivElement>(null);
  const loadedModeRoom = useRef<string | null>(null);
  const channelToolBack = useRef<(() => boolean) | null>(null);
  const channelSessionsBack = useRef<(() => boolean) | null>(null);
  const projects = useApp((state) => state.projects);
  const openProjectIds = useApp((state) => state.openProjectIds);
  const tabs = useApp((state) => state.tabs);
  const activeTabId = useApp((state) => state.activeTabId);
  const layoutTabs = useLayoutTabs(tabs);
  const workspaceFeatures = useSettings((state) => state.workspaceFeatures);

  // The repo tools belong to the channel's repo; load that project's layout
  // (tabs and conversations) only when a channel tool is first opened.
  useEffect(() => {
    setLayoutReady(false);
    setProjectLayout(null);
    const projectId = channelToolProjectId;
    if (!projectId) return;
    let cancelled = false;
    useChats.getState().unload(projectId);
    useApp.getState().setTabs([]);
    void api.layout(projectId)
      .then((layout) => {
        if (cancelled) return;
        const features = useSettings.getState().workspaceFeatures;
        const enabled = (feature: WorkspaceFeature) => featureEnabled(features, feature);
        const restored = restoredLayoutTabs(layout.tabs, enabled);
        const restoredActive = typeof layout.activeTabId === "string" && restored.some((tab) => tab.id === layout.activeTabId)
          ? layout.activeTabId
          : null;
        useApp.getState().setTabs(restored.map((tab: Tab) => ({ ...tab, projectId })), restoredActive);
        useChats.getState().load(projectId, layout.chats as ProjectChats | null | undefined);
        setProjectLayout({
          sidebar: typeof layout.sidebar === "string" ? layout.sidebar : undefined,
          terminalOpen: typeof layout.terminalOpen === "boolean" ? layout.terminalOpen : undefined,
        });
        setLayoutReady(true);
        setLayoutEpoch((value) => value + 1);
      })
      .catch(() => {
        if (cancelled) return;
        useChats.getState().load(projectId, null);
        setLayoutReady(true);
        setLayoutEpoch((value) => value + 1);
      });
    return () => { cancelled = true; };
  }, [channelToolProjectId]);

  // The desktop workbench shares this layout; keep its sidebar and terminal
  // choices intact while the phone saves tabs and chats.
  useWorkspacePersistence(channelToolProjectId, layoutReady, {
    tabs: layoutTabs,
    activeTabId,
    sidebar: projectLayout?.sidebar,
    terminalOpen: projectLayout?.terminalOpen,
  }, layoutEpoch);

  useAgentActivityBridge(openProjectIds);

  // The header mirrors the desktop channel: the repo project is resolved as
  // soon as the channel opens so the branch select can follow it.
  useEffect(() => {
    if (pane !== "chat" || !selectedRoom || selectedRoom.kind !== "room" || selectedRoom.repos.length === 0) {
      setBranchProjectId(null);
      return;
    }
    let cancelled = false;
    const repo = channelToolRepoPath && selectedRoom.repos.includes(channelToolRepoPath)
      ? channelToolRepoPath
      : selectedRoom.repos[0];
    const known = useApp.getState().projects.find((item) => item.root === repo);
    if (known) {
      setBranchProjectId(known.id);
      return;
    }
    void channelsApi.repoProject(selectedRoom.id, repo)
      .then((result) => {
        if (cancelled) return;
        const app = useApp.getState();
        if (!app.projects.some((item) => item.id === result.project.id)) {
          app.setProjects([...app.projects, result.project]);
        }
        setBranchProjectId(result.project.id);
      })
      .catch(() => {
        if (!cancelled) setBranchProjectId(null);
      });
    return () => { cancelled = true; };
  }, [pane, selectedRoom?.id, channelToolRepoPath]);

  useEffect(() => {
    if (!branchProjectId) {
      setGitBranch(null);
      return;
    }
    let cancelled = false;
    const load = () => {
      void api.gitBranches(branchProjectId)
        .then((result) => {
          if (!cancelled) setGitBranch(result);
        })
        .catch(() => undefined);
    };
    void load();
    const timer = window.setInterval(load, 3000);
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [branchProjectId]);

  useMobileBack(() => {
    if (drawerOpen) {
      setDrawerOpen(false);
      return true;
    }
    if (activeTool) {
      if (channelToolBack.current?.()) return true;
      setChannelToolId(null);
      return true;
    }
    if (activeThreadId !== null) {
      if (channelSessionsBack.current?.()) return true;
      resetToChannel();
      return true;
    }
    if (pane !== "root") {
      setPane("root");
      return true;
    }
    if (tab !== "conversas") {
      setTab("conversas");
      return true;
    }
    return false;
  });

  useEffect(() => {
    if (pane !== "search") return;
    const timer = window.setTimeout(() => {
      const input = searchHost.current?.querySelector<HTMLInputElement>("input");
      input?.focus();
    }, 80);
    return () => window.clearTimeout(timer);
  }, [pane]);

  function openDrawer() {
    setDrawerOpen(true);
  }

  function closeDrawer() {
    setDrawerOpen(false);
  }

  async function signOut() {
    closeDrawer();
    try {
      await api.logout();
      useApp.getState().setUser(null);
    } catch (cause) {
      useApp.getState().notify(
        "error",
        cause instanceof Error ? cause.message : "Não foi possível sair.",
      );
    }
  }

  function selectTab(next: MobileTab) {
    setTab(next);
    setPane("root");
    setDrawerOpen(false);
  }

  function openRoom(room: Room) {
    onSelectRoom(room);
    setTab("conversas");
    setPane("chat");
    setDrawerOpen(false);
    resetChannelTool();
    setChannelToolTarget(null);
    loadedModeRoom.current = room.id;
    setActiveThreadId(null);
    setChannelToolTarget(null);
    if (room.kind === "room" && room.repos.length > 0) setChannelToolRepoPath(room.repos[0]);
  }

  async function openAgent(bot: Principal) {
    await onOpenAgent(bot);
    setTab("conversas");
    setPane("chat");
    setDrawerOpen(false);
  }

  function openSettings(section: Section) {
    setSettingsSection(section);
    setPane("settings");
    setDrawerOpen(false);
  }

  function openTool(view: "tasks" | "calendar") {
    onView(view);
    setPane(view);
    setDrawerOpen(false);
  }

  function resetChannelTool() {
    setChannelToolId(null);
    setChannelToolProjectId(null);
    setChannelToolRepoPath(null);
    setChannelToolTarget(null);
  }

  /** Resolves the channel's repo into a project and opens one of its tools. */
  async function resolveChannelProject(room: Room, repoPath?: string): Promise<string> {
    const repo = repoPath && room.repos.includes(repoPath)
      ? repoPath
      : channelToolRepoPath && room.repos.includes(channelToolRepoPath)
        ? channelToolRepoPath
        : room.repos[0];
    let project = useApp.getState().projects.find((item) => item.root === repo);
    if (!project) {
      const result = await channelsApi.repoProject(room.id, repo);
      project = result.project;
      const app = useApp.getState();
      const exists = app.projects.some((item) => item.id === result.project.id);
      app.setProjects(exists ? app.projects : [...app.projects, result.project]);
    }
    const app = useApp.getState();
    app.setActiveProject(project.id);
    setChannelToolRepoPath(repo);
    setChannelToolProjectId(project.id);
    return project.id;
  }

  async function switchChannelBranch(branch: string) {
    if (!branchProjectId || branchBusy || !branch || branch === gitBranch?.current) return;
    setBranchBusy(true);
    try {
      const result = await api.gitBranch(branchProjectId, branch, false);
      setGitBranch((current) => ({
        current: result.current,
        branches: Array.from(new Set([...(current?.branches ?? []), result.current])).sort(),
      }));
    } catch (cause) {
      useApp.getState().notify(
        "error",
        cause instanceof Error ? cause.message : "Não foi possível mudar de branch.",
      );
    } finally {
      setBranchBusy(false);
    }
  }

  async function openChannelTool(
    tool: MobileChannelTool,
    room: Room | null = selectedRoom,
    repoPath?: string,
  ) {
    if (!room || room.kind !== "room") return;
    if (tool === "generated") {
      setChannelToolId(tool);
      setPane("chat");
      setDrawerOpen(false);
      return;
    }
    if (room.repos.length === 0) return;
    setChannelToolBusy(true);
    try {
      await resolveChannelProject(room, repoPath);
      if (tool === "files" || tool === "db") useApp.getState().setSidebar(tool);
      setChannelToolId(tool);
      setPane("chat");
      setDrawerOpen(false);
    } catch (cause) {
      useApp.getState().notify(
        "error",
        cause instanceof Error ? cause.message : "Não foi possível abrir o projeto do canal.",
      );
    } finally {
      setChannelToolBusy(false);
    }
  }

  /** Private sessions are part of Mensagens and live in the channel's repo. */
  async function openThread(
    room: Room | null = selectedRoom,
    repoPath?: string,
    target: { chatId?: string; botId?: string } | null = null,
  ) {
    if (!room || room.kind !== "room" || room.repos.length === 0) return;
    setChannelToolBusy(true);
    try {
      await resolveChannelProject(room, repoPath);
      setChannelToolId(null);
      setChannelToolTarget(target);
      setActiveThreadId(target?.chatId ?? null);
      setPane("chat");
      setDrawerOpen(false);
    } catch (cause) {
      useApp.getState().notify(
        "error",
        cause instanceof Error ? cause.message : "Não foi possível abrir a conversa do canal.",
      );
    } finally {
      setChannelToolBusy(false);
    }
  }

  function resetToChannel() {
    setActiveThreadId(null);
    setChannelToolId(null);
    setChannelToolTarget(null);
  }

  // A native push opened the app: land on the room, or on the exact thread.
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{
        projectId?: string;
        chatId?: string;
        botId?: string;
        roomId?: string;
      }>).detail;
      if (!detail) return;
      if (detail.roomId) {
        const room = rooms.find((item) => item.id === detail.roomId);
        if (room) {
          openRoom(room);
          return;
        }
      }
      if (detail.projectId && (detail.chatId || detail.botId)) {
        void (async () => {
          const projects = await api.projects().catch(() => []);
          const project = projects.find((item) => item.id === detail.projectId);
          if (!project) return;
          const target = rooms.find((item) => item.kind === "room" && item.repos.includes(project.root));
          if (!target) return;
          openRoom(target);
          await openThread(target, project.root, { chatId: detail.chatId, botId: detail.botId });
        })();
      }
    };
    window.addEventListener("jeff:mobile-notification", open);
    return () => window.removeEventListener("jeff:mobile-notification", open);
  }, [rooms]);

  function drawerRow(
    id: string,
    label: string,
    icon: ReactNode,
    onSelect: () => void,
    options: Partial<Pick<MobileDrawerRow, "hint" | "badge" | "active" | "danger" | "trailing">> = {},
  ): MobileDrawerRow {
    return { id, label, icon, onSelect, ...options };
  }

  const workspaceMenuItems: Array<{ section: Section; label: string; icon: IconName }> = [
    ...WORKSPACE_MENU_ITEMS
      .filter((item) => isAdmin || item.section !== "teams")
      .map((item) => ({ ...item, section: item.section as Section })),
    { section: "general", label: "Geral", icon: "person" },
  ];

  // The drawer mirrors the workspace menu of the desktop sidebar: places and
  // settings, never the channel tree itself.
  const drawerSections: MobileDrawerSection[] = [
    {
      id: "nav",
      rows: [
        drawerRow("conversas", "Conversas", <MessageSquare className="m-drawer__glyph" />, () => selectTab("conversas"), { active: (pane === "root" || pane === "chat") && tab === "conversas", badge: roomUnread }),
        drawerRow("alertas", "Alertas", <JeffBell className="m-drawer__glyph" />, () => selectTab("alertas"), { active: pane === "root" && tab === "alertas", badge: unread }),
        drawerRow("tarefas", "Tarefas", <Icon name="checks" size={16} />, () => openTool("tasks"), { active: pane === "tasks" }),
        drawerRow("calendario", "Calendário", <Icon name="calendar" size={16} />, () => openTool("calendar"), { active: pane === "calendar" }),
      ],
    },
    {
      id: "workspace",
      label: "Menu do workspace",
      rows: workspaceMenuItems.map((item) =>
        drawerRow(
          `menu-${item.section}`,
          item.label,
          <Icon name={item.icon} size={16} />,
          () => openSettings(item.section),
        ),
      ),
    },
    {
      id: "account",
      label: "Sua conta",
      rows: [
        drawerRow(
          "status",
          "Seu status",
          <Icon name="person" size={16} />,
          () => undefined,
          {
            hint: MEMBER_STATUS_LABEL[userStatus],
            trailing: (
              <Menu
                align="end"
                label="Seu status"
                trigger={
                  <button
                    type="button"
                    className="m-drawer__statusbtn"
                    aria-label={`Seu status: ${MEMBER_STATUS_LABEL[userStatus]}`}
                  >
                    <span className="m-presence-dot" data-status={userStatus} aria-hidden="true" />
                    {MEMBER_STATUS_LABEL[userStatus]}
                  </button>
                }
              >
                <MenuRadioGroup
                  label="Seu status"
                  value={userStatus}
                  onValueChange={(value) =>
                    usePrefs.getState().update({ userStatus: value as MemberStatus })
                  }
                  options={(["online", "working", "away", "busy", "offline"] as MemberStatus[]).map(
                    (value) => ({
                      value,
                      label: MEMBER_STATUS_LABEL[value],
                      leading: <span className="m-status-mark" data-status={value} />,
                    }),
                  )}
                />
              </Menu>
            ),
          },
        ),
        drawerRow(
          "appearance",
          "Aparência",
          <Icon name="preference" size={16} />,
          () => {
            const theme = useSettings.getState().theme;
            useSettings.getState().setTheme(theme === "light" ? "dark" : "light");
          },
          { trailing: <ThemeToggle /> },
        ),
        drawerRow(
          "signout",
          "Sair da conta",
          <Icon name="power" size={16} />,
          () => void signOut(),
          { danger: true },
        ),
      ],
    },
  ];

  function rootScreen() {
    if (tab === "alertas") {
      return (
        <AlertsScreen
          onMenu={openDrawer}
          onOpen={(notification) => onOpenNotification(notification)}
        />
      );
    }
    return (
      <ConversasScreen
        teamName={teamName}
        workspaceLogo={workspaceLogo}
        memberCount={memberCount}
        onOpenDrawer={openDrawer}
        bots={bots}
        me={me}
        rooms={rooms}
        categories={categories}
        teamMembers={teamMembers}
        unreadRoomIds={unreadRoomIds}
        renderFace={faceOf}
        isAdmin={isAdmin}
        selectedRoomId={selectedRoomId}
        searchQuery={channelQuery}
        onSearchQuery={setChannelQuery}
        onSelectRoom={openRoom}
        onOpenAgent={(bot) => void openAgent(bot)}
        onEditPerson={onEditPerson}
        onCreateChannel={onCreateChannel}
        onCreateCategory={onCreateCategory}
        onEditChannel={onEditChannel}
        onRenameCategory={onRenameCategory}
      />
    );
  }

  function channelViewTabs() {
    if (selectedRoom?.kind !== "room") return null;
    const hasRepo = selectedRoom.repos.length > 0;
    const repo = hasRepo ? channelToolRepoPath || selectedRoom.repos[0] : "";
    const repoBusy = channelToolBusy || !hasRepo;
    const tools: Array<{ id: MobileChannelTool; label: string; icon: IconName; disabled?: boolean }> = [
      { id: "browser", label: "Navegador do bot", icon: "globe", disabled: repoBusy },
      { id: "terminal", label: "Terminal do bot", icon: "code", disabled: repoBusy },
      { id: "generated", label: "Gerados no canal", icon: "document" },
      ...CHANNEL_TOOLS.filter(
        (tool) => tool.id !== "terminal" && (hasRepo && (!tool.feature || featureEnabled(workspaceFeatures, tool.feature))),
      ),
    ];
    return (
      <div className="m-view-tabs" aria-label="Abas e ferramentas do canal">
        <button
          type="button"
          className={`m-view-tab m-view-tab--aux${activeThreadId === null ? " is-active" : ""}`}
          aria-label="Canal"
          aria-pressed={activeThreadId === null}
          title="Canal"
          onClick={() => resetToChannel()}
        >
          <Icon name="message" size={18} />
        </button>
        {tools.map((tool) => (
          <button
            key={tool.id}
            type="button"
            className={`m-view-tab m-view-tab--aux${activeTool === tool.id ? " is-active" : ""}`}
            aria-label={tool.label}
            aria-pressed={activeTool === tool.id}
            title={tool.disabled && !hasRepo ? "Escolha um repositório para usar esta ferramenta" : tool.label}
            disabled={channelToolBusy || tool.disabled}
            onClick={() => void openChannelTool(tool.id)}
          >
            <Icon name={tool.icon} size={18} />
          </button>
        ))}
        {selectedRoom.repos.length > 1 ? (
          <Menu
            align="end"
            label="Repositório do canal"
            trigger={
              <button type="button" className="m-view-tab m-view-tab--repo" disabled={channelToolBusy}>
                <Icon name="repo" size={16} />
                <span>{repo.split("/").pop()}</span>
              </button>
            }
          >
            <MenuRadioGroup
              label="Repositório"
              value={repo}
              onValueChange={(path) => {
                if (path === repo) return;
                setChannelToolRepoPath(path);
                setChannelToolProjectId(null);
                if (activeThreadId !== null) void openThread(selectedRoom, path);
              }}
              options={selectedRoom.repos.map((path) => ({
                value: path,
                label: path.split("/").pop() || path,
              }))}
            />
          </Menu>
        ) : null}
        {gitBranch && branchProjectId ? (
          <Menu
            align="end"
            label="Branch do canal"
            trigger={
              <button
                type="button"
                className="m-view-tab m-view-tab--repo m-view-tab--branch"
                disabled={branchBusy}
                title={gitBranch.current || "sem branch"}
              >
                <Icon name="gitPull" size={16} />
                <span>{gitBranch.current || "sem branch"}</span>
              </button>
            }
          >
            <MenuRadioGroup
              label="Branch"
              value={gitBranch.current}
              onValueChange={(name) => void switchChannelBranch(name)}
              options={Array.from(new Set([gitBranch.current, ...gitBranch.branches].filter(Boolean))).map((name) => ({
                value: name,
                label: name,
              }))}
            />
          </Menu>
        ) : null}
      </div>
    );
  }

  function pushedScreen() {
    if (activeTool === "generated") {
      return (
        <div className="m-screen">
          <MobileScreenHeader
            title="Gerados"
            subtitle={selectedRoom?.name}
            onBack={() => setChannelToolId(null)}
            backLabel="Voltar ao canal"
          />
          <div className="m-pushed__body m-pushed__body--panel">
            <ChannelFilesPanel roomId={selectedRoom?.id ?? ""} roomName={roomTitle} />
          </div>
        </div>
      );
    }
    if (activeTool) {
      const project = projects.find((item) => item.id === channelToolProjectId);
      if (!project) {
        return (
          <div className="m-screen">
            <MobileScreenHeader title="Ferramentas" onBack={() => setChannelToolId(null)} backLabel="Voltar ao canal" />
            <MobileEmpty title="Repositório indisponível">O canal não tem um projeto acessível.</MobileEmpty>
          </div>
        );
      }
      if (!layoutReady) {
        return (
          <div className="m-screen">
            <MobileScreenHeader title="Abrindo…" onBack={() => setChannelToolId(null)} backLabel="Voltar ao canal" />
            <MobileEmpty title="Carregando o projeto">Buscando as conversas do repositório.</MobileEmpty>
          </div>
        );
      }
      if (activeTool === "browser") {
        return (
          <div className="m-screen">
            <MobileScreenHeader
              title="Navegador do bot"
              subtitle={project.name}
              onBack={() => setChannelToolId(null)}
              backLabel="Voltar ao canal"
            />
            <div className="m-pushed__body m-pushed__body--panel">
              <Suspense fallback={<MobileEmpty title="Abrindo…">Carregando o navegador do agente.</MobileEmpty>}>
                <BotBrowserPanel project={project} bots={bots} />
              </Suspense>
            </div>
          </div>
        );
      }
      return (
        <ChannelToolsMobile
          project={project}
          tool={activeTool}
          onBack={() => setChannelToolId(null)}
          onBackRef={channelToolBack}
        />
      );
    }
    if (pane === "chat") {
      if (!selectedRoom) {
        return (
          <div className="m-screen">
            <MobileScreenHeader title="Conversa" onBack={() => setPane("root")} />
            <MobileEmpty title="Nenhuma conversa aberta">Escolha um canal ou um membro.</MobileEmpty>
          </div>
        );
      }
      if (activeThreadId !== null) {
        const project = projects.find((item) => item.id === channelToolProjectId);
        if (!project || !layoutReady) {
          return (
            <div className="m-screen">
              <MobileScreenHeader title="Threads" onBack={() => resetToChannel()} backLabel="Voltar ao canal" />
              <MobileEmpty title="Abrindo…">Carregando as threads do repo.</MobileEmpty>
            </div>
          );
        }
        return (
          <ChannelSessionsMobile
            project={project}
            initialChatId={channelToolTarget?.chatId}
            initialBotId={channelToolTarget?.botId}
            onBack={() => resetToChannel()}
            onBackRef={channelSessionsBack}
            channelId={selectedRoom?.id}
            viewTabs={channelViewTabs()}
          />
        );
      }
      return (
        <ChatScreen
          roomFeedback={roomFeedback} onOlder={onOlder}
          room={selectedRoom}
          agent={agent}
          me={me}
          people={people}
          messages={messages}
          title={roomTitle}
          subtitle={roomSubtitle}
          projectId={boardProject.id}
          projectRoot={status.workspaceRoot}
          channelMembers={channelMembers}
          draft={draft}
          onBack={() => setPane("root")}
          onDraft={onDraft}
          onSend={onSend}
          onOpenChannelAgents={onOpenChannelAgents}
          onOpenChannelRepos={onOpenChannelRepos}
          onEditChannel={() => onEditChannel(selectedRoom)}
          onOpenNotification={onOpenNotification}
          canManageChannel={isAdmin}
          canManageRepos={isAdmin}
          onOpenAgent={(bot) => void openAgent(bot)}
          onOpenMember={onEditPerson}
          renderFace={faceOf}
          viewTabs={channelViewTabs()}
        />
      );
    }
    if (pane === "settings") {
      return (
        <div className="m-screen m-screen--settings">
          <div className="m-settingspage">
            <div className="settings">
              <SettingsView
                user={user}
                projectRoot={status.workspaceRoot}
                projectId={boardProject.id}
                bots={bots}
                workspaceName={teamName}
                workspaceLogo={workspaceLogo}
                userStatus={userStatus}
                section={settingsSection}
                onSection={setSettingsSection}
                onBack={() => setPane("root")}
                embedded
                hideAppearance
                onWorkspaceUpdated={onWorkspaceUpdated}
                onCreateAgent={onCreateAgent}
                onTeamChanged={onTeamChanged}
              />
            </div>
          </div>
        </div>
      );
    }
    if (pane === "search") {
      return (
        <div className="m-screen">
          <MobileScreenHeader title="Buscar" subtitle="Canais, mensagens, tarefas e membros" onBack={() => setPane("root")} backLabel="Fechar busca" />
          <div className="m-searchscreen" ref={searchHost}>
            <WorkspaceSearch
              projectId={boardProject.id}
              rooms={rooms}
              people={people.size ? [...people.values()] : []}
              bots={bots}
              me={me}
              views={SEARCH_VIEWS}
              onOpenRoom={(roomId) => {
                const room = rooms.find((item) => item.id === roomId);
                if (room) openRoom(room);
              }}
              onOpenAgent={(bot) => {
                void openAgent(bot);
              }}
              onOpenView={(view) => {
                setPane("root");
                if (view === "tasks" || view === "calendar") {
                  openTool(view);
                }
              }}
              onOpenCard={(roomId) => {
                const room = roomId ? rooms.find((item) => item.id === roomId) ?? null : selectedRoom;
                if (room) onSelectRoom(room);
                setPane("tasks");
              }}
            />
          </div>
        </div>
      );
    }
    const titles: Record<Exclude<MobilePane, "root" | "chat" | "settings" | "search">, string> = {
      tasks: "Tarefas",
      calendar: "Calendário",
    };
    const body =
      pane === "tasks" ? (
        <Board
          project={boardProject}
          people={people.size ? [...people.values()] : []}
          onOpenRoom={(id) => {
            const room = rooms.find((item) => item.id === id);
            if (room) openRoom(room);
          }}
        />
      ) : pane === "calendar" ? (
        <CalendarPanel
          project={boardProject}
          rooms={rooms}
          bots={bots}
          people={people.size ? [...people.values()] : []}
          selectedRoomId={selectedRoomId}
        />
      ) : null;
    const view = pane as Exclude<MobilePane, "root" | "chat" | "settings" | "search">;
    return (
      <div className="m-screen">
        <MobileScreenHeader
          title={titles[view]}
          subtitle={teamName}
          onBack={() => setPane("root")}
          actions={<MobileIconButton icon={Search} label="Buscar" onClick={() => setPane("search")} />}
        />
        <div className="m-pushed__body m-pushed__body--panel">{body}</div>
      </div>
    );
  }

  function beginSwipe(event: React.TouchEvent<HTMLDivElement>) {
    if (drawerOpen) return;
    const target = event.target as HTMLElement;
    const touch = event.touches[0];
    if (!touch) return;
    if (target.closest(".m-view-tabs, .m-chatsearch, .m-segmented, .settings__groups")) return;
    swipeStart.current = { x: touch.clientX, y: touch.clientY };
  }

  function endSwipe(event: React.TouchEvent<HTMLDivElement>) {
    const start = swipeStart.current;
    swipeStart.current = null;
    if (!start || drawerOpen) return;
    const touch = event.changedTouches[0];
    if (!touch || start.x > 120) return;
    if (touch.clientX - start.x < 70 || Math.abs(touch.clientY - start.y) > 50) return;
    openDrawer();
  }

  return (
    <div className="m-app" onTouchStart={beginSwipe} onTouchEnd={endSwipe}>
      <div className="m-app__body">
        {pane === "root" ? rootScreen() : pushedScreen()}
      </div>
      {activeTool ? <div className="m-sheet-grabber" aria-hidden="true" /> : null}
      <MobileDrawer
        open={drawerOpen}
        onClose={closeDrawer}
        title={teamName}
        meta={`${memberCount} ${memberCount === 1 ? "membro" : "membros"} · ${bots.length} ${bots.length === 1 ? "agente" : "agentes"}`}
        mark={<img src={workspaceLogo} alt="" draggable={false} />}
        sections={drawerSections}
      />
    </div>
  );
}
