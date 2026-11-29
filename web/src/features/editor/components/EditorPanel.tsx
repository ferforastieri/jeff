import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type Project } from "../../../shared/api";
import { languageFor } from "../../../shared/lib";
import { useApp, type Tab } from "../../../app/store";
import CodeEditor from "./CodeEditor";
import FileIcon from "../../explorer/components/FileIcon";
import DiffView from "./DiffView";
import { isImagePath } from "../image";
import ImagePreview from "./ImagePreview";
import { Breadcrumb, BreadcrumbItem, Button, Modal } from "@jeff/ui/app";
import { Badge } from "@jeff/ui/app";
import { FileDiff } from "@jeff/icons";
import { diffText, type AgentDiffArtifact } from "../../conversations/artifacts";
import { useProjectEvents } from "../../projects/events";

interface Props {
  tab: Tab;
  project: Project;
  mobile?: boolean;
}

export default function EditorPanel({ tab, project, mobile = false }: Props) {
  const updateTab = useApp((state) => state.updateTab);
  const notify = useApp((state) => state.notify);
  const [stale, setStale] = useState(false);
  const [imageVersion, setImageVersion] = useState(0);
  const [contentError, setContentError] = useState<string | null>(null);
  const [diff, setDiff] = useState<AgentDiffArtifact | null>(null);
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const image = isImagePath(tab.path);

  useEffect(() => {
    setStale(false);
    setDiff(null);
  }, [tab.id, tab.path, tab.hash, project.id]);

  useProjectEvents(project.id, ["files"], (event) => {
    if (!tab.path) return;
    const broad = event.type === "sync";
    if (!broad && event.path !== tab.path) return;
    if (image) {
      setImageVersion((version) => version + 1);
      return;
    }
    const current = tabRef.current;
    if (current.dirty) {
      if (!broad) setStale(true);
      return;
    }
    api
      .file(project.id, tab.path)
      .then((file) => {
        const latest = tabRef.current;
        if (latest.path !== tab.path || latest.dirty) return;
        if (latest.content !== file.content || latest.hash !== file.hash) {
          updateTab(tab.id, { content: file.content, hash: file.hash, dirty: false });
        }
        setStale(false);
      })
      .catch(() => setStale(true));
  });

  useEffect(() => {
    if (image || tab.content !== undefined || !tab.path) return;
    let cancelled = false;
    setContentError(null);
    api
      .file(project.id, tab.path)
      .then((file) => {
        if (cancelled) return;
        updateTab(tab.id, { content: file.content, hash: file.hash, dirty: false });
      })
      .catch((error) => {
        if (cancelled) return;
        const binary = error instanceof ApiError && error.status === 415;
        setContentError(binary ? "Arquivo binário: prévia não disponível." : error instanceof Error ? error.message : "Could not open file.");
        if (!binary) notify("error", error instanceof Error ? error.message : "Could not open file.");
      })
    return () => {
      cancelled = true;
    };
  }, [notify, project.id, tab.content, tab.id, tab.path, updateTab]);

  const showDiff = useCallback(async () => {
    if (!tab.path || tab.content === undefined) return;
    try {
      const file = await api.file(project.id, tab.path);
      const lines = diffText(file.content, tab.content);
      setDiff({
        title: tab.path,
        lines,
        additions: lines.filter((line) => line.kind === "add").length,
        deletions: lines.filter((line) => line.kind === "remove").length,
      });
    } catch (error) {
      notify("error", error instanceof Error ? error.message : "Não foi possível ler o arquivo salvo.");
    }
  }, [notify, project.id, tab.content, tab.path]);

  const diffButton = tab.dirty || stale ? (
    <Button variant="ghost" size="xs" leadingIcon={FileDiff} onClick={() => void showDiff()}>
      Diff
    </Button>
  ) : null;

  const save = useCallback(async () => {
    if (!tab.path || tab.content === undefined) return;
    try {
      const file = await api.saveFile(project.id, tab.path, tab.content, tab.hash ?? "");
      updateTab(tab.id, { hash: file.hash, dirty: false });
      notify("success", `Saved ${tab.path}`);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        notify("error", "File changed on disk. Close and reopen it before saving.");
        return;
      }
      notify("error", error instanceof Error ? error.message : "Could not save file.");
    }
  }, [notify, project.id, tab.content, tab.hash, tab.id, tab.path, updateTab]);

  if (!image && tab.content === undefined && !contentError) return <div className="flex h-full items-center justify-center text-sm text-muted-foreground">Abrindo {tab.path}...</div>;

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col">
      {!mobile ? (
        <Breadcrumb className="h-8 min-w-0 shrink-0 items-center border-b px-2">
          <BreadcrumbItem current className="shrink-0">{project.name}</BreadcrumbItem>
          <BreadcrumbItem current className="min-w-0">
            <span className="flex min-w-0 items-center gap-1.5">
              <FileIcon name={tab.path ?? tab.title} path={tab.path} size={13} />
              <span className="truncate">{tab.path}</span>
            </span>
          </BreadcrumbItem>
          {tab.dirty && <BreadcrumbItem><Badge color="primary" className="text-[10px]">modified</Badge></BreadcrumbItem>}
          {stale && <BreadcrumbItem><Badge color="neutral" className="text-[10px] text-status-yellow-text">changed on disk</Badge></BreadcrumbItem>}
          {diffButton}
        </Breadcrumb>
      ) : tab.dirty || stale ? (
        <div className="flex h-8 shrink-0 items-center gap-2 border-b px-3">
          {tab.dirty ? <Badge color="primary" className="text-[10px]">modified</Badge> : null}
          {stale ? <Badge color="neutral" className="text-[10px] text-status-yellow-text">changed on disk</Badge> : null}
          {diffButton}
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-hidden [&_.iPadShowKeyboard]:hidden">
        {image && tab.path ? (
          <ImagePreview key={tab.path} projectId={project.id} path={tab.path} version={imageVersion} />
        ) : contentError ? (
          <div className="flex h-full w-full items-center justify-center p-6 text-center text-sm text-text-tertiary">{contentError}</div>
        ) : (
          <CodeEditor path={tab.path ?? tab.title} projectId={project.id} projectRoot={project.root} value={tab.content ?? ""} language={languageFor(tab.path ?? tab.title)} line={tab.line} onChange={(content) => updateTab(tab.id, { content, dirty: true })} onCursorPosition={(line, column) => { window.dispatchEvent(new CustomEvent("jeff:cursor", { detail: { line, column, language: languageFor(tab.path ?? tab.title) } })); }} onSave={() => void save()} />
        )}
      </div>
      <Modal
        isOpen={Boolean(diff)}
        onClose={() => setDiff(null)}
        title={diff?.title ?? tab.path ?? tab.title}
        description="Alterações não salvas: disco → editor."
        placement="center"
        size="lg"
        bodyClassName="p-4"
      >
        {diff && diff.additions === 0 && diff.deletions === 0 ? (
          <p className="py-6 text-center text-sm text-text-secondary">Sem alterações para mostrar.</p>
        ) : diff ? (
          <DiffView diff={diff} />
        ) : null}
      </Modal>
    </div>
  );
}
