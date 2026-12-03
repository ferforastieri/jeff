import { MEMBER_STATUS_LABEL, type MemberStatus } from "./presence";

/** Our own pixel-lit status bead: one dot, a soft rim and a single highlight pixel. */
export function PresenceMark({
  status,
  ring = false,
  className,
}: {
  status: MemberStatus;
  ring?: boolean;
  className?: string;
}) {
  return (
    <span
      className={`presence-dot${ring ? " presence-dot--ring" : ""}${className ? ` ${className}` : ""}`}
      data-status={status}
      aria-hidden="true"
    />
  );
}

/** Status bead, an animated connecting line, then the status words. */
export function PresenceLine({
  status,
  label,
  className,
}: {
  status: MemberStatus;
  label?: string;
  className?: string;
}) {
  return (
    <span className={`presence-line${className ? ` ${className}` : ""}`} data-status={status}>
      <PresenceMark status={status} className="presence-line__badge" />
      <span className="presence-line__track" aria-hidden="true">
        <span className="presence-line__flow" />
      </span>
      <span className="presence-line__label">{label ?? MEMBER_STATUS_LABEL[status]}</span>
    </span>
  );
}
