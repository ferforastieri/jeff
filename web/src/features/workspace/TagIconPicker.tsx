import { useMemo, useState } from "react";
import { Button, Icon, SearchField, iconNames, type IconName } from "faang-ui";

/** Navigation and layout marks make poor tag badges; the rest of the kit is fair game. */
const HIDDEN = new Set<string>([
  "close",
  "chevronDown",
  "chevronLeft",
  "chevronRight",
  "chevronUp",
  "more",
  "menu",
  "sidebar",
  "spinner",
  "fullscreen",
  "fullscreenExit",
  "expand",
  "shrink",
  "grip",
  "move",
  "swap",
  "pointer",
  "keyboard",
  "dash",
  "arrowUp",
  "arrowDown",
  "arrowRight",
  "play",
  "pause",
  "stop",
  "volume",
  "mute",
  "replay",
  "eye",
  "eyeOff",
  "copy",
  "refresh",
  "undo",
  "block",
  "power",
  "waiting",
  "stageTodo",
  "stageProgress",
  "stageReview",
  "stageDone",
]);

const TAG_ICONS = iconNames.filter((name) => !HIDDEN.has(name));

interface Props {
  value: string;
  onChange: (value: string) => void;
}

/** A broad grid of kit icons for a tag, with a search for the long tail. */
export default function TagIconPicker({ value, onChange }: Props) {
  const [query, setQuery] = useState("");
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return TAG_ICONS;
    return TAG_ICONS.filter((name) => name.toLowerCase().includes(needle));
  }, [query]);

  return (
    <div className="tag-icon-picker">
      <SearchField
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Buscar ícone…"
        size="sm"
        onClear={() => setQuery("")}
        clearLabel="Limpar busca"
      />
      <div className="tag-icon-grid" role="listbox" aria-label="Ícones da tag">
        {visible.map((name) => {
          const selected = value === name;
          return (
            <button
              key={name}
              type="button"
              role="option"
              aria-selected={selected}
              aria-label={name}
              title={name}
              className={`tag-icon-option${selected ? " is-selected" : ""}`}
              onClick={() => onChange(selected ? "" : (name as IconName))}
            >
              <Icon name={name} size={18} />
            </button>
          );
        })}
      </div>
      {visible.length === 0 ? <p className="ws-muted">Nenhum ícone encontrado.</p> : null}
      <div className="tag-icon-picker__foot">
        <span className="ws-muted">
          {value ? `Ícone escolhido: ${value}` : "Sem ícone: usa o símbolo de membros."}
        </span>
        {value ? (
          <Button variant="link" onClick={() => onChange("")}>
            Remover ícone
          </Button>
        ) : null}
      </div>
    </div>
  );
}
