import type { ReactNode } from "react";
import { Avatar, type PersonRecipe } from "faang-ui";
import type { Principal } from "../rooms/api";
import { PersonFace } from "../onboarding/PersonFace";
import { avatarColorStyle } from "../agents/components/JeffEyes";
import { isBotAvatar } from "../agents/avatars";

export const WORKSPACE_FACE = `${import.meta.env.BASE_URL}brand/jeff-mark.png`;

/** The face of a person or agent: photo, pixel portrait, the Jeff mark or initials. */
export function faceOf(principal: Principal | null | undefined, size = 36): ReactNode {
  const avatar = principal?.avatar as
    | { kind?: string; url?: string; recipe?: PersonRecipe }
    | undefined;
  if (avatar?.kind === "photo" && avatar.url) {
    return (
      <Avatar
        kind="person"
        name={principal?.name ?? ""}
        size={size >= 56 ? "lg" : size >= 32 ? "md" : "sm"}
        imageUrl={avatar.url}
      />
    );
  }
  if (avatar?.kind === "person" && avatar.recipe) {
    return (
      <span className="ws-face" style={{ width: size, height: size }}>
        <PersonFace recipe={avatar.recipe} crop="face" />
      </span>
    );
  }
  if (principal?.kind === "bot") {
    const look = (principal.avatar ?? {}) as { kind?: string; avatar?: string; color?: string };
    const id = look.kind === "agent" && isBotAvatar(look.avatar) ? look.avatar : "jeff-logo";
    const color = look.kind === "agent" && look.color ? look.color : "#5AA8FF";
    const src = `${import.meta.env.BASE_URL}jeffs/${id}.png`;
    return (
      <span className="ws-face ws-face--agent" style={{ width: size, height: size }}>
        <span className="ws-agent-art">
          <img src={src} alt="" draggable={false} />
          <span className="ws-agent-tint" style={avatarColorStyle(color, src)} aria-hidden="true" />
        </span>
      </span>
    );
  }
  return (
    <Avatar
      kind="person"
      name={principal?.name ?? "?"}
      size={size >= 56 ? "lg" : size >= 32 ? "md" : "sm"}
    />
  );
}

/** The other people in a direct conversation, by name. */
export function personName(room: { members: Principal[] }, me: Principal | null): string {
  return room.members
    .filter((member) => member.id !== me?.id && member.kind === "human")
    .map((member) => member.name)
    .join(", ");
}
