import { Database, FolderOpen, Globe2, TerminalSquare } from "@jeff/icons";
import { cx } from "@jeff/ui";

interface Props {
  browserActive?: boolean;
  terminalActive?: boolean;
  filesActive?: boolean;
  databaseActive?: boolean;
  onBrowser: () => void;
  onTerminal: () => void;
  onFiles: () => void;
  onDatabase: () => void;
}

/** Resource controls for the conversation, shown at the top instead of in the composer. */
export default function ConversationToolBar({
  browserActive = false,
  terminalActive = false,
  filesActive = false,
  databaseActive = false,
  onBrowser,
  onTerminal,
  onFiles,
  onDatabase,
}: Props) {
  const tools = [
    { label: "Navegador do bot", icon: Globe2, active: browserActive, onClick: onBrowser },
    { label: "Terminal do bot", icon: TerminalSquare, active: terminalActive, onClick: onTerminal },
    { label: "Arquivos do bot", icon: FolderOpen, active: filesActive, onClick: onFiles },
    { label: "Banco de dados", icon: Database, active: databaseActive, onClick: onDatabase },
  ];
  return (
    <div className="conv-toolbar" role="toolbar" aria-label="Ferramentas da conversa">
      {tools.map(({ label, icon: Icon, active, onClick }) => (
        <button
          key={label}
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
