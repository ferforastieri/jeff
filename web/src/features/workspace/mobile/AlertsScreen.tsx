import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, MenuBars, Settings2 } from "@jeff/icons";
import { api } from "../../../shared/api";
import { useApp, type AppNotification } from "../../../app/store";
import { formatTime } from "../../../shared/time";
import MobileScreenHeader from "../../../app/layouts/mobile/components/MobileScreenHeader";
import MobileIconButton from "../../../app/layouts/mobile/components/MobileIconButton";
import NotificationSoundSettings from "../../notifications/components/NotificationSoundSettings";
import JeffBell from "../../../shared/ui/JeffBell";

interface Props {
  onOpen: (notification: AppNotification) => void;
  onMenu: () => void;
}

/** The desktop inbox on a phone: the same rows, without the popover. */
export default function AlertsScreen({ onOpen, onMenu }: Props) {
  const notifications = useApp((state) => state.notifications);
  const hydrate = useApp((state) => state.hydrateNotifications);
  const markAll = useApp((state) => state.markAllNotificationsRead);
  const [view, setView] = useState<"list" | "sound">("list");

  useEffect(() => {
    let cancelled = false;
    // Opening the inbox marks everything read; no button for that.
    markAll();
    void api
      .notifications()
      .then((items) => {
        if (!cancelled) hydrate(items);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [hydrate, markAll]);

  const sorted = useMemo(
    () => [...notifications].sort((a, b) => b.createdAt - a.createdAt),
    [notifications],
  );

  function open(notification: AppNotification) {
    if (notification.notificationId?.startsWith("update:")) {
      window.dispatchEvent(new Event("jeff:run-update"));
      return;
    }
    onOpen(notification);
  }

  return (
    <div className="m-screen">
      <MobileScreenHeader
        title={view === "sound" ? "Som das notificações" : "Notificações do sistema"}
        subtitle={
          view === "sound"
            ? "Escolha o som de cada aviso"
            : `${sorted.length} ${sorted.length === 1 ? "notificação" : "notificações"}`
        }
        lead={<MobileIconButton icon={MenuBars} label="Abrir navegação" onClick={onMenu} />}
        actions={
          view === "sound" ? (
            <MobileIconButton icon={ChevronLeft} label="Voltar às notificações" onClick={() => setView("list")} />
          ) : (
            <MobileIconButton icon={Settings2} label="Configurar o som" onClick={() => setView("sound")} />
          )
        }
      />
      <div className="m-notifications">
        {view === "sound" ? (
          <NotificationSoundSettings />
        ) : sorted.length === 0 ? (
          <div className="notification-menu__empty">
            <JeffBell className="notification-menu__empty-icon" />
            <span>Tudo em dia.</span>
          </div>
        ) : (
          <ul className="notification-menu__list" aria-label="Notificações do sistema">
            {sorted.map((notification) => (
              <li key={notification.id}>
                <button
                  type="button"
                  className="notification-row"
                  data-unread={!notification.read || undefined}
                  onClick={() => open(notification)}
                >
                  <span className="notification-row__dot" aria-hidden="true" />
                  <span className="notification-row__text">
                    <span className="notification-row__title">{notification.title}</span>
                    {notification.body ? (
                      <span className="notification-row__body">{notification.body}</span>
                    ) : null}
                  </span>
                  <time className="notification-row__time">{formatTime(notification.createdAt)}</time>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
