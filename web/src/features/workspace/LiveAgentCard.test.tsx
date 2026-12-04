import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import LiveAgentCard from "./LiveAgentCard";

afterEach(cleanup);

it("lets the member stop one running delivery independently of queued work", async () => {
  const running = vi.fn().mockRejectedValueOnce(new Error("Conexão perdida")).mockResolvedValue(undefined);
  const queued = vi.fn().mockResolvedValue(undefined);
  const props = { agent: null, thinking: "", tool: "", text: "" };
  render(<><LiveAgentCard {...props} onStop={running} /><LiveAgentCard {...props} queued onStop={queued} /></>);
  fireEvent.click(screen.getByRole("button", { name: "Parar execução" }));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Parar execução" }));
  expect(running).toHaveBeenCalledTimes(2);
  expect(queued).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Cancelar envio" }));
  expect(queued).toHaveBeenCalledOnce();
});
