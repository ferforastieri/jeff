import { useEffect, useMemo, useState } from "react";
import { agentApi, type AgentMemory } from "../api";
import { useApp } from "../../../app/store";
import { useChats } from "../../conversations/store";
import { Button } from "@jeff/ui/app";
import { cx } from "@jeff/ui";

interface Props {
  projectId?: string;
}

/** OpenBot-style memory review: the person decides which facts stay in every prompt. */
export default function AgentMemoriesPanel({ projectId }: Props) {
  const activeProjectId = useApp((state) => state.activeProjectId);
  const project = projectId ?? activeProjectId ?? "";
  const jeffs = useChats((state) => (project ? state.byProject[project]?.jeffs : undefined)) ?? [];
  const notify = useApp((state) => state.notify);
  const [agentId, setAgentId] = useState("");
  const [memories, setMemories] = useState<AgentMemory[]>([]);
  const selected = useMemo(() => jeffs.find((jeff) => jeff.id === agentId) ?? jeffs[0], [agentId, jeffs]);
  const selectedId = selected?.id ?? "";

  useEffect(() => {
    if (!project || !selectedId) {
      setMemories([]);
      return;
    }
    let cancelled = false;
    agentApi
      .memories(project, selectedId)
      .then((result) => { if (!cancelled) setMemories(result.memories); })
      .catch(() => { if (!cancelled) setMemories([]); });
    return () => { cancelled = true; };
  }, [project, selectedId]);

  async function change(memory: AgentMemory, inclusion: "essential" | "searchable") {
    if (!project || !selectedId) return;
    try {
      await agentApi.setMemoryInclusion(project, memory.id, selectedId, inclusion);
      setMemories((current) => current.map((item) => item.id === memory.id ? { ...item, inclusion, userControlled: true } : item));
    } catch (error) {
      notify("error", error instanceof Error ? error.message : "Não foi possível alterar a memória.");
    }
  }

  if (!project) {
    return <p className="text-sm text-text-secondary">Abra um projeto para revisar as memórias dos Jeffs.</p>;
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h3 className="text-body-medium text-text-primary">Memórias dos Jeffs</h3>
        <p className="mt-1 text-caption-1-regular text-text-secondary">
          Fatos essenciais entram em toda conversa, até 8 KB. O resto fica pesquisável quando o Jeff precisar.
        </p>
      </div>
      {jeffs.length === 0 ? (
        <p className="text-sm text-text-secondary">Este projeto ainda não tem Jeffs.</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-1.5">
            {jeffs.map((jeff) => (
              <button
                type="button"
                key={jeff.id}
                onClick={() => setAgentId(jeff.id)}
                className={cx(
                  "rounded-full border px-2.5 py-1 text-caption-1-regular",
                  selectedId === jeff.id ? "border-accent-500 text-text-primary" : "border-border-button-default text-text-secondary",
                )}
              >
                {jeff.name}
              </button>
            ))}
          </div>
          {memories.length === 0 ? (
            <p className="text-sm text-text-secondary">Nenhuma memória salva para este Jeff ainda.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {memories.map((memory) => (
                <li key={memory.id} className="flex flex-col gap-2 rounded-xl border border-border-button-default p-3 sm:flex-row sm:items-center">
                  <span className="min-w-0 flex-1 text-body-2-regular text-text-primary">{memory.text}</span>
                  <div className="flex shrink-0 gap-1.5">
                    <Button
                      variant={memory.inclusion === "essential" ? "primary" : "ghost"}
                      size="small"
                      onClick={() => void change(memory, "essential")}
                    >
                      Essencial
                    </Button>
                    <Button
                      variant={memory.inclusion === "searchable" ? "primary" : "ghost"}
                      size="small"
                      onClick={() => void change(memory, "searchable")}
                    >
                      Pesquisável
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
