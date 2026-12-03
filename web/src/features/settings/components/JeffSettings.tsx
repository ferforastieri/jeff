import { lazy, Suspense, useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  Button,
  Card,
  CardHeader,
  Field,
  Icon,
  Input,
  PageHeader,
  type IconName,
} from "@jeff/ui";
import { Modal } from "@jeff/ui/app";
import { api, getApiBase, probeServer, setApiBase, type OnboardingStatus, type User } from "../../../shared/api";
import type { Principal } from "../../rooms/api";
import { useApp } from "../../../app/store";
import type { MemberStatus } from "../../../shared/ui/presence";
import { ThemeToggle } from "../../../shared/ui/ThemeToggle";
const WorkspaceSettings = lazy(() => import("./WorkspaceSettings"));
const SkillsPanel = lazy(() => import("../../skills/components/SkillsPanel"));
const HarnessSettings = lazy(() => import("./HarnessSettings"));
const AgentMemoriesPanel = lazy(() => import("../../agents/components/AgentMemoriesPanel"));
const AgentToolsPanel = lazy(() => import("../../agents/components/AgentToolsPanel"));
const BotWorkspacePanel = lazy(() => import("../../agents/components/BotWorkspacePanel"));
const BotConsole = lazy(() => import("./BotConsole"));
const ConnectorsStore = lazy(() => import("./ConnectorsStore"));
const TeamsSettings = lazy(() => import("./TeamsSettings"));

export type Section = "general" | "skills" | "connectors" | "harness" | "memory" | "tools" | "bots" | "botconsole" | "workspace" | "teams";

interface Props {
  user: User | null;
  projectRoot?: string;
  projectId?: string;
  /** Mount only the modal/listener, without the settings trigger button. */
  hideTrigger?: boolean;
}

interface SectionItem {
  id: Section;
  label: string;
  icon: IconName;
}

/** The list of Settings sections, the Jeffs settings' own left column. */
const sections: SectionItem[] = [
  { id: "teams", label: "Equipes", icon: "members" },
  { id: "connectors", label: "Conectores e MCP", icon: "link" },
  { id: "skills", label: "Skills", icon: "routines" },
  { id: "harness", label: "Harness", icon: "plug" },
  { id: "workspace", label: "Workspace", icon: "drive" },
  { id: "general", label: "Geral", icon: "person" },
];

const copy: Record<Section, { title: string; meta: string }> = {
  general: { title: "Geral", meta: "Sua conta, o servidor e o que o Jeff usa." },
  skills: { title: "Skills", meta: "Receitas globais que o Jeff lê sob demanda." },
  connectors: { title: "Conectores e MCP", meta: "Conectores OAuth e servidores MCP de cada membro." },
  harness: { title: "Harness", meta: "O CLI conduz o loop do agente; o Jeff entrega contexto, ferramentas, permissões e aprovações." },
  memory: { title: "Memórias", meta: "Fatos que cada Jeff guarda e o que entra em toda conversa." },
  tools: { title: "Ferramentas", meta: "O que cada Jeff pode descobrir e usar." },
  bots: { title: "Jeffs", meta: "Instruções, skills e arquivos criados por cada Jeff." },
  botconsole: { title: "Meu Jeff", meta: "Skills, arquivos, conhecimento, ferramentas, rotinas e painéis de cada Jeff." },
  workspace: { title: "Workspace", meta: "Pastas acessíveis pelo Jeff." },
  teams: { title: "Membros", meta: "Quem faz parte do workspace: membros, agentes e convites." },
};

/**
 * The settings content, without the modal: the workspace shows it as a page of
 * its own (the sidebar opens a section), and the modal of the other layouts
 * wraps this same view.
 */
export function SettingsView({
  user,
  projectRoot,
  projectId,
  bots,
  workspaceName,
  workspaceLogo,
  userStatus,
  section,
  onSection,
  onClose,
  onBack,
  onWorkspaceUpdated,
  onCreateAgent,
  onTeamChanged,
  embedded = false,
  compact = false,
}: {
  user: User | null;
  projectRoot?: string;
  projectId?: string;
  bots?: Principal[];
  workspaceName?: string;
  workspaceLogo?: string;
  userStatus?: MemberStatus;
  section: Section;
  onSection: (section: Section) => void;
  onClose?: () => void;
  /** The lead of the page header: back to the list that opened this screen. */
  onBack?: () => void;
  /** A workspace name/logo change: refresh the status the shell renders. */
  onWorkspaceUpdated?: (status: OnboardingStatus) => void;
  /** Opens the shell's existing "new agent" modal. */
  onCreateAgent?: () => void;
  /** A person or agent changed: refresh the shell's rooms and team. */
  onTeamChanged?: () => void;
  /** Without the section nav: the caller already lists every section. */
  embedded?: boolean;
  /** Without the page header: the caller shows the section's name (the workspace's menu). */
  compact?: boolean;
}) {
  const setUser = useApp((state) => state.setUser);
  const notify = useApp((state) => state.notify);
  const isAdmin = user?.role === "admin";
  const visibleSections = isAdmin
    ? sections
    : sections.filter((item) => item.id !== "teams");
  const [busy, setBusy] = useState(false);
  const [serverBusy, setServerBusy] = useState(false);
  const [serverDraft, setServerDraft] = useState(() => getApiBase() || window.location.origin);
  const [version, setVersion] = useState("");
  const [buildId, setBuildId] = useState("");
  useEffect(() => {
    setServerDraft(getApiBase() || window.location.origin);
    let cancelled = false;
    void api.version().then((info) => {
      if (cancelled) return;
      setVersion(info.version);
      setBuildId(info.buildId);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  async function changeServer(event: FormEvent) {
    event.preventDefault();
    setServerBusy(true);
    try {
      const base = await probeServer(serverDraft);
      localStorage.setItem("jeff_server_url", base);
      setApiBase(base);
      window.location.reload();
    } catch (error) {
      notify("error", error instanceof Error ? error.message : "Não foi possível conectar ao servidor.");
    } finally {
      setServerBusy(false);
    }
  }

  async function logout() {
    setBusy(true);
    try {
      await api.logout();
      onClose?.();
      setUser(null);
    } catch (error) {
      notify("error", error instanceof Error ? error.message : "Não foi possível sair.");
    } finally {
      setBusy(false);
    }
  }

  const current = copy[section];
  const sectionIcon = sections.find((item) => item.id === section)?.icon ?? "person";

  return (
    <>
      {embedded ? null : (
        <nav className="settings__nav" aria-label="Seções de configurações">
          <div className="settings__head">
            <h1 className="settings__title">Configurações</h1>
          </div>
          <div className="settings__groups">
            <div className="settings__group">
              <ul>
                {visibleSections.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => onSection(item.id)}
                      aria-current={section === item.id ? "page" : undefined}
                      className="settings__link"
                    >
                      <Icon name={item.icon} size={18} />
                      {item.label}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </nav>
      )}

      <div className="settings__body">
        {compact ? null : (
          <PageHeader
            level={2}
            title={current.title}
            meta={current.meta}
            lead={
              onBack ? (
                <Button
                  variant="default"
                  size="sm"
                  iconOnly
                  icon="chevronLeft"
                  aria-label="Voltar às opções"
                  title="Voltar às opções"
                  onClick={onBack}
                />
              ) : (
                <span className="flex size-8 shrink-0 items-center justify-center rounded-xl border border-border-button-default bg-background-secondary-default text-text-secondary">
                  <Icon name={sectionIcon} size={16} />
                </span>
              )
            }
          />
        )}

        <Suspense fallback={<p className="ac-setnote" role="status">Carregando configurações…</p>}>
          {section === "general" ? (
            <>
              <Card>
                <div className="settings-rows">
                  <div className="settings-row ac-actrow settings-row--lead">
                    <span className="settings-row__icon" aria-hidden="true"><Icon name="person" size={16} /></span>
                    <span className="settings-row__text ac-actrow__text">
                      <span className="settings-row__label">{user?.displayName || user?.username || "Conta"}</span>
                      <span className="settings-row__status">{getApiBase() || window.location.origin}</span>
                    </span>
                  </div>
                </div>
              </Card>
              <Card>
                <CardHeader title="Aparência" subtitle="Claro para ambientes iluminados; escuro para o resto." />
                <div className="settings-rows">
                  <div className="settings-row ac-actrow">
                    <span className="settings-row__icon" aria-hidden="true"><Icon name="preference" size={16} /></span>
                    <span className="settings-row__text ac-actrow__text">
                      <span className="settings-row__label">Tema</span>
                      <span className="settings-row__status">Claro ou escuro</span>
                    </span>
                    <ThemeToggle />
                  </div>
                </div>
              </Card>
              <Card>
                <CardHeader title="Servidor" subtitle="Para onde este dispositivo se conecta." />
                <form className="ac-form" onSubmit={(event) => void changeServer(event)}>
                  <Field label="URL do servidor" hint={{ name: "URL do servidor", text: "O endereço do Jeff para onde este dispositivo se conecta." }}>
                    <Input value={serverDraft} onChange={(event) => setServerDraft(event.target.value)} placeholder="https://seu-servidor" />
                  </Field>
                  <div className="ac-acts">
                    <Button type="submit" disabled={serverBusy || !serverDraft.trim()}>{serverBusy ? "Verificando..." : "Aplicar e reconectar"}</Button>
                  </div>
                </form>
              </Card>
              <Card>
                <CardHeader title="Sobre" subtitle="Informações desta instalação." />
                <div className="settings-rows">
                  <ValueRow icon="info" label="Versão" value={version ? `v${version}` : "—"} />
                  <ValueRow icon="code" label="Build" value={buildId || "—"} />
                </div>
              </Card>
              <Card>
                <CardHeader
                  title="Sair da conta"
                  subtitle="Encerra a sessão neste dispositivo."
                  action={<Button variant="danger" size="sm" icon="power" disabled={busy} onClick={() => void logout()}>{busy ? "Saindo..." : "Sair"}</Button>}
                />
              </Card>
            </>
          ) : section === "skills" ? (
            <Card padded><SkillsPanel projectId={projectId} /></Card>
          ) : section === "connectors" ? (
            <Card padded><ConnectorsStore /></Card>
          ) : section === "harness" ? (
            <Card padded><HarnessSettings projectRoot={projectRoot} projectId={projectId} /></Card>
          ) : section === "memory" ? (
            <Card padded><AgentMemoriesPanel projectId={projectId} /></Card>
          ) : section === "tools" ? (
            <Card padded><AgentToolsPanel projectId={projectId} /></Card>
          ) : section === "bots" ? (
            <Card padded><BotWorkspacePanel projectId={projectId} /></Card>
          ) : section === "botconsole" ? (
            <Card padded><BotConsole projectId={projectId} bots={bots} /></Card>
          ) : section === "teams" ? (
            <TeamsSettings
              workspaceName={workspaceName}
              agents={bots}
              userStatus={userStatus}
              onCreateAgent={onCreateAgent}
              onTeamChanged={onTeamChanged}
            />
          ) : (
            <Card padded>
              <WorkspaceSettings
                workspaceName={workspaceName}
                workspaceLogo={workspaceLogo}
                onUpdated={onWorkspaceUpdated}
              />
            </Card>
          )}
        </Suspense>
      </div>
    </>
  );
}

export default function JeffSettings({ user, projectRoot, projectId, hideTrigger = false }: Props) {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<Section>("general");
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ section?: Section }>).detail;
      if (detail?.section && sections.some((item) => item.id === detail.section)) {
        setSection(detail.section);
      }
      setOpen(true);
    };
    const close = () => setOpen(false);
    window.addEventListener("jeff:open-settings", handler);
    window.addEventListener("jeff:close-settings", close);
    return () => {
      window.removeEventListener("jeff:open-settings", handler);
      window.removeEventListener("jeff:close-settings", close);
    };
  }, []);

  return (
    <>
      {hideTrigger ? null : (
        <button
          type="button"
          aria-label="Abrir configurações"
          title="Abrir configurações"
          onClick={() => { setSection("general"); setOpen(true); }}
          className="jeff-settings-trigger text-foreground-icon-secondary hover:text-foreground-icon-primary"
        >
          <span
            className="jeff-settings-trigger__mark"
            style={{
              WebkitMaskImage: `url("${import.meta.env.BASE_URL}brand/jeff-mark-eyeless.png?v=5")`,
              maskImage: `url("${import.meta.env.BASE_URL}brand/jeff-mark-eyeless.png?v=5")`,
            }}
            aria-hidden="true"
          />
        </button>
      )}

      <Modal
        isOpen={open}
        onClose={() => setOpen(false)}
        label="Configurações"
        size="full"
        className="jeff-settings-dialog"
      >
        <div className="settings settings--dialog">
          <SettingsView
            user={user}
            projectRoot={projectRoot}
            projectId={projectId}
            section={section}
            onSection={setSection}
            onClose={() => setOpen(false)}
            compact={section === "teams"}
          />
        </div>
      </Modal>
    </>
  );
}

function ValueRow({ icon, label, value }: { icon: IconName; label: string; value: ReactNode }) {
  return (
    <div className="settings-row ac-actrow settings-row--lead">
      <span className="settings-row__icon" aria-hidden="true"><Icon name={icon} size={16} /></span>
      <span className="settings-row__text ac-actrow__text">
        <span className="settings-row__label">{label}</span>
      </span>
      <span className="settings-row__value">{value}</span>
    </div>
  );
}
