import { lazy, Suspense, useState, type FormEvent } from "react";
import { Button, Dialog, DialogBody } from "faang-ui";
import { api } from "../../shared/api";
import { channelsApi, type RoomPage } from "./api";

const Browser = lazy(() => import("./BotBrowserPanel"));

export default function BrowserHelp({ request, room, project, name, admin, reload }: {
  request: RoomPage["pending"][number]; room: string; project: string; name: string; admin: boolean; reload: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  async function respond(completed: boolean) {
    setBusy(true);
    try {
      await channelsApi.replyBrowser(room, request.id, completed);
      setOpen(false); reload();
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    try {
      const origin = new URL(String(data.get("site"))).origin;
      if (!origin.startsWith("https://")) throw new Error("Use o endereço HTTPS do site.");
      await api.addVault(project, { kind: "login", name: origin, username: String(data.get("username")), secret: String(data.get("secret")), meta: { origin, agentId: request.agentId } });
      form.reset(); setSaved(true); setError("");
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  return <section className="ws-form">
    <strong>{name} precisa da sua ajuda no navegador</strong>
    <p>{request.reason}</p>
    <Button onClick={() => setOpen(true)}>Assumir navegador</Button>
    <Dialog open={open} onOpenChange={setOpen} title={name + " · Controle do navegador"} closeLabel="Fechar" width={860}>
      <DialogBody>
        {open && <Suspense fallback={<p>Abrindo Chromium…</p>}><Browser project={{id: project}} bots={[{id: request.agentId, name}]} requested /></Suspense>}
        {admin && <details><summary>Guardar login no cofre para {name}</summary>
          <form onSubmit={save} className="ws-form">
            <label>Site <input required type="url" name="site" placeholder="https://exemplo.com" /></label>
            <label>Usuário <input name="username" autoComplete="off" /></label>
            <label>Senha <input required type="password" name="secret" autoComplete="new-password" /></label>
            <Button type="submit" disabled={busy}>Guardar no cofre</Button>
            {saved && <span role="status">Login guardado.</span>}
          </form></details>}
        {error && <p role="alert">{error}</p>}
        <Button disabled={busy} onClick={() => void respond(true)}>Concluí, devolver ao bot</Button>
        <Button disabled={busy} onClick={() => void respond(false)}>Cancelar pedido</Button>
      </DialogBody>
    </Dialog>
  </section>;
}
