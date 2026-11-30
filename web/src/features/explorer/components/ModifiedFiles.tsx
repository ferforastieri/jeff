import { useCallback, useEffect, useMemo, useState } from "react";
import { FileDiff } from "@jeff/icons";
import { Modal } from "@jeff/ui/app";
import { api, type GitChange, type Project } from "../../../shared/api";
import { useApp, type Tab } from "../../../app/store";
import FileIcon from "./FileIcon";
import DiffView from "../../editor/components/DiffView";
import { diffText, type AgentDiffArtifact } from "../../conversations/artifacts";
import { useProjectEvents } from "../../projects/events";

interface Props {
  project: Project;
  className?: string;
}

interface DiffTarget {
  path: string;
  before: string;
  after: string;
}

interface ModifiedEntry {
  path: string;
  status: string;
  dirty: boolean;
  before: string | null;
  after: string;
}

/** Unsaved editor buffers for this project — the only "modified" signal without Git. */
export default function ModifiedFiles({ project, className = "" }: Props) {
  const tabs = useApp((state) => state.tabs);
  const notify = useApp((state) => state.notify);
  const [target, setTarget] = useState<DiffTarget | null>(null);
  const [changes, setChanges] = useState<GitChange[]>([]);
  const dirtyTabs = useMemo(
    () => tabs.filter((tab: Tab) => tab.projectId === project.id && tab.kind === "editor" && tab.dirty && Boolean(tab.path)),
    [project.id, tabs],
  );

  const loadChanges = useCallback(() => {
    api
      .gitChanges(project.id)
      .then((result) => setChanges(result.changes))
      .catch(() => setChanges([]));
  }, [project.id]);

  useEffect(() => {
    loadChanges();
  }, [loadChanges]);

  useProjectEvents(project.id, ["files"], loadChanges);

  const modified = useMemo(() => {
    const map = new Map<string, ModifiedEntry>();
    for (const change of changes) {
      map.set(change.path, {
        path: change.path,
        status: change.status,
        dirty: false,
        before: change.original,
        after: change.modified,
      });
    }
    for (const tab of dirtyTabs) {
      const path = tab.path ?? "";
      const existing = map.get(path);
      map.set(path, {
        path,
        status: existing?.status ?? "",
        dirty: true,
        before: existing?.before ?? null,
        after: tab.content ?? "",
      });
    }
    return [...map.values()].sort((a, b) => a.path.localeCompare(b.path));
  }, [changes, dirtyTabs]);

  async function openDiff(entry: { path: string; before: string | null; after: string }) {
    try {
      const before = entry.before !== null
        ? entry.before
        : (await api.file(project.id, entry.path)).content;
      setTarget({ path: entry.path, before, after: entry.after });
    } catch (error) {
      notify("error", error instanceof Error ? error.message : "Não foi possível ler o arquivo.");
    }
  }

  const diff = useMemo<AgentDiffArtifact | null>(() => {
    if (!target) return null;
    const lines = diffText(target.before, target.after);
    return {
      title: target.path,
      lines: [
        { kind: "header", text: `--- a/${target.path}` },
        { kind: "header", text: `+++ b/${target.path}` },
        ...lines,
      ],
      additions: lines.filter((line) => line.kind === "add").length,
      deletions: lines.filter((line) => line.kind === "remove").length,
    };
  }, [target]);

  return (
    <div className={`shrink-0 ${className}`}>
      <div className="flex items-center gap-1.5 px-2.5 py-1 text-caption-2-semibold uppercase tracking-[0.1em] text-text-tertiary">
        <FileDiff size={14} className="shrink-0" />
        <span>Modificados</span>
        <span className="rounded-full bg-background-secondary-default px-1.5 text-[10px]">{modified.length}</span>
      </div>
      {modified.length === 0 ? (
        <p className="px-2.5 pb-1.5 text-caption-2-regular text-text-tertiary">Nenhuma alteração em relação à branch.</p>
      ) : (
        <div className="flex flex-col">
          {modified.map((entry) => (
            <button
              type="button"
              key={entry.path}
              title={`Ver diff de ${entry.path}`}
              onClick={() => void openDiff(entry)}
              className="flex min-w-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-start text-caption-1-regular text-text-primary transition-colors hover:bg-dropdown-item-hover-background"
            >
              <FileIcon name={entry.path.split("/").pop() ?? entry.path} path={entry.path} size={13} />
              <span className="min-w-0 flex-1 truncate">{entry.path}</span>
              {entry.dirty ? <span className="size-1.5 shrink-0 rounded-full bg-status-yellow-text" title="Não salvo" /> : null}
              {entry.status ? <span className="shrink-0 font-mono text-[10px] text-text-tertiary">{entry.status.trim()}</span> : null}
            </button>
          ))}
        </div>
      )}
      <Modal
        isOpen={Boolean(target)}
        onClose={() => setTarget(null)}
        title={target?.path ?? "Alterações"}
        description="Comparação com o HEAD da branch atual."
        placement="center"
        size="full"
        bodyClassName="p-3"
      >
        {diff ? <DiffView diff={diff} /> : null}
      </Modal>
    </div>
  );
}
