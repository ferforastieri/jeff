import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  EmptyState,
  Field,
  GroupHeading,
  Icon,
  Input,
  Kbd,
  ListRow,
  SearchField,
  Textarea,
} from "faang-ui";
import { api, type Project, type WikiFact, type WikiPage } from "../../shared/api";
import { formatDate } from "../../shared/time";
import Markdown, { markdownHeadingId } from "../../shared/Markdown";

interface Props {
  project: Project;
}

type DialogKind = "new" | "url" | "codegraph" | null;

/** One shared wiki per project: agents and people read and write the same pages. */
export default function WikiPanel({ project }: Props) {
  const [pages, setPages] = useState<WikiPage[]>([]);
  const [facts, setFacts] = useState<WikiFact[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [page, setPage] = useState<WikiPage | null>(null);
  const [draft, setDraft] = useState("");
  const [title, setTitle] = useState("");
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState("");
  const [factText, setFactText] = useState("");
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [revisions, setRevisions] = useState<Array<{ id: string; title: string; body: string; updatedBy: string; createdAt: number }>>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async (next?: string) => {
    if (!project.id) return;
    setLoading(true);
    try {
      const [pageResult, factResult] = await Promise.all([
        api.wikiPages(project.id),
        api.wikiFacts(project.id),
      ]);
      setPages(pageResult.pages);
      setFacts(factResult.facts);
      const slug = next ?? (current && pageResult.pages.some((item) => item.slug === current) ? current : pageResult.pages[0]?.slug ?? null);
      setCurrent(slug);
      if (slug) {
        const detail = await api.wikiPage(project.id, slug);
        const found = detail.page;
        setPage(found);
        setTitle(found?.title ?? "");
        setDraft(found?.body ?? "");
        setEditing(false);
      } else {
        setPage(null);
        setTitle("");
        setDraft("");
      }
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível abrir a wiki.");
    } finally {
      setLoading(false);
    }
  // The active slug is intentionally read from state only when no explicit next is given.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function openPage(slug: string) {
    setCurrent(slug);
    setEditing(false);
    try {
      const detail = await api.wikiPage(project.id, slug);
      setPage(detail.page);
      setTitle(detail.page?.title ?? "");
      setDraft(detail.page?.body ?? "");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível abrir a página.");
    }
  }

  async function save() {
    if (!current) return;
    setBusy(true);
    try {
      await api.saveWikiPage(project.id, current, title, draft);
      setPage((value) => value ? { ...value, title, body: draft } : value);
      setEditing(false);
      void load(current);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível salvar a página.");
    } finally {
      setBusy(false);
    }
  }

  async function createPage() {
    if (!input.trim()) return;
    setBusy(true);
    try {
      const result = await api.saveWikiPage(project.id, "", input.trim(), `# ${input.trim()}\n\n`);
      setDialog(null);
      setInput("");
      void load(result.slug);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível criar a página.");
    } finally {
      setBusy(false);
    }
  }

  async function openHistory() {
    if (!current) return;
    try {
      const result = await api.wikiRevisions(project.id, current);
      setRevisions(result.revisions);
      setHistoryOpen(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível abrir o histórico.");
    }
  }

  async function restore(id: string) {
    if (!current) return;
    setBusy(true);
    try {
      const result = await api.restoreWikiRevision(project.id, current, id);
      setHistoryOpen(false);
      void load(result.slug);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível restaurar a versão.");
    } finally {
      setBusy(false);
    }
  }

  async function removePage() {
    if (!current) return;
    setBusy(true);
    try {
      await api.deleteWikiPage(project.id, current);
      setCurrent(null);
      void load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível excluir a página.");
    } finally {
      setBusy(false);
    }
  }

  async function addFact() {
    if (!factText.trim()) return;
    try {
      await api.addWikiFact(project.id, factText.trim());
      setFactText("");
      const result = await api.wikiFacts(project.id);
      setFacts(result.facts);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível salvar o fato.");
    }
  }

  async function removeFact(id: string) {
    await api.deleteWikiFact(project.id, id).catch(() => undefined);
    setFacts((currentFacts) => currentFacts.filter((fact) => fact.id !== id));
  }

  async function runImport() {
    if (!input.trim()) return;
    setBusy(true);
    try {
      const result = dialog === "url"
        ? await api.importWikiUrl(project.id, input.trim())
        : await api.importWikiCodegraph(project.id, input.trim());
      setDialog(null);
      setInput("");
      void load(result.slug);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível importar.");
    } finally {
      setBusy(false);
    }
  }

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return pages;
    return pages.filter((item) => `${item.title} ${item.body}`.toLowerCase().includes(needle));
  }, [pages, query]);

  const outline = useMemo(() => {
    if (editing || !page) return [];
    return page.body.split("\n").flatMap((line) => {
      const match = /^(#{1,3})\s+(.+)$/.exec(line.trim());
      return match ? [{ level: match[1].length, text: match[2], id: markdownHeadingId(match[2]) }] : [];
    });
  }, [editing, page]);

  return (
    <div className="ws-wiki-page">
      {error ? <p className="ws-error">{error}</p> : null}
      <div className="ws-wiki">
        <aside className="ws-wiki__nav" aria-label="Páginas da wiki">
          <header className="ws-wiki__navhead">
            <h1>Wiki compartilhada</h1>
            <div className="flex items-center gap-0.5">
              <Button size="sm" variant="ghost" iconOnly icon="plus" aria-label="Nova página" title="Nova página" onClick={() => { setInput(""); setDialog("new"); }} />
              <Button size="sm" variant="ghost" iconOnly icon="link" aria-label="Importar URL" title="Importar URL com Firecrawl" onClick={() => { setInput(""); setDialog("url"); }} />
              <Button size="sm" variant="ghost" iconOnly icon="code" aria-label="Importar do código" title="Importar do CodeGraph" onClick={() => { setInput(""); setDialog("codegraph"); }} />
            </div>
          </header>
          <SearchField
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onClear={() => setQuery("")}
            clearLabel="Limpar busca"
            placeholder="Buscar página"
            aria-label="Buscar página"
            size="sm"
          />
          <div className="ws-wiki__tree">
            <GroupHeading title="Páginas" count={shown.length} />
            {shown.map((item) => (
              <ListRow
                key={item.slug}
                className={current === item.slug ? "is-active" : undefined}
                lead={<Icon name="book" size={16} />}
                title={item.title}
                onClick={() => void openPage(item.slug)}
              />
            ))}
            {!loading && shown.length === 0 ? <p className="ws-muted">Nenhuma página ainda.</p> : null}
          </div>

          <div className="ws-wiki__outline">
            <span>Fatos compartilhados com todos os Jeffs</span>
            <div className="mt-1 flex flex-col gap-1">
              {facts.map((fact) => (
                <div key={fact.id} className="flex items-start gap-1 text-caption-2-regular text-text-secondary">
                  <span className="min-w-0 flex-1">{fact.text}</span>
                  <button type="button" aria-label="Remover fato" title="Remover fato" onClick={() => void removeFact(fact.id)} className="text-text-tertiary hover:text-text-primary">×</button>
                </div>
              ))}
              {facts.length === 0 ? <p className="ws-muted">Nenhum fato ainda.</p> : null}
            </div>
            <div className="mt-2 flex gap-1">
              <Input value={factText} onChange={(event) => setFactText(event.target.value)} placeholder="Fato curto e durável" aria-label="Novo fato compartilhado" />
              <Button size="sm" variant="default" iconOnly icon="plus" aria-label="Adicionar fato" onClick={() => void addFact()} />
            </div>
          </div>
        </aside>

        <main className="ws-wiki__doc">
          {!current ? (
            <EmptyState
              icon="book"
              title="A wiki do projeto"
              actions={<Button variant="primary" icon="plus" onClick={() => { setInput(""); setDialog("new"); }}>Criar a primeira página</Button>}
            >
              Páginas e fatos aqui são compartilhados por todas as conversas e todos os Jeffs deste projeto.
            </EmptyState>
          ) : loading ? (
            <p className="ws-muted">Abrindo página…</p>
          ) : (
            <>
              <div className="ws-wiki__dochead">
                <div className="ws-wiki__crumbs"><span>Wiki</span><Icon name="chevronRight" size={14} /><span>{current}</span></div>
                <div className="ws-wiki__acts">
                  {editing ? (
                    <>
                      <Button variant="ghost" onClick={() => setEditing(false)}>Cancelar</Button>
                      <Button variant="primary" loading={busy} onClick={() => void save()}>Salvar</Button>
                    </>
                  ) : (
                    <>
                      <Button variant="ghost" size="sm" onClick={() => void openHistory()}>Histórico</Button>
                      <Button variant="ghost" size="sm" onClick={() => void removePage()}>Excluir</Button>
                      <Button variant="default" size="sm" icon="edit" onClick={() => setEditing(true)}>Editar <Kbd>E</Kbd></Button>
                    </>
                  )}
                </div>
              </div>
              <h1 className="ws-wiki__title">{title}</h1>
              <p className="ws-wiki__meta">
                {page?.source ?? "user"}
                {page?.sourceUrl ? ` · ${page.sourceUrl}` : ""}
                {page ? ` · atualizado em ${formatDate(page.updatedAt)}` : ""}
              </p>
              {editing ? (
                <div className="ws-wiki__editor">
                  <Input value={title} onChange={(event) => setTitle(event.target.value)} aria-label="Título da página" />
                  <Textarea value={draft} onChange={(event) => setDraft(event.target.value)} aria-label="Conteúdo da página" className="min-h-[60vh] font-mono" />
                </div>
              ) : (
                <div className="ws-wiki__reader">
                  <Markdown source={draft} />
                </div>
              )}
              {outline.length > 0 && !editing ? (
                <div className="ws-wiki__outline">
                  <span>Nesta página</span>
                  {outline.map((item) => (
                    <button key={`${item.id}:${item.text}`} type="button" data-level={item.level} onClick={() => document.getElementById(item.id)?.scrollIntoView({ block: "start", behavior: "smooth" })}>{item.text}</button>
                  ))}
                </div>
              ) : null}
            </>
          )}
        </main>
      </div>

      <Dialog
        open={historyOpen}
        onOpenChange={(open) => { if (!open) setHistoryOpen(false); }}
        title="Histórico da página"
        closeLabel="Fechar"
        width={560}
      >
        <DialogBody>
          {revisions.length === 0 ? (
            <p className="ws-muted">Nenhuma versão anterior.</p>
          ) : (
            <div className="flex flex-col gap-2">
              {revisions.map((revision) => (
                <div key={revision.id} className="flex items-center gap-2 rounded-lg border border-border-button-default p-2">
                  <div className="min-w-0 flex-1">
                    <strong className="block truncate text-body-2-medium">{revision.title}</strong>
                    <small className="text-text-tertiary">{revision.updatedBy} · {formatDate(revision.createdAt)}</small>
                  </div>
                  <Button size="sm" variant="default" loading={busy} onClick={() => void restore(revision.id)}>Restaurar</Button>
                </div>
              ))}
            </div>
          )}
        </DialogBody>
      </Dialog>

      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => { if (!open) setDialog(null); }}
        title={dialog === "new" ? "Nova página" : dialog === "url" ? "Importar URL" : "Importar do código"}
        closeLabel="Fechar"
        width={440}
      >
        <DialogBody>
          <Field label={dialog === "new" ? "Título" : dialog === "url" ? "URL" : "Pergunta sobre o código"}>
            <Input value={input} onChange={(event) => setInput(event.target.value)} placeholder={dialog === "url" ? "https://..." : "Como funciona o roteamento?"} />
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setDialog(null)}>Cancelar</Button>
          <Button variant="primary" loading={busy} onClick={() => void (dialog === "new" ? createPage() : runImport())}>
            {dialog === "new" ? "Criar" : "Importar"}
          </Button>
        </DialogFooter>
      </Dialog>
    </div>
  );
}
