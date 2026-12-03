import type { User } from "../../../shared/api";
import type { MemberStatus } from "../../../shared/ui/presence";
import type { Principal } from "../../rooms/api";

/** One row of the workspace team, shared by the drawer lists and the channel sheet. */
export interface MobileTeamMember {
  key: string;
  name: string;
  meta: string;
  status: MemberStatus;
  statusText: string;
  kind: "human" | "bot";
  user: User | null;
  bot: Principal | null;
  principal?: Principal | null;
  tags?: string[];
  tagIcons?: Record<string, string>;
}
