import type { Components } from "react-markdown";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, getApiBase } from "../../../shared/api";

export const markdownComponents: Components = {
  p: ({ children }) => <p className="my-2 text-[14px] leading-[1.65] text-text-primary">{children}</p>,
  h1: ({ children }) => <h1 className="mt-5 mb-2 text-[16px] font-semibold leading-snug text-text-primary">{children}</h1>,
  h2: ({ children }) => <h2 className="mt-5 mb-2 text-[16px] font-semibold leading-snug text-text-primary">{children}</h2>,
  h3: ({ children }) => <h3 className="mt-4 mb-1.5 text-[15px] font-semibold leading-snug text-text-primary">{children}</h3>,
  h4: ({ children }) => <h4 className="mt-3 mb-1 text-[14px] font-semibold leading-snug text-text-primary">{children}</h4>,
  ul: ({ children }) => <ul className="my-2 list-disc space-y-1 pl-5 text-[14px] leading-[1.6] text-text-primary marker:text-text-tertiary">{children}</ul>,
  ol: ({ children }) => <ol className="my-2 list-decimal space-y-1 pl-5 text-[14px] leading-[1.6] text-text-primary marker:text-text-tertiary">{children}</ol>,
  li: ({ children }) => <li className="pl-0.5">{children}</li>,
  strong: ({ children }) => <strong className="font-semibold text-text-primary">{children}</strong>,
  em: ({ children }) => <em className="italic">{children}</em>,
  a: ({ href, children }) => href?.startsWith("mention:") ? (
    <span className="mx-0.5 inline-flex items-center rounded-full bg-accent-500/12 px-1.5 py-0.5 align-baseline text-[12px] font-medium text-accent-600">{children}</span>
  ) : (
    <a href={href} className="text-accent-500 underline underline-offset-2 hover:text-accent-400" target="_blank" rel="noreferrer">{children}</a>
  ),
  img: ({ src, alt }) => src ? (
    <a href={src} target="_blank" rel="noreferrer" className="my-2 block w-fit max-w-full">
      <img src={src} alt={alt ?? "Imagem"} loading="lazy" onError={(event) => { const wrapper = event.currentTarget.closest("a"); if (wrapper instanceof HTMLElement) wrapper.style.display = "none"; }} className="max-h-[420px] max-w-full rounded-xl border border-border-button-default bg-background-secondary-default object-contain" />
    </a>
  ) : null,
  blockquote: ({ children }) => <blockquote className="my-2 border-l-2 border-accent-500/40 pl-3 text-text-secondary">{children}</blockquote>,
  hr: () => <hr className="my-3 border-separator-border" />,
  code: ({ node: _node, className, children, ...props }) => {
    const block = Boolean(className?.includes("language-"));
    return (
      <code
        className={block
          ? "font-mono text-[12px] leading-relaxed text-text-primary"
          : "rounded bg-background-tertiary-default px-1 py-0.5 font-mono text-[12px] text-text-primary"}
        {...props}
      >
        {children}
      </code>
    );
  },
  pre: ({ children }) => (
    <pre className="my-2.5 max-w-full overflow-x-auto whitespace-pre-wrap break-words rounded-xl bg-background-secondary-default p-3 text-[12px] leading-relaxed">
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <div className="my-2.5 max-w-full overflow-x-auto rounded-lg border border-border-button-default">
      <table className="w-full border-collapse text-left text-[12.5px]">{children}</table>
    </div>
  ),
  th: ({ children }) => <th className="border-b border-separator-border px-2 py-1.5 font-semibold text-text-primary">{children}</th>,
  td: ({ children }) => <td className="border-b border-separator-border px-2 py-1.5 text-text-secondary last:border-0">{children}</td>,
};

const MENTION = /(^|[\s(])@([a-z0-9][a-z0-9-]*)/gi;

/** Turns @handle into a markdown link so it can render as a chip. */
export function linkMentions(text: string): string {
  if (!text.includes("@")) return text;
  return text.replace(MENTION, (_match, prefix: string, handle: string) => `${prefix}[@${handle}](mention:${handle})`);
}

export function resolveImageSource(source: string, projectId?: string, projectRoot?: string): string {
  if (/^(?:data:|https?:|blob:)/i.test(source)) return source;
  if (source.startsWith("/api/")) return `${getApiBase()}${source}`;
  if (!projectId) return source;
  let path = source.replace(/^file:\/\//i, "").replace(/\\/g, "/");
  const root = projectRoot?.replace(/\\/g, "/").replace(/\/+$/, "") ?? "";
  if (root && path.startsWith(`${root}/`)) path = path.slice(root.length + 1);
  else if (/^(?:[a-z]:\/|\/)/i.test(path)) return "";
  path = path.replace(/^\.\//, "");
  return path ? api.rawUrl(projectId, path) : source;
}

const MARKDOWN_IMAGE = /!\[([^\]]*)\]\(([^)\s]+)(\s+"[^"]*")?\)/g;

/** Rewrite image targets inside markdown so relative project paths and
 * `/api/...` URLs work in both the web app and the desktop webview. */
export function resolveMarkdownImages(text: string, projectId?: string, projectRoot?: string): string {
  if (!text.includes("![")) return text;
  return text.replace(MARKDOWN_IMAGE, (match, alt: string, source: string, title: string | undefined) => {
    const resolved = resolveImageSource(source, projectId, projectRoot);
    return resolved === source ? match : `![${alt}](${resolved}${title ?? ""})`;
  });
}

/** Markdown body used by assistant messages in threads, channels and DMs. */
export default function ChatMarkdown({
  text,
  projectId,
  projectRoot,
  className,
}: {
  text: string;
  projectId?: string;
  projectRoot?: string;
  className?: string;
}) {
  return (
    <div className={className}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={markdownComponents}
        urlTransform={(url) => url.startsWith("data:image/") ? url : defaultUrlTransform(url)}
      >
        {resolveMarkdownImages(linkMentions(text), projectId, projectRoot)}
      </ReactMarkdown>
    </div>
  );
}
