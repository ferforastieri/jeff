import { useEffect, useMemo, useState } from "react";
import { ChevronRight, MenuBars } from "@jeff/icons";
import { api } from "../../../shared/api";
import { useApp, type AppNotification } from "../../../app/store";
import { formatTime } from "../../../shared/time";
import { cx } from "@jeff/ui";
import MobileScreenHeader from "../../../app/layouts/mobile/components/MobileScreenHeader";
import MobileIconButton from "../../../app/layouts/mobile/components/MobileIconButton";
import { MobileEmpty } from "./mobile-ui";
import BrandGlyph from "../../../shared/ui/BrandGlyph";
import JeffBell from "../../../shared/ui/JeffBell";

interface Props {
  onOpen: (notification: AppNotification) => void;
  onMenu: () => void;
}

/** Alertas: the workspace inbox as a full screen, with the room or the chat it points to. */
export default function AlertsScreen({ onOpen, onMenu }: Props) {
  const notifications = useApp((state) => state.notifications);
  const hydrate = useApp((state) => state.hydrateNotifications);
  const markAll = useApp((state) => state.markAllNotificationsRead);
  const [filter, setFilter] = useState<"all" | "push" | "aviso">("all");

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
  const list = filter === "all" ? sorted : sorted.filter((notification) => notification.kind === filter);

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
        title="Alertas"
        subtitle={`${sorted.length} ${sorted.length === 1 ? "notificação" : "notificações"}`}
        lead={<MobileIconButton icon={MenuBars} label="Abrir navegação" onClick={onMenu} />}
      />
      <div className="m-segmented" role="tablist" aria-label="Filtrar alertas">
        <button type="button" role="tab" aria-selected={filter === "all"} className={cx(filter === "all" && "is-active")} onClick={() => setFilter("all")}>
          Todas
        </button>
        <button type="button" role="tab" aria-selected={filter === "push"} className={cx(filter === "push" && "is-active")} onClick={() => setFilter("push")}>
          PUSH
        </button>
        <button type="button" role="tab" aria-selected={filter === "aviso"} className={cx(filter === "aviso" && "is-active")} onClick={() => setFilter("aviso")}>
          Avisos
        </button>
      </div>
      <div className="m-scroll">
        {list.length === 0 ? (
          <MobileEmpty icon={<JeffBell className="m-empty__glyph" />} title="Nenhuma notificação">
            Respostas dos agentes e avisos do workspace aparecem aqui.
          </MobileEmpty>
        ) : (
          <ul className="m-alertlist">
            {list.map((notification) => (
              <li key={notification.id} className="m-alert" data-unread={!notification.read || undefined}>
                <button type="button" className="m-alert__main" onClick={() => open(notification)}>
                  <span className="m-alert__photo">
                    {notification.kind === "ai" ? <BrandGlyph size={28} /> : <JeffBell className="m-alert__glyph" />}
                  </span>
                  <span className="m-alert__copy">
                    <span className="m-alert__top">
                      <strong>
                        <span className="m-alert__type" data-kind={notification.kind}>
                          {notification.kind === "push" ? "PUSH" : "AVISO"}
                        </span>
                        {notification.title}
                      </strong>
                      <time>{formatTime(notification.createdAt)}</time>
                    </span>
                    {notification.body ? <span className="m-alert__body">{notification.body}</span> : null}
                    <span className="m-alert__foot">
                      <span className="m-alert__meta">
                        {notification.botName || notification.projectName || "Workspace"}
                      </span>
                      {!notification.read ? <span className="m-alert__dot" aria-label="Não lida" /> : null}
                    </span>
                  </span>
                </button>
                <span className="m-alert__actions">
                  <button
                    type="button"
                    className="m-alert__action"
                    aria-label={`Abrir ${notification.title}`}
                    title="Abrir"
                    onClick={() => open(notification)}
                  >
                    <ChevronRight size={15} />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="m-scroll__end" />
      </div>
    </div>
  );
}
