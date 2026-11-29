import { useMemo } from "react";
import { diffText, type AgentDiffLine } from "../../conversations/artifacts";

interface Props {
  before: string;
  after: string;
  title?: string;
}

type RowKind = "context" | "add" | "remove" | "modify";
interface Row {
  kind: RowKind;
  left?: AgentDiffLine;
  right?: AgentDiffLine;
}

/** Pairs removals and additions that happen at the same place into one row. */
function buildRows(before: string, after: string): Row[] {
  const lines = diffText(before, after);
  const rows: Row[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.kind === "remove" || line.kind === "add") {
      const removed: AgentDiffLine[] = [];
      const added: AgentDiffLine[] = [];
      while (index < lines.length && (lines[index].kind === "remove" || lines[index].kind === "add")) {
        if (lines[index].kind === "remove") removed.push(lines[index]);
        else added.push(lines[index]);
        index += 1;
      }
      const count = Math.max(removed.length, added.length);
      for (let offset = 0; offset < count; offset += 1) {
        const left = removed[offset];
        const right = added[offset];
        rows.push({
          kind: left && right ? "modify" : left ? "remove" : "add",
          left,
          right,
        });
      }
      continue;
    }
    rows.push({ kind: "context", left: line, right: line });
    index += 1;
  }
  return rows;
}

function cell(line: AgentDiffLine | undefined, side: "left" | "right", kind: RowKind) {
  const tone = kind === "context"
    ? "text-text-secondary"
    : (side === "left" ? kind === "add" : kind === "remove")
      ? "text-text-tertiary"
      : side === "left"
        ? "bg-status-rose-background text-status-rose-text"
        : "bg-status-lime-background text-status-lime-text";
  return (
    <div className={`grid min-w-0 grid-cols-[34px_minmax(0,1fr)] ${tone}`}>
      <span className="select-none border-e border-separator-border px-1 text-right text-[10px] text-text-tertiary/60">{(side === "left" ? line?.oldLine : line?.newLine ?? line?.oldLine) ?? ""}</span>
      <span className="whitespace-pre-wrap break-words px-1.5">{line?.text || " "}</span>
    </div>
  );
}

/** Two-column diff: saved file on the left, unsaved editor buffer on the right. */
export default function SideBySideDiff({ before, after, title }: Props) {
  const rows = useMemo(() => buildRows(before, after), [before, after]);
  const additions = rows.reduce((total, row) => total + (row.right && row.kind !== "remove" && row.kind !== "context" ? 1 : 0), 0);
  const deletions = rows.reduce((total, row) => total + (row.left && row.kind !== "add" && row.kind !== "context" ? 1 : 0), 0);

  return (
    <div className="min-w-0 overflow-hidden rounded-xl border border-separator-border">
      <header className="flex h-7 items-center gap-2 border-b border-separator-border bg-background-secondary-default/60 px-2 font-mono text-[10px]">
        <span className="min-w-0 flex-1 truncate text-text-secondary" title={title}>{title ?? "Alterações"}</span>
        <span className="text-status-rose-text">−{deletions}</span>
        <span className="text-status-lime-text">+{additions}</span>
      </header>
      <div className="grid grid-cols-2 border-b border-separator-border bg-background-secondary-default/60 text-[8px] font-semibold uppercase tracking-wide text-text-tertiary">
        <span className="border-e border-separator-border px-2 py-1">Disco (salvo)</span>
        <span className="px-2 py-1">Editor (alterado)</span>
      </div>
      <div className="max-h-[65vh] min-w-0 overflow-auto font-mono text-[11px] leading-5">
        {rows.length === 0 ? (
          <p className="p-4 text-center text-text-secondary">Sem alterações para mostrar.</p>
        ) : rows.map((row, index) => (
          <div key={`${row.kind}-${index}`} className="grid min-w-[680px] grid-cols-2 border-b border-separator-border/40 last:border-b-0">
            <div className="min-w-0 border-e border-separator-border">{cell(row.left, "left", row.kind)}</div>
            <div className="min-w-0">{cell(row.right, "right", row.kind)}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
