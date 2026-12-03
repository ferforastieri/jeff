import { Database, FolderOpen, Globe2, MessageSquare, Sparkles, TerminalSquare } from "@jeff/icons";
import { cx } from "@jeff/ui";

interface Props {
  channelActive?: boolean;
  browserActive?: boolean;
  terminalActive?: boolean;
  filesActive?: boolean;
  generatedActive?: boolean;
  databaseActive?: boolean;
  onChannel?: () => void;
  onBrowser: () => void;
  onTerminal: () => void;
  onFiles?: () => void;
  onGenerated?: () => void;
  onDatabase?: () => void;
}

/** One row of conversation controls: the channel itself plus the bot's tools. */
export default function ConversationToolBar({
  channelActive,
  browserActive = false,
  terminalActive = false,
  filesActive = false,
  generatedActive = false,
  databaseActive = false,
  onChannel,
  onBrowser,
  onTerminal,
  onFiles,
  onGenerated,
  onDatabase,
}: Props) {
  const tools = [
    ...(onChannel ? [{ key: "channel", label: "Canal", icon: MessageSquare, active: channelActive === true, onClick: onChannel }] : []),
    { key: "browser", label: "Navegador do bot", icon: Globe2, active: browserActive, onClick: onBrowser },
    { key: "terminal", label: "Terminal do bot", icon: TerminalSquare, active: terminalActive, onClick: onTerminal },
    ...(onGenerated ? [{ key: "generated", label: "Gerados no canal", icon: Sparkles, active: generatedActive, onClick: onGenerated }] : []),
    ...(onFiles ? [{ key: "files", label: "Arquivos do bot", icon: FolderOpen, active: filesActive, onClick: onFiles }] : []),
    ...(onDatabase ? [{ key: "database", label: "Banco de dados", icon: Database, active: databaseActive, onClick: onDatabase }] : []),
  ];
  return (
    <div className="conv-toolbar" role="toolbar" aria-label="Ferramentas da conversa">
      {tools.map(({ key, label, icon: Icon, active, onClick }) => (
        <button
          key={key}
          type="button"
          className={cx("conv-toolbar__button", active && "is-active")}
          aria-label={label}
          aria-pressed={active}
          title={label}
          onClick={onClick}
        >
          <Icon size={16} />
        </button>
      ))}
    </div>
  );
}
