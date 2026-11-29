import { useMemo, useState } from "react";
import { FileDiff } from "@jeff/icons";
import { Modal } from "@jeff/ui/app";
import { api, type Project } from "../../../shared/api";
import { useApp, type Tab } from "../../../app/store";
import FileIcon from "./FileIcon";
import SideBySideDiff from "../../editor/components/SideBySideDiff";

interface Props {
  project: Project;
  className?: string;
}

interface DiffTarget {
  path: string;
  before: string;
  after: string;
}

/** Unsaved editor buffers for this project — the only "modified" signal without Git. */
export default function ModifiedFiles({ project, className = "" }: Props) {
  const tabs = useApp((state) => state.tabs);
  const notify = useApp((state) => state.notify);
  const [target, setTarget] = useState<DiffTarget | null>(null);
  const modified = useMemo(
    () => tabs.filter((tab: Tab) => tab.projectId === project.id && tab.kind === "editor" && tab.dirty && Boolean(tab.path)),
    [project.id, tabs],
  );

  async function openDiff(tab: Tab) {
    if (!tab.path) return;
    try {
      const file = await api.file(project.id, tab.path);
      setTarget({ path: tab.path, before: file.content, after: tab.content ?? "" });
    } catch (error) {
      notify("error", error instanceof Error ? error.message : "Não foi possível ler o arquivo salvo.");
    }
  }

  return (
    <div className={`shrink-0 ${className}`}>
      <div className="flex items-center gap-1.5 px-2.5 py-1 text-caption-2-semibold uppercase tracking-[0.1em] text-text-tertiary">
        <FileDiff size={14} className="shrink-0" />
        <span>Modificados</span>
        <span className="rounded-full bg-background-secondary-default px-1.5 text-[10px]">{modified.length}</span>
      </div>
      {modified.length === 0 ? (
        <p className="px-2.5 pb-1.5 text-caption-2-regular text-text-tertiary">Nenhum arquivo alterado.</p>
      ) : (
        <div className="flex flex-col">
          {modified.map((tab) => (
            <button
              type="button"
              key={tab.id}
              title={`Ver diff de ${tab.path}`}
              onClick={() => void openDiff(tab)}
              className="flex min-w-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-start text-caption-1-regular text-text-primary transition-colors hover:bg-dropdown-item-hover-background"
            >
              <FileIcon name={tab.path?.split("/").pop() ?? tab.title} path={tab.path} size={13} />
              <span className="min-w-0 flex-1 truncate">{tab.path}</span>
            </button>
          ))}
        </div>
      )}
      <Modal
        isOpen={Boolean(target)}
        onClose={() => setTarget(null)}
        title={target?.path ?? "Alterações"}
        description="Alterações não salvas: disco → editor."
        placement="center"
        size="lg"
        bodyClassName="p-3"
      >
        {target ? <SideBySideDiff before={target.before} after={target.after} title={target.path} /> : null}
      </Modal>
    </div>
  );
}
