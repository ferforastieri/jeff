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
    const rows = el.querySelector(".discord-transcript")?.getElementsByClassName("discord-row");
    let low = 0, high = rows?.length ?? 0;
    while (rows && low < high) {
      const middle = Math.floor((low + high) / 2);
      if (rows[middle].getBoundingClientRect().bottom > top) high = middle;
      else low = middle + 1;
    }
    const row = rows?.item(low) as HTMLElement | null;
    anchor.current = row ? { seq: row.dataset.seq!, offset: row.getBoundingClientRect().top - top } : null;
    if (el.scrollTop < 100 && !follow.current) older();
  }}>{children}</div>;
}
