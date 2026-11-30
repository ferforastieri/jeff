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

  it("shows the bot's model next to its name and a copy button", () => {
    const bot = { ...person, bot: { ...person.bot, model: "openai/gpt-4o" } } as Principal;
    render(<DiscordMessages messages={[message("Pronto")]} people={[bot]} me={null} />);
    expect(screen.getByText("gpt-4o")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copiar mensagem" })).toBeInTheDocument();
  });

  it("puts my messages on the right in the same balloon as everyone else", () => {
    const mine = { ...message("minha mensagem"), author: { id: "me", name: "Eu", handle: "eu", kind: "human" } };
    const me = { ...person, id: "me", kind: "human" as const };
    const { container } = render(<DiscordMessages messages={[mine]} people={[me]} me={me} />);
    const row = container.querySelector(".discord-row");
    expect(row?.classList.contains("is-mine")).toBe(true);
    expect(row?.lastElementChild?.classList.contains("discord-avatar")).toBe(true);
    expect(row?.querySelector(".discord-body")).not.toBeNull();
    expect(row?.querySelector(".discord-card__head")).toBeNull();
    expect(row?.querySelector(".discord-body .discord-actions")).toBeNull();
    expect(row?.querySelector(".discord-stack > .discord-actions time")).not.toBeNull();
    expect(row?.querySelector(".discord-sent")?.textContent).toContain("Enviada");
    expect(row?.querySelector(".discord-stack > .discord-actions .discord-copy")).not.toBeNull();
    expect(screen.queryByText("Eu")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copiar mensagem" })).toBeInTheDocument();
  });

  it("uses the same balloon for the bot, with the model and actions below it", () => {
    const bot = { ...person, bot: { ...person.bot, model: "openai/gpt-4o" } } as Principal;
    const { container } = render(<DiscordMessages messages={[message("Pronto")]} people={[bot]} me={null} />);
    expect(container.querySelector(".discord-stack .discord-card__head strong")?.textContent).toBe("Beto");
    expect(container.querySelector(".discord-stack .discord-model")?.textContent).toContain("gpt-4o");
    expect(container.querySelector(".discord-body .discord-actions")).toBeNull();
    expect(container.querySelector(".discord-stack > .discord-actions time")).not.toBeNull();
    expect(container.querySelector(".discord-stack > .discord-actions .discord-copy")).not.toBeNull();
  });

  it("keeps the avatar at the edge of every balloon, even for repeated authors", () => {
    const first = { ...message("primeira"), id: "m1" };
    const second = { ...message("segunda"), id: "m2", seq: 2 };
    const { container } = render(<DiscordMessages messages={[first, second]} people={[person]} me={null} />);
    const rows = [...container.querySelectorAll(".discord-row")];
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.querySelector(".discord-avatar")).not.toBeNull();
      expect(row.querySelector(".discord-body")).not.toBeNull();
    }
  });
});
