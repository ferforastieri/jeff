import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { RoomMessage } from "./api";

export default function RoomHistoryView({ messages, older, children, className }: {
  messages: RoomMessage[]; older: () => void; children: ReactNode; className: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const anchor = useRef<{ seq: string; offset: number } | null>(null);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    if (follow.current) el.scrollTop = el.scrollHeight;
    else if (anchor.current) {
      const row = el.querySelector<HTMLElement>('[data-seq="' + anchor.current.seq + '"]');
      if (row) el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.current.offset;
    }
  }, [messages, children]);
  return <div className={className} ref={host} style={{overflowAnchor: "none"}} onScroll={({ currentTarget: el }) => {
    follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
    const top = el.getBoundingClientRect().top;
    const row = [...el.querySelectorAll<HTMLElement>("[data-seq]")].find(item => item.getBoundingClientRect().bottom > top);
    anchor.current = row ? { seq: row.dataset.seq!, offset: row.getBoundingClientRect().top - top } : null;
    if (el.scrollTop < 100 && !follow.current) older();
  }}>{children}</div>;
}
