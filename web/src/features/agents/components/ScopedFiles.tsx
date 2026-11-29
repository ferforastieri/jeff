import { useEffect, useState } from "react";
import { agentApi } from "../api";
import { formatDate } from "../../../shared/time";

interface Props {
  projectId: string;
  agentId?: string;
  chatId?: string;
  emptyLabel?: string;
}

interface ScopedFile {
  path: string;
  source: string;
  createdAt: number;
}

/** Files actually created or edited by a bot or inside one conversation. */
export default function ScopedFiles({ projectId, agentId, chatId, emptyLabel }: Props) {
  const [files, setFiles] = useState<ScopedFile[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!projectId || (!agentId && !chatId)) {
      setFiles([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    agentApi
      .scopedFiles(projectId, { agentId, chatId })
      .then((result) => { if (!cancelled) setFiles(result.files); })
      .catch(() => { if (!cancelled) setFiles([]); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [projectId, agentId, chatId]);

  if (loading) return <p className="text-sm text-text-secondary">Carregando arquivos…</p>;
  if (files.length === 0) {
    return <p className="text-sm text-text-secondary">{emptyLabel ?? "Nenhum arquivo criado ainda."}</p>;
  }
  return (
    <ul className="flex max-h-72 flex-col gap-1 overflow-auto">
      {files.map((file, index) => (
        <li key={`${file.path}:${file.createdAt}:${index}`} className="flex min-w-0 items-center gap-2 rounded-lg border border-border-button-default px-2.5 py-1.5">
          <span className="min-w-0 flex-1 truncate font-mono text-caption-1-regular text-text-primary" title={file.path}>{file.path}</span>
          <span className="shrink-0 text-caption-2-regular text-text-tertiary">{file.source}</span>
          <time className="shrink-0 text-caption-2-regular text-text-tertiary">{formatDate(file.createdAt)}</time>
        </li>
      ))}
    </ul>
  );
}
