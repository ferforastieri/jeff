import BotAvatar from "../agents/components/BotAvatar";
import { BOT_AVATAR_LABELS, BOT_AVATARS, type BotAvatar as BotAvatarName } from "../agents/avatars";

const COLORS = [
  "#5AA8FF",
  "#7D8BFF",
  "#AE8CF7",
  "#F58AA6",
  "#F3C25C",
  "#5FCF8B",
  "#4CD0C0",
  "#9A9A95",
  "#FF8A5B",
  "#E5484D",
  "#F97316",
  "#14B8A6",
];

interface Props {
  avatar: string;
  color: string;
  name?: string;
  onAvatarChange: (avatar: BotAvatarName) => void;
  onColorChange: (color: string) => void;
}

/** Every Jeff form and a broad color palette; the preview follows both. */
export default function AgentAppearancePicker({
  avatar,
  color,
  name = "Jeff",
  onAvatarChange,
  onColorChange,
}: Props) {
  return (
    <div className="agent-appearance">
      <div className="agent-appearance__block">
        <span className="agent-appearance__label">Forma</span>
        <div className="agent-shape-grid" role="listbox" aria-label="Formas dos Jeffs">
          {BOT_AVATARS.map((id) => (
            <button
              key={id}
              type="button"
              role="option"
              aria-selected={avatar === id}
              aria-label={BOT_AVATAR_LABELS[id]}
              title={BOT_AVATAR_LABELS[id]}
              className={`agent-shape${avatar === id ? " is-selected" : ""}`}
              onClick={() => onAvatarChange(id)}
            >
              <BotAvatar bot={{ name, color, avatar: id }} size={30} look={false} />
            </button>
          ))}
        </div>
      </div>
      <div className="agent-appearance__block">
        <span className="agent-appearance__label">Cor</span>
        <div className="agent-color-row">
          {COLORS.map((swatch) => (
            <button
              key={swatch}
              type="button"
              className={`agent-color-swatch${color.toLowerCase() === swatch.toLowerCase() ? " is-selected" : ""}`}
              style={{ background: swatch }}
              aria-label={`Cor ${swatch}`}
              title={swatch}
              aria-pressed={color.toLowerCase() === swatch.toLowerCase()}
              onClick={() => onColorChange(swatch)}
            />
          ))}
          <label className="agent-color-custom" title="Escolher outra cor">
            <input
              type="color"
              value={/^#[0-9a-f]{6}$/i.test(color) ? color : "#5aa8ff"}
              aria-label="Outra cor"
              onChange={(event) => onColorChange(event.target.value)}
            />
            <span style={{ background: color }} aria-hidden="true" />
          </label>
        </div>
      </div>
    </div>
  );
}
