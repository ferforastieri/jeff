import { useEffect, useMemo, useState } from "react";
import { Textarea } from "faang-ui";
import { Button } from "@jeff/ui/app";
import { cx } from "@jeff/ui";
import { useApp } from "../../../app/store";
import { useChats } from "../../conversations/store";
import ScopedFiles from "./ScopedFiles";

interface Props {
  projectId?: string;
}

/** Per-bot instructions, skills pointer and the files that bot actually created. */
export default function BotWorkspacePanel({ projectId }: Props) {
  const activeProjectId = useApp((state) => state.activeProjectId);
  const project = projectId ?? activeProjectId ?? "";
  const chats = useChats((state) => (project ? state.byProject[project] : undefined));
  const notify = useApp((state) => state.notify);
  const jeffs = chats?.jeffs ?? [];
  const [selected, setSelected] = useState("");
  const agent = useMemo(() => jeffs.find((item) => item.id === selected) ?? jeffs[0], [jeffs, selected]);
  const [instructions, setInstructions] = useState("");

  useEffect(() => {
    setInstructions(agent?.prompt ?? "");
  }, [agent?.id, agent?.prompt]);

  function save() {
    if (!project || !agent) return;
    useChats.getState().updateJeff(project, agent.id, { prompt: instructions });
    notify("success", `Instruções de ${agent.name} atualizadas.`);
  }

  if (!project) return <p className="text-sm text-text-secondary">Abra um projeto para configurar os Jeffs.</p>;
  if (jeffs.length === 0) return <p className="text-sm text-text-secondary">Este projeto ainda não tem Jeffs.</p>;

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h3 className="text-body-medium text-text-primary">Jeffs do projeto</h3>
        <p className="mt-1 text-caption-1-regular text-text-secondary">
          Cada Jeff tem suas instruções, skills e ferramentas. Os arquivos abaixo são os que ele realmente criou ou editou.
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

      <div className="flex flex-col gap-2">
        <span className="text-caption-1-semibold text-text-secondary">Instruções do Jeff</span>
        <Textarea value={instructions} onChange={(event) => setInstructions(event.target.value)} placeholder="Como este Jeff deve trabalhar neste projeto…" />
        <div className="flex items-center gap-2">
          <Button variant="primary" onClick={save}>Salvar instruções</Button>
          <span className="text-caption-2-regular text-text-tertiary">Skills ficam em Definições → Skills.</span>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-caption-1-semibold text-text-secondary">Arquivos criados por {agent?.name}</span>
        <ScopedFiles projectId={project} agentId={agent?.id} emptyLabel="Este Jeff ainda não criou arquivos." />
      </div>

      {chats?.activeChatId ? (
        <div className="flex flex-col gap-2">
          <span className="text-caption-1-semibold text-text-secondary">Arquivos da conversa ativa</span>
          <ScopedFiles projectId={project} chatId={chats.activeChatId} emptyLabel="Nenhum arquivo nesta conversa ainda." />
        </div>
      ) : null}
    </div>
  );
}
