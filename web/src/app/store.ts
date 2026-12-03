import { create } from "zustand";
import type { Project, User } from "../shared/api";
import { isDesktopClient } from "../features/settings/store";
import { api } from "../shared/api";

type TabKind = "editor" | "db" | "ai" | "diff";
export type Sidebar = "files" | "db" | "bots" | "settings";

/** Screen shown by the compact mobile shell. */
export type MobileScreen = "bots" | "files" | "db" | "workspace" | "more";

export interface Tab {
  id: string;
  kind: TabKind;
  title: string;
  projectId: string;
  path?: string;
  content?: string;
  hash?: string;
  dirty?: boolean;
  profileId?: string;
  sql?: string;
  autoRun?: boolean;
  url?: string;
  diff?: string;
  staged?: boolean;
  sessionId?: string;
  /** Conversation id for `ai` tabs (one Jeff or a group). */
  chatId?: string;
  line?: number;
  table?: {
    schema: string;
    name: string;
    primary: string[];
  };
}

export interface AiMessage {
  id: string;
  role: "user" | "assistant" | "tool" | "error" | "reasoning" | "step" | "subagent";
  text: string;
  detail?: string;
  status?: "running" | "complete" | "error";
  createdAt: number;
  title?: string;
  permissionId?: string;
  permissionAction?: string;
  durationMs?: number;
}

export interface AppNotification {
  id: string;
  kind: "ai" | "system" | "push" | "aviso" | "room";
  title: string;
  body: string;
  createdAt: number;
  read: boolean;
  projectId?: string;
  projectName?: string;
  tabId?: string;
  chatId?: string;
  sessionId?: string;
  notificationId?: string;
  roomId?: string;
  botId?: string;
  botName?: string;
  botRole?: string;
}

export type NewNotification = Omit<AppNotification, "id" | "createdAt" | "read">;

const PROJECT_STATE_KEY = "jeff_workbench_projects";
const NOTIFICATIONS_KEY = "jeff_notifications";
const MAX_NOTIFICATIONS = 100;
const LAYOUT_VISIBILITY_KEY = "jeff_layout_visibility";

interface PersistedProjectState {
  activeProjectId: string | null;
  openProjectIds: string[];
}

function readProjectState(): PersistedProjectState {
  try {
    const raw = localStorage.getItem(PROJECT_STATE_KEY);
    if (!raw) return { activeProjectId: null, openProjectIds: [] };
    const value = JSON.parse(raw) as Partial<PersistedProjectState>;
    return {
      activeProjectId: typeof value.activeProjectId === "string" ? value.activeProjectId : null,
      openProjectIds: Array.isArray(value.openProjectIds)
        ? [...new Set(value.openProjectIds.filter((id): id is string => typeof id === "string"))]
        : [],
    };
  } catch {
    return { activeProjectId: null, openProjectIds: [] };
  }
}

function persistProjectState(activeProjectId: string | null, openProjectIds: string[]): void {
  try {
    localStorage.setItem(PROJECT_STATE_KEY, JSON.stringify({ activeProjectId, openProjectIds }));
  } catch {
    // Storage can be unavailable in hardened browser contexts.
  }
}

function readTerminalOpen(): boolean {
  try {
    if (isDesktopClient()) return false;
    const raw = localStorage.getItem(LAYOUT_VISIBILITY_KEY);
    if (!raw) return true;
    const value = JSON.parse(raw) as Partial<{ terminalOpen: boolean }>;
    return value.terminalOpen !== false;
  } catch {
    return !isDesktopClient();
  }
}

function persistTerminalOpen(terminalOpen: boolean): void {
  try {
    localStorage.setItem(LAYOUT_VISIBILITY_KEY, JSON.stringify({ terminalOpen }));
  } catch {
    // Layout visibility is best effort.
  }
}

function readNotifications(): AppNotification[] {
  try {
    const raw = localStorage.getItem(NOTIFICATIONS_KEY);
    if (!raw) return [];
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is AppNotification => {
      if (!item || typeof item !== "object") return false;
      const candidate = item as Partial<AppNotification>;
      return typeof candidate.id === "string" && typeof candidate.title === "string" && typeof candidate.body === "string";
    }).slice(0, MAX_NOTIFICATIONS);
  } catch {
    return [];
  }
}

function persistNotifications(items: AppNotification[]): void {
  try {
    localStorage.setItem(NOTIFICATIONS_KEY, JSON.stringify(items.slice(0, MAX_NOTIFICATIONS)));
  } catch {
    // Notifications are best effort.
  }
}

const initialProjectState = readProjectState();
const initialTerminalOpen = readTerminalOpen();

interface AppState {
  user: User | null;
  authReady: boolean;
  projects: Project[];
  activeProjectId: string | null;
  openProjectIds: string[];
  tabs: Tab[];
  activeTabId: string | null;
  sidebar: Sidebar;
  mobileScreen: MobileScreen;
  terminalOpen: boolean;
  terminalIds: Record<string, string>;
  notifications: AppNotification[];
  workspaceTimezone: string;
  setUser: (user: User | null) => void;
  setWorkspaceTimezone: (timezone: string) => void;
  setAuthReady: (ready: boolean) => void;
  setProjects: (projects: Project[]) => void;
  setActiveProject: (id: string | null) => void;
  /** Adopt the server's open project list (shared across devices). */
  setOpenProjectIds: (ids: string[]) => void;
  closeProjectTab: (id: string) => void;
  openTab: (tab: Tab) => void;
  closeTab: (id: string) => void;
  setActiveTab: (id: string | null) => void;
  updateTab: (id: string, patch: Partial<Tab>) => void;
  setTabs: (tabs: Tab[], activeTabId?: string | null) => void;
  setSidebar: (sidebar: Sidebar) => void;
  setMobileScreen: (screen: MobileScreen) => void;
  setTerminalOpen: (open: boolean) => void;
  toggleTerminal: () => void;
  setTerminalId: (projectId: string, terminalId: string) => void;
  notify: (kind: "info" | "success" | "error", message: string) => void;
  addNotification: (notification: NewNotification) => boolean;
  /** Merge the notifications persisted on the server. */
  hydrateNotifications: (items: AppNotification[]) => void;
  markNotificationRead: (id: string) => void;
  markProjectNotificationsRead: (projectId: string) => void;
  markChatNotificationsRead: (chatId: string) => void;
  markRoomNotificationsRead: (roomId: string) => void;
  markSystemNotificationsRead: () => void;
  markAllNotificationsRead: () => void;
  clearNotifications: () => void;
}

export const useApp = create<AppState>((set, get) => ({
  user: null,
  authReady: false,
  projects: [],
  activeProjectId: initialProjectState.activeProjectId,
  openProjectIds: initialProjectState.openProjectIds,
  tabs: [],
  activeTabId: null,
  sidebar: isDesktopClient() ? "bots" : "files",
  mobileScreen: "bots",
  terminalOpen: initialTerminalOpen,
  terminalIds: {},
  notifications: readNotifications(),
  workspaceTimezone: (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      return "UTC";
    }
  })(),

  setUser: (user) => set({ user }),
  setWorkspaceTimezone: (workspaceTimezone) => set({ workspaceTimezone }),
  setAuthReady: (authReady) => set({ authReady }),
  setProjects: (projects) =>
    set((state) => {
      const activeProjectId =
        state.activeProjectId && projects.some((p) => p.id === state.activeProjectId)
          ? state.activeProjectId
          : (projects[0]?.id ?? null);
      const openProjectIds = state.openProjectIds.filter((id) =>
        projects.some((project) => project.id === id),
      );
      if (activeProjectId && !openProjectIds.includes(activeProjectId)) {
        openProjectIds.push(activeProjectId);
      }
      persistProjectState(activeProjectId, openProjectIds);
      return { projects, activeProjectId, openProjectIds };
    }),
  setActiveProject: (activeProjectId) =>
    set((state) => {
      const alreadyOpen = !activeProjectId || state.openProjectIds.includes(activeProjectId);
      const openProjectIds =
        activeProjectId && !alreadyOpen
          ? [...state.openProjectIds, activeProjectId]
          : state.openProjectIds;
      persistProjectState(activeProjectId, openProjectIds);
      return { activeProjectId, openProjectIds };
    }),
  setOpenProjectIds: (ids) =>
    set((state) => {
      // The server already validates the ids; do not filter against the local
      // project list because it may not be loaded yet on a fresh device.
      const openProjectIds = [...new Set(ids)].filter(
        (id): id is string => typeof id === "string" && id.trim().length > 0,
      );
      const activeProjectId =
        openProjectIds.length === 0
          ? null
          : state.activeProjectId && openProjectIds.includes(state.activeProjectId)
            ? state.activeProjectId
            : openProjectIds[0];
      persistProjectState(activeProjectId, openProjectIds);
      return { activeProjectId, openProjectIds };
    }),
  closeProjectTab: (id) =>
    set((state) => {
      const index = state.openProjectIds.indexOf(id);
      const openProjectIds = state.openProjectIds.filter((item) => item !== id);
      let activeProjectId = state.activeProjectId;
      if (activeProjectId === id) {
        activeProjectId =
          openProjectIds[Math.min(index, openProjectIds.length - 1)] ?? null;
      }
      const tabs = state.tabs.filter((tab) => tab.projectId !== id);
      let activeTabId = state.activeTabId;
      if (!tabs.some((tab) => tab.id === activeTabId)) {
        activeTabId = tabs[tabs.length - 1]?.id ?? null;
      }
      const terminalIds = { ...state.terminalIds };
      delete terminalIds[id];
      persistProjectState(activeProjectId, openProjectIds);
      return { openProjectIds, activeProjectId, terminalIds, tabs, activeTabId };
    }),
  openTab: (tab) =>
    set((state) => {
      const existing = state.tabs.find((item) => item.id === tab.id);
      if (existing) {
        return { activeTabId: existing.id };
      }
      return { tabs: [...state.tabs, tab], activeTabId: tab.id };
    }),
  closeTab: (id) =>
    set((state) => {
      const index = state.tabs.findIndex((tab) => tab.id === id);
      if (index < 0) return state;
      const tabs = state.tabs.filter((tab) => tab.id !== id);
      let activeTabId = state.activeTabId;
      if (activeTabId === id) {
        activeTabId = tabs[Math.min(index, tabs.length - 1)]?.id ?? null;
      }
      return { tabs, activeTabId };
    }),
  setActiveTab: (activeTabId) => set({ activeTabId }),
  updateTab: (id, patch) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, ...patch } : tab)),
    })),
  setTabs: (tabs, activeTabId) =>
    set({
      tabs,
      activeTabId:
        activeTabId && tabs.some((tab) => tab.id === activeTabId)
          ? activeTabId
          : (tabs[0]?.id ?? null),
    }),
  setSidebar: (sidebar) => set({ sidebar }),
  setMobileScreen: (mobileScreen) => set({ mobileScreen }),
  setTerminalOpen: (terminalOpen) => {
    persistTerminalOpen(terminalOpen);
    set({ terminalOpen });
  },
  toggleTerminal: () => {
    const terminalOpen = !get().terminalOpen;
    persistTerminalOpen(terminalOpen);
    set({ terminalOpen });
  },
  setTerminalId: (projectId, terminalId) =>
    set((state) => ({ terminalIds: { ...state.terminalIds, [projectId]: terminalId } })),
  notify: (kind, message) => {
    get().addNotification({
      kind: "aviso",
      title: kind === "error" ? "Erro" : kind === "success" ? "Concluído" : "Aviso",
      body: message,
    });
  },
  hydrateNotifications: (items) =>
    set((state) => {
      // The server list is authoritative (it is what every other device sees),
      // so notifications removed elsewhere disappear here too. Only entries that
      // were never persisted are kept, and only while they are still fresh.
      const previous = new Map<string, AppNotification>();
      for (const item of state.notifications) {
        if (item.notificationId) previous.set(item.notificationId, item);
      }
      const merged = items.map((item) => {
        const local = item.notificationId ? previous.get(item.notificationId) : undefined;
        const normalized = { ...item, kind: item.kind === "ai" || item.kind === "system" ? "push" : item.kind };
        return local
          ? { ...normalized, id: local.id, read: local.read || item.read }
          : normalized;
      });
      const serverKeys = new Set(items.map((item) => item.notificationId || item.id));
      const pending = state.notifications.filter((item) => {
        if (!serverKeys.has(item.notificationId || item.id)) {
          return Boolean(item.notificationId?.startsWith("update:")) || Date.now() - item.createdAt < 60_000;
        }
        return false;
      });
      const seen = new Set<string>();
      const next = [...merged, ...pending]
        .filter((item) => {
          const key = item.notificationId || item.id;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, MAX_NOTIFICATIONS);
      persistNotifications(next);
      return { notifications: next };
    }),
  addNotification: (notification) => {
    const state = get();
    const duplicate = notification.notificationId
      ? state.notifications.some((item) => item.notificationId === notification.notificationId)
      : state.notifications.some(
          (item) =>
            item.kind === notification.kind &&
            item.title === notification.title &&
            item.body === notification.body &&
            Date.now() - item.createdAt < 5000,
        );
    if (duplicate) return false;
    const next: AppNotification[] = [
      {
        ...notification,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        createdAt: Date.now(),
        read: false,
      },
      ...state.notifications,
    ].slice(0, MAX_NOTIFICATIONS);
    persistNotifications(next);
    set({ notifications: next });
    return true;
  },
  markNotificationRead: (id) => {
    const target = get().notifications.find((notification) => notification.id === id);
    const serverId = target?.notificationId || target?.id || id;
    void api.markNotificationsRead({ ids: [serverId] }).catch(() => undefined);
    set((state) => {
      const next = state.notifications.map((notification) =>
        notification.id === id ? { ...notification, read: true } : notification,
      );
      persistNotifications(next);
      return { notifications: next };
    });
  },
  markProjectNotificationsRead: (projectId) => {
    void api.markNotificationsRead({ projectId }).catch(() => undefined);
    set((state) => {
      let changed = false;
      const next = state.notifications.map((notification) => {
        if (!notification.read && notification.projectId === projectId) {
          changed = true;
          return { ...notification, read: true };
        }
        return notification;
      });
      if (!changed) return state;
      persistNotifications(next);
      return { notifications: next };
    });
  },
  markChatNotificationsRead: (chatId) => {
    void api.markNotificationsRead({ chatId }).catch(() => undefined);
    set((state) => {
      let changed = false;
      const next = state.notifications.map((notification) => {
        if (!notification.read && notification.chatId === chatId) {
          changed = true;
          return { ...notification, read: true };
        }
        return notification;
      });
      if (!changed) return state;
      persistNotifications(next);
      return { notifications: next };
    });
  },
  markRoomNotificationsRead: (roomId) => {
    void api.markNotificationsRead({ roomId }).catch(() => undefined);
    set((state) => {
      const next = state.notifications.map((notification) =>
        notification.roomId === roomId ? { ...notification, read: true } : notification,
      );
      persistNotifications(next);
      return { notifications: next };
    });
  },
  markSystemNotificationsRead: () => {
    void api.markNotificationsRead({ withoutRoom: true }).catch(() => undefined);
    set((state) => {
      const next = state.notifications.map((notification) =>
        notification.roomId ? notification : { ...notification, read: true },
      );
      persistNotifications(next);
      return { notifications: next };
    });
  },
  markAllNotificationsRead: () => {
    void api.markNotificationsRead({ all: true }).catch(() => undefined);
    set((state) => {
      const next = state.notifications.map((notification) => ({ ...notification, read: true }));
      persistNotifications(next);
      return { notifications: next };
    });
  },
  clearNotifications: () => {
    void api.clearNotifications().catch(() => undefined);
    set(() => {
      persistNotifications([]);
      return { notifications: [] };
    });
  },
}));
