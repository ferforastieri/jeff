import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Principal, RoomMessage } from "./api";
import DiscordMessages from "./DiscordMessages";

afterEach(cleanup);

const person: Principal = {
  id: "bot-1",
  kind: "bot",
  userId: null,
  name: "Beto",
  handle: "beto",
  avatar: {},
  bot: null,
  createdAt: 1,
};

function message(text: string): RoomMessage {
  return {
    seq: 1,
    id: "m1",
    roomId: "r1",
    author: { id: person.id, name: person.name, handle: person.handle, kind: "bot" },
    text,
    kind: "message",
    replyTo: null,
    taskId: null,
    createdAt: Date.now(),
  };
}

describe("DiscordMessages", () => {
  it("renders assistant Markdown instead of raw markers", () => {
    render(<DiscordMessages messages={[message("Use **negrito** e `código`.\n\n- um\n- dois")]} people={[person]} me={null} />);
    expect(screen.getByText("negrito").tagName).toBe("STRONG");
    expect(screen.getByText("código").tagName).toBe("CODE");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.queryByText(/\*\*negrito\*\*/)).not.toBeInTheDocument();
  });

  it("turns @mentions into chips without breaking the text around them", () => {
    render(<DiscordMessages messages={[message("Oi @beto, pode revisar?")]} people={[person]} me={null} />);
    expect(screen.getByText("@beto")).toBeInTheDocument();
  });
});
