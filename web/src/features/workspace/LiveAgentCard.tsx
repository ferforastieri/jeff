import { useState } from "react";
import { PixelSpinner } from "@jeff/ui";
import { Stop } from "@jeff/icons";
import type { Principal } from "../rooms/api";
import { faceOf } from "./face";
import ProviderIcon from "../providers/components/ProviderIcon";
import ChatMarkdown from "../conversations/components/ChatMarkdown";

interface Props {
  agent: Principal | null;
  onStop?: () => Promise<void>;
  queued?: boolean;
  thinking: string;
  tool: string;
  text: string;
  projectId?: string;
}

const TOOL_LABELS: Record<string, string> = {
  shell: "terminal",
  terminal: "terminal",
  bash: "terminal",
  edit: "arquivos",
  write: "arquivos",
  read: "arquivos",
  apply_patch: "arquivos",
  browser: "navegador",
  web_search: "web",
  image: "gerando imagem",
  image_generation: "gerando imagem",
  generate_image: "gerando imagem",
};

function toolLabel(tool: string): string {
  const key = tool.trim().toLowerCase();
  if (key.includes("image")) return "gerando imagem";
  return TOOL_LABELS[key] ?? tool;
}

/** The in-flight assistant message: the same card as the transcript, but with
    the live thought, tool activity and streamed text inside the balloon. */
export default function LiveAgentCard({ agent, thinking, tool, text, projectId, onStop, queued }: Props) {
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState("");
  async function stop() {
    if (!onStop || stopping) return;
    setStopping(true);
    setError("");
    try { await onStop(); } catch (e) { setError(String(e)); setStopping(false); }
  }
  const model = agent?.bot?.model?.trim() ?? "";
  return (
    <div className="discord-row live-agent-row" role="status" aria-live="polite" aria-busy="true">
      <div className="discord-avatar" aria-hidden="true">
        {agent ? faceOf(agent, 36) : null}
      </div>
      <div className="discord-stack">
        <div className="discord-body live-agent">
          <div className="discord-card__head">
            <strong>{agent?.name ?? "Agente"}</strong>
            {model ? (
              <span className="discord-model" title={`Modelo: ${model}`}>
                <ProviderIcon provider={model} className="discord-model__icon" />
                {model.split("/").pop()}
              </span>
            ) : null}
            <span className="live-agent__status">
              <PixelSpinner size={14} />
              {queued ? "Na fila" : "Trabalhando"}
            </span>
            {onStop && (
              <button
                type="button"
                className="live-agent__stop"
                onClick={() => void stop()}
                disabled={stopping}
                aria-label={queued ? "Cancelar envio" : "Parar execução"}
                title={queued ? "Cancelar envio" : "Parar execução"}
              >
                <Stop size={11} />
                {stopping ? "Interrompendo" : queued ? "Cancelar" : "Parar"}
              </button>
            )}
          </div>
          {error && <p role="alert">{error}</p>}
          {thinking ? (
            <div className="live-agent__thinking">
              <span className="live-agent__thinking-label">Pensando</span>
              <p>{thinking}</p>
            </div>
          ) : null}
          {tool ? (
            <div className="live-agent__tool">
              <span className="live-agent__tool-dot" aria-hidden="true" />
              Usando {toolLabel(tool)}
            </div>
          ) : null}
          {text ? (
            <div className="discord-text">
              <ChatMarkdown text={text} projectId={projectId} />
            </div>
          ) : !thinking && !tool ? (
            <div className="discord-text live-agent__waiting">Preparando a resposta…</div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
