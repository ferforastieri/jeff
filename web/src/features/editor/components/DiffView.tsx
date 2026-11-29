import type { AgentDiffArtifact } from "../../conversations/artifacts";

/** Compact unified diff renderer shared by agent patches and local file diffs. */
export default function DiffView({ diff }: { diff: AgentDiffArtifact }) {
  return (
    <section className="mt-2 min-w-0 overflow-hidden border-y border-separator-border bg-background-full/35">
      <header className="flex h-7 items-center gap-2 border-b border-separator-border px-2 font-mono text-[10px]">
        <span className="min-w-0 flex-1 truncate text-text-secondary" title={diff.title}>{diff.title}</span>
        <span className="text-status-rose-text">−{diff.deletions}</span>
        <span className="text-status-lime-text">+{diff.additions}</span>
      </header>
      <div className="grid grid-cols-[36px_36px_16px_minmax(0,1fr)] border-b border-separator-border bg-background-secondary-default/60 text-[8px] font-semibold uppercase tracking-wide text-text-tertiary">
        <span className="border-e border-separator-border px-1 text-center">Antes</span>
        <span className="border-e border-separator-border px-1 text-center">Depois</span>
        <span />
        <span className="px-1">Conteúdo</span>
      </div>
      <div className="max-h-[440px] min-w-0 overflow-auto font-mono text-[11px] leading-5">
        {diff.lines.map((line, index) => (
          <div
            key={`${line.kind}-${line.oldLine ?? ""}-${line.newLine ?? ""}-${index}`}
            className={line.kind === "add"
              ? "grid min-w-max grid-cols-[36px_36px_16px_minmax(240px,1fr)] bg-status-lime-background text-status-lime-text"
              : line.kind === "remove"
                ? "grid min-w-max grid-cols-[36px_36px_16px_minmax(240px,1fr)] bg-status-rose-background text-status-rose-text"
                : line.kind === "header"
                  ? "grid min-w-max grid-cols-[36px_36px_16px_minmax(240px,1fr)] bg-background-secondary-default text-text-tertiary"
                  : "grid min-w-max grid-cols-[36px_36px_16px_minmax(240px,1fr)] text-text-secondary"}
          >
            <span className="select-none border-e border-separator-border px-1 text-right text-text-tertiary/70">{line.oldLine ?? ""}</span>
            <span className="select-none border-e border-separator-border px-1 text-right text-text-tertiary/70">{line.newLine ?? ""}</span>
            <span className="select-none text-center">{line.kind === "add" ? "+" : line.kind === "remove" ? "−" : line.kind === "header" ? "·" : " "}</span>
            <span className="whitespace-pre pe-3">{line.text || " "}</span>
          </div>
        ))}
      </div>
    </section>
  );
}
