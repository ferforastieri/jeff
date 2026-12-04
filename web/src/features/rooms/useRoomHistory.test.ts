import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { channelsApi, type RoomMessage, type RoomPage } from "./api";
import { useRoomHistory } from "./useRoomHistory";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function page(start: number, count: number): RoomPage {
  return { pending: [], active: [], messages: Array.from({ length: count }, (_, i): RoomMessage => ({
    seq: start + i, id: String(start + i), roomId: "room", author: { kind: "bot", id: "a", name: "A", handle: "a" },
    kind: "message", text: "hello", taskId: null, replyTo: null, createdAt: start + i,
  })) };
}

it("loads an older page on demand and consumes bursts forward without losing history", async () => {
  const fetch = vi.spyOn(channelsApi, "messages").mockResolvedValueOnce(page(51, 50))
    .mockResolvedValueOnce(page(1, 50)).mockResolvedValueOnce(page(101, 50))
    .mockResolvedValueOnce(page(151, 1));
  const { result } = renderHook(() => useRoomHistory("room"));
  await waitFor(() => expect(result.current.messages).toHaveLength(50));
  await act(async () => { await result.current.older.current(); });
  await act(async () => { await result.current.reload.current(); });
  expect(fetch.mock.calls).toEqual([["room", undefined], ["room", { before: 51 }], ["room", { after: 100 }], ["room", { after: 150 }]]);
  expect(result.current.messages.map(m => m.seq)).toEqual(Array.from({ length: 151 }, (_, i) => i + 1));
});
