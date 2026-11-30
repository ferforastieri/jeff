import { useEffect, useState } from "react";
import { Modal } from "@jeff/ui/app";
import { channelsApi } from "../rooms/api";
import { formatDate, formatTime } from "../../shared/time";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  roomId: string;
  roomName: string;
}

interface GeneratedFile {
  path: string;
  source: string;
  createdAt: number;
}

/** What a channel generated, without exposing which Jeff ran the tool. */
export default function ChannelFilesDialog({ open, onOpenChange, roomId, roomName }: Props) {
  const [files, setFiles] = useState<GeneratedFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open || !roomId) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    channelsApi
      .files(roomId)
      .then((result) => {
        if (!cancelled) setFiles(result.files);
      })
      .catch((cause) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "Não foi possível ler os arquivos do canal.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, roomId]);

  return (
    <Modal
      isOpen={open}
      onClose={() => onOpenChange(false)}
      title="Gerados neste canal"
      description={`Arquivos criados ou editados em #${roomName}.`}
      size="lg"
    >
      {loading ? (
        <p className="text-sm text-text-secondary">Carregando arquivos…</p>
      ) : error ? (
        <p className="text-sm text-text-error-primary">{error}</p>
      ) : files.length === 0 ? (
        <p className="text-sm text-text-secondary">
          Nada foi gerado neste canal ainda. Quando um Jeff criar ou editar um arquivo por aqui, ele aparece nesta lista.
        </p>
      ) : (
        <ul className="flex max-h-[60vh] flex-col gap-1 overflow-auto">
          {files.map((file) => (
            <li
              key={`${file.path}:${file.createdAt}`}
              className="flex min-w-0 items-center gap-3 rounded-lg border border-border-button-default px-3 py-2"
            >
              <span className="min-w-0 flex-1 truncate font-mono text-caption-1-regular text-text-primary" title={file.path}>
                {file.path}
              </span>
              <span className="shrink-0 text-caption-2-regular text-text-tertiary">gerado</span>
              <time className="shrink-0 text-caption-2-regular text-text-tertiary" title={formatTime(file.createdAt)}>
                {formatDate(file.createdAt)}
              </time>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
