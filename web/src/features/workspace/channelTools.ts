import type { IconName } from "faang-ui";
import type { WorkspaceFeature } from "../settings/store";

/** The repo tool ids a channel can expose. */
export type ChannelToolId = "files" | "db" | "terminal";

export const CHANNEL_TOOLS: Array<{
  id: ChannelToolId;
  label: string;
  icon: IconName;
  feature?: WorkspaceFeature;
}> = [
  { id: "files", label: "Explorer", icon: "file", feature: "files" },
  { id: "db", label: "Databases", icon: "database", feature: "databases" },
  { id: "terminal", label: "Terminal", icon: "code", feature: "terminal" },
];
