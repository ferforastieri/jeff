import type { ReactNode } from "react";
import { Menu, MenuItem, MenuRadioGroup } from "faang-ui";
import { Settings2 } from "@jeff/icons";
import { cx } from "@jeff/ui";
import type { MemberStatus } from "../../../shared/ui/presence";
import { MEMBER_STATUS_LABEL } from "../../../shared/ui/presence";
import { usePrefs } from "../../../shared/prefs";
import MobileIconButton from "../../../app/layouts/mobile/components/MobileIconButton";
import { ThemeToggle } from "../../../shared/ui/ThemeToggle";
import JeffBell from "../../../shared/ui/JeffBell";

interface Props {
  userFace: ReactNode;
  userName: string;
  userStatus: MemberStatus;
  unread: number;
  onOpenAlerts: () => void;
  onOpenSettings: () => void;
  onOpenProfile?: () => void;
  className?: string;
}

/**
 * The phone's You Bar: who you are on the left, the theme, the inbox and
 * settings on the right — the same four controls the desktop footer keeps
 * together, in the same order.
 */
export default function MobileYouBar({
  userFace,
  userName,
  userStatus,
  unread,
  onOpenAlerts,
  onOpenSettings,
  onOpenProfile,
  className,
}: Props) {
  const setStatus = usePrefs((state) => state.update);

  return (
    <div className={cx("m-profilebar", className)}>
      <Menu
        align="start"
        label="Seu status"
        trigger={
          <button type="button" className="m-profilebar__me" aria-label={`Seu status: ${MEMBER_STATUS_LABEL[userStatus]}`}>
            <span className="m-profilebar__face">
              {userFace}
              <span className="m-presence" data-status={userStatus} aria-hidden="true" />
            </span>
            <span className="m-profilebar__copy">
              <strong>{userName}</strong>
              <small data-status={userStatus}>{MEMBER_STATUS_LABEL[userStatus]}</small>
            </span>
          </button>
        }
      >
        <MenuRadioGroup
          label="Seu status"
          value={userStatus}
          onValueChange={(value) => setStatus({ userStatus: value as MemberStatus })}
          options={(["online", "working", "away", "busy", "offline"] as MemberStatus[]).map((value) => ({
            value,
            label: MEMBER_STATUS_LABEL[value],
            leading: <span className="m-status-mark" data-status={value} />,
          }))}
        />
        {onOpenProfile ? (
          <MenuItem icon="person" onSelect={onOpenProfile}>
            Meu perfil
          </MenuItem>
        ) : null}
      </Menu>
      <div className="m-profilebar__actions">
        <ThemeToggle className="m-profilebar__theme" />
        <MobileIconButton
          icon={JeffBell}
          label="Alertas"
          badge={unread}
          className="m-profilebar__bell"
          onClick={onOpenAlerts}
        />
        <MobileIconButton
          icon={Settings2}
          label="Configurações"
          className="m-profilebar__gear"
          onClick={onOpenSettings}
        />
      </div>
    </div>
  );
}
