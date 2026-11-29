import { useEffect, useState } from "react";
import { lazy, Suspense } from "react";
import { Button, PixelSpinner } from "@jeff/ui";
import { Input, Modal, Textarea } from "@jeff/ui/app";
import { NativeSelect } from "@jeff/ui/kit";
import { roomsApi, type CreateBotBody, type Principal, type Routine } from "../../rooms/api";
import { usePrefs } from "../../../shared/prefs";

const SkillsPanel = lazy(() => import("../../skills/components/SkillsPanel"));
const AgentToolsPanel = lazy(() => import("../../agents/components/AgentToolsPanel"));
const AgentMemoriesPanel = lazy(() => import("../../agents/components/AgentMemoriesPanel"));

const TABS = ["Perfil", "Skills", "Ferramentas", "Memória", "Rotinas", "Painéis"] as const;
type Tab = (typeof TABS)[number];

type Form = CreateBotBody & { id?: string };

const emptyForm: Form = { name: "", handle: "", title: "", persona: "", engine: "opencode", model: "", effort: "", proxy: "" };

/** One place to inspect and edit what each Jeff knows, owns and can do. */
export default function BotConsole({ projectId, bots = [] }: { projectId?: string; bots?: Principal[] }) {
  const [list, setList] = useState(bots);
  const [tab, setTab] = useState<Tab>("Perfil");
  const [selected, setSelected] = useState("");
  const [routines, setRoutines] = useState<Routine[]>([]);
  const [counts, setCounts] = useState({ files: 0, memories: 0 });
  const [form, setForm] = useState<Form | null>(null);
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const homeWidgets = usePrefs((state) => state.prefs.homeWidgets);
  const bot = list.find((item) => item.id === selected) ?? list[0] ?? null;

  useEffect(() => setList(bots), [bots]);

  async function refresh() {
    if (!projectId) return;
    const result = await roomsApi.principals();
    setList(result.bots);
  }

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    void roomsApi
      .projectRoutines(projectId)
      .then((result) => { if (!cancelled) setRoutines(result.routines); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [projectId, tab]);

  useEffect(() => {
    if (!projectId || !bot) return;
    let cancelled = false;
    void Promise.all([
      import("../../agents/api").then((m) => m.agentApi.scopedFiles(projectId, { agentId: bot.id })),
      roomsApi.memories(bot.id).catch(() => ({ memories: [] })),
    ]).then(([files, memories]) => {
      if (!cancelled) setCounts({ files: files.files.length, memories: memories.memories.length });
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [projectId, bot?.id]);

  function openNew() {
    setFormError("");
    setForm({ ...emptyForm });
  }

  function openEdit() {
    if (!bot) return;
    setFormError("");
    setForm({
      id: bot.id,
      name: bot.name,
      handle: bot.handle,
      title: (bot.bot as Record<string, unknown> | null)?.title as string ?? "",
      persona: bot.bot?.persona ?? "",
      engine: bot.bot?.engine ?? "opencode",
      model: bot.bot?.model ?? "",
      effort: bot.bot?.effort ?? "",
      proxy: (bot.bot as Record<string, unknown> | null)?.proxy as string ?? "",
    });
  }

  async function save() {
    if (!form?.name.trim()) {
      setFormError("Dê um nome ao Jeff.");
      return;
    }
    setSaving(true);
    setFormError("");
    try {
      const body: CreateBotBody = {
        name: form.name.trim(),
        handle: form.handle?.trim() ?? "",
        title: form.title?.trim() ?? "",
        persona: form.persona?.trim() ?? "",
        engine: form.engine || "opencode",
        model: form.model?.trim() ?? "",
        effort: form.effort?.trim() ?? "",
        proxy: form.proxy?.trim() ?? "",
      };
      const saved = form.id ? await roomsApi.updateBot(form.id, body) : await roomsApi.createBot(body);
      await refresh();
      setSelected(saved.id);
      setForm(null);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Não foi possível salvar o Jeff.");
    } finally {
      setSaving(false);
    }
  }

  const panels = Array.isArray(homeWidgets)
    ? homeWidgets.map((item) => (item && typeof item === "object" ? String((item as { key?: unknown }).key ?? "") : "")).filter(Boolean)
    : [];

  return (
    <div className="bot-console">
      <div className="bot-console__header">
        <p className="bot-console__summary">Cada Jeff tem suas próprias skills, ferramentas, memórias, rotinas e painéis.</p>
        <div className="flex gap-2">
          {bot ? <Button variant="ghost" size="sm" onClick={openEdit}>Editar Jeff</Button> : null}
          <Button variant="primary" size="sm" onClick={openNew}>Novo Jeff</Button>
        </div>
      </div>

      {list.length > 0 ? (
        <div className="bot-console__bots">
          {list.map((item) => (
            <button
              key={item.id}
              type="button"
              className={bot?.id === item.id ? "is-active" : ""}
              onClick={() => setSelected(item.id)}
            >
              {item.name}
            </button>
          ))}
          {bot ? (
            <span className="bot-console__summary">
              {bot.bot?.engine || "—"} · {bot.bot?.model || "sem modelo"} · {counts.files} arquivos · {counts.memories} memórias · {routines.filter((r) => r.agentId === bot.id).length} rotinas
            </span>
          ) : null}
        </div>
      ) : null}

      <nav className="bot-console__tabs" aria-label="Partes do Jeff">
        {TABS.map((item) => (
          <button key={item} type="button" className={item === tab ? "is-active" : ""} aria-current={item === tab} onClick={() => setTab(item)}>{item}</button>
        ))}
      </nav>

      <Suspense fallback={<div className="bot-console__loading"><PixelSpinner size={16} /> Carregando…</div>}>
        <div className="bot-console__body">
          {tab === "Perfil" ? (
            bot ? (
              <div className="bot-console__profile">
                <h3>{bot.name}</h3>
                <p>@{bot.handle} · {(bot.bot as Record<string, unknown> | null)?.title as string || "Jeff do workspace"}</p>
                <p>Harness: {bot.bot?.engine || "—"} · Modelo: {bot.bot?.model || "—"}</p>
                <p className="bot-console__persona">{bot.bot?.persona || "Sem instruções extras."}</p>
              </div>
            ) : <p className="bot-console__empty">Este projeto ainda não tem Jeffs.</p>
          ) : null}
          {tab === "Skills" ? <SkillsPanel projectId={projectId} /> : null}
          {tab === "Ferramentas" ? <AgentToolsPanel projectId={projectId} /> : null}
          {tab === "Memória" ? <AgentMemoriesPanel projectId={projectId} /> : null}
          {tab === "Rotinas" ? (
            routines.filter((r) => r.agentId === bot?.id).length === 0 ? (
              <p className="bot-console__empty">Nenhuma rotina deste Jeff. Peça a ele para criar uma.</p>
            ) : (
              <ul className="bot-console__list">
                {routines.filter((r) => r.agentId === bot?.id).map((routine) => (
                  <li key={routine.id}><strong>{routine.name}</strong><span>{routine.active ? "ativa" : "pausada"}</span></li>
                ))}
              </ul>
            )
          ) : null}
          {tab === "Painéis" ? (
            panels.length === 0 ? (
              <p className="bot-console__empty">Nenhum painel criado. Peça ao Jeff: “adicione um painel de resumo”.</p>
            ) : (
              <ul className="bot-console__list">{panels.map((panel, index) => <li key={`${panel}-${index}`}>{panel}</li>)}</ul>
            )
          ) : null}
        </div>
      </Suspense>

      <Modal
        isOpen={Boolean(form)}
        onClose={() => setForm(null)}
        title={form?.id ? "Editar Jeff" : "Novo Jeff"}
        description="Nome, identidade, harness e instruções. O Jeff criado entra na sua equipe e pode atuar em DMs e canais."
        placement="center"
        size="lg"
        bodyClassName="p-4"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setForm(null)}>Cancelar</Button>
            <Button variant="primary" disabled={saving || !form?.name.trim()} onClick={() => void save()}>{saving ? "Salvando…" : form?.id ? "Salvar" : "Criar Jeff"}</Button>
          </div>
        }
      >
        {form ? (
          <div className="flex flex-col gap-3">
            {formError ? <p role="alert" className="text-caption-1-regular text-text-error-primary">{formError}</p> : null}
            <label className="bot-console__field">
              <span>Nome</span>
              <Input value={form.name} onChange={(value) => setForm({ ...form, name: value })} placeholder="Ex.: Revisor" autoFocus />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="bot-console__field">
                <span>Handle</span>
                <Input value={form.handle ?? ""} onChange={(value) => setForm({ ...form, handle: value })} placeholder="revisor" />
              </label>
              <label className="bot-console__field">
                <span>Título</span>
                <Input value={form.title ?? ""} onChange={(value) => setForm({ ...form, title: value })} placeholder="Ex.: revisa código e PRs" />
              </label>
            </div>
            <label className="bot-console__field">
              <span>Harness</span>
              <NativeSelect value={form.engine ?? "opencode"} onChange={(event) => setForm({ ...form, engine: event.target.value })}>
                <option value="opencode">OpenCode</option>
                <option value="claude">Claude Code</option>
                <option value="codex">Codex</option>
              </NativeSelect>
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="bot-console__field">
                <span>Modelo</span>
                <Input value={form.model ?? ""} onChange={(value) => setForm({ ...form, model: value })} placeholder="opencode-go/hy4-flash-free" />
              </label>
              <label className="bot-console__field">
                <span>Esforço</span>
                <Input value={form.effort ?? ""} onChange={(value) => setForm({ ...form, effort: value })} placeholder="alto" />
              </label>
            </div>
            <label className="bot-console__field">
              <span>Persona e instruções</span>
              <Textarea value={form.persona ?? ""} onChange={(value) => setForm({ ...form, persona: value })} placeholder="Você é o revisor de código do time…" rows={5} />
            </label>
            <label className="bot-console__field">
              <span>Proxy do navegador</span>
              <Input value={form.proxy ?? ""} onChange={(value) => setForm({ ...form, proxy: value })} placeholder="http://host:3128" />
            </label>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
