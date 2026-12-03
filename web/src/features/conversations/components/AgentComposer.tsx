import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, Attach, FilePlus2, ImagePlus, Mic, Smile, Stop, X } from "@jeff/icons";
import { EmojiPickerPopover, PixelSpinner, type EmojiPickerLabels } from "@jeff/ui";
import { Button } from "@jeff/ui/app";
import { IconButton } from "@jeff/ui/app";
import { Textarea } from "@jeff/ui/app";
import { ComposerLoader } from "@jeff/ui/app";
import { useAudioRecorder, type AgentAttachment } from "../../../shared/ui/useAudioRecorder";
import { useIsMobile } from "../../../shared/ui/useIsMobile";
import type { BotAvatar as BotAvatarName } from "../../agents/avatars";
import { Avatar } from "faang-ui";
import BotAvatar from "../../agents/components/BotAvatar";

export type { AgentAttachment } from "../../../shared/ui/useAudioRecorder";

export interface MentionMember {
  id: string;
  name: string;
  role?: string;
  kind?: "bot" | "human";
  avatar?: BotAvatarName;
  color?: string;
}

interface Props {
  value: string;
  onChange: (value: string) => void;
  onSend: (value: string, attachments: AgentAttachment[]) => void;
  onStop?: () => void;
  busy: boolean;
  placeholder: string;
  allowAttachments?: boolean;
  history?: string[];
  members?: MentionMember[];
  ariaLabel?: string;
  /** Use the room chat's full width instead of the centered 860px column. */
  wide?: boolean;
}

const EMOJI_LABELS: EmojiPickerLabels = {
  dialog: "Emojis",
  search: "Buscar emoji",
  noResults: "Nenhum emoji encontrado",
  recent: "Usados recentemente",
  results: "Resultados",
  categories: {
    smileys: "Carinhas",
    people: "Membros",
    nature: "Natureza",
    food: "Comida",
    activities: "Atividades",
    travel: "Viagem",
    objects: "Objetos",
    symbols: "Símbolos",
  },
};

function clock(total: number): string {
  return `${Math.floor(total / 60).toString().padStart(2, "0")}:${(total % 60).toString().padStart(2, "0")}`;
}

/** The recording state replaces the prompt: a clear timer, a live waveform,
    a live transcript and cancel/stop actions with room to breathe. */
function RecordingBar({
  elapsed,
  transcript,
  processing,
  onCancel,
  onStop,
}: {
  elapsed: number;
  transcript: string;
  processing: boolean;
  onCancel: () => void;
  onStop: () => void;
}) {
  return (
    <div className={`recorder-bar${processing ? " is-processing" : ""}`}>
      <div className="recorder-bar__main">
        <span className="recorder-bar__dot" aria-hidden="true" />
        <span className="recorder-bar__label" role="status" aria-live="polite">
          {processing ? "Transcrevendo" : "Gravando"}
        </span>
        <span className="recorder-bar__time">{clock(elapsed)}</span>
        {processing ? (
          <span className="recorder-bar__spinner" aria-hidden="true">
            <PixelSpinner size={14} />
          </span>
        ) : (
          <span className="recorder-bar__wave" aria-hidden="true">
            {Array.from({ length: 9 }, (_, index) => (
              <span
                key={index}
                style={{
                  animationDelay: `${index * 70}ms`,
                  animationDuration: `${720 + (index % 4) * 90}ms`,
                }}
              />
            ))}
          </span>
        )}
      </div>
      <div className="recorder-bar__actions">
        {processing ? null : (
          <>
            <Button
              type="button"
              variant="ghost"
              size="small"
              iconOnly
              leadingIcon={X}
              aria-label="Cancelar gravação"
              title="Cancelar gravação"
              onClick={onCancel}
            />
            <Button
              type="button"
              variant="danger"
              size="small"
              leadingIcon={Stop}
              aria-label="Parar gravação"
              title="Parar gravação e usar o áudio"
              onClick={onStop}
            >
              <span className="recorder-bar__stop-label">Parar</span>
            </Button>
          </>
        )}
      </div>
      <div className="recorder-bar__hint">
        {processing ? "Convertendo o áudio…" : transcript || "Ouvindo…"}
      </div>
    </div>
  );
}

export function AgentComposer({ value, onChange, onSend, onStop, busy, placeholder, allowAttachments = true, history = [], members = [], ariaLabel = "Mensagem para o agente", wide = false }: Props) {
  const mobile = useIsMobile();
  const [attachments, setAttachments] = useState<AgentAttachment[]>([]);
  const attachmentsRef = useRef<AgentAttachment[]>([]);
  attachmentsRef.current = attachments;
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const localHistory = useRef<string[]>([]);
  const historyIndex = useRef(-1);
  const historyDraft = useRef("");
  const [mention, setMention] = useState<{ query: string; start: number } | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const mentionItems = useMemo(() => {
    if (!mention) return [];
    const needle = mention.query.toLowerCase();
    return members
      .filter((member) => `${member.name} ${member.role ?? ""}`.toLowerCase().includes(needle))
      .slice(0, 6);
  }, [mention, members]);
  const audio = useAudioRecorder({
    onComplete: (attachment, transcript) => {
      if (allowAttachments && !transcript) setAttachments((current) => [...current, attachment].slice(0, 6));
      if (transcript) {
        onChange(`${value}${value.trim() ? " " : ""}${transcript}`);
      } else if (!allowAttachments) {
        setError("Este navegador não conseguiu transcrever o áudio.");
      }
    },
    onError: setError,
  });

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "u") { event.preventDefault(); fileRef.current?.click(); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  async function pickFiles(files: FileList | File[] | null) {
    if (!files) return;
    setError("");
    const next: AgentAttachment[] = [];
    for (const file of Array.from(files).slice(0, 4)) {
      if (file.size > 8 * 1024 * 1024) { setError(`${file.name} é maior que 8 MB.`); continue; }
      const uri = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      }).catch(() => "");
      if (uri) next.push({ name: file.name, uri, mime: file.type || "application/octet-stream", size: file.size });
    }
    if (next.length > 0) {
      const total = attachmentsRef.current.reduce((sum, file) => sum + file.size, 0)
        + next.reduce((sum, file) => sum + file.size, 0);
      if (total > 8 * 1024 * 1024) {
        setError("Os anexos somam mais de 8 MB. Remova algum e tente de novo.");
        return;
      }
    }
    setAttachments((current) => [...current, ...next].slice(0, 6));
  }

  function submit() {
    if (audio.recording || audio.processing || (!value.trim() && attachments.length === 0)) return;
    const text = value.trim();
    if (text && localHistory.current[localHistory.current.length - 1] !== text) localHistory.current.push(text);
    historyIndex.current = -1;
    historyDraft.current = "";
    onSend(text, attachments);
    setAttachments([]);
    setMention(null);
    setError("");
  }

  function detectMention(next: string) {
    const match = /(^|\s)@([\p{L}\p{N}_-]*)$/u.exec(next);
    if (!match) {
      setMention(null);
      return;
    }
    setMention({ query: match[2], start: next.length - match[2].length - 1 });
    setMentionIndex(0);
  }

  function insertMention(member: MentionMember) {
    if (!mention) return;
    const next = `${value.slice(0, mention.start)}@${member.name} `;
    onChange(next);
    setMention(null);
    window.setTimeout(() => {
      areaRef.current?.focus();
      areaRef.current?.setSelectionRange(next.length, next.length);
    }, 0);
  }

  function insertEmoji(emoji: string) {
    const area = areaRef.current;
    const start = area?.selectionStart ?? value.length;
    const end = area?.selectionEnd ?? value.length;
    onChange(`${value.slice(0, start)}${emoji}${value.slice(end)}`);
    window.setTimeout(() => {
      areaRef.current?.focus();
      areaRef.current?.setSelectionRange(start + emoji.length, start + emoji.length);
    }, 0);
  }

  function messageHistory(): string[] {
    const items: string[] = [];
    for (const item of [...history, ...localHistory.current]) {
      const text = item.trim();
      if (text && items[items.length - 1] !== text) items.push(text);
    }
    return items.slice(-100);
  }

  function navigateMessageHistory(direction: -1 | 1) {
    const items = messageHistory();
    if (items.length === 0) return;
    if (historyIndex.current < 0) {
      if (direction > 0) return;
      historyDraft.current = value;
      historyIndex.current = items.length - 1;
    } else if (direction > 0 && historyIndex.current === items.length - 1) {
      historyIndex.current = -1;
    } else {
      historyIndex.current = Math.max(0, Math.min(items.length - 1, historyIndex.current + direction));
    }
    const next = historyIndex.current < 0 ? historyDraft.current : items[historyIndex.current] ?? "";
    onChange(next);
    window.setTimeout(() => areaRef.current?.setSelectionRange(next.length, next.length), 0);
  }

  return (
    <div
      className={`relative mx-auto flex w-full flex-col ${
        wide ? "max-w-none px-2.5 pb-2.5 pt-0" : "max-w-[860px] px-3 pt-1.5 pb-[18px] sm:px-7"
      }`}
    >
      {mention && mentionItems.length > 0 ? (
        <div className="absolute bottom-full left-3 z-30 mb-2 w-[min(340px,calc(100vw-32px))] rounded-2xl border border-border-button-white bg-background-primary-default p-1 shadow-sidebar sm:left-7" role="listbox" aria-label="Mencionar membro">
          {mentionItems.map((member, index) => (
            <button
              key={member.id}
              type="button"
              role="option"
              aria-selected={index === mentionIndex}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setMentionIndex(index)}
              onClick={() => insertMention(member)}
              className={cxMention(index === mentionIndex)}
            >
              {member.kind !== "human" && member.avatar ? (
                <BotAvatar
                  bot={{ name: member.name, color: member.color || "#0063D1", avatar: member.avatar }}
                  size={22}
                />
              ) : (
                <Avatar name={member.name} size="xs" />
              )}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-caption-1-semibold text-text-primary">{member.name}</span>
                <span className="truncate text-caption-2-regular text-text-tertiary">{member.role ?? "Membro"}</span>
              </span>
            </button>
          ))}
          <p className="mt-1 border-t border-separator-border px-2 py-1 text-[10px] text-text-tertiary">Enter insere · Esc fecha</p>
        </div>
      ) : null}
      <ComposerLoader active={busy} radius={20} surface>
        <form
          onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); submit(); }}
          className="agent-composer ac-composer relative overflow-hidden"
          onKeyDownCapture={(event) => {
            if (event.target !== areaRef.current) return;
            if (mention && mentionItems.length > 0) {
              if (event.key === "ArrowDown") { event.preventDefault(); setMentionIndex((index) => Math.min(mentionItems.length - 1, index + 1)); return; }
              if (event.key === "ArrowUp") { event.preventDefault(); setMentionIndex((index) => Math.max(0, index - 1)); return; }
              if (event.key === "Enter" || event.key === "Tab") { event.preventDefault(); insertMention(mentionItems[mentionIndex]); return; }
              if (event.key === "Escape") { event.preventDefault(); setMention(null); return; }
            }
            if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); submit(); return; }
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            const area = areaRef.current;
            if (event.key === "ArrowUp" && (value.length === 0 || (area?.selectionStart === 0 && area?.selectionEnd === 0))) { event.preventDefault(); navigateMessageHistory(-1); }
            if (event.key === "ArrowDown" && historyIndex.current >= 0 && area?.selectionStart === value.length && area?.selectionEnd === value.length) { event.preventDefault(); navigateMessageHistory(1); }
          }}
          onPaste={(event) => {
            if (!allowAttachments) return;
            const clipboard = event.clipboardData;
            const files = clipboard.files.length > 0 ? clipboard.files : Array.from(clipboard.items).map((item) => item.kind === "file" ? item.getAsFile() : null).filter((file): file is File => Boolean(file));
            if (files.length > 0) { event.preventDefault(); void pickFiles(files); }
          }}
          onDragEnter={(event) => {
            if (!allowAttachments) return;
            event.preventDefault();
            event.stopPropagation();
            setDragging(true);
          }}
          onDragOver={(event) => {
            if (!allowAttachments) return;
            event.preventDefault();
            event.stopPropagation();
            event.dataTransfer.dropEffect = "copy";
            if (!dragging) setDragging(true);
          }}
          onDragLeave={(event) => {
            if (!allowAttachments) return;
            event.preventDefault();
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
            setDragging(false);
          }}
          onDrop={(event) => {
            if (!allowAttachments) return;
            event.preventDefault();
            event.stopPropagation();
            setDragging(false);
            void pickFiles(event.dataTransfer.files);
          }}
        >
          {dragging ? (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-[20px] border-2 border-dashed border-accent-500/60 bg-background-primary-default/85 text-caption-1-semibold text-accent-600">
              Solte as imagens aqui
            </div>
          ) : null}
          {attachments.length > 0 && (
            <div className="flex flex-wrap items-start gap-2 px-4 pt-3">
              {attachments.map((file, index) => file.mime.startsWith("image/") ? (
                <figure key={`${file.name}-${file.size}-${index}`} className="group relative w-24 overflow-hidden rounded-xl border border-border-button-default bg-background-secondary-default">
                  <img src={file.uri} alt={file.name} className="h-20 w-full object-cover" />
                  <figcaption className="truncate px-2 py-1 text-[10px] text-text-secondary">{file.name}</figcaption>
                  <IconButton icon={X} size="xs" aria-label={`Remover ${file.name}`} className="absolute right-1 top-1 size-5 border-border-button-default bg-background-primary-default/90 p-0 shadow-xs [&_svg]:size-3" onClick={() => setAttachments((items) => items.filter((item) => item !== file))} />
                </figure>
              ) : (
                <span key={`${file.name}-${file.size}-${index}`} className="flex items-center gap-1.5 rounded-lg bg-background-secondary-default px-2 py-1">
                  {file.mime.startsWith("audio/") ? <Mic size={13} className="text-foreground-icon-secondary" /> : <FilePlus2 size={13} className="text-foreground-icon-secondary" />}
                  <span className="max-w-40 truncate text-caption-1-regular text-text-primary">{file.name}</span>
                  <span className="text-caption-2-regular text-text-tertiary">{Math.ceil(file.size / 1024)} KB</span>
                  <IconButton icon={X} size="small" aria-label={`Remover ${file.name}`} className="size-4 border-transparent bg-transparent p-0 shadow-none [&_svg]:size-3" onClick={() => setAttachments((items) => items.filter((item) => item !== file))} />
                </span>
              ))}
            </div>
          )}
          {error && <p className="text-caption-2-regular text-text-error-primary">{error}</p>}
          {audio.recording || audio.processing ? (
            <RecordingBar
              elapsed={audio.elapsed}
              transcript={audio.liveTranscript}
              processing={audio.processing}
              onCancel={audio.cancel}
              onStop={audio.stop}
            />
          ) : mobile && !wide ? (
            <div className="agent-composer-row">
              {allowAttachments ? <Button type="button" variant="ghost" size="small" iconOnly leadingIcon={ImagePlus} aria-label="Anexar arquivo" title="Anexar arquivo (Ctrl+U)" onClick={() => fileRef.current?.click()} /> : null}
              <div className="agent-composer-field">
                <Textarea
                  ref={areaRef}
                  value={value}
                  onChange={(next) => { historyIndex.current = -1; historyDraft.current = next; detectMention(next); onChange(next); }}
                  placeholder={placeholder}
                  aria-label={ariaLabel}
                  rows={1}
                  autoResize
                  maxRows={6}
                  resize="none"
                  fieldClassName="flex min-h-[40px] items-start rounded-none bg-transparent p-0 ring-0 shadow-none"
                  className="min-h-[40px] px-1 text-[16px] leading-[22px]"
                />
              </div>
              <div className="agent-composer-voice">
                {busy && onStop ? (
                  <div className="flex shrink-0 items-center gap-1">
                    {value.trim() || attachments.length > 0 ? (
                      <Button type="submit" variant="primary" size="small" iconOnly leadingIcon={ArrowUp} aria-label="Enfileirar mensagem" title="Enviar quando a execução atual terminar" className="shrink-0 rounded-full" />
                    ) : null}
                    <Button
                      type="button"
                      variant="secondary"
                      size="small"
                      iconOnly
                      leadingIcon={Stop}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => { event.preventDefault(); event.stopPropagation(); onStop(); }}
                      aria-label="Parar"
                      title="Parar execução"
                      className="shrink-0 rounded-full"
                    />
                  </div>
                ) : value.trim() || attachments.length > 0 ? (
                  <Button type="submit" variant="primary" size="small" iconOnly leadingIcon={ArrowUp} aria-label="Enviar" title="Enviar" className="shrink-0 rounded-full" />
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="small"
                    iconOnly
                    leadingIcon={Mic}
                    onClick={() => void audio.start()}
                    disabled={busy || !audio.supported}
                    aria-label="Gravar áudio"
                    title={audio.supported ? "Gravar áudio" : "Gravação de áudio indisponível"}
                    className="shrink-0 rounded-full"
                  />
                )}
              </div>
            </div>
          ) : (
            <div className="agent-composer-row">
              {allowAttachments ? <Button type="button" variant="ghost" size="small" iconOnly leadingIcon={Attach} aria-label="Anexar arquivo" title="Anexar arquivo (Ctrl+U)" onClick={() => fileRef.current?.click()} /> : null}
              <EmojiPickerPopover
                labels={EMOJI_LABELS}
                onPick={insertEmoji}
                align="start"
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  areaRef.current?.focus();
                }}
                trigger={<Button type="button" variant="ghost" size="small" iconOnly leadingIcon={Smile} aria-label="Inserir emoji" title="Inserir emoji" />}
              />
              <div className="agent-composer-field">
                <Textarea
                  ref={areaRef}
                  value={value}
                  onChange={(next) => { historyIndex.current = -1; historyDraft.current = next; detectMention(next); onChange(next); }}
                  placeholder={placeholder}
                  aria-label={ariaLabel}
                  rows={1}
                  autoResize
                  maxRows={6}
                  resize="none"
                  fieldClassName="flex min-h-[36px] items-start rounded-none bg-transparent p-0 ring-0 shadow-none"
                  className="min-h-[36px] px-1 text-[14px] leading-[20px]"
                />
              </div>
              <div className="agent-composer-voice">
                <Button
                  type="button"
                  variant="ghost"
                  size="small"
                  iconOnly
                  leadingIcon={Mic}
                  onClick={() => void audio.start()}
                  disabled={busy || !audio.supported}
                  aria-label="Gravar áudio"
                  title={audio.supported ? "Gravar áudio" : "Gravação de áudio indisponível"}
                  className="shrink-0 rounded-full"
                />
                {busy && onStop ? (
                  <>
                    {value.trim() || attachments.length > 0 ? (
                      <Button type="submit" variant="primary" size="small" iconOnly leadingIcon={ArrowUp} aria-label="Enfileirar mensagem" title="Enviar quando a execução atual terminar" className="shrink-0 rounded-full" />
                    ) : null}
                    <Button
                      type="button"
                      variant="secondary"
                      size="small"
                      iconOnly
                      leadingIcon={Stop}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => { event.preventDefault(); event.stopPropagation(); onStop(); }}
                      aria-label="Parar"
                      title="Parar execução"
                      className="shrink-0 rounded-full"
                    />
                  </>
                ) : (
                  <Button
                    type="submit"
                    variant={value.trim() || attachments.length > 0 ? "primary" : "secondary"}
                    size="small"
                    iconOnly
                    leadingIcon={ArrowUp}
                    aria-label="Enviar"
                    title="Enviar"
                    disabled={!value.trim() && attachments.length === 0}
                    className="shrink-0 rounded-full"
                  />
                )}
              </div>
            </div>
          )}
        </form>
      </ComposerLoader>
      {allowAttachments && <input ref={fileRef} type="file" hidden multiple onChange={(event) => void pickFiles(event.target.files)} />}
    </div>
  );
}


function cxMention(active: boolean): string {
  return `flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-start transition-colors ${active ? "bg-accent-500/10" : "hover:bg-background-primary-hover"}`;
}
