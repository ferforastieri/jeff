import { Fragment, Suspense, lazy, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Avatar,
  Button,
  Card,
  Checkbox,
  Chip,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Icon,
  Input,
  ListRow,
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuRadioGroup,
  MenuSeparator,
  Message,
  MessageText,
  SearchField,
  Select,
  type IconName,
} from "faang-ui";
import { PixelSpinner } from "@jeff/ui";
import DiscordMessages from "../rooms/DiscordMessages";
import ConversationToolBar from "../conversations/components/ConversationToolBar";
import type { AgentAttachment } from "../conversations/components/AgentComposer";
import { streamRoomEvents } from "../rooms/stream";
import { api, type OnboardingStatus, type Project, type Repository, type User, type WorkspaceLayout, type SchemaTable } from "../../shared/api";
import { useApp, type AppNotification, type Tab } from "../../app/store";
import { SettingsView, type Section } from "../settings/components/JeffSettings";
import {
  channelsApi,
  roomsApi,
  type ChannelCategory,
  type Principal,
  type Room,
  type RoomMessage,
} from "../rooms/api";
import { formatTime } from "../../shared/time";
import { basename, quoteIdentifier, sanitizeBranchName } from "../../shared/lib";
import { WORKSPACE_FACE, faceOf, personName } from "./face";
import { modelSelectOptions, useAI } from "../providers/store";
import { avatarFor, type BotAvatar as BotAvatarName } from "../agents/avatars";
import Board from "../rooms/Board";
import { AgentComposer } from "../conversations/components/AgentComposer";
import SidebarHeader from "../../app/components/SidebarHeader";
import { CategoryGlyph, ChannelGlyph, TagIconMark } from "./WorkspaceGlyph";
import IconUploadField from "./IconUploadField";
import WorkspaceMenu, { WorkspaceMenuSky } from "./WorkspaceMenu";
import ChannelFilesPanel from "./ChannelFilesPanel";
import LiveAgentCard from "./LiveAgentCard";
import AgentAppearancePicker from "./AgentAppearancePicker";
import { EditAgentDialog, EditPersonDialog, InviteUserDialog } from "./TeamDialogs";
import WorkspaceSearch from "./WorkspaceSearch";
import CalendarPanel from "./CalendarPanel";
import { AGENT_ROLE_GROUPS, agentRoleById, type AgentRole } from "./agentRoles";
import BotAvatar from "../agents/components/BotAvatar";
import SidebarJeffs from "../../shared/ui/SidebarJeffs";
import { MEMBER_STATUS_LABEL, type MemberStatus } from "../../shared/ui/presence";
import { PresenceLine, PresenceMark } from "../../shared/ui/PresenceLine";
import { usePrefs } from "../../shared/prefs";
import { useConfirm } from "../../shared/ui/confirm";
import { useChats, type ProjectChats } from "../conversations/store";
import { useWorkspacePersistence } from "../projects/hooks/useWorkspacePersistence";
import { animateReorder } from "../../shared/ui/animateReorder";
import NotificationBell from "../notifications/components/NotificationBell";
import { useNotificationStream } from "../notifications/stream";
import { useJeffDrafts } from "../agents/drafts";
import { ThemeToggle } from "../../shared/ui/ThemeToggle";
import { useIsMobile } from "../../shared/ui/useIsMobile";
import WorkspaceMobile from "./mobile/WorkspaceMobile";
import ChannelEditDialog from "./ChannelEditDialog";
import SessionsChat from "./SessionsChat";
import { featureEnabled, useSettings } from "../settings/store";

const ExplorerPanel = lazy(() => import("../../features/explorer/components/ExplorerPanel"));
const DatabasesPanel = lazy(() => import("../../features/databases/components/DatabasesPanel"));
const EditorPanel = lazy(() => import("../../features/editor/components/EditorPanel"));
const DbPanelTab = lazy(() => import("../../features/databases/components/DbPanelTab"));
const BotBrowserPanel = lazy(() => import("../rooms/BotBrowserPanel"));
const TerminalPanel = lazy(() => import("../terminal/components/TerminalPanel"));

type View = "chat" | "tasks" | "calendar";
type RightView = "team" | "files" | "generated" | "db";

function isView(value: string | undefined): value is View {
  return value === "chat" || value === "tasks" || value === "calendar";
}

interface NavItem {
  id: string;
  label: string;
  icon: IconName;
  view: View;
}

/** The channel list is the navigation now; the settings menu holds the rest. */
const NAV_ITEMS: NavItem[] = [];

const NAV_DEFAULT = NAV_ITEMS.map((item) => item.id);


interface Props {
  status: OnboardingStatus;
  onStatusChange?: (status: OnboardingStatus) => void;
}

export default function Workspace({ status, onStatusChange }: Props) {
  const aiModels = useAI((state) => state.models);
  const aiConfig = useAI((state) => state.config);
  const aiModelsLoading = useAI((state) => state.loadingModels);
  const loadAIModels = useAI((state) => state.loadModels);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [selectedRoomId, setSelectedRoomId] = useState(
    status.workspaceState?.roomId || "",
  );
  const [me, setMe] = useState<Principal | null>(null);
  const [bots, setBots] = useState<Principal[]>([]);
  const [messages, setMessages] = useState<RoomMessage[]>([]);
  const [chatQuery, setChatQuery] = useState("");
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [linkOnly, setLinkOnly] = useState(false);
  const [view, setView] = useState<View>(
    isView(status.workspaceState?.view) ? status.workspaceState.view : "chat",
  );
  const [workspaceMenuSection, setWorkspaceMenuSection] = useState<Section | null>(null);
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const workspaceMenuTrigger = useRef<HTMLButtonElement>(null);
  const [channelOpen, setChannelOpen] = useState(false);
  const [databaseOpen, setDatabaseOpen] = useState(false);
  const [channelEdit, setChannelEdit] = useState<Room | null>(null);
  const [agentOpen, setAgentOpen] = useState(false);
  const [reposOpen, setReposOpen] = useState(false);
  const [repoQuery, setRepoQuery] = useState("");
  const [repoBusy, setRepoBusy] = useState(false);
  const [repoLoading, setRepoLoading] = useState(false);
  const [repoLoaded, setRepoLoaded] = useState(false);
  const [repoError, setRepoError] = useState("");
  const [availableRepos, setAvailableRepos] = useState<Repository[]>([]);
  const [draftRepos, setDraftRepos] = useState<string[]>([]);
  const [channelAgentsOpen, setChannelAgentsOpen] = useState(false);
  const [draftAgents, setDraftAgents] = useState<string[]>([]);
  const [agentsBusy, setAgentsBusy] = useState(false);
  const [agentsError, setAgentsError] = useState("");
  const [channelName, setChannelName] = useState("");
  const [channelTopic, setChannelTopic] = useState("");
  const [channelIcon, setChannelIcon] = useState("");
  const [channelRepos, setChannelRepos] = useState<string[]>([]);
  const [channelRepoQuery, setChannelRepoQuery] = useState("");
  const [channelCategoryId, setChannelCategoryId] = useState<string | null>(null);
  const [channelMembers, setChannelMembers] = useState<string[]>([]);
  const [categories, setCategories] = useState<ChannelCategory[]>([]);
  const [categoryOpen, setCategoryOpen] = useState(false);
  const [categoryName, setCategoryName] = useState("");
  const [categoryIcon, setCategoryIcon] = useState("");
  const [categoryChannels, setCategoryChannels] = useState<string[]>([]);
  const [draggedChannel, setDraggedChannel] = useState<string | null>(null);
  const [overChannel, setOverChannel] = useState<{ id: string; where: "before" | "after" } | null>(null);
  const [draggedCategory, setDraggedCategory] = useState<string | null>(null);
  const [overCategory, setOverCategory] = useState<{ id: string; where: "before" | "after" } | null>(null);
  const [sidebarMenu, setSidebarMenu] = useState<{ x: number; y: number } | null>(null);
  const [renamingCategory, setRenamingCategory] = useState<ChannelCategory | null>(null);
  const [renameCategoryName, setRenameCategoryName] = useState("");
  const [renameCategoryIcon, setRenameCategoryIcon] = useState("");
  const [agentName, setAgentName] = useState("");
  const [agentAvatar, setAgentAvatar] = useState<BotAvatarName>("jeff-logo");
  const [agentColor, setAgentColor] = useState("#5AA8FF");
  const [agentPersona, setAgentPersona] = useState("");
  const [agentEngine, setAgentEngine] = useState("opencode");
  const [agentModel, setAgentModel] = useState("");
  const [agentEffort, setAgentEffort] = useState("");
  const [agentChannels, setAgentChannels] = useState<string[]>([]);
  const [agentRoleId, setAgentRoleId] = useState("");
  const [teamUsers, setTeamUsers] = useState<User[]>([]);
  const [teamPrincipals, setTeamPrincipals] = useState<Principal[]>([]);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [personEdit, setPersonEdit] = useState<User | null>(null);
  const [agentEdit, setAgentEdit] = useState<Principal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const prefs = usePrefs((state) => state.prefs);
  const updatePrefs = usePrefs((state) => state.update);
  const savedNav = Array.isArray(prefs.navOrder) ? prefs.navOrder : NAV_DEFAULT;
  const navOrder = [
    ...savedNav.filter((id) => NAV_DEFAULT.includes(id)),
    ...NAV_DEFAULT.filter((id) => !savedNav.includes(id)),
  ];
  const userStatus = (prefs.userStatus ?? "online") as MemberStatus;
  const openSections = {
    channels: prefs.sidebarSections?.channels !== false,
    dms: prefs.sidebarSections?.dms !== false,
  };
  const openCategories = prefs.sidebarCategories ?? {};
  const SECTION_DEFAULT = ["channels", "dms"] as const;
  type SectionId = (typeof SECTION_DEFAULT)[number];
  const savedSections = (prefs.sidebarSectionOrder ?? []).filter(
    (id): id is SectionId => SECTION_DEFAULT.includes(id as SectionId),
  );
  const sectionOrder: SectionId[] = [
    ...savedSections,
    ...SECTION_DEFAULT.filter((id) => !savedSections.includes(id)),
  ];
  const [draggedSection, setDraggedSection] = useState<SectionId | null>(null);
  const [sectionMark, setSectionMark] = useState<{ id: SectionId; where: "before" | "after" } | null>(null);
  const [draggedNav, setDraggedNav] = useState<string | null>(null);
  const [overNav, setOverNav] = useState<{ id: string; where: "before" | "after" } | null>(null);
  const [rightOpen, setRightOpen] = useState(true);
  const [rightView, setRightView] = useState<RightView>("team");
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [threadTarget, setThreadTarget] = useState<{ chatId?: string; botId?: string } | null>(null);
  const [activeAgents, setActiveAgents] = useState<import("../rooms/api").AgentActivity[]>([]);
  const [toolActivity, setToolActivity] = useState({ browser: false, terminal: false, files: false });
  const [liveText, setLiveText] = useState("");
  const [liveThinking, setLiveThinking] = useState("");
  const [liveTool, setLiveTool] = useState("");
  const [liveActorId, setLiveActorId] = useState("");
  const [liveRun, setLiveRun] = useState(false);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalActivity, setTerminalActivity] = useState(0);
  const [gitBranch, setGitBranch] = useState<{ current: string; branches: string[] } | null>(null);
  const [branchBusy, setBranchBusy] = useState(false);
  const [branchPickerOpen, setBranchPickerOpen] = useState(false);
  const [branchFilter, setBranchFilter] = useState("");
  const liveTimers = useRef<Record<string, number>>({});
  const lastTerminalEvent = useRef(Date.now());
  const [loading, setLoading] = useState(true);
  const [channelRepoRoomId, setChannelRepoRoomId] = useState<string | null>(null);
  const [channelRepoProjectId, setChannelRepoProjectId] = useState<string | null>(null);
  const [channelRepoRepoPath, setChannelRepoRepoPath] = useState<string | null>(null);
  const [channelRepoBusy, setChannelRepoBusy] = useState(false);
  const [sessionsReady, setSessionsReady] = useState(false);
  const [sessionsLayout, setSessionsLayout] = useState<WorkspaceLayout | null>(null);
  const [sessionsEpoch, setSessionsEpoch] = useState(0);
  const [editorTarget, setEditorTarget] = useState<{ tabId: string; path: string; line?: number } | null>(null);
  const [dbTarget, setDbTarget] = useState<{ profileId: string; table: SchemaTable; driver: string } | null>(null);
  const workspaceFeatures = useSettings((state) => state.workspaceFeatures);
  const projects = useApp((state) => state.projects);
  const workspaceTabs = useApp((state) => state.tabs);
  const bottom = useRef<HTMLDivElement>(null);
  const workspaceLogo = status.workspaceLogo || WORKSPACE_FACE;
  const user = useApp((state) => state.user);
  const notifications = useApp((state) => state.notifications);
  const hydrateNotifications = useApp((state) => state.hydrateNotifications);
  const markRoomNotificationsRead = useApp((state) => state.markRoomNotificationsRead);
  const roomUnread = useMemo(() => {
    const counts = new Map<string, number>();
    for (const notification of notifications) {
      if (!notification.read && notification.roomId) {
        counts.set(notification.roomId, (counts.get(notification.roomId) ?? 0) + 1);
      }
    }
    return counts;
  }, [notifications]);
  const confirm = useConfirm();
  const mobile = useIsMobile();

  useNotificationStream({ onOpened: openInboxItem });

  useEffect(() => {
    let cancelled = false;
    void api
      .notifications()
      .then((items) => {
        if (!cancelled) hydrateNotifications(items);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [hydrateNotifications]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      try {
        const [channelList, principals, categoryList, team] = await Promise.all([
          channelsApi.list(),
          roomsApi.principals(),
          channelsApi.categories(),
          status.isAdmin
            ? api.teamPrincipals()
            : Promise.resolve({ principals: [] as Principal[] }),
        ]);
        if (cancelled) return;
        setMe(principals.me);
        setBots(principals.bots);
        setRooms(channelList.rooms);
        setCategories(categoryList.categories);
        setTeamPrincipals(team.principals);

        const all = channelList.rooms;
        const requested = status.workspaceState?.roomId;
        const selected =
          all.find((room) => room.id === requested) ??
          all.find(
            (room) => room.kind === "dm" && room.members.some((member) => member.id === status.agentId),
          ) ??
          all[0];
        setSelectedRoomId(selected?.id ?? "");
        setActiveThreadId(null);
        setRightView("team");
        setError("");
      } catch (cause) {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : "Não foi possível carregar o workspace.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [status.agentId, status.workspaceState?.roomId]);

  const allRooms = rooms;
  const selectedRoom = useMemo(
    () => allRooms.find((room) => room.id === selectedRoomId) ?? null,
    [allRooms, selectedRoomId],
  );
  const selectedChannelAgents = useMemo(
    () =>
      selectedRoom?.kind === "room"
        ? selectedRoom.members.filter((member) => member.kind === "bot")
        : [],
    [selectedRoom],
  );
  const activeChannelRepo =
    selectedRoom?.kind === "room" ? channelRepoFor(selectedRoom) : "";
  const auxTitle = rightView === "generated" ? "Gerados" : rightView === "files" ? "Explorer" : "Databases";
  const auxIcon: IconName = rightView === "generated" ? "document" : rightView === "files" ? "file" : "database";
  const sessionsProject = projects.find((project) => project.id === channelRepoProjectId) ?? null;
  const editorTab = editorTarget
    ? workspaceTabs.find((tab) => tab.id === editorTarget.tabId) ?? null
    : null;
  const boardProject: Project = useMemo(
    () => ({
      id: selectedRoom?.projectId || status.projectId,
      name: status.teamName || "Workspace",
      root: "",
      color: "#0063D1",
      createdAt: "",
      updatedAt: "",
    }),
    [selectedRoom?.projectId, status.projectId, status.teamName],
  );
  // the silent workspace project so every configured root is in one place.
  const draftKey = `${status.projectId}:slack:${selectedRoomId || "chat"}`;
  const draft = useJeffDrafts((state) => state.drafts[draftKey] ?? "");
  const setDraft = useJeffDrafts((state) => state.setDraft);
  const clearDraft = useJeffDrafts((state) => state.clearDraft);
  const repoOptions = useMemo(() => {
    const map = new Map<string, Repository>();
    for (const repo of availableRepos) map.set(repo.path, repo);
    for (const path of draftRepos) {
      if (!map.has(path)) {
        map.set(path, { name: path.split("/").pop() || path, path, root: "", relative: "" });
      }
    }
    const needle = repoQuery.trim().toLowerCase();
    return [...map.values()].filter(
      (repo) => !needle || `${repo.name} ${repo.path}`.toLowerCase().includes(needle),
    );
  }, [availableRepos, draftRepos, repoQuery]);
  const agent = useMemo(() => {
    if (!selectedRoom) return bots[0] ?? null;
    if (selectedRoom.kind === "dm") {
      const member = selectedRoom.members.find((item) => item.kind === "bot");
      const bot = member ? bots.find((item) => item.id === member.id) ?? member : undefined;
      if (bot) return bot;
    }
    const byLead = selectedRoom.leadId
      ? bots.find((item) => item.id === selectedRoom.leadId)
      : undefined;
    const member = selectedRoom.members.find((item) => item.kind === "bot");
    return byLead
      ?? (member ? bots.find((item) => item.id === member.id) ?? member : undefined)
      ?? bots[0]
      ?? null;
  }, [selectedRoom, bots]);

  const userName =
    status.displayName.trim().split(/\s+/)[0] ||
    me?.name ||
    "você";
  const userFace = me ? faceOf({ ...me, name: userName }, 28) : null;

  const people = useMemo(() => {
    const map = new Map<string, Principal>();
    if (me) map.set(me.id, me);
    for (const bot of bots) map.set(bot.id, bot);
    for (const room of allRooms) {
      for (const member of room.members) map.set(member.id, member);
    }
    return map;
  }, [allRooms, bots, me]);

  const teamMembers = useMemo(() => {
    const visibleUsers = [...teamUsers];
    if (me && me.userId !== null && !visibleUsers.some((user) => user.id === me.userId)) {
      visibleUsers.push({
        id: me.userId,
        username: me.handle,
        createdAt: "",
        role: status.isAdmin ? "admin" : "member",
        displayName: userName,
        activity: "",
      });
    }
    const byUser = new Map<number, Principal>();
    for (const principal of teamPrincipals) {
      if (principal.userId !== null) byUser.set(principal.userId, principal);
    }
    const members = [
      ...visibleUsers.map((user) => {
        const self = user.id === me?.userId;
        const presence: MemberStatus = self ? userStatus : "offline";
        const principal = self ? me : byUser.get(user.id) ?? null;
        return {
          key: `user:${user.id}`,
          name: user.displayName || user.username,
          meta: "",
          status: presence,
          statusText: MEMBER_STATUS_LABEL[presence],
          kind: "human" as const,
          user,
          bot: null as Principal | null,
          principal,
          tags: principal?.tags ?? [],
          tagIcons: principal?.tagIcons ?? ({} as Record<string, string>),
        };
      }),
      ...bots.map((bot) => {
        const activity = activeAgents.find((item) => item.agentId === bot.id);
        const presence: MemberStatus = activity ? "working" : "online";
        return {
          key: `bot:${bot.id}`,
          name: bot.name,
          meta: "",
          status: presence,
          statusText: activity ? `Trabalhando · #${activity.roomName}` : "Online",
          kind: "bot" as const,
          user: null,
          bot,
          principal: bot,
          tags: bot.tags ?? [],
          tagIcons: bot.tagIcons ?? ({} as Record<string, string>),
        };
      }),
    ];
    return members.sort((a, b) => a.name.localeCompare(b.name));
  }, [activeAgents, bots, me, status.agentId, status.isAdmin, teamPrincipals, teamUsers, userName, userStatus]);

  // The right sidebar is the team of the channel the user is looking at, not
  // the whole workspace. A DM has its two participants; no room keeps all.
  const channelTeamMembers = useMemo(() => {
    if (!selectedRoom) return teamMembers;
    // The channel's own member list is the source of truth. Map each member to
    // the richer row (presence, tags, edit action) already built above.
    const rows = new Map<string, (typeof teamMembers)[number]>();
    for (const member of teamMembers) {
      if (member.bot) rows.set(member.bot.id, member);
      if (member.principal) rows.set(member.principal.id, member);
      if (member.user) rows.set(`user:${member.user.id}`, member);
    }
    const selected = selectedRoom.members.map((member) => {
      const row =
        rows.get(member.id) ??
        (member.userId !== null ? rows.get(`user:${member.userId}`) : undefined);
      if (row) return row;
      // Non-admins do not receive the full team list from /team. The channel
      // payload still names every member, so render those directly.
      const presence: MemberStatus = member.id === me?.id ? userStatus : "offline";
      return {
        key: `principal:${member.id}`,
        name: member.name,
        meta: "",
        status: presence,
        statusText: MEMBER_STATUS_LABEL[presence],
        kind: member.kind,
        user: null,
        bot: member.kind === "bot" ? member : null,
        principal: member,
        tags: member.tags ?? [],
        tagIcons: member.tagIcons ?? {},
      };
    });
    return selected.sort((a, b) => a.name.localeCompare(b.name));
  }, [selectedRoom, teamMembers]);

  const visibleBranches = useMemo(() => {
    const query = branchFilter.trim().toLowerCase();
    const current = gitBranch?.current ?? "";
    const sorted = [...(gitBranch?.branches ?? [])].sort((a, b) => {
      if (a === current) return -1;
      if (b === current) return 1;
      return a.localeCompare(b);
    });
    return query ? sorted.filter((name) => name.toLowerCase().includes(query)) : sorted;
  }, [branchFilter, gitBranch]);

  const orderedNav = useMemo(
    () =>
      navOrder
        .map((id) => NAV_ITEMS.find((item) => item.id === id))
        .filter((item): item is (typeof NAV_ITEMS)[number] => Boolean(item)),
    [navOrder],
  );

  const placeNav = (target: string, where: "before" | "after" = "before", container?: HTMLElement | null) => {
    if (!draggedNav || draggedNav === target) return;
    const ids = navOrder;
    const rest = ids.filter((id) => id !== draggedNav);
    const at = rest.indexOf(target) + (where === "after" ? 1 : 0);
    if (at < 0) return;
    rest.splice(at, 0, draggedNav);
    if (rest.join("|") !== ids.join("|")) {
      animateReorder(container ?? document.querySelector<HTMLElement>(".ws-nav"), () =>
        updatePrefs({ navOrder: rest }),
      );
    }
  };

  const reorderNav = (target: string, where: "before" | "after" = "before") => {
    placeNav(target, where);
    setDraggedNav(null);
    setOverNav(null);
  };

  const moveNav = (id: string, delta: -1 | 1) => {
    const from = navOrder.indexOf(id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= navOrder.length) return;
    const next = [...navOrder];
    next.splice(from, 1);
    next.splice(to, 0, id);
    updatePrefs({ navOrder: next });
  };

  const isNavActive = (item: NavItem) => view === item.view;

  const openNav = (item: NavItem) => changeView(item.view);

  const openSidebarMenu = (event: React.MouseEvent<HTMLElement>) => {
    if (!status.isAdmin) return;
    if ((event.target as HTMLElement).closest("input, textarea, [contenteditable]")) return;
    event.preventDefault();
    setSidebarMenu({
      x: Math.min(event.clientX, window.innerWidth - 252),
      y: Math.min(event.clientY, window.innerHeight - 330),
    });
  };

  const openSettingsScreen = (section: Section | "tasks" | "calendar") => {
    if (section === "tasks" || section === "calendar") {
      setWorkspaceMenuOpen(false);
      changeView(section);
      return;
    }
    setWorkspaceMenuSection(section);
    setWorkspaceMenuOpen(true);
  };

  const sectionLabel: Record<SectionId, string> = {
    channels: "Canais",
    dms: "Mensagens diretas",
  };

  const moveSection = (id: SectionId, delta: -1 | 1) => {
    const from = sectionOrder.indexOf(id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= sectionOrder.length) return;
    const next = [...sectionOrder];
    next.splice(from, 1);
    next.splice(to, 0, id);
    updatePrefs({ sidebarSectionOrder: next });
  };

  const restoreSections = () => updatePrefs({ sidebarSectionOrder: [...SECTION_DEFAULT] });

  const sectionProps = (id: SectionId) => ({
    style: { order: sectionOrder.indexOf(id) },
    "data-section": id,
    "data-sort-id": id,
    "data-drop": sectionMark?.id === id ? sectionMark.where : undefined,
    onDragOver: (event: React.DragEvent<HTMLElement>) => {
      if (!draggedSection || draggedSection === id) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      const rect = event.currentTarget.getBoundingClientRect();
      const where = event.clientY > rect.top + rect.height / 2 ? "after" : "before";
      if (where !== "before" || id !== draggedSection) {
        const rest = sectionOrder.filter((value) => value !== draggedSection);
        const at = rest.indexOf(id) + (where === "after" ? 1 : 0);
        rest.splice(at, 0, draggedSection);
        if (rest.join("|") !== sectionOrder.join("|")) {
          animateReorder(
            (event.currentTarget as HTMLElement).closest<HTMLElement>(".ws-sidebar-scroll"),
            () => updatePrefs({ sidebarSectionOrder: rest }),
          );
        }
      }
      if (sectionMark?.id !== id || sectionMark.where !== where) setSectionMark({ id, where });
    },
    onDrop: (event: React.DragEvent<HTMLElement>) => {
      event.preventDefault();
      setDraggedSection(null);
      setSectionMark(null);
    },
  });

  const sectionGrip = (id: SectionId) => {
    const index = sectionOrder.indexOf(id);
    return (
      <Menu
        align="end"
        label={`Mover ${sectionLabel[id]}`}
        trigger={
          <button
            type="button"
            className="ws-section-grip"
            draggable
            aria-label={`Mover ${sectionLabel[id]}`}
            title={`Mover ${sectionLabel[id]}`}
            onDragStart={(event) => {
              setDraggedSection(id);
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", id);
              const head = event.currentTarget.parentElement?.querySelector<HTMLElement>(".ws-group-toggle");
              if (head) event.dataTransfer.setDragImage(head, 24, head.clientHeight / 2);
            }}
            onDragEnd={() => {
              setDraggedSection(null);
              setSectionMark(null);
            }}
          >
            <Icon name="grip" size={14} />
          </button>
        }
      >
        <MenuItem icon="chevronUp" disabled={index <= 0} onSelect={() => moveSection(id, -1)}>
          Mover para cima
        </MenuItem>
        <MenuItem icon="chevronDown" disabled={index >= sectionOrder.length - 1} onSelect={() => moveSection(id, 1)}>
          Mover para baixo
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          icon="undo"
          disabled={sectionOrder.every((value, position) => value === SECTION_DEFAULT[position])}
          onSelect={restoreSections}
        >
          Restaurar ordem padrão
        </MenuItem>
      </Menu>
    );
  };

  const channels = allRooms.filter((room) => room.kind === "room");
  const directMessages = allRooms.filter((room) => room.kind === "dm");
  const visibleChannels = channels;
  const visibleDms = directMessages;
  const uncategorizedChannels = visibleChannels.filter((room) => !room.categoryId);
  const categorizedChannels = categories.map((category) => ({
    category,
    rooms: visibleChannels.filter((room) => room.categoryId === category.id),
  }));

  /** Moves a channel inside its own group and sends the whole visual order. */
  function reorderChannel(sourceId: string, targetId: string, where: "before" | "after") {
    if (sourceId === targetId) return;
    const source = visibleChannels.find((room) => room.id === sourceId);
    const target = visibleChannels.find((room) => room.id === targetId);
    if (!source || !target || source.categoryId !== target.categoryId) return;
    const group = visibleChannels
      .filter((room) => room.categoryId === source.categoryId)
      .map((room) => room.id);
    const from = group.indexOf(sourceId);
    if (from < 0 || !group.includes(targetId)) return;
    group.splice(from, 1);
    const at = group.indexOf(targetId) + (where === "after" ? 1 : 0);
    group.splice(at, 0, sourceId);

    const visual = [
      ...uncategorizedChannels.map((room) => room.id),
      ...categorizedChannels.flatMap(({ rooms }) => rooms.map((room) => room.id)),
    ];
    const moved = new Set(group);
    let cursor = 0;
    const next = visual.map((id) => (moved.has(id) ? group[cursor++] : id));
    setRooms((current) => {
      const byId = new Map(current.map((room) => [room.id, room]));
      const ordered = next
        .map((id) => byId.get(id))
        .filter((room): room is Room => Boolean(room));
      const rest = current.filter((room) => room.kind !== "room" || !next.includes(room.id));
      return [...ordered, ...rest];
    });
    setDraggedChannel(null);
    setOverChannel(null);
    void channelsApi.reorder(next).catch((cause) => {
      setError(cause instanceof Error ? cause.message : "Não foi possível salvar a ordem dos canais.");
      void refreshChannels();
    });
  }

  /** Moves a category and sends the new category order. */
  function reorderCategory(sourceId: string, targetId: string, where: "before" | "after") {
    const from = categories.findIndex((category) => category.id === sourceId);
    const to = categories.findIndex((category) => category.id === targetId);
    if (from < 0 || to < 0 || from === to) return;
    const next = [...categories];
    const [moved] = next.splice(from, 1);
    const at = next.findIndex((category) => category.id === targetId) + (where === "after" ? 1 : 0);
    next.splice(at, 0, moved);
    setCategories(next);
    setDraggedCategory(null);
    setOverCategory(null);
    void channelsApi.reorderCategories(next.map((category) => category.id)).catch((cause) => {
      setError(cause instanceof Error ? cause.message : "Não foi possível salvar a ordem das categorias.");
      void refreshChannels();
    });
  }

  function channelRow(room: Room) {
    const active = view === "chat" && selectedRoomId === room.id;
    const dragging = draggedChannel === room.id;
    const drop = overChannel?.id === room.id ? overChannel.where : undefined;
    return (
      <div
        className="ws-channel-wrap"
        key={room.id}
        data-drop={drop}
        data-dragging={dragging || undefined}
        onDragOver={(event) => {
          if (!draggedChannel || draggedChannel === room.id) return;
          const source = visibleChannels.find((item) => item.id === draggedChannel);
          if (!source || source.categoryId !== room.categoryId) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          const rect = event.currentTarget.getBoundingClientRect();
          const where = event.clientY > rect.top + rect.height / 2 ? "after" : "before";
          if (overChannel?.id !== room.id || overChannel.where !== where) {
            setOverChannel({ id: room.id, where });
          }
        }}
        onDragLeave={() =>
          setOverChannel((current) => (current?.id === room.id ? null : current))
        }
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!draggedChannel) return;
          const rect = event.currentTarget.getBoundingClientRect();
          const where = event.clientY > rect.top + rect.height / 2 ? "after" : "before";
          reorderChannel(draggedChannel, room.id, where);
        }}
      >
        <ListRow
          className={`ws-channel-row${active ? " is-active" : ""}`}
          lead={<ChannelGlyph room={room} size={16} />}
          title={room.name}
          trailing={
            (roomUnread.get(room.id) ?? 0) > 0 ? (
              <span className="ws-row-bell" aria-label={`${roomUnread.get(room.id)} respostas`}>
                <Icon name="bell" size={14} />
                <span>{roomUnread.get(room.id)}</span>
              </span>
            ) : undefined
          }
          onClick={() => selectRoom(room)}
        />
        {status.isAdmin ? (
          <span
            className="ws-channel-grip"
            draggable
            role="button"
            tabIndex={-1}
            aria-label={`Mover ${room.name}`}
            title={`Mover ${room.name}`}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onDragStart={(event) => {
              setDraggedChannel(room.id);
              setOverChannel(null);
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", room.id);
              const row = event.currentTarget.parentElement?.querySelector<HTMLElement>(".ac-row");
              if (row) event.dataTransfer.setDragImage(row, 24, row.clientHeight / 2);
            }}
            onDragEnd={() => {
              setDraggedChannel(null);
              setOverChannel(null);
            }}
          >
            <Icon name="grip" size={14} />
          </span>
        ) : null}
        {status.isAdmin ? (
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon="cog"
            className="ws-row-action"
            aria-label={`Opções de ${room.name}`}
            title={`Opções de ${room.name}`}
            onClick={() => openChannelEdit(room)}
          />
        ) : null}
      </div>
    );
  }

  const channelOptions = channels.map((room) => ({ id: room.id, name: room.name }));
  const visibleMessages = messages.filter((message) => {
    if (linkOnly && !/https?:\/\/|!\[[^\]]*\]\(|\[[^\]]+\]\(/.test(message.text)) {
      return false;
    }
    const needle = chatQuery.trim().toLowerCase();
    return !needle || message.text.toLowerCase().includes(needle);
  });

  // Conversa loads the repo's chats: every chat is a thread of this one surface.
  useEffect(() => {
    setSessionsReady(false);
    setSessionsLayout(null);
    const projectId = channelRepoProjectId;
    if (!projectId) return;
    let cancelled = false;
    useChats.getState().unload(projectId);
    void api.layout(projectId)
      .then((layout) => {
        if (cancelled) return;
        setSessionsLayout({
          tabs: Array.isArray(layout.tabs) ? layout.tabs : [],
          activeTabId: typeof layout.activeTabId === "string" ? layout.activeTabId : null,
          sidebar: layout.sidebar,
          terminalOpen: layout.terminalOpen,
        });
        useChats.getState().load(projectId, layout.chats as ProjectChats | null | undefined);
        setSessionsReady(true);
        setSessionsEpoch((value) => value + 1);
      })
      .catch(() => {
        if (cancelled) return;
        useChats.getState().load(projectId, null);
        setSessionsReady(true);
        setSessionsEpoch((value) => value + 1);
      });
    return () => { cancelled = true; };
  }, [channelRepoProjectId]);

  useWorkspacePersistence(channelRepoProjectId, sessionsReady && sessionsLayout !== null, {
    tabs: sessionsLayout?.tabs ?? [],
    activeTabId: sessionsLayout?.activeTabId ?? null,
    sidebar: sessionsLayout?.sidebar,
    terminalOpen: sessionsLayout?.terminalOpen,
  }, sessionsEpoch);

  useEffect(() => {
    void loadAIModels();
  }, [loadAIModels]);

  // Coming back from the AI connection page (or opening an agent) must show
  // models connected in the meantime.
  useEffect(() => {
    if (view === "chat" || agentOpen || agentEdit) {
      void loadAIModels();
    }
  }, [view, agentOpen, agentEdit, loadAIModels]);

  useEffect(() => {
    if (localStorage.getItem("jeff_open_harness_settings") !== "1") return;
    localStorage.removeItem("jeff_open_harness_settings");
    openSettingsScreen("harness");
    // Run once after onboarding hands the user to the harness page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const section = localStorage.getItem("jeff_open_settings_section");
    if (section && ["general", "skills", "connectors", "harness", "workspace", "teams"].includes(section)) {
      localStorage.removeItem("jeff_open_settings_section");
      openSettingsScreen(section as Section);
    }
    if (localStorage.getItem("jeff_open_invite") === "1") {
      localStorage.removeItem("jeff_open_invite");
      setInviteOpen(true);
    }
    // The workspace menu hands these actions back to the Slack shell.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!selectedRoomId) {
      setMessages([]);
      return;
    }
    let cancelled = false;
    async function load() {
      try {
        const result = await channelsApi.messages(selectedRoomId);
        if (!cancelled) setMessages(result.messages);
      } catch {
        /* the next poll tries again */
      }
    }
    void load();
    const timer = window.setInterval(() => void load(), liveRun ? 1200 : 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [selectedRoomId, liveRun]);

  useEffect(() => {
    if (!selectedRoomId || !boardProject?.id) return;
    let cancelled = false;
    const botIds = new Set(bots.map((bot) => bot.id));
    async function load() {
      try {
        const result = await api.roomEvents(boardProject.id, selectedRoomId);
        if (cancelled) return;
        const recent = result.events.filter(
          (event) => event.kind.startsWith("tool.") && Date.now() - event.createdAt < 20_000 && botIds.has(event.actorId ?? ""),
        );
        setToolActivity({
          browser: recent.some((event) => event.kind === "tool.browser"),
          terminal: recent.some((event) => event.kind === "tool.terminal"),
          files: recent.some((event) => event.kind === "tool.files"),
        });
        const latestTerminal = recent.reduce(
          (latest, event) => event.kind === "tool.terminal" ? Math.max(latest, event.createdAt) : latest,
          0,
        );
        if (latestTerminal > lastTerminalEvent.current) {
          lastTerminalEvent.current = latestTerminal;
          setTerminalOpen(true);
          setTerminalActivity((value) => value + 1);
        }
      } catch {
        /* the next poll tries again */
      }
    }
    void load();
    const timer = window.setInterval(() => void load(), 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [selectedRoomId, boardProject?.id, bots]);

  useEffect(() => {
    if (!selectedRoomId || !boardProject?.id) return;
    const botIds = new Set(bots.map((bot) => bot.id));
    const close = streamRoomEvents(boardProject.id, selectedRoomId, (event) => {
      if (!botIds.has(event.actorId ?? "")) return;
      setLiveActorId(event.actorId ?? "");
      if (event.kind.startsWith("tool.")) {
        const category = event.kind.slice(5);
        setToolActivity((current) => ({ ...current, [category]: true }));
        setLiveTool(event.detail.trim());
        setLiveRun(true);
        if (event.kind === "tool.terminal") {
          // The agent shares the user's terminal: bring the dock forward so
          // every command it runs is visible live.
          const at = event.createdAt ?? Date.now();
          if (at > lastTerminalEvent.current) {
            lastTerminalEvent.current = at;
            setTerminalOpen(true);
            setTerminalActivity((value) => value + 1);
          }
        }
        window.clearTimeout(liveTimers.current[category]);
        liveTimers.current[category] = window.setTimeout(() => {
          setToolActivity((current) => ({ ...current, [category]: false }));
        }, 5000);
      } else if (event.kind === "turn.started") {
        setLiveText("");
        setLiveThinking("");
        setLiveTool("");
        setLiveRun(true);
      } else if (event.kind === "assistant.delta") {
        setLiveText((current) => (current + event.detail).slice(-400));
        setLiveRun(true);
      } else if (event.kind === "assistant.reasoning") {
        setLiveThinking(event.detail.trim().slice(-240));
        setLiveRun(true);
      } else if (event.kind === "turn.completed" || event.kind === "turn.failed") {
        setLiveText("");
        setLiveThinking("");
        setLiveTool("");
        setLiveRun(false);
      }
    });
    return () => {
      close();
      for (const timer of Object.values(liveTimers.current)) window.clearTimeout(timer);
      liveTimers.current = {};
    };
  }, [selectedRoomId, boardProject?.id, bots]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const result = await roomsApi.activity();
        if (!cancelled) setActiveAgents(result.agents);
      } catch {
        /* the next poll tries again */
      }
    }
    void load();
    const timer = window.setInterval(() => void load(), 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages.length, selectedRoomId, liveText, liveThinking, liveTool, liveRun]);

  function savePosition(roomId: string, nextView: View) {
    void api
      .saveWorkspaceState({ roomId, view: nextView })
      .catch(() => undefined);
  }

  function changeView(next: View) {
    setView(next);
    setMenuOpen(false);
    savePosition(selectedRoomId, next);
  }

  function toggleSection(section: "channels" | "dms") {
    updatePrefs({
      sidebarSections: { ...openSections, [section]: !openSections[section] },
    });
  }

  function selectRoom(room: Room) {
    const sameRoom = room.id === selectedRoomId;
    setSelectedRoomId(room.id);
    setView("chat");
    setMenuOpen(false);
    savePosition(room.id, "chat");
    // Coming back to the open channel keeps its tab and tool exactly where
    // they were; a different channel swaps the repo context under the dock.
    if (sameRoom) return;
    resetChannelRepo();
    setThreadTarget(null);
    setActiveThreadId(null);
    setThreadTarget(null);
    setRightView("team");
    if (room.kind === "room" && room.repos.length > 0) setChannelRepoRepoPath(room.repos[0]);
  }

  useEffect(() => {
    if (view !== "chat" || allRooms.length === 0) return;
    if (allRooms.some((room) => room.id === selectedRoomId)) return;
    const first = allRooms.find((room) => room.kind === "room") ?? allRooms[0];
    selectRoom(first);
    // The first channel is the landing screen whenever no valid one is saved.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, selectedRoomId, allRooms]);

  async function openAgent(bot: Principal) {
    const room = allRooms.find(
      (item) =>
        item.kind === "dm" &&
        item.members.some((member) => member.id === bot.id) &&
        item.members.some((member) => member.id === me?.id),
    );
    if (room) {
      selectRoom(room);
      return;
    }
    try {
      const created = await channelsApi.openDm(bot.id);
      setRooms((current) => [created, ...current]);
      selectRoom(created);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível abrir a conversa.");
    }
  }

  async function send(text: string, attachments: AgentAttachment[] = []) {
    const value = text.trim();
    if ((!value && attachments.length === 0) || !selectedRoomId) return;
    clearDraft(draftKey);
    try {
      const links: string[] = [];
      for (const file of attachments) {
        const binary = file.uri.split(",")[1] ?? "";
        const safe = file.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-80);
        const path = `jeff-attachments/${Date.now()}-${safe}`;
        await api.uploadFile(boardProject.id, path, binary);
        links.push(`[${file.name}](${path})`);
      }
      const body = links.length > 0
        ? `${value || "Arquivos anexados"}\n\n${links.join("\n")}`
        : value;
      await channelsApi.send(selectedRoomId, { text: body });
      const result = await channelsApi.messages(selectedRoomId);
      setMessages(result.messages);
    } catch (cause) {
      setDraft(draftKey, value);
      setError(cause instanceof Error ? cause.message : "Não foi possível enviar.");
    }
  }

  function openChannel(categoryId: string | null = null) {
    setChannelName("");
    setChannelTopic("");
    setChannelIcon("");
    setChannelCategoryId(categoryId);
    setChannelMembers(status.agentId ? [status.agentId] : []);
    setChannelRepos([]);
    setChannelRepoQuery("");
    setError("");
    setChannelOpen(true);
    void loadAvailableRepos();
  }

  function openChannelEdit(room: Room) {
    setChannelEdit(room);
    void loadAvailableRepos();
  }

  function openNewCategory() {
    setCategoryName("");
    setCategoryIcon("");
    setCategoryChannels([]);
    setError("");
    setCategoryOpen(true);
  }

  function openEditCategory(category: ChannelCategory) {
    setRenamingCategory(category);
    setRenameCategoryName(category.name);
    setRenameCategoryIcon(category.icon ?? "");
    setError("");
  }

  async function createChannel() {
    if (!channelName.trim()) {
      setError("Dê um nome ao canal.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const room = await channelsApi.create({
        name: channelName.trim(),
        title: channelTopic.trim(),
        categoryId: channelCategoryId,
        visibility: "public",
        icon: channelIcon,
        memberIds: channelMembers,
        repos: channelRepos,
      });
      setRooms((current) => [room, ...current]);
      setSelectedRoomId(room.id);
      setChannelOpen(false);
      setView("chat");
      savePosition(room.id, "chat");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível criar o canal.");
    } finally {
      setBusy(false);
    }
  }

  async function createCategory() {
    if (!categoryName.trim()) {
      setError("Dê um nome à categoria.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const created = await channelsApi.createCategory(categoryName.trim(), categoryIcon);
      for (const roomId of categoryChannels) {
        await channelsApi.setCategory(roomId, created.id);
      }
      setCategories((current) => [...current, created]);
      if (channelOpen) setChannelCategoryId(created.id);
      if (categoryChannels.length > 0) {
        setRooms((current) =>
          current.map((room) =>
            categoryChannels.includes(room.id) ? { ...room, categoryId: created.id } : room,
          ),
        );
      }
      setCategoryOpen(false);
      setCategoryName("");
      setCategoryIcon("");
      setCategoryChannels([]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível criar a categoria.");
    } finally {
      setBusy(false);
    }
  }

  async function renameCategory() {
    if (!renamingCategory || !renameCategoryName.trim()) return;
    setBusy(true);
    setError("");
    try {
      const updated = await channelsApi.renameCategory(
        renamingCategory.id,
        renameCategoryName.trim(),
        renameCategoryIcon,
      );
      setCategories((current) =>
        current.map((category) => (category.id === updated.id ? updated : category)),
      );
      setRenamingCategory(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível renomear a categoria.");
    } finally {
      setBusy(false);
    }
  }

  async function removeCategory(category: ChannelCategory, skipConfirm = false): Promise<boolean> {
    if (
      !skipConfirm &&
      !(await confirm({
        title: `Excluir a categoria “${category.name}”?`,
        message: "Os canais continuam.",
        confirmLabel: "Excluir",
        danger: true,
      }))
    ) {
      return false;
    }
    setBusy(true);
    setError("");
    try {
      await channelsApi.deleteCategory(category.id);
      setCategories((current) => current.filter((item) => item.id !== category.id));
      setRooms((current) =>
        current.map((room) =>
          room.categoryId === category.id ? { ...room, categoryId: null } : room,
        ),
      );
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível excluir a categoria.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function closeDm(room: Room) {
    try {
      await channelsApi.closeDm(room.id);
      setRooms((current) => current.filter((item) => item.id !== room.id));
      if (selectedRoomId === room.id) setSelectedRoomId("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível fechar a conversa.");
    }
  }

  async function deleteChannel(room: Room, skipConfirm = false) {
    if (
      !skipConfirm &&
      !(await confirm({
        title: `Excluir o canal “${room.name}”?`,
        message: "As mensagens saem do workspace.",
        confirmLabel: "Excluir",
        danger: true,
      }))
    ) {
      return;
    }
    try {
      await channelsApi.remove(room.id);
      setRooms((current) => current.filter((item) => item.id !== room.id));
      if (selectedRoomId === room.id) setSelectedRoomId("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível excluir o canal.");
    }
  }

  function toggleCategory(id: string) {
    updatePrefs({
      sidebarCategories: { ...openCategories, [id]: openCategories[id] === false },
    });
  }

  async function refreshTeamUsers() {
    if (!status.isAdmin) {
      setTeamUsers([]);
      setTeamPrincipals([]);
      return;
    }
    try {
      const [team, principals] = await Promise.all([api.team(), api.teamPrincipals()]);
      setTeamUsers(team.users);
      setTeamPrincipals(principals.principals);
    } catch {
      setTeamUsers([]);
      setTeamPrincipals([]);
    }
  }

  useEffect(() => {
    void refreshTeamUsers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status.isAdmin]);


  function startNewAgent(role?: AgentRole) {
    setError("");
    setAgentRoleId(role?.id ?? "");
    setAgentAvatar(role ? avatarFor(role.label, role.color) : "jeff-logo");
    setAgentColor(role?.color ?? "#5AA8FF");
    setAgentName(role?.label ?? "");
    setAgentPersona(role?.persona ?? "");
    setAgentEngine("opencode");
    setAgentModel("");
    setAgentEffort("");
    setAgentChannels([]);
    setAgentOpen(true);
  }

  function applyAgentRole(role: AgentRole) {
    setAgentRoleId(role.id);
    setAgentAvatar(avatarFor(role.label, role.color));
    setAgentColor(role.color);
    setAgentName(role.label);
    setAgentPersona(role.persona);
  }

  async function createAgent() {
    if (!agentName.trim()) {
      setError("Dê um nome ao agente.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const bot = await roomsApi.createBot({
        name: agentName.trim(),
        persona: agentPersona.trim(),
        engine: agentEngine,
        model: agentModel.trim(),
        effort: agentEffort,
        avatar: agentAvatar,
        color: agentColor,
      });
      for (const roomId of agentChannels) {
        try {
          await channelsApi.addAgent(roomId, bot.id);
        } catch {
          /* the agent exists; the channel dialog can add it later */
        }
      }
      const principals = await roomsApi.principals();
      setMe(principals.me);
      setBots(principals.bots);
      setAgentOpen(false);
      setAgentName("");
      setAgentAvatar("jeff-logo");
      setAgentColor("#5AA8FF");
      setAgentPersona("");
      setAgentModel("");
      setAgentEffort("");
      setAgentChannels([]);
      setAgentRoleId("");
      await refreshChannels();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível criar o agente.");
    } finally {
      setBusy(false);
    }
  }

  async function refreshChannels() {
    try {
      const [channelList, categoryList] = await Promise.all([
        channelsApi.list(),
        channelsApi.categories(),
      ]);
      setRooms(channelList.rooms);
      setCategories(categoryList.categories);
    } catch {
      /* keep the local state */
    }
  }

  async function refreshPrincipals() {
    try {
      const principals = await roomsApi.principals();
      setMe(principals.me);
      setBots(principals.bots);
    } catch {
      /* keep the local state */
    }
  }

  async function loadAvailableRepos() {
    if (repoLoaded) return;
    setRepoLoading(true);
    try {
      setAvailableRepos(await api.repos());
      setRepoLoaded(true);
    } catch (cause) {
      setRepoError(cause instanceof Error ? cause.message : "Não foi possível listar os repos.");
    } finally {
      setRepoLoading(false);
    }
  }

  async function openRepos() {
    if (!selectedRoom || selectedRoom.kind !== "room") return;
    setDraftRepos(selectedRoom.repos);
    setRepoQuery("");
    setRepoError("");
    setReposOpen(true);
    await loadAvailableRepos();
  }

  function toggleRepo(path: string) {
    setDraftRepos((current) =>
      current.includes(path) ? current.filter((item) => item !== path) : [...current, path],
    );
  }

  async function saveRepos() {
    if (!selectedRoom || selectedRoom.kind !== "room") return;
    setRepoBusy(true);
    setRepoError("");
    try {
      const updated = await channelsApi.setRepos(selectedRoom.id, draftRepos);
      setRooms((current) =>
        current.map((room) => (room.id === updated.id ? updated : room)),
      );
      if (channelRepoRoomId === updated.id) resetChannelRepo();
      setReposOpen(false);
    } catch (cause) {
      setRepoError(cause instanceof Error ? cause.message : "Não foi possível salvar o repositório.");
    } finally {
      setRepoBusy(false);
    }
  }

  /** Cleanup only: ends the processes the channel's repo project may hold. */
  async function cleanupChannelProject() {
    if (!selectedRoom || selectedRoom.kind !== "room" || selectedRoom.repos.length === 0) return;
    const name = selectedRoom.repos[0].split("/").pop() || selectedRoom.repos[0];
    const ok = await confirm({
      title: `Limpar o projeto ${name}?`,
      message: "Terminais, previews e processos serão encerrados.",
      confirmLabel: "Limpar",
      danger: true,
    });
    if (!ok) return;
    setRepoBusy(true);
    setRepoError("");
    try {
      let processes = 0;
      for (const repo of selectedRoom.repos) {
        const { project } = await channelsApi.repoProject(selectedRoom.id, repo);
        const result = await api.closeProject(project.id);
        processes += result.processes.length;
      }
      if (channelRepoRoomId === selectedRoom.id) resetChannelRepo();
      useApp.getState().notify(
        "info",
        `${selectedRoom.repos.length} projeto${selectedRoom.repos.length === 1 ? "" : "s"} limpo${selectedRoom.repos.length === 1 ? "" : "s"}. ${processes} processo${processes === 1 ? "" : "s"} encerrado${processes === 1 ? "" : "s"}.`,
      );
    } catch (cause) {
      setRepoError(cause instanceof Error ? cause.message : "Não foi possível limpar o projeto.");
    } finally {
      setRepoBusy(false);
    }
  }

  function openChannelAgents() {
    if (!selectedRoom || selectedRoom.kind !== "room") return;
    setDraftAgents(selectedChannelAgents.map((agent) => agent.id));
    setAgentsError("");
    setChannelAgentsOpen(true);
  }

  async function saveChannelAgents() {
    if (!selectedRoom || selectedRoom.kind !== "room") return;
    setAgentsBusy(true);
    setAgentsError("");
    try {
      const updated = await channelsApi.setAgents(selectedRoom.id, draftAgents);
      setRooms((current) =>
        current.map((room) => (room.id === updated.id ? updated : room)),
      );
      setChannelAgentsOpen(false);
    } catch (cause) {
      setAgentsError(cause instanceof Error ? cause.message : "Não foi possível salvar os agentes.");
    } finally {
      setAgentsBusy(false);
    }
  }

  function resetChannelRepo() {
    setChannelRepoRoomId(null);
    setChannelRepoProjectId(null);
    setChannelRepoRepoPath(null);
  }

  function closeRightTool() {
    setRightView("team");
  }

  /** Resolves the channel's repo into the project the tool panels read. */
  async function ensureChannelRepoProject(room: Room, repoPath: string): Promise<string> {
    // Re-adopt the project even after a reset: leaving and returning to the
    // channel must not depend on local state that was cleared on the way out.
    let project = useApp.getState().projects.find((item) => item.root === repoPath);
    if (!project) {
      const result = await channelsApi.repoProject(room.id, repoPath);
      project = result.project;
      const app = useApp.getState();
      if (!app.projects.some((item) => item.id === project!.id)) {
        app.setProjects([...app.projects, project]);
      }
    }
    useApp.getState().setActiveProject(project.id);
    setChannelRepoRoomId(room.id);
    setChannelRepoProjectId(project.id);
    setChannelRepoRepoPath(repoPath);
    return project.id;
  }

  function channelRepoFor(room: Room, repoPath?: string): string {
    return repoPath && room.repos.includes(repoPath)
      ? repoPath
      : channelRepoRepoPath && room.repos.includes(channelRepoRepoPath)
        ? channelRepoRepoPath
        : room.repos[0];
  }

  /** Opens an auxiliary tool in the right sidebar, replacing the team. */
  async function openRightTool(
    view: "files" | "db",
    targetRoom: Room | null = selectedRoom,
    repoPath?: string,
  ) {
    if (!targetRoom || targetRoom.kind !== "room" || targetRoom.repos.length === 0) return;
    setChannelRepoBusy(true);
    try {
      await ensureChannelRepoProject(targetRoom, channelRepoFor(targetRoom, repoPath));
      setRightView(view);
      setRightOpen(true);
      setView("chat");
      setMenuOpen(false);
    } catch (cause) {
      useApp.getState().notify(
        "error",
        cause instanceof Error ? cause.message : "Não foi possível abrir o projeto do canal.",
      );
    } finally {
      setChannelRepoBusy(false);
    }
  }

  async function openToolModal(tool: "browser" | "terminal") {
    if (!selectedRoom || selectedRoom.kind !== "room" || selectedRoom.repos.length === 0) return;
    if (tool === "terminal" && terminalOpen) {
      setTerminalOpen(false);
      return;
    }
    try {
      await ensureChannelRepoProject(selectedRoom, channelRepoFor(selectedRoom));
      if (tool === "browser") setBrowserOpen(true);
      else setTerminalOpen(true);
    } catch (cause) {
      useApp.getState().notify(
        "error",
        cause instanceof Error ? cause.message : "Não foi possível abrir a ferramenta do canal.",
      );
    }
  }

  function openGenerated() {
    if (rightView === "generated" && rightOpen) return;
    setRightView("generated");
    setRightOpen(true);
    setView("chat");
    setMenuOpen(false);
  }

  async function openDatabaseModal() {
    if (!selectedRoom || selectedRoom.kind !== "room" || selectedRoom.repos.length === 0) return;
    try {
      await ensureChannelRepoProject(selectedRoom, channelRepoFor(selectedRoom));
      setDatabaseOpen(true);
    } catch (cause) {
      useApp.getState().notify(
        "error",
        cause instanceof Error ? cause.message : "Não foi possível abrir o banco de dados do canal.",
      );
    }
  }

  // The branch select needs the channel's repo project even before the user
  // opens the terminal, files or database panels.
  useEffect(() => {
    if (!selectedRoom || selectedRoom.kind !== "room" || selectedRoom.repos.length === 0) return;
    if (sessionsProject) return;
    void ensureChannelRepoProject(selectedRoom, channelRepoFor(selectedRoom)).catch((cause) => {
      useApp.getState().notify(
        "error",
        cause instanceof Error ? cause.message : "Não foi possível abrir o repositório do canal.",
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRoom?.id, sessionsProject?.id]);

  // Opening the terminal before its project is known (for example when the
  // agent starts a command) must resolve the channel's repo first.
  useEffect(() => {
    if (!terminalOpen || sessionsProject) return;
    if (!selectedRoom || selectedRoom.kind !== "room" || selectedRoom.repos.length === 0) return;
    void ensureChannelRepoProject(selectedRoom, channelRepoFor(selectedRoom)).catch((cause) => {
      useApp.getState().notify(
        "error",
        cause instanceof Error ? cause.message : "Não foi possível abrir o projeto do canal.",
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terminalOpen, selectedRoom?.id, sessionsProject?.id]);

  // The agent changes branches from the terminal and from branch_switch. Poll
  // the repo so the header select follows it without a manual refresh.
  useEffect(() => {
    const projectId = sessionsProject?.id;
    if (!projectId) {
      setGitBranch(null);
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const result = await api.gitBranches(projectId);
        if (!cancelled) setGitBranch(result);
      } catch {
        // Keep the last known branch while the repo is busy (checkout, merge).
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 3000);
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [sessionsProject?.id]);

  async function switchGitBranch(name: string) {
    const project = sessionsProject;
    const branch = name.trim();
    if (!project || branch === "") return;
    setBranchBusy(true);
    try {
      const result = await api.gitBranch(project.id, branch, false);
      setGitBranch((current) => ({
        current: result.current,
        branches: Array.from(new Set([...(current?.branches ?? []), result.current])).sort(),
      }));
      setBranchPickerOpen(false);
    } catch (cause) {
      useApp.getState().notify(
        "error",
        cause instanceof Error ? cause.message : "Não foi possível mudar de branch.",
      );
    } finally {
      setBranchBusy(false);
    }
  }

  /// A branch name is suggested by the model when one is configured; otherwise
  /// the channel's latest request/title gives a deterministic fallback.
  async function suggestBranchName(): Promise<string> {
    let suggested = "";
    try {
      const config = aiConfig ?? (await api.aiConfig());
      if (config.model?.trim() && sessionsProject) {
        const changes = await api.gitChanges(sessionsProject.id);
        const files = changes.changes
          .slice(0, 40)
          .map((change) => `${change.status} ${change.path}`)
          .join("\n");
        const prompt = [
          "Suggest one short Git branch name for the current work.",
          "Use type/short-kebab-slug, max 60 characters.",
          'Return only JSON: {"branch":"type/slug"}.',
          `Current branch: ${gitBranch?.current || "unknown"}.`,
          "Changed files:",
          files || "(no changes)",
        ].join("\n");
        const result = await api.aiChat([{ role: "user", content: prompt }], {
          model: config.model,
        });
        const raw = result.text
          .trim()
          .replace(/^```(?:json)?\s*/, "")
          .replace(/\s*```$/, "");
        try {
          const value = JSON.parse(raw) as { branch?: string; slug?: string };
          suggested = (value.branch ?? value.slug ?? "").trim();
        } catch {
          suggested = raw.split("\n").map((line) => line.trim()).find(Boolean) ?? "";
        }
      }
    } catch {
      // No configured model, quota or a transient AI error: use the fallback.
    }
    if (!suggested) {
      const lastHuman = [...messages]
        .reverse()
        .find((message) => message.author.kind === "human" && message.text.trim());
      const base = (lastHuman?.text ?? roomTitle)
        .normalize("NFD")
        .replace(/\p{Diacritic}/gu, "")
        .toLowerCase();
      const slug = sanitizeBranchName(base)
        .replace(/^[-/]+|[-/]+$/g, "")
        .slice(0, 48);
      suggested = `feat/${slug || "update"}`;
    }
    return sanitizeBranchName(suggested);
  }

  async function createAutomaticBranch() {
    const project = sessionsProject;
    if (!project || branchBusy) return;
    setBranchBusy(true);
    try {
      const base = await suggestBranchName();
      let name = base;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          const result = await api.gitBranch(project.id, name, true);
          setGitBranch((current) => ({
            current: result.current,
            branches: Array.from(new Set([...(current?.branches ?? []), result.current])).sort(),
          }));
          setBranchPickerOpen(false);
          useApp.getState().notify("success", `Branch ${result.current} criada.`);
          return;
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : "";
          if (attempt < 3 && /already exists|já existe/i.test(message)) {
            name = `${base}-${attempt + 1}`;
            continue;
          }
          throw cause;
        }
      }
    } catch (cause) {
      useApp.getState().notify(
        "error",
        cause instanceof Error ? cause.message : "Não foi possível criar a branch.",
      );
    } finally {
      setBranchBusy(false);
    }
  }

  useEffect(() => {
    const open = (event: Event) => {
      const tool = (event as CustomEvent<string>).detail;
      if (tool === "db" || tool === "files") {
        void openRightTool(tool);
      } else if (tool === "browser" || tool === "terminal") {
        void openToolModal(tool);
      }
    };
    window.addEventListener("jeff:open-tool", open);
    return () => window.removeEventListener("jeff:open-tool", open);
  }, [selectedRoom]);

  useEffect(() => {
    const open = (event: Event) => {
      const section = (event as CustomEvent<{ section?: Section }>).detail?.section;
      if (section) openSettingsScreen(section);
    };
    window.addEventListener("jeff:open-settings", open);
    return () => window.removeEventListener("jeff:open-settings", open);
  }, []);

  useEffect(() => {
    if (!sidebarMenu) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSidebarMenu(null);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [sidebarMenu]);

  function openEditorFile(path: string, line?: number) {
    if (!sessionsProject) return;
    const tabId = `editor:${sessionsProject.id}:${path}`;
    const app = useApp.getState();
    app.openTab({
      id: tabId,
      kind: "editor",
      title: basename(path),
      projectId: sessionsProject.id,
      path,
      line,
    });
    if (line) app.updateTab(tabId, { line });
    setEditorTarget({ tabId, path, line });
  }

  async function closeEditorFile() {
    if (!editorTarget) return;
    const tab = useApp.getState().tabs.find((item) => item.id === editorTarget.tabId);
    if (tab?.dirty) {
      const ok = await confirm({
        title: "Descartar as alterações?",
        message: "As mudanças deste arquivo serão perdidas.",
        confirmLabel: "Descartar",
        danger: true,
      });
      if (!ok) return;
    }
    useApp.getState().closeTab(editorTarget.tabId);
    setEditorTarget(null);
  }

  function openThread(
    targetRoom: Room | null = selectedRoom,
    repoPath?: string,
    target: { chatId?: string; botId?: string } | null = null,
  ) {
    if (!targetRoom || targetRoom.kind !== "room" || targetRoom.repos.length === 0) return;
    const chatId = target?.chatId ?? null;
    setActiveThreadId(chatId);
    setThreadTarget(target);
    void ensureChannelRepoProject(targetRoom, channelRepoFor(targetRoom, repoPath)).catch((cause) => {
      useApp.getState().notify(
        "error",
        cause instanceof Error ? cause.message : "Não foi possível abrir a conversa do repo.",
      );
    });
    setView("chat");
    setMenuOpen(false);
  }

  function channelTools() {
    const room = selectedRoom;
    if (!room || room.kind !== "room") return null;
    const ready = room.repos.length > 0;
    const showFiles = ready && featureEnabled(workspaceFeatures, "files");
    const showDb = ready && featureEnabled(workspaceFeatures, "databases");
    const openTool = (view: "files" | "db") => {
      if (rightView === view && rightOpen) return;
      void openRightTool(view);
    };
    return (
      <ConversationToolBar
        channelActive={activeThreadId === null}
        browserActive={toolActivity.browser}
        terminalActive={terminalOpen || toolActivity.terminal}
        filesActive={showFiles && rightView === "files"}
        generatedActive={rightOpen && rightView === "generated"}
        databaseActive={showDb && databaseOpen}
        onChannel={() => { setActiveThreadId(null); setThreadTarget(null); }}
        onBrowser={() => void openToolModal("browser")}
        onTerminal={() => void openToolModal("terminal")}
        onFiles={showFiles ? () => openTool("files") : undefined}
        onGenerated={openGenerated}
        onDatabase={showDb ? () => void openDatabaseModal() : undefined}
      />
    );
  }

  function dbTabFor(target: { profileId: string; table: SchemaTable; driver: string }, project: Project): Tab {
    const { profileId, table, driver } = target;
    const schema = table.schema;
    let sql = "";
    if (driver === "mongodb") {
      sql = JSON.stringify({ database: schema, collection: table.name, filter: {}, limit: 100 }, null, 2);
    } else if (driver === "redis") {
      sql = "SCAN 0 COUNT 100";
    } else if (driver === "elasticsearch") {
      sql = JSON.stringify({ index: table.name, body: { query: { match_all: {} }, size: 100 } }, null, 2);
    } else if (driver === "neo4j") {
      sql = `MATCH (n:${table.name}) RETURN n LIMIT 100;`;
    } else if (driver === "cassandra") {
      sql = `SELECT * FROM ${schema}.${table.name} LIMIT 100;`;
    } else {
      sql = `SELECT * FROM ${quoteIdentifier(driver, schema, table.name)} LIMIT 100;`;
    }
    const editable = !["mongodb", "redis", "elasticsearch", "neo4j", "cassandra"].includes(driver);
    return {
      id: `db:table:${project.id}:${profileId}:${schema}.${table.name}`,
      kind: "db",
      title: table.name,
      projectId: project.id,
      profileId,
      sql,
      autoRun: true,
      table: editable
        ? {
            schema,
            name: table.name,
            primary: table.columns.filter((column) => column.primary).map((column) => column.name),
          }
        : undefined,
    };
  }

  async function selectChannelRepo(path: string) {
    if (!selectedRoom || selectedRoom.kind !== "room") return;
    if (channelRepoFor(selectedRoom) === path) return;
    setChannelRepoRepoPath(path);
    setChannelRepoProjectId(null);
    if (activeThreadId !== null) {
      await openThread(selectedRoom, path);
      return;
    }
    if (rightView === "files" || rightView === "db") {
      await openRightTool(rightView, selectedRoom, path);
    }
  }

  /**
   * Where a bell item lands: a room stays in the Slack shell; an agent
   * completion opens the Sessions tool of the channel that owns its repo.
   */
  async function openInboxItem(item: {
    projectId?: string;
    chatId?: string;
    botId?: string;
    roomId?: string;
  }) {
    // The phone manages its own panes, so it receives the notification and
    // decides between the channel repo tools and a room.
    if (mobile) {
      window.dispatchEvent(new CustomEvent("jeff:mobile-notification", { detail: item }));
      return;
    }
    const room = item.roomId
      ? allRooms.find((candidate) => candidate.id === item.roomId)
      : null;
    if (room) {
      selectRoom(room);
      setMenuOpen(false);
      return;
    }
    if (!item.projectId || (!item.chatId && !item.botId)) return;
    try {
      let project = useApp.getState().projects.find((candidate) => candidate.id === item.projectId);
      if (!project) {
        project = (await api.projects()).find((candidate) => candidate.id === item.projectId);
      }
      if (!project) return;
      const target = allRooms.find(
        (candidate) => candidate.kind === "room" && candidate.repos.includes(project.root),
      );
      if (!target) return;
      selectRoom(target);
      await openThread(target, project.root, { chatId: item.chatId, botId: item.botId });
    } catch {
      // A stale notification must not keep the user from using the channel.
    }
  }

  useEffect(() => {
    if (view !== "chat" || !selectedRoomId) return;
    if (!notifications.some((notification) => !notification.read && notification.roomId === selectedRoomId)) return;
    markRoomNotificationsRead(selectedRoomId);
  }, [markRoomNotificationsRead, notifications, selectedRoomId, view]);

  const composerMembers = useMemo(
    () =>
      (selectedRoom?.members ?? [])
        .filter((member) => member.id !== me?.id)
        .map((member) => {
          const look = (member.avatar ?? {}) as { kind?: string; avatar?: string; color?: string };
          return {
            id: member.id,
            name: member.name,
            role: member.kind === "bot" ? "Agente" : "Membro",
            kind: member.kind as "bot" | "human",
            avatar:
              member.kind === "bot"
                ? ((look.kind === "agent" && look.avatar ? look.avatar : "jeff-logo") as BotAvatarName)
                : undefined,
            color: look.color,
          };
        }),
    [me?.id, selectedRoom],
  );

  const roomTitle =
    selectedRoom?.kind === "dm"
      ? personName(selectedRoom, me) || agent?.name || "Conversa"
      : selectedRoom?.name ?? "workspace";
  const roomSubtitle =
    selectedRoom?.kind === "dm"
      ? agent
        ? "Seu braço direito · age com as suas permissões"
        : "Conversa direta"
      : selectedRoom?.title || (selectedRoom ? `${selectedRoom.members.length} membros` : "Escolha um canal");

  return (
    <main className={`jeff-workspace-home${collapsed ? " is-collapsed" : ""}${mobile ? " is-mobile" : ""}`}>
      {mobile ? (
        <WorkspaceMobile
          status={status}
          teamName={status.teamName || "Seu workspace"}
          workspaceLogo={workspaceLogo}
          memberCount={status.memberCount}
          bots={bots}
          me={me}
          rooms={allRooms}
          categories={categories}
          teamMembers={teamMembers}
          user={user}
          userName={userName}
          userFace={userFace}
          userStatus={userStatus}
          isAdmin={status.isAdmin}
          unread={notifications.filter((notification) => !notification.read).length}
          roomUnread={notifications.filter((notification) => !notification.read && notification.roomId).length}
          unreadRoomIds={new Set(notifications.filter((notification) => !notification.read && notification.roomId).map((notification) => notification.roomId as string))}
          activeAgents={activeAgents.length}
          selectedRoomId={selectedRoomId}
          selectedRoom={selectedRoom}
          agent={agent}
          messages={messages}
          people={people}
          roomTitle={roomTitle}
          roomSubtitle={roomSubtitle}
          draft={draft}
          boardProject={boardProject}
          welcome={
            <WelcomeCard
              agentName={agent?.name || "Jeff"}
              teamName={status.teamName}
              aiReady={aiModels.length > 0}
              aiModelCount={aiModels.length}
              onConnect={() => openSettingsScreen("harness")}
              onInvite={() => setInviteOpen(true)}
              onSettings={() => openSettingsScreen("connectors")}
            />
          }
          onSelectRoom={selectRoom}
          onOpenAgent={openAgent}
          onEditPerson={(person) => setPersonEdit(teamUsers.find((item) => item.id === person.id) ?? person)}
          onEditAgent={setAgentEdit}
          onCreateChannel={openChannel}
          onCreateCategory={openNewCategory}
          onEditChannel={openChannelEdit}
          onRenameCategory={openEditCategory}
          onOpenChannelAgents={openChannelAgents}
          onOpenChannelRepos={() => void openRepos()}
          onDraft={(value) => setDraft(draftKey, value)}
          onSend={(text, files) => void send(text, files)}
          onOpenNotification={openInboxItem}
          onView={changeView}
          onInvite={() => setInviteOpen(true)}
          onWorkspaceUpdated={onStatusChange}
          onCreateAgent={() => startNewAgent()}
          onTeamChanged={() => {
            void refreshPrincipals();
            void refreshChannels();
            void refreshTeamUsers();
          }}
        />
      ) : (
      <>
      {collapsed ? (
        <WorkspaceRail
          workspaceLogo={workspaceLogo}
          onExpand={() => {
            if (window.matchMedia("(max-width: 640px)").matches) {
              setCollapsed(false);
              setMenuOpen(true);
            } else {
              setCollapsed(false);
            }
          }}
          view={view}
          onOpenNav={openNav}
          isNavActive={isNavActive}
          channels={visibleChannels}
          categories={categories}
          navItems={orderedNav}
          selectedRoomId={selectedRoomId}
          onSelectRoom={selectRoom}
          onContextMenu={openSidebarMenu}
          userName={userName}
          userFace={userFace}
          userStatus={userStatus}
          onStatusChange={(value) => updatePrefs({ userStatus: value })}
          onOpenNotification={openInboxItem}
          onOpenView={changeView}
        />
      ) : (
      <aside
        className={`ws-sidebar${menuOpen ? " is-open" : ""}`}
        onContextMenu={openSidebarMenu}
      >
        <div className="ws-ambient" aria-hidden="true" />
        <SidebarJeffs subtle />
        <div className="ws-workspace-head">
          <button
            ref={workspaceMenuTrigger}
            type="button"
            className="ws-workspace"
            aria-haspopup="dialog"
            aria-expanded={workspaceMenuOpen}
            aria-label={`Menu do workspace ${status.teamName || "Seu workspace"}`}
            title="Menu do workspace"
            onClick={() => {
              setWorkspaceMenuSection(null);
              setWorkspaceMenuOpen(true);
            }}
          >
            <span className="ws-workspace-mark">
              <img src={workspaceLogo} alt="" draggable={false} />
            </span>
            <span className="ws-workspace-title">
              <strong>{status.teamName || "Seu workspace"}</strong>
              <small>
                {status.memberCount} {status.memberCount === 1 ? "membro" : "membros"} ·{" "}
                {bots.length} {bots.length === 1 ? "agente" : "agentes"}
              </small>
            </span>
            <Icon name="cog" size={16} className="ws-workspace-gear" />
          </button>
        </div>

        <div className="ws-search">
          <div className="ws-search-row">
            <WorkspaceSearch
              projectId={boardProject.id}
              rooms={allRooms}
              people={people.size ? [...people.values()] : []}
              bots={bots}
              me={me}
              views={NAV_ITEMS}
              onOpenRoom={(roomId) => {
                const room = allRooms.find((item) => item.id === roomId);
                if (room) selectRoom(room);
              }}
              onOpenAgent={(bot) => void openAgent(bot)}
              onOpenView={(next) => {
                const item = NAV_ITEMS.find((candidate) => candidate.id === next);
                if (item) openNav(item);
              }}
              onOpenCard={(roomId) => {
                const room =
                  (roomId ? allRooms.find((item) => item.id === roomId) : null) ??
                  selectedRoom ??
                  allRooms.find((item) => item.kind === "room");
                if (room) setSelectedRoomId(room.id);
                changeView("tasks");
              }}
            />
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon="sidebar"
              className="ws-collapse-button"
              aria-label="Recolher barra"
              onClick={() => {
                if (window.matchMedia("(max-width: 640px)").matches) setMenuOpen(false);
                else setCollapsed(true);
              }}
            />
          </div>
        </div>

        <nav className="ws-nav" aria-label="Workspace">
          {orderedNav.map((item) => (
            <ListRow
              key={item.id}
              className={[
                isNavActive(item) ? "is-active" : "",
                draggedNav === item.id ? "is-dragging" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              data-drop={overNav?.id === item.id && overNav.where}
              data-sort-id={item.id}
              lead={<Icon name={item.icon} size={16} />}
              title={item.label}
              trailing={
                <span
                  className="ws-nav-grip"
                  draggable
                  role="button"
                  tabIndex={-1}
                  aria-label={`Mover ${item.label}`}
                  title={`Mover ${item.label}`}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                  }}
                  onDragStart={(event) => {
                    setDraggedNav(item.id);
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", item.id);
                    const row = event.currentTarget.closest<HTMLElement>(".ac-row");
                    if (row) event.dataTransfer.setDragImage(row, 24, row.clientHeight / 2);
                  }}
                  onDragEnd={() => {
                    setDraggedNav(null);
                    setOverNav(null);
                  }}
                >
                  <Icon name="grip" size={14} />
                </span>
              }
              onClick={() => openNav(item)}
              onDragOver={(event) => {
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                const rect = event.currentTarget.getBoundingClientRect();
                const where = event.clientY > rect.top + rect.height / 2 ? "after" : "before";
                placeNav(item.id, where, event.currentTarget.closest<HTMLElement>(".ws-nav"));
                if (overNav?.id !== item.id || overNav.where !== where) setOverNav({ id: item.id, where });
              }}
              onDragLeave={() => setOverNav((current) => (current?.id === item.id ? null : current))}
              onDrop={(event) => {
                event.preventDefault();
                const rect = event.currentTarget.getBoundingClientRect();
                const where = event.clientY > rect.top + rect.height / 2 ? "after" : "before";
                reorderNav(item.id, where);
              }}
              onKeyDown={(event) => {
                if (!event.altKey || !event.shiftKey) return;
                if (event.key === "ArrowUp") {
                  event.preventDefault();
                  moveNav(item.id, -1);
                } else if (event.key === "ArrowDown") {
                  event.preventDefault();
                  moveNav(item.id, 1);
                }
              }}
            />
          ))}
        </nav>

        <div className="ws-sidebar-scroll">
          <section className="ws-group" data-open="true" {...sectionProps("channels")}>
            <div className="ws-group-body">
              {uncategorizedChannels.map(channelRow)}
              {visibleChannels.length === 0 ? (
                <p className="ws-empty">Nenhum canal ainda.</p>
              ) : null}
              {categorizedChannels.map(({ category, rooms }) => {
                const open = openCategories[category.id] !== false;
                const drop = overCategory?.id === category.id ? overCategory.where : undefined;
                return (
                  <div
                    className="ws-category"
                    data-open={open}
                    data-drop={drop}
                    key={category.id}
                    onDragOver={(event) => {
                      if (!draggedCategory || draggedCategory === category.id) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                      const head = event.currentTarget.querySelector<HTMLElement>(".ws-category-head");
                      const rect = (head ?? event.currentTarget).getBoundingClientRect();
                      const where = event.clientY > rect.top + rect.height / 2 ? "after" : "before";
                      if (overCategory?.id !== category.id || overCategory.where !== where) {
                        setOverCategory({ id: category.id, where });
                      }
                    }}
                    onDragLeave={() =>
                      setOverCategory((current) => (current?.id === category.id ? null : current))
                    }
                    onDrop={(event) => {
                      event.preventDefault();
                      if (!draggedCategory) return;
                      const head = event.currentTarget.querySelector<HTMLElement>(".ws-category-head");
                      const rect = (head ?? event.currentTarget).getBoundingClientRect();
                      const where = event.clientY > rect.top + rect.height / 2 ? "after" : "before";
                      reorderCategory(draggedCategory, category.id, where);
                    }}
                  >
                    <div className="ws-category-head">
                      <button
                        type="button"
                        className="ws-category-toggle"
                        aria-expanded={open}
                        onClick={() => toggleCategory(category.id)}
                      >
                        <CategoryGlyph category={category} size={22} className="ws-category-glyph" />
                        <span className="ws-category-label">{category.name}</span>
                        <Icon name="chevronDown" size={14} className="ws-category-chevron" />
                      </button>
                      {status.isAdmin ? (
                        <span
                          className="ws-category-grip"
                          draggable
                          role="button"
                          tabIndex={-1}
                          aria-label={`Mover ${category.name}`}
                          title={`Mover ${category.name}`}
                          onClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                          }}
                          onDragStart={(event) => {
                            setDraggedCategory(category.id);
                            setOverCategory(null);
                            event.dataTransfer.effectAllowed = "move";
                            event.dataTransfer.setData("text/plain", category.id);
                            const head = event.currentTarget.closest<HTMLElement>(".ws-category-head");
                            if (head) event.dataTransfer.setDragImage(head, 24, head.clientHeight / 2);
                          }}
                          onDragEnd={() => {
                            setDraggedCategory(null);
                            setOverCategory(null);
                          }}
                        >
                          <Icon name="grip" size={14} />
                        </span>
                      ) : null}
                      {status.isAdmin ? (
                        <>
                          <Button
                            variant="ghost"
                            size="sm"
                            iconOnly
                            icon="plus"
                            className="ws-group-add"
                            aria-label={`Novo canal em ${category.name}`}
                            onClick={() => openChannel(category.id)}
                          />
                          <Button
                            variant="ghost"
                            size="sm"
                            iconOnly
                            icon="cog"
                            className="ws-group-add ws-category-gear"
                            aria-label={`Opções de ${category.name}`}
                            title={`Opções de ${category.name}`}
                            onClick={() => openEditCategory(category)}
                          />
                        </>
                      ) : null}
                    </div>
                    {open ? (
                      <div className="ws-category-body">
                        {rooms.map(channelRow)}
                        {rooms.length === 0 ? (
                          <p className="ws-empty">Nenhum canal nesta categoria.</p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>

          <section className="ws-group" data-open={openSections.dms} {...sectionProps("dms")}>
            <div className="ws-group-head">
              <button
                type="button"
                className="ws-group-toggle"
                aria-expanded={openSections.dms}
                onClick={() => toggleSection("dms")}
              >
                <span className="ws-group-label">Mensagens diretas</span>
                <Icon name="chevronDown" size={14} className="ws-group-chevron" />
              </button>
              {sectionGrip("dms")}
            </div>
            {openSections.dms ? (
              <div className="ws-group-body">
                {visibleDms.length === 0 ? (
                  <p className="ws-dm-note">Suas conversas com membros aparecem aqui.</p>
                ) : null}
                {visibleDms.map((room) => {
                  const member = room.members.find((item) => item.id !== me?.id);
                  const name = personName(room, me) || room.name;
                  const unread = roomUnread.get(room.id) ?? 0;
                  const active = view === "chat" && selectedRoomId === room.id;
                  const row = teamMembers.find((item) =>
                    (item.bot && item.bot.id === member?.id) ||
                    (item.principal && item.principal.id === member?.id) ||
                    (item.user && member?.userId != null && item.user.id === member.userId),
                  );
                  const presence = row?.status ?? (member?.id === me?.id ? userStatus : "offline");
                  const statusText = row?.statusText ?? MEMBER_STATUS_LABEL[presence];
                  const tags = member?.tags ?? [];
                  return (
                    <div className="ws-agent-wrap ws-team-member ws-dm-member" key={room.id}>
                      <button
                        type="button"
                        className={`ws-agent-row${active ? " is-active" : ""}`}
                        onClick={() => selectRoom(room)}
                      >
                        <span className="ws-member-face">{faceOf(member, 36)}</span>
                        <span className="ws-agent-copy">
                          <span className="ws-member-line">
                            <strong>{name}</strong>
                            {tags.length > 0 ? (
                              <span className="ws-member-tags">
                                {tags.slice(0, 2).map((tag) => (
                                  <span className="ws-tag" key={tag}>
                                    <TagIconMark icon={member?.tagIcons?.[tag]} size={12} />
                                    {tag}
                                  </span>
                                ))}
                              </span>
                            ) : null}
                            {unread > 0 ? (
                              <span className="ws-row-bell" aria-label={`${unread} respostas`}>
                                <Icon name="bell" size={14} />
                                <span>{unread}</span>
                              </span>
                            ) : null}
                          </span>
                          <PresenceLine status={presence} label={statusText} className="ws-member-status" />
                        </span>
                      </button>
                      <Button
                        variant="ghost"
                        size="sm"
                        iconOnly
                        icon="close"
                        className="ws-row-action ws-dm-close"
                        aria-label={`Fechar conversa com ${name}`}
                        title="Fechar conversa"
                        onClick={(event) => {
                          event.stopPropagation();
                          void closeDm(room);
                        }}
                      />
                    </div>
                  );
                })}
              </div>
            ) : null}
          </section>
        </div>

        <footer className="ws-user">
          <Menu
            align="start"
            label="Seu status"
            trigger={
              <button
                type="button"
                className="ws-user-profile"
                aria-label={`Seu status: ${MEMBER_STATUS_LABEL[userStatus]}`}
                title="Mudar o seu status"
              >
                <span className="ws-user-face">
                  {userFace ?? <Avatar kind="person" name={userName} size="sm" />}
                </span>
                <span className="ws-user-copy">
                  <strong>{userName}</strong>
                  <small data-status={userStatus}>
                    <PresenceLine status={userStatus} />
                  </small>
                </span>
              </button>
            }
          >
            <MenuRadioGroup
              label="Seu status"
              value={userStatus}
              onValueChange={(value) => updatePrefs({ userStatus: value })}
              options={(["online", "working", "away", "busy", "offline"] as MemberStatus[]).map((value) => ({
                value,
                label: MEMBER_STATUS_LABEL[value],
                leading: <PresenceMark status={value} />,
              }))}
            />
          </Menu>
          <div className="ws-user-actions">
            <ThemeToggle className="ws-theme-toggle" />
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon="checks"
              className={view === "tasks" ? "is-active" : undefined}
              aria-label="Tarefas"
              title="Tarefas"
              onClick={() => changeView("tasks")}
            />
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon="calendar"
              className={view === "calendar" ? "is-active" : undefined}
              aria-label="Calendário"
              title="Calendário"
              onClick={() => changeView("calendar")}
            />
            <NotificationBell onOpenNotification={openInboxItem} />
          </div>
        </footer>
      </aside>
      )}
      {menuOpen ? (
        <button
          type="button"
          className="ws-backdrop"
          aria-label="Fechar menu"
          onClick={() => setMenuOpen(false)}
        />
      ) : null}

      <div className="ws-work">
      <div className="ws-pages">
      <div className="ws-shell" key={`${view}:${selectedRoomId}`}>
        {view === "chat" ? (
        <>
        <header className="ws-main-head">
          <span className="ws-main-identity">
            <span className={`ws-main-face${selectedRoom?.kind === "room" ? " is-room" : ""}`}>
              {selectedRoom?.kind === "room" && !selectedRoom.icon ? (
                <Icon name="channel" size={20} />
              ) : selectedRoom?.kind === "room" ? (
                <img src={selectedRoom.icon} alt="" draggable={false} />
              ) : (
                faceOf(agent, 32)
              )}
            </span>
            <span className="ws-main-title">
              <h1>{roomTitle}</h1>
              {roomSubtitle ? (
                <>
                  <span className="ws-main-dot" aria-hidden="true" />
                  <p>{roomSubtitle}</p>
                </>
              ) : null}
            </span>
            {selectedRoom?.kind === "room" && selectedRoom.repos.length > 1 ? (
              <Menu
                align="start"
                label="Repositório do canal"
                trigger={
                  <Button
                    variant="ghost"
                    size="sm"
                    icon="repo"
                    className="ws-repo-trigger"
                    disabled={channelRepoBusy}
                    aria-label={`Repositório ${activeChannelRepo.split("/").pop()}`}
                    title={activeChannelRepo}
                  >
                    <span className="ws-repo-label">{activeChannelRepo.split("/").pop()}</span>
                    <Icon name="chevronDown" size={14} className="ws-repo-caret" />
                  </Button>
                }
              >
                <MenuRadioGroup
                  label="Repositório"
                  value={activeChannelRepo}
                  onValueChange={(value) => void selectChannelRepo(value)}
                  options={selectedRoom.repos.map((path) => ({
                    value: path,
                    label: path.split("/").pop() || path,
                  }))}
                />
              </Menu>
            ) : null}
            {selectedRoom?.kind === "room" &&
            selectedRoom.repos.length > 0 &&
            sessionsProject &&
            gitBranch ? (
              <Button
                variant="ghost"
                size="sm"
                icon="gitPull"
                className="ws-repo-trigger ws-branch-trigger"
                disabled={branchBusy}
                aria-label={`Branch ${gitBranch.current || "sem branch"}`}
                title={gitBranch.current || "sem branch"}
                onClick={() => {
                  setBranchFilter("");
                  setBranchPickerOpen(true);
                }}
              >
                <span className="ws-repo-label">{gitBranch.current || "sem branch"}</span>
                <Icon name="chevronDown" size={14} className="ws-repo-caret" />
              </Button>
            ) : null}
          </span>
          <span className="ws-main-actions">
            {selectedRoom ? (
              <NotificationBell
                roomId={selectedRoom.id}
                hideWhenEmpty
                onOpenNotification={openInboxItem}
              />
            ) : null}
            {channelTools()}
            {activeThreadId === null ? (
              <div className={`ws-header-searchfield${chatSearchOpen ? " is-open" : ""}`}>
                <SearchField
                  value={chatQuery}
                  onChange={(event) => setChatQuery(event.target.value)}
                  placeholder="Buscar nesta conversa"
                  size="sm"
                  onClear={() => setChatQuery("")}
                  clearLabel="Limpar busca"
                  autoFocus={chatSearchOpen}
                />
                <Menu
                  align="end"
                  label="Filtros"
                  trigger={
                    <Button variant="ghost" size="sm" iconOnly icon="filter" aria-label="Filtros da conversa" />
                  }
                >
                  <MenuCheckboxItem
                    checked={linkOnly}
                    onCheckedChange={setLinkOnly}
                    icon="link"
                    description="tem: link, arquivo, imagem ou cartão"
                  >
                    Com link, arquivo, imagem ou cartão
                  </MenuCheckboxItem>
                </Menu>
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon="close"
                  aria-label="Fechar busca"
                  title="Fechar busca"
                  onClick={() => { setChatSearchOpen(false); setChatQuery(""); }}
                />
              </div>
            ) : null}
            {activeThreadId === null ? (
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                icon="search"
                className={`ws-header-search${chatSearchOpen ? " is-active" : ""}`}
                aria-label="Buscar nesta conversa"
                title="Buscar nesta conversa"
                onClick={() => setChatSearchOpen((value) => !value)}
              />
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon="sidebar"
              className={`ws-right-toggle${rightOpen ? " is-active" : ""}`}
              aria-label={rightOpen ? "Fechar barra da direita" : "Abrir barra da direita"}
              title={rightOpen ? "Fechar barra da direita" : "Abrir barra da direita"}
              onClick={() => setRightOpen((value) => !value)}
            />
          </span>
        </header>
        </>
        ) : null}
        <div className="ws-body">
        <section className="ws-main">
        {view === "chat" ? (
          <>
          {activeThreadId !== null ? (
            sessionsProject ? (
              <div className="ws-thread-body">
                <SessionsChat
                  project={sessionsProject}
                  ready={sessionsReady}
                  initialChatId={threadTarget?.chatId}
                  initialBotId={threadTarget?.botId}
                  channelId={selectedRoom?.id}
                />
              </div>
            ) : (
              <div className="ws-chat-loading">Carregando conversa…</div>
            )
          ) : (
            <>
            <div className="ws-messages">
              <div className="ws-message-list">
                {messages.length === 0 && agent ? (
                  <Message
                    className="ws-arrival-message"
                    avatar={faceOf(agent, 28)}
                    author={agent.name}
                    time={formatTime(Date.now())}
                    agent
                  >
                    <MessageText>
                      Oi, eu sou {agent.name}. Monto o time com você. Crio os agentes, conecto os
                      apps e convido os membros. Nada muda sem você pedir, e eu faço só o que você
                      pode fazer.
                    </MessageText>
                  </Message>
                ) : null}
                <DiscordMessages
                  messages={visibleMessages.filter((message) => message.text.trim())}
                  people={[...people.values()]}
                  me={me}
                  projectId={boardProject?.id}
                />
                {liveRun || liveText ? (
                  <LiveAgentCard
                    agent={people.get(liveActorId) ?? agent}
                    thinking={liveThinking}
                    tool={liveTool}
                    text={liveText}
                    projectId={boardProject?.id}
                  />
                ) : null}
                <div ref={bottom} />
              </div>
            </div>
            <footer className="ws-composer">
              <AgentComposer
                value={draft}
                onChange={(value) => setDraft(draftKey, value)}
                onSend={(text, files) => void send(text, files)}
                busy={false}
                placeholder={
                  selectedRoom?.kind === "dm"
                    ? `Mensagem para ${roomTitle}`
                    : `Mensagem em #${roomTitle}`
                }
                wide
                allowAttachments
                history={messages.filter((message) => message.author.kind === "human").map((message) => message.text)}
                members={composerMembers}
                ariaLabel={`Mensagem para ${roomTitle}`}
              />
            </footer>
            </>
          )}
          {terminalOpen && sessionsProject ? (
            <div className="ws-terminal-dock">
              <Suspense fallback={<div className="ws-tool-loading"><PixelSpinner size={16} /> Abrindo terminal…</div>}>
                <TerminalPanel
                  key={sessionsProject.id}
                  project={sessionsProject}
                  dock
                  activityNonce={terminalActivity}
                  onOpenFile={openEditorFile}
                  onClose={() => setTerminalOpen(false)}
                />
              </Suspense>
            </div>
          ) : null}
          </>
        ) : null}

        {view === "tasks" ? (
          <div className="ws-panel ws-tasks"><Board project={boardProject} people={people.size ? [...people.values()] : []} onOpenRoom={(id) => {
            const room = allRooms.find((item) => item.id === id);
            if (room) selectRoom(room);
          }} /></div>
        ) : null}
        {view === "calendar" ? (
          <div className="ws-panel ws-calendar-panel">
            <CalendarPanel
              project={boardProject}
              rooms={allRooms}
              bots={bots}
              people={people.size ? [...people.values()] : []}
              selectedRoomId={selectedRoomId}
            />
          </div>
        ) : null}
        {error ? <p className="ws-error">{error}</p> : null}
      </section>
      </div>
      </div>
      </div>
      {view === "chat" && rightOpen ? (
        <aside
          className={`ws-team-sidebar${rightView !== "team" ? " is-aux" : ""}`}
          aria-label="Barra da direita"
        >
          <div className="ws-ambient" aria-hidden="true" />
          <SidebarJeffs subtle />
          {rightView === "team" ? (
            <div className="ws-team-scroll">
              <section className="ws-group" aria-label="Equipe">
                <div className="ws-group-head">
                  <span className="ws-group-label">Equipe</span>
                  <span className="ws-group-count">{channelTeamMembers.length}</span>
                  <span className="ws-group-spacer" aria-hidden="true" />
                  {status.isAdmin ? (
                    <Menu
                      align="end"
                      label="Adicionar à equipe"
                      trigger={
                        <Button
                          variant="ghost"
                          size="sm"
                          iconOnly
                          icon="plus"
                          className="ws-group-add"
                          aria-label="Adicionar à equipe"
                        />
                      }
                    >
                      <MenuItem icon="agent" onSelect={() => startNewAgent()}>
                        Novo agente
                      </MenuItem>
                      <MenuItem icon="personAdd" onSelect={() => setInviteOpen(true)}>
                        Novo usuário
                      </MenuItem>
                    </Menu>
                  ) : null}
                </div>
                <div className="ws-group-body">
                  {channelTeamMembers.map((member) => {
                    const active =
                      member.bot &&
                      selectedRoom?.kind === "dm" &&
                      selectedRoom.members.some((item) => item.id === member.bot?.id);
                    return (
                      <div className="ws-agent-wrap ws-team-member" key={member.key}>
                        <button
                          type="button"
                          className={`ws-agent-row${active ? " is-active" : ""}`}
                          onClick={() => {
                            if (member.bot) void openAgent(member.bot);
                            else if (member.user) setPersonEdit(member.user);
                          }}
                        >
                          <span className="ws-member-face">
                            {member.principal ? faceOf(member.principal, 36) : <Avatar name={member.name} size="md" />}
                          </span>
                          <span className="ws-agent-copy">
                            <span className="ws-member-line">
                              <strong>{member.name}</strong>
                              {member.tags.length > 0 ? (
                                <span className="ws-member-tags">
                                  {member.tags.slice(0, 2).map((tag) => (
                                    <span className="ws-tag" key={tag}>
                                      <TagIconMark icon={member.tagIcons[tag]} size={12} />
                                      {tag}
                                    </span>
                                  ))}
                                </span>
                              ) : null}
                            </span>
                            <PresenceLine
                              status={member.status}
                              label={member.statusText}
                              className="ws-member-status"
                            />
                            {member.meta ? <span className="ws-member-meta">{member.meta}</span> : null}
                          </span>
                        </button>
                        {status.isAdmin ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            iconOnly
                            icon="edit"
                            className="ws-row-action ws-team-edit"
                            aria-label={`Editar ${member.name}`}
                            title={`Editar ${member.name}`}
                            onClick={() => {
                              if (member.bot) setAgentEdit(member.bot);
                              else if (member.user) setPersonEdit(member.user);
                            }}
                          />
                        ) : null}
                      </div>
                    );
                  })}
                  {channelTeamMembers.length === 0 ? <p className="ws-dm-note">Ninguém neste canal ainda.</p> : null}
                </div>
              </section>
            </div>
          ) : rightView === "generated" || sessionsProject ? (
            <div className="ws-side-panel">
              <SidebarHeader
                icon={<Icon name={auxIcon} size={16} />}
                title={auxTitle}
                actions={
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    icon="close"
                    aria-label={`Fechar ${auxTitle} e voltar à equipe`}
                    title="Fechar e voltar à equipe"
                    onClick={closeRightTool}
                  />
                }
              />
              <div className="ws-side-panel__body">
                {rightView === "generated" ? (
                  <ChannelFilesPanel roomId={selectedRoom?.id ?? ""} roomName={roomTitle} />
                ) : (
                  <Suspense fallback={<div className="ws-side-loading">Carregando…</div>}>
                    {rightView === "files" && sessionsProject ? (
                      <ExplorerPanel
                        project={sessionsProject}
                        embedded
                        onOpenFile={openEditorFile}
                      />
                    ) : null}
                    {rightView === "db" && sessionsProject ? (
                      <DatabasesPanel
                        project={sessionsProject}
                        embedded
                        onOpenTable={(profileId, table, driver) => setDbTarget({ profileId, table, driver })}
                      />
                    ) : null}
                  </Suspense>
                )}
              </div>
            </div>
          ) : (
            <div className="ws-side-loading">Abrindo…</div>
          )}
        </aside>
      ) : null}
      </div>
      </>
      )}


      <Dialog
        open={branchPickerOpen && Boolean(sessionsProject)}
        onOpenChange={setBranchPickerOpen}
        title="Branches"
        description="Troque de branch ou crie uma nova no repositório atual."
        closeLabel="Fechar"
        width={480}
      >
        <DialogBody className="ws-branch-picker">
          <div className="ws-branch-current">
            <Icon name="gitPull" size={14} />
            <span>Branch atual</span>
            <strong title={gitBranch?.current || "sem branch"}>
              {gitBranch?.current || "sem branch"}
            </strong>
          </div>
          <div className="ws-branch-actions">
            <SearchField
              value={branchFilter}
              onChange={(event) => setBranchFilter(event.target.value)}
              placeholder="Filtrar branches"
              size="sm"
              onClear={() => setBranchFilter("")}
              clearLabel="Limpar filtro"
            />
            <Button
              variant="default"
              size="sm"
              icon="brainAgent"
              loading={branchBusy}
              disabled={branchBusy}
              title="Criar uma nova branch com nome automático"
              onClick={() => void createAutomaticBranch()}
            >
              Nova branch
            </Button>
          </div>
          <div className="ws-branch-list">
            {visibleBranches.map((name) => {
              const current = name === gitBranch?.current;
              return (
                <button
                  key={name}
                  type="button"
                  className={`ws-branch-row${current ? " is-current" : ""}`}
                  disabled={branchBusy}
                  onClick={() => void switchGitBranch(name)}
                >
                  <Icon name="gitPull" size={14} />
                  <span>{name}</span>
                  {current ? (
                    <span className="ws-branch-check">
                      <Icon name="check" size={14} />
                    </span>
                  ) : null}
                </button>
              );
            })}
            {visibleBranches.length === 0 ? (
              <p className="ws-branch-empty">Nenhuma branch encontrada.</p>
            ) : null}
          </div>
          <p className="ws-branch-count">{gitBranch?.branches.length ?? 0} branches</p>
        </DialogBody>
      </Dialog>

      <Dialog
        open={channelOpen}
        onOpenChange={setChannelOpen}
        title="Novo canal"
        description="Nome, tópico, imagem, categoria, repositórios e agentes. Quem vê o canal são as tags de cada membro."
        closeLabel="Fechar"
        width={560}
      >
        <DialogBody className="ws-form">
          <Field label="Nome do canal">
            <Input
              value={channelName}
              onChange={(event) => setChannelName(event.target.value)}
              placeholder="Ex.: marketing"
              autoFocus
            />
          </Field>
          <Field label="Tópico">
            <Input
              value={channelTopic}
              onChange={(event) => setChannelTopic(event.target.value)}
              placeholder="Do que o canal trata?"
            />
          </Field>
          <Field label="Imagem do canal">
            <IconUploadField
              value={channelIcon}
              onChange={setChannelIcon}
              placeholder={<Icon name="channel" size={20} />}
              title="Imagem do canal"
              description="Arraste para enquadrar. O quadrado é o que aparece na sidebar e no topo do canal."
            />
          </Field>
          <Field label="Repositórios do canal">
            <SearchField
              value={channelRepoQuery}
              onChange={(event) => setChannelRepoQuery(event.target.value)}
              placeholder="Buscar repo…"
              size="sm"
              onClear={() => setChannelRepoQuery("")}
              clearLabel="Limpar busca"
            />
            <div className="ws-repo-list">
              {repoLoading ? <p className="ws-muted">Carregando repos…</p> : null}
              {!repoLoading && availableRepos
                .filter((repo) => {
                  const needle = channelRepoQuery.trim().toLowerCase();
                  return !needle || `${repo.name} ${repo.path}`.toLowerCase().includes(needle);
                })
                .map((repo) => (
                  <label className="ws-repo-option" key={repo.path}>
                    <Checkbox
                      checked={channelRepos.includes(repo.path)}
                      onCheckedChange={() =>
                        setChannelRepos((current) =>
                          current.includes(repo.path)
                            ? current.filter((item) => item !== repo.path)
                            : [...current, repo.path],
                        )
                      }
                    />
                    <span>
                      <strong>{repo.name}</strong>
                      <small>{repo.path}</small>
                    </span>
                  </label>
                ))}
              {!repoLoading && availableRepos.length === 0 ? (
                <p className="ws-muted">Nenhum repositório encontrado.</p>
              ) : null}
            </div>
          </Field>
          <p className="ws-invite-hint">
            Canais com repositórios ganham Explorer, Terminal e Bancos na barra da direita.
          </p>
          <Field label="Categoria">
            <Select
              value={channelCategoryId ?? ""}
              onValueChange={(value) => {
                if (value === "__new") {
                  setChannelCategoryId(null);
                  openNewCategory();
                  return;
                }
                setChannelCategoryId(value || null);
              }}
              placeholder="Sem categoria"
              options={[
                { value: "", label: "Sem categoria" },
                ...categories.map((category) => ({ value: category.id, label: category.name })),
                ...(status.isAdmin
                  ? [{ value: "__new", label: "Nova categoria…", action: true }]
                  : []),
              ]}
            />
          </Field>
          <p className="ws-invite-hint">
            Quem vê este canal são as tags de cada membro. Aqui você escolhe os agentes que trabalham nele.
          </p>
          <Field label="Agentes">
            <div className="ws-member-picker">
              {bots.map((bot) => (
                <label className="ws-picker-row" key={bot.id}>
                  <Checkbox
                    checked={channelMembers.includes(bot.id)}
                    onCheckedChange={() =>
                      setChannelMembers((current) =>
                        current.includes(bot.id)
                          ? current.filter((id) => id !== bot.id)
                          : [...current, bot.id],
                      )
                    }
                  />
                  {faceOf(bot, 28)}
                  <span className="ws-picker-copy">
                    <strong>{bot.name}</strong>
                  </span>
                </label>
              ))}
              {bots.length === 0 ? (
                <p className="ws-muted">Nenhum agente no workspace.</p>
              ) : null}
            </div>
          </Field>
          {error ? <p className="ws-error">{error}</p> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="default" onClick={() => setChannelOpen(false)}>
            Cancelar
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void createChannel()}>
            Criar canal
          </Button>
        </DialogFooter>
      </Dialog>

      <Dialog
        open={categoryOpen}
        onOpenChange={setCategoryOpen}
        title="Nova categoria"
        description="Agrupe canais na barra lateral."
        closeLabel="Fechar"
        width={480}
      >
        <DialogBody className="ws-form">
          <Field label="Nome da categoria">
            <Input
              value={categoryName}
              onChange={(event) => setCategoryName(event.target.value)}
              placeholder="Ex.: Produto"
              autoFocus
            />
          </Field>
          <Field label="Ícone da categoria">
            <IconUploadField
              value={renameCategoryIcon}
              onChange={setRenameCategoryIcon}
              placeholder={<Icon name="layers" size={20} />}
              title="Ícone da categoria"
              description="Arraste para enquadrar. O quadrado é o que aparece na sidebar e no topo."
            />
          </Field>
          {error ? <p className="ws-error">{error}</p> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="default" onClick={() => setCategoryOpen(false)}>
            Cancelar
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void createCategory()}>
            Criar categoria
          </Button>
        </DialogFooter>
      </Dialog>

      <Dialog
        open={renamingCategory !== null}
        onOpenChange={(open) => {
          if (!open) setRenamingCategory(null);
        }}
        title="Editar categoria"
        closeLabel="Fechar"
        width={420}
      >
        <DialogBody className="ws-form">
          <Field label="Nome da categoria">
            <Input
              value={renameCategoryName}
              onChange={(event) => setRenameCategoryName(event.target.value)}
              autoFocus
            />
          </Field>
          <Field label="Ícone da categoria">
            <IconUploadField
              value={renameCategoryIcon}
              onChange={setRenameCategoryIcon}
              placeholder={<Icon name="layers" size={20} />}
              title="Ícone da categoria"
              description="Arraste para enquadrar. O quadrado é o que aparece na sidebar e no topo."
            />
          </Field>
          {error ? <p className="ws-error">{error}</p> : null}
        </DialogBody>
        <DialogFooter
          note={renamingCategory ? (
            <Button
              variant="danger"
              icon="trash"
              onClick={() => {
                const category = renamingCategory;
                if (category) void removeCategory(category).then((removed) => { if (removed) setRenamingCategory(null); });
              }}
            >
              Excluir categoria
            </Button>
          ) : undefined}
        >
          <Button variant="default" onClick={() => setRenamingCategory(null)}>
            Cancelar
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void renameCategory()}>
            Salvar
          </Button>
        </DialogFooter>
      </Dialog>

      <Dialog
        open={agentOpen}
        onOpenChange={setAgentOpen}
        title="Novo agente"
        description="Escolha um cargo para começar ou escreva as instruções do zero."
        closeLabel="Fechar"
        width={1000}
        className="ws-agent-dialog"
      >
        <DialogBody className="ws-agent-studio">
          <div className="ws-agent-list" role="listbox" aria-label="Cargos do agente">
            <ListRow
              role="option"
              aria-selected={!agentRoleId}
              className={!agentRoleId ? "is-active" : undefined}
              lead={
                <span className="ws-agent-zero">
                  <Icon name="plus" size={16} />
                </span>
              }
              title="Do zero"
              meta="Um agente com as suas próprias instruções."
              onClick={() => {
                setAgentRoleId("");
                setAgentName("");
                setAgentPersona("");
              }}
            />
            {AGENT_ROLE_GROUPS.map((group) => (
              <Fragment key={group.id}>
                <p className="ws-agent-group">
                  <Icon name={group.icon} size={14} />
                  {group.label}
                </p>
                {group.roles.map((role) => (
                  <ListRow
                    key={role.id}
                    role="option"
                    aria-selected={agentRoleId === role.id}
                    className={agentRoleId === role.id ? "is-active" : undefined}
                    lead={
                      <BotAvatar
                        bot={{ name: role.label, color: role.color, avatar: avatarFor(role.label, role.color) }}
                        size={32}
                        look={false}
                      />
                    }
                    title={role.label}
                    meta={role.description}
                    onClick={() => applyAgentRole(role)}
                  />
                ))}
              </Fragment>
            ))}
          </div>

          <Card className="ws-agent-card">
            <div className="ws-agent-cover">
              <WorkspaceMenuSky />
              <span className="ws-agent-card-hero">
                <BotAvatar
                  bot={{
                    name: agentName || "Novo agente",
                    color: agentColor,
                    avatar: agentAvatar,
                  }}
                  size={104}
                />
              </span>
              <div className="ws-agent-bubble">
                <p className="ws-agent-hi">
                  Oi, eu sou{" "}
                  <input
                    className="ws-agent-name"
                    value={agentName}
                    maxLength={40}
                    placeholder={agentRoleById(agentRoleId)?.label ?? "novo agente"}
                    aria-label="Nome do agente"
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => setAgentName(event.target.value)}
                  />
                  <span aria-hidden="true">.</span>
                </p>
                <Icon name="edit" size={14} className="ws-agent-pen" />
              </div>
            </div>

            <div className="ws-agent-card__body">

              <section className="ws-agent-sec">
                <span className="ws-agent-label">Aparência</span>
                <AgentAppearancePicker
                  avatar={agentAvatar}
                  color={agentColor}
                  name={agentName || "Novo agente"}
                  onAvatarChange={setAgentAvatar}
                  onColorChange={setAgentColor}
                />
              </section>

              <section className="ws-agent-sec">
                <span className="ws-agent-label">Onde trabalha</span>
                <div className="ws-agent-chips">
                  {channelOptions.length === 0 ? (
                    <span className="ws-agent-none">Nenhum canal ainda.</span>
                  ) : (
                    channelOptions.map((channel) => (
                      <button
                        key={channel.id}
                        type="button"
                        aria-pressed={agentChannels.includes(channel.id)}
                        className="ws-agent-chip"
                        onClick={() =>
                          setAgentChannels((current) =>
                            current.includes(channel.id)
                              ? current.filter((id) => id !== channel.id)
                              : [...current, channel.id],
                          )
                        }
                      >
                        <Icon name="channel" size={14} />
                        {channel.name}
                      </button>
                    ))
                  )}
                </div>
              </section>

              <section className="ws-agent-sec">
                <span className="ws-agent-label">Como pensa</span>
                <div className="ws-agent-thinking">
                  <label className="ws-agent-mini">
                    <span>Engine</span>
                    <Select
                      value={agentEngine}
                      onValueChange={setAgentEngine}
                      options={[
                        { value: "opencode", label: "OpenCode" },
                        { value: "claude", label: "Claude Code" },
                        { value: "codex", label: "Codex" },
                      ]}
                    />
                  </label>
                  <label className="ws-agent-mini">
                    <span>Esforço</span>
                    <Select
                      value={agentEffort}
                      onValueChange={setAgentEffort}
                      placeholder="Padrão"
                      options={[
                        { value: "", label: "Padrão" },
                        { value: "low", label: "Baixo" },
                        { value: "medium", label: "Médio" },
                        { value: "high", label: "Alto" },
                      ]}
                    />
                  </label>
                  <label className="ws-agent-mini">
                    <span>Modelo</span>
                    {aiModels.length > 0 ? (
                      <Select
                        value={agentModel}
                        onValueChange={(value) => {
                          setAgentModel(value);
                          const found = aiModels.find((model) => model.id === value);
                          if (found?.engine) setAgentEngine(found.engine);
                        }}
                        placeholder="Escolha um modelo"
                        options={modelSelectOptions(aiModels)}
                      />
                    ) : (
                      <Button
                        type="button"
                        variant="default"
                        size="sm"
                        disabled={aiModelsLoading}
                        onClick={() => {
                          setAgentOpen(false);
                          openSettingsScreen("harness");
                        }}
                      >
                        {aiModelsLoading ? "Carregando…" : "Conectar IA"}
                      </Button>
                    )}
                  </label>
                </div>
              </section>

              <section className="ws-agent-sec">
                <span className="ws-agent-label">Como trabalha</span>
                <textarea
                  className="ws-agent-instr"
                  rows={4}
                  value={agentPersona}
                  placeholder="Como ele deve trabalhar, o que evitar, o que priorizar…"
                  aria-label="Instruções"
                  onChange={(event) => setAgentPersona(event.target.value)}
                />
              </section>

              {error ? <p className="ws-error">{error}</p> : null}
            </div>
          </Card>
        </DialogBody>
        <DialogFooter note="Ele entra nos canais escolhidos ao ser criado.">
          <Button variant="default" onClick={() => setAgentOpen(false)}>
            Cancelar
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void createAgent()}>
            Criar agente
          </Button>
        </DialogFooter>
      </Dialog>

      <Dialog
        open={channelAgentsOpen}
        onOpenChange={setChannelAgentsOpen}
        title="Agentes do canal"
        description="Quem responde neste canal. Cada um pode trabalhar no seu repo."
        closeLabel="Fechar"
        width={460}
      >
        <DialogBody>
          <div className="ws-repo-list">
            {bots.map((bot) => (
              <label className="ws-repo-option" key={bot.id}>
                <Checkbox
                  checked={draftAgents.includes(bot.id)}
                  onCheckedChange={() =>
                    setDraftAgents((current) =>
                      current.includes(bot.id)
                        ? current.filter((id) => id !== bot.id)
                        : [...current, bot.id],
                    )
                  }
                />
                <span>
                  <strong>{bot.name}</strong>
                </span>
              </label>
            ))}
            {bots.length === 0 ? (
              <p className="ws-muted">Nenhum agente no workspace.</p>
            ) : null}
          </div>
          {agentsError ? <p className="ws-error">{agentsError}</p> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="default" size="sm" onClick={() => setChannelAgentsOpen(false)}>
            Cancelar
          </Button>
          <Button variant="primary" size="sm" loading={agentsBusy} onClick={() => void saveChannelAgents()}>
            Salvar agentes
          </Button>
        </DialogFooter>
      </Dialog>

      <Dialog
        open={reposOpen}
        onOpenChange={setReposOpen}
        title="Repositórios do canal"
        description="Cada repo escolhido liga as ferramentas de código ao canal, com um seletor na faixa."
        closeLabel="Fechar"
        width={520}
      >
        <DialogBody>
          <SearchField
            value={repoQuery}
            onChange={(event) => setRepoQuery(event.target.value)}
            placeholder="Buscar repo…"
            size="sm"
            onClear={() => setRepoQuery("")}
            clearLabel="Limpar busca"
          />
          <div className="ws-repo-list">
            {repoLoading ? <p className="ws-muted">Carregando repos…</p> : null}
            {!repoLoading && repoOptions.map((repo) => (
              <label className="ws-repo-option" key={repo.path}>
                <Checkbox
                  checked={draftRepos.includes(repo.path)}
                  onCheckedChange={() => toggleRepo(repo.path)}
                />
                <span>
                  <strong>{repo.name}</strong>
                  <small>{repo.path}</small>
                </span>
              </label>
            ))}
            {!repoLoading && repoOptions.length === 0 ? (
              <p className="ws-muted">Nenhum repositório encontrado.</p>
            ) : null}
          </div>
          {repoError ? <p className="ws-error">{repoError}</p> : null}
        </DialogBody>
        <DialogFooter
          note={
            selectedRoom && selectedRoom.repos.length > 0 ? (
              <Button
                variant="ghost"
                size="sm"
                icon="trash"
                disabled={repoBusy}
                onClick={() => void cleanupChannelProject()}
              >
                Limpar projeto
              </Button>
            ) : undefined
          }
        >
          <Button variant="default" size="sm" onClick={() => setReposOpen(false)}>
            Cancelar
          </Button>
          <Button variant="primary" size="sm" loading={repoBusy} onClick={() => void saveRepos()}>
            Salvar repositório
          </Button>
        </DialogFooter>
      </Dialog>

      <ChannelEditDialog
        room={channelEdit}
        categories={categories}
        bots={bots}
        repos={availableRepos}
        reposLoading={repoLoading}
        onClose={() => setChannelEdit(null)}
        onDelete={async (room) => {
          const ok = await confirm({
            title: `Excluir o canal “${room.name}”?`,
            message: "As mensagens saem do workspace.",
            confirmLabel: "Excluir",
            danger: true,
          });
          if (!ok) return;
          await deleteChannel(room, true);
          setChannelEdit(null);
        }}
        onSaved={(updated) => {
          setRooms((current) => current.map((room) => (room.id === updated.id ? updated : room)));
          if (updated.id !== selectedRoomId) return;
          resetChannelRepo();
          if (updated.repos.length === 0) {
            setActiveThreadId(null);
            setThreadTarget(null);
            setRightView("team");
          } else if (activeThreadId !== null) {
            setActiveThreadId(null);
          } else if (rightView !== "team") {
            setRightView("team");
          }
        }}
      />

      {editorTarget && editorTab && sessionsProject ? (
        <Dialog
          open
          onOpenChange={(open) => { if (!open) closeEditorFile(); }}
          title={basename(editorTarget.path)}
          description={editorTarget.path}
          closeLabel="Fechar"
          width={1100}
        >
          <DialogBody className="p-0">
            <Suspense
              fallback={
                <div className="flex h-[min(82vh,780px)] items-center justify-center gap-2 text-caption-1-regular text-text-tertiary">
                  <PixelSpinner size={16} /> Abrindo arquivo…
                </div>
              }
            >
              <div className="ws-editor-modal">
                <EditorPanel
                  tab={editorTab}
                  project={sessionsProject}
                />
              </div>
            </Suspense>
          </DialogBody>
        </Dialog>
      ) : null}

      {databaseOpen && sessionsProject ? (
        <Dialog
          open
          onOpenChange={(open) => { if (!open) setDatabaseOpen(false); }}
          title="Banco de dados"
          description={`Conexões e tabelas de ${activeChannelRepo.split("/").pop() || "canal"}.`}
          closeLabel="Fechar"
          width={900}
        >
          <DialogBody className="p-0">
            <Suspense
              fallback={
                <div className="flex h-[min(78vh,720px)] items-center justify-center gap-2 text-caption-1-regular text-text-tertiary">
                  <PixelSpinner size={16} /> Abrindo banco…
                </div>
              }
            >
              <div className="h-[min(78vh,720px)] min-h-0">
                <DatabasesPanel
                  project={sessionsProject}
                  embedded
                  onOpenTable={(profileId, table, driver) => {
                    setDbTarget({ profileId, table, driver });
                    setDatabaseOpen(false);
                  }}
                />
              </div>
            </Suspense>
          </DialogBody>
        </Dialog>
      ) : null}

      {dbTarget && sessionsProject ? (
        <Dialog
          open
          onOpenChange={(open) => { if (!open) setDbTarget(null); }}
          title={dbTarget.table.name}
          description={`${dbTarget.driver} · ${dbTarget.table.schema}`}
          closeLabel="Fechar"
          width={1100}
        >
          <DialogBody className="p-0">
            <Suspense
              fallback={
                <div className="flex h-[min(82vh,780px)] items-center justify-center gap-2 text-caption-1-regular text-text-tertiary">
                  <PixelSpinner size={16} /> Abrindo tabela…
                </div>
              }
            >
              <div className="ws-editor-modal">
                <DbPanelTab tab={dbTabFor(dbTarget, sessionsProject)} />
              </div>
            </Suspense>
          </DialogBody>
        </Dialog>
      ) : null}

      <WorkspaceMenu
        open={workspaceMenuOpen}
        onOpenChange={(open) => {
          setWorkspaceMenuOpen(open);
          if (!open) setWorkspaceMenuSection(null);
        }}
        anchor={workspaceMenuTrigger}
        teamName={status.teamName || "Seu workspace"}
        workspaceLogo={workspaceLogo}
        memberCount={status.memberCount}
        botFaces={bots.map((bot) => ({ id: bot.id, face: faceOf(bot, 20) }))}
        isAdmin={status.isAdmin}
        activeSection={workspaceMenuSection}
        onSection={(section) => {
          if (section === "tasks" || section === "calendar") {
            setWorkspaceMenuOpen(false);
            changeView(section);
            return;
          }
          setWorkspaceMenuSection(section);
        }}
        detail={
          workspaceMenuSection ? (
            <div className="settings">
              <SettingsView
                user={user}
                projectId={boardProject.id}
                bots={bots}
                workspaceName={status.teamName}
                workspaceLogo={workspaceLogo}
                userStatus={userStatus}
                section={workspaceMenuSection}
                onSection={(section) => setWorkspaceMenuSection(section)}
                embedded
                compact={workspaceMenuSection === "teams"}
                onWorkspaceUpdated={onStatusChange}
                onCreateAgent={() => startNewAgent()}
                onTeamChanged={() => {
                  void refreshPrincipals();
                  void refreshChannels();
                  void refreshTeamUsers();
                }}
              />
            </div>
          ) : null
        }
      />


      {sidebarMenu
        ? createPortal(
            <div
              className="ws-context-layer"
              onMouseDown={() => setSidebarMenu(null)}
              onContextMenu={(event) => event.preventDefault()}
            >
              <div
                className="ac-menu ac-menu--dropdown ws-context-menu"
                role="menu"
                aria-label="Opções da sidebar"
                style={{ left: sidebarMenu.x, top: sidebarMenu.y }}
                onMouseDown={(event) => event.stopPropagation()}
                onContextMenu={(event) => event.preventDefault()}
              >
                <button
                  type="button"
                  className="ac-menu__item"
                  onClick={() => {
                    setSidebarMenu(null);
                    openChannel(null);
                  }}
                >
                  <Icon name="channel" size={16} />
                  <span className="ac-menu__label">Novo canal</span>
                </button>
                <button
                  type="button"
                  className="ac-menu__item"
                  onClick={() => {
                    setSidebarMenu(null);
                    openNewCategory();
                  }}
                >
                  <Icon name="layers" size={16} />
                  <span className="ac-menu__label">Nova categoria</span>
                </button>
                <hr className="ac-menu__separator" />
                <button
                  type="button"
                  className="ac-menu__item"
                  onClick={() => {
                    setSidebarMenu(null);
                    startNewAgent();
                  }}
                >
                  <Icon name="agent" size={16} />
                  <span className="ac-menu__label">Novo agente</span>
                </button>
                <button
                  type="button"
                  className="ac-menu__item"
                  onClick={() => {
                    setSidebarMenu(null);
                    setInviteOpen(true);
                  }}
                >
                  <Icon name="personAdd" size={16} />
                  <span className="ac-menu__label">Convidar pessoa</span>
                </button>
                <hr className="ac-menu__separator" />
                <button
                  type="button"
                  className="ac-menu__item"
                  onClick={() => {
                    setSidebarMenu(null);
                    openSettingsScreen("workspace");
                  }}
                >
                  <Icon name="drive" size={16} />
                  <span className="ac-menu__label">Configurações do workspace</span>
                </button>
              </div>
            </div>,
            document.body,
          )
        : null}

      <InviteUserDialog
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        onCreated={() => void refreshTeamUsers()}
      />
      <EditPersonDialog
        user={personEdit}
        avatar={
          personEdit
            ? teamPrincipals.find((principal) => principal.userId === personEdit.id)?.avatar ??
              (me?.userId === personEdit.id ? me.avatar : undefined)
            : undefined
        }
        tagIds={
          personEdit
            ? teamPrincipals.find((principal) => principal.userId === personEdit.id)?.tagIds
            : undefined
        }
        currentUserId={me?.userId ?? null}
        onClose={() => setPersonEdit(null)}
        onChanged={() => {
          void refreshPrincipals();
          void refreshChannels();
          void refreshTeamUsers();
        }}
      />
      <EditAgentDialog
        agent={agentEdit}
        channels={channels}
        models={aiModels}
        onConnect={() => {
          setAgentEdit(null);
          openSettingsScreen("harness");
        }}
        onClose={() => setAgentEdit(null)}
        onSaved={(updated) => {
          setBots((current) => current.map((bot) => (bot.id === updated.id ? updated : bot)));
          void refreshChannels();
        }}
      />

      {sessionsProject ? (
        <Dialog
          open={browserOpen}
          onOpenChange={setBrowserOpen}
          title="Navegador do bot"
          description="A mesma página que o bot vê."
          closeLabel="Fechar"
          width={980}
        >
          <DialogBody className="p-0">
            <div className="ws-agent-tool-modal">
              <Suspense fallback={<div className="ws-tool-loading"><PixelSpinner size={16} /> Abrindo navegador…</div>}>
                <BotBrowserPanel project={sessionsProject} bots={bots} />
              </Suspense>
            </div>
          </DialogBody>
        </Dialog>
      ) : null}
      {loading ? <span className="ws-loading">Carregando workspace…</span> : null}
    </main>
  );
}

/**
 * The quiet sky of the cards that hold a Jeff (the new agent's cover): the same
 * Jeffs of the welcome and onboarding pages, drifting in the lower band with
 * their eyes following the pointer.
 */
function channelInitials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "#";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return words
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

function WorkspaceRail({
  workspaceLogo,
  onExpand,
  view,
  onOpenNav,
  isNavActive,
  channels,
  categories,
  navItems,
  selectedRoomId,
  onSelectRoom,
  onContextMenu,
  userName,
  userFace,
  userStatus,
  onStatusChange,
  onOpenNotification,
  onOpenView,
}: {
  workspaceLogo: string;
  onExpand: () => void;
  view: View;
  onOpenNav: (item: NavItem) => void;
  isNavActive: (item: NavItem) => boolean;
  channels: Room[];
  categories: ChannelCategory[];
  navItems: NavItem[];
  selectedRoomId: string;
  onSelectRoom: (room: Room) => void;
  onContextMenu: (event: React.MouseEvent<HTMLElement>) => void;
  userName: string;
  userFace: ReactNode;
  userStatus: MemberStatus;
  onStatusChange: (status: MemberStatus) => void;
  onOpenNotification: (notification: AppNotification) => void;
  onOpenView: (view: "tasks" | "calendar") => void;
}) {
  return (
    <aside className="ws-rail" onContextMenu={onContextMenu}>
      <div className="ws-ambient" aria-hidden="true" />
      <button type="button" className="ws-rail-logo" onClick={onExpand} aria-label="Expandir barra">
        <img src={workspaceLogo} alt="" draggable={false} />
      </button>
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        icon="search"
        aria-label="Buscar"
        title="Buscar"
        onClick={onExpand}
      />
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        icon="sidebar"
        aria-label="Expandir barra"
        title="Expandir barra"
        onClick={onExpand}
      />

      <div className="ws-rail-separator" />
      <nav className="ws-rail-nav" aria-label="Workspace">
        {navItems.map((item) => (
          <Button
            key={item.id}
            variant="ghost"
            size="sm"
            iconOnly
            icon={item.icon}
            aria-label={item.label}
            title={item.label}
            className={isNavActive(item) ? "is-active" : ""}
            onClick={() => onOpenNav(item)}
          />
        ))}
      </nav>

      <div className="ws-rail-separator" />
      <div className="ws-rail-channels" aria-label="Canais por categoria">
        {channels
          .filter((room) => !room.categoryId)
          .map((room) => (
            <button
              key={room.id}
              type="button"
              className={`ws-rail-channel${view === "chat" && selectedRoomId === room.id ? " is-active" : ""}`}
              title={`# ${room.name}`}
              onClick={() => onSelectRoom(room)}
            >
              {room.icon ? <img src={room.icon} alt="" draggable={false} /> : channelInitials(room.name)}
            </button>
          ))}
        {categories.map((category) => {
          const rooms = channels.filter((room) => room.categoryId === category.id);
          const active = rooms.some((room) => room.id === selectedRoomId);
          return (
            <Menu
              key={category.id}
              side="right"
              align="start"
              label={category.name}
              trigger={
                <button
                  type="button"
                  className={`ws-rail-category${active ? " is-active" : ""}`}
                  title={category.name}
                  aria-label={`Categoria ${category.name}`}
                >
                  <CategoryGlyph category={category} size={18} />
                  {rooms.length > 0 ? <span className="ws-rail-category__count">{rooms.length}</span> : null}
                </button>
              }
            >
              {rooms.length === 0 ? (
                <MenuItem disabled>Nenhum canal</MenuItem>
              ) : (
                rooms.map((room) => (
                  <MenuItem
                    key={room.id}
                    leading={<ChannelGlyph room={room} size={16} />}
                    onSelect={() => onSelectRoom(room)}
                  >
                    {room.name}
                  </MenuItem>
                ))
              )}
            </Menu>
          );
        })}
      </div>

      <div className="ws-rail-spacer" />
      <Menu
        align="start"
        label="Seu status"
        trigger={
          <button
            type="button"
            className="ws-rail-user"
            title={`${userName} · ${MEMBER_STATUS_LABEL[userStatus]}`}
            aria-label={`${userName} · ${MEMBER_STATUS_LABEL[userStatus]}`}
          >
            <span className="ws-user-face">
              {userFace}
              <PresenceMark status={userStatus} ring className="ws-user-presence-badge" />
            </span>
          </button>
        }
      >
        <MenuRadioGroup
          label="Seu status"
          value={userStatus}
          onValueChange={(value) => onStatusChange(value as MemberStatus)}
          options={(["online", "working", "away", "busy", "offline"] as MemberStatus[]).map((value) => ({
            value,
            label: MEMBER_STATUS_LABEL[value],
            leading: <PresenceMark status={value} />,
          }))}
        />
      </Menu>
      <div className="ws-rail-actions">
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="checks"
          className={view === "tasks" ? "is-active" : undefined}
          aria-label="Tarefas"
          title="Tarefas"
          onClick={() => onOpenView("tasks")}
        />
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="calendar"
          className={view === "calendar" ? "is-active" : undefined}
          aria-label="Calendário"
          title="Calendário"
          onClick={() => onOpenView("calendar")}
        />
        <ThemeToggle className="ws-theme-toggle" />
        <NotificationBell onOpenNotification={onOpenNotification} />
      </div>
    </aside>
  );
}

function WelcomeCard({
  agentName,
  teamName,
  aiReady,
  aiModelCount,
  onConnect,
  onInvite,
  onSettings,
}: {
  agentName: string;
  teamName: string;
  aiReady: boolean;
  aiModelCount: number;
  onConnect: () => void;
  onInvite: () => void;
  onSettings: () => void;
}) {
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteLink, setInviteLink] = useState("");
  const [skippedApps, setSkippedApps] = useState(false);
  const title = teamName
    ? `Para o time da ${teamName} começar a trabalhar`
    : "Para o time começar a trabalhar";

  async function createInviteLink() {
    try {
      const invite = await api.createInvite("member", 30);
      setInviteEmail("");
      setInviteLink(`${window.location.origin}/app/?invite=${encodeURIComponent(invite.token)}`);
    } catch {
      setInviteLink("");
    }
  }

  return (
    <section className="setup-cl ws-welcome" aria-label={title}>
      <div className="setup-cl__head">
        <span className="setup-cl__title">
          <b>{title}</b>
          <small>{agentName} já está por aqui.</small>
        </span>
        <Chip className="setup-cl__count">0 de 3</Chip>
      </div>
      <div className="setup-cl__meter" aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
      <ul className="setup-cl__rows">
        <li className="setup-row ac-mediarow ac-mediarow--row">
          <span className="ac-mediarow__face">
            <Icon name="bolt" size={20} />
          </span>
          <span className="ac-mediarow__head">
            <b className="setup-row__title">{aiReady ? "IA conectada." : "Conecte uma IA."}</b>
          </span>
          <span className="ac-mediarow__body setup-row__text">
            <span>{aiReady ? `${aiModelCount} modelos disponíveis.` : "Veja os modelos que você já conectou."}</span>
          </span>
          <span className="ac-mediarow__end ac-mediarow__end--wrap setup-row__act">
            <Button size="sm" onClick={onConnect}>
              {aiReady ? "Ver modelos" : "Conectar"}
            </Button>
          </span>
        </li>
        <li
          className="setup-row ac-mediarow ac-mediarow--row"
          data-done={skippedApps || undefined}
        >
          <span className="ac-mediarow__face">
            {skippedApps ? (
              <span className="setup-row__check">
                <Icon name="check" size={14} />
              </span>
            ) : (
              <Icon name="plug" size={20} />
            )}
          </span>
          <span className="ac-mediarow__head">
            <b className="setup-row__title">Conecte os apps do trabalho.</b>
          </span>
          <span className="ac-mediarow__body setup-row__text">
            <span>Ler nunca muda nada.</span>
          </span>
          {!skippedApps ? (
            <span className="ac-mediarow__end ac-mediarow__end--wrap setup-row__act">
              <Button size="sm" variant="ghost" onClick={() => setSkippedApps(true)}>
                Agora não
              </Button>
              <Button size="sm" onClick={onSettings}>
                Escolher
              </Button>
            </span>
          ) : null}
        </li>
        <li className="setup-row ac-mediarow ac-mediarow--row">
          <span className="ac-mediarow__face">
            <Icon name="personAdd" size={20} />
          </span>
          <span className="ac-mediarow__head">
            <b className="setup-row__title">Chame quem trabalha com você.</b>
          </span>
          <span className="ac-mediarow__body setup-row__text">
            <span>Eles falam com os agentes também.</span>
          </span>
          <span className="ac-mediarow__body setup-row__form">
            <form
              className="setup-invite"
              onSubmit={(event) => {
                event.preventDefault();
                if (inviteEmail.trim()) void createInviteLink();
              }}
            >
              <span className="setup-invite__line">
                <Input
                  type="email"
                  className="setup-invite__email"
                  value={inviteEmail}
                  onChange={(event) => setInviteEmail(event.target.value)}
                  placeholder="nome@empresa.com"
                  aria-label="E-mail de quem você quer convidar"
                />
                <Button
                  type="submit"
                  size="sm"
                  variant="primary"
                  disabled={!inviteEmail.trim()}
                >
                  Enviar
                </Button>
              </span>
              {inviteLink ? (
                <span className="setup-invite__error">
                  Link criado: <code>{inviteLink}</code>
                </span>
              ) : null}
              <span className="setup-invite__more">
                <button type="button" className="ac-link" onClick={onInvite}>
                  Mais opções
                </button>
                <button
                  type="button"
                  className="ac-link"
                  onClick={() => setInviteEmail("")}
                >
                  Agora não
                </button>
              </span>
            </form>
          </span>
        </li>
      </ul>
    </section>
  );
}
