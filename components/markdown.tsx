import ReactMarkdown, { type Components } from "react-markdown"
import remarkGfm from "remark-gfm"
import { cn } from "@/lib/utils"

// The one renderer for AI- or user-written text (Claude's pick reasons, and any
// future surface). react-markdown never renders raw HTML, so no sanitizer is
// needed; links open in a new tab. `inline` drops the paragraph wrapper for
// one-line text that sits inside other markup.

const blocks: Components = {
  a: ({ children, href }) => (
    <a href={href} target="_blank" rel="noreferrer" className="font-medium text-ink underline underline-offset-2">
      {children}
    </a>
  ),
  ul: ({ children }) => <ul className="ml-5 list-disc space-y-1">{children}</ul>,
  ol: ({ children }) => <ol className="ml-5 list-decimal space-y-1">{children}</ol>,
  h1: ({ children }) => <p className="font-semibold">{children}</p>,
  h2: ({ children }) => <p className="font-semibold">{children}</p>,
  h3: ({ children }) => <p className="font-semibold">{children}</p>,
  blockquote: ({ children }) => <blockquote className="border-l-2 border-lavender pl-3 italic">{children}</blockquote>,
  code: ({ children }) => <code className="rounded bg-lavender/50 px-1 font-mono text-[0.9em]">{children}</code>,
  pre: ({ children }) => <pre className="overflow-x-auto rounded-xl bg-lavender/40 p-3 font-mono text-sm">{children}</pre>,
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  th: ({ children }) => <th className="border border-lavender px-2 py-1 text-left">{children}</th>,
  td: ({ children }) => <td className="border border-lavender px-2 py-1">{children}</td>,
}

const inlineOnly: Components = { ...blocks, p: ({ children }) => <>{children}</> }

export function Markdown({
  children,
  inline = false,
  className,
}: {
  children: string
  inline?: boolean
  className?: string
}) {
  const body = (
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={inline ? inlineOnly : blocks}>
      {children}
    </ReactMarkdown>
  )
  return inline ? <span className={className}>{body}</span> : <div className={cn("space-y-2", className)}>{body}</div>
}
