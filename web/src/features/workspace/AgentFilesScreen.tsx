import { useMemo, useState } from "react";
import { cx } from "@jeff/ui";
import { useApp } from "../../app/store";
import { useChats } from "../conversations/store";
import ScopedFiles from "../agents/components/ScopedFiles";

interface Props {
  projectId: string;
}

/** The old Drive, scoped to one Jeff: only the files that Jeff actually made. */
export default function AgentFilesScreen({ projectId }: Props) {
  const jeffs = useChats((state) => state.byProject[projectId]?.jeffs ?? []);
  const activeChatId = useChats((state) => state.byProject[projectId]?.activeChatId ?? null);
  const notify = useApp((state) => state.notify);
  const [selected, setSelected] = useState("");
  const agent = useMemo(() => jeffs.find((item) => item.id === selected) ?? jeffs[0], [jeffs, selected]);

  return (
    <div className="ws-panel ws-drive-panel flex min-h-0 flex-col gap-4 p-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-title-3-medium text-text-primary">Arquivos dos Jeffs</h1>
          <p className="mt-0.5 text-caption-1-regular text-text-secondary">
            Escolha um Jeff para ver o que ele criou ou editou de verdade. Os registros vêm das ferramentas executadas nas conversas.
          </p>
        </div>
      </header>

      {jeffs.length === 0 ? (
        <p className="text-sm text-text-secondary">Este projeto ainda não tem Jeffs.</p>
      ) : (
        <>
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
          <section className="flex min-h-0 flex-col gap-2">
            <strong className="text-caption-1-semibold text-text-secondary">Criados por {agent?.name}</strong>
            <ScopedFiles projectId={projectId} agentId={agent?.id} emptyLabel="Este Jeff ainda não criou arquivos." />
          </section>
          {activeChatId ? (
            <section className="flex min-h-0 flex-col gap-2">
              <strong className="text-caption-1-semibold text-text-secondary">Nesta conversa</strong>
              <ScopedFiles projectId={projectId} chatId={activeChatId} emptyLabel="Nenhum arquivo nesta conversa." />
            </section>
          ) : null}
          <button type="button" onClick={() => notify("info", "Use o painel Arquivos na conversa para ver os arquivos daquela thread.")} className="self-start text-caption-2-regular text-text-tertiary underline-offset-2 hover:underline">
            Como funciona?
          </button>
        </>
      )}
    </div>
  );
}
