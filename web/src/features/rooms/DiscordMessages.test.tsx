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

  it("puts my messages on the right as the image's green balloon", () => {
    const mine = { ...message("minha mensagem"), author: { id: "me", name: "Eu", handle: "eu", kind: "human" } };
    const me = { ...person, id: "me", kind: "human" as const };
    const { container } = render(<DiscordMessages messages={[mine]} people={[me]} me={me} />);
    const row = container.querySelector(".discord-row");
    expect(row?.classList.contains("is-mine")).toBe(true);
    expect(row?.lastElementChild?.classList.contains("discord-avatar")).toBe(true);
    expect(row?.querySelector(".discord-pill")).not.toBeNull();
    expect(row?.querySelector(".discord-pill time")).not.toBeNull();
    expect(row?.querySelector(".discord-sent")?.textContent).toContain("Enviada");
    expect(screen.queryByText("Eu")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copiar mensagem" })).toBeInTheDocument();
  });

  it("keeps the bot message in the card with the model and copy", () => {
    const bot = { ...person, bot: { ...person.bot, model: "openai/gpt-4o" } } as Principal;
    const { container } = render(<DiscordMessages messages={[message("Pronto")]} people={[bot]} me={null} />);
    expect(container.querySelector(".discord-body .discord-card__head strong")?.textContent).toBe("Beto");
    expect(container.querySelector(".discord-body .discord-model")?.textContent).toContain("gpt-4o");
    expect(container.querySelector(".discord-body .discord-card__foot .discord-copy")).not.toBeNull();
  });
});
