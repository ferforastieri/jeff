import { Icon, type IconName } from "faang-ui";
import type { ChannelCategory, Room, Tag } from "../rooms/api";

interface GlyphProps {
  size?: 14 | 16 | 18 | 20 | 22;
  className?: string;
}

function GlyphImage({
  src,
  size,
  className,
}: GlyphProps & { src: string }) {
  return (
    <img
      src={src}
      alt=""
      draggable={false}
      className={`ws-glyph${className ? ` ${className}` : ""}`}
      style={{ width: size, height: size }}
    />
  );
}

/** The category's uploaded icon, or the layers mark the sidebar uses. */
export function CategoryGlyph({ category, size = 16, className }: GlyphProps & { category: ChannelCategory }) {
  if (category.icon) {
    return <GlyphImage src={category.icon} size={size} className={className} />;
  }
  return (
    <span className={`ws-glyph-fallback${className ? ` ${className}` : ""}`} style={{ width: size, height: size }}>
      <Icon name="layers" size={20} />
    </span>
  );
}

/** A channel's uploaded image, or the hash mark. */
export function ChannelGlyph({ room, size = 16, className }: GlyphProps & { room: Room }) {
  if (room.icon) {
    return <GlyphImage src={room.icon} size={size} className={className} />;
  }
  return (
    <span className={`ws-glyph-fallback${className ? ` ${className}` : ""}`} style={{ width: size, height: size }}>
      <Icon name="channel" size={20} />
    </span>
  );
}

/** A tag's chosen mark: an icon from the kit, or a legacy uploaded image. */
export function TagGlyph({ tag, size = 16, className }: GlyphProps & { tag: Tag }) {
  if (tag.icon.startsWith("data:image/")) {
    return <GlyphImage src={tag.icon} size={size} className={className} />;
  }
  return (
    <span className={`ws-glyph-fallback${className ? ` ${className}` : ""}`} style={{ width: size, height: size }}>
      <Icon name={(tag.icon || "members") as IconName} size={20} />
    </span>
  );
}

/** A tag's mark in a small chip: an icon from the kit or a legacy image. */
export function TagIconMark({
  icon,
  size = 14,
  className,
}: {
  icon?: string;
  size?: 12 | 14 | 16 | 18 | 20;
  className?: string;
}) {
  if (!icon) return null;
  const classes = `ws-tag-icon${className ? ` ${className}` : ""}`;
  if (icon.startsWith("data:image/")) {
    return (
      <img
        src={icon}
        alt=""
        draggable={false}
        className={classes}
        style={{ width: size, height: size }}
      />
    );
  }
  const iconSize = size <= 14 ? 14 : size <= 16 ? 16 : size <= 18 ? 18 : 20;
  return <Icon name={icon as IconName} size={iconSize} className={classes} />;
}
