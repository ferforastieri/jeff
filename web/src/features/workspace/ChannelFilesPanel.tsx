import { useEffect, useState } from "react";
import { channelsApi } from "../rooms/api";
import { formatDate, formatTime } from "../../shared/time";

interface Props {
  roomId: string;
  roomName: string;
}

interface GeneratedFile {
  path: string;
  source: string;
  createdAt: number;
}

/** What a channel generated, without exposing which Jeff ran the tool. */
export default function ChannelFilesPanel({ roomId, roomName }: Props) {
  const [files, setFiles] = useState<GeneratedFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!roomId) return;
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
  }, [roomId]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <p className="shrink-0 px-2 pb-2 pt-1 text-caption-2-regular text-text-tertiary">
        Arquivos criados ou editados em #{roomName}.
      </p>
      <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
        {loading ? (
          <p className="px-1 py-2 text-sm text-text-secondary">Carregando arquivos…</p>
        ) : error ? (
          <p className="px-1 py-2 text-sm text-text-error-primary">{error}</p>
        ) : files.length === 0 ? (
          <p className="px-1 py-2 text-sm text-text-secondary">
            Nada foi gerado neste canal ainda. Quando um Jeff criar ou editar um arquivo por aqui, ele aparece nesta lista.
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {files.map((file) => (
              <li
                key={`${file.path}:${file.createdAt}`}
                className="min-w-0 rounded-lg border border-border-button-default px-2.5 py-2"
              >
                <span className="block truncate font-mono text-caption-1-regular text-text-primary" title={file.path}>
                  {file.path}
                </span>
                <span className="mt-0.5 flex items-center justify-between gap-2 text-caption-2-regular text-text-tertiary">
                  <span>gerado</span>
                  <time title={formatTime(file.createdAt)}>{formatDate(file.createdAt)}</time>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
