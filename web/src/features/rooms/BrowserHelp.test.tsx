import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import BrowserHelp from "./BrowserHelp";
import { channelsApi } from "./api";
import { api } from "../../shared/api";

vi.mock("./BotBrowserPanel", () => ({ default: ({ bots }: { bots: { id: string }[] }) => <div>{bots[0].id}</div> }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("keeps credentials in the vault and returns the response to the requesting bot", async () => {
  const save = vi.spyOn(api, "addVault").mockResolvedValue({ id: "login", name: "example" });
  const reply = vi.spyOn(channelsApi, "replyBrowser").mockResolvedValue({});
  const reload = vi.fn();
  render(<BrowserHelp request={{id:"request",agentId:"bot-a",reason:"Confirme seu login"}} room="room" project="project" name="Ana" admin reload={reload} />);
  fireEvent.click(screen.getByRole("button", {name:"Assumir navegador"}));
  await screen.findByText("bot-a");
  fireEvent.click(screen.getByText("Guardar login no cofre para Ana"));
  fireEvent.change(screen.getByLabelText("Site"), { target: { value: "https://example.org/login" } });
  fireEvent.change(screen.getByLabelText("Usuário"), { target: { value: "tester" } });
  fireEvent.change(screen.getByLabelText("Senha"), { target: { value: "test-only" } });
  fireEvent.click(screen.getByRole("button", {name:"Guardar no cofre"}));
  await screen.findByText("Login guardado.");
  expect(save).toHaveBeenCalledWith("project", {kind:"login",name:"https://example.org",username:"tester",secret:"test-only",meta:{origin:"https://example.org",agentId:"bot-a"}});
  expect(reply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", {name:"Concluí, devolver ao bot"}));
  await waitFor(() => expect(reload).toHaveBeenCalled());
  expect(reply).toHaveBeenCalledWith("room","request",true);
});
