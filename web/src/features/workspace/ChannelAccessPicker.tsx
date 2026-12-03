import { useMemo, useState } from "react";
import { Checkbox, Icon } from "faang-ui";
import type { ChannelCategory, Room } from "../rooms/api";

interface Props {
  channels: Room[];
  categories?: ChannelCategory[];
  selected: string[];
  onToggle: (roomId: string, checked: boolean) => void;
  disabled?: boolean;
}

/** The channel picker as a copy of the sidebar: categories above their channels. */
export default function ChannelAccessPicker({
  channels,
  categories,
  selected,
  onToggle,
  disabled = false,
}: Props) {
  const [closedGroups, setClosedGroups] = useState<Record<string, boolean>>({});
  const groups = useMemo(() => {
    const known = new Set((categories ?? []).map((category) => category.id));
    const buckets = new Map<string, Room[]>();
    for (const room of channels) {
      const key = room.categoryId && known.has(room.categoryId) ? room.categoryId : "";
      const list = buckets.get(key) ?? [];
      list.push(room);
      buckets.set(key, list);
    }
    const result = (categories ?? [])
      .map((category) => ({
        id: category.id,
        name: category.name,
        rooms: buckets.get(category.id) ?? [],
      }))
      .filter((group) => group.rooms.length > 0);
    const loose = buckets.get("") ?? [];
    if (loose.length > 0) result.push({ id: "", name: "Canais", rooms: loose });
    return result;
  }, [channels, categories]);

  return (
    <div className="ws-member-picker ws-access-picker">
      {groups.map((group) => {
        const open = !closedGroups[group.id];
        return (
          <div className="ws-access-group" key={group.id || "all"}>
            <button
              type="button"
              className="ws-access-head"
              aria-expanded={open}
              onClick={() => setClosedGroups((current) => ({ ...current, [group.id]: open }))}
            >
              <Icon name="chevronDown" size={14} />
              <span>{group.name}</span>
              <span className="ws-access-count">{group.rooms.length}</span>
            </button>
            {open
              ? group.rooms.map((room) => (
                  <label className="ws-access-row" key={room.id}>
                    <Checkbox
                      checked={disabled || selected.includes(room.id)}
                      disabled={disabled}
                      onCheckedChange={(value) => onToggle(room.id, value === true)}
                    />
                    <Icon name="channel" size={16} />
                    <span className="ws-picker-copy">
                      <strong>{room.name}</strong>
                      {room.title ? <small>{room.title}</small> : null}
                    </span>
                  </label>
                ))
              : null}
          </div>
        );
      })}
      {groups.length === 0 ? <p className="ws-muted">Nenhum canal ainda.</p> : null}
    </div>
  );
}
