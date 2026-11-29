import { useEffect, useRef, useState, type ReactNode } from "react";
import { useApp } from "../../../app/store";
import {
  BookOpen,
  HardDrive,
  Home,
  MessageSquare,
  Rows3,
  Search,
  Timer,
} from "@jeff/icons";
import { api, type AIModel, type OnboardingStatus, type Project, type User } from "../../../shared/api";
import type { AppNotification, Tab } from "../../../app/store";
import { channelsApi, type ChannelCategory, type Principal, type Room, type RoomMessage } from "../../rooms/api";
import type { Section } from "../../settings/components/JeffSettings";
import { SettingsView } from "../../settings/components/JeffSettings";
import type { MemberStatus } from "../../../shared/ui/presence";
import { usePrefs } from "../../../shared/prefs";
import { Icon, Menu, MenuItem, MenuRadioGroup, type IconName } from "faang-ui";
import MobileScreenHeader from "../../../app/layouts/mobile/components/MobileScreenHeader";
import MobileIconButton from "../../../app/layouts/mobile/components/MobileIconButton";
import MobileDrawer, { type MobileDrawerRow, type MobileDrawerSection } from "../../../app/layouts/mobile/components/MobileDrawer";
import { useMobileBack } from "../../../app/layouts/mobile/useMobileBack";
import { useChats, type ProjectChats } from "../../conversations/store";
import { useAgentActivityBridge } from "../../agents/activity";
import { restoredLayoutTabs } from "../../projects/layout";
import { useLayoutTabs, useWorkspacePersistence } from "../../projects/hooks/useWorkspacePersistence";
import { featureEnabled, useSettings, type WorkspaceFeature } from "../../settings/store";
import { faceOf } from "../face";
import { CategoryGlyph } from "../WorkspaceGlyph";
import HomeDashboard from "../HomeDashboard";
import Board from "../../rooms/Board";
import CalendarPanel from "../CalendarPanel";
import DrivePanel from "../DrivePanel";
import WikiPanel from "../WikiPanel";
import WorkspaceSearch from "../WorkspaceSearch";
import ConversasScreen, { type MobileTeamMember } from "./ConversasScreen";
import MobileYouBar from "./MobileYouBar";
import ChatScreen from "./ChatScreen";
import ThreadStrip from "../../conversations/components/ThreadStrip";
import AlertsScreen from "./AlertsScreen";
import YouScreen from "./YouScreen";
import ChannelDevMobile from "./ChannelDevMobile";
import ChannelSessionsMobile from "./ChannelSessionsMobile";
import { CHANNEL_DEV_TOOLS, type ChannelDevTool } from "../channelDev";
import { MobileEmpty, MobileWorkspaceButton } from "./mobile-ui";
import JeffBell from "../../../shared/ui/JeffBell";

export type MobileTab = "home" | "conversas" | "alertas" | "voce";
type MobilePane = "root" | "chat" | "tasks" | "calendar" | "drive" | "wiki" | "settings" | "search";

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
  user: User | null;
  userName: string;
  userFace: ReactNode;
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
  people: Map<string, Principal>;
  roomTitle: string;
  roomSubtitle: string;
  draft: string;
  models: AIModel[];
  boardProject: Project;
  driveProject: Project;
  welcome: ReactNode;
  onSelectRoom: (room: Room) => void;
  onOpenAgent: (agent: Principal) => Promise<void> | void;
  onEditPerson: (user: User) => void;
  onEditAgent: (agent: Principal) => void;
  onCreateChannel: (categoryId?: string | null) => void;
  onCreateCategory: () => void;
  onEditChannel: (room: Room) => void;
  onRenameCategory: (category: ChannelCategory) => void;
  onOpenChannelAgents: () => void;
  onOpenChannelRepos: () => void;
  onDraft: (value: string) => void;
  onSend: (text: string) => void;
  onConnectAI: () => void;
  onAgentUpdated: (agent: Principal) => void;
  onOpenNotification: (notification: AppNotification) => void;
  onView: (view: "home" | "chat" | "tasks" | "calendar" | "drive" | "wiki" | "settings") => void;
  onInvite: () => void;
}

const SEARCH_VIEWS: { id: string; label: string; icon: IconName }[] = [
  { id: "home", label: "Início", icon: "home" },
  { id: "tasks", label: "Tarefas", icon: "checks" },
  { id: "calendar", label: "Calendário", icon: "calendar" },
  { id: "drive", label: "Drive", icon: "drive" },
  { id: "wiki", label: "Wiki", icon: "book" },
];

const SECTION_LABEL: Record<Section, string> = {
  general: "Geral",
  skills: "Skills",
  connectors: "Conectores e MCP",
  harness: "Harness",
  memory: "Memórias",
  workspace: "Workspace",
};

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
    user,
    userName,
    userFace,
    userStatus,
    isAdmin,
    unread,
    roomUnread,
    unreadRoomIds,
    activeAgents,
    selectedRoomId,
    selectedRoom,
    agent,
    messages,
    people,
    roomTitle,
    roomSubtitle,
    draft,
    models,
    boardProject,
    driveProject,
    welcome,
    onSelectRoom,
    onOpenAgent,
    onEditPerson,
    onEditAgent,
    onCreateChannel,
    onCreateCategory,
    onEditChannel,
    onRenameCategory,
    onOpenChannelAgents,
    onOpenChannelRepos,
    onDraft,
    onSend,
    onConnectAI,
    onAgentUpdated,
    onOpenNotification,
    onView,
    onInvite,
  } = props;
  const [tab, setTab] = useState<MobileTab>("conversas");
  const [pane, setPane] = useState<MobilePane>("root");
  const [settingsSection, setSettingsSection] = useState<Section>("general");
  const [channelQuery, setChannelQuery] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerQuery, setDrawerQuery] = useState("");
  const prefs = usePrefs((state) => state.prefs);
  const openDrawerCategories = prefs.sidebarCategories ?? {};
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const [channelDevTool, setChannelDevTool] = useState<ChannelDevTool | null>(null);
  const [channelDevProjectId, setChannelDevProjectId] = useState<string | null>(null);
  const [channelDevRepoPath, setChannelDevRepoPath] = useState<string | null>(null);
  const [channelDevTarget, setChannelDevTarget] = useState<{ chatId?: string; botId?: string } | null>(null);
  const [messageMode, setMessageMode] = useState<"channel" | "sessions">("channel");
  const [channelDevBusy, setChannelDevBusy] = useState(false);
  const [projectLayout, setProjectLayout] = useState<{ sidebar?: string; terminalOpen?: boolean } | null>(null);
  const [layoutReady, setLayoutReady] = useState(false);
  const [layoutEpoch, setLayoutEpoch] = useState(0);
  const searchHost = useRef<HTMLDivElement>(null);
  const loadedModeRoom = useRef<string | null>(null);
  const channelDevBack = useRef<(() => boolean) | null>(null);
  const channelSessionsBack = useRef<(() => boolean) | null>(null);
  const projects = useApp((state) => state.projects);
  const openProjectIds = useApp((state) => state.openProjectIds);
  const tabs = useApp((state) => state.tabs);
  const activeTabId = useApp((state) => state.activeTabId);
  const layoutTabs = useLayoutTabs(tabs);
  const workspaceFeatures = useSettings((state) => state.workspaceFeatures);

  // The dev tools belong to the channel's repo; load that project's layout
  // (tabs and conversations) only when a channel dev tool is first opened.
  useEffect(() => {
    setLayoutReady(false);
    setProjectLayout(null);
    const projectId = channelDevProjectId;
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
  }, [channelDevProjectId]);

  // The desktop workbench shares this layout; keep its sidebar and terminal
  // choices intact while the phone saves tabs and chats.
  useWorkspacePersistence(channelDevProjectId, layoutReady, {
    tabs: layoutTabs,
    activeTabId,
    sidebar: projectLayout?.sidebar,
    terminalOpen: projectLayout?.terminalOpen,
  }, layoutEpoch);

  useAgentActivityBridge(openProjectIds);

  useMobileBack(() => {
    if (drawerOpen) {
      setDrawerOpen(false);
      return true;
    }
    if (channelDevTool) {
      if (channelDevBack.current?.()) return true;
      setChannelDevTool(null);
      return true;
    }
    if (messageMode === "sessions") {
      if (channelSessionsBack.current?.()) return true;
      changeMessageMode("channel");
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

  function selectTab(next: MobileTab) {
    setTab(next);
    setPane("root");
    setDrawerOpen(false);
    if (next === "home") onView("home");
  }

  function openRoom(room: Room) {
    onSelectRoom(room);
    setTab("conversas");
    setPane("chat");
    setDrawerOpen(false);
    resetChannelDev();
    setChannelDevTarget(null);
    loadedModeRoom.current = room.id;
    const mode = savedChannelMode(room);
    localStorage.setItem(channelModeKey(room.id), mode);
    setMessageMode(mode);
    if (room.kind === "room" && room.repos.length > 0) setChannelDevRepoPath(room.repos[0]);
    if (mode === "sessions") void openChannelSessions(room);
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

  function openTool(view: "tasks" | "calendar" | "drive" | "wiki") {
    onView(view);
    setPane(view);
    setDrawerOpen(false);
  }

  function resetChannelDev() {
    setChannelDevTool(null);
    setChannelDevProjectId(null);
    setChannelDevRepoPath(null);
    setChannelDevTarget(null);
  }

  /** Resolves the channel's repo into a project and opens one of its tools. */
  async function resolveChannelProject(room: Room, repoPath?: string): Promise<string> {
    const repo = repoPath && room.repos.includes(repoPath)
      ? repoPath
      : channelDevRepoPath && room.repos.includes(channelDevRepoPath)
        ? channelDevRepoPath
        : room.repos[0];
    let project = useApp.getState().projects.find((item) => item.root === repo);
    if (!project) {
      const result = await channelsApi.devProject(room.id, repo);
      project = result.project;
      const app = useApp.getState();
      const exists = app.projects.some((item) => item.id === result.project.id);
      app.setProjects(exists ? app.projects : [...app.projects, result.project]);
    }
    const app = useApp.getState();
    app.setActiveProject(project.id);
    setChannelDevRepoPath(repo);
    setChannelDevProjectId(project.id);
    return project.id;
  }

  async function openChannelDev(
    tool: ChannelDevTool,
    room: Room | null = selectedRoom,
    repoPath?: string,
  ) {
    if (!status.devMode || !room || room.kind !== "room" || room.repos.length === 0) return;
    setChannelDevBusy(true);
    try {
      await resolveChannelProject(room, repoPath);
      if (tool !== "terminal") useApp.getState().setSidebar(tool);
      setChannelDevTool(tool);
      setPane("chat");
      setDrawerOpen(false);
    } catch (cause) {
      useApp.getState().notify(
        "error",
        cause instanceof Error ? cause.message : "Não foi possível abrir o projeto do canal.",
      );
    } finally {
      setChannelDevBusy(false);
    }
  }

  /** Private sessions are part of Mensagens and only for dev people. */
  async function openChannelSessions(
    room: Room | null = selectedRoom,
    repoPath?: string,
    target: { chatId?: string; botId?: string } | null = null,
  ) {
    if (!status.devMode || !room || room.kind !== "room" || room.repos.length === 0) return;
    setChannelDevBusy(true);
    try {
      await resolveChannelProject(room, repoPath);
      localStorage.setItem(channelModeKey(room.id), "sessions");
      setChannelDevTool(null);
      setChannelDevTarget(target);
      setMessageMode("sessions");
      setPane("chat");
      setDrawerOpen(false);
    } catch (cause) {
      useApp.getState().notify(
        "error",
        cause instanceof Error ? cause.message : "Não foi possível abrir as sessões do canal.",
      );
    } finally {
      setChannelDevBusy(false);
    }
  }

  function channelModeKey(roomId: string): string {
    return `jeff:channel-mode:${roomId}`;
  }

  function savedChannelMode(room: Room): "channel" | "sessions" {
    if (!status.devMode || room.kind !== "room" || room.repos.length === 0) return "channel";
    return localStorage.getItem(channelModeKey(room.id)) === "sessions" ? "sessions" : "channel";
  }

  function selectThread(chatId: string | null) {
    if (!chatId) {
      changeMessageMode("channel");
      return;
    }
    const projectId = channelDevProjectId;
    if (!projectId) return;
    useChats.getState().setActiveChat(projectId, chatId);
    useChats.getState().touchConversation(projectId, chatId);
    useApp.getState().markChatNotificationsRead(chatId);
    setChannelDevTarget({ chatId });
    setMessageMode("sessions");
    setPane("chat");
    setDrawerOpen(false);
  }

  function changeMessageMode(mode: "channel" | "sessions") {
    if (selectedRoom) localStorage.setItem(channelModeKey(selectedRoom.id), mode);
    if (mode === "sessions") {
      void openChannelSessions();
      return;
    }
    setMessageMode("channel");
    setChannelDevTool(null);
    setChannelDevTarget(null);
  }

  useEffect(() => {
    const room = selectedRoom;
    if (!room || room.kind !== "room" || loadedModeRoom.current === room.id) return;
    loadedModeRoom.current = room.id;
    const mode = savedChannelMode(room);
    localStorage.setItem(channelModeKey(room.id), mode);
    setMessageMode(mode);
    if (mode === "sessions") void openChannelSessions(room);
  }, [selectedRoom?.id]);

  // A native push opened the app: land on the room, or on the exact dev chat.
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
          await openChannelSessions(target, project.root, { chatId: detail.chatId, botId: detail.botId });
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
    options: Partial<Pick<MobileDrawerRow, "hint" | "badge" | "active" | "danger">> = {},
  ): MobileDrawerRow {
    return { id, label, icon, onSelect, ...options };
  }

  function toggleDrawerCategory(id: string) {
    usePrefs.getState().update({
      sidebarCategories: { ...openDrawerCategories, [id]: openDrawerCategories[id] === false },
    });
  }

  function drawerChannelRow(room: Room, depth = 0): MobileDrawerRow {
    return {
      id: `room-${room.id}`,
      label: room.name,
      icon: <Icon name="channel" size={16} />,
      depth,
      active: pane === "chat" && selectedRoomId === room.id,
      onSelect: () => openRoom(room),
      trailing: isAdmin ? (
        <button
          type="button"
          className="m-drawer__gear"
          aria-label={`Opções de ${room.name}`}
          onClick={() => {
            closeDrawer();
            onEditChannel(room);
          }}
        >
          <Icon name="cog" size={16} className="m-drawer__gearicon" />
        </button>
      ) : undefined,
    };
  }

  function drawerCategoryRow(category: ChannelCategory, categoryRooms: Room[]): MobileDrawerRow {
    const open = openDrawerCategories[category.id] !== false;
    return {
      id: `category-${category.id}`,
      label: category.name,
      icon: <CategoryGlyph category={category} size={20} />,
      hint: `${categoryRooms.length} ${categoryRooms.length === 1 ? "canal" : "canais"}`,
      onSelect: () => toggleDrawerCategory(category.id),
      trailing: (
        <>
          <Icon name="chevronDown" size={14} className={`m-drawer__chevron${open ? " is-open" : ""}`} />
          {isAdmin ? (
            <>
              <button
                type="button"
                className="m-drawer__add"
                aria-label={`Novo canal em ${category.name}`}
                onClick={() => {
                  closeDrawer();
                  onCreateChannel(category.id);
                }}
              >
                <Icon name="plus" size={16} />
              </button>
              <button
                type="button"
                className="m-drawer__gear"
                aria-label={`Opções de ${category.name}`}
                onClick={() => {
                  closeDrawer();
                  onRenameCategory(category);
                }}
              >
                <Icon name="cog" size={16} />
              </button>
            </>
          ) : null}
        </>
      ),
    };
  }

  const drawerNeedle = drawerQuery.trim().toLowerCase();
  const inDrawer = (text: string) => !drawerNeedle || text.toLowerCase().includes(drawerNeedle);
  const drawerChannels = rooms.filter((room) => room.kind === "room" && inDrawer(room.name));
  const drawerUncategorized = drawerChannels.filter((room) => !room.categoryId);
  const drawerCategorized = categories
    .map((category) => ({ category, rooms: drawerChannels.filter((room) => room.categoryId === category.id) }))
    .filter((group) => group.rooms.length > 0 || !drawerNeedle);
  const drawerDms = rooms.filter((room) => {
    if (room.kind !== "dm" || room.members.some((member) => member.kind === "bot")) return false;
    const other = room.members.find((member) => member.id !== me?.id);
    return inDrawer(other?.name || room.name);
  });
  const drawerCreateMenu = isAdmin ? (
    <Menu
      align="end"
      label="Criar no workspace"
      trigger={
        <button type="button" className="m-drawer__add" aria-label="Criar canal ou categoria">
          <Icon name="plus" size={16} />
        </button>
      }
    >
      <MenuItem
        icon="channel"
        onSelect={() => {
          closeDrawer();
          onCreateChannel(null);
        }}
      >
        Novo canal
      </MenuItem>
      <MenuItem
        icon="layers"
        onSelect={() => {
          closeDrawer();
          onCreateCategory();
        }}
      >
        Nova categoria
      </MenuItem>
    </Menu>
  ) : undefined;

  const drawerSections: MobileDrawerSection[] = [
    {
      id: "nav",
      rows: [
        drawerRow("home", "Início", <Home className="m-drawer__glyph" />, () => selectTab("home"), { active: pane === "root" && tab === "home" }),
        drawerRow("conversas", "Conversas", <MessageSquare className="m-drawer__glyph" />, () => selectTab("conversas"), { active: (pane === "root" || pane === "chat") && tab === "conversas", badge: roomUnread }),
        drawerRow("alertas", "Alertas", <JeffBell className="m-drawer__glyph" />, () => selectTab("alertas"), { active: pane === "root" && tab === "alertas", badge: unread }),
        drawerRow("tasks", "Tarefas", <Rows3 className="m-drawer__glyph" />, () => openTool("tasks"), { active: pane === "tasks" }),
        drawerRow("calendar", "Calendário", <Timer className="m-drawer__glyph" />, () => openTool("calendar"), { active: pane === "calendar" }),
        drawerRow("drive", "Drive", <HardDrive className="m-drawer__glyph" />, () => openTool("drive"), { active: pane === "drive" }),
        drawerRow("wiki", "Wiki", <BookOpen className="m-drawer__glyph" />, () => openTool("wiki"), { active: pane === "wiki" }),
      ],
    },
    {
      id: "channels",
      label: "Canais",
      action: drawerCreateMenu,
      note: drawerChannels.length === 0 ? (drawerQuery ? "Nenhum canal encontrado." : "Nenhum canal ainda.") : undefined,
      rows: [
        ...drawerUncategorized.map((room) => drawerChannelRow(room)),
        ...drawerCategorized.flatMap(({ category, rooms: categoryRooms }) => {
          const open = openDrawerCategories[category.id] !== false;
          return [
            drawerCategoryRow(category, categoryRooms),
            ...(open ? categoryRooms.map((room) => drawerChannelRow(room, 1)) : []),
          ];
        }),
      ],
    },
    {
      id: "dms",
      label: "Mensagens diretas",
      note: drawerDms.length === 0 ? "Suas conversas com pessoas aparecem aqui." : undefined,
      rows: drawerDms.length
        ? drawerDms.map((room) => {
            const other = room.members.find((member) => member.id !== me?.id);
            return {
              id: `dm-${room.id}`,
              label: other?.name || room.name,
              icon: <span className="m-drawer__face">{faceOf(other, 24)}</span>,
              hint: "Conversa direta",
              active: pane === "chat" && selectedRoomId === room.id,
              onSelect: () => openRoom(room),
            };
          })
        : [],
    },
  ];

  function rootScreen() {
    if (tab === "home") {
      return (
        <div className="m-screen m-screen--home">
          <MobileScreenHeader
            variant="workspace"
            lead={
              <MobileWorkspaceButton
                logo={workspaceLogo}
                name={teamName}
                meta={`${memberCount} ${memberCount === 1 ? "membro" : "membros"}`}
                onClick={openDrawer}
                compact
              />
            }
            actions={
              <MobileIconButton icon={Search} label="Buscar" onClick={() => setPane("search")} />
            }
          />
          <div className="m-scroll m-scroll--dash">
            <HomeDashboard
              project={boardProject}
              rooms={rooms}
              bots={bots}
              me={me}
              userName={userName}
              activeAgents={activeAgents}
              onOpenAgent={(bot) => void openAgent(bot)}
              onInviteUser={onInvite}
              onOpenCalendar={() => openTool("calendar")}
            />
            <div className="m-scroll__end" />
          </div>
        </div>
      );
    }
    if (tab === "alertas") {
      return (
        <AlertsScreen
          onMenu={openDrawer}
          onOpen={(notification) => onOpenNotification(notification)}
        />
      );
    }
    if (tab === "voce") {
      return (
        <YouScreen
          user={user}
          userName={userName}
          userFace={userFace}
          userStatus={userStatus}
          workspaceName={teamName}
          workspaceLogo={workspaceLogo}
          memberCount={memberCount}
          agentCount={bots.length}
          projectRoot={status.workspaceRoot}
          onOpenSettings={openSettings}
          onMenu={openDrawer}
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
        onEditAgent={onEditAgent}
        onCreateChannel={onCreateChannel}
        onCreateCategory={onCreateCategory}
        onEditChannel={onEditChannel}
        onRenameCategory={onRenameCategory}
        onOpenSearch={() => setPane("search")}
      />
    );
  }

  function channelViewTabs() {
    if (!status.devMode || selectedRoom?.kind !== "room" || selectedRoom.repos.length === 0) return null;
    const repo = channelDevRepoPath || selectedRoom.repos[0];
    const aux = CHANNEL_DEV_TOOLS.filter(
      (tool) => tool.id !== "terminal" && (!tool.feature || featureEnabled(workspaceFeatures, tool.feature)),
    );
    return (
      <>
        {channelDevProjectId ? (
          <ThreadStrip
            projectId={channelDevProjectId}
            selectedChatId={messageMode === "sessions" ? channelDevTarget?.chatId ?? useChats.getState().byProject[channelDevProjectId]?.activeChatId ?? null : null}
            onSelect={selectThread}
          />
        ) : null}
        <div className="m-view-tabs" aria-label="Abas e ferramentas do canal">
        <button
          type="button"
          className={`m-view-tab${messageMode === "channel" ? " is-active" : ""}`}
          aria-pressed={messageMode === "channel"}
          onClick={() => changeMessageMode("channel")}
        >
          <Icon name="message" size={16} />
          <span>Canal</span>
        </button>
        {aux.length > 0 ? <span className="m-view-tabs__sep" aria-hidden="true" /> : null}
        {aux.map((tool) => (
          <button
            key={tool.id}
            type="button"
            className={`m-view-tab m-view-tab--aux${channelDevTool === tool.id ? " is-active" : ""}`}
            aria-label={tool.label}
            aria-pressed={channelDevTool === tool.id}
            title={tool.label}
            disabled={channelDevBusy}
            onClick={() => void openChannelDev(tool.id)}
          >
            <Icon name={tool.icon} size={18} />
          </button>
        ))}
        {selectedRoom.repos.length > 1 ? (
          <Menu
            align="end"
            label="Repositório do canal"
            trigger={
              <button type="button" className="m-view-tab m-view-tab--repo" disabled={channelDevBusy}>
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
                setChannelDevRepoPath(path);
                setChannelDevProjectId(null);
                if (messageMode === "sessions") void openChannelSessions(selectedRoom, path);
              }}
              options={selectedRoom.repos.map((path) => ({
                value: path,
                label: path.split("/").pop() || path,
              }))}
            />
          </Menu>
        ) : null}
      </div>
      </>
    );
  }

  function pushedScreen() {
    if (channelDevTool) {
      const project = projects.find((item) => item.id === channelDevProjectId);
      if (!project) {
        return (
          <div className="m-screen">
            <MobileScreenHeader title="Dev" onBack={() => setChannelDevTool(null)} backLabel="Voltar ao canal" />
            <MobileEmpty title="Repositório indisponível">O canal não tem um projeto acessível.</MobileEmpty>
          </div>
        );
      }
      if (!layoutReady) {
        return (
          <div className="m-screen">
            <MobileScreenHeader title="Abrindo…" onBack={() => setChannelDevTool(null)} backLabel="Voltar ao canal" />
            <MobileEmpty title="Carregando o projeto">Buscando abas e sessões do repositório.</MobileEmpty>
          </div>
        );
      }
      return (
        <ChannelDevMobile
          project={project}
          tool={channelDevTool}
          onBack={() => setChannelDevTool(null)}
          onBackRef={channelDevBack}
        />
      );
    }
    if (pane === "chat") {
      if (!selectedRoom) {
        return (
          <div className="m-screen">
            <MobileScreenHeader title="Conversa" onBack={() => setPane("root")} />
            <MobileEmpty title="Nenhuma conversa aberta">Escolha um canal ou uma pessoa.</MobileEmpty>
          </div>
        );
      }
      if (messageMode === "sessions") {
        const project = projects.find((item) => item.id === channelDevProjectId);
        if (!project || !layoutReady) {
          return (
            <div className="m-screen">
              <MobileScreenHeader title="Threads" onBack={() => changeMessageMode("channel")} backLabel="Voltar ao canal" />
              <MobileEmpty title="Abrindo…">Carregando as threads do repo.</MobileEmpty>
            </div>
          );
        }
        return (
          <ChannelSessionsMobile
            project={project}
            category={
              selectedRoom.kind === "room"
                ? categories.find((item) => item.id === selectedRoom.categoryId) ?? null
                : null
            }
            initialChatId={channelDevTarget?.chatId}
            initialBotId={channelDevTarget?.botId}
            onBack={() => changeMessageMode("channel")}
            onBackRef={channelSessionsBack}
            viewTabs={channelViewTabs()}
          />
        );
      }
      return (
        <ChatScreen
          room={selectedRoom}
          agent={agent}
          me={me}
          people={people}
          messages={messages}
          title={roomTitle}
          subtitle={roomSubtitle}
          category={
            selectedRoom.kind === "room"
              ? categories.find((item) => item.id === selectedRoom.categoryId) ?? null
              : null
          }
          draft={draft}
          models={models}
          welcome={welcome}
          onBack={() => setPane("root")}
          onDraft={onDraft}
          onSend={onSend}
          onConnectAI={onConnectAI}
          onAgentUpdated={onAgentUpdated}
          onOpenChannelAgents={onOpenChannelAgents}
          onOpenChannelRepos={onOpenChannelRepos}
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
        <div className="m-screen">
          <MobileScreenHeader
            title={SECTION_LABEL[settingsSection]}
            subtitle="Configurações"
            onBack={() => setPane("root")}
            backLabel="Voltar"
          />
          <div className="m-settingsects" role="tablist" aria-label="Seções de configurações">
            {(Object.keys(SECTION_LABEL) as Section[]).map((section) => (
              <button
                key={section}
                type="button"
                role="tab"
                aria-selected={settingsSection === section}
                className={settingsSection === section ? "is-active" : undefined}
                onClick={() => setSettingsSection(section)}
              >
                {SECTION_LABEL[section]}
              </button>
            ))}
          </div>
          <div className="m-pushed__body m-settingsbody">
            <SettingsView
              user={user}
              projectId={boardProject.id}
              section={settingsSection}
              onSection={setSettingsSection}
              embedded
              compact
            />
          </div>
        </div>
      );
    }
    if (pane === "search") {
      return (
        <div className="m-screen">
          <MobileScreenHeader title="Buscar" subtitle="Canais, mensagens, tarefas e pessoas" onBack={() => setPane("root")} backLabel="Fechar busca" />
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
                if (view === "home") {
                  setTab("home");
                  onView("home");
                } else if (view === "tasks" || view === "calendar" || view === "drive" || view === "wiki") {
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
    const titles: Record<Exclude<MobilePane, "root" | "chat" | "settings" | "search" | "dev">, string> = {
      tasks: "Tarefas",
      calendar: "Calendário",
      drive: "Drive",
      wiki: "Wiki",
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
      ) : pane === "drive" ? (
        <DrivePanel project={driveProject} />
      ) : (
        <WikiPanel project={boardProject} />
      );
    const view = pane as Exclude<MobilePane, "root" | "chat" | "settings" | "search" | "dev">;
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
    if ((event.target as HTMLElement).closest(".m-view-tabs, .m-chatsearch, .m-segmented, .m-settingsects")) return;
    const touch = event.touches[0];
    if (!touch) return;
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
        {pane === "root" ? (
          <>
            {rootScreen()}
            <MobileYouBar
              userFace={userFace}
              userName={userName}
              userStatus={userStatus}
              unread={unread}
              onOpenAlerts={() => selectTab("alertas")}
              onOpenSettings={() => openSettings("general")}
              onOpenProfile={() => selectTab("voce")}
            />
          </>
        ) : (
          pushedScreen()
        )}
      </div>
      <MobileDrawer
        open={drawerOpen}
        onClose={closeDrawer}
        title={teamName}
        meta={`${memberCount} ${memberCount === 1 ? "membro" : "membros"} · ${bots.length} ${bots.length === 1 ? "agente" : "agentes"}`}
        mark={<img src={workspaceLogo} alt="" draggable={false} />}
        sections={drawerSections}
        children={
          <div className="m-drawer__search">
            <Search className="m-drawer__searchicon" />
            <input
              value={drawerQuery}
              onChange={(event) => setDrawerQuery(event.target.value)}
              placeholder="Buscar canais e pessoas"
              aria-label="Buscar canais e pessoas"
              inputMode="search"
            />
            {drawerQuery ? (
              <button type="button" className="m-drawer__searchclear" onClick={() => setDrawerQuery("")} aria-label="Limpar busca">
                <Icon name="close" size={14} />
              </button>
            ) : null}
          </div>
        }
        footer={
          <MobileYouBar
            userFace={userFace}
            userName={userName}
            userStatus={userStatus}
            unread={unread}
            onOpenAlerts={() => selectTab("alertas")}
            onOpenSettings={() => openSettings("general")}
            onOpenProfile={() => selectTab("voce")}
          />
        }
      />
    </div>
  );
}
