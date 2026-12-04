import { useEffect, useRef, useState } from "react";
import { channelsApi, type RoomPage, type RoomMessage } from "./api";

const empty: RoomPage = { messages: [], active: [], pending: [] };

function merge(current: RoomMessage[], page: RoomMessage[]) {
  if (!page.length) return current;
  const byId = new Map(current.map(item => [item.id, item]));
  for (const item of page) byId.set(item.id, item);
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

export function useRoomHistory(roomId: string) {
  const [history, setHistory] = useState({ roomId, page: empty });
  const [error, setError] = useState("");
  const reload = useRef<() => void>(() => {});
  const older = useRef<() => void>(() => {});
  useEffect(() => {
    let stopped = false;
    let first = 0, last = 0;
    let syncing = false, paging = false, more = true;
    setHistory({ roomId, page: empty });
    setError("");
    if (!roomId) return;
    async function sync() {
      if (stopped || syncing) return;
      syncing = true;
      try {
        let count: number;
        do {
          const result = await channelsApi.messages(roomId, last ? { after: last } : undefined);
          if (stopped) return;
          count = result.messages.length;
          if (!first) {
            first = result.messages[0]?.seq ?? 0;
            more = count === 50;
          }
          last = result.messages.at(-1)?.seq ?? last;
          setHistory(current => {
            const previous = current.page;
            if (!result.messages.length && previous.active.length === result.active.length && previous.pending.length === result.pending.length &&
                previous.active.every((item, i) => item.deliveryId === result.active[i].deliveryId && item.agentId === result.active[i].agentId && item.status === result.active[i].status) &&
                previous.pending.every((item, i) => item.id === result.pending[i].id && item.reason === result.pending[i].reason && item.agentId === result.pending[i].agentId)) return current;
            return { roomId, page: { ...result, messages: merge(previous.messages, result.messages) } };
          });
          if (result.messages[0]?.seq === first) break;
        } while (count === 50);
        setError("");
      } catch (e) { if (!stopped) setError(String(e)); }
      finally { syncing = false; }
    }
    older.current = async () => {
      if (stopped || !first || !more || paging) return;
      paging = true;
      try {
        const result = await channelsApi.messages(roomId, { before: first });
        if (stopped) return;
        first = result.messages[0]?.seq ?? first;
        more = result.messages.length === 50;
        setHistory(current => ({ roomId, page: { ...current.page, messages: merge(current.page.messages, result.messages) } }));
      } catch (e) { if (!stopped) setError(String(e)); }
      finally { paging = false; }
    };
    reload.current = sync;
    void sync();
    const whenVisible = () => { if (!document.hidden) void sync(); };
    document.addEventListener("visibilitychange", whenVisible);
    const timer = window.setInterval(whenVisible, 2000);
    return () => { stopped = true; document.removeEventListener("visibilitychange", whenVisible); window.clearInterval(timer); };
  }, [roomId]);
  return { ...(history.roomId === roomId ? history.page : empty), reload, older, error };
}
