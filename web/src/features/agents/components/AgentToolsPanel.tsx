import { useEffect, useMemo, useState } from "react";
import { Textarea } from "faang-ui";
import { Button } from "@jeff/ui/app";
import { cx } from "@jeff/ui";
import { useApp } from "../../../app/store";
import { useChats } from "../../conversations/store";

interface Props {
  projectId?: string;
}

const parse = (value: string): string[] =>
  value.split(/[,\n]+/).map((item) => item.trim()).filter(Boolean);

/** Per-Jeff tool policy. Empty allowlist means every discovered tool is available. */
export default function AgentToolsPanel({ projectId }: Props) {
  const activeProjectId = useApp((state) => state.activeProjectId);
  const project = projectId ?? activeProjectId ?? "";
  const jeffs = useChats((state) => (project ? state.byProject[project]?.jeffs : undefined)) ?? [];
  const notify = useApp((state) => state.notify);
  const [selected, setSelected] = useState("");
  const agent = useMemo(() => jeffs.find((item) => item.id === selected) ?? jeffs[0], [jeffs, selected]);
  const [allow, setAllow] = useState("");
  const [deny, setDeny] = useState("");

  useEffect(() => {
    setAllow(agent?.toolsAllow?.join(", ") ?? "");
    setDeny(agent?.toolsDeny?.join(", ") ?? "");
  }, [agent?.id, agent?.toolsAllow, agent?.toolsDeny]);

  function save() {
    if (!project || !agent) return;
    useChats.getState().updateJeff(project, agent.id, {
      toolsAllow: parse(allow),
      toolsDeny: parse(deny),
    });
    notify("success", `Ferramentas de ${agent.name} atualizadas.`);
  }

  if (!project) {
    return <p className="text-sm text-text-secondary">Abra um projeto para configurar as ferramentas dos Jeffs.</p>;
  }
  if (jeffs.length === 0) {
    return <p className="text-sm text-text-secondary">Este projeto ainda não tem Jeffs.</p>;
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h3 className="text-body-medium text-text-primary">Ferramentas por Jeff</h3>
        <p className="mt-1 text-caption-1-regular text-text-secondary">
          O catálogo é descoberto com tool_search. Uma lista de permissão vazia libera todas as ferramentas; a negação sempre vence.
        </p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {jeffs.map((jeff) => (
          <button
            type="button"
            key={jeff.id}
            onClick={() => setSelected(jeff.id)}
            className={cx(
              "rounded-full border px-2.5 py-1 text-caption-1-regular",
              agent?.id === jeff.id ? "border-accent-500 text-text-primary" : "border-border-button-default text-text-secondary",
            )}
          >
            {jeff.name}
          </button>
        ))}
      </div>
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-caption-1-semibold text-text-secondary">Permitidas (nomes ou prefixos, separados por vírgula)</span>
          <Textarea value={allow} onChange={(event) => setAllow(event.target.value)} placeholder="codebase, web, browser" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-caption-1-semibold text-text-secondary">Bloqueadas</span>
          <Textarea value={deny} onChange={(event) => setDeny(event.target.value)} placeholder="terminal_run, email_send" />
        </label>
        <div className="flex items-center gap-2">
          <Button variant="primary" onClick={save}>Salvar</Button>
          <span className="text-caption-2-regular text-text-tertiary">Ex.: `codebase` libera todos os codebase_*.</span>
        </div>
      </div>
    </div>
  );
}
