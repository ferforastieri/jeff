import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "@jeff/icons";
import { cx } from "@jeff/ui";
import SidebarJeffs from "../../../../shared/ui/SidebarJeffs";

export interface MobileDrawerRow {
  id: string;
  label: string;
  icon?: ReactNode;
  hint?: ReactNode;
  badge?: number;
  active?: boolean;
  danger?: boolean;
  /** Nested rows (a channel inside its category) step in under the parent. */
  depth?: number;
  /** An action at the row's end, outside the row's own button. */
  trailing?: ReactNode;
  onSelect: () => void;
}

export interface MobileDrawerSection {
  id: string;
  label?: string;
  /** A section-level action, beside its label (the plus of a channel list). */
  action?: ReactNode;
  /** The empty-state line under a section with no rows. */
  note?: string;
  rows: MobileDrawerRow[];
}

interface Props {
  open: boolean;
  onClose: () => void;
  title: string;
  meta?: string;
  mark: ReactNode;
  sections: MobileDrawerSection[];
  /** Content between the header and the sections (the drawer's search). */
  children?: ReactNode;
  footer?: ReactNode;
}

/** The phone's navigation drawer, Discord's server drawer: the workspace and every place in it. */
export default function MobileDrawer({ open, onClose, title, meta, mark, sections, children, footer }: Props) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div className="m-drawer-layer">
      <button type="button" className="m-drawer__scrim" aria-label="Fechar navegação" onClick={onClose} />
      <aside className="m-drawer" role="dialog" aria-modal="true" aria-label="Navegação">
        <SidebarJeffs subtle className="m-drawer__sky" />
        <header className="m-drawer__head">
          <button type="button" className="m-drawer__markbtn" onClick={onClose} aria-label="Fechar navegação" title="Fechar navegação">
            <span className="m-drawer__mark">{mark}</span>
            <X className="m-drawer__markclose" />
          </button>
          <span className="m-drawer__titles">
            <strong>{title}</strong>
            {meta ? <small>{meta}</small> : null}
          </span>
        </header>
        <div className="m-drawer__scroll">
          {children}
          {sections.map((section) => (
            <section className="m-drawer__section" key={section.id}>
              {section.label || section.action ? (
                <div className="m-drawer__sechead">
                  {section.label ? <h2 className="m-drawer__label">{section.label}</h2> : null}
                  {section.action ? <span className="m-drawer__secaction">{section.action}</span> : null}
                </div>
              ) : null}
              {section.note ? <p className="m-drawer__note">{section.note}</p> : null}
              <div className="m-drawer__rows">
                {section.rows.map((row) => (
                  <div
                    key={row.id}
                    className={cx("m-drawer__rowwrap", row.active && "is-active", row.danger && "is-danger")}
                  >
                    <button
                      type="button"
                      className={cx("m-drawer__row", row.active && "is-active", row.danger && "is-danger")}
                      aria-current={row.active ? "page" : undefined}
                      style={row.depth ? { paddingLeft: `${9 + row.depth * 16}px` } : undefined}
                      onClick={row.onSelect}
                    >
                      <span className="m-drawer__icon">{row.icon}</span>
                      <span className="m-drawer__copy">
                        <strong>{row.label}</strong>
                        {row.hint ? <small>{row.hint}</small> : null}
                      </span>
                      {row.badge && row.badge > 0 ? (
                        <span className="m-drawer__badge">{row.badge > 99 ? "99+" : row.badge}</span>
                      ) : null}
                    </button>
                    {row.trailing ? <span className="m-drawer__trail">{row.trailing}</span> : null}
                  </div>
                ))}
              </div>
            </section>
          ))}
          <div className="m-drawer__end" />
        </div>
        {footer ? <footer className="m-drawer__footer">{footer}</footer> : null}
      </aside>
    </div>,
    document.body,
  );
}
