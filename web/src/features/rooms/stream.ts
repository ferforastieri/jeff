import { getApiBase } from "../../shared/api";

export interface LiveRoomEvent {
  id: string;
  roomId: string | null;
  cardId: string | null;
  actorId: string | null;
  actorName: string | null;
  actorHandle: string | null;
  kind: string;
  detail: string;
  createdAt: number;
}

/** Live turn lifecycle, tool calls and text deltas for one room. */
export function streamRoomEvents(
  projectId: string,
  roomId: string,
  onEvent: (event: LiveRoomEvent) => void,
): () => void {
  const url = `${getApiBase()}/api/projects/${encodeURIComponent(projectId)}/rooms/${encodeURIComponent(roomId)}/events/stream`;
  const source = new EventSource(url, { withCredentials: true });
  source.addEventListener("room", (event) => {
    try {
      onEvent(JSON.parse((event as MessageEvent<string>).data) as LiveRoomEvent);
    } catch {
      /* ignore a malformed frame */
    }
  });
  return () => source.close();
}
